//! The page tree: its rows, its order, its trash. No HTTP here — the operations that carry these answers to
//! members live above, in `svc`.
//!
//! One tree for the whole workspace (D-012): a page hangs under a parent or stands at the top, and siblings
//! order by [`model::position`] keys, so an insert between two siblings touches no other row. The web never
//! deletes a page: [`trash`] marks one and its whole subtree drops out of [`tree`]; [`restore`] clears the
//! mark, and when the page's parent is itself still in the trash, the page comes back at the top level rather
//! than invisible under a parent nobody can see. Every tree change takes one transaction-scoped advisory lock
//! over the whole tree, so concurrent creates after the same sibling cannot take the same position and
//! concurrent crossing moves cannot build a cycle.
//!
//! Failures travel as [`erris::Report`] carrying the typed [`Error`] underneath, the way the journal's do:
//! the layers above read the kind with `unwrap_ref` and answer the wire code for it.

#![cfg_attr(not(test), deny(clippy::arithmetic_side_effects))]

#[cfg(test)]
mod db_tests;

use erris::prelude::*;
use model::id::{PageId, UserId};
use model::position;
use sqlx::postgres::{PgRow, Postgres};
use sqlx::{PgConnection, PgPool, Row as _};

/// The advisory-lock key of the whole tree: one fixed number, named so a `pg_locks` read shows exactly who
/// holds the tree. Every tree change takes this lock for its transaction, and nothing else takes it.
const TREE_LOCK_KEY: i64 = 0x7469_7475_7370_6773; // ASCII `tituspgs`, a value no other advisory key here uses.

/// The longest a title may run, in characters, trimmed.
const TITLE_MAX_CHARS: usize = 500;

/// The longest an icon may run, in bytes.
const ICON_MAX_BYTES: usize = 32;

/// Why a pages operation refused.
#[derive(Debug, thiserror::Error)]
pub enum Error {
    /// No page answers to that id — the honest answer for the web, which never deletes a page, is that the id
    /// was never one or the maintainer's tool has since purged it.
    #[error("page {0} does not exist")]
    NotFound(PageId),
    /// A move whose new parent is the page itself or one of its own descendants.
    #[error("a page cannot be moved under itself or under its own descendant")]
    Cycle,
    /// The page is in the trash, where the operation cannot reach it.
    #[error("page {0} is in the trash")]
    Trashed(PageId),
    /// A title longer than [`TITLE_MAX_CHARS`] characters, trimmed.
    #[error("a title may not exceed {TITLE_MAX_CHARS} characters")]
    TitleTooLong,
    /// An icon longer than [`ICON_MAX_BYTES`] bytes.
    #[error("an icon may not exceed {ICON_MAX_BYTES} bytes")]
    IconTooLong,
}

/// A page, with the name of the member who created it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Page {
    pub id: PageId,
    pub parent_id: Option<PageId>,
    /// The key ordering this page among its siblings.
    pub position: String,
    pub title: String,
    pub icon: Option<String>,
    pub created_by: UserId,
    /// The display name the creator's last sign-in carried.
    pub created_by_name: String,
    /// When the page was created, in milliseconds since the Unix epoch.
    pub created_at_ms: i64,
}

/// A trashed page, with the mark that holds it there.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TrashedPage {
    pub page: Page,
    pub trashed_by: UserId,
    /// The display name the member who trashed the page last signed in with.
    pub trashed_by_name: String,
    /// When it was trashed, in milliseconds since the Unix epoch.
    pub trashed_at_ms: i64,
}

