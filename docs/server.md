# Server — Ravocal

graphql-yoga 6 on Express 5, running TypeScript directly (Node 26 strips types without a flag). There is no build step: the container runs `node server/src/index.ts` too.

What every cubicecho server shares comes from `@cubicecho/server-kit` (the `cubicecho-server-kit` skill; its API is in `node_modules/@cubicecho/server-kit/_agents/docs/`): from `/http`, `checkHealth`, `createStaticHandler`, `stopOnSignals`, `HttpStatus` and `HTTP_DEFAULTS`; from `/graphql`, `graphqlLogger`, `REQUEST_ID`, `useOperationLimits`, `ErrorCode` and the coded errors, `requireAuth`, `parseOrThrow` and `errorMessage`; from `/auth`, `createRateLimiter` and `throttle`. Ravocal never copies one of them: what the kit lacks is added to the kit. Sign-in (`authPreset`, `signInPlugins`) and boot (`prepareDatabase`, `id()`) are still Ravocal's own, until #45 and #46.

## Folders

| Folder         | Holds                                                                                                                                                                                                         |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `core/`        | What every folder reads, about no one concept: config, defaults, unit constants, errors, the context type, preflight                                                                                          |
| `http/`        | The Express app: `createApp`, and a provider's sign-in redirects. Health, the SPA and shutdown are the kit's                                                                                                  |
| `auth/`        | Who the caller is, and how they sign in: better-auth (built once), Google and Facebook, the OIDC pairing plugin, its endpoints as GraphQL, `authConfig`, the sign-in throttle, the admin and the setup window |
| `sso/`         | The instance's OIDC providers, kept by `@cubicecho/better-auth-oidc-pairing`: `ssoSetup`, `pairSso`, `unpairSso` over it, and the boot move from `oidc_settings`                                              |
| `graphql/`     | The served schema, and the rules every operation obeys: `createSchema`, tenancy, permissions, the write guards, the Yoga handler and context factory, the token limit                                         |
| `groups/`      | A group and its members: `createGroup`, `removeMember`, the update hook, the loaders hand-written resolvers reach a group through                                                                             |
| `invites/`     | Joining by link: `inviteToGroup`, `acceptGroupInvite`, `cancelInvite`, and the invite email                                                                                                                   |
| `time-blocks/` | Free time: the generated writes' hooks (membership, the 30-minute grid in UTC)                                                                                                                                |
| `votes/`       | Ranked-choice votes: `startVote`, `forceStartVote`, `submitRankings`, `closeVote`, `Vote.rankedCount` and its loader, the pure `tally.ts`, and the vote emails                                                |
| `users/`       | A user's own row: the update hook (the name only)                                                                                                                                                             |

