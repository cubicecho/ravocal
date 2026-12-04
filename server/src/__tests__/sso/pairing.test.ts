import { once } from 'node:events';
import type { Server } from 'node:http';
import { format } from 'node:util';
import { PairingFailure } from '@cubicecho/better-auth-oidc-pairing';
import { accounts, ssoProviders, users } from '@cubicecho/ravocal-db/schema';
import { createRateLimiter } from '@cubicecho/server-kit/auth';
import { ErrorCode } from '@cubicecho/server-kit/graphql';
import { HttpStatus } from '@cubicecho/server-kit/http';
import { eq } from 'drizzle-orm';
import express from 'express';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { isAdmin, isSetupWindowOpen, mayChangeSignIn, openSetupWindow } from '../../auth/admin.ts';
import type { Auth } from '../../auth/better-auth.ts';
import { MS_PER_MINUTE } from '../../core/consts.ts';
import { AUTH_DEFAULTS } from '../../core/defaults.ts';
import { createApp } from '../../http/app.ts';
import { SSO_CALLBACK_PATH, SsoError, ssoSignInUrl } from '../../http/sso.ts';
import { SETUP_WINDOW_CLOSED, SsoSource } from '../../sso/resolvers.ts';
import {
  bearer,
  closeTestDb,
  createClient,
  createSessionToken,
  createTestAuth,
  createTestDb,
  createUser,
  portOf,
  resetTestDb,
  type TestDb,
} from '../helpers.ts';
import { cookiesFrom, locationOf } from '../http/fixtures/browser.ts';
import {
  BAD_REDIRECT_DESCRIPTION,
  type FakeDcr,
  REGISTERED,
  REGISTRATION_TOKEN,
  SETUP_TOKEN,
  startFakeDcr,
} from './fixtures/fake-dcr.ts';

// Pairing the instance with OIDC providers by pasting a setup URL, through the real app over HTTP and the pairing
// plugin, against a stand-in that does Dynamic Client Registration on a loopback port (fixtures/fake-dcr.ts); then
// signing in through a provider it paired, playing the browser.

const SETUP = `{
  ssoSetup { canPair maxProviders setupWindowEndsAt providers { providerId name source issuer redirectUri } }
}`;
const PAIR = 'mutation ($url: String!) { pairSso(setupUrl: $url) { canPair providers { providerId name source } } }';
const UNPAIR = 'mutation ($id: String!) { unpairSso(providerId: $id) { providers { providerId } } }';
const CONFIG = '{ authConfig { ssoProviders { providerId name signInUrl } } }';
const VERIFY = 'mutation ($token: String!) { verifyOneTimeToken(token: $token) { token userId } }';
const ME = '{ getSession { user { id email name } } }';

/** A setup token that was never handed out, or was spent. */
const SPENT_TOKEN = 'iat-spent-9876543210';
/** What the stand-in calls itself in its setup URL, and so the id it is paired under. */
const NAME = 'heautou';

let db: TestDb;
let dcr: FakeDcr;
let auth: Auth;
let server: Server;
let appUrl: string;
/** Every line logged during the test, formatted as the console would print it. */
let logged: string[];
/** Every response body the app sent during the test. */
let responses: string[];

beforeAll(async () => {
  db = await createTestDb();
});

afterAll(() => closeTestDb(db));

beforeEach(async () => {
  await resetTestDb(db);
  dcr = await startFakeDcr();
  logged = [];
  responses = [];
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(format(...args));
    });
  }
  // The app is mounted into an outer one already listening, so APP_URL can name its port before auth is built.
  const outer = express();
  server = outer.listen(0, '127.0.0.1');
  await once(server, 'listening');
  appUrl = `http://127.0.0.1:${portOf(server)}`;
  vi.stubEnv('APP_URL', appUrl);
  vi.stubEnv('SERVER_URL', appUrl);
  auth = createTestAuth(db).auth;
  outer.use(createApp({ db, auth, limiter: createRateLimiter() }));
});

afterEach(async () => {
  // The setup token is a credential: whatever a test did, it was never logged or sent back.
  for (const token of [SETUP_TOKEN, SPENT_TOKEN]) {
    expect(logged.filter((line) => line.includes(token))).toEqual([]);
    expect(responses.filter((body) => body.includes(token))).toEqual([]);
  }
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await dcr.close();
});