/// Every page that stands: not trashed itself, and with no trashed ancestor hiding it. Ordered by parent —
/// the top level first — then by position within each parent.
pub async fn tree(pool: &PgPool) -> erris::Result<Vec<Page>> {
    let rows = sqlx::query(
        "WITH RECURSIVE visible AS (
             SELECT id FROM pages WHERE parent_id IS NULL AND trashed_at IS NULL
             UNION ALL
             SELECT p.id FROM pages p JOIN visible v ON p.parent_id = v.id WHERE p.trashed_at IS NULL
         )
         SELECT p.id, p.parent_id, p.position, p.title, p.icon, p.created_by, c.name AS created_by_name,
                (extract(epoch FROM p.created_at) * 1000)::bigint AS created_at_ms
         FROM pages p
         JOIN visible v ON v.id = p.id
         JOIN users c ON c.id = p.created_by
         ORDER BY p.parent_id NULLS FIRST, p.position",
    )
    .fetch_all(pool)
    .await?;
    Ok(rows.iter().map(page_of).collect())
}

/// The page with this id, trashed or not: the trash links to its pages, so a marked row answers here too.
pub async fn get(pool: &PgPool, id: PageId) -> erris::Result<Page> {
    let row = select_page(pool, id).await?;
    let Some(row) = row else {
        return Err(Error::NotFound(id).into());
    };
    Ok(page_of(&row))
}

/// A new page under `parent` — the top level when `parent` is none — standing after the sibling `after`, or
/// first among the siblings when `after` is none. The parent must exist and stand outside the trash.
pub async fn create(
    pool: &PgPool,
    by: UserId,
    parent: Option<PageId>,
    after: Option<PageId>,
    title: &str,
) -> erris::Result<Page> {
    let title = checked_title(title)?;
    let id = PageId::generate();
    let mut tx = pool.begin().await?;
    lock_tree(&mut tx).await?;
    if let Some(parent_id) = parent {
        standing(&mut tx, parent_id).await?;
    }
    let position = position_for(&mut tx, parent, after, id).await?;
    sqlx::query("INSERT INTO pages (id, parent_id, position, title, created_by) VALUES ($1, $2, $3, $4, $5)")
        .bind(id.0)
        .bind(parent.map(|parent_id| parent_id.0))
        .bind(&position)
        .bind(&title)
        .bind(by.0)
        .execute(&mut *tx)
        .await?;
    let row = select_page(&mut *tx, id).await?;
    tx.commit().await?;
    // The row the insert just wrote answers under the same transaction, so its absence would be the database
    // losing a write it acknowledged, not the caller's misspelt id.
    let Some(row) = row else {
        return Err(erris::report!("the page the insert wrote does not answer to its own id"));
    };
    Ok(page_of(&row))
}

/// The page's title, trimmed, refused past [`TITLE_MAX_CHARS`] characters. The title alone changes; a
/// trashed page may be renamed too, so its entry in the trash can say what it is.
pub async fn rename(pool: &PgPool, id: PageId, title: &str) -> erris::Result<()> {
    let title = checked_title(title)?;
    let outcome =
        sqlx::query("UPDATE pages SET title = $2 WHERE id = $1").bind(id.0).bind(&title).execute(pool).await?;
    if outcome.rows_affected() == 0 {
        return Err(Error::NotFound(id).into());
    }
    Ok(())
}

/// The page's icon, whole: none clears it. An icon is a short mark, refused past [`ICON_MAX_BYTES`] bytes.
pub async fn set_icon(pool: &PgPool, id: PageId, icon: Option<&str>) -> erris::Result<()> {
    if let Some(icon) = icon
        && icon.len() > ICON_MAX_BYTES
    {
        return Err(Error::IconTooLong.into());
    }
    let outcome = sqlx::query("UPDATE pages SET icon = $2 WHERE id = $1").bind(id.0).bind(icon).execute(pool).await?;
    if outcome.rows_affected() == 0 {
        return Err(Error::NotFound(id).into());
    }
    Ok(())
}

