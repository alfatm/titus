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
# so an empty selection cannot silently run every ignored test, and a selection that matches no database test
# fails instead of passing on nothing.
test-db +args:
    docker compose --profile test up -d --wait postgres-test
    TITUS_TEST_DATABASE_URL=postgres://titus:titus_test_password@127.0.0.1:5434/postgres cargo nextest run --run-ignored ignored-only {{args}}

# Start the PostgreSQL the database tests run on and wait until its healthcheck answers.
test-db-up:
    docker compose --profile test up -d --wait postgres-test

# Remove the test database server; its data is tmpfs, so it keeps nothing between runs.
test-db-down:
    docker compose --profile test rm -f -s postgres-test

# The tests that need an object store: starts the test store, waits until its healthcheck answers,
# creates the bucket with the one-shot init, then runs the `#[ignore = "s3"]` tests against it. Pass
# nextest arguments to select, e.g. `just test-s3 -p s3store`; a bare `just test-s3` is refused by
# just itself, so an empty selection cannot silently run every ignored test, and a selection that
# matches no S3 test fails instead of passing on nothing.
test-s3 +args:
    docker compose --profile test up -d --wait s3-test
    docker compose --profile test run --rm s3-test-init
    TITUS_TEST_S3_ENDPOINT=http://127.0.0.1:9007 TITUS_TEST_S3_ACCESS_KEY=titus TITUS_TEST_S3_SECRET_KEY=titus_test_password TITUS_TEST_S3_BUCKET=titus-test cargo nextest run --run-ignored ignored-only {{args}}

# Start the S3 server the object-store tests run on, wait until its healthcheck answers, and make
# sure the bucket they use exists (idempotent: `mc mb -p` answers success for a standing bucket).
test-s3-up:
    docker compose --profile test up -d --wait s3-test
    docker compose --profile test run --rm s3-test-init

# Remove the test object store and its init; its data is tmpfs, so it keeps nothing between runs.
test-s3-down:
    docker compose --profile test rm -f -s s3-test s3-test-init

# Fill the development database with offidia's demo (dev and dev2, its pages and databases in English) and the object store with its rows' files; a second run changes nothing. It applies no schema: `just dev` or `just db-reset` does, and the seed refuses a database with pending migrations.
seed: services-up
    cargo run -q -p seed

# Start the development database and wait until its healthcheck answers.
db-up:
    docker compose up -d --wait postgres

# Start the database, the object store and the identity provider, wait until each answers, then make the bucket (apart: `up --wait` fails on a one-shot that exited, even with 0).
services-up:
    docker compose up -d --wait postgres s3 dex
    docker compose run --rm mc

# Destroy every development volume (the database and the object store), start the database fresh and apply the schema.
db-reset:
    docker compose down -v
    docker compose up -d --wait postgres
    cargo run -p server -- migrate up

# Everything for development under dekit (dekit.yaml): services, schema, the server restarted on Rust changes, the web client on http://127.0.0.1:5173.
dev:
    trap 'dekit runner stop' HUP INT TERM; dekit

# Install the web client's packages as the lockfile names them.
frontend-install:
    pnpm install --frozen-lockfile

# The web client's checks: translations in parity, types, Svelte.
frontend-check:
    pnpm --filter ./frontend run check

# The web client's unit tests; pass vitest arguments to select.
frontend-test *args:
    pnpm --filter ./frontend run test {{args}}
