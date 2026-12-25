-- Comments (D-035): threads on a page, on one of its blocks, or on a text selected in one, each with its comments.
-- Kept here and not in the page's document: the author is the session's member, and a version restore takes no
-- discussion back. Written directly by the web, not derived: nothing else holds them.

-- `block_id` null: a discussion of the whole page. `quote` set: the thread is about a text selected in the block, the
-- start of it as it read then. No foreign key to a block: a thread outlives its block.
CREATE TABLE comment_threads (
    id          uuid PRIMARY KEY,
    page_id     uuid NOT NULL REFERENCES pages (id) ON DELETE CASCADE,
    block_id    text,
    quote       text,
    created_at  timestamptz NOT NULL,
    resolved_at timestamptz,
    resolved_by uuid REFERENCES users (id),
    CHECK (quote IS NULL OR block_id IS NOT NULL),
    CHECK ((resolved_at IS NULL) = (resolved_by IS NULL))
);
CREATE INDEX comment_threads_of_page ON comment_threads (page_id, created_at, id);

-- A deleted comment keeps its row (D-002): `deleted_at` only hides it. A thread whose every comment is hidden is
-- answered nowhere.
CREATE TABLE comments (
    id         uuid PRIMARY KEY,
    thread_id  uuid NOT NULL REFERENCES comment_threads (id) ON DELETE CASCADE,
    author     uuid NOT NULL REFERENCES users (id),
    body       text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 10000),
    created_at timestamptz NOT NULL,
    edited_at  timestamptz,
    deleted_at timestamptz
);
CREATE INDEX comments_of_thread ON comments (thread_id, created_at, id);
