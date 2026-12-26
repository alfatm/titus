//! The page tree: its rows, its order, its trash. No HTTP here — the operations that carry these answers to
//! members live above, in `svc`.
//!
//! One tree for the whole workspace (D-012): a page hangs under a parent or stands at the top, and siblings
//! order by [`model::position`] keys, so an insert between two siblings touches no other row. A trashed
//! sibling keeps its seat in the row — the neighbours a create or move counts include the trashed — so a
//! restore comes back between the same neighbours. The web never deletes a page: [`trash`] marks one and its
//! whole subtree drops out of [`tree`]; [`restore`] clears the mark, and when any ancestor of the page is
//! still in the trash, the page comes back at the top level rather than invisible under a parent nobody
//! can see. Every tree change takes one transaction-scoped advisory lock over the whole tree, so concurrent
//! creates after the same sibling cannot take the same position and concurrent crossing moves cannot build
//! a cycle.
//!
//! Failures travel as [`erris::Report`] carrying the typed [`Error`] underneath, the way the journal's do:
//! the layers above read the kind with `unwrap_ref` and answer the wire code for it.

#![cfg_attr(not(test), deny(clippy::arithmetic_side_effects))]

pub mod assets;
#[cfg(test)]
mod assets_db_tests;
pub mod comments;
#[cfg(test)]
mod comments_db_tests;
pub mod copy;
#[cfg(test)]
mod copy_db_tests;
pub mod databases;
#[cfg(test)]
mod databases_db_tests;
#[cfg(test)]
mod db_tests;
pub mod favorites;
#[cfg(test)]
mod favorites_db_tests;
pub mod filled;
pub mod inbox;
#[cfg(test)]
mod inbox_db_tests;
pub mod recent;
#[cfg(test)]
mod recent_db_tests;
#[cfg(test)]
mod templates_db_tests;
#[cfg(test)]
mod walks_tests;

use erris::prelude::*;
use model::id::{CommentId, PageId, ThreadId, UserId};
use model::position;
use sqlx::postgres::{PgRow, Postgres};
use sqlx::{PgConnection, PgPool, Row as _};

/// The advisory-lock key of the whole tree: one fixed number, named so a `pg_locks` read shows exactly who
/// holds the tree. Every tree change takes this lock for its transaction, and nothing else takes it.
const TREE_LOCK_KEY: i64 = 0x7469_7475_7370_6773; // ASCII `tituspgs`, a value no other advisory key here uses.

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
    /// The page is in the trash — marked itself or hidden under a marked ancestor — where the operation
    /// cannot reach it.
    #[error("page {0} is in the trash")]
    Trashed(PageId),
    /// An `after` page that exists but is not a child of the parent the operation named: the place it
    /// stands in is not the row the new page is joining.
    #[error("page {0} is not a child of the parent named")]
    NotASibling(PageId),
    /// No thread answers to that id, or none of its comments is left.
    #[error("comment thread {0} does not exist")]
    NoThread(ThreadId),
    /// No comment answers to that id, or it was deleted.
    #[error("comment {0} does not exist")]
    NoComment(CommentId),
    /// No member answers to that id.
    #[error("member {0} does not exist")]
    NoMember(UserId),
    /// The text or the block id of a comment is none; what is wrong with it.
    #[error("comment refused: {0}")]
    CommentInvalid(&'static str),
    /// Only its author changes or deletes a comment.
    #[error("comment {0} belongs to another member")]
    NotYourComment(CommentId),
    /// A page drawn under an id that a page another member made already holds.
    #[error("page {0} is held by a page another member made")]
    Taken(PageId),
    /// A read that names more pages than it answers at once.
    #[error("a read names at most {PLACES_MAX} pages, not {0}")]
    TooMany(usize),
    /// A read of a database's rows that names more of them than it answers at once.
    #[error("a read names at most {max} rows, not {0}", max = databases::ROWS_READ_MAX)]
    TooManyRows(usize),
    /// A page drawn under an id that one of the caller's own pages already holds, but as another kind of page or in
    /// another place than the request makes: a database where a page is asked, a row of another database.
    #[error("page {0} already stands as another page")]
    Elsewhere(PageId),
    /// A database that holds as many rows outside the trash as it may (D-052): no page comes to stand under it.
    #[error("database {0} holds as many rows as a database may")]
    Full(PageId),
    /// A page that is no database where a database is asked.
    #[error("page {0} is no database")]
    NotADatabase(PageId),
    /// A database's page where blocks would be written: it shows none, so they would vanish (D-052).
    #[error("page {0} is a database: it shows no blocks")]
    IsDatabase(PageId),
}

