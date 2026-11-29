# Ravocal

Site: <https://cubicecho.github.io/ravocal/>

Group scheduling with ranked-choice voting. Create a group and invite people by email. Each member marks the blocks
of time they are free. The owner then starts a vote over the slots enough of the group shares; members rank them, and
the winning slot shows in the app. When too few slots overlap, the owner can force a vote that puts their own free
time first.

It is one container, which serves the app and its GraphQL API from the same origin, plus Postgres.

## Quickstart

You need Docker with Compose. Nothing to clone and nothing to build:

```bash
mkdir ravocal && cd ravocal
curl -fsSLO https://raw.githubusercontent.com/cubicecho/ravocal/main/docker-compose.yml

# The secret better-auth signs sessions with, and sign-in by address alone (see below).
printf 'BETTER_AUTH_SECRET=%s\nSECURE_LOCAL_NET=true\n' "$(openssl rand -hex 32)" > .env

docker compose up -d
```

Ravocal is on <http://localhost:3001>. The server applies the database migrations at boot, so a fresh install has no
setup step. `docker compose up -d --wait` returns once `/healthz` answers.

`SECURE_LOCAL_NET=true` signs in whoever types an email address, which is right on your own machine and wrong
anywhere else. To email sign-in links instead, drop that line and set `SMTP_URL` (see [Sign-in methods](#sign-in-methods)).

- Keep `.env`. Changing `BETTER_AUTH_SECRET` signs everyone out.
- Your data is in the `ravocal_pgdata` volume, which survives `docker compose down` (but not `down -v`).
- Upgrade with `docker compose pull && docker compose up -d`. Migrations run on the next boot.
- The image is `ghcr.io/cubicecho/ravocal`, tagged with each release's version as well as `latest`. To stay on one
  version, change `image:` in `docker-compose.yml` to that tag.

## Configuration

`docker-compose.yml` reads `.env` from its own directory and passes each variable to the container. Every variable,
its default and what it does is in [`.env.example`](.env.example). What an install usually sets:

| Variable                                              | Default                             |                                                                                                                      |
| ----------------------------------------------------- | ----------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `BETTER_AUTH_SECRET`                                  | none                                | **Required.** `openssl rand -hex 32`. The server refuses a missing, placeholder or short one.                        |
| `APP_URL`                                             | `http://localhost:3001`             | The address people open. Links in emails and the providers' redirect URIs are built from it.                         |
| `SMTP_URL`, `SMTP_FROM`                               | unset                               | Outgoing mail, e.g. `smtps://user:pass@smtp.example.com:465`.                                                        |
| `SECURE_LOCAL_NET`                                    | `false`                             | Sign in with an address alone. Private networks only.                                                                |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`            | unset                               | Sign in with Google. Both or neither.                                                                                |
| `FACEBOOK_CLIENT_ID`, `FACEBOOK_CLIENT_SECRET`        | unset                               | Sign in with Facebook. Both or neither.                                                                              |
| `OIDC_ISSUER`, `OIDC_CLIENT_ID`                       | unset                               | Sign in with your own OpenID Connect provider. Both or neither; or pair providers from the app, or both.             |
| `OIDC_CLIENT_SECRET`, `OIDC_CLIENT_AUTH`, `OIDC_NAME` | unset, `client_secret_basic`, `SSO` | That provider's secret (required with `OIDC_ISSUER`), how it is sent, and the button's label.                        |
| `SERVER_URL`                                          | `APP_URL`                           | Where a browser reaches the server, if not at `APP_URL`.                                                             |
| `TRUST_PROXY`                                         | `false`                             | `1` behind one reverse proxy, so sign-in is rate-limited per visitor, not per proxy.                                 |
| `PORT`                                                | `3001`                              | The host port the app is published on.                                                                               |
| `POSTGRES_PASSWORD`                                   | `ravocal`                           | The compose Postgres's password. Set it before the first `up`. Postgres isn't published outside the compose network. |

The server checks its configuration before it starts, and exits with a sentence saying what to fix.

### Behind a reverse proxy

Put TLS in front (Caddy, Traefik, nginx), set `APP_URL` to the public `https://` address, and set `TRUST_PROXY=1`.
Never set `SECURE_LOCAL_NET` on an instance the internet can reach. The server refuses it when `APP_URL` is a public
host.

## Sign-in methods

There are no passwords. Set at least one of these. With none, the server starts, warns in its log, and nobody can sign
in until a provider is paired from the login page.

- **Email link.** Set `SMTP_URL` to a mail relay. Readers type their address and get a link that signs them in once.
  Invite and vote emails go out the same way. Without `SMTP_URL`, those emails are printed to the server's log.
- **`SECURE_LOCAL_NET=true`.** Typing an address signs straight in: the network is the credential. For a home network
  or a machine only you can reach. The server refuses it unless `APP_URL`'s host is private (localhost, a dotless
  name, `.lan`, `.local`, `.internal`, `.home.arpa`, or a private address).
- **Google and Facebook.** Create an OAuth client with each provider and set its pair. Register these redirect URIs,
  exactly (`SERVER_URL` is `APP_URL` unless you set it):

  ```
  <SERVER_URL>/api/auth/callback/google
  <SERVER_URL>/api/auth/callback/facebook
  ```

  The server prints each one at boot. [`.env.example`](.env.example) walks through both consoles step by step.
  A Google sign-in reaches the account that has its address only when Google says it checked the address. Facebook
  never says so, so a Facebook sign-in whose address already has an account is refused, and the reader signs in by
  email and connects Facebook in Settings.
- **Your own OpenID Connect providers** (heautou, Keycloak, Authentik, …), each a "Continue with <name>" button. Two
  ways, which work together:
  - **Pair them from the app.** If a provider supports Dynamic Client Registration, its admin makes a setup URL for
    Ravocal (`<issuer>#setup=<token>&name=<label>`). On a brand-new instance, the login page offers "Set up sign-in"
    for the first 15 minutes after the server starts: paste the URL, and the button appears. Past that, restart the
    server to open it again, or sign in by email link and pair from Settings. Once anyone has an account, only the
    admin can pair or unpair, under Settings, "Single sign-on", up to five providers. The admin is the first account
    ever made (on an instance that had accounts before, the oldest one). The setup URL works once, and Ravocal never
    stores or logs its token. In production it must be `https://`, unless the provider is on the same machine or a
    private network.
  - **Set one in the environment.** Register a confidential client with redirect URI
    `<SERVER_URL>/api/auth/sso/callback/oidc` (the server prints it at boot), then set `OIDC_ISSUER`,
    `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET`. It is offered beside any paired ones, and the app cannot change it.
    The server refuses to start without the secret (public clients are not supported), and in production with an
    `http://` issuer on a public host.

  As with Google, a sign-in reaches the account that has its address only when the provider's `email_verified` claim
  says it checked the address. An OIDC provider can't be connected from Settings: signing in through it with your
  address is what connects it.

  **Upgrading from 1.x with `OIDC_ISSUER` set:** register the new redirect URI,
  `<SERVER_URL>/api/auth/sso/callback/oidc`, at your provider in place of `<SERVER_URL>/api/auth/callback/oidc`, and
  set `OIDC_CLIENT_SECRET` if you had none. A provider paired from the app moves over by itself at the first start
  (the log says so under `[sso]`); one paired as a public client, with no secret, has to be paired again.

## Development

Node 26 or later, and Docker for the database and mail.

```bash
git clone https://github.com/cubicecho/ravocal.git
cd ravocal
cp .env.example .env
npm ci
npm run db:up      # Postgres on 5436 and Mailpit (SMTP 1036, web UI 8036), from docker-compose.dev.yml
npm run dev        # The API on 3001 (migrates at boot) and the app on http://localhost:5173
```

Sign-in links and every other email land in Mailpit: open <http://localhost:8036>. Or set `SECURE_LOCAL_NET=true` in
`.env` to sign in without one. `npm run db:down` stops Postgres and Mailpit.

If the Docker daemon is another machine (`docker context ls`), set `DEV_BIND=0.0.0.0` and put that machine's host in
`DATABASE_URL` and `SMTP_URL`.

```bash
npm run check      # codegen, Biome and tsc across the three workspaces
npm test           # Vitest, on an in-memory Postgres (PGlite)
npm run build      # codegen and the app's Vite build
```

[AGENTS.md](AGENTS.md) describes how the pieces fit together, and [`docs/`](docs) goes into each.

### Running the image you built

`docker-compose.yml` pulls the published image. To run a build from your clone, tag it with the same name. Give it its
own env file, since your development `.env` points at the development database and Mailpit:

```bash
docker build -t ghcr.io/cubicecho/ravocal:latest .
printf 'BETTER_AUTH_SECRET=%s\nSECURE_LOCAL_NET=true\n' "$(openssl rand -hex 32)" > .env.compose
docker compose --env-file .env.compose up -d --wait
```

## CI

Every push to `main` and every pull request runs three jobs (`.github/workflows/ci.yml`):

- **check**: Biome, `tsc`, the tests and the build.
- **postgres**: applies every migration to an empty Postgres and checks that the models match them. It also applies
  the migrations around rows a data migration rewrites (`npm run check:data-migrations -w db`) and checks the result.
- **boot**: builds the image, starts `docker-compose.yml` on a fresh volume, and checks `/healthz`, an anonymous
  query, `authConfig` and the app page. Then it checks that `docker compose stop` exits cleanly.

## Releases

Once CI passes on a push to `main`, a merged pull request included, the release workflow runs
(`.github/workflows/release.yml`); a commit that fails CI is never released.
[semantic-release](https://semantic-release.gitbook.io) reads the conventional commit messages since the last
release. A `feat:` makes a minor version, a `fix:` or `perf:` a patch, and a `BREAKING CHANGE:` footer a major.
`chore:`, `docs:`, `ci:`, `build:`, `refactor:` and `test:` make none, so a push carrying only those releases
nothing. When there is a version, the workflow:

1. Tags `vX.Y.Z`, writes the GitHub release and `CHANGELOG.md`, and commits the changelog and the version in
   `package.json` back to `main` (`chore(release): X.Y.Z [skip ci]`, which doesn't start another release).
2. Builds the image and pushes it to GHCR as `ghcr.io/cubicecho/ravocal`, tagged `X.Y.Z` and `latest`.

It needs no secrets: the workflow's own `GITHUB_TOKEN` pushes the tag, the commit and the image. The first run cuts
`1.0.0`. After it, make the package public once, in its settings on GitHub (**Package settings > Change
visibility**), so `docker compose pull` works without signing in. **Actions > Release > Run workflow** with a
version pushes the image for that release again, built from its tag, without cutting a new one.