/**
 * Runs an operation against the app over HTTP, keeping what it answered.
 *
 * @param query - The document.
 * @param [variables] - Its variables.
 * @param [token] - A session to send as the bearer.
 * @returns The parsed body.
 */
async function gql(query: string, variables: Record<string, unknown> = {}, token?: string) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (token !== undefined) {
    headers.authorization = `Bearer ${token}`;
  }
  const response = await fetch(`${appUrl}/graphql`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ query, variables }),
  });
  const text = await response.text();
  responses.push(text);
  return JSON.parse(text);
}

/**
 * Runs an operation that should succeed.
 *
 * @param query - The document.
 * @param [variables] - Its variables.
 * @param [token] - A session to send as the bearer.
 * @returns Its `data`.
 */
async function ok(query: string, variables: Record<string, unknown> = {}, token?: string) {
  const body = await gql(query, variables, token);
  expect(body.errors).toBeUndefined();
  return body.data;
}

/**
 * Runs an operation that should fail once.
 *
 * @param query - The document.
 * @param [variables] - Its variables.
 * @param [token] - A session to send as the bearer.
 * @returns The error's message, code and reason.
 */
async function refused(query: string, variables: Record<string, unknown> = {}, token?: string) {
  const body = await gql(query, variables, token);
  expect(body.errors).toHaveLength(1);
  const [error] = body.errors;
  return { message: error.message as string, code: error.extensions?.code, reason: error.extensions?.reason };
}

/**
 * Makes an account the instance's admin, as the first sign-up would have.
 *
 * @param email - Their address.
 * @returns Their id and a session for them.
 */
async function makeAdmin(email: string): Promise<{ id: string; token: string }> {
  const id = await createUser(db, email);
  await db.update(users).set({ isAdmin: true, emailVerified: true }).where(eq(users.id, id));
  return { id, token: await createSessionToken(auth, id) };
}

/**
 * Makes an account that is not the admin.
 *
 * @param email - Their address.
 * @returns Their id and a session for them.
 */
async function makeMember(email: string): Promise<{ id: string; token: string }> {
  const id = await createUser(db, email);
  return { id, token: await createSessionToken(auth, id) };
}

/**
 * Reads the OIDC providers the login page offers.
 *
 * @returns Their ids.
 */
async function offered(): Promise<string[]> {
  const { authConfig } = await ok(CONFIG);
  return authConfig.ssoProviders.map((provider: { providerId: string }) => provider.providerId);
}

/**
 * Builds an auth instance whose server started longer ago than the setup window lasts.
 *
 * @returns The instance.
 */
function lateAuth(): Auth {
  const startedAt = new Date(Date.now() - (AUTH_DEFAULTS.ssoSetupWindowMinutes + 1) * MS_PER_MINUTE);
  return createTestAuth(db, { startedAt }).auth;
}

