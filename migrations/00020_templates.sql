-- Page templates: a template is an ordinary page that carries a mark. It is written, co-edited, versioned and trashed
-- as any page, so nothing about it lives apart from the page itself; pages are made from it by copying it.
--
-- A template stands at no parent, outside the tree: every list of the pages that stand walks down from the top-level
-- pages that are not templates, and so leaves a template and everything under it out. The pages under a template are
-- ordinary pages and carry no mark; they stand in the template's subtree as in any other. The check keeps the mark off
-- every page that hangs under another: a mark there would be a page in the tree that the tree's walk does not skip, so
-- a move under a page takes the mark off with it.
ALTER TABLE pages ADD COLUMN template boolean NOT NULL DEFAULT false;
ALTER TABLE pages ADD CONSTRAINT pages_template_at_top CHECK (NOT template OR parent_id IS NULL);
