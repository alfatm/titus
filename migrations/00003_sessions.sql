-- Sessions: one row per signed-in browser. The token itself is never stored, only its BLAKE3 hash: a copy of
-- this database hands out no live credentials, so it cannot replay a session. Users are never deleted, so no
-- row here ever needs a cascade.
CREATE TABLE sessions (
    token_hash bytea PRIMARY KEY CHECK (octet_length(token_hash) = 32),
    user_id uuid NOT NULL REFERENCES users (id),
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL
);
CREATE INDEX sessions_expires_at ON sessions (expires_at);
