-- Row templates (D-060): a row template is a page template (D-050) that names the database it is for. It is no row: it
-- stands at no parent, outside the tree and outside its database, so it has no number, is in no view, no search and no
-- export of the rows, and no reader of a database's rows has to know of it. Everything else a page has it has, being
-- one: its values live in its own document under the database's property ids, as a row's.
--
-- Only a template names a database: a move under a page takes the mark off, and `template_of` with it. A database
-- purged takes its templates with it.
ALTER TABLE pages ADD COLUMN template_of uuid REFERENCES pages (id) ON DELETE CASCADE;
ALTER TABLE pages ADD CONSTRAINT pages_template_of_template CHECK (template_of IS NULL OR template);
CREATE INDEX pages_template_of ON pages (template_of) WHERE template_of IS NOT NULL;
