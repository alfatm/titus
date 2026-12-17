-- Pages: the workspace tree. The web never deletes a row from this table: its `delete` only sets the trash mark
-- below and `restore` clears it, so the trash is reversible for every member; only the maintainer's command-line tool,
-- which the web and its API carry no counterpart of, ever removes a row for good (D-002).
--
-- `position` is a fractional key, not a number: a sibling inserted between two others takes a key that sorts
-- between theirs, so inserting never renumbers the siblings around it and two members dropping pages next to
-- each other cannot both claim "number 4" — the key, not an integer held by two rows, carries the order.
-- The key orders byte by byte — that is what makes a key between any two keys exist — so the column says
-- `COLLATE "C"`: the database's default collation would compare it alphabetically, ignoring case, and would
-- order the keys wrong for anyone whose cluster is not already C.
CREATE TABLE pages (
    id          uuid PRIMARY KEY,
    parent_id   uuid REFERENCES pages (id),
    position    text COLLATE "C" NOT NULL, -- order among siblings, fractional key, byte order
    title       text NOT NULL DEFAULT '',
    icon        text,
    created_by  uuid NOT NULL REFERENCES users (id),
    created_at  timestamptz NOT NULL DEFAULT now(),
    trashed_at  timestamptz,
    trashed_by  uuid REFERENCES users (id),
    CHECK ((trashed_at IS NULL) = (trashed_by IS NULL)),
    CHECK (parent_id IS DISTINCT FROM id)
);
-- Two siblings never share a key: a bug that would hand them one fails here instead of scrambling the order.
CREATE UNIQUE INDEX pages_parent ON pages (parent_id, position) NULLS NOT DISTINCT;