describe('pairSso', () => {
  it('registers the callback as the redirect URI and offers the button without a restart', async () => {
    expect(await offered()).toEqual([]);
    expect((await ok(SETUP)).ssoSetup).toMatchObject({
      providers: [],
      canPair: true,
      maxProviders: AUTH_DEFAULTS.oidcMaxProviders,
    });

    const { pairSso } = await ok(PAIR, { url: dcr.setupUrl(SETUP_TOKEN, NAME) });
    expect(pairSso).toEqual({ canPair: true, providers: [{ providerId: NAME, name: NAME, source: SsoSource.Paired }] });

    expect(dcr.registrations).toEqual([
      {
        authorization: `Bearer ${SETUP_TOKEN}`,
        body: expect.objectContaining({
          client_name: 'Ravocal',
          redirect_uris: [`${appUrl}${SSO_CALLBACK_PATH}/${NAME}`],
          token_endpoint_auth_method: 'client_secret_basic',
        }),
      },
    ]);
    expect((await ok(SETUP)).ssoSetup.providers).toEqual([
      {
        providerId: NAME,
        name: NAME,
        source: SsoSource.Paired,
        issuer: dcr.issuer,
        redirectUri: `${appUrl}${SSO_CALLBACK_PATH}/${NAME}`,
      },
    ]);
    expect((await ok(CONFIG)).authConfig.ssoProviders).toEqual([
      { providerId: NAME, name: NAME, signInUrl: ssoSignInUrl(NAME) },
    ]);

    // The running server's sign-in now goes to the provider, as the registered client.
    const authorize = locationOf(await fetch(ssoSignInUrl(NAME), { redirect: 'manual' }));
    expect(`${authorize.origin}${authorize.pathname}`).toBe(`${dcr.issuer}/auth`);
    expect(authorize.searchParams.get('client_id')).toBe(REGISTERED.clientId);
  });

  it('names a provider whose setup URL names none SSO', async () => {
    const { pairSso } = await ok(PAIR, { url: dcr.setupUrl() });
    expect(pairSso.providers).toEqual([{ providerId: 'sso', name: AUTH_DEFAULTS.oidcName, source: SsoSource.Paired }]);
  });

  it('refuses an http:// setup URL on a public host in production, before anything is sent', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    expect(await refused(PAIR, { url: `http://id.example.com/oidc#setup=${SPENT_TOKEN}` })).toMatchObject({
      code: ErrorCode.BadUserInput,
      reason: PairingFailure.BadUrl,
    });
    // A provider on this machine still pairs over http://.
    await ok(PAIR, { url: dcr.setupUrl() });
  });

  it('says a spent setup URL is expired, and keeps nothing', async () => {
    const error = await refused(PAIR, { url: dcr.setupUrl(SPENT_TOKEN) });
    expect(error).toMatchObject({ code: ErrorCode.BadUserInput, reason: PairingFailure.Expired });
    expect(await offered()).toEqual([]);
  });

  it("passes on the provider's reason for refusing the registration", async () => {
    dcr.answer = 'badRedirect';
    const error = await refused(PAIR, { url: dcr.setupUrl() });
    expect(error).toMatchObject({ code: ErrorCode.BadUserInput, reason: PairingFailure.Refused });
    expect(error.message).toContain(BAD_REDIRECT_DESCRIPTION);
  });

  it('says when the provider is rate limiting, as TOO_MANY_REQUESTS', async () => {
    dcr.answer = 'rateLimited';
    expect(await refused(PAIR, { url: dcr.setupUrl() })).toMatchObject({
      code: ErrorCode.TooManyRequests,
      reason: PairingFailure.RateLimited,
    });
  });

  it('refuses a discovery document naming another issuer before the token is sent', async () => {
    dcr.claimedIssuer = 'https://evil.example.com/oidc';
    expect(await refused(PAIR, { url: dcr.setupUrl() })).toMatchObject({
      code: ErrorCode.BadUserInput,
      reason: PairingFailure.NotAProvider,
    });
    expect(dcr.registrations).toEqual([]);
  });

  it('says nothing answers at an unreachable URL', async () => {
    expect(await refused(PAIR, { url: 'http://127.0.0.1:1/oidc#setup=abc' })).toMatchObject({
      code: ErrorCode.BadUserInput,
      reason: PairingFailure.NotAProvider,
    });
  });

  it('says a provider without a registration endpoint cannot pair, and refuses what is not a setup URL', async () => {
    dcr.canRegister = false;
    expect(await refused(PAIR, { url: dcr.setupUrl() })).toMatchObject({ reason: PairingFailure.NoRegistration });
    for (const url of ['  ', 'not a url', 'https://id.example.com/oidc']) {
      expect(await refused(PAIR, { url })).toMatchObject({
        code: ErrorCode.BadUserInput,
        reason: PairingFailure.BadUrl,
      });
    }
    expect(dcr.registrations).toEqual([]);
  });

  it('will not pair the same issuer twice', async () => {
    await ok(PAIR, { url: dcr.setupUrl() });
    expect(await refused(PAIR, { url: dcr.setupUrl(SETUP_TOKEN, 'again') })).toMatchObject({
      code: ErrorCode.Conflict,
      reason: 'ALREADY_PAIRED',
    });
    expect(dcr.registrations).toHaveLength(1);
  });

  it('pairs a second provider beside the first, and the login page offers both', async () => {
    const second = await startFakeDcr();
    try {
      await ok(PAIR, { url: dcr.setupUrl(SETUP_TOKEN, NAME) });
      const { pairSso } = await ok(PAIR, { url: second.setupUrl(SETUP_TOKEN, 'keycloak') });
      expect(pairSso.providers.map((each: { providerId: string }) => each.providerId).sort()).toEqual([
        NAME,
        'keycloak',
      ]);
      expect((await offered()).sort()).toEqual([NAME, 'keycloak']);
    } finally {
      await second.close();
    }
  });

  it(`refuses a provider past the limit of ${AUTH_DEFAULTS.oidcMaxProviders}`, async () => {
    const others = await Promise.all(Array.from({ length: AUTH_DEFAULTS.oidcMaxProviders - 1 }, () => startFakeDcr()));
    try {
      // In process, each with a limiter of its own: this many pairings from one address would reach the throttle.
      for (const [index, each] of [dcr, ...others].entries()) {
        await createClient(db, null, { auth }).expectOk(PAIR, { url: each.setupUrl(SETUP_TOKEN, `provider-${index}`) });
      }
      // Refused before anything is asked of the provider, so nothing has to answer at this one.
      const error = await createClient(db, null, { auth }).expectError(PAIR, {
        url: 'http://127.0.0.1:1/oidc#setup=abc',
      });
      expect(error).toMatchObject({ code: ErrorCode.Conflict, extensions: { reason: 'TOO_MANY_PROVIDERS' } });
      expect(await offered()).toHaveLength(AUTH_DEFAULTS.oidcMaxProviders);
    } finally {
      await Promise.all(others.map((each) => each.close()));
    }
  });
});

