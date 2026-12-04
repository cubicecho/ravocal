# AGENTS.md — Ravocal

## Project Overview

Ravocal is a group scheduling and ranked-choice voting app. Users create groups, invite members via email, and each member marks blocks of time they are free. The group owner starts a ranked-choice vote over overlapping free slots; members vote, and the winning slot is displayed in-app. If no slots meet the group's overlap threshold, the owner can force a vote that prioritizes their own availability while maximizing overlap for the group.

Monorepo: npm workspaces with three packages: `app/` (`@cubicecho/ravocal-app`, frontend), `server/` (`@cubicecho/ravocal-server`, GraphQL API), and `db/` (`@cubicecho/ravocal-db`, database schema and connection).

The repo follows the cubicecho skills (`cubicecho_typescript`, `cubicecho_backend`, `coding-standards`) for everything not written here.

## Tech Stack

| Layer    | Technology                                                                                                                                                                                          |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Frontend | React 19, Vite, TanStack Router, Apollo Client                                                                                                                                                      |
| UI       | Tailwind CSS 4, cubeui (shadcn registry), Radix UI                                                                                                                                                  |
| API      | graphql-yoga 6 on Express 5, drizzle-graphql 19 (generated), graphql-casl, `@cubicecho/server-kit` (health, static files, shutdown, errors, limits, logger, sign-in throttle)                       |
| Database | Drizzle ORM 1.0.0-rc.5 on Postgres (postgres-js)                                                                                                                                                    |
| Auth     | better-auth: magic links, Google and Facebook (genericOAuth), OIDC providers (`@better-auth/sso` with `@cubicecho/better-auth-oidc-pairing`: the env's and any paired), bearer sessions in Postgres |
| Testing  | Vitest 5, in-memory PGlite                                                                                                                                                                          |
| Linting  | Biome 2.5 (formatter + linter), TypeScript 7                                                                                                                                                        |
| Runtime  | Node.js 26+, ESM, TypeScript run directly (no build)                                                                                                                                                |

## Domain Model

### Entities

- **User** — identified by email; signs in via magic link (or, under `SECURE_LOCAL_NET`, by typing the address), or with Google, Facebook or one of the instance's OIDC providers when it offers them. No passwords. One user is the instance's **admin** (`is_admin`): the first account made, who may change how people sign in.
- **Group** — has one owner (creator), a name, and a configurable overlap threshold (0–100%). Owner is the only one who can start/force votes and manage membership.
- **GroupMember** — join table linking users to groups.
- **GroupInvite** — an invite link (tokenized), emailed to an address but not tied to it: whoever opens it while signed in joins, once, before it expires. The owner can cancel it.
- **TimeBlock** — a contiguous free-time window (30-min aligned start/end) that a group member submits to the group's shared calendar.
- **Vote** — created by the group owner. Status: `pending → active → closed`. Can be `isForced = true` if the owner bypassed the overlap threshold.
- **VoteSlot** — a candidate time slot attached to a vote (derived from overlapping TimeBlocks, or forced from owner's blocks), with its ballot `position`.
- **VoteRanking** — a member's ranked-choice ranking of VoteSlots (rank 1 = top choice).

### Overlap threshold

Each group stores an `overlapThreshold` (integer 0–100, default 50). A normal vote is only allowed when at least that percentage of members have marked a common slot as free. Below the threshold the owner can start a forced vote; in forced mode, slots are ranked by: (1) owner is free, (2) most members free.

### Email notifications

Three events trigger email: group invite, vote started, vote result announced.

## Project Structure

```
ravocal/
├── app/                     # Frontend (Vite + React)
│   ├── src/
│   │   ├── __generated__/   # Auto-generated GraphQL types (do not edit)
│   │   ├── components/
│   │   │   ├── ui/          # cubeui primitives (installed; do not edit)
│   │   │   ├── domain/      # Feature components (form/, group/: the group page's sections and dialogs, sso/: the setup URL form and Settings' Single sign-on)
│   │   │   └── layouts/     # Structural wrappers
│   │   ├── lib/             # cubeui helpers (utils.ts, …) and the app's own (as-query.ts, time-grid.ts, use-dialog.ts)
│   │   ├── routes/          # TanStack Router file-based routes (login, auth/verify, auth/sso, settings, groups)
│   │   └── routeTree.gen.ts # Generated by `npm run codegen` (gitignored)
│   ├── index.html
│   ├── vite.config.ts
│   └── components.json      # shadcn config; @cubeui points at the registry
├── server/                  # GraphQL API (graphql-yoga on Express 5, port 3001)
│   └── src/
│       ├── index.ts         # Boot only: preflight, wait for Postgres, migrate, createApp, listen, stopOnSignals
│       ├── core/            # What every folder reads, about no one concept
│       │   ├── config.ts    # Typed getters over process.env (the only reader besides preflight and db)
│       │   ├── defaults.ts  # Every tunable as <CONCEPT>_DEFAULTS groups
│       │   ├── consts.ts    # Unit conversions (HTTP statuses are the kit's HttpStatus)
│       │   ├── errors.ts    # What the kit lacks: refusal (a code and a reason)
│       │   ├── context.ts   # The Context interface
│       │   └── preflight.ts # First import of index.ts: refuses a bad configuration
│       ├── http/            # The Express app (health, the SPA and shutdown are the kit's)
│       │   ├── app.ts       # createApp(deps): the app, no listen, no side effects
│       │   ├── sso.ts       # mountSso: a provider sign-in's browser legs: /sso/:provider and /api/auth/callback/:provider (Google, Facebook), /api/auth/oidc-pairing/sign-in/:id and /api/auth/sso/callback/:id (OIDC)
│       ├── auth/            # Who the caller is, and how they sign in
│       │   ├── better-auth.ts # createAuth(db, opts): built once; the pairing plugin (pinned, canPair), the account-linking rules, sendsMagicLinks, sessionUserId; auth.providers, auth.setupWindow
│       │   ├── admin.ts     # claimFirstAdmin (better-auth's user.create.after), isAdmin, hasUsers; openSetupWindow, mayChangeSignIn (who may pair)
│       │   ├── providers.ts # Google and Facebook through genericOAuth, and where each is reached
│       │   ├── unproven-access.ts # On an address's first proof: end the sessions and provider links it did not vouch for
│       │   ├── endpoints.ts # applyBetterAuthExtension: better-auth's endpoints as GraphQL, with our arounds
│       │   ├── resolvers.ts # applyAuthExtension: authConfig (with its providers)
│       │   ├── throttle.ts  # AuthFlow: what every sign-in step passes to the kit's throttle()
│       │   └── email.ts     # The mail transport (sendMail, sendEach, the Mailer on the context) and sendMagicLinkEmail
│       ├── sso/             # The instance's OIDC providers, kept by @cubicecho/better-auth-oidc-pairing
│       │   ├── migrate.ts   # movePairing: the boot move from oidc_settings to sso_providers (RFC 7592)
│       │   └── resolvers.ts # ssoSetup, pairSso, unpairSso over the plugin's auth.api; its codes onto ErrorCodes
│       ├── graphql/         # The served schema, and the rules every operation obeys
│       │   ├── build-schema.ts # createSchema(db): drizzle-graphql's buildSchema, the extension chain, the permissions
│       │   ├── tenancy.ts   # scope (rows shared by group membership), contextValues, features, AUTH_TABLES, SERVER_TABLES
│       │   ├── permissions.ts # graphql-casl: who may change a row they can read, and the Mutation allow-list
│       │   ├── drizzle-filters.ts # The casl adapter: an ability's conditions as a generated `where`
│       │   ├── write-guards.ts # writtenRows, assertWritableColumns, assertMemberOfGroups: what every table's hooks share
│       │   ├── read-back.ts # readRow/readRows: a hand-written mutation's result, read as the generated query would
│       │   ├── object-type.ts # objectType(): a type whose fields are about to get resolvers
│       │   ├── write-schema.ts # Prints the served schema for codegen
│       │   ├── handler.ts   # createGraphQLHandler (Yoga) and createContextFactory
│       │   └── loaders.ts   # createLoaders: one request's DataLoaders for hand-written fields on list items (ctx.loaders)
│       ├── groups/          # A group and its members: createGroup, removeMember, the update hook, access loaders
│       ├── invites/         # Joining by link: inviteToGroup, acceptGroupInvite, cancelInvite, the invite email
│       ├── time-blocks/     # Free time: the create and update hooks (membership, the UTC grid)
│       ├── votes/           # Ranked-choice votes: start, force, rank, close; Vote.rankedCount (loaders.ts); tally.ts (slots and the runoff); emails
│       ├── users/           # A user's own row: the update hook (the name only)
│       └── __tests__/       # The same folders as src; global-setup.ts diffs the models once; helpers.ts boots PGlite per file
├── db/                      # Drizzle ORM on Postgres; exports raw .ts, no build step
│   ├── drizzle/             # Generated migrations (committed)
│   ├── scripts/check-data-migrations.ts # CI: a data migration's rewrite of existing rows, on a real Postgres
│   └── src/
│       ├── models/<table>.ts # One table per file
│       ├── schema.ts        # Re-exports every model
│       ├── relations.ts     # defineRelations (RQB v2)
│       ├── defaults.ts      # DATABASE_DEFAULTS: connect, retry and close settings
│       ├── wait.ts          # waitForDatabase: first-connection retry with backoff
│       ├── ssl.ts           # requiresSsl(url)
│       └── index.ts         # postgres-js client, DB type, closeDatabase
├── docs/                    # Technical docs for agents
│   ├── database.md
│   ├── server.md
│   ├── graphql.md
│   ├── frontend.md
│   └── voting.md            # Overlap algorithm + ranked-choice tallying
├── .github/
│   ├── workflows/ci.yml     # check, postgres, boot (see CI below)
│   ├── workflows/release.yml # After CI passes on main: semantic-release, then the image to GHCR
│   ├── scripts/boot-smoke.sh # What the boot job asks of a running instance
│   └── dependabot.yml       # npm, github-actions, docker
├── Dockerfile               # node:26-slim, production dependencies only, USER node, HEALTHCHECK on /healthz
├── docker-compose.yml       # The self-host install: the image and Postgres
├── docker-compose.dev.yml   # Dev Postgres and Mailpit for `npm run db:up`
├── .env.example             # Every variable, described once, grouped
├── .releaserc.json          # semantic-release's plugins (CHANGELOG.md, package.json's version)
├── README.md                # For people running it: quickstart, configuration, sign-in methods, releases
├── CLAUDE.md -> AGENTS.md
├── tsconfig.base.json       # Every package's tsconfig extends it
├── vitest.config.ts
├── biome.json               # With the no-negation.grit plugin beside it
└── package.json
```

## Build / Dev / Lint / Test Commands

All commands run from the **project root**.

### Development

```bash
cp .env.example .env     # Once. DATABASE_URL points at the dev Postgres
npm run db:up            # Start the dev Postgres (port 5436) and Mailpit (SMTP 1036, web UI 8036)
npm run dev              # Start server + app concurrently
npm run dev:app          # Vite dev server only (port 5173)
npm run dev:server       # The API only (port 3001, watch mode)
npm run db:down          # Stop them
```

The server runs preflight (it refuses a missing `DATABASE_URL`, in production a weak `BETTER_AUTH_SECRET`, `SECURE_LOCAL_NET` with a public `APP_URL`, a Google or Facebook client id without its secret or the reverse, and half an `OIDC_ISSUER`/`OIDC_CLIENT_ID`, an `OIDC_ISSUER` without `OIDC_CLIENT_SECRET`, a non-URL issuer, in production an `http:` issuer on a public host, or an unknown `OIDC_CLIENT_AUTH`), waits for Postgres, applies the migrations in `db/drizzle`, moves a pairing kept in `oidc_settings` (`sso/migrate.ts`), builds the auth instance and reads the OIDC providers once, then listens. `GET /healthz` answers `{ ok, version }`, or 503 when Postgres doesn't. SIGTERM drains and exits 0. If the Docker daemon is remote (`docker context ls`), set `DEV_BIND=0.0.0.0` and put the daemon's host in `DATABASE_URL` and `SMTP_URL`.

### Signing in during development

Sign-in links go out over `SMTP_URL`, which `.env.example` points at the Mailpit `npm run db:up` starts: request a link, then open it from http://localhost:8036 (Mailpit's web UI; `GET /api/v1/messages` for scripts). Invite and vote emails land there too. With no mail server at all, set `SECURE_LOCAL_NET=true` instead: typing an address signs straight in. With neither and no provider, nobody can sign in, and the server warns at boot; the login page of an instance with no accounts still offers to pair a provider, for `AUTH_DEFAULTS.ssoSetupWindowMinutes` after the server starts.

Google and Facebook need real clients (`.env.example` walks through both consoles); the server prints each redirect URI to register at boot, and the environment's OIDC provider's under `[sso]`. Without them, the provider tests (`server/src/__tests__/http/sso.test.ts`) run the whole flow against a stand-in on loopback, and the pairing tests (`server/src/__tests__/sso/pairing.test.ts`) do the same for a Dynamic Client Registration provider, and `sso/migrate.test.ts` for the boot move. To try pairing by hand, run a throwaway DCR + OIDC stand-in on a port the dev server can reach and paste its setup URL on an empty database's login page.

The app talks to the API through Vite's proxy in development (`/graphql`, `/sso/` for Google and Facebook, `/api/auth/` for every callback and the OIDC start) and from the same origin in production, so the server sends no CORS headers, and `SERVER_URL` (where a provider sends the reader back) defaults to `APP_URL` in both. Every variable is described in `.env.example`; the server reads them only through `server/src/core/config.ts`.

### Building

```bash
npm run build            # codegen, then the app's Vite build
npm run build:app        # Frontend only
```

The server and db are not compiled: Node 26 runs their TypeScript directly.

### GraphQL Codegen

```bash
npm run codegen          # Generate types for app and server, and the route tree
npm run codegen:app      # Client-side types (app/src/__generated__/)
npm run codegen:server   # Server resolver types (server/src/__generated__/)
npm run codegen:routes   # TanStack route tree (app/src/routeTree.gen.ts)
```

> Generated files are gitignored. Run `npm run codegen` after a fresh clone, after changing a model or a hand-written SDL extension, after adding or changing GraphQL documents in `app/src/`, and after adding a route.

### Testing

```bash
npm test                 # Run all tests once
npm run test:watch       # Watch mode
```

### Linting & Formatting (Biome)

```bash
npm run check            # codegen + check:biome + check:types
npm run check:biome      # Biome format, lint and import order, with fixes applied
npm run check:fix        # Auto-fix
npm run lint             # Linter only
npm run format           # Format all files
npm run check:types      # tsc --noEmit across all packages
```

### Database

```bash
npm run db:up            # Start the dev Postgres
npm run db:down          # Stop it
npm run db:generate      # Generate a migration after a model change; commit db/drizzle
npm run db:migrate       # Run pending migrations (the server also does this on boot)
npm run db:push          # Push schema directly (throwaway experiments only)
npm run db:studio        # Drizzle Studio GUI
npm run check -w db      # drizzle-kit check: the migration snapshots are consistent
npm run check:data-migrations -w db  # On an EMPTY database in DATABASE_URL: data migrations rewrite rows right
```

## Deployment

The image (`Dockerfile`) is the only deliverable. The builder stage runs `npm ci`, codegen and the Vite build; the runtime stage is `node:26-slim` with only the db and server workspaces' production dependencies, their sources without `__tests__` or `*.test.ts`, `db/drizzle` and the built `app/dist`. It runs as `USER node` and writes nothing to disk (all data is in Postgres), so it needs no volume. `CMD` is exec form so node is PID 1 and gets SIGTERM; `HEALTHCHECK` fetches `/healthz` every 2s while booting and every 30s after. Keep `.dockerignore` in step with anything new at the root that the build doesn't need.

`docker-compose.yml` is the self-host install: `ghcr.io/cubicecho/ravocal:latest` plus `postgres:17-alpine` with the `ravocal_pgdata` volume and a `pg_isready` healthcheck, the app waiting for a healthy Postgres. Postgres has no published port. Every server variable is passed through from `.env`, empty when unset, so the server's own defaults apply; only `BETTER_AUTH_SECRET` is required. It has no `build:`, so the file works on its own, downloaded beside a `.env`; to run a local build, `docker build -t ghcr.io/cubicecho/ravocal:latest .` first. Migrations run at boot, so `docker compose up` on a fresh volume is the whole install.

`docker-compose.dev.yml` (project `ravocal-dev`) is development only: Postgres on 5436 and Mailpit on 1036/8036.

### Environment

Each is described in full in `.env.example`, read only through `server/src/core/config.ts` (and `DATABASE_URL` by the db package and preflight).

| Variable                                                            | Default                                                             | Read by                                                                                                                              |
| ------------------------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `DATABASE_URL`                                                      | none (required)                                                     | db package, preflight. Compose builds it from `POSTGRES_PASSWORD`                                                                    |
| `BETTER_AUTH_SECRET`                                                | dev secret; required in production (32+ chars, not the placeholder) | auth                                                                                                                                 |
| `APP_URL`                                                           | `http://localhost:3001`                                             | links in emails, the providers' redirect URIs                                                                                        |
| `SERVER_URL`                                                        | `APP_URL`                                                           | provider sign-in (`/sso/<id>`, `/api/auth/callback/<id>`; OIDC `/api/auth/oidc-pairing/sign-in/<id>`, `/api/auth/sso/callback/<id>`) |
| `PORT`                                                              | `3001`                                                              | the server; the host port under compose                                                                                              |
| `SMTP_URL`, `SMTP_FROM`                                             | unset; `ravocal@<APP_URL host>`                                     | email (magic links, invites, votes)                                                                                                  |
| `SECURE_LOCAL_NET`, `I_KNOW_SECURE_LOCAL_NET_IS_PUBLIC`             | `false`, `false`                                                    | sign-in by address alone; preflight                                                                                                  |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`                          | unset                                                               | `auth/providers.ts`; both or neither (preflight)                                                                                     |
| `FACEBOOK_CLIENT_ID`, `FACEBOOK_CLIENT_SECRET`                      | unset                                                               | as Google                                                                                                                            |
| `OIDC_ISSUER`, `OIDC_CLIENT_ID`                                     | unset                                                               | `envOidcProvider()` in `config.ts`, passed as the plugin's `pinned` by index.ts only; both or neither (preflight); beside any paired |
| `OIDC_CLIENT_SECRET`, `OIDC_CLIENT_AUTH`, `OIDC_NAME`               | unset, `client_secret_basic`, `SSO` (`AUTH_DEFAULTS`)               | the OIDC client; preflight refuses an issuer without a secret (no public clients) and an unknown auth                                |
| `TRUST_PROXY`                                                       | `false`                                                             | Express `trust proxy`, so the sign-in limiter's `ctx.ip`                                                                             |
| `DB_CONNECT_TIMEOUT_MS`                                             | `60000`                                                             | `waitForDatabase` at boot                                                                                                            |
| `NODE_ENV`                                                          | unset; `production` in the image                                    | preflight's secret check, GraphiQL off                                                                                               |
| `POSTGRES_PASSWORD`                                                 | `ravocal`                                                           | `docker-compose.yml` only                                                                                                            |
| `POSTGRES_PORT`, `MAILPIT_SMTP_PORT`, `MAILPIT_UI_PORT`, `DEV_BIND` | `5436`, `1036`, `8036`, `127.0.0.1`                                 | `docker-compose.dev.yml` only                                                                                                        |

A new variable goes in `config.ts`, `.env.example`, `docker-compose.yml`'s `environment` and this table.

## CI

`.github/workflows/ci.yml`, on push to `main` and on pull requests, Node 26 with npm caching:

- **`check`**: `npm ci`, codegen, `biome ci .`, `check:types`, `npm test`, `npm run build`.
- **`postgres`**: two `postgres:17-alpine` services. On the first, `db:migrate` from empty, `drizzle-kit check`, and `db:generate`, which must leave `db/drizzle` unchanged. On the second, `check:data-migrations` (`docs/database.md`).
- **`boot`**: builds the image with Buildx (GHA cache) and loads it as `ghcr.io/cubicecho/ravocal:latest`, then `docker compose up --pull missing --wait` (the app image is already loaded, so only Postgres is pulled) with a generated `BETTER_AUTH_SECRET`. `.github/scripts/boot-smoke.sh` checks `/healthz`, an anonymous `{ groups { id } }` answering `UNAUTHENTICATED`, `{ authConfig { magicLink } }` and `GET /` serving the app; then `docker compose stop` must leave the server's exit code 0.

Run the smoke script against any instance: `.github/scripts/boot-smoke.sh http://localhost:3001`.

## Release

`.github/workflows/release.yml` runs semantic-release (`.releaserc.json`): commit-analyzer, release notes, `CHANGELOG.md`, `@semantic-release/npm` with `npmPublish: false` (so the root `package.json` version, which `/healthz` reports, follows the release), the GitHub release, and a `chore(release): X.Y.Z [skip ci]` commit. A dry run first decides whether there is a version at all; only then does it build the image from the bumped tree and push `ghcr.io/cubicecho/ravocal` as `X.Y.Z` and `latest`, labelled with the version and the release commit (the Dockerfile labels `org.opencontainers.image.source`, which links the package to the repo).

- **Trigger:** `workflow_run` on the `CI` workflow, on `main`, and only when that run succeeded, so a commit that fails its checks is never released. It checks out the commit CI passed (`workflow_run.head_sha`), not the tip of `main`. `ci.yml`'s `name` must stay `CI` exactly, or releases silently stop. The `chore(release): X.Y.Z [skip ci]` commit starts no CI run, so no second release. `workflow_dispatch` with a `version` pushes the image for an already-released version from its tag `vX.Y.Z`, without cutting one (it moves `latest` too). A change to `release.yml` only takes effect once it is on `main`.
- **Secrets:** none. `GITHUB_TOKEN` does it all (`contents`, `issues`, `pull-requests` and `packages: write`). There is no Docker Hub image.
- The first release is `1.0.0`. The GHCR package must be made public once in its settings, or pulls need a login.
- Commit types decide the version: `feat` minor, `fix`/`perf` patch, `BREAKING CHANGE` major; `chore`, `docs`, `ci`, `build`, `refactor`, `test` none.

## Code Style Guidelines

### Formatting (Biome)

- **Semicolons**: always
- **Quotes**: single quotes
- **Indentation**: 2 spaces
- **Trailing commas**: all
- **Line width**: 120 characters
- **Blocks**: every `if` and loop body is braced (`useBlockStatements`)
- **Negation**: a logic check is negated with `=== false` in a positively named const; `!` is for null guards only (the `no-negation.grit` plugin)
- Vendored cubeui files (`app/src/components/ui/**`, the cubeui shells and lib helpers, `cubeui-*.css`) are excluded from Biome

### Imports

- `type` imports for type-only symbols (enforced by Biome `style/useImportType`)
- `@/` path alias within `app/` (maps to `app/src/`)
- In the server, tables and row types come from `@cubicecho/ravocal-db/schema`. Only `index.ts` imports the package root, which needs `DATABASE_URL` and connects to Postgres (`import type { DB }` from the root is fine anywhere)
- Relative imports carry the real `.ts` / `.tsx` extension
- What every cubicecho server shares comes from `@cubicecho/server-kit` (the `cubicecho-server-kit` skill), never a copy in Ravocal. Something the kit lacks is added to the kit; until a release has it, Ravocal keeps its own beside the kit's (today: `refusal`, until server-kit#23 is released)

### TypeScript

- Strict mode everywhere — no implicit `any`
- Prefix unused params with `_`
- `interface` for object shapes, `type` for unions/utilities
- Infer types from Drizzle (`$inferSelect` / `$inferInsert`) — never duplicate manually

### Naming

- **Files**: `kebab-case.ts` / `kebab-case.tsx`
- **Components**: `PascalCase`
- **Variables/functions**: `camelCase`
- **Types/Interfaces**: `PascalCase`
- **DB columns**: `snake_case` in SQL, `camelCase` in Drizzle (mapped automatically)
- **GraphQL**: `camelCase` fields, `PascalCase` types, `PascalCase` + `Input` suffix for inputs

### Access (key decision)

Rows are shared by **group membership**, not owned by one user. `scope` (`graphql/tenancy.ts`) confines every generated read, update and delete to the caller's groups, on every path (root, single, nested, aggregates; a client `OR` can only narrow it). It can't tell a read from a write, so graphql-casl (`graphql/permissions.ts`) narrows the generated single-row writes further by ANDing the caller's conditions into their `where`. `Mutation` is an allow-list: a write a new table generates arrives refused, and so does every bulk form. better-auth's operations are on it.

| Table                 | Read                                                 | Write                                                                                                                                                                                                                                                                                     |
| --------------------- | ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `groups`              | members                                              | `createGroup` (hand-written: the group and the owner's membership in one transaction). `updateGroup` (name, threshold) and `deleteGroup`, generated, owner only (casl on `ownerId`; `ownerId` itself is never in the input)                                                               |
| `group_members`       | members of the same group                            | Hand-written only: `createGroup`, `acceptGroupInvite`, `removeMember` (owner only; not themselves; takes their time blocks in the group and their ballot in its open vote, keeps a closed vote's result)                                                                                  |
| `group_invites`       | the group's owner only; `token` is not in the schema | Hand-written only: `inviteToGroup`, `acceptGroupInvite`, `cancelInvite` (owner only; the link stops working)                                                                                                                                                                              |
| `time_blocks`         | members of the same group                            | Generated `createTimeBlock`, `updateTimeBlock`, `deleteTimeBlock`. `userId` is stamped (`contextValues`); a hook refuses a group the caller isn't in (also moving a block into one), the 30-minute grid in UTC, and an end not after the start; casl limits update and delete to your own |
| `votes`, `vote_slots` | members                                              | Hand-written only: `startVote`, `forceStartVote` (owner only; one open vote per group), `closeVote` (owner only)                                                                                                                                                                          |
| `vote_rankings`       | your own only, in a group you are in                 | Hand-written `submitRankings` (members, open votes, the vote's own slots)                                                                                                                                                                                                                 |
| `users`               | yourself, and anyone you share a group with          | `updateUser`, generated, your own row only (casl on `id`), the name only                                                                                                                                                                                                                  |

A member learns how many people have a ballot in a vote through the hand-written `Vote.rankedCount` (distinct users, never who), rather than by reading `vote_rankings`.

`sessions`, `accounts` and `verifications` (`AUTH_TABLES`), and `sso_providers` and `oidc_settings` (`SERVER_TABLES`: they hold OIDC clients' secrets and registration tokens), are excluded from the schema; `sso_providers` is also in the drizzle adapter's schema as `ssoProvider`. `users.is_admin` is readable like the other columns and never writable (the users hook). The client reads its own user through better-auth's `getSession`; there is no hand-written `me`.

**NOT_FOUND, never FORBIDDEN, for a row you can't reach.** (Changing the instance's sign-in is not a row: `pairSso` and `unpairSso` refuse with `FORBIDDEN` and a sentence. Unpairing an id no provider has is about a row, so `NOT_FOUND`.) A group you aren't in, a member's block you didn't make, an owner-only action you aren't the owner for, and an id that never existed all answer `NOT_FOUND`, so callers can't probe for other ids. A non-member's `group(where: …)` is `null`. A generated single-row update or delete that `scope` or casl filtered to nothing throws `NOT_FOUND` (`graphql/build-schema.ts`). `FORBIDDEN` is only a role refusal: a mutation off the allow-list, or pairing without being allowed to.

Hand-written resolvers don't inherit `scope`: they load their group through `groups/access.ts` (`loadMemberGroup`, `loadOwnedGroup`), which refuse with NOT_FOUND, and read their result back through the generated query (`graphql/read-back.ts`), so it is scoped like any other read.

### Auth

- better-auth (`server/src/auth/`), following the `cubicecho_backend` skill's auth.md: sessions in Postgres (`sessions`, `accounts`, `verifications`, uuid ids), sent as `Authorization: Bearer <token>`, signed with `BETTER_AUTH_SECRET`
- Its endpoints are served as GraphQL by `@cubicecho/graphql-better-auth`, limited to `BETTER_AUTH_OPERATIONS` (`signInMagicLink`, `magicLinkVerify`, `verifyOneTimeToken`, `getSession`, `listSessions`, `signOut`, `revokeSession`, `revokeSessions`, `revokeOtherSessions`, `linkSocialAccount`, `listUserAccounts`, `unlinkAccount`). Its REST routes are not mounted, except a provider's start and callback (`http/sso.ts`). `authConfig { secureLocalNet magicLink providers { id name signInUrl } ssoProviders { providerId name signInUrl } }` tells the login page what is on offer: Google and Facebook, then the OIDC providers
- **The auth instance is built once, at boot, and never rebuilt** (`createAuth` in index.ts; there is no `AuthHost`): an OIDC pairing is a row the plugin reads per sign-in, and Google and Facebook come from the environment. `createApp({ db, auth })` takes it, and each request's context carries `ctx.auth`, with `auth.providers` (Google and Facebook) and `auth.setupWindow`. Building it reads nothing, so index.ts calls `auth.api.listOidcProviders({ headers: new Headers() })` once, and a bad table stops the boot. No module imports a global auth; tests build a real one on PGlite (`createTestAuth`)
- **Two plugins side by side.** Google and Facebook (`auth/providers.ts`) run through better-auth's `genericOAuth`, on `/sso/<id>` and `/api/auth/callback/<id>`; their endpoints are an argument of `createAuth` (tests only, never the environment). The OIDC providers are `@better-auth/sso` providers kept by `@cubicecho/better-auth-oidc-pairing` (`oidcPairingPlugins`), on `/api/auth/oidc-pairing/sign-in/<id>` and `/api/auth/sso/callback/<id>`. Every provider's sign-in ends on the app's `/auth/sso` with a one-time token, better-auth's (http/sso.ts mints it) or the plugin's, and `verifyOneTimeToken` spends either (it tries better-auth's, then the plugin's `verifyOidcSignIn`); the session never rides in a URL or becomes a cookie. Yoga's request headers are not the global `Headers` class: never check `instanceof Headers`
- **Linking by address (key decision):** no provider is trusted by name. A provider sign-in reaches the account that has its address only when the provider says it checked the address: Google's `email_verified` claim (`mapProfileToUser`) and an OIDC provider's (sso's `trustEmailVerified`, which the plugin turns on and which reads a missing claim as false), missing counting as unchecked; Facebook never says so. sso trusts no provider by name or domain. One rule whichever providers are set up: `requireLocalEmailVerified: false`, stated in `better-auth.ts` so Ravocal's setting holds over the plugin's default (the same value). So a Google-checked address signs in to the account that has it, even an unconfirmed `SECURE_LOCAL_NET` one, and an unchecked Google or OIDC address or any Facebook one that an account already has is refused as `account_not_linked` (sso words it `account not linked`; the login page knows both) (the reader signs in by email and connects the provider in Settings). A new address makes an account whose address is unconfirmed; no address is `email_not_found`. Connecting a provider in Settings (`linkSocialAccount`) links it to the signed-in reader whatever its address, **for Google and Facebook only**: sso has no way to link a provider to a signed-in reader, so an OIDC provider is connected by signing in through it with the reader's address, and Settings says so. Disconnecting the last way to sign in (Google, Facebook or an OIDC provider) is refused unless an email link would still reach the reader
- **First proof of an address (key decision):** when an unconfirmed account's address is first proven (a magic link, or a Google or OIDC sign-in its provider checked; never `SECURE_LOCAL_NET`), its sessions end and every provider account but the one proving it is deleted (`auth/unproven-access.ts`, better-auth database hooks; the magic link also does it itself). An OIDC sign-in runs in a transaction and better-auth holds `after` hooks until it commits, so the proving request's own new session is noted in `session.create.before` and kept. So an account made by someone who did not own the address keeps no way in. Providers connected from Settings after the proof are kept, since an address is proven only once. Group memberships the account gained before the proof are kept
- **OIDC providers: where they come from (key decision).** Rows of `sso_providers`, kept by the pairing plugin. **The environment's** (`OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`) is the plugin's `pinned`, under the id `oidc`, listed as `ENV` and changed only there; **paired ones** sit beside it, up to `AUTH_DEFAULTS.oidcMaxProviders`, under ids made from their names (never `oidc`). Rules that are easy to break:
  - **`pinned` is passed only by index.ts** (`envOidcProvider()`, or `null` when unset, which removes a row an earlier boot wrote). Every other instance leaves it out, the describing one in `auth/endpoints.ts` above all (it is built at codegen): `null` there would delete the real row. In tests, every instance on one database agrees on it
  - **A client secret is required**: sso has no public clients. Preflight refuses `OIDC_ISSUER` without `OIDC_CLIENT_SECRET`; Google and Facebook are unaffected
  - **The redirect URI is `<SERVER_URL>/api/auth/sso/callback/<id>`** (the environment's: `/oidc`), logged at boot under `[sso]`. It was `/api/auth/callback/oidc` under genericOAuth; no alias can help, because sso sends the new URI as `redirect_uri`
  - Pairing pastes a setup URL, `<issuer>#setup=<initial access token>&name=<label>`: the plugin checks the discovery document names that issuer **before the token is sent anywhere**, registers Ravocal (RFC 7591) and keeps the client. **The setup token is never stored or logged**, and rides in the fragment so no server logs it either. In production `pairSso` refuses an `http:` setup URL on a public host first. Unpairing deletes the client at the provider (RFC 7592) and forgets the row whatever it answers
  - The plugin names a new account `name`, then `preferred_username`, then the address's local part. Ravocal has no `user.create.before` hook; one added later must leave a blank name alone on `/sso/` paths
  - Its refusals keep their code as `extensions.reason` (`sso/resolvers.ts`, `pairingError`): `NOT_ALLOWED_TO_PAIR` is FORBIDDEN (reason `SETUP_WINDOW_CLOSED` with no accounts), `SET_BY_ENVIRONMENT` FORBIDDEN, `ALREADY_PAIRED` and `TOO_MANY_PROVIDERS` CONFLICT, `NO_SUCH_PROVIDER` NOT_FOUND, `RATE_LIMITED` TOO_MANY_REQUESTS, the rest BAD_USER_INPUT
  - **The boot move** (`sso/migrate.ts`, before the auth instance): a pairing in `oidc_settings` moves its client to the new callback at the provider, on the origin it was paired on, and becomes a provider row. A refusal or a public client drops it (the public one is deleted at the provider), an unreachable provider keeps the row for the next start; each is logged under `[sso]`. `oidc_settings` is read only there, and is dropped in a later release
- **Who may pair (key decision):** `mayChangeSignIn` (`auth/admin.ts`), the plugin's `canPair`: the admin, at any time; or, while the instance has no accounts at all, anyone, but only within the setup window, `AUTH_DEFAULTS.ssoSetupWindowMinutes` (15) after the server started (`startedAt`, captured first in index.ts, before waiting for Postgres). So whoever installs it can set sign-in up from the login page, and a stranger who finds an empty instance later cannot; the login page says when the window closes, and once it has, that a restart opens it again. Once anyone has an account, a stranger's provider could vouch for an existing address, so only the admin may. **The admin** is the first account made (`auth/admin.ts`, better-auth's `user.create.after`, one statement, at most one admin by `uq_users_one_admin`); the `oidc_pairing` migration made the oldest account the admin on an instance that already had accounts
- Every sign-in step calls `throttle(ctx, flow, email?)` first, and so do `pairSso` and `unpairSso`: `ctx.limiter`, keyed by client address and by email, refused as `TOO_MANY_REQUESTS`. `ctx.ip` is only the client's when `TRUST_PROXY` matches the proxies in front
- A spent, expired or unknown link is `BAD_USER_INPUT`, never `UNAUTHENTICATED`: the app drops its token on `UNAUTHENTICATED`, and a bad link must not sign anyone out

### Error handling

- Yoga masks every error that isn't a `GraphQLError` as `Unexpected error.`, so a failure the client should read is thrown with a coded helper from `@cubicecho/server-kit/graphql` (or `refusal` in `server/src/core/errors.ts`, when it carries a `reason`). The app branches on the code (`app/src/lib/error-codes.ts`) and shows the message
- Input is parsed with the kit's `parseOrThrow(schema, value)`, and every zod rule carries a sentence. The message names the field first (`name: …`) when the issue has a path, and `extensions.detail` lists every issue
- Read a caught value with the kit's `errorMessage(error)`, never `(error as Error).message`
- Never swallow errors silently
- Always surface errors to the user or log them
- Log lines carry a `[subsystem]` tag: `[server]`, `[db]`, `[auth]`, `[graphql]`, `[preflight]`, `[email]`. Sign-in links and tokens are never logged
- Emails a write announces (an invite, a vote opening or closing) are sent once it has committed, through `ctx.mailer`; a failed send is logged, not thrown. A side effect from an `onWrite` hook goes through `onCommit`

### Tunables

- Every limit, lifetime, size and timeout is a member of a `<CONCEPT>_DEFAULTS` group in `server/src/core/defaults.ts` (`DATABASE_DEFAULTS` is in the db package), and tests read the group rather than repeat its numbers
- The kit owns `HTTP_DEFAULTS`, `OPERATION_LIMIT_DEFAULTS` and `RATE_LIMIT_DEFAULTS` (`@cubicecho/server-kit`). Never copy one into `defaults.ts`: pass an override where the thing is built, from a group of Ravocal's own

### Testing

- Test files in `__tests__/` or as `*.test.ts`. The app's pure helpers are tested beside them (`app/src/lib/*.test.ts`, the `app` Vitest project, a fork per file so a test can move `TZ`)
- Database tests run on in-memory PGlite: `createTestDb()` in `beforeAll`, `resetTestDb(db)` in `beforeEach`, `closeTestDb(db)` in `afterAll` (`server/src/__tests__/helpers.ts`)
- `vitest.config.ts` sets `DATABASE_URL` empty, so a test that imports the db package root fails instead of touching a real Postgres, and empties `SMTP_URL` and `SECURE_LOCAL_NET`
- Sign-in is tested with real better-auth: `createTestAuth(db, { providers, providerEndpoints, pinned, startedAt })` captures links in `links`, `createSessionToken(auth, userId)` starts a session, and `createClient(db, userId, { auth, limiter, ip, headers, mail })` shares them; `mail` collects what the mailer sent. Google, Facebook and the environment's OIDC provider (`pinned`) are tested over HTTP against a stand-in provider on loopback (`__tests__/http/fixtures/fake-provider.ts`, whose OpenID halves are `oidc-issuer.ts`, accepting a Basic or a form secret as each client was registered), pairing against a Dynamic Client Registration stand-in (`__tests__/sso/fixtures/fake-dcr.ts`, which also reads, updates and deletes its client by RFC 7592), and the boot move against the same (`sso/migrate.test.ts`), never a mock. The pairing plugin reads the caller from a real session, so pairing tests send one (`createSessionToken`), not only a `userId`
- `describe` / `it` / `expect` from Vitest (globals enabled)
- HTTP-level behaviour (masking, operation limits, the body cap, `/healthz`, the SPA, CORS) is tested against the real `createApp` in `server/src/__tests__/http/app.test.ts`; in-process `graphql()` skips Yoga
- The access rules are tested table by table in `__tests__/graphql/access.test.ts`, and `__tests__/graphql/tenancy.test.ts` fails when an exposed table has no `scope`, a hidden table (`SERVER_TABLES` among them) is reachable, a generated write the map doesn't name is allowed, or a served better-auth operation, `ssoSetup`, `pairSso` or `unpairSso` is denied
- Fresh test context in `beforeEach`

## Git

Use merge instead of rebase:

```bash
git pull --no-rebase
```

Do not add `Co-Authored-By` trailers to commit messages.

## Documentation Reference

| Topic                                                            | Document                               |
| ---------------------------------------------------------------- | -------------------------------------- |
| Running it: quickstart, configuration, sign-in methods, releases | [`README.md`](README.md)               |
| Database tables, migrations, Drizzle patterns                    | [`docs/database.md`](docs/database.md) |
| Server folders, boot, HTTP, errors, schema, resolvers            | [`docs/server.md`](docs/server.md)     |
| The generated API, and what is hand-written                      | [`docs/graphql.md`](docs/graphql.md)   |
| React app, routing, Apollo Client                                | [`docs/frontend.md`](docs/frontend.md) |
| Overlap algorithm, ranked-choice tallying                        | [`docs/voting.md`](docs/voting.md)     |
