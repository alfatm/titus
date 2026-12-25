-- Search finds a page by the words of its comments too (D-018, D-035), as offidia's does. Comments are not derived: a
-- comment is found the moment it is written, so its folded text is a column of its own row, kept by the database, and
-- no index behind the edits stands between.

-- The text search compares: the body through the one fold the query goes through, every mention (`@[<uuid>]`, the id
-- in lower case with its hyphens) taken out, since a reader sees a name there and not the id. A space stands where a
-- mention stood, so the words on either side of it stay two words.
ALTER TABLE comments ADD COLUMN folded text NOT NULL GENERATED ALWAYS AS (
    search_fold(regexp_replace(body, '@\[[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\]', ' ', 'g'))
) STORED;
-- A deleted comment is never found: the index holds only the ones that stand.
CREATE INDEX comments_folded ON comments USING gin (folded gin_trgm_ops) WHERE deleted_at IS NULL;

-- A moved block takes its threads along (D-022): the move finds them by the page and the block it left.
CREATE INDEX comment_threads_of_block ON comment_threads (page_id, block_id);