describe('who may pair', () => {
  it('is anyone while nobody has an account and the setup window is open', async () => {
    const { ssoSetup } = await ok(SETUP);
    expect(ssoSetup.canPair).toBe(true);
    expect(new Date(ssoSetup.setupWindowEndsAt).getTime()).toBe(auth.setupWindow.endsAt.getTime());
    await ok(PAIR, { url: dcr.setupUrl() });
  });

  it('is nobody signed out once the setup window has closed, and says what to do instead', async () => {
    const late = lateAuth();
    const anonymous = createClient(db, null, { auth: late });
    const { ssoSetup } = await anonymous.expectOk(SETUP);
    expect(ssoSetup.canPair).toBe(false);
    expect(new Date(ssoSetup.setupWindowEndsAt).getTime()).toBe(late.setupWindow.endsAt.getTime());

    const error = await anonymous.expectError(PAIR, { url: dcr.setupUrl() });
    expect(error).toMatchObject({ code: ErrorCode.Forbidden, extensions: { reason: SETUP_WINDOW_CLOSED } });
    expect(error.message).toMatch(/Restart the server/);
    expect(error.message).toMatch(/Settings/);
    expect(dcr.registrations).toEqual([]);
  });

  it('is only the admin once anyone has an account, at any time', async () => {
    const admin = await makeAdmin('admin@example.com');
    const member = await makeMember('member@example.com');

    for (const token of [undefined, member.token]) {
      expect((await ok(SETUP, {}, token)).ssoSetup).toMatchObject({ canPair: false, setupWindowEndsAt: null });
      expect(await refused(PAIR, { url: dcr.setupUrl() }, token)).toEqual({
        code: ErrorCode.Forbidden,
        reason: 'NOT_ALLOWED_TO_PAIR',
        message: 'Only the admin can change how people sign in.',
      });
    }
    expect(dcr.registrations).toEqual([]);

    // The window is only for an instance nobody has signed in to: the admin pairs long after it closed.
    const late = lateAuth();
    const asAdmin = createClient(db, admin.id, { auth: late, headers: bearer(admin.token) });
    await asAdmin.expectOk(PAIR, { url: dcr.setupUrl() });
    expect((await ok(SETUP, {}, admin.token)).ssoSetup.providers).toMatchObject([{ issuer: dcr.issuer }]);
    // Everyone sees the button; only the admin sees where it goes.
    expect((await ok(SETUP, {}, member.token)).ssoSetup.providers).toMatchObject([{ issuer: null }]);
    expect((await refused(UNPAIR, { id: 'sso' }, member.token)).code).toBe(ErrorCode.Forbidden);
    expect(await offered()).toEqual(['sso']);
  });

  it('opens the window for the configured minutes from the start', async () => {
    const startedAt = new Date('2026-01-01T00:00:00Z');
    const window = openSetupWindow(startedAt);
    expect(window.endsAt.getTime() - startedAt.getTime()).toBe(AUTH_DEFAULTS.ssoSetupWindowMinutes * MS_PER_MINUTE);
    expect(isSetupWindowOpen(window, new Date(window.endsAt.getTime() - 1))).toBe(true);
    expect(isSetupWindowOpen(window, window.endsAt)).toBe(false);
    expect(await mayChangeSignIn(db, null, window, startedAt)).toBe(true);
    expect(await mayChangeSignIn(db, null, window, window.endsAt)).toBe(false);
  });
});

