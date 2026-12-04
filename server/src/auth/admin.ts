import type { DB } from '@cubicecho/ravocal-db';
import { users } from '@cubicecho/ravocal-db/schema';
import { and, eq, sql } from 'drizzle-orm';
import { MS_PER_MINUTE } from '../core/consts.ts';
import { AUTH_DEFAULTS } from '../core/defaults.ts';

// Who runs the instance. One thing needs it so far: changing how people sign in (mayChangeSignIn, which the pairing
// plugin asks). Whoever sets an instance up is its first account, so that account becomes the admin, and nobody is
// asked to edit a database row. An instance that had accounts before there was an admin got its oldest one as the
// admin (the oidc_pairing migration).

/** Postgres's code for a unique index refusing a row. */
const UNIQUE_VIOLATION = '23505';

/**
 * Whether a user is the admin.
 *
 * @param db - The database.
 * @param userId - The user.
 * @returns Their flag; false for a user that does not exist.
 */
export async function isAdmin(db: DB, userId: string): Promise<boolean> {
  const [user] = await db.select({ isAdmin: users.isAdmin }).from(users).where(eq(users.id, userId));
  return user?.isAdmin === true;
}

/**
 * Whether a failure, or anything in its `cause` chain, is a unique index refusing a row.
 *
 * @param error - What was thrown.
 * @returns true for Postgres's 23505.
 */
function isUniqueViolation(error: unknown): boolean {
  let current: unknown = error;
  while (current instanceof Error) {
    if ('code' in current && current.code === UNIQUE_VIOLATION) {
      return true;
    }
    current = current.cause;
  }
  return false;
}

/**
 * Makes a new account the admin when the instance has none. better-auth runs it after creating any user, whichever way
 * they signed in.
 *
 * @remarks
 * One statement, so the check and the claim cannot be split by another sign-up. Two that commit at the same moment
 * each see no admin, so `uq_users_one_admin` (one `is_admin` row at most) refuses the later one, which is then just
 * not the admin.
 *
 * @param db - The database.
 * @param userId - The account just created.
 */
export async function claimFirstAdmin(db: DB, userId: string): Promise<void> {
  try {
    await db
      .update(users)
      .set({ isAdmin: true })
      .where(and(eq(users.id, userId), sql`NOT EXISTS (SELECT 1 FROM "users" AS "admins" WHERE "admins"."is_admin")`));
  } catch (error) {
    if (isUniqueViolation(error) === false) {
      throw error;
    }
  }
}

/**
 * Whether anyone has an account yet.
 *
 * @param db - The database.
 * @returns true once the first account exists.
 */
export async function hasUsers(db: DB): Promise<boolean> {
  const [row] = await db.select({ id: users.id }).from(users).limit(1);
  return row !== undefined;
}

/**
 * How long a new instance may be set up from its login page. It opens when the server starts, so whoever installs it
 * can pair a provider before there is an account, and closes `AUTH_DEFAULTS.ssoSetupWindowMinutes` later: a stranger
 * who finds an instance nobody has signed in to yet cannot point its sign-in at a provider of their own.
 */
export interface SetupWindow {
  /** When pairing with no accounts stops being allowed. */
  endsAt: Date;
}

/**
 * Opens the setup window.
 *
 * @param startedAt - When the server started. `index.ts` captures it once, at boot; tests pass their own.
 * @returns The window, `AUTH_DEFAULTS.ssoSetupWindowMinutes` long.
 */
export function openSetupWindow(startedAt: Date): SetupWindow {
  return { endsAt: new Date(startedAt.getTime() + AUTH_DEFAULTS.ssoSetupWindowMinutes * MS_PER_MINUTE) };
}

/**
 * Whether the setup window is still open.
 *
 * @param window - The window.
 * @param [now] - The time to ask about.
 * @returns true before it ends.
 */
export function isSetupWindowOpen(window: SetupWindow, now = new Date()): boolean {
  return now.getTime() < window.endsAt.getTime();
}

/**
 * Whether a caller may change how people sign in: pair or unpair an OIDC provider, and see its issuer. The pairing
 * plugin asks it (better-auth.ts).
 *
 * @param db - The database.
 * @param userId - The signed-in user, or null.
 * @param window - The setup window, opened at boot.
 * @param [now] - The time to ask about.
 * @returns true for the admin, at any time. While nobody has an account, true for anyone, but only within the setup
 *   window, so whoever installs Ravocal can set sign-in up from the login page. Once anyone has an account, a stranger
 *   could otherwise point sign-in at a provider of their own that vouches for any address, and sign in as an existing
 *   account.
 */
export async function mayChangeSignIn(
  db: DB,
  userId: string | null,
  window: SetupWindow,
  now = new Date(),
): Promise<boolean> {
  if ((await hasUsers(db)) === false) {
    return isSetupWindowOpen(window, now);
  }
  return userId !== null && (await isAdmin(db, userId));
}
