import { assertObjectType, extendSchema, type GraphQLSchema, parse } from 'graphql';
import { secureLocalNet } from '../core/config.ts';
import type { Context } from '../core/context.ts';
import { signInUrl, ssoSignInUrl } from '../http/sso.ts';
import { listOidcProviders } from '../sso/resolvers.ts';
import { sendsMagicLinks } from './better-auth.ts';

const AUTH_SDL = parse(`
  "Google or Facebook: a provider a reader can sign in with instead of an email link, and connect in Settings."
  type AuthProvider {
    "The provider's id: google or facebook. The end of its callback path."
    id: String!
    "What the button calls it: Google or Facebook."
    name: String!
    "Where the button sends the browser, absolute. A page to open, not a request to make."
    signInUrl: String!
  }

  "Which ways of signing in this instance offers, so the sign-in page shows only those."
  type AuthConfig {
    "Any email address signs in at once, with no link. Private networks only."
    secureLocalNet: Boolean!
    "The instance can email sign-in links."
    magicLink: Boolean!
    "Google and Facebook, as set up on this instance, in the order the sign-in page lists them. Empty with none."
    providers: [AuthProvider!]!
    """
    The instance's OIDC providers to sign in with, one button each: the environment's (OIDC_ISSUER) and any paired.
    Empty when there are none.
    """
    ssoProviders: [SsoProvider!]!
  }

  "An OpenID Connect provider the sign-in page offers."
  type SsoProvider {
    "The provider's id: the last part of signInUrl."
    providerId: String!
    "What the button calls it: OIDC_NAME, or the name in the setup URL."
    name: String!
    "Where the button sends the browser, absolute. A page to open, not a request to make."
    signInUrl: String!
  }

  extend type Query {
    authConfig: AuthConfig!
  }
`);

/**
 * Adds `authConfig` to the schema. Signing in and out are better-auth's own endpoints (endpoints.ts).
 *
 * @param schema - The schema so far.
 * @returns The schema with `authConfig` on it.
 */
export function applyAuthExtension(schema: GraphQLSchema): GraphQLSchema {
  const extended = extendSchema(schema, AUTH_SDL);
  const queries = assertObjectType(extended.getType('Query')).getFields();
  queries.authConfig.resolve = async (_parent: unknown, _args: unknown, context: Context) => {
    const { providers: oidc } = await listOidcProviders(context);
    return {
      secureLocalNet: secureLocalNet(),
      magicLink: sendsMagicLinks(context.auth),
      providers: context.auth.providers.map(({ id, name }) => ({ id, name, signInUrl: signInUrl(id) })),
      ssoProviders: oidc.map(({ providerId, name }) => ({ providerId, name, signInUrl: ssoSignInUrl(providerId) })),
    };
  };
  return extended;
}
