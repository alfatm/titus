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
| `TITUS_TEST_S3_ENDPOINT` | none, required by the S3 tests | an S3 server the sealed-segment tests write to, e.g. `http://127.0.0.1:9007`; read by tests only (`s3store`), never by the server — `just test-s3` starts and points at one (`s3-test` in `docker-compose.yml`) |
| `TITUS_TEST_S3_ACCESS_KEY` | none, required by the S3 tests | the access key of that test S3 server; read by tests only (`s3store`), given by `just test-s3` |
| `TITUS_TEST_S3_SECRET_KEY` | none, required by the S3 tests | the secret key of that test S3 server; read by tests only (`s3store`), given by `just test-s3` |
| `TITUS_TEST_S3_BUCKET` | none, required by the S3 tests | the bucket on that test S3 server the tests write into; created by `just test-s3` (`s3-test-init` in `docker-compose.yml`), read by tests only (`s3store`) |
