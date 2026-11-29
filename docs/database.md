# Database — Ravocal

Drizzle ORM 1.0.0-rc.5 on Postgres, through postgres-js. Postgres in development (`npm run db:up`) and production; in-memory PGlite only in tests.

## The db package (`@cubicecho/ravocal-db`)

The package exports its TypeScript sources. Nothing is compiled: Node 26 strips the types at runtime.

| Export                            | File               | What it is                                                                                                                   |
| --------------------------------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| `@cubicecho/ravocal-db`           | `src/index.ts`     | `db` (the postgres-js client), `type DB`, `closeDatabase`, `relations`, and every model. Needs `DATABASE_URL` at import time |
| `@cubicecho/ravocal-db/schema`    | `src/schema.ts`    | Every table and row type, re-exported from `src/models/`                                                                     |
| `@cubicecho/ravocal-db/relations` | `src/relations.ts` | `relations`, built with `defineRelations`                                                                                    |
| `@cubicecho/ravocal-db/wait`      | `src/wait.ts`      | `waitForDatabase(db, overrides?, log?)`                                                                                      |
| `@cubicecho/ravocal-db/defaults`  | `src/defaults.ts`  | `DATABASE_DEFAULTS` and `DatabaseSettings`                                                                                   |

```
db/
├── drizzle.config.ts     # reads ../.env for DATABASE_URL
├── drizzle/              # generated migrations, committed
└── src/
    ├── index.ts          # client, DB, closeDatabase
    ├── schema.ts         # export * from each model
    ├── relations.ts      # defineRelations
    ├── defaults.ts       # DATABASE_DEFAULTS
    ├── wait.ts           # waitForDatabase
    ├── ssl.ts            # requiresSsl, isPrivateHost (preflight's SECURE_LOCAL_NET check), hostOf
    └── models/           # one table per file: users.ts, sessions.ts, accounts.ts, verifications.ts,
                          # groups.ts, group-members.ts, group-invites.ts, time-blocks.ts, votes.ts,
                          # vote-slots.ts, vote-rankings.ts
```

Server modules import tables and row types from `/schema`, never the package root: the root opens a client and throws when `DATABASE_URL` is unset, which is what tests rely on. `server/src/index.ts` is the one importer of the root's values; `import type { DB }` from the root is erased at runtime and fine anywhere.

Constraint names are explicit: `uq_<table>_<cols>` for unique indexes and `idx_<table>_<cols>` for indexes. Every foreign key is indexed (directly, or as the leading column of a unique index).

## Tables

### `users`

| Column         | Type                           | Notes                                                                                                                                      |
| -------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| id             | uuid PK                        | default random                                                                                                                             |
| email          | text NOT NULL                  | lowercased on write; unique (`uq_users_email`)                                                                                             |
| name           | text NOT NULL                  | the address's local part until the user sets one                                                                                           |
| email_verified | boolean NOT NULL               | false until a sign-in link proves the address                                                                                              |
| image          | text                           | better-auth's; unused                                                                                                                      |
| is_admin       | boolean NOT NULL DEFAULT false | runs the instance: may pair a sign-in provider. The first account claims it; at most one row (`uq_users_one_admin`, partial on `is_admin`) |
| created_at     | timestamptz NOT NULL           | auto                                                                                                                                       |
| updated_at     | timestamptz NOT NULL           | auto                                                                                                                                       |

### better-auth's tables: `sessions`, `accounts`, `verifications`

better-auth reads and writes these through its Drizzle adapter (`server/src/auth/better-auth.ts`, uuid ids). Nothing else should.

