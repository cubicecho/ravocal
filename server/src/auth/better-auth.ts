import { oidcPairingPlugins, type PinnedProvider } from '@cubicecho/better-auth-oidc-pairing';
import type { DB } from '@cubicecho/ravocal-db';
import { accounts, sessions, ssoProviders, users, verifications } from '@cubicecho/ravocal-db/schema';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { bearer, magicLink, oneTimeToken } from 'better-auth/plugins';
import {
  appUrl,
  authSecret,
  OIDC_PROVIDER_ID,
  type ProviderConfig,
  providerConfigs,
  serverUrl,
  smtpConfigured,
} from '../core/config.ts';
import { SECONDS_PER_DAY, SECONDS_PER_MINUTE } from '../core/consts.ts';
import { AUTH_DEFAULTS, type AuthSettings } from '../core/defaults.ts';
import { claimFirstAdmin, mayChangeSignIn, openSetupWindow } from './admin.ts';
import { sendMagicLinkEmail } from './email.ts';
import { PROVIDER_ENDPOINTS, type ProviderEndpoints, providersPlugin } from './providers.ts';
import { revokeUnprovenAccess } from './unproven-access.ts';

/** What the app asks an OIDC provider to call it when it registers. */
const CLIENT_NAME = 'Ravocal';

/** better-auth's id for the magic-link plugin. */
const MAGIC_LINK_PLUGIN_ID = 'magic-link';

/** Where a sign-in link lands in the app, which spends its token through `magicLinkVerify`. */
export const MAGIC_LINK_PATH = '/auth/verify';
/** The app's sign-in page, which reads `?error=` and says why a provider's sign-in failed. */
export const LOGIN_PATH = '/login';
/** The app's page that spends the one-time token a provider's sign-in ends with. */
export const SIGNED_IN_PATH = '/auth/sso';

/** What delivering one sign-in link is given. */
export interface MagicLink {
  email: string;
  /** The link to the app, with the token in its query. */
  url: string;
  token: string;
}

/** Overrides for tests. Production uses the defaults. */
export interface AuthOptions {
  /** What better-auth signs with. The default is `authSecret()`. */
  secret?: string;
  /**
   * Delivers a sign-in link; tests pass a fake that captures it. The default is `sendMagicLinkEmail` when SMTP is
   * configured, and no links at all otherwise.
   */
  sendMagicLink?: (link: MagicLink) => Promise<void>;
  /** Google and Facebook, as set up. The default is `providerConfigs()`, the environment's. */
  providers?: readonly ProviderConfig[];
  /**
   * The OIDC provider set in the environment, or null for none, which removes one an earlier boot wrote. Only the real
   * instance passes it (index.ts, from `envOidcProvider()`). Left out, the environment's row is not touched at all,
   * which is what an instance built only to describe the GraphQL fields (endpoints.ts, also at codegen) needs: `null`
   * there would delete the real one. Every instance over one database must agree on it.
   */
  pinned?: PinnedProvider | null;
  /**
   * When the server started, which opens the setup window (admin.ts). `index.ts` passes the time it captured at boot;
   * a test passes one long ago to play an instance whose window has closed.
   *
   * @defaultValue now
   */
  startedAt?: Date;
  /** Where the providers are reached. Tests point them at a stand-in; the default is the real ones. */
  providerEndpoints?: ProviderEndpoints;
  /** Settings that replace `AUTH_DEFAULTS`, so a test can shorten a lifetime or a timeout. */
  settings?: Partial<AuthSettings>;
}

/**
 * Builds the better-auth instance. Server code calls `auth.api.*`, and of its REST routes only a provider's start and
 * callback are served (http/sso.ts). Building it reads nothing from the database; the pairing plugin reads the OIDC
 * providers at its first request (index.ts makes one at boot). It is built once and never rebuilt: a pairing is a row.
 *
 * @param db - The database users, sessions and pending links are kept in.
 * @param [options] - Test overrides.
 * @returns The auth instance.
 */