/// Move the page to stand under `parent` — the top level when none — after the sibling `after`, or first
/// among the new siblings when `after` is none. Refused as [`Error::Cycle`] when the new parent is the page
/// itself or one of its own descendants: the tree stays a tree.
pub async fn move_to(pool: &PgPool, id: PageId, parent: Option<PageId>, after: Option<PageId>) -> erris::Result<()> {
    let mut tx = pool.begin().await?;
    lock_tree(&mut tx).await?;
    standing(&mut tx, id).await?;
    if let Some(parent_id) = parent {
        standing(&mut tx, parent_id).await?;
        let descends = is_self_or_descendant(&mut tx, parent_id, id).await?;
        if descends {
            return Err(Error::Cycle.into());
        }
    }
    let position = position_for(&mut tx, parent, after, id).await?;
    sqlx::query("UPDATE pages SET parent_id = $2, position = $3 WHERE id = $1")
        .bind(id.0)
        .bind(parent.map(|parent_id| parent_id.0))
        .bind(&position)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(())
}

/// Send the page to the trash: only the page itself is marked, and its whole subtree hides with it — every
/// child stays exactly where it was, coming back the moment the mark clears. A page already in the trash
/// answers [`Error::Trashed`].
pub async fn trash(pool: &PgPool, id: PageId, by: UserId) -> erris::Result<()> {
    let outcome =
        sqlx::query("UPDATE pages SET trashed_at = now(), trashed_by = $2 WHERE id = $1 AND trashed_at IS NULL")
            .bind(id.0)
            .bind(by.0)
            .execute(pool)
            .await?;
    if outcome.rows_affected() == 0 {
        let row = sqlx::query("SELECT trashed_at IS NOT NULL AS trashed FROM pages WHERE id = $1")
            .bind(id.0)
            .fetch_optional(pool)
            .await?;
        let Some(row) = row else {
            return Err(Error::NotFound(id).into());
        };
        let trashed: bool = row.get("trashed");
        if trashed {
            return Err(Error::Trashed(id).into());
        }
        // The row stands although this update matched nothing: a trash raced between the update and the read
        // and landed — which is exactly the answer this call promises.
    }
    Ok(())
}

