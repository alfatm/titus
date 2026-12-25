//! Reading pages from the journal into the index: the one write path this crate has.
//!
//! Every write is whole — the mark and the page's block rows stand and fall in one transaction — and every
//! write is unconditional: `indexed_seq` is a lower bound on what the rows hold, and a lower bound
//! overwritten by another lower bound is still one. Two writers of one page (the server's indexer and a
//! maintainer's rebuild) may land in any order; the later head simply leaves the page stale for the next
//! sweep. The mark names the time and the author of the page's last edit that is not a comment's (D-035)
//! together, read in one statement, so the two always describe the same edit.
//!
//! A page's links (`links`) and the members its text names (`block_people`) are read from the same document as its
//! blocks and stand and fall with their rows in the same transaction. Who was named before is read in that
//! transaction after the mark is written, whose row lock makes two writers of one page wait for each other: each
//! compares against what the one before it left, so a name that came or went is told by exactly one of them.

use crate::{links, people, text};
use erris::prelude::*;
use model::id::{PageId, UserId};
use model::journal::Journal;
use sqlx::PgPool;
use std::collections::BTreeSet;
use uuid::Uuid;

/// What one reindex wrote.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reindexed {
    /// The journal head read before the page was loaded: the mark now standing for the page.
    pub seq: i64,
    /// How many block rows the page now has.
    pub blocks: usize,
    /// How many link rows the page now has.
    pub links: usize,
    /// Whose name came to a block of the page or left one since the index last read it, each member once: their Inbox
    /// may read differently now.
    pub people: Vec<UserId>,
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
    let Head { seq, edited_ms, edited_by } = head_of(pool, page).await?;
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
    let links = links::links(&doc);
    let link_count = links.len();
    let mut sources: Vec<String> = Vec::with_capacity(link_count);
    let mut kinds: Vec<&'static str> = Vec::with_capacity(link_count);
    let mut targets: Vec<Option<Uuid>> = Vec::with_capacity(link_count);
    let mut target_blocks: Vec<Option<String>> = Vec::with_capacity(link_count);
    let mut assets: Vec<Option<String>> = Vec::with_capacity(link_count);
    for link in links {
        sources.push(link.block);
        kinds.push(link.kind.as_sql());
        targets.push(link.page);
        target_blocks.push(link.target_block);
        assets.push(link.asset);
    }
    let named: BTreeSet<(String, Uuid)> =
        people::people(&doc).into_iter().map(|(block, member)| (block, member.0)).collect();
    let (named_blocks, named_members): (Vec<String>, Vec<Uuid>) = named.iter().cloned().unzip();
    let mut tx = pool.begin().await?;
    sqlx::query(UPSERT_MARK)
        .bind(page.0)
        .bind(seq)
        .bind(edited_ms)
        .bind(edited_by.map(|author| author.0))
        .execute(&mut *tx)
        .await?;
    let before: Vec<(String, Uuid)> = sqlx::query_as(PEOPLE_BEFORE).bind(page.0).fetch_all(&mut *tx).await?;
    sqlx::query(DELETE_BLOCKS).bind(page.0).execute(&mut *tx).await?;
    sqlx::query(INSERT_BLOCKS).bind(page.0).bind(ids).bind(positions).bind(bodies).execute(&mut *tx).await?;
    sqlx::query(INSERT_LINKS)
        .bind(page.0)
        .bind(sources)
        .bind(kinds)
        .bind(targets)
        .bind(target_blocks)
        .bind(assets)
        .execute(&mut *tx)
        .await?;
    sqlx::query(INSERT_PEOPLE).bind(page.0).bind(named_blocks).bind(named_members).execute(&mut *tx).await?;
    tx.commit().await?;
    let before: BTreeSet<(String, Uuid)> = before.into_iter().collect();
    let changed: BTreeSet<Uuid> = before.symmetric_difference(&named).map(|(_block, member)| *member).collect();
    let people = changed.into_iter().map(UserId).collect();
    Ok(Reindexed { seq, blocks: count, links: link_count, people })
}

/// Where a page's history ends, as the index reads it before loading the page, and who last changed what the page
/// says. A comment on selected text is an edit of the page but no change of it (D-035): it moves `seq` — the mark
/// must reach the head, or the page would stay stale forever — while the time and the author stay those of the last
/// edit that is not a comment's (D-032).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Head {
    /// The head edit's number, a comment's edit included; 0 for a page with no edit.
    pub(crate) seq: i64,
    /// When the page's last edit that is not a comment's was stored, in milliseconds since the epoch; `None` for a
    /// page with no such edit.
    pub(crate) edited_ms: Option<i64>,
    /// Who made the page's last edit that is not a comment's; `None` for a page with no such edit.
    pub(crate) edited_by: Option<UserId>,
}

