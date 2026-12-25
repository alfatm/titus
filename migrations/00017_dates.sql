-- Dates in the text and the reminders they carry (D-044, D-045), and the to-dos, as the search index reads them from
-- each page's document. All of it is derived, as `block_people` is: thrown away and rebuilt from the journal with the
-- block rows.

-- A block that is a to-do: whether it is ticked, and its first date. NULL `task_done`: the block is no to-do; NULL
-- `due`: a to-do with no date, or no to-do. `due` is the date as the text holds it (`YYYY-MM-DD` or
-- `YYYY-MM-DDTHH:MM`), a wall clock's words the same for every member, so it orders byte by byte: a day before that
-- day's hours.
ALTER TABLE search_blocks
    ADD COLUMN task_done boolean,
    ADD COLUMN due       text COLLATE "C",
    ADD CHECK (task_done IS NOT NULL OR due IS NULL);
CREATE INDEX search_blocks_tasks ON search_blocks (task_done, due, page_id, pos) WHERE task_done IS NOT NULL;

-- Whom the dates in the text of each block remind, and when (D-045): one row a member and moment, however many dates
-- of the block give them. `date` is the date as the text holds it, from the first such date. `pending`: the member has
-- yet to be told; it is cleared in the transaction that writes their Inbox entry, and a reindex keeps it as it stood
-- for a reminder the page already had. A reminder new to the page is pending unless its moment had already passed when
-- it came into the text: a page copied, a paste or an old version brought back tells nobody.
--
-- A row stands with its block's row and goes with it. `member_id` carries no foreign key: a text may hold any id, and
-- an index never refuses a page; a member that does not exist is told nothing.
CREATE TABLE block_reminders (
    page_id   uuid NOT NULL,
    block_id  text NOT NULL,
    member_id uuid NOT NULL,
    at        timestamptz NOT NULL,
    date      text NOT NULL,
    pending   boolean NOT NULL,
    PRIMARY KEY (page_id, block_id, member_id, at),
    FOREIGN KEY (page_id, block_id) REFERENCES search_blocks (page_id, block_id) ON DELETE CASCADE
);
CREATE INDEX block_reminders_due ON block_reminders (at) WHERE pending;

-- The Inbox's third kind of row: a reminder of a date in a block's text, told at its moment. It has no author and
-- names nobody; `remind_at` is the moment it was for and `remind_date` the date it is about, as the text held it. It
-- is shown while the index holds that reminder in that block. A row is of exactly one kind: a comment's; a name in a
-- block, by its author; a reminder in a block. One row a member, block and moment: a block's name and its reminders
-- stand side by side.
ALTER TABLE inbox
    ADD COLUMN remind_at   timestamptz,
    ADD COLUMN remind_date text,
    DROP CONSTRAINT inbox_check,
    DROP CONSTRAINT inbox_check1,
    DROP CONSTRAINT inbox_check2,
    DROP CONSTRAINT inbox_page_id_block_id_user_id_key,
    ADD CONSTRAINT inbox_kind CHECK (
        (comment_id IS NOT NULL AND page_id IS NULL AND block_id IS NULL AND author IS NULL
            AND remind_at IS NULL AND remind_date IS NULL)
        OR (comment_id IS NULL AND page_id IS NOT NULL AND block_id IS NOT NULL AND author IS NOT NULL AND mention
            AND remind_at IS NULL AND remind_date IS NULL)
        OR (comment_id IS NULL AND page_id IS NOT NULL AND block_id IS NOT NULL AND author IS NULL AND NOT mention
            AND remind_at IS NOT NULL AND remind_date IS NOT NULL)
    );
CREATE UNIQUE INDEX inbox_named ON inbox (page_id, block_id, user_id) WHERE remind_at IS NULL;
CREATE UNIQUE INDEX inbox_reminded ON inbox (page_id, block_id, user_id, remind_at) WHERE remind_at IS NOT NULL;

-- Every page is read again, so the new columns and rows are filled.
UPDATE search_pages SET indexed_seq = 0;
