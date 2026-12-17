# Configuration

What the server reads, and the commands it answers. The values matching the development services of
[`docker-compose.yml`](../docker-compose.yml) are in [`.env.example`](../.env.example).

## Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `TITUS_LISTEN` | `127.0.0.1:5300` | address the server listens on |
| `TITUS_DATABASE_URL` | none, required | PostgreSQL URL |
| `TITUS_DATABASE_MAX_CONNECTIONS` | `10` | pool size |
| `TITUS_MIGRATIONS_DIR` | `migrations` | directory of the migration files |
| `TITUS_LOG_FORMAT` | `text` | `text` or `json` |
| `TITUS_PUBLIC_URL` | none, required | the origin members reach this install at, `http(s)` with no path — cookies and the sign-in redirect are keyed to it |
| `TITUS_OIDC_ISSUER` | none, required | the identity provider's issuer URL; its endpoints are found by discovery |
| `TITUS_OIDC_CLIENT_ID` | none, required | the client id registered at the provider |
| `TITUS_OIDC_CLIENT_SECRET` | none | the client secret; unset or blank means a public client |
| `TITUS_OIDC_TOKEN_ENDPOINT_AUTH_METHOD` | the provider's discovery decides | how the secret reaches the token endpoint: `client_secret_basic` or `client_secret_post` |
| `TITUS_SESSION_HOURS` | `336` | how long a signed-in browser stays signed in: 1 to 8760 hours |

## Commands

| Command | What it does |
|---|---|
| `titus-server run` | serves the HTTP API; refuses to start while a migration is pending (`run` alone, as no subcommand) |
| `titus-server migrate up` | applies every pending migration and exits |
| `titus-server migrate status` | lists the applied and the pending migrations, applying nothing |

## For tests

| Variable | Default | Meaning |
|---|---|---|
| `TITUS_TEST_DATABASE_URL` | none, required by the database tests | a PostgreSQL server whose role may create databases, where every test gets a database of its own; read by tests only (`testkit`), never by the server, and refused when it names the `TITUS_DATABASE_URL` server — `just test-db` starts and points at one (`postgres-test` in `docker-compose.yml`) |
