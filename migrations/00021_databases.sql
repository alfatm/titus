-- Databases (D-052): a database is an ordinary page that carries a mark, and its rows are the pages right under it.
-- The mark is set when the page is made and never changed: what a database is, its properties and views, lives in its
-- document, and turning a page into one, or back, would leave the rows under it reading as something else.
--
-- The tree stops at a database: its rows and the pages under them stand outside the tree, as a template's do, but they
-- are found, opened and linked as any page, so no other walk leaves them out.
ALTER TABLE pages ADD COLUMN database boolean NOT NULL DEFAULT false;

-- The copy of a page's values, the root `values` of its document, beside the page as its title's copy is (D-014): the
-- server writes it in the transaction that stores the edit that changed them, so a database opens from these rows in one
-- request instead of loading every row's document. The document stays the truth: a value it holds that the copy cannot
-- carry is left out here, never refused there. A page whose document holds no value has no row; a row moved out of its
-- database keeps its row, since its values come back with it. The rows of a database are found by `pages_parent`, which
-- already serves `parent_id`.
CREATE TABLE row_values (
    page_id  uuid PRIMARY KEY REFERENCES pages (id) ON DELETE CASCADE,
    "values" jsonb NOT NULL
);