| Table           | Holds                                                                                                                                                                                                                                       |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sessions`      | One row per signed-in browser: `user_id` (cascade), `token` (the bearer token, unique `uq_sessions_token`), `expires_at` (`AUTH_DEFAULTS.sessionTtlDays` after last use), `ip_address`, `user_agent`. Deleting a row signs that browser out |
| `accounts`      | One row per outside provider a user signs in with. Empty until provider sign-in arrives; magic links make none                                                                                                                              |
| `verifications` | A pending sign-in link: the hash of its token in `identifier`, until it is spent or `expires_at` (`AUTH_DEFAULTS.magicLinkTtlMinutes`) passes                                                                                               |

### `oidc_settings`

Where a pairing was kept before the providers moved to `sso_providers`: one row or none (`CHECK (id = 'oidc')`), never in the GraphQL schema (`SERVER_TABLES`), since it holds credentials. Only the boot move (`server/src/sso/migrate.ts`) reads it: it moves the pairing to `sso_providers` and empties it. Kept for one release, so an instance that skips this one still moves; a later migration drops it.

| Column                    | Type                                        | Notes                                                        |
| ------------------------- | ------------------------------------------- | ------------------------------------------------------------ |
| id                        | text PK DEFAULT 'oidc'                      | the singleton's key                                          |
| issuer                    | text NOT NULL                               | no trailing slash                                            |
| client_id                 | text NOT NULL                               | what the provider registered                                 |
| client_secret             | text                                        | null for a public client                                     |
| client_auth               | text NOT NULL DEFAULT 'client_secret_basic' | the method the provider registered, or `client_secret_post`  |
| name                      | text NOT NULL                               | the login button's label, from the setup URL (default `SSO`) |
| registration_access_token | text                                        | RFC 7592: deletes the client at the provider on unpairing    |
| registration_client_uri   | text                                        | where that `DELETE` goes                                     |
| updated_at                | timestamptz NOT NULL                        | auto                                                         |

The setup URL's initial access token is never stored.

### `sso_providers`

The instance's OIDC providers: `@better-auth/sso`'s `ssoProvider` model with the columns `@cubicecho/better-auth-oidc-pairing` adds. Written only by the pairing plugin (the environment's provider at every boot, under `provider_id` `oidc`, and each pairing) and by the boot move, with no owner. Never in the GraphQL schema (`SERVER_TABLES`): `oidc_config` holds the client secret and `registration_access_token` a credential. Google and Facebook are not here.

| Column                    | Type            | Notes                                                                     |
| ------------------------- | --------------- | ------------------------------------------------------------------------- |
| id                        | uuid PK         | random                                                                    |
| issuer                    | text NOT NULL   | the provider's issuer                                                     |
| oidc_config               | text            | JSON in the shape sso reads: endpoints, client id and secret, auth method |
| saml_config               | text            | unused                                                                    |
| user_id                   | uuid FK → users | always null here (cascade), `idx_sso_providers_user_id`                   |
| provider_id               | text NOT NULL   | the id in its routes, unique (`uq_sso_providers_provider_id`)             |
| organization_id           | text            | unused                                                                    |
| domain                    | text NOT NULL   | the issuer's host                                                         |
| domain_verified           | boolean         | unused, so no provider is trusted for a domain                            |
| name                      | text            | the login button's label                                                  |
| source                    | text            | `env` or `paired`                                                         |
| registration_access_token | text            | RFC 7592: deletes the client at the provider on unpairing                 |
| registration_client_uri   | text            | where that `DELETE` goes                                                  |

### `groups`

| Column            | Type                        | Notes          |
| ----------------- | --------------------------- | -------------- |
| id                | uuid PK                     |                |
| name              | text NOT NULL               |                |
| owner_id          | uuid FK → users             | cascade delete |
| overlap_threshold | integer NOT NULL DEFAULT 50 | 0–100, percent |
| created_at        | timestamptz NOT NULL        | auto           |

### `group_members`

| Column    | Type                      | Notes          |
| --------- | ------------------------- | -------------- |
| id        | uuid PK                   |                |
| group_id  | uuid FK → groups          | cascade delete |
| user_id   | uuid FK → users           | cascade delete |
| joined_at | timestamptz NOT NULL      | auto           |
| —         | UNIQUE(group_id, user_id) |                |

### `group_invites`

| Column      | Type                 | Notes                                                                                                            |
| ----------- | -------------------- | ---------------------------------------------------------------------------------------------------------------- |
| id          | uuid PK              |                                                                                                                  |
| group_id    | uuid FK → groups     | cascade delete                                                                                                   |
| email       | text NOT NULL        | where the link was sent; anyone holding it may join                                                              |
| token       | text UNIQUE NOT NULL | 32 random bytes, hex; made by the model (`$defaultFn`) when the row is inserted. Never served through the schema |
| expires_at  | timestamptz NOT NULL | 7 days                                                                                                           |
| accepted_at | timestamptz          | null until the link is used; it works once. A cancelled invite's row is deleted                                  |
| created_at  | timestamptz NOT NULL | auto                                                                                                             |

### `time_blocks`

| Column     | Type                 | Notes                                           |
| ---------- | -------------------- | ----------------------------------------------- |
| id         | uuid PK              |                                                 |
| group_id   | uuid FK → groups     | cascade delete                                  |
| user_id    | uuid FK → users      | cascade delete                                  |
| starts_at  | timestamptz NOT NULL | on the 30-minute grid in UTC                    |
| ends_at    | timestamptz NOT NULL | on the 30-minute grid in UTC, after `starts_at` |
| created_at | timestamptz NOT NULL | auto                                            |

Validation: both ends sit on the 30-minute grid in UTC (`:00` or `:30`, no seconds), and `ends_at` is after `starts_at`. Enforced by the write hook in `server/src/time-blocks/hooks.ts`, on the row as written.

### `votes`

| Column         | Type                                     | Notes                                                                                   |
| -------------- | ---------------------------------------- | --------------------------------------------------------------------------------------- |
| id             | uuid PK                                  |                                                                                         |
| group_id       | uuid FK → groups                         | cascade delete                                                                          |
| status         | text NOT NULL DEFAULT 'active'           | `VOTE_STATUSES`: active \| closed (a Drizzle text enum, so GraphQL's `VotesStatusEnum`) |
| is_forced      | boolean NOT NULL DEFAULT false           |                                                                                         |
| winner_slot_id | uuid nullable                            | set on closeVote                                                                        |
| closed_at      | timestamptz                              | null until closed                                                                       |
| created_at     | timestamptz NOT NULL                     | auto                                                                                    |
| —              | UNIQUE(group_id) WHERE status = 'active' | `uq_votes_group_id_active`: one open vote per group                                     |

### `vote_slots`

| Column        | Type                       | Notes                                                                                                                      |
| ------------- | -------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| id            | uuid PK                    |                                                                                                                            |
| vote_id       | uuid FK → votes            | cascade delete                                                                                                             |
| position      | integer NOT NULL           | the slot's place on the ballot, from 0. A forced vote puts the owner's free slots first; the API orders `Vote.slots` by it |
| starts_at     | timestamptz NOT NULL       |                                                                                                                            |
| ends_at       | timestamptz NOT NULL       | 30 min after starts_at                                                                                                     |
| overlap_count | integer NOT NULL DEFAULT 0 | members free during this slot                                                                                              |
| —             | UNIQUE(vote_id, position)  | `uq_vote_slots_vote_id_position`, which also indexes the foreign key                                                       |

### `vote_rankings`

| Column     | Type                              | Notes          |
| ---------- | --------------------------------- | -------------- |
| id         | uuid PK                           |                |
| vote_id    | uuid FK → votes                   | cascade delete |
| user_id    | uuid FK → users                   | cascade delete |
| slot_id    | uuid FK → vote_slots              | cascade delete |
| rank       | integer NOT NULL                  | 1 = top choice |
| created_at | timestamptz NOT NULL              | auto           |
| —          | UNIQUE(vote_id, user_id, slot_id) |                |

## Type Inference

Never duplicate types. Always infer from Drizzle, next to the table in its model file:

```typescript
export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
```

`schema.ts` re-exports them, and the package root re-exports `schema.ts`. `DB` is `typeof db`: fully typed from the relations, with no `any`.

## Relations

`src/relations.ts` defines every relation with `defineRelations` (relational queries v2). A `one` side whose foreign key is `NOT NULL` is `optional: false`, so a loaded parent is typed as present (`link.user.id`, not `link.user?.id`).

## Connection

`src/index.ts` builds one postgres-js client from `DATABASE_URL`, and throws at import when it is unset. postgres-js doesn't connect until the first query.

- **TLS:** in production, `ssl: 'require'` is forced only when `requiresSsl(url)` says so: not for an explicit `sslmode`, and not for localhost, a dotless host (a compose service), a private address or a private suffix (`.lan`, `.local`, `.internal`, `.home.arpa`).
- **Boot:** the server calls `waitForDatabase(db)`, which retries `select 1` on transient errors (`ECONNREFUSED`, `ECONNRESET`, `ENOTFOUND`, `EAI_AGAIN`, `ETIMEDOUT`, `57P03`) with backoff from `firstRetryDelayMs`, growing by `retryBackoffFactor` up to `maxRetryDelayMs`, for `connectTimeoutMs` in all (`DB_CONNECT_TIMEOUT_MS` overrides it). Bad credentials or a missing database fail at once.
- **Shutdown:** `closeDatabase()` ends the pool, giving running queries `closeTimeoutSeconds`.

## Migrations

```bash
npm run db:generate   # after any model change; review and commit db/drizzle
npm run db:migrate    # apply to the database in DATABASE_URL
npm run db:studio     # GUI explorer
npm run check -w db   # drizzle-kit check: the snapshots chain, with no two migrations from one parent
npm run check:data-migrations -w db   # on an EMPTY database in DATABASE_URL: see below
```

Each migration is a folder under `db/drizzle/` (`<timestamp>_<name>/migration.sql` plus `snapshot.json`). Commit them, and never edit one that has been applied: generate a new one. The server applies pending migrations on boot with `drizzle-orm/postgres-js/migrator`. `db:push` is for throwaway experiments only.

The history was restarted at `20261118021722_baseline` (Phase 1 of the cubicecho move). There was no live data to preserve.

`20261118050252_vote_slot_positions` is edited by hand around what drizzle-kit generated, so it applies to a database that has rows: it fills `position` for existing slots from their stored order before making the column `NOT NULL`, and closes all but each group's newest open vote before adding `uq_votes_group_id_active`. `drizzle-kit check` and a fresh `generate` still report nothing to do.

A migration that rewrites rows can't be tested by the suite, whose database is built from the models. `db/scripts/check-data-migrations.ts` tests it on a real Postgres instead: it applies the migrations before `vote_slot_positions`, writes slots out of time order and two open votes in one group, applies the rest, and asserts the positions follow the order the slots were written, the older open vote is closed, and every other vote is untouched. `20261118063338_oidc_pairing` is hand-edited too: after adding `users.is_admin` it makes the oldest account (by `created_at`, then id) the admin, so an instance that already had accounts has someone who can pair a provider; the script checks that as well, and `server/src/__tests__/auth/admin.test.ts` runs the same migration on PGlite. When you hand-edit another migration to carry data, add its rows and assertions there.

CI's `postgres` job (`.github/workflows/ci.yml`) runs all of this against `postgres:17-alpine`: `db:migrate` from empty, `drizzle-kit check`, a `db:generate` that must leave `db/drizzle` unchanged, and the data check on a second, empty database.

## Tests

Tests never touch a real Postgres. `server/src/__tests__/global-setup.ts` diffs the models once per run with drizzle-kit's `pushSchema` and provides the DDL; each test file boots one in-memory PGlite with `createTestDb()` (`helpers.ts`), empties it with `resetTestDb` between tests and closes it with `closeTestDb`.

## Query Patterns

```typescript
// findFirst with relations (RQB v2: object `where`)
const group = await db.query.groups.findFirst({
  where: { id },
  with: { members: { with: { user: true } } },
});

// several conditions are ANDed
const membership = await db.query.groupMembers.findFirst({ where: { groupId, userId } });

// insert + return
const [group] = await db.insert(groups).values({ name, ownerId }).returning();

// update and delete use the core builder with eq/and from drizzle-orm
await db.update(groups).set({ name }).where(eq(groups.id, id));
await db.delete(timeBlocks).where(eq(timeBlocks.id, id));
```
