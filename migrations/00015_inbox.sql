-- The Inbox (D-036): one row for each member told of a comment, as a reply in a thread they wrote in or by their name
-- in it. It only points at the comment: the text, the page and the author are read through it, so an edit, a delete and
-- a move need no repair here. A row of the other kind points at a block of a page whose text names the member, with the
-- member who named them: there is no comment to read them through.
CREATE TABLE inbox (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id    uuid NOT NULL REFERENCES users (id),
    -- A comment that is a reply to the member or names them ...
    comment_id uuid REFERENCES comments (id) ON DELETE CASCADE,
    -- ... or a block of a page whose text names them, and who named them.
    page_id    uuid REFERENCES pages (id) ON DELETE CASCADE,
    block_id   text,
    author     uuid REFERENCES users (id),
    -- The comment names the member; false: a reply in a thread they wrote in. Always true for a block.
    mention    boolean NOT NULL,
    -- When the member was told: for a name an edit added, the edit's moment, not the comment's.
    created_at timestamptz NOT NULL,
    read_at    timestamptz,
    CHECK ((comment_id IS NULL) = (page_id IS NOT NULL)),
    CHECK ((page_id IS NULL) = (block_id IS NULL) AND (page_id IS NULL) = (author IS NULL)),
    CHECK (comment_id IS NOT NULL OR mention),
    UNIQUE (comment_id, user_id),
    UNIQUE (page_id, block_id, user_id)
);
CREATE INDEX inbox_unread ON inbox (user_id, created_at DESC, id) WHERE read_at IS NULL;
CREATE INDEX inbox_read ON inbox (user_id, created_at DESC, id) WHERE read_at IS NOT NULL;
