/**
 * Pairing the instance with OIDC providers from a setup URL (server/src/sso): the documents the login page and
 * Settings share, what each refusal tells the reader, and what the login page says about the setup window.
 */
import { graphql } from '@/__generated__/index.js';
import { errorReason } from '@/lib/error-codes';
import { describeError } from '@/lib/error-message';
import { formatDateTime } from '@/lib/format';

export const SSO_SETUP = graphql(`
  query SsoSetup {
    ssoSetup {
      canPair
      maxProviders
      setupWindowEndsAt
      providers {
        providerId
        name
        source
        issuer
        redirectUri
      }
    }
  }
`);

export const PAIR_SSO = graphql(`
  mutation PairSso($setupUrl: String!) {
    pairSso(setupUrl: $setupUrl) {
      canPair
      maxProviders
      setupWindowEndsAt
      providers {
        providerId
        name
        source
        issuer
        redirectUri
      }
    }
  }
`);

export const UNPAIR_SSO = graphql(`
  mutation UnpairSso($providerId: String!) {
    unpairSso(providerId: $providerId) {
      canPair
      maxProviders
      setupWindowEndsAt
      providers {
        providerId
        name
        source
        issuer
        redirectUri
      }
    }
  }
`);

/** Where a provider comes from: the server's `SsoSource`. */
export const SsoSource = { Env: 'ENV', Paired: 'PAIRED' } as const;

/**
 * Why pairing or unpairing was refused, sent as `extensions.reason`: the plugin's codes, its pairing failures, and the
 * server's own for a closed setup window.
 */
export const PairingRefusal = {
  BadUrl: 'BAD_URL',
  NotAProvider: 'NOT_A_PROVIDER',
  NoRegistration: 'NO_REGISTRATION',
  Expired: 'EXPIRED',
  Refused: 'REFUSED',
  RateLimited: 'RATE_LIMITED',
  AlreadyPaired: 'ALREADY_PAIRED',
  TooManyProviders: 'TOO_MANY_PROVIDERS',
  NotAllowed: 'NOT_ALLOWED_TO_PAIR',
  SetupWindowClosed: 'SETUP_WINDOW_CLOSED',
  SetByEnvironment: 'SET_BY_ENVIRONMENT',
  NoSuchProvider: 'NO_SUCH_PROVIDER',
} as const;
export type PairingRefusal = (typeof PairingRefusal)[keyof typeof PairingRefusal];

/** What a refusal is headed with, by its reason. The server's message under it says what to do. */
const TITLES: ReadonlyMap<string, string> = new Map<PairingRefusal, string>([
  [PairingRefusal.BadUrl, "That isn't a setup URL"],
  [PairingRefusal.NotAProvider, "Ravocal couldn't use that provider"],
  [PairingRefusal.NoRegistration, "That provider can't pair by setup URL"],
  [PairingRefusal.Expired, 'That setup URL has expired'],
  [PairingRefusal.Refused, 'The provider refused'],
  [PairingRefusal.RateLimited, 'Wait before trying again'],
  [PairingRefusal.AlreadyPaired, 'That provider is already set up'],
  [PairingRefusal.TooManyProviders, 'No room for another provider'],
  [PairingRefusal.NotAllowed, "You can't change how people sign in"],
  [PairingRefusal.SetupWindowClosed, 'Setting sign-in up here has closed'],
  [PairingRefusal.SetByEnvironment, "That provider is set in the server's environment"],
  [PairingRefusal.NoSuchProvider, 'That provider is already gone'],
]);

/** What a pairing or unpairing that failed tells the reader. */
export interface PairingProblem {
  title: string;
  /** The server's sentence: what went wrong and what to do. It never carries the setup token. */
  description: string;
}

/**
 * Says why pairing or unpairing failed.
 *
 * @param error - What the mutation failed with.
 * @param fallbackTitle - The heading for a failure that gives no reason: the throttle, or the network.
 * @returns The heading and the sentence to show the reader.
 */
export function describePairingError(error: unknown, fallbackTitle: string): PairingProblem {
  const reason = errorReason(error);
  const title = (reason === undefined ? undefined : TITLES.get(reason)) ?? fallbackTitle;
  return { title, description: describeError(error) };
}

/** A provider as the setup lists it, as far as these helpers need. */
interface ListedProvider {
  providerId: string;
  name: string;
}

/**
 * Finds the provider a pairing added.
 *
 * @param before - The ids listed before it.
 * @param after - The providers the pairing answered with.
 * @returns The new one's name, or undefined when none is new.
 */
export function newlyPaired(before: readonly string[], after: readonly ListedProvider[]): string | undefined {
  return after.find((provider) => before.includes(provider.providerId) === false)?.name;
}

/** What the login page of an instance nobody has signed in to says about setting sign-in up there. */
export interface SetupWindowNote {
  /** Whether pairing from the login page is still allowed. */
  isOpen: boolean;
  description: string;
}

/**
 * Says how long a new instance's sign-in can be set up from its login page, or that it can't any more and how to
 * open it again.
 *
 * @param endsAt - When the window closes (`SsoSetup.setupWindowEndsAt`), or null once anyone has an account.
 * @param canPair - Whether the server lets the caller pair now.
 * @returns The note, or null on an instance someone has signed in to, where only the admin pairs, from Settings.
 */
export function setupWindowNote(endsAt: string | null | undefined, canPair: boolean): SetupWindowNote | null {
  if (endsAt === null || endsAt === undefined) {
    return null;
  }
  const until = formatDateTime(endsAt);
  if (canPair) {
    return {
      isOpen: true,
      description: `Nobody has an account yet. Until ${until}, anyone opening this page can set sign-in up with a provider by pasting the setup URL it gave you.`,
    };
  }
  return {
    isOpen: false,
    description: `Setting sign-in up from this page closed at ${until}, a few minutes after the server started. Restart the server to open it again, or sign in by email link and pair a provider from Settings.`,
  };
}