/// A page, with the name of the member who created it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Page {
    pub id: PageId,
    pub parent_id: Option<PageId>,
    /// The key ordering this page among its siblings.
    pub position: String,
    pub title: String,
    /// The tree's copy of the icon in the page's document (D-021); written only with the edit that changed it.
    pub icon: Option<String>,
    /// The page is a template: it stands at no parent, outside the tree, and pages are made from it.
    pub template: bool,
    /// The database this template is for (D-060): rows of it are made from it. `None` for a page template and for any
    /// other page.
    pub template_of: Option<PageId>,
    /// The page is a database (D-052): the pages right under it are its rows, which the tree leaves out.
    pub database: bool,
    pub created_by: UserId,
    /// The display name the creator's last sign-in carried.
    pub created_by_name: String,
    /// When the page was created, in milliseconds since the Unix epoch.
    pub created_at_ms: i64,
    /// The page's last edit as the search index last read it — a few seconds late — or its creation when it
    /// has none, in milliseconds since the Unix epoch.
    pub edited_at_ms: i64,
    /// Who made the edit `edited_at_ms` tells — the index's last reading — or the creator when it has read none.
    pub edited_by: UserId,
    /// The display name that member's last sign-in carried.
    pub edited_by_name: String,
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

/// Every page that stands: not trashed itself, and with no trashed ancestor hiding it, a template and the pages under
/// one left out, and so the rows of a database and the pages under them (D-052): the walk stops at a database. Ordered
/// by parent — the top level first — then by position within each parent.
pub async fn tree(pool: &PgPool) -> erris::Result<Vec<Page>> {
    let rows = sqlx::query(
        "WITH RECURSIVE visible AS (
             SELECT id, database FROM pages WHERE parent_id IS NULL AND trashed_at IS NULL AND NOT template
             UNION ALL
             SELECT p.id, p.database FROM pages p JOIN visible v ON p.parent_id = v.id
             WHERE p.trashed_at IS NULL AND NOT v.database
         )
         SELECT p.id, p.parent_id, p.position, p.title, p.icon, p.template, p.template_of, p.database, p.created_by,
                c.name AS created_by_name,
                (floor(extract(epoch FROM p.created_at) * 1000))::bigint AS created_at_ms,
                (floor(extract(epoch FROM coalesce(sp.edited_at, p.created_at)) * 1000))::bigint AS edited_at_ms,
                coalesce(sp.edited_by, p.created_by) AS edited_by, e.name AS edited_by_name
         FROM pages p
         LEFT JOIN search_pages sp ON sp.page_id = p.id
         JOIN visible v ON v.id = p.id
         JOIN users c ON c.id = p.created_by
         JOIN users e ON e.id = coalesce(sp.edited_by, p.created_by)
         ORDER BY p.parent_id NULLS FIRST, p.position",
    )
    .fetch_all(pool)
    .await?;
    Ok(rows.iter().map(page_of).collect())
}