describe('the sign-in throttle', () => {
  /**
   * Builds an anonymous caller whose address may change sign-in once per flow.
   *
   * @returns The caller, in process, on the running server's auth instance.
   */
  const throttled = () => createClient(db, null, { auth, limiter: createRateLimiter({ maxAttempts: 1 }) });

  it('refuses pairSso past the budget before anything reaches the provider', async () => {
    const caller = throttled();
    expect((await caller.expectError(PAIR, { url: 'not a url' })).code).toBe(ErrorCode.BadUserInput);
    expect((await caller.expectError(PAIR, { url: dcr.setupUrl() })).code).toBe(ErrorCode.TooManyRequests);
    expect(dcr.registrations).toEqual([]);
    expect(await offered()).toEqual([]);
  });

  it('refuses unpairSso past its own budget', async () => {
    const caller = throttled();
    await caller.expectError(PAIR, { url: 'not a url' });
    expect((await caller.expectError(UNPAIR, { id: 'nothing' })).code).toBe(ErrorCode.NotFound);
    expect((await caller.expectError(UNPAIR, { id: 'nothing' })).code).toBe(ErrorCode.TooManyRequests);
  });
});

describe('unpairSso', () => {
  it('deletes the client at the provider with its registration token, and takes the button away', async () => {
    await ok(PAIR, { url: dcr.setupUrl(SETUP_TOKEN, NAME) });
    expect((await ok(UNPAIR, { id: NAME })).unpairSso).toEqual({ providers: [] });
    expect(dcr.deletions).toEqual([`Bearer ${REGISTRATION_TOKEN}`]);
    expect(await offered()).toEqual([]);

    // A button the login page still showed sends the browser back there, saying the provider is gone.
    const start = locationOf(await fetch(ssoSignInUrl(NAME), { redirect: 'manual' }));
    expect(start.pathname).toBe('/login');
    expect(start.searchParams.get('error')).toBe(SsoError.Off);
  });

  it('removes only the provider it names', async () => {
    const second = await startFakeDcr();
    try {
      await ok(PAIR, { url: dcr.setupUrl(SETUP_TOKEN, NAME) });
      await ok(PAIR, { url: second.setupUrl(SETUP_TOKEN, 'keycloak') });
      expect((await ok(UNPAIR, { id: 'keycloak' })).unpairSso).toEqual({ providers: [{ providerId: NAME }] });
      expect(dcr.deletions).toEqual([]);
      expect(second.deletions).toHaveLength(1);
    } finally {
      await second.close();
    }
  });

  it('answers NOT_FOUND for an id no provider has', async () => {
    expect(await refused(UNPAIR, { id: 'nothing' })).toMatchObject({
      code: ErrorCode.NotFound,
      reason: 'NO_SUCH_PROVIDER',
    });
  });

  it('counts a client the provider no longer has (404) as gone', async () => {
    await ok(PAIR, { url: dcr.setupUrl() });
    dcr.deleteStatus = HttpStatus.NotFound;
    await ok(UNPAIR, { id: 'sso' });
    expect(await offered()).toEqual([]);
    expect(logged.filter((line) => line.startsWith('[sso]'))).toEqual([]);
  });

  it('forgets the pairing even when the provider refuses to delete the client, and warns', async () => {
    await ok(PAIR, { url: dcr.setupUrl() });
    dcr.deleteStatus = HttpStatus.InternalServerError;
    await ok(UNPAIR, { id: 'sso' });
    expect(await offered()).toEqual([]);
    expect(logged).toContainEqual(expect.stringMatching(/^\[sso\] the provider did not delete the client for sso/));
  });

  it('is the admin’s once anyone has an account', async () => {
    await ok(PAIR, { url: dcr.setupUrl() });
    await makeAdmin('admin@example.com');
    const member = await makeMember('member@example.com');
    expect((await refused(UNPAIR, { id: 'sso' }, member.token)).code).toBe(ErrorCode.Forbidden);
    expect(await offered()).toEqual(['sso']);
  });
});