/// The page's head edit's number, and the time and the author of its last edit that is not a comment's, read in one
/// statement from `page_heads`, `edits` and the sealed runs.
pub(crate) async fn head_of(pool: &PgPool, page: PageId) -> erris::Result<Head> {
    let row: Option<(i64, Option<i64>, Option<Uuid>)> =
        sqlx::query_as(HEAD_OF).bind(page.0).fetch_optional(pool).await?;
    let head = match row {
        Some((seq, edited_ms, edited_by)) => Head { seq, edited_ms, edited_by: edited_by.map(UserId) },
        None => Head { seq: 0, edited_ms: None, edited_by: None },
    };
    Ok(head)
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

/// The head edit's number lives in `page_heads`; the page's last edit that is not a comment's (D-035) lives either
/// in `edits` or as the last such edit of a sealed run, and one statement reads all three under one snapshot. The
/// unsealed edit wins: every unsealed edit is newer than every sealed one. A sealed run of nothing but comments'
/// edits names no edit (`last_by` NULL), so the run before it answers. Times cross as epoch milliseconds: this
/// workspace's sqlx carries no date feature, and `pages` crosses its own times the same way.
const HEAD_OF: &str = "
    SELECT h.last_seq,
           (floor(extract(epoch FROM coalesce(e.at, s.last_at)) * 1000))::bigint AS edited_ms,
           coalesce(e.author_id, s.last_by) AS edited_by
    FROM page_heads h
    LEFT JOIN LATERAL (
        SELECT at, author_id FROM edits
        WHERE page_id = h.page_id AND NOT comment
        ORDER BY seq DESC
        LIMIT 1
    ) e ON true
    LEFT JOIN LATERAL (
        SELECT last_at, last_by FROM segments
        WHERE page_id = h.page_id AND last_by IS NOT NULL
        ORDER BY first_seq DESC
        LIMIT 1
    ) s ON true
    WHERE h.page_id = $1
";

/// The mark for the page: the head just read, the time and the author of the page's last edit that is not a
/// comment's, both NULL when it has none. Unconditional — see the module doc for why no compare belongs here.
const UPSERT_MARK: &str = "
    INSERT INTO search_pages (page_id, indexed_seq, edited_at, edited_by)
    VALUES ($1, $2, to_timestamp($3::bigint / 1000.0), $4)
    ON CONFLICT (page_id) DO UPDATE
        SET indexed_seq = EXCLUDED.indexed_seq, edited_at = EXCLUDED.edited_at, edited_by = EXCLUDED.edited_by
";

/// Whom the page's text named as the index last read it: read after the mark is written, under its row lock, and
/// before the block rows go and take these with them.
const PEOPLE_BEFORE: &str = "SELECT block_id, member_id FROM block_people WHERE page_id = $1";

/// The page's old block rows: the new ones are the whole of the page, so the old ones go, in the same
/// transaction the new ones arrive — and the page's old links and people with them, by the cascade from their block
/// rows.
const DELETE_BLOCKS: &str = "DELETE FROM search_blocks WHERE page_id = $1";

/// Every block row of the page at once: three parallel arrays, one per block, bound as `text[]`.
const INSERT_BLOCKS: &str = "
    INSERT INTO search_blocks (page_id, block_id, pos, body)
    SELECT $1, u.block_id, u.pos, u.body FROM unnest($2::text[], $3::text[], $4::text[]) AS u(block_id, pos, body)
";

/// Every link of the page at once: five parallel arrays, one per link. Its block's row was inserted just before,
/// in the same transaction: the foreign key holds by construction.
const INSERT_LINKS: &str = "
    INSERT INTO links (source_page, source_block, kind, target_page, target_block, target_asset)
    SELECT $1, u.block, u.kind, u.page, u.target_block, u.asset
    FROM unnest($2::text[], $3::text[], $4::uuid[], $5::text[], $6::text[]) AS u(block, kind, page, target_block, asset)
";

/// Every member the page's text names at once: two parallel arrays, one per `(block, member)`. Its block's row was
/// inserted just before, in the same transaction: the foreign key holds by construction.
const INSERT_PEOPLE: &str = "
    INSERT INTO block_people (page_id, block_id, member_id)
    SELECT $1, u.block, u.member FROM unnest($2::text[], $3::uuid[]) AS u(block, member)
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