/// Every page template that stands and every page under one that stands, in the order [`tree`] answers the
/// workspace's: by parent, the top level first, then by position within each parent. A row template (D-060) is no page
/// template: it and the pages under it are left out. As in the tree, the walk stops at a database: its rows and the
/// pages under them are left out (D-052).
pub async fn templates(pool: &PgPool) -> erris::Result<Vec<Page>> {
    let rows = sqlx::query(
        "WITH RECURSIVE kept AS (
             SELECT id, database FROM pages
             WHERE parent_id IS NULL AND trashed_at IS NULL AND template AND template_of IS NULL
             UNION ALL
             SELECT p.id, p.database FROM pages p JOIN kept k ON p.parent_id = k.id
             WHERE p.trashed_at IS NULL AND NOT k.database
         )
         SELECT p.id, p.parent_id, p.position, p.title, p.icon, p.template, p.template_of, p.database, p.created_by,
                c.name AS created_by_name,
                (floor(extract(epoch FROM p.created_at) * 1000))::bigint AS created_at_ms,
                (floor(extract(epoch FROM coalesce(sp.edited_at, p.created_at)) * 1000))::bigint AS edited_at_ms,
                coalesce(sp.edited_by, p.created_by) AS edited_by, e.name AS edited_by_name
         FROM pages p
         LEFT JOIN search_pages sp ON sp.page_id = p.id
         JOIN kept k ON k.id = p.id
         JOIN users c ON c.id = p.created_by
         JOIN users e ON e.id = coalesce(sp.edited_by, p.created_by)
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

/// The pages with these ids, trashed or not, in no particular order; an id no page answers to is left
/// out. A search that scored page ids reads its rows back through this, and an id purged in between is
/// simply not answered.
pub async fn by_ids(pool: &PgPool, ids: &[PageId]) -> erris::Result<Vec<Page>> {
    let uuids: Vec<uuid::Uuid> = ids.iter().map(|id| id.0).collect();
    let rows = sqlx::query(
        "SELECT p.id, p.parent_id, p.position, p.title, p.icon, p.template, p.template_of, p.database, p.created_by,
                c.name AS created_by_name,
                (floor(extract(epoch FROM p.created_at) * 1000))::bigint AS created_at_ms,
                (floor(extract(epoch FROM coalesce(sp.edited_at, p.created_at)) * 1000))::bigint AS edited_at_ms,
                coalesce(sp.edited_by, p.created_by) AS edited_by, e.name AS edited_by_name
         FROM pages p
         LEFT JOIN search_pages sp ON sp.page_id = p.id
         JOIN users c ON c.id = p.created_by
         JOIN users e ON e.id = coalesce(sp.edited_by, p.created_by)
         WHERE p.id = ANY($1)",
    )
    .bind(uuids)
    .fetch_all(pool)
    .await?;
    Ok(rows.iter().map(page_of).collect())
}

/// The most pages [`places`] answers at once.
pub const PLACES_MAX: usize = 100;

/// Where one page stands, as [`places`] answers it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Place {
    pub page: Page,
    /// Neither in the trash nor under a page there.
    pub standing: bool,
    /// The pages above it, from the top down to its parent.
    pub above: Vec<Page>,
}

/// Where each of the pages `ids` stands, in the order asked, an id no page answers to left out: the page, whether it
/// stands, and the pages above it from the top. The way to read a page [`tree`] leaves out: a row of a database, a page
/// under one, a template. More than [`PLACES_MAX`] ids are [`Error::TooMany`]. One snapshot answers them all.
pub async fn places(pool: &PgPool, ids: &[PageId]) -> erris::Result<Vec<Place>> {
    if ids.len() > PLACES_MAX {
        return Err(Error::TooMany(ids.len()).into());
    }
    let uuids: Vec<uuid::Uuid> = ids.iter().map(|id| id.0).collect();
    let rows = sqlx::query(PLACES_UP).bind(uuids).fetch_all(pool).await?;
    Ok(placed(&rows))
}

/// Each page of `$1` and the pages above it, one row each, from the top down to the page itself: `ord` the place asked,
/// `depth` how far above the page, `trashed` whether that one is marked. [`places`] and [`under`] read through it.
const PLACES_UP: &str = "WITH RECURSIVE up AS (
         SELECT a.ord, 0 AS depth, p.id, p.parent_id
         FROM unnest($1::uuid[]) WITH ORDINALITY AS a(id, ord) JOIN pages p ON p.id = a.id
         UNION ALL
         SELECT up.ord, up.depth + 1, p.id, p.parent_id FROM pages p JOIN up ON p.id = up.parent_id
     )
     SELECT up.ord, up.depth, p.trashed_at IS NOT NULL AS trashed,
            p.id, p.parent_id, p.position, p.title, p.icon, p.template, p.template_of, p.database, p.created_by,
            c.name AS created_by_name,
            (floor(extract(epoch FROM p.created_at) * 1000))::bigint AS created_at_ms,
            (floor(extract(epoch FROM coalesce(sp.edited_at, p.created_at)) * 1000))::bigint AS edited_at_ms,
            coalesce(sp.edited_by, p.created_by) AS edited_by, e.name AS edited_by_name
     FROM up
     JOIN pages p ON p.id = up.id
     LEFT JOIN search_pages sp ON sp.page_id = p.id
     JOIN users c ON c.id = p.created_by
     JOIN users e ON e.id = coalesce(sp.edited_by, p.created_by)
     ORDER BY up.ord, up.depth DESC";

