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

# The tests that need a database: starts the test server, then runs the `#[ignore = "database"]` tests against it.
# Pass nextest arguments to select, e.g. `just test-db -p db`; a bare `just test-db` is refused by just itself,
# so an empty selection cannot silently run every ignored test. A selection holding no database test at all
# (`just test-db -p testkit`) passes rather than errors — those tests ran under plain `just test`.
test-db +args:
    docker compose --profile test up -d --wait postgres-test
    TITUS_TEST_DATABASE_URL=postgres://titus:titus_test_password@127.0.0.1:5434/postgres cargo nextest run --run-ignored ignored-only --no-tests pass {{args}}

# Start the PostgreSQL the database tests run on and wait until its healthcheck answers.
test-db-up:
    docker compose --profile test up -d --wait postgres-test

# Remove the test database server; its data is tmpfs, so it keeps nothing between runs.
test-db-down:
    docker compose --profile test rm -f -s postgres-test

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
