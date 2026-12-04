import {
  DeleteOutcome,
  OidcPairingErrorCode,
  PairingFailure,
  ProviderSource,
  type ProviderSummary,
} from '@cubicecho/better-auth-oidc-pairing';
import { throttle } from '@cubicecho/server-kit/auth';
import { ErrorCode } from '@cubicecho/server-kit/graphql';
import { isAPIError } from 'better-auth/api';
import { extendSchema, type GraphQLSchema, parse } from 'graphql';
import { hasUsers } from '../auth/admin.ts';
import { AuthFlow } from '../auth/throttle.ts';
import { isProduction, isPublicHttp, oidcRedirectUri } from '../core/config.ts';
import type { Context } from '../core/context.ts';
import { AUTH_DEFAULTS } from '../core/defaults.ts';
import { refusal } from '../core/errors.ts';
import { objectType } from '../graphql/object-type.ts';

// Pairing the instance with OIDC providers from the app: paste the setup URL a provider gave you, and its button
// appears on the login page at once. The work is @cubicecho/better-auth-oidc-pairing's, through `auth.api`; this is
// the app's GraphQL over it. Several providers may be paired, up to `AUTH_DEFAULTS.oidcMaxProviders`, beside the one
// set in the environment (OIDC_ISSUER), which is listed but changed only there. Google and Facebook are not here:
// they come from the environment alone (auth/providers.ts).
//
// Who may pair is `mayChangeSignIn` (auth/admin.ts), which the plugin asks: the admin at any time, or anyone while
// nobody has an account, but only within the setup window that opens when the server starts.

const SSO_SDL = parse(`
  "Where an OIDC sign-in provider comes from."
  enum SsoSource {
    "Paired from a setup URL."
    PAIRED
    "OIDC_ISSUER in the server's environment, and changed only there."
    ENV
  }

  "An OIDC provider this instance signs in with, as someone setting sign-in up sees it."
  type SsoProviderSetup {
    "The provider's id: the last part of its sign-in and callback paths."
    providerId: String!
    "What its login button says: OIDC_NAME, or the name in the setup URL."
    name: String!
    source: SsoSource!
    "The provider's issuer URL. Only for a caller who may pair; null otherwise."
    issuer: String
    "The redirect URI it signs in through: the one to register by hand for OIDC_ISSUER."
    redirectUri: String!
  }

  "How sign-in through OIDC providers is set up, and whether the caller may change it."
  type SsoSetup {
    providers: [SsoProviderSetup!]!
    """
    Whether the caller may pair and unpair providers: the admin, or anyone while nobody has an account and the setup
    window is open. False with no accounts means the window has closed.
    """
    canPair: Boolean!
    "How many providers may be paired at once, beside the environment's."
    maxProviders: Int!
    """
    While nobody has an account: when pairing from the login page stops being allowed, a fixed time after the server
    started. Null once anyone has one; the admin may pair at any time.
    """
    setupWindowEndsAt: DateTime
  }

  extend type Query {
    "Readable signed out, so a new instance's login page can offer to set sign-in up."
    ssoSetup: SsoSetup!
  }

  extend type Mutation {
    """
    Pairs with the provider a setup URL names (\`<issuer>#setup=<token>&name=<name>\`), beside any already there.
    Who may: see \`SsoSetup.canPair\`; FORBIDDEN otherwise, with \`extensions.reason\` SETUP_WINDOW_CLOSED when
    nobody has an account and the window has closed. CONFLICT with reason ALREADY_PAIRED for an issuer that is a
    provider already, or TOO_MANY_PROVIDERS at \`maxProviders\`. BAD_USER_INPUT or TOO_MANY_REQUESTS, with the
    pairing failure as \`extensions.reason\`, when the provider would not pair; TOO_MANY_REQUESTS without a reason
    past the sign-in budget for the caller's address.
    """
    pairSso(setupUrl: String!): SsoSetup!
    """
    Deletes a paired provider's client at the provider and stops offering it on the login page. Same rule as
    pairSso. NOT_FOUND for an id no provider has; FORBIDDEN with reason SET_BY_ENVIRONMENT for the environment's.
    """
    unpairSso(providerId: String!): SsoSetup!
  }
`);

