-- Recent pages (D-015): each member's own list of the pages they opened, kept on the server so every device shows
-- the same one. One row per member and page, rewritten at each open, so the table never holds more rows than
-- members times pages. A page purged for good by the maintainer's tool takes its rows with it; members are never
-- deleted. The rows are a convenience list, not a record of anything: nothing else reads them.
CREATE TABLE recent_pages (
    user_id   uuid NOT NULL REFERENCES users (id),
    page_id   uuid NOT NULL REFERENCES pages (id) ON DELETE CASCADE,
    opened_at timestamptz NOT NULL,
    PRIMARY KEY (user_id, page_id)
);
-- The list reads one member's rows, the latest open first.
CREATE INDEX recent_pages_latest ON recent_pages (user_id, opened_at DESC);
