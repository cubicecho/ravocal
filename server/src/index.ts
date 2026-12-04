import './core/preflight.ts';

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { closeDatabase, db } from '@cubicecho/ravocal-db';
import { waitForDatabase } from '@cubicecho/ravocal-db/wait';
import { errorMessage } from '@cubicecho/server-kit/graphql';
import { stopOnSignals } from '@cubicecho/server-kit/http';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { hasUsers } from './auth/admin.ts';
import { type Auth, createAuth, sendsMagicLinks } from './auth/better-auth.ts';
import {
  appUrl,
  dbConnectTimeoutMs,
  envOidcProvider,
  oidcRedirectUri,
  port,
  providerRedirectUri,
  secureLocalNet,
  serverUrl,
} from './core/config.ts';
import { createApp } from './http/app.ts';
import { movePairing, PairingMove } from './sso/migrate.ts';

/** Postgres's port, shown when DATABASE_URL names none. */
const DEFAULT_POSTGRES_PORT = '5432';
/** Every interface. The container's port mapping decides who can reach it. */
const LISTEN_HOST = '0.0.0.0';

// Captured first, before the database is waited for: the setup window (auth/admin.ts) runs from here.
const startedAt = new Date();
const __dirname = dirname(fileURLToPath(import.meta.url));

/**
 * Says at boot how people sign in: each provider and the redirect URI to register with it, whether a new instance can
 * be set up from its login page, and when nobody can sign in at all.
 *
 * @param auth - The auth instance, whose setup window opened at boot.
 * @param oidcCount - How many OIDC providers there are, the environment's and paired ones.
 * @param isNew - Whether nobody has an account yet.
 */
function describeSignIn(auth: Auth, oidcCount: number, isNew: boolean): void {
  for (const provider of auth.providers) {
    console.log(`[auth] sign-in with ${provider.name}; redirect URI ${providerRedirectUri(provider.id)}`);
  }
  const oidc = envOidcProvider();
  if (oidc !== null) {
    // The redirect URI is the one thing an operator has to copy into the provider, exactly. It moved with
    // @better-auth/sso, so an instance from before has to register this one.
    console.log(`[sso] sign-in with ${oidc.name} (${oidc.issuer}); register the redirect URI ${oidcRedirectUri()}`);
  }
  if (isNew) {
    const endsAt = auth.setupWindow.endsAt.toISOString();
    console.log(`[sso] nobody has an account yet: a provider can be paired from the login page until ${endsAt}`);
  }
  if (secureLocalNet()) {
    console.warn('[auth] SECURE_LOCAL_NET is on: any email signs in without a link. Private networks only.');
  } else if (sendsMagicLinks(auth) === false && auth.providers.length === 0 && oidcCount === 0) {
    console.warn(
      '[auth] nobody can sign in: set SMTP_URL to email sign-in links, GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET or FACEBOOK_CLIENT_ID and FACEBOOK_CLIENT_SECRET for a provider, OIDC_ISSUER, OIDC_CLIENT_ID and OIDC_CLIENT_SECRET or pair a provider from the login page, or SECURE_LOCAL_NET=true on a private network.',
    );
  }
}

try {
  await waitForDatabase(db, { connectTimeoutMs: dbConnectTimeoutMs() });
} catch (error) {
  const { hostname, port: urlPort } = new URL(process.env.DATABASE_URL ?? '');
  const dbPort = urlPort === '' ? DEFAULT_POSTGRES_PORT : urlPort;
  console.error(`[db] cannot reach Postgres at ${hostname}:${dbPort}: ${errorMessage(error)}`);
  console.error('[db] check DATABASE_URL in .env, and that `npm run db:up` has started it.');
  process.exit(1);
}

// At boot, so a fresh database is set up by starting the server.
await migrate(db, { migrationsFolder: join(__dirname, '../../db/drizzle') });

// After migrate, and before the auth instance: a pairing kept the old way moves to the providers table, so the
// pairing plugin trusts it from the first request.
const pairing = await movePairing(db);
if (pairing.move === PairingMove.Moved) {
  console.log(`[sso] moved the paired OIDC provider to the providers table as "${pairing.providerId}"`);
} else if (pairing.move === PairingMove.Dropped) {
  console.warn(
    `[sso] the paired OIDC provider could not be moved, so it is unpaired: ${pairing.reason} Pair it again.`,
  );
} else if (pairing.move === PairingMove.Deferred) {
  console.warn(
    `[sso] the paired OIDC provider could not be moved yet (${pairing.reason}); trying again at the next start.`,
  );
}
// The only instance that passes `pinned`: it writes the environment's provider, or removes one an earlier boot wrote.
const auth = createAuth(db, { startedAt, pinned: envOidcProvider() });
// Building the instance reads nothing. The pairing plugin reads the providers table at its first request, so this one
// makes it now: a bad table, or a clash over the `oidc` id, stops the boot here rather than at the first sign-in.
const { providers: oidcProviders } = await auth.api.listOidcProviders({ headers: new Headers() });
const isNew = (await hasUsers(db)) === false;
const app = createApp({ db, auth, staticDir: join(__dirname, '../../app/dist') });

const server = app.listen(port(), LISTEN_HOST, (error) => {
  if (error !== undefined) {
    console.error(`[server] cannot listen on port ${port()}: ${errorMessage(error)}`);
    process.exit(1);
  }
  console.log(`[server] ready on port ${port()}: GraphQL at /graphql, health at /healthz`);
  console.log(`[server] links in emails point at ${appUrl()}, provider sign-in at ${serverUrl()}`);
  describeSignIn(auth, oidcProviders.length, isNew);
});
stopOnSignals(server, { after: closeDatabase });