/// The rows of [`PLACES_UP`] into places: those of one place run from the top down to the page itself, the last of
/// them.
fn placed(rows: &[PgRow]) -> Vec<Place> {
    let mut places: Vec<Place> = Vec::new();
    let mut above: Vec<Page> = Vec::new();
    let mut standing = true;
    for row in rows {
        let depth: i32 = row.get("depth");
        let trashed: bool = row.get("trashed");
        standing = standing && !trashed;
        let page = page_of(row);
        if depth > 0 {
            above.push(page);
            continue;
        }
        places.push(Place { page, standing, above: std::mem::take(&mut above) });
        standing = true;
    }
    places
}

/// The most pages [`under`] answers; it counts them all.
pub const UNDER_MAX: usize = 200;

/// A page with every page that stands under it, as [`under`] answers it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Under {
    pub page: Page,
    /// The pages above it, from the top down to its parent.
    pub above: Vec<Page>,
    /// The first [`UNDER_MAX`] pages under it, level by level, siblings in their order.
    pub pages: Vec<Page>,
    /// How many pages stand under it, those past [`UNDER_MAX`] counted.
    pub total: usize,
}

/// The page `id` with the pages above it from the top, as [`places`] answers them, and every page that stands under it
/// at any depth: a database's rows and the pages under them too, which the tree leaves out (D-052), and under a
/// template as under any page. Level by level: the pages right under it, then those under them, and so on; within a
/// level by their parents' order, siblings by position (ties by id). The first [`UNDER_MAX`] are answered, so a page's
/// own sub-pages are among them before anything deeper is, and all are counted. A page in the trash, or
/// under one, is left out with everything under it. A page that does not stand, or never was, is
/// [`Error::NotFound`]. One snapshot answers it all.
pub async fn under(pool: &PgPool, id: PageId) -> erris::Result<Under> {
    let mut tx = pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY").execute(&mut *tx).await?;
    let up = sqlx::query(PLACES_UP).bind(vec![id.0]).fetch_all(&mut *tx).await?;
    let Some(place) = placed(&up).into_iter().next() else {
        return Err(Error::NotFound(id).into());
    };
    if !place.standing {
        return Err(Error::NotFound(id).into());
    }
    // `path` holds the position and the id of every page from the one under `id` down to this one, so ordering a level
    // by it keeps the parents' order and the siblings' among them.
    let down = sqlx::query(
        "WITH RECURSIVE down AS (
             SELECT p.id, 1 AS depth, ARRAY[p.position, p.id::text] AS path
             FROM pages p WHERE p.parent_id = $1 AND p.trashed_at IS NULL
             UNION ALL
             SELECT p.id, d.depth + 1, d.path || ARRAY[p.position, p.id::text]
             FROM pages p JOIN down d ON p.parent_id = d.id
             WHERE p.trashed_at IS NULL
         )
         SELECT count(*) OVER () AS total,
                p.id, p.parent_id, p.position, p.title, p.icon, p.template, p.template_of, p.database, p.created_by,
                c.name AS created_by_name,
                (floor(extract(epoch FROM p.created_at) * 1000))::bigint AS created_at_ms,
                (floor(extract(epoch FROM coalesce(sp.edited_at, p.created_at)) * 1000))::bigint AS edited_at_ms,
                coalesce(sp.edited_by, p.created_by) AS edited_by, e.name AS edited_by_name
         FROM down d
         JOIN pages p ON p.id = d.id
         LEFT JOIN search_pages sp ON sp.page_id = p.id
         JOIN users c ON c.id = p.created_by
         JOIN users e ON e.id = coalesce(sp.edited_by, p.created_by)
         ORDER BY d.depth, d.path
         LIMIT $2",
    )
    .bind(id.0)
    .bind(i64::try_from(UNDER_MAX).unwrap_or(i64::MAX))
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    let counted: i64 = down.first().map_or(0, |row| row.get("total"));
    Ok(Under {
        page: place.page,
        above: place.above,
        pages: down.iter().map(page_of).collect(),
        total: usize::try_from(counted).unwrap_or_default(),
    })
}

