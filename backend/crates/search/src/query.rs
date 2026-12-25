//! The search itself: a query's words, the SQL reads that score the pages and gather their best
//! blocks, comments and tags, and the answer assembled from them. Matching is offidia's — every word somewhere in the
//! page, a case-insensitive substring found inside other words — and so is the score; among equal scores the
//! most recently edited page leads, as Notion's and Outline's ranking breaks a tie by recency. Titles
//! come from the tree's own copy (`pages.title`, always current), block text and tags from the index, comments from
//! their own rows (D-035), found the moment they are written.

use crate::{snippet, text};
use erris::prelude::*;
use model::comment::mentions_of;
use model::id::{PageId, ThreadId, UserId};
use sqlx::PgPool;
use std::collections::HashMap;
use uuid::Uuid;

/// Characters a query may hold at most.
pub const QUERY_MAX_CHARS: usize = 200;
/// Words a query may hold at most.
pub const QUERY_MAX_WORDS: usize = 10;
/// Pages a search may answer at most.
pub const LIMIT_MAX: i64 = 50;
/// Hits — blocks and comments together — a found page may carry at most.
pub const BLOCKS_PER_PAGE: i64 = 3;
/// Tags a search may ask a page to wear, and as many it may ask a page not to wear, at most.
pub const TAGS_ASKED_MAX: usize = 10;

/// Why a search refused.
#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("a search may hold at most {QUERY_MAX_CHARS} characters and {QUERY_MAX_WORDS} words")]
    QueryTooLong,
    #[error("a search answers 1 to {LIMIT_MAX} pages, not {0}")]
    LimitOutOfRange(i64),
    #[error("a search names at most {TAGS_ASKED_MAX} tags to wear and {TAGS_ASKED_MAX} not to wear")]
    TooManyTags,
}

/// Which moment of a page a date window reads.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum DateField {
    /// The last edit as the index read it (`search_pages.edited_at`), the creation when there is none.
    #[default]
    Edited,
    /// The creation (`pages.created_at`).
    Created,
}

/// How the pages found are ordered.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum Order {
    /// offidia's score, then the latest edit, then the id; with no word, the latest edit first.
    #[default]
    Relevance,
    /// The latest edit first.
    Edited,
    /// The latest creation first.
    Created,
    /// The folded title by character code, untitled last.
    Title,
}

impl Order {
    /// The word `PAGES` reads in `$11`.
    fn as_sql(self) -> &'static str {
        match self {
            Order::Relevance => "relevance",
            Order::Edited => "edited",
            Order::Created => "created",
            Order::Title => "title",
        }
    }
}

/// What is asked. `Default` is the empty search over everything, so a caller names only what it narrows.
#[derive(Debug, Default)]
pub struct Ask<'a> {
    pub query: &'a str,
    pub titles_only: bool,
    pub under: Option<PageId>,
    pub limit: Option<i64>,
    /// Only pages created by one of these; empty means anyone.
    pub created_by: Vec<UserId>,
    /// Which moment `since_ms` and `until_ms` read.
    pub date_field: DateField,
    /// Only pages whose moment is at this epoch millisecond or later.
    pub since_ms: Option<i64>,
    /// Only pages whose moment is before this epoch millisecond.
    pub until_ms: Option<i64>,
    /// The order.
    pub order: Order,
    /// The order the other way round: the earliest first, or the title Z to A (untitled still last).
    /// `Order::Relevance` ignores it.
    pub reverse: bool,
    /// Only pages wearing every one of these tags, itself or one within it (D-047); a name that cleans to nothing is
    /// ignored, and names of one key count once.
    pub tags: Vec<String>,
    /// Only pages wearing none of these tags, nor one within any of them; read as [`Ask::tags`] is.
    pub without_tags: Vec<String>,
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
    /// The blocks and comments that hold words: those holding the most first, a block before a comment among equals.
    pub blocks: Vec<BlockFound>,
    /// The page's last edit as the index last read it, its creation when it has none, in epoch milliseconds:
    /// the moment the `edited` sort and window read.
    pub edited_at_ms: i64,
    /// The tags the page wears, by key: their names.
    pub tags: Vec<String>,
}

