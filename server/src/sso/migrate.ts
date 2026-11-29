import {
  ClientAuthMethod,
  type DeleteOutcome,
  deleteClient,
  discover,
  PairingError,
  PairingFailure,
  pairedProviderRow,
  providerIdFor,
  type RegisteredClient,
  updateClientRedirect,
} from '@cubicecho/better-auth-oidc-pairing';
import type { DB } from '@cubicecho/ravocal-db';
import { oidcSettings, ssoProviders } from '@cubicecho/ravocal-db/schema';
import { AUTH_BASE_PATH, OIDC_PROVIDER_ID, SSO_CALLBACK_PATH, serverUrl } from '../core/config.ts';
import { AUTH_DEFAULTS } from '../core/defaults.ts';

// Moving a pairing from `oidc_settings` (one provider, signed in through better-auth's genericOAuth) to
// `sso_providers`, where the pairing plugin keeps providers. It runs at boot, before the auth instance is built, so
// the plugin trusts the moved provider from its first request.
//
// The provider registered the old callback, `/api/auth/callback/oidc`, so the client is moved to the new one at the
// provider first (RFC 7592), on the origin it was paired on. A provider that refuses leaves the instance to pair
// again; one that cannot be reached keeps the old row, for the next boot to try again. A public client (no secret) is
// dropped without asking, because @better-auth/sso cannot sign in with one; its client is deleted at the provider.
// The moved provider gets an id of its own, never `oidc`, which is kept for the environment's: an instance with both
// keeps both.

/** The callback the paired provider was registered on before the move: genericOAuth's, under the provider id `oidc`. */
const OLD_CALLBACK_PATH = `${AUTH_BASE_PATH}/callback/${OIDC_PROVIDER_ID}`;

/** The failures that will not change by trying again: the pairing has to be made anew. */
const FINAL_FAILURES: readonly PairingFailure[] = [
  PairingFailure.Expired,
  PairingFailure.NotManaged,
  PairingFailure.Refused,
  PairingFailure.NoRegistration,
];

/** What moving the pairing did. */
export const PairingMove = {
  /** There was nothing to move. */
  None: 'NONE',
  /** The pairing is a provider row now. */
  Moved: 'MOVED',
  /** The provider would not move the client, or it had no secret, so the pairing is gone and has to be made again. */
  Dropped: 'DROPPED',
  /** The provider could not be reached. The old row stays, and the next boot tries again. */
  Deferred: 'DEFERRED',
} as const;
/** One of the values in `PairingMove`. */
export type PairingMove = (typeof PairingMove)[keyof typeof PairingMove];

/** What `movePairing` did, with the moved provider's id or why it was not moved. */
export interface PairingMoveResult {
  move: PairingMove;
  providerId?: string;
  reason?: string;
}

/** Why a public client is dropped rather than moved. */
const PUBLIC_CLIENT =
  'It was paired as a public client, with no client secret, and sign-in through a provider now needs one.';

/**
 * Moves the pairing in `oidc_settings`, if there is one, to `sso_providers`.
 *
 * @param db - The database. Migrations must have run.
 * @param [overrides] - Settings for the provider calls, for tests.
 * @returns What it did.
 */
export async function movePairing(db: DB, overrides: { providerTimeoutMs?: number } = {}): Promise<PairingMoveResult> {
  const [row] = await db.select().from(oidcSettings).limit(1);
  if (row === undefined) {
    return { move: PairingMove.None };
  }
  const settings = { providerTimeoutMs: overrides.providerTimeoutMs ?? AUTH_DEFAULTS.oidcPairingTimeoutMs };
  if (row.clientSecret === null) {
    // Nothing to keep: delete it at the provider too, when it can be, so no client is left behind there.
    const outcome: DeleteOutcome = await deleteClient(row, settings);
    await db.delete(oidcSettings);
    return { move: PairingMove.Dropped, reason: `${PUBLIC_CLIENT} (deleted at the provider: ${outcome})` };
  }
  const taken = await db.select({ providerId: ssoProviders.providerId }).from(ssoProviders);
  const providerId = providerIdFor(
    row.name,
    taken.map((provider) => provider.providerId),
  );
  const client: RegisteredClient = {
    issuer: row.issuer,
    clientId: row.clientId,
    clientSecret: row.clientSecret,
    clientAuth: row.clientAuth === ClientAuthMethod.Post ? ClientAuthMethod.Post : ClientAuthMethod.Basic,
    registrationAccessToken: row.registrationAccessToken,
    registrationClientUri: row.registrationClientUri,
  };
  try {
    const provider = await discover(row.issuer, settings);
    const moved = await updateClientRedirect(client, (current) => movedRedirect(current, providerId), settings);
    const { clientSecret } = moved;
    if (clientSecret === null) {
      throw new PairingError(PairingFailure.Refused, 'The provider holds no client secret for this pairing.');
    }
    await db.transaction(async (tx) => {
      await tx
        .insert(ssoProviders)
        .values(pairedProviderRow(providerId, row.name, { ...moved, clientSecret }, provider));
      await tx.delete(oidcSettings);
    });
    return { move: PairingMove.Moved, providerId };
  } catch (error) {
    const isFinal = error instanceof PairingError && FINAL_FAILURES.includes(error.reason);
    if (isFinal) {
      await db.delete(oidcSettings);
      return { move: PairingMove.Dropped, reason: error.message };
    }
    if (error instanceof PairingError) {
      return { move: PairingMove.Deferred, reason: error.message };
    }
    throw error;
  }
}

/**
 * Works out the client's new redirect URI from the ones it has: the old callback's origin, with the new path.
 *
 * @param current - The redirect URIs the provider has for the client.
 * @param providerId - The id the provider is moving to.
 * @returns The new redirect URI. With no old callback to go by, it is on `serverUrl()`.
 */
function movedRedirect(current: string[], providerId: string): string {
  const newPath = `${SSO_CALLBACK_PATH}/${providerId}`;
  // Either the old callback, or the new one from a move whose database write did not land.
  const known = current.find((uri) => uri.endsWith(OLD_CALLBACK_PATH) || uri.endsWith(newPath));
  const origin = known === undefined ? serverUrl() : new URL(known).origin;
  return `${origin}${newPath}`;
}
