// Every value someone might tune, as plain data. Nothing here computes, reads the environment or imports.

/**
 * Where this server listens, and whom it believes. The body cap and the shutdown timings are the kit's `HTTP_DEFAULTS`.
 */
export interface ServerSettings {
  /** The port to listen on. `PORT` overrides it. The Vite dev server proxies /graphql to it. */
  port: number;
  /** Express `trust proxy`: which hops may set X-Forwarded-For. False trusts none. `TRUST_PROXY` overrides it. */
  trustProxy: boolean | number | string;
}

export const SERVER_DEFAULTS: Readonly<ServerSettings> = Object.freeze({
  port: 3001,
  trustProxy: false,
});

/** Sign-in and credential settings. */
export interface AuthSettings {
  /** How long a session lasts after it was last used. Long: there is no password to fall back on. */
  sessionTtlDays: number;
  /** How long an emailed sign-in link works. Short: it travels by mail. */
  magicLinkTtlMinutes: number;
  /** Shortest signing secret production accepts, in characters. `openssl rand -hex 32` gives twice this. */
  minSecretLength: number;
  /** Whether typing an email signs in, with no link. Unsafe on a public network. `SECURE_LOCAL_NET` overrides it. */
  secureLocalNet: boolean;
  /**
   * How long the token a provider's callback hands the app works: the hop from the callback to `/auth/sso`. Short: it
   * travels in a URL.
   */
  oneTimeTokenTtlMinutes: number;
  /**
   * What the login page's button calls an OIDC provider: the environment's when `OIDC_NAME` is unset, and a paired one
   * whose setup URL names none.
   */
  oidcName: string;
  /** How the environment's OIDC client sends its secret when `OIDC_CLIENT_AUTH` is unset. */
  oidcClientAuth: 'client_secret_basic' | 'client_secret_post';
  /** How long pairing waits on each call to the provider (discovery, registration, deletion). */
  oidcPairingTimeoutMs: number;
  /** How many OIDC providers may be paired at once, beside the environment's. */
  oidcMaxProviders: number;
  /**
   * How long after the server starts a provider may be paired from the login page while the instance has no
   * accounts. Past it, a restart opens it again; the admin may pair from Settings at any time.
   */
  ssoSetupWindowMinutes: number;
  /**
   * How long a provider's sign-in waits on a profile endpoint Ravocal calls itself (Facebook's Graph `/me`). Past it,
   * the reader counts as having no profile and is sent back to the login page.
   */
  providerTimeoutMs: number;
}

export const AUTH_DEFAULTS: Readonly<AuthSettings> = Object.freeze({
  sessionTtlDays: 30,
  magicLinkTtlMinutes: 15,
  minSecretLength: 32,
  secureLocalNet: false,
  oneTimeTokenTtlMinutes: 3,
  oidcName: 'SSO',
  oidcClientAuth: 'client_secret_basic',
  oidcPairingTimeoutMs: 10_000,
  oidcMaxProviders: 5,
  ssoSetupWindowMinutes: 15,
  providerTimeoutMs: 10_000,
});

/** Limits on what a user may call themselves. */
export interface UserSettings {
  /** Longest name, in characters. */
  maxNameLength: number;
}

export const USER_DEFAULTS: Readonly<UserSettings> = Object.freeze({
  maxNameLength: 100,
});

/** Limits on a group and its invites. */
export interface GroupSettings {
  /** Longest group name, in characters. */
  maxNameLength: number;
  /** How long an invite link works. */
  inviteTtlDays: number;
  /** Longest address an invite is sent to, in characters: the most an address may hold. */
  maxInviteEmailLength: number;
}

export const GROUP_DEFAULTS: Readonly<GroupSettings> = Object.freeze({
  maxNameLength: 100,
  inviteTtlDays: 7,
  maxInviteEmailLength: 254,
});

/** How free time is cut into slots. */
export interface ScheduleSettings {
  /** The grid time blocks align to, and the length of one vote slot. Also the shortest block. */
  slotMinutes: number;
}

export const SCHEDULE_DEFAULTS: Readonly<ScheduleSettings> = Object.freeze({
  slotMinutes: 30,
});
