-- Who edited a page last (D-032). A sealed run keeps the author of its last edit beside that edit's time, so
-- the edit a page's history ends with is named whether it still sits in `edits` or was sealed. Users are never
-- deleted.
ALTER TABLE segments ADD COLUMN last_by uuid NOT NULL REFERENCES users (id);

-- The author of the edit `indexed_seq` names, NULL with `edited_at` for a page with no edit; derived like the
-- rest of the index, and rewritten with it.
ALTER TABLE search_pages ADD COLUMN edited_by uuid REFERENCES users (id);