/// Clear the trash's mark. When the page's parent is itself still in the trash, the page comes back at the
/// top level — under its parent it would hide again, invisible to the very list that restored it. A page
/// that stands already answers `Ok`: it stands, which is what a restore promises.
pub async fn restore(pool: &PgPool, id: PageId) -> erris::Result<()> {
    let mut tx = pool.begin().await?;
    lock_tree(&mut tx).await?;
    let row = sqlx::query("SELECT parent_id, trashed_at IS NOT NULL AS trashed FROM pages WHERE id = $1")
        .bind(id.0)
        .fetch_optional(&mut *tx)
        .await?;
    let Some(row) = row else {
        return Err(Error::NotFound(id).into());
    };
    let trashed: bool = row.get("trashed");
    if !trashed {
        tx.commit().await?;
        return Ok(());
    }
    let parent: Option<uuid::Uuid> = row.get("parent_id");
    let mut parent_trashed = false;
    if let Some(parent_id) = parent {
        let parent_row = sqlx::query("SELECT trashed_at IS NOT NULL AS trashed FROM pages WHERE id = $1")
            .bind(parent_id)
            .fetch_optional(&mut *tx)
            .await?;
        // A missing parent row is foreign-key news, not the page's: treated as standing, and the tree is
        // what the foreign key says it is.
        parent_trashed = parent_row.is_some_and(|row| row.get("trashed"));
    }
    if parent_trashed {
        let first = first_position(&mut tx, None, id).await?;
        let position = key_between(None, first.as_deref())?;
        sqlx::query(
            "UPDATE pages SET trashed_at = NULL, trashed_by = NULL, parent_id = NULL, position = $2 WHERE id = $1",
        )
        .bind(id.0)
        .bind(&position)
        .execute(&mut *tx)
        .await?;
    } else {
        sqlx::query("UPDATE pages SET trashed_at = NULL, trashed_by = NULL WHERE id = $1")
            .bind(id.0)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(())
}

/// Every page the trash holds — the marked pages, whatever stands over them — newest first.
pub async fn trashed(pool: &PgPool) -> erris::Result<Vec<TrashedPage>> {
    let rows = sqlx::query(
        "SELECT p.id, p.parent_id, p.position, p.title, p.icon, p.created_by, c.name AS created_by_name,
                (extract(epoch FROM p.created_at) * 1000)::bigint AS created_at_ms,
                p.trashed_by, t.name AS trashed_by_name,
                (extract(epoch FROM p.trashed_at) * 1000)::bigint AS trashed_at_ms
         FROM pages p
         JOIN users c ON c.id = p.created_by
         JOIN users t ON t.id = p.trashed_by
         WHERE p.trashed_at IS NOT NULL
         ORDER BY p.trashed_at DESC",
    )
    .fetch_all(pool)
    .await?;
    let pages = rows
        .iter()
        .map(|row| {
            TrashedPage {
                page: page_of(row),
                trashed_by: UserId(row.get("trashed_by")),
                trashed_by_name: row.get("trashed_by_name"),
                trashed_at_ms: row.get("trashed_at_ms"),
            }
        })
        .collect();
    Ok(pages)
}

/// The one page select, over any executor: the pool for a plain read, the open transaction where a write
/// reads back what it just wrote.
async fn select_page<'e, E>(executor: E, id: PageId) -> erris::Result<Option<PgRow>>
where
    E: sqlx::Executor<'e, Database = Postgres>,
{
    let row = sqlx::query(
        "SELECT p.id, p.parent_id, p.position, p.title, p.icon, p.created_by, c.name AS created_by_name,
                (extract(epoch FROM p.created_at) * 1000)::bigint AS created_at_ms
         FROM pages p
         JOIN users c ON c.id = p.created_by
         WHERE p.id = $1",
    )
    .bind(id.0)
    .fetch_optional(executor)
    .await?;
    Ok(row)
}

/// The transaction-scoped advisory lock over the whole tree: the one point that makes "read the siblings,
/// pick a key between two of them" safe against a concurrent insert at the same spot, and "walk the
/// ancestors, then move" safe against a crossing move closing a cycle.
async fn lock_tree(conn: &mut PgConnection) -> erris::Result<()> {
    sqlx::query("SELECT pg_advisory_xact_lock($1)").bind(TREE_LOCK_KEY).execute(&mut *conn).await?;
    Ok(())
}

/// The title, trimmed, refused past the limit.
fn checked_title(title: &str) -> erris::Result<String> {
    let title = title.trim();
    if title.chars().count() > TITLE_MAX_CHARS {
        return Err(Error::TitleTooLong.into());
    }
    Ok(title.to_owned())
}

/// A key between `before` and `after`, the position refusal carried as the typed [`position::PositionError`]
/// inside the report.
fn key_between(before: Option<&str>, after: Option<&str>) -> erris::Result<String> {
    match position::key_between(before, after) {
        std::result::Result::Ok(key) => Ok(key),
        std::result::Result::Err(err) => Err(err.into()),
    }
}

/// Where a page joining `parent`'s row stands: after the standing sibling `after` — between it and whoever
/// follows among the parent's standing children — or first among them when `after` is none. `own_place` is
/// the page being created or moved, whose own current spot in the row is no neighbour to place itself
/// against. A trashed sibling is no neighbour either: the row being ordered is the one members can see.
async fn position_for(
    conn: &mut PgConnection,
    parent: Option<PageId>,
    after: Option<PageId>,
    own_place: PageId,
) -> erris::Result<String> {
    if let Some(after_id) = after {
        if after_id == own_place {
            // Placing a page directly after itself: the same self-reference a move under itself is.
            return Err(Error::Cycle.into());
        }
        let row = sqlx::query(
            "SELECT position, trashed_at IS NOT NULL AS trashed
             FROM pages WHERE id = $1 AND parent_id IS NOT DISTINCT FROM $2",
        )
        .bind(after_id.0)
        .bind(parent.map(|parent_id| parent_id.0))
        .fetch_optional(&mut *conn)
        .await?;
        let Some(row) = row else {
            return Err(Error::NotFound(after_id).into());
        };
        let trashed: bool = row.get("trashed");
        if trashed {
            return Err(Error::Trashed(after_id).into());
        }
        let after_position: String = row.get("position");
        let next = sqlx::query(
            "SELECT position FROM pages
             WHERE parent_id IS NOT DISTINCT FROM $1 AND id <> $2 AND trashed_at IS NULL AND position > $3
             ORDER BY position LIMIT 1",
        )
        .bind(parent.map(|parent_id| parent_id.0))
        .bind(own_place.0)
        .bind(&after_position)
        .fetch_optional(&mut *conn)
        .await?;
        let next_position: Option<String> = next.map(|row| row.get("position"));
        return key_between(Some(&after_position), next_position.as_deref());
    }
    let first = first_position(conn, parent, own_place).await?;
    key_between(None, first.as_deref())
}

/// The position of the first standing child of `parent`, the page being placed left out; `None` when the row
/// is empty, which puts the new page at the head with nothing beside it.
async fn first_position(
    conn: &mut PgConnection,
    parent: Option<PageId>,
    own_place: PageId,
) -> erris::Result<Option<String>> {
    let row = sqlx::query(
        "SELECT position FROM pages
         WHERE parent_id IS NOT DISTINCT FROM $1 AND id <> $2 AND trashed_at IS NULL
         ORDER BY position LIMIT 1",
    )
    .bind(parent.map(|parent_id| parent_id.0))
    .bind(own_place.0)
    .fetch_optional(&mut *conn)
    .await?;
    Ok(row.map(|row| row.get("position")))
}

/// The page a hand is reaching for, standing: absent is [`Error::NotFound`], trashed is [`Error::Trashed`] —
/// the trash hides a page from every operation but `restore` and `get`.
async fn standing(conn: &mut PgConnection, id: PageId) -> erris::Result<()> {
    let row = sqlx::query("SELECT trashed_at IS NOT NULL AS trashed FROM pages WHERE id = $1")
        .bind(id.0)
        .fetch_optional(&mut *conn)
        .await?;
    let Some(row) = row else {
        return Err(Error::NotFound(id).into());
    };
    let trashed: bool = row.get("trashed");
    if trashed {
        return Err(Error::Trashed(id).into());
    }
    Ok(())
}

/// Whether `candidate` is `id` itself or one of its descendants: walking the new parent's ancestors to the
/// root, the moved page in that line means the move would close the line into a ring. The walk starts at
/// `candidate`, so a page offered as its own parent is caught on the first row. `UNION` deduplicates, so
/// even a broken row cannot spin the walk.
async fn is_self_or_descendant(conn: &mut PgConnection, candidate: PageId, id: PageId) -> erris::Result<bool> {
    let row = sqlx::query(
        "WITH RECURSIVE up AS (
             SELECT id, parent_id FROM pages WHERE id = $1
             UNION
             SELECT p.id, p.parent_id FROM pages p JOIN up ON p.id = up.parent_id
         )
         SELECT true AS hit FROM up WHERE id = $2 LIMIT 1",
    )
    .bind(candidate.0)
    .bind(id.0)
    .fetch_optional(&mut *conn)
    .await?;
    Ok(row.is_some_and(|row| row.get("hit")))
}

/// One query row's columns, in the shape every page query selects, into a [`Page`].
fn page_of(row: &PgRow) -> Page {
    Page {
        id: PageId(row.get("id")),
        parent_id: row.get::<Option<uuid::Uuid>, _>("parent_id").map(PageId),
        position: row.get("position"),
        title: row.get("title"),
        icon: row.get("icon"),
        created_by: UserId(row.get("created_by")),
        created_by_name: row.get("created_by_name"),
        created_at_ms: row.get("created_at_ms"),
    }
}
