//! The search itself: a query's words, the two SQL reads that score the pages and gather their best
//! blocks, and the answer assembled from them. Matching is offidia's — every word somewhere in the page,
//! a case-insensitive substring found inside other words — and so is the score; among equal scores the
//! most recently edited page leads, as Notion's and Outline's ranking breaks a tie by recency. Titles
//! come from the tree's own copy (`pages.title`, always current), block text from the index.

use crate::snippet;
use erris::prelude::*;
use model::id::PageId;
use sqlx::PgPool;
use std::collections::HashMap;
use uuid::Uuid;

/// Characters a query may hold at most.
pub const QUERY_MAX_CHARS: usize = 200;
/// Words a query may hold at most.
pub const QUERY_MAX_WORDS: usize = 10;
/// Pages a search may answer at most.
pub const LIMIT_MAX: i64 = 50;
/// Blocks a found page may carry at most.
pub const BLOCKS_PER_PAGE: i64 = 3;

/// Why a search refused.
#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("a search may hold at most {QUERY_MAX_CHARS} characters and {QUERY_MAX_WORDS} words")]
    QueryTooLong,
    #[error("a search answers 1 to {LIMIT_MAX} pages, not {0}")]
    LimitOutOfRange(i64),
}

/// What is asked. `Default` is the empty search over everything, so a caller names only what it narrows.
#[derive(Debug, Default)]
pub struct Ask<'a> {
    pub query: &'a str,
    pub titles_only: bool,
    pub under: Option<PageId>,
    pub limit: Option<i64>,
}

/// What was found.
#[derive(Debug)]
pub struct Found {
    pub pages: Vec<PageFound>,
    pub total: i64,
}

/// One page found: the tree's own row, its title marked, and the blocks that hold words.
#[derive(Debug)]
pub struct PageFound {
    pub page: pages::Page,
    pub title_parts: Vec<snippet::Part>,
    pub blocks: Vec<BlockFound>,
}

/// One block of a found page that holds a word: where to jump, and the text around the first hit.
#[derive(Debug, PartialEq, Eq)]
pub struct BlockFound {
    pub block_id: String,
    pub snippet: Vec<snippet::Part>,
}

/// The query's words: split at whitespace and control characters, empty pieces dropped, a word whose
/// [`snippet::fold`] equals an earlier one's dropped. More than [`QUERY_MAX_CHARS`] characters in
/// `query`, or more than [`QUERY_MAX_WORDS`] words left, is [`Error::QueryTooLong`] (inside the report).
pub fn words(query: &str) -> erris::Result<Vec<String>> {
    let too_many_chars = query.chars().count() > QUERY_MAX_CHARS;
    if too_many_chars {
        return Err(Error::QueryTooLong.into());
    }
    let mut kept: Vec<String> = Vec::new();
    // A control character splits as much as whitespace does: PostgreSQL refuses a NUL in text.
    for piece in query.split(|c: char| c.is_whitespace() || c.is_control()) {
        if piece.is_empty() {
            continue;
        }
        let folded = snippet::fold(piece);
        let already = kept.iter().any(|earlier| snippet::fold(earlier) == folded);
        if !already {
            kept.push(piece.to_owned());
        }
    }
    let too_many_words = kept.len() > QUERY_MAX_WORDS;
    if too_many_words {
        return Err(Error::QueryTooLong.into());
    }
    Ok(kept)
}

/// `text` with `\`, `%` and `_` escaped by a backslash, for `LIKE`.
pub fn like_escape(text: &str) -> String {
    let mut escaped = String::with_capacity(text.len());
    for c in text.chars() {
        if matches!(c, '\\' | '%' | '_') {
            escaped.push('\\');
        }
        escaped.push(c);
    }
    escaped
}

/// The search.
pub async fn search(pool: &PgPool, ask: &Ask<'_>) -> erris::Result<Found> {
    let limit = ask.limit.unwrap_or(LIMIT_MAX);
    let in_range = (1..=LIMIT_MAX).contains(&limit);
    if !in_range {
        return Err(Error::LimitOutOfRange(limit).into());
    }
    let words = words(ask.query)?;
    if words.is_empty() {
        return erris::Result::Ok(Found { pages: Vec::new(), total: 0 });
    }
    if let Some(under) = ask.under {
        // The id must name a page — an unknown one answers `pages::Error::NotFound`; the walk itself
        // takes the subtree from the id, not from this row.
        pages::get(pool, under).await?;
    }
    let patterns: Vec<String> = words.iter().map(|word| format!("%{}%", like_escape(word))).collect();
    let whole = words.join(" ");
    let whole_like = like_escape(&whole);
    let rows: Vec<(Uuid, i64, i64)> = sqlx::query_as(PAGES)
        .bind(&patterns)
        .bind(&whole)
        .bind(&whole_like)
        .bind(ask.titles_only)
        .bind(ask.under.map(|under| under.0))
        .bind(limit)
        .fetch_all(pool)
        .await?;
    let empty_found = || Found { pages: Vec::new(), total: 0 };
    let Some((_first_id, _first_score, total)) = rows.first().copied() else {
        return erris::Result::Ok(empty_found());
    };
    let ids: Vec<Uuid> = rows.iter().map(|(id, _score, _total)| *id).collect();
    let block_rows: Vec<(Uuid, String, String)> = if ask.titles_only {
        Vec::new()
    } else {
        sqlx::query_as(BLOCKS).bind(&patterns).bind(&ids).bind(BLOCKS_PER_PAGE).fetch_all(pool).await?
    };
    let found_ids: Vec<PageId> = ids.iter().map(|id| PageId(*id)).collect();
    let standing = pages::by_ids(pool, &found_ids).await?;
    let mut by_id: HashMap<Uuid, pages::Page> = standing.into_iter().map(|page| (page.id.0, page)).collect();
    let folded_words: Vec<String> = words.iter().map(|word| snippet::fold(word)).collect();
    let mut best: HashMap<Uuid, Vec<BlockFound>> = HashMap::new();
    for (page_id, block_id, body) in block_rows {
        let block = BlockFound { block_id, snippet: snippet::snippet(&body, &folded_words) };
        best.entry(page_id).or_default().push(block);
    }
    // The pages in the score's order; an id `by_ids` did not answer was purged between the two reads.
    let mut pages: Vec<PageFound> = Vec::new();
    for (id, _score, _total) in &rows {
        let standing = by_id.remove(id);
        let Some(page) = standing else { continue };
        let title_parts = snippet::mark(&page.title, &folded_words);
        let blocks = best.remove(id).unwrap_or_default();
        pages.push(PageFound { page, title_parts, blocks });
    }
    Ok(Found { pages, total })
}