const QUERY_TYPE = 'Query';
const MUTATION_TYPE = 'Mutation';

/** Where a provider came from. The GraphQL enum `SsoSource` has the same values. */
export const SsoSource = {
  Paired: 'PAIRED',
  Env: 'ENV',
} as const;
/** One of the values in `SsoSource`. */
export type SsoSource = (typeof SsoSource)[keyof typeof SsoSource];

/** `extensions.reason` on a FORBIDDEN pairing when nobody has an account and the setup window has closed. */
export const SETUP_WINDOW_CLOSED = 'SETUP_WINDOW_CLOSED';

/** The plugin's sources, as the GraphQL enum names them. */
const SOURCES: Record<ProviderSource, SsoSource> = {
  [ProviderSource.Paired]: SsoSource.Paired,
  [ProviderSource.Env]: SsoSource.Env,
};

/** What deleting a client at the provider may say without it being worth a warning. */
const QUIET_OUTCOMES: readonly string[] = [DeleteOutcome.Removed, DeleteOutcome.AlreadyGone, DeleteOutcome.NotManaged];

/** The pairing failures a provider answered with, which say the setup URL or the provider was the trouble. */
const PAIRING_FAILURES: readonly string[] = Object.values(PairingFailure);

/** How the plugin's own refusals are answered, by its code. */
const REFUSAL_CODES: Partial<Record<string, ErrorCode>> = {
  [OidcPairingErrorCode.NotAllowed]: ErrorCode.Forbidden,
  [OidcPairingErrorCode.AlreadyPaired]: ErrorCode.Conflict,
  [OidcPairingErrorCode.TooManyProviders]: ErrorCode.Conflict,
  // About a row, so NOT_FOUND, as for any row that is not there.
  [OidcPairingErrorCode.NoSuchProvider]: ErrorCode.NotFound,
  // About the instance, not a row: changed in the environment, never here.
  [OidcPairingErrorCode.SetByEnvironment]: ErrorCode.Forbidden,
};

/** What a caller turned away is told once anyone has an account. */
const ADMIN_ONLY = 'Only the admin can change how people sign in.';
/** What a caller turned away is told when nobody has an account and the setup window has closed. */
const WINDOW_CLOSED =
  'Sign-in can be set up here only in the first minutes after the server starts. Restart the server to pair ' +
  'from this page, or sign in by email link and pair from Settings.';

/** What a setup URL that would send its token in the clear is told. */
const CLEARTEXT =
  "This setup URL is http:// on a public address, so its token would cross the network in the clear. Ask your provider's admin for its https:// address.";

/**
 * Refuses, in production, a setup URL whose token would cross a network nobody running Ravocal controls in the clear.
 * The plugin takes http:// anywhere; a provider on this machine or a private network still pairs over it.
 *
 * @param setupUrl - The setup URL as pasted.
 * @throws BAD_USER_INPUT with reason BAD_URL, before anything is sent.
 */
function refuseCleartext(setupUrl: string): void {
  const url = URL.parse(setupUrl);
  const isCleartext = url !== null && url.protocol === 'http:' && isProduction() && isPublicHttp(url.toString());
  if (isCleartext) {
    throw refusal(CLEARTEXT, ErrorCode.BadUserInput, { reason: PairingFailure.BadUrl });
  }
}

/**
 * Lists the OIDC providers, and whether the caller may change them.
 *
 * @param ctx - The request.
 * @returns The plugin's answer for the caller's session.
 */
export async function listOidcProviders(ctx: Context): Promise<{ canPair: boolean; providers: ProviderSummary[] }> {
  return ctx.auth.api.listOidcProviders({ headers: ctx.headers });
}

/**
 * Answers `SsoSetup` for the caller.
 *
 * @param ctx - The request.
 * @returns The providers, whether the caller may change them, and the setup window while nobody has an account.
 */
