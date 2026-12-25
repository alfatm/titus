//! The tasks of the workspace (D-046): the to-dos of every page, as the index last read them — a few seconds behind
//! the typing — and the tick a list's own write leaves in the index at once, so the next list agrees with it.

use erris::prelude::*;
use model::id::{PageId, UserId};
use pages::comments::Author;
use sqlx::{PgPool, Row};
use uuid::Uuid;

/// Tasks one list answers at most.
pub const LIMIT_MAX: i64 = 5_000;
/// The most characters of a to-do's text a list carries.
pub const TEXT_MAX_CHARS: i32 = 300;

/// Why a list refused.
#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("a list of tasks answers 1 to {LIMIT_MAX} tasks, not {0}")]
    LimitOutOfRange(i64),
}

/// What is asked.
#[derive(Debug, Clone, Copy)]
pub struct Ask {
    /// The ticked ones; false: the open ones.
    pub done: bool,
    /// Only those whose text names this member.
    pub mine: Option<UserId>,
    /// Only those on this page and the pages under it.
    pub under: Option<PageId>,
    /// How many at most, 1 to [`LIMIT_MAX`].
    pub limit: i64,
}

/// The tasks asked for.
#[derive(Debug)]
pub struct Tasks {
    /// How many there are in all, before the limit.
    pub total: i64,
    pub tasks: Vec<Task>,
}

/// One to-do.
#[derive(Debug, PartialEq, Eq)]
pub struct Task {
    pub page: PageId,
    /// The page's title and icon, as the tree shows them.
    pub page_title: String,
    pub page_icon: Option<String>,
    pub block: String,
    /// The start of its text, at most [`TEXT_MAX_CHARS`] characters.
    pub text: String,
    pub done: bool,
    /// Its first date, as the text holds it.
    pub due: Option<String>,
    /// The members its text names that exist, by name.
    pub people: Vec<Author>,
}

/// The tasks `ask` names: live to-dos with some text on pages outside the trash (not trashed, under no trashed
/// ancestor), in one statement over the index. Open ones by day, the earliest first — the stored date orders byte by
/// byte, a day before that day's hours —, those with no day last; ticked ones the latest edited page first; then by
/// page title, page and place in the page. A page to list under that does not exist answers
/// `pages::Error::NotFound`.
pub async fn list(pool: &PgPool, ask: Ask) -> erris::Result<Tasks> {
    let in_range = (1..=LIMIT_MAX).contains(&ask.limit);
    if !in_range {
        return Err(Error::LimitOutOfRange(ask.limit).into());
    }
    if let Some(under) = ask.under {
        // The id must name a page; the walk takes the subtree from the id, not from this row.
        pages::get(pool, under).await?;
    }
    let rows = sqlx::query(LIST)
        .bind(ask.done)
        .bind(ask.mine.map(|member| member.0))
        .bind(ask.under.map(|under| under.0))
        .bind(ask.limit)
        .bind(TEXT_MAX_CHARS)
        .fetch_all(pool)
        .await?;
    let mut total = 0;
    let mut tasks = Vec::with_capacity(rows.len());
    for row in &rows {
        total = row.try_get("total")?;
        let ids: Vec<Uuid> = row.try_get("people_ids")?;
        let names: Vec<String> = row.try_get("people_names")?;
        let pictures: Vec<Option<String>> = row.try_get("people_pictures")?;
        let people = ids
            .into_iter()
            .zip(names)
            .zip(pictures)
            .map(|((id, name), picture_url)| Author { id: UserId(id), name, picture_url })
            .collect();
        tasks.push(Task {
            page: PageId(row.try_get("page_id")?),
            page_title: row.try_get("title")?,
            page_icon: row.try_get("icon")?,
            block: row.try_get("block_id")?,
            text: row.try_get("text")?,
            done: row.try_get("task_done")?,
            due: row.try_get("due")?,
            people,
        });
    }
    Ok(Tasks { total, tasks })
}

/// The tick a write just stored, left in the block's row at once so that a list asked for next agrees with it; the
/// page's mark of what was indexed stays where it is, so the indexer still reads the page again. A row that is no
/// to-do, or none at all, is left as it is.
pub async fn set_done(pool: &PgPool, page: PageId, block: &str, done: bool) -> erris::Result<()> {
    sqlx::query(
        "UPDATE search_blocks SET task_done = $3
         WHERE page_id = $1 AND block_id = $2 AND task_done IS NOT NULL AND task_done <> $3",
    )
    .bind(page.0)
    .bind(block)
    .bind(done)
    .execute(pool)
    .await?;
    Ok(())
}

/// The list. `$1` ticked or open, `$2` the member the text must name or NULL, `$3` the page to list under or NULL,
/// `$4` how many, `$5` the characters of text. The rows come from the partial index on to-dos: its own condition is
/// said beside `task_done = $1`, since the planner reads `= false` as `NOT task_done` and counts the blocks that are
/// no to-do among those it matches, and then reads every block;
/// `total` is `count(*) OVER ()`, before the limit; the people are three arrays in one order (by name, then id) so
/// that one row carries them.
pub(crate) const LIST: &str = "
    WITH RECURSIVE visible AS (
        SELECT id FROM pages WHERE parent_id IS NULL AND trashed_at IS NULL AND NOT template
        UNION ALL
        SELECT p.id FROM pages p JOIN visible v ON p.parent_id = v.id WHERE p.trashed_at IS NULL
    ),
    under AS (
        SELECT id FROM pages WHERE id = $3
        UNION ALL
        SELECT p.id FROM pages p JOIN under u ON p.parent_id = u.id
    )
    SELECT b.page_id, p.title, p.icon, b.block_id, left(b.body, $5) AS text, b.task_done, b.due,
           count(*) OVER () AS total,
           coalesce(people.ids, '{}') AS people_ids,
           coalesce(people.names, '{}') AS people_names,
           coalesce(people.pictures, '{}') AS people_pictures
    FROM search_blocks b
    JOIN visible v ON v.id = b.page_id
    JOIN pages p ON p.id = b.page_id
    LEFT JOIN search_pages sp ON sp.page_id = b.page_id
    LEFT JOIN LATERAL (
        SELECT array_agg(u.id ORDER BY u.name, u.id) AS ids,
               array_agg(u.name ORDER BY u.name, u.id) AS names,
               array_agg(u.picture_url ORDER BY u.name, u.id) AS pictures
        FROM block_people bp
        JOIN users u ON u.id = bp.member_id
        WHERE bp.page_id = b.page_id AND bp.block_id = b.block_id
    ) people ON true
    WHERE b.task_done IS NOT NULL
      AND b.task_done = $1
      AND b.body <> ''
      AND ($2::uuid IS NULL OR EXISTS (
          SELECT 1 FROM block_people mine
          WHERE mine.page_id = b.page_id AND mine.block_id = b.block_id AND mine.member_id = $2
      ))
      AND ($3::uuid IS NULL OR b.page_id IN (SELECT id FROM under))
    ORDER BY CASE WHEN NOT $1 THEN b.due END NULLS LAST,
             CASE WHEN $1 THEN sp.edited_at END DESC NULLS LAST,
             search_fold(p.title) COLLATE \"C\",
             b.page_id,
             b.pos,
             b.block_id
    LIMIT $4
";
