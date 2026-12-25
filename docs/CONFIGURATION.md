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
| `TITUS_PUBLIC_URL` | none, required | the origin members reach this install at, `http(s)` with no path, written as a browser writes it (no default port, an ASCII host, no trailing dot) — cookies, the sign-in redirect and the sign-out's same-site check are keyed to it |
| `TITUS_OIDC_ISSUER` | none, required | the identity provider's issuer URL; its endpoints are found by discovery |
| `TITUS_OIDC_CLIENT_ID` | none, required | the client id registered at the provider |
| `TITUS_OIDC_CLIENT_SECRET` | none | the client secret; unset or blank means a public client |
| `TITUS_OIDC_TOKEN_ENDPOINT_AUTH_METHOD` | the provider's discovery decides | how the secret reaches the token endpoint: `client_secret_basic` or `client_secret_post` |
| `TITUS_SESSION_HOURS` | `336` | how long a signed-in browser stays signed in, counted from the sign-in rather than from the last activity: 1 to 8760 hours |
| `TITUS_S3_ENDPOINT` | AWS's own endpoint for the region | the S3 server the sealed segments live on, e.g. `http://127.0.0.1:9005`; unset means AWS |
| `TITUS_S3_REGION` | `us-east-1` | the region sealed-segment requests are signed with |
| `TITUS_S3_BUCKET` | none, required | the bucket the sealed segments live in, and the uploaded files under `assets/` |
| `TITUS_S3_ACCESS_KEY` | none, required | the access key the store signs with; there is no credential chain to fall back on |
| `TITUS_S3_SECRET_KEY` | none, required | the secret key the store signs with; never printed, `{:?}` included |
| `TITUS_S3_PATH_STYLE` | `true` | `true` or `false`: `true` addresses the bucket in the path (`<endpoint>/<bucket>/<key>`), which self-hosted servers without wildcard DNS need |
| `TITUS_SEAL_INTERVAL_SECONDS` | `60` | how often the seal scheduler asks which pages are due: 1 to 3600 seconds |
| `TITUS_UPLOAD_MAX_MB` | `50` | the largest file a member can upload, in mebibytes: 1 to 1024; a running upload holds its file in the server's memory twice, and the store must take it within 5 minutes |
| `TITUS_LINK_PREVIEWS` | `true` | `true` or `false`: whether the server reads the web pages members bookmark (D-042) for their title, description, picture and icon. On, the server asks, from its own network, any public address a signed-in member names, on ports 80 and 443 only, and YouTube's and Vimeo's oEmbed addresses for their videos; `false`: nothing is ever asked, and every preview is refused |

The S3 server must honour `If-None-Match: *` on PUT: a sealed segment is written once. A server that ignores
the header (MinIO before late 2024, older Ceph RGW) overwrites silently: today only with identical bytes, since
a key names its run of edits, but write-once then rests on the journal alone. The bucket must already exist — the server
never creates it.

The schema creates the PostgreSQL extension `pg_trgm`, which the database's owner may create (a role that does
not own the database needs it created beforehand); search narrows non-Latin text through its index only when the
database's `LC_CTYPE` is a UTF-8 locale (`en_US.UTF-8`, `C.UTF-8` — the official image's default is one); under
`C` it gives the same answers, more slowly.

Register `<TITUS_PUBLIC_URL>/v1/auth/callback` with the provider as this install's redirect URI: the sign-in
ends there, and the provider compares the address the browser returns with byte for byte what was registered.

## Commands

| Command | What it does |
|---|---|
| `titus-server run` | serves the HTTP API; refuses to start while a migration is pending (`run` alone, as no subcommand) |
| `titus-server migrate up` | applies every pending migration and exits |
| `titus-server migrate status` | lists the applied and the pending migrations, applying nothing |
| `titus-server search rebuild` | re-reads every page into the search index now and prints each page it could not read; exits non-zero if there was one. The running server keeps the index current by itself: this is for a server that is down, or an index wanted at once |

## For tests

| Variable | Default | Meaning |
|---|---|---|
| `TITUS_TEST_DATABASE_URL` | none, required by the database tests | a PostgreSQL server whose role may create databases, where every test gets a database of its own; read by tests only (`testkit`), never by the server, and refused when it names the `TITUS_DATABASE_URL` server — `just test-db` starts and points at one (`postgres-test` in `docker-compose.yml`) |
| `TITUS_TEST_S3_ENDPOINT` | none, required by the S3 tests | an S3 server the sealed-segment tests write to, e.g. `http://127.0.0.1:9007`; read by tests only (`s3store`), never by the server — `just test-s3` starts and points at one (`s3-test` in `docker-compose.yml`) |
| `TITUS_TEST_S3_ACCESS_KEY` | none, required by the S3 tests | the access key of that test S3 server; read by tests only (`s3store`), given by `just test-s3` |
| `TITUS_TEST_S3_SECRET_KEY` | none, required by the S3 tests | the secret key of that test S3 server; read by tests only (`s3store`), given by `just test-s3` |
| `TITUS_TEST_S3_BUCKET` | none, required by the S3 tests | the bucket on that test S3 server the tests write into; created by `just test-s3` (`s3-test-init` in `docker-compose.yml`), read by tests only (`s3store`) |