/// A new page under `parent` — the top level when `parent` is none — standing after the sibling `after`, or
/// first among the siblings when `after` is none. The parent must exist and stand clear of the trash with
/// its whole ancestry; the `after` sibling must be a child of that parent and must stand too. The page
/// starts untitled: its title is typed in the page's document, and the journal copies it here with the edit
/// that first brings one (D-014). A parent that is a database holding [`databases::ROWS_MAX`] rows is
/// [`Error::Full`].
pub async fn create(pool: &PgPool, by: UserId, parent: Option<PageId>, after: Option<PageId>) -> erris::Result<Page> {
    create_within(pool, by, parent, after, databases::ROWS_MAX).await
}

/// [`create`], a database's rows held to `rows_max` instead of [`databases::ROWS_MAX`]: the tests' door to the limit.
pub async fn create_within(
    pool: &PgPool,
    by: UserId,
    parent: Option<PageId>,
    after: Option<PageId>,
    rows_max: usize,
) -> erris::Result<Page> {
    let id = PageId::generate();
    let mut tx = pool.begin().await?;
    lock_tree(&mut tx).await?;
    if let Some(parent_id) = parent {
        ensure_standing(&mut tx, parent_id).await?;
    }
    databases::ensure_room(&mut tx, parent, 1, rows_max).await?;
    let position = position_for(&mut tx, parent, after, id).await?;
    sqlx::query("INSERT INTO pages (id, parent_id, position, title, created_by) VALUES ($1, $2, $3, '', $4)")
        .bind(id.0)
        .bind(parent.map(|parent_id| parent_id.0))
        .bind(&position)
        .bind(by.0)
        .execute(&mut *tx)
        .await?;
    databases::number_rows(&mut tx, parent, &[id]).await?;
    let row = select_page(&mut *tx, id).await?;
    tx.commit().await?;
    // The row the insert just wrote answers under the same transaction, so its absence would be the database
    // losing a write it acknowledged, not the caller's misspelt id.
    let Some(row) = row else {
        return Err(erris::report!("the page the insert wrote does not answer to its own id"));
    };
    Ok(page_of(&row))
}

/// Move the page to stand under `parent` — the top level when none — after the sibling `after`, or first
/// among the new siblings when `after` is none. Refused as [`Error::Cycle`] when the new parent is the page
/// itself or one of its own descendants: the tree stays a tree. An `after` that is not a child of the named
/// parent is refused as [`Error::NotASibling`] — the page to stand behind must stand in the row being
/// joined; standing after itself, where it already stands, asks nothing of the tree and answers the calm
/// success of a no-op. A template moved under a page loses its mark there, and a row template the database it names
/// (D-060): a template stands at no parent; moved under a database, its own or another, it is a row there. A page moved
/// under a database it is not already in, which holds [`databases::ROWS_MAX`] rows, is [`Error::Full`].
pub async fn move_to(pool: &PgPool, id: PageId, parent: Option<PageId>, after: Option<PageId>) -> erris::Result<()> {
    move_within(pool, id, parent, after, databases::ROWS_MAX).await?;
    Ok(())
}

/// [`move_to`], a database's rows held to `rows_max` instead of [`databases::ROWS_MAX`], answering the parent the page
/// stood under before the move: the rows of a database it left change as well as those of the one it entered.
pub async fn move_within(
    pool: &PgPool,
    id: PageId,
    parent: Option<PageId>,
    after: Option<PageId>,
    rows_max: usize,
) -> erris::Result<Option<PageId>> {
    let mut tx = pool.begin().await?;
    lock_tree(&mut tx).await?;
    ensure_standing(&mut tx, id).await?;
    if let Some(parent_id) = parent {
        ensure_standing(&mut tx, parent_id).await?;
        let descends = is_self_or_descendant(&mut tx, parent_id, id).await?;
        if descends {
            return Err(Error::Cycle.into());
        }
    }
    let stands_under = parent_of(&mut tx, id).await?;
    if after == Some(id) {
        if stands_under != parent {
            return Err(Error::NotASibling(id).into());
        }
        // Asked to stand after itself, where it already stands: the row it is in does not change.
        tx.commit().await?;
        return Ok(stands_under);
    }
    // A row moved within its own database takes no place it did not hold.
    if stands_under != parent {
        databases::ensure_room(&mut tx, parent, 1, rows_max).await?;
    }
    let position = position_for(&mut tx, parent, after, id).await?;
    // A template moved under a page becomes an ordinary page there, naming no database; at the top level it stays what
    // it was.
    sqlx::query(
        "UPDATE pages SET parent_id = $2, position = $3, template = template AND $2::uuid IS NULL,
                          template_of = CASE WHEN $2::uuid IS NULL THEN template_of END
         WHERE id = $1",
    )
    .bind(id.0)
    .bind(parent.map(|parent_id| parent_id.0))
    .bind(&position)
    .execute(&mut *tx)
    .await?;
    // A row moved within its own database keeps its number; one that comes in takes the number it had there, or the
    // next one (D-058).
    if stands_under != parent {
        databases::number_rows(&mut tx, parent, &[id]).await?;
    }
    tx.commit().await?;
    Ok(stands_under)
}