export function createAuth(
  db: DB,
  {
    secret = authSecret(),
    sendMagicLink,
    providers = providerConfigs(),
    providerEndpoints = PROVIDER_ENDPOINTS,
    pinned,
    startedAt = new Date(),
    settings: overrides = {},
  }: AuthOptions = {},
) {
  const settings = { ...AUTH_DEFAULTS, ...overrides };
  const setupWindow = openSetupWindow(startedAt);
  const smtpDelivery = smtpConfigured() ? sendMagicLinkEmail : undefined;
  const deliver = sendMagicLink ?? smtpDelivery;
  const magicLinkPlugins =
    deliver === undefined
      ? []
      : [
          magicLink({
            // better-auth takes seconds.
            expiresIn: settings.magicLinkTtlMinutes * SECONDS_PER_MINUTE,
            storeToken: 'hashed',
            // Links go to the app, which calls magicLinkVerify over GraphQL. The REST verify route is not mounted.
            sendMagicLink: ({ email, token }) =>
              deliver({ email, token, url: `${appUrl()}${MAGIC_LINK_PATH}?token=${encodeURIComponent(token)}` }),
          }),
        ];

  const auth = betterAuth({
    // The rc drizzle instance is keyed by relations, so the adapter cannot discover tables itself.
    database: drizzleAdapter(db, {
      provider: 'pg',
      schema: {
        user: users,
        session: sessions,
        account: accounts,
        verification: verifications,
        ssoProvider: ssoProviders,
      },
    }),
    secret,
    // A provider's callback is served here (http/sso.ts), so its redirect URI is built from this.
    baseURL: serverUrl(),
    // So a provider's sign-in may finish on the app's pages, wherever they are served from. The pairing plugin adds
    // each OIDC provider's origins beside it, as providers come and go.
    trustedOrigins: [new URL(appUrl()).origin],
    advanced: { database: { generateId: 'uuid' } },
    session: { expiresIn: settings.sessionTtlDays * SECONDS_PER_DAY },
    account: {
      accountLinking: {
        enabled: true,
        // No provider is trusted by name: a sign-in reaches the account that has its address only when the provider
        // says it checked the address (Google's email_verified, providers.ts, and an OIDC provider's, which
        // @better-auth/sso reads as false when it is missing; Facebook never does). So a checked address reaches an
        // account made under SECURE_LOCAL_NET too, whose address nobody checked. One rule, whichever providers are set
        // up. The pairing plugin defaults this to false as well; stated here, Ravocal's own setting is the one that holds.
        requireLocalEmailVerified: false,
        // Connecting a provider in Settings links it to the signed-in reader, whatever address it has.
        allowDifferentEmails: true,
        // Ravocal keeps its own rule on the last way to sign in (unlinkAccount in endpoints.ts).
        allowUnlinkingAll: true,
      },
    },
    databaseHooks: {
      // When an address is first proven, the ways in it did not vouch for stop working (unproven-access.ts).
      ...revokeUnprovenAccess,
      user: {
        ...revokeUnprovenAccess.user,
        // Every way an account is made (a link, SECURE_LOCAL_NET, a provider) goes through better-auth's adapter, so
        // this is the one place the first one becomes the admin (admin.ts). A new OIDC account's name is the pairing
        // plugin's to give (its `name`, else `preferred_username`, else the address's local part), so nothing here
        // fills a blank one in.
        create: { after: async (user) => claimFirstAdmin(db, user.id) },
      },
    },
    // Where a callback goes when it cannot tell where the sign-in came from: the login page, which says so.
    onAPIError: { errorURL: `${appUrl()}${LOGIN_PATH}` },
    plugins: [
      // bearer: sign-in answers with the session token, and the client sends it back as `Authorization: Bearer`.
      bearer(),
      // How a Google or Facebook sign-in reaches the app: the callback mints one (http/sso.ts), and /auth/sso spends it
      // over GraphQL. The session never rides in a URL or a cookie.
      oneTimeToken({
        expiresIn: settings.oneTimeTokenTtlMinutes,
        storeToken: 'hashed',
        disableClientRequest: true,
        disableSetSessionCookie: true,
      }),
      ...(providers.length === 0 ? [] : [providersPlugin(providers, providerEndpoints, settings)]),
      // OIDC providers: the environment's (OIDC_ISSUER) and any paired from a setup URL. A sign-in ends on /auth/sso
      // with a one-time token of the plugin's, which verifyOneTimeToken spends too (endpoints.ts). Who may pair is
      // `mayChangeSignIn`'s alone, because any provider can vouch for an address an account has.
      ...oidcPairingPlugins({
        clientName: CLIENT_NAME,
        canPair: ({ userId }) => mayChangeSignIn(db, userId, setupWindow),
        // Spread in only when given: a key set to undefined would still count as "given" to a later reader.
        ...(pinned === undefined ? {} : { pinned }),
        signedInURL: `${appUrl()}${SIGNED_IN_PATH}`,
        errorURL: `${appUrl()}${LOGIN_PATH}`,
        settings: {
          handOffTokenTtlMinutes: settings.oneTimeTokenTtlMinutes,
          providerTimeoutMs: settings.oidcPairingTimeoutMs,
          providerName: settings.oidcName,
          maxPairedProviders: settings.oidcMaxProviders,
          pinnedProviderId: OIDC_PROVIDER_ID,
        },
      }),
      ...magicLinkPlugins,
    ],
  });
  // Both travel with the instance they describe: the window its `canPair` is checked against, so what the login page
  // is told (sso/resolvers.ts) is that same window, and the Google and Facebook clients its genericOAuth was built with.
  return Object.assign(auth, { setupWindow, providers });
}

/** The better-auth instance `createAuth` builds, plugins included, with its setup window and Google and Facebook. */
export type Auth = ReturnType<typeof createAuth>;

/**
 * Whether this instance emails sign-in links.
 *
 * @param auth - The auth instance.
 * @returns true when it was built with a way to deliver them.
 */
export function sendsMagicLinks(auth: Auth): boolean {
  return auth.options.plugins.some((plugin) => plugin.id === MAGIC_LINK_PLUGIN_ID);
}

/**
 * Picks out the cookies better-auth set that are not the session's. Ravocal's session is a bearer token, never a
 * cookie, but a provider's state cookie has to reach the browser for its callback to be accepted.
 *
 * @param auth - The auth instance that set them.
 * @param headers - The headers of what it answered.
 * @returns The `Set-Cookie` values to send on, the session's left out.
 */
export async function nonSessionCookies(auth: Auth, headers: Headers): Promise<string[]> {
  const { authCookies } = await auth.$context;
  const sessionCookies = new Set([authCookies.sessionToken.name, authCookies.sessionData.name]);
  return headers.getSetCookie().filter((cookie) => sessionCookies.has(cookie.slice(0, cookie.indexOf('='))) === false);
}

/**
 * Reads who a request's session belongs to.
 *
 * @param auth - The auth instance.
 * @param headers - The request's headers, carrying `Authorization: Bearer`.
 * @returns The user's id, or null when there is no live session.
 */
export async function sessionUserId(auth: Auth, headers: Headers): Promise<string | null> {
  const session = await auth.api.getSession({ headers });
  return session?.user.id ?? null;
}
