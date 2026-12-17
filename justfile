set dotenv-load

# List the recipes.
default:
    @just --list

# Format the Rust code.
fmt:
    cargo fmt

# Every check this lane is held to.
check-lane:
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
