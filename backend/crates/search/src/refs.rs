//! The two reads of the links index (D-034): who links to a page, and where a block reference lands. Both read the
//! index as it last read each page — a few seconds behind typing — and answer a page in the trash, or under one, as
//! search does: never as a source, and as `Trashed` for a block it holds.

use erris::prelude::*;
use model::id::PageId;
use sqlx::PgPool;
use std::collections::{BTreeSet, HashMap};
use uuid::Uuid;

/// Entries one backlinks answer carries at most.
pub const BACKLINKS_MAX: i64 = 500;
/// References one resolve takes at most.
pub const REFS_MAX: usize = 100;
/// The most characters of a block's text an answer carries before `…`.
pub const TEXT_MAX_CHARS: usize = 200;

/// Why a read refused.
#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("a read names at most {REFS_MAX} blocks, not {0}")]
    TooManyRefs(usize),
}

/// One block linking to a page.
#[derive(Debug)]
pub struct Backlink {
    /// The page the link stands in, as the tree shows it.
    pub page: pages::Page,
    pub block_id: String,
    /// The block's text, cut by [`cut`].
    pub text: String,
    /// The block of the linked page it names; `None` for the page itself.
    pub target_block: Option<String>,
}

/// A page's backlinks.
#[derive(Debug)]
pub struct Backlinks {
    pub links: Vec<Backlink>,
    /// How many there are in all, before the limit.
    pub total: i64,
    /// How many pages link here in all, each counted once, before the limit.
    pub pages: i64,
}

/// Whether a referenced block stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum State {
    Live,
    Gone,
    Trashed,
    /// The block is not in the index yet, but its page has edits the index has not read: it may have just been
    /// made.
    Pending,
}

/// One block, named by its page and its id.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BlockRef {
    pub page: PageId,
    pub block: String,
}

/// Where one reference lands.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Resolved {
    pub page: PageId,
    pub block: String,
    pub state: State,
    /// Cut by [`cut`]; empty when `Gone` or `Pending`.
    pub text: String,
}

/// `page`'s backlinks, at most [`BACKLINKS_MAX`].
pub async fn backlinks(pool: &PgPool, page: PageId) -> erris::Result<Backlinks> {
    backlinks_up_to(pool, page, BACKLINKS_MAX).await
}

/// `backlinks` cut at `limit` instead: the tests' door to the cut.
pub async fn backlinks_up_to(pool: &PgPool, page: PageId, limit: i64) -> erris::Result<Backlinks> {
    // The id must name a page — an unknown one answers `pages::Error::NotFound`; a trashed one answers too.
    let target = pages::get(pool, page).await?;
    let parent = target.parent_id.map(|parent| parent.0);
    let rows: Vec<(Uuid, String, Option<String>, String, i64, i64)> =
        sqlx::query_as(BACKLINKS).bind(page.0).bind(parent).bind(limit).fetch_all(pool).await?;
    let Some((_page, _block, _target, _body, total, linking)) = rows.first() else {
        return Ok(Backlinks { links: Vec::new(), total: 0, pages: 0 });
    };
    let (total, linking) = (*total, *linking);
    let sources: BTreeSet<Uuid> = rows.iter().map(|row| row.0).collect();
    let ids: Vec<PageId> = sources.into_iter().map(PageId).collect();
    let standing = pages::by_ids(pool, &ids).await?;
    let by_id: HashMap<Uuid, pages::Page> = standing.into_iter().map(|page| (page.id.0, page)).collect();
    let mut links = Vec::with_capacity(rows.len());
    for (source, block_id, target_block, body, _total, _pages) in rows {
        // A page `by_ids` did not answer was purged between the two reads.
        let Some(page) = by_id.get(&source) else { continue };
        links.push(Backlink { page: page.clone(), block_id, text: cut(&body), target_block });
    }
    Ok(Backlinks { links, total, pages: linking })
}

/// Where each of `refs` lands, in their order. More than [`REFS_MAX`] is [`Error::TooManyRefs`] (inside the
/// report); none answers none without a query.
pub async fn resolve(pool: &PgPool, refs: &[BlockRef]) -> erris::Result<Vec<Resolved>> {
    let too_many = refs.len() > REFS_MAX;
    if too_many {
        return Err(Error::TooManyRefs(refs.len()).into());
    }
    if refs.is_empty() {
        return Ok(Vec::new());
    }
    let page_ids: Vec<Uuid> = refs.iter().map(|asked| asked.page.0).collect();
    let block_ids: Vec<String> = refs.iter().map(|asked| asked.block.clone()).collect();
    let rows: Vec<(i64, bool, bool, bool, String)> =
        sqlx::query_as(RESOLVE).bind(&page_ids).bind(&block_ids).fetch_all(pool).await?;
    let one_each = rows.len() == refs.len();
    if !one_each {
        return Err(erris::report!("{} references answered {} rows", refs.len(), rows.len()));
    }
    // One row per reference, in the order asked: the SQL orders by the ordinal.
    let answers = refs
        .iter()
        .zip(rows)
        .map(|(asked, (_ord, indexed, standing, behind, text))| {
            let state = match (indexed, standing, behind) {
                (true, true, _) => State::Live,
                (true, false, _) => State::Trashed,
                (false, _, true) => State::Pending,
                (false, _, false) => State::Gone,
            };
            let text = if indexed { cut(&text) } else { String::new() };
            Resolved { page: asked.page, block: asked.block.clone(), state, text }
        })
        .collect();
    Ok(answers)
}

