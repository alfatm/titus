-- Comments on selected text (D-035): the edit that wraps the text in a comment's mark is stored like any edit, but it
-- is nobody's change of the page. It joins the newest version without adding its author or its time (D-019), and "last
-- edited" (D-032) reads past it.
ALTER TABLE edits ADD COLUMN comment boolean NOT NULL DEFAULT false;

-- A sealed run now names its last edit that is not a comment's: the page's last edit is read from here once it is
-- sealed. NULL, both together, for a run that holds nothing but comments' edits: the run before it answers then.
ALTER TABLE segments
    ALTER COLUMN last_at DROP NOT NULL,
    ALTER COLUMN last_by DROP NOT NULL,
    ADD CONSTRAINT segments_last_edit CHECK ((last_at IS NULL) = (last_by IS NULL));
