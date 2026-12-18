-- Uploaded files (D-0MA): one row per distinct content, keyed by the BLAKE3 hash of its bytes, whose bytes live in
-- the S3 store under `assets/<id>`. The object is written before the row, so a row always has its bytes; an object
-- without a row is an upload whose row never landed and costs only its storage. Nothing deletes either: a block
-- naming an asset can come back by undo, by a move or by a restored version at any time.
CREATE TABLE assets (
    id         text PRIMARY KEY CHECK (id ~ '^[0-9a-f]{64}$'),
    size       bigint NOT NULL CHECK (size >= 0),
    media_type text NOT NULL,
    created_by uuid NOT NULL REFERENCES users (id),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