/// Send the page to the trash: only the page itself is marked, and its whole subtree hides with it — every
/// child stays exactly where it was, coming back the moment the mark clears. A page already in the trash
/// answers [`Error::Trashed`]. The mark waits on the tree lock like every other tree change, so the read
/// and the write see one moment: no second trash can slip between them.
pub async fn trash(pool: &PgPool, id: PageId, by: UserId) -> erris::Result<()> {
    let mut tx = pool.begin().await?;
    lock_tree(&mut tx).await?;
    let row = sqlx::query("SELECT trashed_at IS NOT NULL AS trashed FROM pages WHERE id = $1")
        .bind(id.0)
        .fetch_optional(&mut *tx)
        .await?;
    let Some(row) = row else {
        return Err(Error::NotFound(id).into());
    };
    let trashed: bool = row.get("trashed");
    if trashed {
        return Err(Error::Trashed(id).into());
    }
    // The moment of the mark, not of the transaction's start: the lock wait above may have been long.
    sqlx::query("UPDATE pages SET trashed_at = clock_timestamp(), trashed_by = $2 WHERE id = $1")
        .bind(id.0)
        .bind(by.0)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(())
}

/// Bring the page back into view. A marked page has its mark cleared; when its parent is hidden — marked
/// itself or buried under a marked ancestor — the page comes back at the top level instead, since under that
/// parent it would hide again. A page that is not marked but hidden under a marked ancestor comes back at the
/// top level the same way: a restore is what a refusal of `page_trashed` tells the caller to do. A page that
/// stands already answers `Ok`: it stands, which is what a restore promises.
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
    let parent: Option<uuid::Uuid> = row.get("parent_id");
    let mut parent_hidden = false;
    if let Some(parent_id) = parent {
        parent_hidden = hidden(&mut tx, PageId(parent_id)).await?;
    }
    if !trashed && !parent_hidden {
        tx.commit().await?;
        return Ok(());
    }
    if parent_hidden {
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

/// Whether a page can be edited now.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Standing {
    /// The page stands: not marked itself, and no marked ancestor hides it.
    Open,
    /// The page is in the trash — marked itself or hidden under a marked ancestor.
    Trashed,
    /// No page answers to that id.
    Missing,
}

/// Whether the page `id` can be edited now: no row is [`Standing::Missing`], a page marked itself or hidden
/// under a marked ancestor is [`Standing::Trashed`] — the same visibility rule the tree draws with, read
/// through [`hidden`] — and anything else is [`Standing::Open`]. It reads outside a transaction, so it
/// answers for the moment it asked; the transaction-scoped [`ensure_standing`] is the one that holds.
pub async fn standing(pool: &PgPool, id: PageId) -> erris::Result<Standing> {
    let mut conn = pool.acquire().await?;
    standing_on(&mut conn, id).await
}