/// `text` as an answer carries it: whole when it holds at most [`TEXT_MAX_CHARS`] characters, else its first
/// [`TEXT_MAX_CHARS`] characters and `…`.
pub fn cut(text: &str) -> String {
    let long = text.chars().nth(TEXT_MAX_CHARS).is_some();
    if !long {
        return text.to_owned();
    }
    let mut kept: String = text.chars().take(TEXT_MAX_CHARS).collect();
    kept.push('…');
    kept
}

/// A page's backlinks. Visible = not trashed and under no trashed ancestor, as `PAGES` in `query.rs` reads it.
/// `total` is `count(*) OVER ()`, `pages` the distinct linking pages, both over the whole `found` set before the
/// limit (Postgres has no `count(DISTINCT …) OVER ()`).
const BACKLINKS: &str = "
    -- BACKLINKS: $1 the page linked to, $2 its parent or NULL, $3 the most entries.
    WITH RECURSIVE visible AS (
        SELECT id FROM pages WHERE parent_id IS NULL AND trashed_at IS NULL
        UNION ALL
        SELECT p.id FROM pages p JOIN visible v ON p.parent_id = v.id WHERE p.trashed_at IS NULL
    ),
    found AS (
        SELECT DISTINCT l.source_page, l.source_block, l.target_block
        FROM links l
        WHERE l.target_page = $1
          AND l.source_page <> $1
          AND l.source_page IN (SELECT id FROM visible)
          -- IS NOT DISTINCT FROM, never `=`: with no parent, `=` reads NULL and NOT NULL drops every page block.
          AND NOT (l.kind = 'page_block' AND l.source_page IS NOT DISTINCT FROM $2::uuid)
    )
    SELECT f.source_page, f.source_block, f.target_block, b.body, count(*) OVER () AS total,
           (SELECT count(DISTINCT source_page) FROM found) AS pages
    FROM found f
    JOIN search_blocks b ON b.page_id = f.source_page AND b.block_id = f.source_block
    JOIN pages p ON p.id = f.source_page
    LEFT JOIN search_pages sp ON sp.page_id = f.source_page
    ORDER BY coalesce(sp.edited_at, p.created_at) DESC, f.source_page, b.pos, f.source_block, f.target_block NULLS FIRST
    LIMIT $3
";

/// Where each reference lands, one row per reference in the order asked. `indexed`: the block has a row;
/// `standing`: its page is visible; `behind`: the page is in the tree and its journal head is past the index's
/// mark (or it has edits and no mark) — a block missing from the index may just not be read yet. `text` is the
/// title of the page a page block opens, else the block's body.
const RESOLVE: &str = "
    -- RESOLVE: $1 uuid[] the pages, $2 text[] the blocks, one pair per reference, in the order asked.
    WITH RECURSIVE visible AS (
        SELECT id FROM pages WHERE parent_id IS NULL AND trashed_at IS NULL
        UNION ALL
        SELECT p.id FROM pages p JOIN visible v ON p.parent_id = v.id WHERE p.trashed_at IS NULL
    ),
    asked AS (
        SELECT u.ord, u.page_id, u.block_id
        FROM unnest($1::uuid[], $2::text[]) WITH ORDINALITY AS u(page_id, block_id, ord)
    )
    SELECT a.ord,
           b.block_id IS NOT NULL AS indexed,
           a.page_id IN (SELECT id FROM visible) AS standing,
           EXISTS (
               SELECT 1
               FROM pages p
               JOIN page_heads h ON h.page_id = p.id
               LEFT JOIN search_pages sp ON sp.page_id = p.id
               WHERE p.id = a.page_id AND h.last_seq > coalesce(sp.indexed_seq, 0)
           ) AS behind,
           coalesce(
               (SELECT t.title FROM links l JOIN pages t ON t.id = l.target_page
                WHERE l.source_page = a.page_id AND l.source_block = a.block_id AND l.kind = 'page_block'
                ORDER BY t.id LIMIT 1),
               b.body,
               ''
           ) AS text
    FROM asked a
    LEFT JOIN search_blocks b ON b.page_id = a.page_id AND b.block_id = a.block_id
    ORDER BY a.ord
";
