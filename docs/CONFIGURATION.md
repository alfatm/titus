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
