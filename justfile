set dotenv-load

# List the recipes.
default:
    @just --list

# Format the Rust code.
fmt:
    cargo fmt

# Regenerate the API artifacts (Rust types and router, the web client and its zod schemas) from the SDL in `api/`.
generate:
    graphql-rpcgen generate

# Validate the SDL and fail if the generated files are stale.
generate-check:
    graphql-rpcgen check

# Every check this lane is held to.
check-lane:
    graphql-rpcgen check
    cargo fmt --check
    cargo sort -c -w
    cargo machete backend/crates
    cargo workspace-lints
    cargo deny --log-level error check --hide-inclusion-graph
    cargo clippy --workspace --all-targets -- -D warnings

# Unit tests; pass nextest arguments to select, e.g. `just test -p db`.
test *args:
    cargo nextest run {{args}}

# Start the development database.
db-up:
    docker compose up -d postgres

# Destroy every development volume (the database and the object store), start the database fresh and apply the schema.
db-reset:
    docker compose down -v
    docker compose up -d postgres
    cargo run -p server -- migrate up

# The server for development: database, schema, then serve.
dev: db-up
    cargo run -p server -- migrate up
    cargo run -p server -- run

# Install the web client's packages as the lockfile names them.
frontend-install:
    pnpm install --frozen-lockfile

# The web client's checks: translations in parity, types, Svelte.
frontend-check:
    pnpm --filter ./frontend run check

# The web client's unit tests; pass vitest arguments to select.
frontend-test *args:
    pnpm --filter ./frontend run test {{args}}
