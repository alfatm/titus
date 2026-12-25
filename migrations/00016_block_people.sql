-- Whom the text of each block names (D-036): derived, as `links` is, read by the search indexer from the same document
-- read and in the same transaction as the page's block rows, and thrown away and rebuilt from the journal with them. An
-- Inbox entry about a page's text is shown while its block still names the member here.
--
-- A row stands with its block's row and goes with it. `member_id` carries no foreign key: a text may hold any id, and an
-- index never refuses a page.
CREATE TABLE block_people (
    page_id   uuid NOT NULL,
    block_id  text NOT NULL,
    member_id uuid NOT NULL,
    PRIMARY KEY (page_id, block_id, member_id),
    FOREIGN KEY (page_id, block_id) REFERENCES search_blocks (page_id, block_id) ON DELETE CASCADE
);