describe('beside a provider set in the environment', () => {
  // As the real instance writes it from OIDC_*, at the first request of an instance that pins it.
  beforeEach(async () => {
    await db.insert(ssoProviders).values({
      providerId: 'oidc',
      issuer: 'https://env.example.com/oidc',
      domain: 'env.example.com',
      name: 'Company SSO',
      source: 'env',
      oidcConfig: JSON.stringify({ clientId: 'ravocal', clientSecret: 'secret' }),
    });
  });

  it('is listed with its redirect URI, and offered on the login page', async () => {
    expect((await ok(SETUP)).ssoSetup.providers).toEqual([
      expect.objectContaining({
        providerId: 'oidc',
        name: 'Company SSO',
        source: SsoSource.Env,
        redirectUri: `${appUrl}${SSO_CALLBACK_PATH}/oidc`,
      }),
    ]);
    expect((await ok(CONFIG)).authConfig.ssoProviders).toEqual([
      { providerId: 'oidc', name: 'Company SSO', signInUrl: ssoSignInUrl('oidc') },
    ]);
  });

  it('cannot be unpaired from the app', async () => {
    const admin = await makeAdmin('admin@example.com');
    expect(await refused(UNPAIR, { id: 'oidc' }, admin.token)).toMatchObject({
      code: ErrorCode.Forbidden,
      reason: 'SET_BY_ENVIRONMENT',
    });
    expect(await offered()).toEqual(['oidc']);
  });

  it('leaves room for paired providers beside it, under ids of their own', async () => {
    await ok(PAIR, { url: dcr.setupUrl(SETUP_TOKEN, 'oidc') });
    expect((await offered()).sort()).toEqual(['oidc', 'oidc-2']);
  });
});

describe('the setup token', () => {
  it('is never stored, logged or answered, whether pairing works or fails', async () => {
    await refused(PAIR, { url: dcr.setupUrl(SPENT_TOKEN) });
    dcr.claimedIssuer = 'https://evil.example.com/oidc';
    await refused(PAIR, { url: dcr.setupUrl() });
    dcr.claimedIssuer = dcr.issuer;
    await ok(PAIR, { url: dcr.setupUrl() });
    const rows = await db.select().from(ssoProviders);
    expect(JSON.stringify(rows)).not.toContain(SETUP_TOKEN);
    // afterEach checks every line logged and every response sent.
    expect(logged.length + responses.length).toBeGreaterThan(0);
  });
});

/**
 * Walks the browser through a sign-in with a paired provider: the start route, the provider, the callback.
 *
 * @param providerId - The provider.
 * @returns Where the callback sent the browser.
 */
async function signInWithPaired(providerId: string): Promise<URL> {
  const start = await fetch(ssoSignInUrl(providerId), { redirect: 'manual' });
  const authorizeUrl = locationOf(start).toString();
  const redirectUri = new URL(authorizeUrl).searchParams.get('redirect_uri') ?? '';
  expect(redirectUri).toBe(`${appUrl}${SSO_CALLBACK_PATH}/${providerId}`);
  const { code, state } = dcr.oidc.authorize(authorizeUrl);
  const back = new URL(redirectUri);
  back.searchParams.set('code', code);
  back.searchParams.set('state', state);
  back.searchParams.set('iss', dcr.issuer);
  return locationOf(await fetch(back, { redirect: 'manual', headers: { cookie: cookiesFrom(start) } }));
}

/**
 * Swaps the one-time token a sign-in landed with for its session, as the app's /auth/sso page does.
 *
 * @param location - Where the callback sent the browser.
 * @returns The session's token and user.
 */
