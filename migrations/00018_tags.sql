-- A page's tags (D-047), as the search index reads them from the page's own map: one row a tag the page wears.
-- Derived, as `search_blocks` is: thrown away and rebuilt from the journal with the page's other rows. No list of the
-- workspace's tags is kept: a tag is there while a page wears it.
--
-- `tag` is the tag's key, its name in lower case, which a search and the workspace's list compare; `name` is the name as
-- the page wears it. `tag` orders byte by byte, so the index below serves both one tag (`tag = 'a'`) and every tag within
-- it (`'a/' <= tag < 'a0'`, `0` being the character after `/`).
CREATE TABLE page_tags (
    page_id uuid NOT NULL REFERENCES search_pages (page_id) ON DELETE CASCADE,
    tag     text COLLATE "C" NOT NULL,
    name    text NOT NULL,
    PRIMARY KEY (page_id, tag)
);
CREATE INDEX page_tags_tag ON page_tags (tag, page_id);

-- Every page is read again, so its tags are filled.
UPDATE search_pages SET indexed_seq = 0;
