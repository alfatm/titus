-- Search (D-018): the plain text of every page's blocks, for finding a page by what it says. It is derived from the
-- journal and may be thrown away and rebuilt from it at any time; nothing here is the truth of anything. Titles are
-- not kept here: search reads the tree's own copy, which the edit that changes a title writes in its own
-- transaction (D-014). A later change of what is indexed resets `indexed_seq` to 0 in its own migration, and the
-- server's indexer re-reads every page while the old rows go on answering.

-- Matching is offidia's: a word is found inside the text, case-insensitively, in any language. The trigram index is
-- what lets such a substring search skip the rows that cannot hold it. The extension is trusted: the database's
-- owner may create it without being a superuser.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- The one fold the stored text and the query both go through, so they always compare alike: lower case by the full
-- Unicode mapping, and `ё` read as `е`. The collation is named rather than the database's own: a database created
-- under the `C` locale would fold ASCII letters only.
CREATE FUNCTION search_fold(t text) RETURNS text
    LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
    RETURN translate(lower(t COLLATE pg_unicode_fast), 'ё', 'е');

-- One row per indexed page: how far into its journal the index has read. `indexed_seq` is a lower bound — the
-- blocks below hold the page as of that edit or of a later one, never an earlier one — so a page whose journal
-- head is past it is due again, and no edit stays unindexed for good. Any writer may overwrite another: each keeps
-- that bound true. `edited_at` is when that edit was stored, NULL for a page with no edit: search puts the most
-- recently edited first among equal matches, as Notion and Outline do.
CREATE TABLE search_pages (
    page_id     uuid PRIMARY KEY REFERENCES pages (id) ON DELETE CASCADE,
    indexed_seq bigint NOT NULL CHECK (indexed_seq >= 0),
    edited_at   timestamptz
);

-- One row per block that shows text: its plain text as a reader sees it, and its place in the page, so a hit can
-- name the block to jump to and a page's hits can be listed in page order. `pos` orders byte by byte, as the page
-- does.
CREATE TABLE search_blocks (
    page_id  uuid NOT NULL REFERENCES search_pages (page_id) ON DELETE CASCADE,
    block_id text NOT NULL,
    pos      text COLLATE "C" NOT NULL,
    body     text NOT NULL,
    folded   text NOT NULL GENERATED ALWAYS AS (search_fold(body)) STORED,
    PRIMARY KEY (page_id, block_id)
);
CREATE INDEX search_blocks_folded ON search_blocks USING gin (folded gin_trgm_ops);
