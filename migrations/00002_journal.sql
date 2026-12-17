-- The edit journal (D-007, D-008): every edit of every page, kept forever.
-- The newest part of a page's history stands in `edits`; older runs are sealed into immutable objects in the
-- object store and described by `segments`. A row leaves `edits` only in the transaction that records the object
-- holding it, so no edit ever sits in neither place.

-- The highest sequence number given out for each page. Kept apart from `edits` because the number must outlive
-- the sealing of every edit: a page whose edits are all sealed has no `edits` rows, yet its next edit continues
-- at the number after the last one ever given out.
CREATE TABLE page_heads (
    page_id  uuid PRIMARY KEY,
    last_seq bigint NOT NULL CHECK (last_seq > 0)
);

-- The edits not sealed yet: the newest part of every page's history. One row per Yjs update in its v1 encoding,
-- in the order the server took them; `seq` is per page and runs from 1 without a hole, so these rows and the
-- sealed segments together are the page's whole history. The only thing that deletes a row here is the seal
-- moving that very edit into an object. No page foreign key: the pages table arrives with another lane, which
-- adds it.
CREATE TABLE edits (
    page_id   uuid        NOT NULL,
    seq       bigint      NOT NULL CHECK (seq > 0),
    author_id uuid        NOT NULL REFERENCES users (id),
    at        timestamptz NOT NULL DEFAULT now(),
    payload   bytea       NOT NULL,
    PRIMARY KEY (page_id, seq)
);

-- Sealed runs of edits, each one immutable object in the store: written once, never rewritten, never deleted.
-- The row is the index to that object — `object_key` names it, `bytes` and `checksum` say what it must hold so a
-- damaged object is noticed instead of trusted — and `first_seq` .. `last_seq` say where its edits sit in the
-- page's history. No page foreign key, as in `edits`.
CREATE TABLE segments (
    page_id    uuid        NOT NULL,
    first_seq  bigint      NOT NULL CHECK (first_seq > 0),
    last_seq   bigint      NOT NULL CHECK (last_seq >= first_seq),
    first_at   timestamptz NOT NULL,
    last_at    timestamptz NOT NULL,
    object_key text        NOT NULL UNIQUE,
    bytes      bigint      NOT NULL,
    checksum   text        NOT NULL,
    sealed_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (page_id, first_seq)
);
