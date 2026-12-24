-- Forwarding (D-022, D-034): where a block a move took (*Move to*, *Turn into page*) went. The move writes the block
-- into its new page under a new id; a link names the old page and id and follows this row to it. Written by the
-- journal in the same transaction as the edit that wrote the block there; a later move from the same place replaces
-- the row. Not derived: nothing else records where a block came from. Never deleted, no foreign key: a forward to a
-- page or a block that is gone too resolves as gone.
CREATE TABLE block_forwards (
    from_page  uuid NOT NULL,
    from_block text NOT NULL,
    to_page    uuid NOT NULL,
    to_block   text NOT NULL,
    PRIMARY KEY (from_page, from_block)
);
