-- Versions (D-091): how a page's history reads — runs of consecutive edits. An edit continues the page's newest
-- version unless it comes 2 minutes or more after that version's last edit or 10 minutes or more after its
-- first, the version was named (closed), or either is a restore: a restore is one edit and a version of its own.
-- A row is written in the very transaction that stores the edit it opens or extends, so the list never names an
-- edit the journal does not hold. The seal moves payloads, never this index. Only the maintainer's tool, which
-- shortens history, ever removes a row. `authors` lists everyone who made an edit in the version in the order of
-- their first edit in it; users are never deleted, so the ids need no foreign key.
CREATE TABLE versions (
    page_id       uuid        NOT NULL,
    first_seq     bigint      NOT NULL CHECK (first_seq > 0),
    last_seq      bigint      NOT NULL CHECK (last_seq >= first_seq),
    first_at      timestamptz NOT NULL,
    last_at       timestamptz NOT NULL,
    authors       uuid[]      NOT NULL CHECK (cardinality(authors) > 0),
    -- The edit whose page this version restored (D-092); NULL for edits a client sent. Only an earlier edit can
    -- be restored: a number that is not one refuses the edit, which then rolls back whole.
    restored_from bigint      CHECK (restored_from > 0 AND restored_from < first_seq),
    -- A closed version takes no further edit: naming the newest version closes it, and clearing the name
    -- does not reopen it.
    closed        boolean     NOT NULL DEFAULT false,
    name          text        CHECK (name <> '' AND char_length(name) <= 100),
    named_by      uuid        REFERENCES users (id),
    named_at      timestamptz,
    CHECK ((name IS NULL) = (named_by IS NULL) AND (name IS NULL) = (named_at IS NULL)),
    PRIMARY KEY (page_id, first_seq),
    UNIQUE (page_id, last_seq)
);