async function ssoSetup(ctx: Context) {
  const { canPair, providers } = await listOidcProviders(ctx);
  return {
    providers: providers.map((provider) => ({
      providerId: provider.providerId,
      name: provider.name,
      // A source this app does not know (a later plugin's) is listed as the environment's: fixed here.
      source: SOURCES[provider.source] ?? SsoSource.Env,
      issuer: provider.issuer,
      redirectUri: oidcRedirectUri(provider.providerId),
    })),
    canPair,
    maxProviders: AUTH_DEFAULTS.oidcMaxProviders,
    setupWindowEndsAt: (await hasUsers(ctx.db)) ? null : ctx.auth.setupWindow.endsAt,
  };
}

/**
 * Turns the plugin's refusal into the app's error, with the plugin's code as `extensions.reason`.
 *
 * @param ctx - The request.
 * @param error - What the plugin threw.
 * @returns The error to throw: `error` itself when it is not a refusal.
 */
async function pairingError(ctx: Context, error: unknown): Promise<unknown> {
  if (isAPIError(error) === false) {
    return error;
  }
  const reason = typeof error.body?.code === 'string' ? error.body.code : undefined;
  const message = error.body?.message ?? error.message;
  if (reason === OidcPairingErrorCode.NotAllowed) {
    // With no accounts, the only caller turned away is one who came after the window closed.
    return (await hasUsers(ctx.db))
      ? refusal(ADMIN_ONLY, ErrorCode.Forbidden, { reason })
      : refusal(WINDOW_CLOSED, ErrorCode.Forbidden, { reason: SETUP_WINDOW_CLOSED });
  }
  const code = reason === undefined ? undefined : REFUSAL_CODES[reason];
  if (code !== undefined) {
    return refusal(message, code, { reason });
  }
  const isRateLimited = reason === PairingFailure.RateLimited;
  if (isRateLimited) {
    return refusal(message, ErrorCode.TooManyRequests, { reason });
  }
  // Every other refusal (a pairing failure, or what was sent) is the caller's to fix.
  const isPairingFailure = reason !== undefined && PAIRING_FAILURES.includes(reason);
  return refusal(message, ErrorCode.BadUserInput, isPairingFailure ? { reason } : {});
}

/**
 * Adds `ssoSetup`, `pairSso` and `unpairSso` to the schema.
 *
 * @param schema - The schema, which must already have a Mutation type.
 * @returns The extended schema.
 */
export function applySsoExtension(schema: GraphQLSchema): GraphQLSchema {
  const extended = extendSchema(schema, SSO_SDL);
  const queries = objectType(extended, QUERY_TYPE).getFields();
  const mutations = objectType(extended, MUTATION_TYPE).getFields();

  queries.ssoSetup.resolve = (_parent: unknown, _args: unknown, context: Context) => ssoSetup(context);

  mutations.pairSso.resolve = async (_parent: unknown, args: { setupUrl: string }, context: Context) => {
    // First, so a refused attempt reaches neither the database nor the provider.
    throttle(context, AuthFlow.PairSso);
    const setupUrl = args.setupUrl.trim();
    refuseCleartext(setupUrl);
    try {
      await context.auth.api.pairOidcProvider({ body: { setupUrl }, headers: context.headers });
    } catch (error) {
      throw await pairingError(context, error);
    }
    return ssoSetup(context);
  };

  mutations.unpairSso.resolve = async (_parent: unknown, args: { providerId: string }, context: Context) => {
    throttle(context, AuthFlow.UnpairSso);
    try {
      const { deletedAtProvider } = await context.auth.api.unpairOidcProvider({
        body: { providerId: args.providerId },
        headers: context.headers,
      });
      const isNoteworthy = QUIET_OUTCOMES.includes(deletedAtProvider) === false;
      if (isNoteworthy) {
        // Forgotten anyway; the provider's admin can remove the client on their side.
        console.warn(`[sso] the provider did not delete the client for ${args.providerId}: ${deletedAtProvider}`);
      }
    } catch (error) {
      throw await pairingError(context, error);
    }
    return ssoSetup(context);
  };

  return extended;
}