/// One block or comment of a found page that holds a word: where to jump, and the text around the first hit.
#[derive(Debug, PartialEq, Eq)]
pub struct BlockFound {
    /// The block that holds the words, or the one the comment's thread stands on; none for a comment of the page's
    /// own discussion, and for the text of a row's values (D-052), which is no block to jump to.
    pub block_id: Option<String>,
    /// The thread of the comment that holds the words; none for a block.
    pub thread_id: Option<ThreadId>,
    /// For a comment, over its text with each mention shown as `@` and the member's name.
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

/// The keys of the tags a search names (D-047): each name through [`model::tag::key`], those that clean to nothing
/// dropped, a key equal to an earlier one's dropped. More than [`TAGS_ASKED_MAX`] keys left is [`Error::TooManyTags`]
/// (inside the report).
pub fn tag_keys(names: &[String]) -> erris::Result<Vec<String>> {
    let mut keys: Vec<String> = Vec::new();
    for name in names {
        let key = model::tag::key(name);
        let fresh = !key.is_empty() && !keys.contains(&key);
        if fresh {
            keys.push(key);
        }
    }
    let too_many = keys.len() > TAGS_ASKED_MAX;
    if too_many {
        return Err(Error::TooManyTags.into());
    }
    Ok(keys)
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

/// `body` with each mention whose member `names` holds shown as `@` and the name, as the comment itself shows it; a
/// mention of a member `names` lacks stays as it is written.
pub fn with_names(body: &str, names: &HashMap<UserId, String>) -> String {
    let mut shown = body.to_owned();
    for member in mentions_of(body) {
        let Some(name) = names.get(&member) else {
            continue;
        };
        shown = shown.replace(&format!("@[{}]", member.0), &format!("@{name}"));
    }
    shown
}

/// The names of the members the comments among `rows` name, by id; no comment naming anyone asks nothing.
async fn mentioned_names(
    pool: &PgPool,
    rows: &[(Uuid, Option<String>, Option<Uuid>, String)],
) -> erris::Result<HashMap<UserId, String>> {
    let comments = rows.iter().filter(|(_page, _block, thread, _body)| thread.is_some());
    let mut ids: Vec<Uuid> =
        comments.flat_map(|(_page, _block, _thread, body)| mentions_of(body)).map(|id| id.0).collect();
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    ids.sort_unstable();
    ids.dedup();
    let named: Vec<(Uuid, String)> =
        sqlx::query_as("SELECT id, name FROM users WHERE id = ANY ($1)").bind(&ids).fetch_all(pool).await?;
    Ok(named.into_iter().map(|(id, name)| (UserId(id), name)).collect())
}

/// The search.
pub async fn search(pool: &PgPool, ask: &Ask<'_>) -> erris::Result<Found> {
    let limit = ask.limit.unwrap_or(LIMIT_MAX);
    let in_range = (1..=LIMIT_MAX).contains(&limit);
    if !in_range {
        return Err(Error::LimitOutOfRange(limit).into());
    }
    let words = words(ask.query)?;
    let tags = tag_keys(&ask.tags)?;
    let without_tags = tag_keys(&ask.without_tags)?;
    if let Some(under) = ask.under {
        // The id must name a page — an unknown one answers `pages::Error::NotFound`; the walk itself
        // takes the subtree from the id, not from this row.
        pages::get(pool, under).await?;
    }
    let patterns: Vec<String> = words.iter().map(|word| format!("%{}%", like_escape(word))).collect();
    let whole = words.join(" ");
    let whole_like = like_escape(&whole);
    let created_by: Vec<Uuid> = ask.created_by.iter().map(|creator| creator.0).collect();
    let reads_created = ask.date_field == DateField::Created;
    let order = ask.order.as_sql();
    let rows: Vec<(Uuid, i64, i64, i64)> = sqlx::query_as(PAGES)
        .bind(&patterns)
        .bind(&whole)
        .bind(&whole_like)
        .bind(ask.titles_only)
        .bind(ask.under.map(|under| under.0))
        .bind(limit)
        .bind(&created_by)
        .bind(reads_created)
        .bind(ask.since_ms)
        .bind(ask.until_ms)
        .bind(order)
        .bind(ask.reverse)
        .bind(&tags)
        .bind(&without_tags)
        .fetch_all(pool)
        .await?;
    let empty_found = || Found { pages: Vec::new(), total: 0 };
    let Some((_first_id, _first_score, total, _edited)) = rows.first().copied() else {
        return erris::Result::Ok(empty_found());
    };
    let ids: Vec<Uuid> = rows.iter().map(|(id, _score, _total, _edited)| *id).collect();
    // Blocks are searched only when there is a word to find in them.
    let has_words = !words.is_empty();
    let search_blocks = has_words && !ask.titles_only;
    let block_rows: Vec<(Uuid, Option<String>, Option<Uuid>, String)> = if search_blocks {
        sqlx::query_as(BLOCKS).bind(&patterns).bind(&ids).bind(BLOCKS_PER_PAGE).fetch_all(pool).await?
    } else {
        Vec::new()
    };
    let found_ids: Vec<PageId> = ids.iter().map(|id| PageId(*id)).collect();
    let standing = pages::by_ids(pool, &found_ids).await?;
    let tag_rows: Vec<(Uuid, String)> = sqlx::query_as(TAGS).bind(&ids).fetch_all(pool).await?;
    let mut worn: HashMap<Uuid, Vec<String>> = HashMap::new();
    for (page_id, name) in tag_rows {
        worn.entry(page_id).or_default().push(name);
    }
    let mut by_id: HashMap<Uuid, pages::Page> = standing.into_iter().map(|page| (page.id.0, page)).collect();
    let folded_words: Vec<String> = words.iter().map(|word| snippet::fold(word)).collect();
    let names = mentioned_names(pool, &block_rows).await?;
    let mut best: HashMap<Uuid, Vec<BlockFound>> = HashMap::new();
    for (page_id, block_id, thread_id, body) in block_rows {
        let shown = match thread_id {
            Some(_) => with_names(&body, &names),
            None => body,
        };
        let snippet = snippet::snippet(&shown, &folded_words);
        let block_id = block_id.filter(|id| id != text::VALUES_ID);
        let block = BlockFound { block_id, thread_id: thread_id.map(ThreadId), snippet };
        best.entry(page_id).or_default().push(block);
    }
    // The pages in the score's order; an id `by_ids` did not answer was purged between the two reads.
    let mut pages: Vec<PageFound> = Vec::new();
    for (id, _score, _total, edited) in &rows {
        let standing = by_id.remove(id);
        let Some(page) = standing else { continue };
        let title_parts = snippet::mark(&page.title, &folded_words);
        let blocks = best.remove(id).unwrap_or_default();
        let tags = worn.remove(id).unwrap_or_default();
        pages.push(PageFound { page, title_parts, blocks, edited_at_ms: *edited, tags });
    }
    Ok(Found { pages, total })
}

/// The scored pages, every filter and order read from its parameter (the SQL's own comment names
/// them all). Visible = not trashed and under no trashed ancestor. `score` is offidia's; among equals
/// the most recently edited page leads (`search_pages.edited_at`, the page's creation when it has no
/// edit yet), then the id. `total` is `count(*) OVER ()`: how many matched before the limit cut the
/// list. Among what it answers: the page's edited moment in epoch ms. With no word every page the
/// filters admit matches, at score 0, and the order asked stands. The `created`, `edited` and `title`
/// orders run the other way round — earliest first, title Z to A, untitled still last — when `$12`
/// asks the direction. A word found in the name of a tag the page wears counts as one found in its text
/// (D-047), and so does one found in a comment of a thread on the page that is not deleted (D-035): a thread whose
/// every comment is deleted is no thread the page answers, and holds none such. A tag asked is worn when the page
/// wears it or one within it: `a/b` within `a`, read as a range of keys (`/` and `0` are neighbours byte by
/// byte), so the tag index serves both.
const PAGES: &str = "
    -- PAGES: $1 text[] LIKE patterns (empty: no word), $2 the words joined by one space, $3 the same LIKE-escaped,
    -- $4 titles only, $5 the page to search under or NULL, $6 how many pages, $7 uuid[] creators (empty: anyone),
    -- $8 the window reads the creation (else the last edit), $9 the window's first epoch ms or NULL, $10 the epoch ms
    -- it ends before or NULL, $11 the order: 'relevance' | 'edited' | 'created' | 'title', $12 the order the other
    -- way round, $13 text[] tag keys the page must wear, itself or one within (empty: none asked), $14 text[] tag
    -- keys it must wear none of, nor one within.
    WITH RECURSIVE visible AS (
        SELECT id FROM pages WHERE parent_id IS NULL AND trashed_at IS NULL AND NOT template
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
    dated AS (
        SELECT p.id, search_fold(p.title) AS ftitle, p.created_at AS created,
               coalesce(sp.edited_at, p.created_at) AS edited, p.created_by
        FROM pages p
        JOIN visible v ON v.id = p.id
        LEFT JOIN search_pages sp ON sp.page_id = p.id
        WHERE $5::uuid IS NULL OR p.id IN (SELECT id FROM under)
    ),
    candidates AS (
        SELECT d.id, d.ftitle, d.created, d.edited
        FROM dated d
        WHERE (cardinality($7::uuid[]) = 0 OR d.created_by = ANY ($7::uuid[]))
          AND ($9::bigint IS NULL
               OR (CASE WHEN $8::boolean THEN d.created ELSE d.edited END) >= to_timestamp($9::bigint / 1000.0))
          AND ($10::bigint IS NULL
               OR (CASE WHEN $8::boolean THEN d.created ELSE d.edited END) < to_timestamp($10::bigint / 1000.0))
          AND NOT EXISTS (
              SELECT 1 FROM unnest($13::text[]) AS w(k)
              WHERE NOT EXISTS (
                  SELECT 1 FROM page_tags pt
                  WHERE pt.page_id = d.id
                    AND (pt.tag = w.k COLLATE \"C\"
                         OR (pt.tag >= w.k || '/' COLLATE \"C\" AND pt.tag < w.k || '0' COLLATE \"C\"))
              )
          )
          AND NOT EXISTS (
              SELECT 1 FROM page_tags pt JOIN unnest($14::text[]) AS w(k)
                  ON pt.tag = w.k COLLATE \"C\"
                  OR (pt.tag >= w.k || '/' COLLATE \"C\" AND pt.tag < w.k || '0' COLLATE \"C\")
              WHERE pt.page_id = d.id
          )
    ),
    title_terms AS (
        SELECT c.id, t.ord FROM candidates c JOIN pats t ON c.ftitle LIKE t.pat
    ),
    block_terms AS (
        SELECT b.page_id AS id, t.ord
        FROM pats t
        JOIN LATERAL (SELECT page_id FROM search_blocks WHERE folded LIKE t.pat) b ON true
        WHERE NOT $4
        UNION
        SELECT pt.page_id, t.ord FROM pats t JOIN page_tags pt ON search_fold(pt.name) LIKE t.pat WHERE NOT $4
        UNION
        SELECT c.page_id, t.ord
        FROM pats t
        JOIN LATERAL (
            SELECT ct.page_id FROM comments cm JOIN comment_threads ct ON ct.id = cm.thread_id
            WHERE cm.folded LIKE t.pat AND cm.deleted_at IS NULL
        ) c ON true
        WHERE NOT $4
    ),
    page_terms AS (
        SELECT id, ord FROM title_terms
        UNION
        SELECT id, ord FROM block_terms
    ),
    matched AS (
        SELECT c.id, c.ftitle, c.created, c.edited,
               (SELECT count(*) FROM title_terms tt WHERE tt.id = c.id) AS in_title
        FROM candidates c
        WHERE cardinality($1::text[]) = 0
           OR c.id IN (SELECT id FROM page_terms GROUP BY id HAVING count(*) = cardinality($1::text[]))
    ),
    scored AS (
        SELECT m.id, m.ftitle, m.created, m.edited,
               CASE WHEN cardinality($1::text[]) = 0 THEN 0 ELSE
                   CASE
                       WHEN m.ftitle = search_fold($2) THEN 100
                       WHEN m.ftitle LIKE search_fold($3) || '%' THEN 70
                       WHEN m.ftitle LIKE '%' || search_fold($3) || '%' THEN 50
                       WHEN m.in_title = cardinality($1::text[]) THEN 40
                       ELSE 5 * m.in_title
                   END + CASE WHEN EXISTS (SELECT 1 FROM block_terms bt WHERE bt.id = m.id) THEN 10 ELSE 0 END
               END AS score
        FROM matched m
    )
    SELECT s.id, s.score, count(*) OVER () AS total, (floor(extract(epoch FROM s.edited) * 1000))::bigint AS edited_ms
    FROM scored s
    ORDER BY CASE WHEN $11::text = 'relevance' THEN s.score ELSE 0 END DESC,
             CASE WHEN $11::text = 'created' AND NOT $12::boolean THEN s.created END DESC,
             CASE WHEN $11::text = 'created' AND $12::boolean THEN s.created END,
             CASE WHEN $11::text = 'edited' AND $12::boolean THEN s.edited END,
             CASE WHEN $11::text = 'title' THEN s.ftitle = '' END,
             (CASE WHEN $11::text = 'title' AND NOT $12::boolean THEN s.ftitle END) COLLATE \"C\",
             (CASE WHEN $11::text = 'title' AND $12::boolean THEN s.ftitle END) COLLATE \"C\" DESC,
             s.edited DESC,
             s.id
    LIMIT $6
";

/// The best blocks and comments of the pages just found. `$1 text[]` LIKE patterns, `$2 uuid[]` the pages found,
/// `$3` hits per page: those holding the most words first; among equals the blocks first, in page order, then the
/// comments in the order the page's comments list them (the thread's, then the comment's). A comment answers its
/// thread and the block the thread stands on; a deleted one is never read.
const BLOCKS: &str = "
    WITH pats AS (
        SELECT search_fold(t) AS pat FROM unnest($1::text[]) AS t
    ),
    hits AS (
        SELECT b.page_id, 0 AS kind, b.block_id, b.pos, NULL::uuid AS thread_id, NULL::timestamptz AS thread_at,
               NULL::timestamptz AS comment_at, NULL::uuid AS comment_id, b.body,
               (SELECT count(*) FROM pats WHERE b.folded LIKE pats.pat) AS terms
        FROM search_blocks b
        WHERE b.page_id = ANY ($2::uuid[])
        UNION ALL
        SELECT t.page_id, 1, t.block_id, NULL, t.id, t.created_at, c.created_at, c.id, c.body,
               (SELECT count(*) FROM pats WHERE c.folded LIKE pats.pat)
        FROM comment_threads t
        JOIN comments c ON c.thread_id = t.id AND c.deleted_at IS NULL
        WHERE t.page_id = ANY ($2::uuid[])
    ),
    ranked AS (
        SELECT h.page_id, h.block_id, h.thread_id, h.body,
               row_number() OVER (
                   PARTITION BY h.page_id
                   ORDER BY h.terms DESC, h.kind, h.pos COLLATE \"C\", CASE WHEN h.kind = 0 THEN h.block_id END,
                            h.thread_at, h.thread_id, h.comment_at, h.comment_id
               ) AS place
        FROM hits h
        WHERE h.terms > 0
    )
    SELECT page_id, block_id, thread_id, body FROM ranked WHERE place <= $3 ORDER BY page_id, place
";

/// The tags of the pages just found, `$1 uuid[]`: their names, each page's by key.
const TAGS: &str = "SELECT page_id, name FROM page_tags WHERE page_id = ANY ($1::uuid[]) ORDER BY page_id, tag";