/// The scored pages. `$1 text[]` LIKE patterns, `$2` the words joined by one space, `$3` the same
/// LIKE-escaped, `$4` titles only, `$5` the page to search under or NULL, `$6` how many pages.
/// Visible = not trashed and under no trashed ancestor. `score` is offidia's; among equals the most
/// recently edited page leads (`search_pages.edited_at`, the page's creation when it has no edit yet),
/// then the id. `total` is `count(*) OVER ()`: how many matched before the limit cut the list.
const PAGES: &str = "
    WITH RECURSIVE visible AS (
        SELECT id FROM pages WHERE parent_id IS NULL AND trashed_at IS NULL
        UNION ALL
        SELECT p.id FROM pages p JOIN visible v ON p.parent_id = v.id WHERE p.trashed_at IS NULL
    ),
    under AS (
        SELECT id FROM pages WHERE id = $5
        UNION ALL
        SELECT p.id FROM pages p JOIN under u ON p.parent_id = u.id
    ),
    pats AS (
        SELECT u.ord, search_fold(u.t) AS pat FROM unnest($1::text[]) WITH ORDINALITY AS u(t, ord)
    ),
    candidates AS (
        SELECT p.id, search_fold(p.title) AS ftitle, coalesce(sp.edited_at, p.created_at) AS edited
        FROM pages p
        JOIN visible v ON v.id = p.id
        LEFT JOIN search_pages sp ON sp.page_id = p.id
        WHERE $5::uuid IS NULL OR p.id IN (SELECT id FROM under)
    ),
    title_terms AS (
        SELECT c.id, t.ord FROM candidates c JOIN pats t ON c.ftitle LIKE t.pat
    ),
    block_terms AS (
        SELECT DISTINCT b.page_id AS id, t.ord
        FROM pats t
        JOIN LATERAL (SELECT page_id FROM search_blocks WHERE folded LIKE t.pat) b ON true
        WHERE NOT $4
    ),
    page_terms AS (
        SELECT id, ord FROM title_terms
        UNION
        SELECT id, ord FROM block_terms
    ),
    matched AS (
        SELECT c.id, c.ftitle, c.edited,
               (SELECT count(*) FROM title_terms tt WHERE tt.id = c.id) AS in_title
        FROM candidates c
        JOIN (SELECT id FROM page_terms GROUP BY id HAVING count(*) = cardinality($1::text[])) all_terms
          ON all_terms.id = c.id
    ),
    scored AS (
        SELECT m.id, m.edited,
               CASE
                   WHEN m.ftitle = search_fold($2) THEN 100
                   WHEN m.ftitle LIKE search_fold($3) || '%' THEN 70
                   WHEN m.ftitle LIKE '%' || search_fold($3) || '%' THEN 50
                   WHEN m.in_title = cardinality($1::text[]) THEN 40
                   ELSE 5 * m.in_title
               END + CASE WHEN EXISTS (SELECT 1 FROM block_terms bt WHERE bt.id = m.id) THEN 10 ELSE 0 END AS score
        FROM matched m
    )
    SELECT s.id, s.score, count(*) OVER () AS total
    FROM scored s
    ORDER BY s.score DESC, s.edited DESC, s.id
    LIMIT $6
";

/// The best blocks of the pages just found. `$1 text[]` LIKE patterns, `$2 uuid[]` the pages found,
/// `$3` blocks per page: the blocks holding the most words first, then in page order.
const BLOCKS: &str = "
    WITH pats AS (
        SELECT search_fold(t) AS pat FROM unnest($1::text[]) AS t
    ),
    hits AS (
        SELECT b.page_id, b.block_id, b.pos, b.body,
               (SELECT count(*) FROM pats WHERE b.folded LIKE pats.pat) AS terms
        FROM search_blocks b
        WHERE b.page_id = ANY ($2::uuid[])
    ),
    ranked AS (
        SELECT h.page_id, h.block_id, h.body,
               row_number() OVER (PARTITION BY h.page_id ORDER BY h.terms DESC, h.pos, h.block_id) AS place
        FROM hits h
        WHERE h.terms > 0
    )
    SELECT page_id, block_id, body FROM ranked WHERE place <= $3 ORDER BY page_id, place
";
