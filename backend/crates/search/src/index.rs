//! Reading pages from the journal into the index: the one write path this crate has.
//!
//! Every write is whole — the mark and the page's block rows stand and fall in one transaction — and every
//! write is unconditional: `indexed_seq` is a lower bound on what the rows hold, and a lower bound
//! overwritten by another lower bound is still one. Two writers of one page (the server's indexer and a
//! maintainer's rebuild) may land in any order; the later head simply leaves the page stale for the next
//! sweep.

use crate::text;
use erris::prelude::*;
use model::id::PageId;
use model::journal::Journal;
use sqlx::PgPool;
use uuid::Uuid;

/// What one reindex wrote.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Reindexed {
    /// The journal head read before the page was loaded: the mark now standing for the page.
    pub seq: i64,
    /// How many block rows the page now has.
    pub blocks: usize,
}

/// What a whole rebuild did.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Rebuilt {
    pub indexed: usize,
    /// Every page that could not be read, with the report as text, in page-id order.
    pub failed: Vec<(PageId, String)>,
}

/// Reads the page from the journal and replaces its index rows whole.
///
/// The head is read **before** the load, and that order is the correctness: what the load answers is the
/// page as of that head or of an earlier edit, never a later one, so the mark written with it is a lower
/// bound. An edit landing in between leaves the page stale again, and the next sweep reads it once more.
pub async fn reindex<J: Journal>(pool: &PgPool, journal: &J, page: PageId) -> erris::Result<Reindexed> {
    let head: Option<(i64, Option<i64>)> = sqlx::query_as(HEAD_OF).bind(page.0).fetch_optional(pool).await?;
    let (seq, edited_ms) = match head {
        Some((last_seq, edited)) => (last_seq, edited),
        None => (0, None),
    };
    let updates = journal.load(page).await?;
    let doc = text::document(&updates)?;
    let blocks = text::blocks(&doc);
    let count = blocks.len();
    let mut ids: Vec<String> = Vec::with_capacity(count);
    let mut positions: Vec<String> = Vec::with_capacity(count);
    let mut bodies: Vec<String> = Vec::with_capacity(count);
    for block in blocks {
        ids.push(block.id);
        positions.push(block.pos);
        bodies.push(block.body);
    }
    let mut tx = pool.begin().await?;
    sqlx::query(UPSERT_MARK).bind(page.0).bind(seq).bind(edited_ms).execute(&mut *tx).await?;
    sqlx::query(DELETE_BLOCKS).bind(page.0).execute(&mut *tx).await?;
    sqlx::query(INSERT_BLOCKS).bind(page.0).bind(ids).bind(positions).bind(bodies).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(Reindexed { seq, blocks: count })
}

/// Pages with a `pages` row whose journal head is past their mark, or that have no mark: `(page, head)`,
/// by page id.
pub async fn stale(pool: &PgPool) -> erris::Result<Vec<(PageId, i64)>> {
    let rows: Vec<(Uuid, i64)> = sqlx::query_as(STALE).fetch_all(pool).await?;
    Ok(rows.into_iter().map(|(page, head)| (PageId(page), head)).collect())
}

/// [`reindex`] over every page of the tree, trashed ones included, in page-id order; a failure is recorded
/// and the next page goes on.
pub async fn rebuild<J: Journal>(pool: &PgPool, journal: &J) -> erris::Result<Rebuilt> {
    let pages: Vec<Uuid> = sqlx::query_scalar(EVERY_PAGE).fetch_all(pool).await?;
    let mut rebuilt = Rebuilt::default();
    for page in pages {
        let id = PageId(page);
        let outcome = reindex(pool, journal, id).await;
        match outcome {
            Ok(_done) => rebuilt.indexed = rebuilt.indexed.saturating_add(1),
            Err(report) => rebuilt.failed.push((id, report.to_string())),
        }
    }
    Ok(rebuilt)
}

/// The head edit lives either in `edits` or as the last edit of a sealed run; one statement reads both
/// under one snapshot. Times cross as epoch milliseconds: this workspace's sqlx carries no date feature,
/// and `pages` crosses its own times the same way.
const HEAD_OF: &str = "
    SELECT h.last_seq,
           (floor(extract(epoch FROM coalesce(
               (SELECT e.at FROM edits e WHERE e.page_id = h.page_id AND e.seq = h.last_seq),
               (SELECT s.last_at FROM segments s WHERE s.page_id = h.page_id AND s.last_seq = h.last_seq)
           )) * 1000))::bigint AS edited_ms
    FROM page_heads h
    WHERE h.page_id = $1
";

/// The mark for the page: the head just read and the time of that edit, or NULL when the page has no edit.
/// Unconditional — see the module doc for why no compare belongs here.
const UPSERT_MARK: &str = "
    INSERT INTO search_pages (page_id, indexed_seq, edited_at)
    VALUES ($1, $2, to_timestamp($3::bigint / 1000.0))
    ON CONFLICT (page_id) DO UPDATE SET indexed_seq = EXCLUDED.indexed_seq, edited_at = EXCLUDED.edited_at
";

/// The page's old block rows: the new ones are the whole of the page, so the old ones go, in the same
/// transaction the new ones arrive.
const DELETE_BLOCKS: &str = "DELETE FROM search_blocks WHERE page_id = $1";

/// Every block row of the page at once: three parallel arrays, one per block, bound as `text[]`.
const INSERT_BLOCKS: &str = "
    INSERT INTO search_blocks (page_id, block_id, pos, body)
    SELECT $1, u.block_id, u.pos, u.body FROM unnest($2::text[], $3::text[], $4::text[]) AS u(block_id, pos, body)
";

/// The pages the index has not caught up with: a `pages` row (a journal-only page is nothing to search),
/// whose head stands past its mark or which carries no mark at all.
const STALE: &str = "
    SELECT h.page_id, h.last_seq
    FROM page_heads h
    JOIN pages p ON p.id = h.page_id
    LEFT JOIN search_pages s ON s.page_id = h.page_id
    WHERE s.page_id IS NULL OR s.indexed_seq < h.last_seq
    ORDER BY h.page_id
";

/// Every page of the tree, trashed ones included — a rebuild writes the index, and it is the query that
/// leaves the trash out.
const EVERY_PAGE: &str = "SELECT id FROM pages ORDER BY id";
