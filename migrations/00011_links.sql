-- Links by id (D-034): what each page's blocks link to — a page, a block of a page, an uploaded file — read by
-- the search indexer from the same document read and in the same transaction as the page's block rows, and like
-- them derived: thrown away and rebuilt from the journal at any time (`titus-server search rebuild`).
--
-- From here `search_blocks` holds a row for every live block, an empty `body` for one that shows no text, so the
-- index can tell a block that stands from one that is gone. An empty body matches no word: search answers as before.

-- One row per link: the block it stands in and what it names. A link stands with its source block's row and goes
-- with it. Targets carry no foreign key: a link to a page or a block that is gone stays a link, drawn as missing.
-- `kind`: `mention` `#p/<page>`, `block_mention` `#p/<page>/b/<block>`, `url` this app's address `/p/<page>[#<block>]`
-- on any host, `page_block` a page block's `page` field, `asset` a picture's or file's uploaded file.
CREATE TABLE links (
    source_page  uuid NOT NULL,
    source_block text NOT NULL,
    kind         text NOT NULL CHECK (kind IN ('mention', 'block_mention', 'url', 'page_block', 'asset')),
    target_page  uuid,
    target_block text,
    target_asset text,
    FOREIGN KEY (source_page, source_block) REFERENCES search_blocks (page_id, block_id) ON DELETE CASCADE,
    CHECK ((kind = 'asset') = (target_asset IS NOT NULL)),
    CHECK ((kind = 'asset') = (target_page IS NULL)),
    CHECK (target_block IS NULL OR kind IN ('block_mention', 'url')),
    CHECK (kind <> 'block_mention' OR target_block IS NOT NULL)
);
-- Each link once; also the lookup the cascade from a block row takes.
CREATE UNIQUE INDEX links_once
    ON links (source_page, source_block, kind, target_page, target_block, target_asset) NULLS NOT DISTINCT;
-- Who links to a page or to one of its blocks: backlinks and a block's count.
CREATE INDEX links_to_page ON links (target_page, target_block) WHERE target_page IS NOT NULL;
-- Who uses an uploaded file.
CREATE INDEX links_to_asset ON links (target_asset) WHERE target_asset IS NOT NULL;
