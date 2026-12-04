import { once } from 'node:events';
import type { Server } from 'node:http';
import { oidcSettings, ssoProviders } from '@cubicecho/ravocal-db/schema';
import { createRateLimiter } from '@cubicecho/server-kit/auth';
import { HttpStatus } from '@cubicecho/server-kit/http';
import express from 'express';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../http/app.ts';
import { SSO_CALLBACK_PATH, ssoSignInUrl } from '../../http/sso.ts';
import { movePairing, PairingMove } from '../../sso/migrate.ts';
import { closeTestDb, createTestAuth, createTestDb, portOf, resetTestDb, type TestDb } from '../helpers.ts';
import { type FakeDcr, REGISTERED, REGISTRATION_TOKEN, startFakeDcr } from './fixtures/fake-dcr.ts';

// Moving a pairing kept the old way (`oidc_settings`, signed in through genericOAuth on /api/auth/callback/oidc) to
// the pairing plugin's providers, at boot.

/** Where the server was reached when it was paired: not SERVER_URL, so the move has to keep it. */
const PAIRED_ON = 'http://nas.lan:3001';

let db: TestDb;
let dcr: FakeDcr;

beforeAll(async () => {
  db = await createTestDb();
});

afterAll(() => closeTestDb(db));

beforeEach(async () => {
  await resetTestDb(db);
  dcr = await startFakeDcr();
  dcr.registerExisting([`${PAIRED_ON}/api/auth/callback/oidc`]);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await dcr.close();
});

/**
 * Writes a pairing as the old sso/pairing.ts did.
 *
 * @param [overrides] - Columns to change: a stale registration token, a public client's missing secret.
 */
async function seedPairing(
  overrides: { registrationAccessToken?: string | null; clientSecret?: string | null; name?: string } = {},
): Promise<void> {
  await db.insert(oidcSettings).values({
    issuer: dcr.issuer,
    clientId: REGISTERED.clientId,
    clientSecret: REGISTERED.clientSecret,
    clientAuth: 'client_secret_basic',
    name: 'heautou',
    registrationAccessToken: REGISTRATION_TOKEN,
    registrationClientUri: `${dcr.issuer}/register/${REGISTERED.clientId}`,
    ...overrides,
  });
}

describe('movePairing', () => {
  it('does nothing without a pairing', async () => {
    expect(await movePairing(db)).toEqual({ move: PairingMove.None });
  });

  it('moves the client to the new callback on the origin it was paired on, and keeps the provider', async () => {
    await seedPairing();
    expect(await movePairing(db)).toEqual({ move: PairingMove.Moved, providerId: 'heautou' });
    expect(dcr.redirectUris).toEqual([`${PAIRED_ON}${SSO_CALLBACK_PATH}/heautou`]);
    expect(await db.select().from(oidcSettings)).toEqual([]);
    expect(await db.select().from(ssoProviders)).toEqual([
      expect.objectContaining({
        providerId: 'heautou',
        issuer: dcr.issuer,
        name: 'heautou',
        source: 'paired',
        registrationAccessToken: REGISTRATION_TOKEN,
        userId: null,
      }),
    ]);
  });

  it('never takes the id kept for the environment provider, so an instance with both keeps both', async () => {
    // Named so its slug would be the environment provider's id.
    await seedPairing({ name: 'oidc' });
    expect(await movePairing(db)).toEqual({ move: PairingMove.Moved, providerId: 'oidc-2' });
  });

  it('leaves a moved provider signing in on an instance built after it', async () => {
    await seedPairing();
    await movePairing(db);
    // The server is still reached where it was paired.
    vi.stubEnv('SERVER_URL', PAIRED_ON);
    vi.stubEnv('APP_URL', PAIRED_ON);
    const outer = express();
    const server: Server = outer.listen(0, '127.0.0.1');
    await once(server, 'listening');
    outer.use(createApp({ db, auth: createTestAuth(db).auth, limiter: createRateLimiter() }));
    try {
      const listening = `http://127.0.0.1:${portOf(server)}`;
      const start = await fetch(ssoSignInUrl('heautou').replace(PAIRED_ON, listening), { redirect: 'manual' });
      expect(start.status).toBe(HttpStatus.Found);
      const authorize = new URL(start.headers.get('location') ?? '');
      expect(authorize.searchParams.get('client_id')).toBe(REGISTERED.clientId);
      expect(authorize.searchParams.get('redirect_uri')).toBe(`${PAIRED_ON}${SSO_CALLBACK_PATH}/heautou`);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('drops a pairing the provider no longer lets the instance change, to be paired again', async () => {
    await seedPairing({ registrationAccessToken: 'rat-stale' });
    const result = await movePairing(db);
    expect(result).toMatchObject({ move: PairingMove.Dropped, reason: expect.stringMatching(/paired again/) });
    expect(await db.select().from(oidcSettings)).toEqual([]);
    expect(await db.select().from(ssoProviders)).toEqual([]);
  });

  it('drops a public client, which sso cannot sign in with, and deletes it at the provider', async () => {
    await seedPairing({ clientSecret: null });
    const result = await movePairing(db);
    expect(result).toMatchObject({ move: PairingMove.Dropped, reason: expect.stringMatching(/no client secret/) });
    expect(dcr.deletions).toEqual([`Bearer ${REGISTRATION_TOKEN}`]);
    expect(await db.select().from(oidcSettings)).toEqual([]);
    expect(await db.select().from(ssoProviders)).toEqual([]);
  });

  it('keeps the pairing for the next start when the provider cannot be reached', async () => {
    await seedPairing();
    await dcr.close();
    const result = await movePairing(db, { providerTimeoutMs: 1000 });
    expect(result.move).toBe(PairingMove.Deferred);
    expect(await db.select().from(oidcSettings)).toHaveLength(1);
    expect(await db.select().from(ssoProviders)).toEqual([]);
    // afterEach closes it again.
    dcr = await startFakeDcr();
  });
});
