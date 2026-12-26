-- A row's number (D-058): every row of a database has one from the moment it comes to stand there, whether a property
-- shows it or not, so adding the *ID* property writes nothing, and two members making rows at once never draw one
-- number twice. The number is the server's own fact, as who made the row is: it lives here, never in the row's
-- document, and no edit changes it.
--
-- A row keeps its number in the trash and when it leaves its database, so it has the same number if it comes back;
-- another database gives it one of its own, so a page carries a number for each database it ever stood in. A purged
-- row's number goes with it, and is never given again: the database keeps the last number it gave.
CREATE TABLE row_numbers (
    database_id uuid   NOT NULL REFERENCES pages (id) ON DELETE CASCADE,
    page_id     uuid   NOT NULL REFERENCES pages (id) ON DELETE CASCADE,
    number      bigint NOT NULL,
    PRIMARY KEY (database_id, page_id),
    UNIQUE (database_id, number)
);

-- The last number a database gave; 0 before its first row. Raised under the tree lock in the transaction that places
-- the rows.
ALTER TABLE pages ADD COLUMN last_row_number bigint NOT NULL DEFAULT 0;