| File                         | What it is                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `core/config.ts`             | Typed getters over `process.env`. No other module reads the environment, except preflight and the db package                                                                                                                                                                                                                                                                                                                               |
| `core/defaults.ts`           | Every tunable value of Ravocal's own as `<CONCEPT>_DEFAULTS` groups: `SERVER_DEFAULTS`, `AUTH_DEFAULTS`, `USER_DEFAULTS`, `GROUP_DEFAULTS`, `SCHEDULE_DEFAULTS`. The kit owns `HTTP_DEFAULTS`, `OPERATION_LIMIT_DEFAULTS` and `RATE_LIMIT_DEFAULTS`, overridden where each is built                                                                                                                                                        |
| `core/consts.ts`             | The unit conversions (`MS_PER_MINUTE`, `SECONDS_PER_DAY`, `PERCENT`, …). `HttpStatus` is the kit's                                                                                                                                                                                                                                                                                                                                         |
| `core/errors.ts`             | What the kit's `/graphql` lacks: `refusal(message, code, extensions)`, a coded error with a `reason` (server-kit#23). `ErrorCode`, the helpers, `requireAuth`, `parseOrThrow` and `errorMessage` are the kit's                                                                                                                                                                                                                             |
| `core/context.ts`            | The `Context` interface                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `core/preflight.ts`          | The first import of index.ts: refuses a bad configuration with a sentence                                                                                                                                                                                                                                                                                                                                                                  |
| `http/app.ts`                | `createApp({ db, auth, limiter?, mailer?, staticDir? })`: the Express app, with no listen and no side effects                                                                                                                                                                                                                                                                                                                              |
| `http/sso.ts`                | `mountSso(app, auth)`: the two browser legs of a provider's sign-in. Google and Facebook: `GET /sso/:provider` and better-auth's `GET /api/auth/callback/:provider`; OIDC: the plugin's `GET /api/auth/oidc-pairing/sign-in/:id` and sso's `GET /api/auth/sso/callback/:id`, forwarded to better-auth's handler; `signInUrl(id)`, `ssoSignInUrl(id)`                                                                                       |
| `graphql/build-schema.ts`    | `createSchema(db)`: drizzle-graphql's `buildSchema`, NOT_FOUND for a single-row write that matched nothing, the extension chain, then the permissions                                                                                                                                                                                                                                                                                      |
| `graphql/tenancy.ts`         | `scope`, `contextValues`, `features`, `exclude`, `AUTH_TABLES`, `SERVER_TABLES`                                                                                                                                                                                                                                                                                                                                                            |
| `graphql/permissions.ts`     | `permissionsFor(schema)` and `applyAppPermissions`: graphql-casl's abilities, `createCan`, and the `PermissionsMap`                                                                                                                                                                                                                                                                                                                        |
| `graphql/drizzle-filters.ts` | `drizzleFilters`: the casl adapter that writes an ability's conditions as a generated `where`                                                                                                                                                                                                                                                                                                                                              |
| `graphql/write-guards.ts`    | `writtenRows`, `assertWritableColumns`, `assertMemberOfGroups`: what every table's hooks share                                                                                                                                                                                                                                                                                                                                             |
| `graphql/read-back.ts`       | `readRow`, `readRows`: a hand-written mutation's result, read as the generated query would                                                                                                                                                                                                                                                                                                                                                 |
| `graphql/object-type.ts`     | `objectType(schema, name)`: a type whose fields are about to get resolvers                                                                                                                                                                                                                                                                                                                                                                 |
| `graphql/write-schema.ts`    | Prints the served schema for codegen                                                                                                                                                                                                                                                                                                                                                                                                       |
| `graphql/handler.ts`         | `createGraphQLHandler` (Yoga) and `createContextFactory`                                                                                                                                                                                                                                                                                                                                                                                   |
| `graphql/loaders.ts`         | `Loaders` and `createLoaders(db, userId)`: one request's DataLoaders for hand-written fields on list items (`ctx.loaders`)                                                                                                                                                                                                                                                                                                                 |
| `auth/better-auth.ts`        | `createAuth(db, opts)`: better-auth on Drizzle with the `bearer`, `oneTimeToken`, Google and Facebook (`genericOAuth`), the OIDC pairing plugin (`@better-auth/sso` underneath; `pinned` is the environment's provider, passed only by index.ts) and `magicLink` plugins, and the account-linking rules. The instance carries `providers` (Google and Facebook) and `setupWindow`; `sendsMagicLinks`, `nonSessionCookies`, `sessionUserId` |
| `auth/admin.ts`              | `claimFirstAdmin`, `isAdmin`, `hasUsers`: who runs the instance; `openSetupWindow`, `isSetupWindowOpen`, `mayChangeSignIn`: who may pair (the plugin's `canPair`)                                                                                                                                                                                                                                                                          |
| `auth/unproven-access.ts`    | `revokeUnprovenAccess`: the database hooks that end an account's unproven sessions and provider links when its address is first proven                                                                                                                                                                                                                                                                                                     |
| `auth/providers.ts`          | `providersPlugin`: Google and Facebook through better-auth's `genericOAuth`, and `PROVIDER_ENDPOINTS`, where they are reached                                                                                                                                                                                                                                                                                                              |
| `auth/endpoints.ts`          | `applyBetterAuthExtension`: better-auth's endpoints (`BETTER_AUTH_OPERATIONS`) as GraphQL fields, with Ravocal's `around`s                                                                                                                                                                                                                                                                                                                 |
| `auth/resolvers.ts`          | `applyAuthExtension`: `authConfig`                                                                                                                                                                                                                                                                                                                                                                                                         |
| `auth/throttle.ts`           | `AuthFlow`: the sign-in steps each sign-in operation passes to the kit's `throttle(ctx, flow, email?)`                                                                                                                                                                                                                                                                                                                                     |
| `auth/email.ts`              | The mail transport: `sendMail` (the default `Mailer`), `sendEach` (sends what a committed write announces, logging a failure), `sendMagicLinkEmail`                                                                                                                                                                                                                                                                                        |
| `sso/migrate.ts`             | `movePairing(db)`: at boot, moves a pairing kept in `oidc_settings` to `sso_providers` (RFC 7592 moves the client to the new callback), or drops it, or defers it to the next start                                                                                                                                                                                                                                                        |
| `sso/resolvers.ts`           | `applySsoExtension`: `ssoSetup`, `pairSso`, `unpairSso` over the plugin's `auth.api`, its refusals mapped onto `ErrorCode`s with the plugin's code as `extensions.reason`; `listOidcProviders(ctx)`                                                                                                                                                                                                                                        |
| `<domain>/resolvers.ts`      | `apply<Domain>Extension(schema)`: the domain's hand-written SDL and resolvers                                                                                                                                                                                                                                                                                                                                                              |
| `<domain>/input.ts`          | The zod schemas its writes are parsed with                                                                                                                                                                                                                                                                                                                                                                                                 |
| `<domain>/hooks.ts`          | Its table's `onWrite` hooks, merged in build-schema.ts                                                                                                                                                                                                                                                                                                                                                                                     |

## Boot

`server/src/index.ts` is boot only:

1. `core/preflight.ts` (its first import): `DATABASE_URL` must be set, in production `BETTER_AUTH_SECRET` must not be unset, a published default, or shorter than `AUTH_DEFAULTS.minSecretLength`, and `SECURE_LOCAL_NET` is refused when `APP_URL`'s host is not private (unless `I_KNOW_SECURE_LOCAL_NET_IS_PUBLIC=true`), a provider's client id without its secret (or the reverse) is refused, so are `OIDC_ISSUER` without `OIDC_CLIENT_ID` (or the reverse), an `OIDC_ISSUER` without `OIDC_CLIENT_SECRET` (`@better-auth/sso` has no public clients), an `OIDC_ISSUER` that is not an http(s) URL, in production an `http:` `OIDC_ISSUER` whose host is not loopback or private (`isPublicHttp`, over the db package's `isPrivateHost`), and an unknown `OIDC_CLIENT_AUTH`, and so is a `SERVER_URL` that is not a URL
2. `waitForDatabase` (from `@cubicecho/ravocal-db/wait`), exiting with a sentence if Postgres never answers
3. The migrations in `db/drizzle`, then `movePairing(db)` (`sso/migrate.ts`), logged under `[sso]`
4. `createAuth(db, { startedAt, pinned: envOidcProvider() })` (`startedAt` is captured first, before waiting for Postgres: the setup window runs from it), then `await auth.api.listOidcProviders({ headers: new Headers() })`, so a bad providers table stops the boot, then `createApp({ db, auth, staticDir })` and `listen` on `PORT` (default 3001) on every interface. It logs Google and Facebook with the redirect URI to register (`<SERVER_URL>/api/auth/callback/<id>`), the environment's OIDC provider under `[sso]` with its redirect URI (`<SERVER_URL>/api/auth/sso/callback/oidc`), when the setup window closes on an instance with no accounts, and warns under `[auth]` when `SECURE_LOCAL_NET` is on, and when nobody can sign in (no `SMTP_URL`, no provider and no `SECURE_LOCAL_NET`; pairing from the login page is still open then)
5. `stopOnSignals(server, { after: closeDatabase })`: on SIGTERM or SIGINT it stops taking requests, lets the open ones finish (cutting them after the kit's `HTTP_DEFAULTS.drainSeconds`), closes the database and exits, inside `HTTP_DEFAULTS.shutdownDeadlineSeconds`

Every log line carries a `[subsystem]` tag: `[preflight]`, `[db]`, `[server]`, `[auth]`, `[sso]`, `[graphql]`, `[email]`.

## HTTP

| Route                                    | What answers                                                                                                              |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `/graphql`                               | Yoga, behind `express.json({ limit: HTTP_DEFAULTS.bodyLimit })` (1 MB; over it is 413). GraphiQL outside production       |
| `GET /healthz`                           | `{ ok, version }`, or 503 when Postgres doesn't answer. Why is logged under `[health]`, never answered                    |
| `GET /sso/:provider`                     | Starts a sign-in with Google or Facebook: a 302 to the provider, with better-auth's state cookie                          |
| `GET /api/auth/callback/:provider`       | Where Google or Facebook sends the browser back: better-auth's own callback, then a 302 to the app                        |
| `GET /api/auth/oidc-pairing/sign-in/:id` | Starts a sign-in with an OIDC provider (the pairing plugin's route); an id no provider has goes to `/login?error=sso_off` |
| `GET /api/auth/sso/callback/:id`         | Where an OIDC provider sends the browser back: `@better-auth/sso`'s callback, ending on `/auth/sso?token=…`               |
| everything else                          | The SPA: a file from `app/dist`, or `index.html`                                                                          |

No CORS headers are sent: Yoga's `cors` is off. Production serves the app and the API from one origin, and in development the app reaches the API through Vite's proxy (`app/vite.config.ts`), which forwards `/graphql`, `/sso/` and `/api/auth/`. So `SERVER_URL` defaults to `APP_URL` in both, and a provider's state cookie comes back to the origin that set it.

`trust proxy` is `TRUST_PROXY` (default false): set it to the number of proxies in front, so `ctx.ip` is the client's address. The sign-in throttle keys on it: behind a proxy with it unset, every client shares the proxy's address and one budget.

better-auth's REST routes (`/api/auth/*`) are not mounted: its endpoints are served as GraphQL fields. The exceptions are a provider's start and callback, which a browser has to be redirected through.

## Schema

`graphql/build-schema.ts` exports `createSchema(db)`, which builds the one schema `/graphql` serves:

1. drizzle-graphql's `buildSchema(db, …)` generates queries, filters, aggregates and the writes `features` allows, over every table but the ones `exclude` names. `scope` and `contextValues` (tenancy.ts) and each domain's `onWrite` hooks go in here, with `limits` (the kit's `OPERATION_LIMIT_DEFAULTS.defaultPageSize` / `maxPageSize`), `complexity: true` and a default ordering for vote slots (ballot `position`), votes (newest first), time blocks and members
2. Each generated single-row update and delete is wrapped to throw `NOT_FOUND` when its `where` matched no row
3. `applyAuthExtension` adds `authConfig`, and `applyBetterAuthExtension(schema, db)` adds better-auth's endpoints
4. `applyGroupsExtension`, `applyInvitesExtension` and `applyVotesExtension` add the hand-written mutations (graphql-js `extendSchema`, then resolvers assigned through `objectType`)
5. `applyAppPermissions` guards the result with graphql-casl's `applyPermissions`

`npm run codegen` runs `graphql/write-schema.ts`, which prints that schema to `server/src/__generated__/schema.graphql` for both codegen configs. It needs no database: with `DATABASE_URL` unset it uses a placeholder it never connects to.

### Access

Rows are shared by group membership. `scope` ANDs a filter into every generated read, update and delete, on every path a table is reached (a root list, `group(where:)`, a relation field, an aggregate), so a member reads everything in their groups and nothing outside them; a client `OR` can only narrow it. `contextValues` stamps `timeBlocks.userId` and takes `groups.ownerId` out of the update input. The per-table rules are in AGENTS.md.

`scope` can't tell a read from a write, and a member may read a row they may not change. graphql-casl (`permissions.ts`) is that second lock: the abilities say who may change what (`Group` by `ownerId`, `TimeBlock` by `userId`, `User` by `id`), and `scopeArgs` ANDs them into the generated write's `where` with the `drizzleFilters` adapter. drizzle-graphql 19's filters have `AND`, `OR` and `NOT` at every level, so the merge is a plain `{ AND: [clientWhere, conditions] }`, and a client `OR` stays inside it.

The permission map is `'*': accept` for reads (the scope refuses an anonymous caller with `UNAUTHENTICATED`) and an allow-list for `Mutation`: `'*': deny`, better-auth's served mutations (read off the schema, so a better-auth upgrade keeps them) and `pairSso`/`unpairSso` (`SSO_MUTATIONS`; open, because a new instance is set up signed out, and the resolvers decide), the hand-written mutations behind a signed-in check, and six generated writes (`createTimeBlock`, `updateTimeBlock`, `deleteTimeBlock`, `updateGroup`, `deleteGroup`, `updateUser`). Everything else drizzle-graphql generates, the bulk forms included, is `FORBIDDEN`.

### Write hooks

`onWrite` hooks run inside the write's transaction, so a throw rolls it back. They check; they never rewrite what is written (drizzle-graphql writes from a copy of the arguments).

- `groups` update, `users` update: `assertWritableColumns` refuses any column but the ones a client may set (name and threshold; the name), then the zod rules
- `timeBlocks` insert and update: `before` refuses server-owned columns; `after` (with `columns` naming `groupId`, `startsAt`, `endsAt`) checks the row as written, so an update that changes one end is checked against the whole row: the caller must be a member of its group (`NOT_FOUND` otherwise, moving a block included), and both ends must sit on the 30-minute grid **in UTC** with the end after the start (`BAD_USER_INPUT`)

None has a side effect outside the database; one that needs it goes through the payload's `onCommit`.

### Hand-written fields

A domain folder's `resolvers.ts` extends the schema with SDL and assigns resolvers. They don't inherit `scope`, so they reach a group through `groups/access.ts` (`loadMemberGroup`, `loadOwnedGroup`, both `NOT_FOUND` for a group out of reach), write in one transaction, send their emails after it commits (`sendEach(ctx.mailer, …)`), and read their result back with `graphql/read-back.ts`, so the caller's selection resolves exactly as the generated query would, through the same scope.

A hand-written field on a generated type (`Vote.rankedCount`) gets its parent as drizzle-graphql read it, which holds only the columns the query selected (`id` comes along when nothing else is selected), so it refuses a parent without its `id` as `BAD_USER_INPUT`. It loads through `ctx.loaders` (`graphql/loaders.ts`), so a list of votes is one query, and its own query joins `group_members` on the caller, so it counts nothing outside their groups even when handed an id. A write that changes what a loader counted clears it (`submitRankings`, `removeMember`).

Adding a table: add it to `scope` (tenancy.test.ts fails until you do), decide its generated writes in `features` and, for any to serve, put them on the permission map; then its domain folder's hooks and hand-written fields.

## Operation limits

The kit's `useOperationLimits` refuses an operation as `QUERY_TOO_COMPLEX` with a 400, before any resolver runs:

- A document longer than `maxTokens` (1,000), counted while it is parsed, so ten thousand copies of one field are refused before graphql-js's pairwise field comparison can spend seconds on them.
- Once it is validated, one deeper than `maxDepth` (8 fields; fragments are flattened, so they add no level), with more than `maxAliases` aliases (15), costing more than `maxCost` (10,000), or selecting more than 10,000 fields in all, which is too many to price. drizzle-graphql prices each generated list by the page it can return (its `limit`, else `defaultPageSize`, 50) times what each row selects; any other field costs `defaultFieldCost` (1). A `limit` over `maxPageSize` (500) is refused by drizzle-graphql as `DRIZZLE_LIMIT_EXCEEDED`. The numbers are the kit's `OPERATION_LIMIT_DEFAULTS`; an override goes in `useOperationLimits({ … })` and buildSchema's `limits`, from a group in `core/defaults.ts`.

## Context

`createContextFactory({ db, auth, limiter, mailer? })` builds each request's `Context`. The auth instance is built once, at boot, and never rebuilt: an OIDC pairing is a row the plugin reads per sign-in.

```typescript
interface Context {
  db: DB;
  auth: Auth; // the auth operations call ctx.auth.api.*; auth.providers is Google and Facebook, auth.setupWindow the window
  limiter: RateLimiter; // the sign-in throttle
  mailer: Mailer; // the invite and vote emails; sendMail unless a test passes its own
  userId: string | null;
  ip: string;
  headers: Headers;
  setCookie: (cookie: string) => void; // only a provider link's state cookie is ever sent
  loaders: Loaders; // createLoaders(db, userId): batching for hand-written fields on list items
}
```

Auth: `Authorization: Bearer <token>` → `sessionUserId(auth, headers)` (`auth/better-auth.ts`), which asks better-auth for the session in Postgres. A missing, ended or expired session is `userId: null`. Sessions last `AUTH_DEFAULTS.sessionTtlDays` (30) after their last use.

## Errors

Yoga masks every error that is not a `GraphQLError` as `Unexpected error.` (`INTERNAL_SERVER_ERROR`) and logs the original, with its cause, under `[graphql]`. So every failure a client should read is thrown with one of the kit's helpers (`@cubicecho/server-kit/graphql`), which set `extensions.code`, or with `refusal` (`core/errors.ts`) when it carries a `reason` too:

| Code                | Helper                                                     | When                                                                                                                                                                                              |
| ------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `UNAUTHENTICATED`   | `requireAuth(ctx)`, `unauthenticated()`                    | No session. The app drops its token on this code, so a bad sign-in link is never this                                                                                                             |
| `NOT_FOUND`         | `notFound(message)`                                        | The row doesn't exist, **or the caller can't reach it**: another group's, a member's block they didn't make, an owner-only action by someone else. One code, so ids can't be probed               |
| `FORBIDDEN`         | the permission map's `fallbackError`, `forbidden(message)` | A mutation off the allow-list, or changing the instance's sign-in without being allowed to (`sso/resolvers.ts`): a role refusal, never a row                                                      |
| `CONFLICT`          | `conflict(message)`                                        | The instance has to change first: pairing a provider over one already paired                                                                                                                      |
| `BAD_USER_INPUT`    | `badInput(message)`, `parseOrThrow`                        | Arguments the caller can fix, a spent or expired link or invite, accepting an invite while already a member, a vote in the wrong state, a pairing the provider refused (with `extensions.reason`) |
| `TOO_MANY_REQUESTS` | `rateLimited(message, retryAfter)`                         | The sign-in throttle, with `extensions.retryAfter` in seconds; and a provider rate-limiting a pairing (`extensions.reason: RATE_LIMITED`)                                                         |
| `QUERY_TOO_COMPLEX` | `tooComplex(message)`                                      | Only the limits plugins                                                                                                                                                                           |

drizzle-graphql's own errors keep their `DRIZZLE_*` codes (`DRIZZLE_LIMIT_EXCEEDED`, `DRIZZLE_MULTI_ROW_MATCH`, …). Its `onError` hands every other error on to Yoga, which masks it and logs its innermost cause; the library's own sanitizer would have answered it as a coded error and left nothing in the log.

Read a caught value with the kit's `errorMessage(error)`, which follows the `cause` chain (Drizzle puts the real reason there).

## Resolver Authoring

Guard clause order: auth, then the caller's reach (one `NOT_FOUND` for missing and out of reach), then the rule:

```typescript
const ownerId = requireAuth(context);
const group = await loadOwnedGroup(tx, args.groupId, ownerId); // NOT_FOUND unless they own it
if (args.userId === ownerId) {
  throw badInput("You own this group, so you can't remove yourself. Delete the group instead.");
}
```

Validate input with zod 4 at the resolver boundary, or in the table's `onWrite` hook for a generated write. Every rule carries a sentence the app can show. The kit puts the field's path before it when there is one (`name: Keep the group name to 100 characters or fewer.`) and lists every issue in `extensions.detail`:

```typescript
const input = parseOrThrow(createGroupInput, args);
```

## Auth Flow

better-auth (`auth/better-auth.ts`) keeps users, sessions and pending links in Postgres, with uuid ids, and signs with `BETTER_AUTH_SECRET`.

1. Client calls `signInMagicLink(email)`. Its `around` throttles, normalizes and checks the address, then better-auth stores the link's hashed token in `verifications` and `sendMagicLinkEmail` mails `${APP_URL}/auth/verify?token=…`
2. User opens the link → the app's `/auth/verify` page
3. Client calls `magicLinkVerify(token)`. better-auth spends the token, creates the user on first sign-in (named for the address's local part), and answers with a session `token`
4. Client stores the token and sends `Authorization: Bearer <token>`
5. `signOut` deletes the session row, so the token stops working everywhere

Under `SECURE_LOCAL_NET=true`, step 1 signs the address in at once: the account is found or created through better-auth's adapter (unverified), and the session comes back in `token` and `userId`. With no `SMTP_URL` and no `SECURE_LOCAL_NET`, `signInMagicLink` is refused as `BAD_USER_INPUT` and nobody can sign in.

Sign-in links expire in `AUTH_DEFAULTS.magicLinkTtlMinutes` (15) and work once. Invite links expire in `GROUP_DEFAULTS.inviteTtlDays` (7) and work once; the row makes its own token (32 random bytes) when it is inserted.

### Google and Facebook

`GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` and `FACEBOOK_CLIENT_ID`/`FACEBOOK_CLIENT_SECRET` turn each provider on; `.env.example` says how to get them. Both run through better-auth's `genericOAuth` plugin (`auth/providers.ts`): Google from its discovery document, with its id token verified against its keys and PKCE; Facebook from explicit endpoints, with the profile read from the Graph API's `/me`, which may take `AUTH_DEFAULTS.providerTimeoutMs` (10 s): past it, or when Graph cannot be reached, the reader has no profile, the failure is logged under `[auth]`, and the browser goes back to the login page. `createAuth`'s `providerEndpoints` points them elsewhere and its `settings` replaces `AUTH_DEFAULTS` members, which only the tests do.

1. The login page's button is a link to `${SERVER_URL}/sso/<provider>` (`authConfig.providers[].signInUrl`). `http/sso.ts` calls `signInSocial`, forwards the state cookie, and redirects to the provider
2. The provider sends the browser to `/api/auth/callback/<provider>`. `http/sso.ts` hands it to `auth.handler`, which checks the state, swaps the code and opens a session; the session cookie is dropped, a one-time token (`AUTH_DEFAULTS.oneTimeTokenTtlMinutes`, 3) is minted for it, and the browser goes to `${APP_URL}/auth/sso?token=…`. The token is added only when better-auth's `location` is on `APP_URL`'s origin (`appRedirect`); anywhere else is logged and sent to `/login?error=callback_failed`
3. The app's `/auth/sso` page calls `verifyOneTimeToken(token)` once, and keeps the bearer token it answers with. A spent, expired or unknown token is `BAD_USER_INPUT`
4. A refusal goes to `${APP_URL}/login?error=<code>&provider=<id>`, with better-auth's code. A provider that is unknown or not set up is `?error=sso_off`

Linking by address (`account.accountLinking` in `auth/better-auth.ts`):

- **No provider is trusted by name.** A sign-in reaches the account that has its address only when the provider says it checked the address.
- **Google** and the **OIDC providers** pass their own `email_verified` claim through (a missing claim counts as unchecked: Google's by `mapProfileToUser`, an OIDC provider's by `@better-auth/sso` with `trustEmailVerified`, which reads a missing claim as false). A Google-checked address signs in to the account that has it, even one made under `SECURE_LOCAL_NET` that nobody confirmed, and confirms it. An unchecked one that an account already has is refused as `account_not_linked` (from an OIDC provider, sso's wording, `account not linked`). `requireLocalEmailVerified` is off whichever providers are set up: one rule, keyed on the provider's claim, never on its name. The pairing plugin defaults it to off too; Ravocal states it, so its own setting is the one that holds. sso trusts no provider by name either (`trustProviderByName: false`, and no domain verification).
- **Facebook** never counts as checking an address, so a Facebook sign-in whose address an account already has is refused as `account_not_linked`; the reader signs in by email and connects Facebook in Settings.
- A new address makes a new account, with the address unconfirmed. No address at all is `email_not_found`.
- **The first proof of an address** (a magic link, or a Google or OIDC sign-in whose provider checked it; `SECURE_LOCAL_NET` proves nothing) ends every session the account had and deletes every provider account but the one proving it (`auth/unproven-access.ts`: better-auth database hooks that see the proof wherever better-auth confirms an address; the magic link also does it itself, `revokeUnprovenAccountAccess`). An OIDC sign-in runs in a transaction, and better-auth holds `after` hooks until it commits, so the session the proving request opened is noted by `session.create.before` and kept. So whoever made an account with someone else's address keeps no way in once its owner arrives. A provider connected from Settings after the proof is kept: an address is proven only once. Group memberships are not touched.
- **Connecting in Settings** is `linkSocialAccount(provider)` over GraphQL, as the signed-in reader, for Google and Facebook only: `@better-auth/sso` has no way to link a provider to a signed-in reader, so an OIDC provider is connected by signing in through it with the reader's address, and Settings says so. Its `around` points the provider back at `/settings`, and puts the state cookie on the GraphQL response (`ctx.setCookie`). The callback then links the provider to that reader, whatever address it has. Facebook's profile counts as checked only here, where `getOAuthState()` says the callback finishes a link, because better-auth links only trusted or checked providers.
- **Disconnecting** is `unlinkAccount(accountId)`. It is refused as `BAD_USER_INPUT` when it would leave no provider this instance offers (Google, Facebook or an OIDC provider) connected and no email way in (a confirmed address while links are sent, or `SECURE_LOCAL_NET`). better-auth also wants a session from the last day (`session.freshAge`); an older one is asked to sign in again.
- `listUserAccounts` lists the providers connected.

### OIDC providers, and pairing

OpenID Connect providers (heautou, Keycloak, Authentik, …) are `@better-auth/sso` providers, rows of `sso_providers`, kept by `@cubicecho/better-auth-oidc-pairing` (`oidcPairingPlugins` in `auth/better-auth.ts`), beside Google and Facebook on `genericOAuth`. Both plugins are installed at once; their routes do not overlap.

- **The environment's provider** is the plugin's `pinned`, under the id `oidc`: `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` (required: sso has no public clients), `OIDC_CLIENT_AUTH` (default `client_secret_basic`) and `OIDC_NAME` (default `AUTH_DEFAULTS.oidcName`, `SSO`), read by `envOidcProvider()`. Only index.ts passes `pinned` (or `null` when unset, which removes a row an earlier boot wrote); the instance `auth/endpoints.ts` builds to describe the GraphQL fields leaves it out, so it never touches the row. In tests every instance on one database agrees on it. It is listed as `ENV`, and can't be unpaired from the app. Its redirect URI, `<SERVER_URL>/api/auth/sso/callback/oidc`, is logged at boot under `[sso]`.
- **Paired providers**, up to `AUTH_DEFAULTS.oidcMaxProviders` (5) beside it, each under an id made from its name. A setup URL is `<issuer>#setup=<initial access token>&name=<label>`; the plugin checks the discovery document names that issuer before the token is sent, registers Ravocal (RFC 7591, `client_name: 'Ravocal'`, the redirect URI `<SERVER_URL>/api/auth/sso/callback/<id>`) and keeps the client. In production `pairSso` refuses an `http:` setup URL whose host is not loopback or private (`isPublicHttp`) as `BAD_URL`, before anything is sent. The setup token is never stored or logged. Unpairing deletes the client at the provider (RFC 7592) and forgets the row whatever it answers, warning under `[sso]` when the provider did not confirm.
- **The sign-in** starts at `/api/auth/oidc-pairing/sign-in/<id>` (`authConfig.ssoProviders[].signInUrl`, absolute) and comes back to `/api/auth/sso/callback/<id>`, both forwarded to `auth.handler` by `http/sso.ts`. It ends on `${APP_URL}/auth/sso?token=…` with the plugin's one-time token, which `verifyOneTimeToken` spends after trying better-auth's own (`auth/endpoints.ts`), so the app's page is the same for every provider. A button for a provider that has gone lands on `/login?error=sso_off`. A new account is named from `name`, then `preferred_username`, then the address's local part, by the plugin; nothing in Ravocal fills a blank name in before it.
- **Lost with genericOAuth:** `requireIdTokenVerification` (sso verifies an id token when one is sent, but accepts a token response without one and reads the userinfo endpoint), and public clients.
- **The boot move** (`sso/migrate.ts`, before the auth instance is built): a pairing in `oidc_settings` is moved to the new callback at the provider (RFC 7592, on the origin it was paired on) and becomes a provider row under an id of its own, never `oidc`. A provider that refuses drops the pairing, a public client (no secret) is dropped and deleted at the provider, and an unreachable one keeps the row for the next start; each is logged under `[sso]`.

**GraphQL** (`sso/resolvers.ts`, over the plugin's `auth.api`): `ssoSetup { providers { providerId name source issuer redirectUri } canPair maxProviders setupWindowEndsAt }`, readable signed out, with `issuer` only for a caller who may pair; `pairSso(setupUrl)` and `unpairSso(providerId)` answer the same type. All three are on the permission map's allow-list. The plugin's refusals keep its code as `extensions.reason`: `NOT_ALLOWED_TO_PAIR` is `FORBIDDEN` (reason `SETUP_WINDOW_CLOSED` while nobody has an account), `SET_BY_ENVIRONMENT` is `FORBIDDEN`, `ALREADY_PAIRED` and `TOO_MANY_PROVIDERS` are `CONFLICT`, `NO_SUCH_PROVIDER` is `NOT_FOUND`, `RATE_LIMITED` is `TOO_MANY_REQUESTS`, and the rest are `BAD_USER_INPUT`. `FORBIDDEN` is about the instance, not a row, so the NOT_FOUND rule does not apply.

- **Who may pair** (`mayChangeSignIn` in `auth/admin.ts`, the plugin's `canPair`): the admin, at any time; or, while the instance has no accounts at all, anyone, but only within the setup window, `AUTH_DEFAULTS.ssoSetupWindowMinutes` (15) after the server started (`startedAt`, captured first in index.ts). So whoever installs it can set sign-in up from the login page, and a stranger who finds an empty instance later cannot. Once anyone has an account, a stranger's provider could vouch for an existing address, so only the admin may. After the window closes, the login page says so and how to open it again: restart the server, or sign in by email link and pair from Settings.

**The admin** (`auth/admin.ts`): `users.is_admin`. better-auth's `databaseHooks.user.create.after` runs `claimFirstAdmin(db, userId)` for every new account, whichever way it signed in: one `UPDATE … WHERE NOT EXISTS (an admin)`, and the partial unique index `uq_users_one_admin` refuses the later of two first sign-ups that commit together. The `oidc_pairing` migration made the oldest account the admin on an instance that already had accounts. The column is readable like the rest of `users`, and the users update hook keeps it out of `updateUser`.

Rate limit: `signInMagicLink`, `magicLinkVerify` and `verifyOneTimeToken` call `throttle(ctx, flow, email?)` first, and so do `pairSso` and `unpairSso` (by address, each with its own budget: they change how people sign in, and anyone may call them while there are no accounts). The limiter (the kit's `createRateLimiter`, `RATE_LIMIT_DEFAULTS`: 5 per 15 minutes per key) counts by client address and, for `signInMagicLink`, by normalized email, and refuses past the budget as `TOO_MANY_REQUESTS`. better-auth's own limiter only runs on its REST routes, which are not mounted. The counts are in process.

## Email Service

`server/src/auth/email.ts` sends every email (sign-in links, invites, votes) through one nodemailer transport over `SMTP_URL`, from `SMTP_FROM` (default `ravocal@` the host of `APP_URL`). The invite and vote messages are written in `invites/email.ts` and `votes/email.ts`, and sent through `ctx.mailer` (`sendMail` unless a test passes its own) once the write they announce has committed; `sendEach` logs a failed send under `[email]` by subject, without the address, rather than fail a write that has happened. Times in the result email are in UTC. With `SMTP_URL` unset, invite and vote emails are printed to the console under `[email]`, and no sign-in link is sent at all: links are never printed or logged. In development `npm run db:up` starts Mailpit, which `.env.example`'s `SMTP_URL` points at; read the mail at http://localhost:8036.

## Testing

- `__tests__/helpers.ts`: `createClient(db, userId, { auth, limiter, ip, headers, cookies, mail })` runs operations in-process against the real, guarded schema, and `mail` collects what its mailer sent; `expectError` returns `{ message, code, extensions }`. `createTestAuth(db, { providers, providerEndpoints, pinned, startedAt })` is real better-auth on PGlite with sign-in links captured in `links` (no Google or Facebook unless given, and the environment's OIDC row left alone unless `pinned` is), `createLinklessAuth(db)` has no way to send one, and `createSessionToken(auth, userId)` starts a real session
- `__tests__/graphql/access.test.ts`: every row of the access table, as owner, member and outsider: reads, every write, a client `OR` that can't widen a read or a write, and `NOT_FOUND` for a filtered single-row write
- `__tests__/graphql/tenancy.test.ts`: every exposed table has a scope, the auth and server tables (`oidc_settings`, `sso_providers`) are unreachable, no input takes a nested relation, every generated write the map doesn't name is refused, and every served better-auth operation, `ssoSetup`, `pairSso` and `unpairSso` are allowed
- `__tests__/groups/`, `invites/`, `time-blocks/`, `votes/`: `createGroup` and `removeMember`; inviting, accepting (once, before expiry, from any address, not while already a member) and cancelling; the UTC grid; starting, forcing (the owner-first order read back from the stored positions), ranking and closing a vote. `votes/tally.test.ts` is the pure algorithm
- `__tests__/auth/endpoints.test.ts`: sign-in, verify, bad links as `BAD_USER_INPUT`, sign-out, sessions, `SECURE_LOCAL_NET` and `authConfig`
- `__tests__/auth/rate-limit.test.ts`: the limiter's window, and the sixth sign-in refused by address and by email
- `__tests__/auth/admin.test.ts`: the first account becomes the admin and no other, even signing up at once; a second admin is refused; the `oidc_pairing` migration on PGlite makes the oldest account the admin
- `__tests__/http/app.test.ts`: the real `createApp` over HTTP against PGlite: health, the body cap, the operation limits (with introspection and every document in `app/src` let through), masking, the SPA and CORS
- `__tests__/http/sso.test.ts`: Google, Facebook and the environment's OIDC provider (`pinned`) signing in through the real app over HTTP, against a stand-in for all three on a loopback port (`http/fixtures/fake-provider.ts`: Google's and the OIDC half are `http/fixtures/oidc-issuer.ts`, discovery, a JWKS from jose, a userinfo endpoint and a token endpoint checking PKCE and the client the way it was registered, a Basic or a form secret; Facebook's a Graph-style `/me`, which can be made to never answer). The one-time tokens and where they may go, each client auth method, the new redirect URI, names from `preferred_username` and the local part, a reader with no address, a Graph that hangs, linking by address, the first proof of an address (by an OIDC sign-in too), connecting and disconnecting (an OIDC account counts as a way in, and can't be connected from Settings), `sso_off`, an unset `OIDC_ISSUER` forgotten at the next boot, and `authConfig`
- `__tests__/sso/pairing.test.ts`: pairing through the real app over HTTP against a Dynamic Client Registration stand-in (`sso/fixtures/fake-dcr.ts`, whose sign-in half is `oidc-issuer.ts`, and which reads, updates and deletes its client by RFC 7592): the registered redirect URI and the button without a restart, each refusal and its code, a forged issuer refused before the token is sent, several providers and the limit, who may pair (the window open, closed, and the admin after it), the throttle, unpairing by id (a 404 as gone, the row forgotten on a refusal), an `ENV` provider beside paired ones, a public `http:` setup URL in production, signing in through a paired provider with both linking outcomes, and the setup token in no log line or response
- `__tests__/sso/migrate.test.ts`: the boot move: moved on the origin it was paired on, never under `oidc`, signing in after; dropped when the provider refuses or the client is public; deferred when it can't be reached
- `__tests__/http/shutdown.test.ts`: `stopOnSignals` in a child process, sent SIGTERM mid-request

## Running the Server

```bash
npm run dev:server    # hot-reload via --watch
npm run dev           # server + app concurrently
```

The server listens on `PORT` (default 3001). GraphiQL is at `http://localhost:3001/graphql` outside production.

In production it runs from the image (`node server/src/index.ts` as `USER node`, `NODE_ENV=production`), serving the built app from `app/dist` beside the API. `docker-compose.yml` runs it with Postgres; AGENTS.md (Deployment, CI) covers the image, the compose file and the boot job that checks both.
