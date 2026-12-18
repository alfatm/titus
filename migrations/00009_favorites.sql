-- Favorite pages (D-015): each member's own list, in the member's own order, kept on the server so every device
-- shows the same one. One row per member and page. `position` is a fractional key as the tree's (00004): a page
-- placed between two others takes a key between theirs, so a reorder rewrites one row. A page purged for good by
-- the maintainer's tool takes its rows with it; members are never deleted. A trashed page keeps its row and its
-- seat: the list leaves it out, and a restore brings it back where it stood.
CREATE TABLE favorite_pages (
    user_id  uuid NOT NULL REFERENCES users (id),
    page_id  uuid NOT NULL REFERENCES pages (id) ON DELETE CASCADE,
    position text COLLATE "C" NOT NULL, -- order in the member's list, fractional key, byte order
    PRIMARY KEY (user_id, page_id)
);
-- The list reads one member's rows in order; two rows of one member never share a key.
CREATE UNIQUE INDEX favorite_pages_order ON favorite_pages (user_id, position);