/// Every page the trash holds — the marked pages, whatever stands over them — newest first.
pub async fn trashed(pool: &PgPool) -> erris::Result<Vec<TrashedPage>> {
    let rows = sqlx::query(
        "SELECT p.id, p.parent_id, p.position, p.title, p.icon, p.template, p.template_of, p.database, p.created_by,
                c.name AS created_by_name,
                (floor(extract(epoch FROM p.created_at) * 1000))::bigint AS created_at_ms,
                (floor(extract(epoch FROM coalesce(sp.edited_at, p.created_at)) * 1000))::bigint AS edited_at_ms,
                coalesce(sp.edited_by, p.created_by) AS edited_by, e.name AS edited_by_name,
                p.trashed_by, t.name AS trashed_by_name,
                (floor(extract(epoch FROM p.trashed_at) * 1000))::bigint AS trashed_at_ms
         FROM pages p
         LEFT JOIN search_pages sp ON sp.page_id = p.id
         JOIN users c ON c.id = p.created_by
         JOIN users e ON e.id = coalesce(sp.edited_by, p.created_by)
         JOIN users t ON t.id = p.trashed_by
         WHERE p.trashed_at IS NOT NULL
         ORDER BY p.trashed_at DESC, p.id",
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
        "SELECT p.id, p.parent_id, p.position, p.title, p.icon, p.template, p.template_of, p.database, p.created_by,
                c.name AS created_by_name,
                (floor(extract(epoch FROM p.created_at) * 1000))::bigint AS created_at_ms,
                (floor(extract(epoch FROM coalesce(sp.edited_at, p.created_at)) * 1000))::bigint AS edited_at_ms,
                coalesce(sp.edited_by, p.created_by) AS edited_by, e.name AS edited_by_name
         FROM pages p
         LEFT JOIN search_pages sp ON sp.page_id = p.id
         JOIN users c ON c.id = p.created_by
         JOIN users e ON e.id = coalesce(sp.edited_by, p.created_by)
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
///
/// The isolation is set to READ COMMITTED here, explicitly: each statement after the lock must see what the
/// transaction that held the lock before committed. Under a snapshot level the snapshot would predate the
/// lock and two writers would draw one key.
async fn lock_tree(conn: &mut PgConnection) -> erris::Result<()> {
    sqlx::query("SET TRANSACTION ISOLATION LEVEL READ COMMITTED").execute(&mut *conn).await?;
    sqlx::query("SELECT pg_advisory_xact_lock($1)").bind(TREE_LOCK_KEY).execute(&mut *conn).await?;
    Ok(())
}

/// A key between `before` and `after`, the position refusal carried as the typed [`position::PositionError`]
/// inside the report.
pub(crate) fn key_between(before: Option<&str>, after: Option<&str>) -> erris::Result<String> {
    match position::key_between(before, after) {
        std::result::Result::Ok(key) => Ok(key),
        std::result::Result::Err(err) => Err(err.into()),
    }
}

/// Where a page joining `parent`'s row stands: after the sibling `after` — between it and whoever follows
/// in the parent's row — or first among the siblings when `after` is none. `own_place` is the page being
/// created or moved, whose own current spot in the row is no neighbour to place itself against. The row
/// being counted includes the trashed: a trashed sibling keeps its seat, so a page restored from the trash
/// comes back between the same neighbours. A page asked to stand after itself never gets here: the move
/// answers that itself.
async fn position_for(
    conn: &mut PgConnection,
    parent: Option<PageId>,
    after: Option<PageId>,
    own_place: PageId,
) -> erris::Result<String> {
    let (before, next) = neighbours(conn, parent, after, own_place).await?;
    key_between(before.as_deref(), next.as_deref())
}

/// The keys a page joining `parent`'s row after `after` stands between, as [`position_for`] reads them: the sibling's
/// and the one that follows it, or none and the first one when `after` is none. The refusals are [`position_for`]'s.
pub(crate) async fn neighbours(
    conn: &mut PgConnection,
    parent: Option<PageId>,
    after: Option<PageId>,
    own_place: PageId,
) -> erris::Result<(Option<String>, Option<String>)> {
    if let Some(after_id) = after {
        let row = sqlx::query("SELECT parent_id, position FROM pages WHERE id = $1")
            .bind(after_id.0)
            .fetch_optional(&mut *conn)
            .await?;
        let Some(row) = row else {
            return Err(Error::NotFound(after_id).into());
        };
        let stands_under: Option<PageId> = row.get::<Option<uuid::Uuid>, _>("parent_id").map(PageId);
        let under_named = stands_under == parent;
        if !under_named {
            // The page stands, but in another parent's row — it is no neighbour of this one.
            return Err(Error::NotASibling(after_id).into());
        }
        let hidden = hidden(conn, after_id).await?;
        if hidden {
            return Err(Error::Trashed(after_id).into());
        }
        let after_position: String = row.get("position");
        let next = sqlx::query(
            "SELECT position FROM pages
             WHERE (($1::uuid IS NULL AND parent_id IS NULL) OR parent_id = $1)
               AND id <> $2 AND position > $3
             ORDER BY position LIMIT 1",
        )
        .bind(parent.map(|parent_id| parent_id.0))
        .bind(own_place.0)
        .bind(&after_position)
        .fetch_optional(&mut *conn)
        .await?;
        let next_position: Option<String> = next.map(|row| row.get("position"));
        return Ok((Some(after_position), next_position));
    }
    let first = first_position(conn, parent, own_place).await?;
    Ok((None, first))
}

/// The position of the first child of `parent` — the trashed counted, for they keep their seats — the page
/// being placed left out; `None` when the row is empty, which puts the new page at the head with nothing
/// beside it.
async fn first_position(
    conn: &mut PgConnection,
    parent: Option<PageId>,
    own_place: PageId,
) -> erris::Result<Option<String>> {
    let row = sqlx::query(
        "SELECT position FROM pages
         WHERE (($1::uuid IS NULL AND parent_id IS NULL) OR parent_id = $1) AND id <> $2
         ORDER BY position LIMIT 1",
    )
    .bind(parent.map(|parent_id| parent_id.0))
    .bind(own_place.0)
    .fetch_optional(&mut *conn)
    .await?;
    Ok(row.map(|row| row.get("position")))
}

/// The standing question, asked of one connection: the existence read, then the ancestor walk. The pool
/// read [`standing`] and the transaction-scoped [`ensure_standing`] are both this.
async fn standing_on(conn: &mut PgConnection, id: PageId) -> erris::Result<Standing> {
    let row =
        sqlx::query("SELECT true AS found FROM pages WHERE id = $1").bind(id.0).fetch_optional(&mut *conn).await?;
    if row.is_none() {
        return Ok(Standing::Missing);
    }
    let hidden = hidden(conn, id).await?;
    let standing = if hidden { Standing::Trashed } else { Standing::Open };
    Ok(standing)
}

/// The page a hand is reaching for, standing: absent is [`Error::NotFound`], hidden is [`Error::Trashed`]
/// — a page buried under a marked ancestor is as out of reach as one marked itself, and the trash hides a
/// page from every operation but `restore` and `get`. The tree's own writes answer this per transaction;
/// [`standing`] is the same question asked of the pool.
pub(crate) async fn ensure_standing(conn: &mut PgConnection, id: PageId) -> erris::Result<()> {
    let standing = standing_on(conn, id).await?;
    match standing {
        Standing::Open => Ok(()),
        Standing::Missing => Err(Error::NotFound(id).into()),
        Standing::Trashed => Err(Error::Trashed(id).into()),
    }
}

/// Whether `id` hides: marked itself, or standing under a marked ancestor — the tree's visibility rule,
/// walked upward from the page. `UNION` deduplicates, so even a broken row cannot spin the walk, and a
/// page the table never saw hides nothing and answers false.
async fn hidden(conn: &mut PgConnection, id: PageId) -> erris::Result<bool> {
    let row = sqlx::query(
        "WITH RECURSIVE up AS (
             SELECT id, parent_id, trashed_at IS NOT NULL AS trashed FROM pages WHERE id = $1
             UNION
             SELECT p.id, p.parent_id, p.trashed_at IS NOT NULL
             FROM pages p JOIN up ON p.id = up.parent_id
         )
         SELECT true AS hidden FROM up WHERE trashed LIMIT 1",
    )
    .bind(id.0)
    .fetch_optional(&mut *conn)
    .await?;
    Ok(row.is_some_and(|row| row.get("hidden")))
}

/// The parent the page hangs from, none when it stands at the top. A page the table never saw answers
/// none too; the caller that must know it exists has already read it.
async fn parent_of(conn: &mut PgConnection, id: PageId) -> erris::Result<Option<PageId>> {
    let row = sqlx::query("SELECT parent_id FROM pages WHERE id = $1").bind(id.0).fetch_optional(&mut *conn).await?;
    let parent = row.and_then(|row| row.get::<Option<uuid::Uuid>, _>("parent_id")).map(PageId);
    Ok(parent)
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
        template: row.get("template"),
        template_of: row.get::<Option<uuid::Uuid>, _>("template_of").map(PageId),
        database: row.get("database"),
        created_by: UserId(row.get("created_by")),
        created_by_name: row.get("created_by_name"),
        created_at_ms: row.get("created_at_ms"),
        edited_at_ms: row.get("edited_at_ms"),
        edited_by: UserId(row.get("edited_by")),
        edited_by_name: row.get("edited_by_name"),
    }
}