async function verified(location: URL): Promise<{ token: string; userId: string }> {
  expect(`${location.origin}${location.pathname}`).toBe(`${appUrl}/auth/sso`);
  const { verifyOneTimeToken } = await ok(VERIFY, { token: location.searchParams.get('token') });
  return verifyOneTimeToken;
}

/**
 * Reads the providers a user has connected.
 *
 * @param userId - The user.
 * @returns Their account rows' provider ids.
 */
async function providersOf(userId: string): Promise<string[]> {
  const rows = await db.select().from(accounts).where(eq(accounts.userId, userId));
  return rows.map((row: { providerId: string }) => row.providerId);
}

describe('signing in with a paired provider', () => {
  it('lands on /auth/sso with a one-time token that verifyOneTimeToken swaps for a session', async () => {
    await ok(PAIR, { url: dcr.setupUrl(SETUP_TOKEN, NAME) });
    const session = await verified(await signInWithPaired(NAME));
    const { getSession } = await ok(ME, {}, session.token);
    expect(getSession.user).toEqual({ id: session.userId, email: 'ada@example.com', name: 'Ada' });
    expect(await providersOf(session.userId)).toEqual([NAME]);
    // The instance's first account, so its admin, who can now unpair it.
    expect(await isAdmin(db, session.userId)).toBe(true);
    expect((await ok(SETUP, {}, session.token)).ssoSetup).toMatchObject({ canPair: true, setupWindowEndsAt: null });
  });

  it.each([
    ['preferred_username', { preferred_username: 'ada.l' }, 'ada.l'],
    ["the address's local part", {}, 'ada'],
  ])('names a reader the provider gives no name by %s', async (_by, claims, name) => {
    dcr.oidc.profile = { sub: 'o-ada', email: 'ada@example.com', email_verified: true, ...claims };
    await ok(PAIR, { url: dcr.setupUrl(SETUP_TOKEN, NAME) });
    const session = await verified(await signInWithPaired(NAME));
    expect((await ok(ME, {}, session.token)).getSession.user.name).toBe(name);
  });

  it('signs in to the account that has the address when the provider checked it', async () => {
    const admin = await makeAdmin('ada@example.com');
    await ok(PAIR, { url: dcr.setupUrl(SETUP_TOKEN, NAME) }, admin.token);
    expect((await verified(await signInWithPaired(NAME))).userId).toBe(admin.id);
    expect(await providersOf(admin.id)).toEqual([NAME]);
  });

  it.each([
    ['says it did not check it', { email_verified: false }],
    ['does not say', {}],
  ])('refuses an address an account already has when the provider %s', async (_says, claims) => {
    const admin = await makeAdmin('ada@example.com');
    await ok(PAIR, { url: dcr.setupUrl(SETUP_TOKEN, NAME) }, admin.token);
    dcr.oidc.profile = { sub: 'o-mallory', email: 'ada@example.com', name: 'Mallory', ...claims };
    const location = await signInWithPaired(NAME);
    expect(location.pathname).toBe('/login');
    // @better-auth/sso's wording of better-auth's account_not_linked; the login page knows both.
    expect(location.searchParams.get('error')).toBe('account not linked');
    expect(await providersOf(admin.id)).toEqual([]);
  });

  it('signs in as a client the provider registered to send its secret in the form', async () => {
    dcr.authMethod = 'client_secret_post';
    await ok(PAIR, { url: dcr.setupUrl(SETUP_TOKEN, NAME) });
    const session = await verified(await signInWithPaired(NAME));
    expect(await providersOf(session.userId)).toEqual([NAME]);
  });

  it('makes an account with the address not yet confirmed when the provider did not check a new address', async () => {
    await ok(PAIR, { url: dcr.setupUrl(SETUP_TOKEN, NAME) });
    dcr.oidc.profile = { sub: 'o-ada', email: 'ada@example.com', name: 'Ada', email_verified: false };
    const session = await verified(await signInWithPaired(NAME));
    const [user] = await db.select().from(users).where(eq(users.id, session.userId));
    expect(user).toMatchObject({ email: 'ada@example.com', emailVerified: false });
  });
});
