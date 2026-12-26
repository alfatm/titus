//! The tree's half of a page's copy (D-030): the pages to copy, read without the lock, and the copies' rows,
//! inserted under it inside the caller's transaction — beside the original, as a template at the top level, as a page
//! made from a template, or under a page a template's content is written into.

use crate::{Error, databases, ensure_standing, key_between, lock_tree, parent_of, position_for};
use erris::prelude::*;
use model::id::{PageId, UserId};
use sqlx::{PgConnection, PgPool};
use std::collections::HashSet;

/// A page of the subtree being copied, as the tree holds it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Original {
    pub id: PageId,
    pub parent_id: Option<PageId>,
    /// Its key among its siblings.
    pub position: String,
    /// It is a database (D-052): its copy is one too.
    pub database: bool,
}

/// A copy to insert below the top copy.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CopyBelow {
    /// The copy's new id.
    pub id: PageId,
    /// The copy of its original's parent: the top copy, or another copy inserted before it.
    pub parent: PageId,
    /// Its original's key: the copies keep their originals' order.
    pub position: String,
    /// Its original is a database (D-052): the copy is one too.
    pub database: bool,
}

/// The page `id` and every page under it that stands, excluding trash and everything hidden under it.
/// Ordered by depth, parent, then position: every parent comes before its children.
/// Refuses [`crate::Error::NotFound`] for no page and [`crate::Error::Trashed`] for a hidden page.
/// Reads without the tree lock, with the standing check and walk sharing one snapshot.
pub async fn standing_subtree(pool: &PgPool, id: PageId) -> erris::Result<Vec<Original>> {
    let mut tx = pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY").execute(&mut *tx).await?;
    ensure_standing(&mut tx, id).await?;
    let rows: Vec<(uuid::Uuid, Option<uuid::Uuid>, String, bool)> = sqlx::query_as(
        "WITH RECURSIVE subtree AS (
             SELECT id, parent_id, position, database, 0 AS depth FROM pages WHERE id = $1 AND trashed_at IS NULL
             UNION ALL
             SELECT p.id, p.parent_id, p.position, p.database, s.depth + 1
             FROM pages p JOIN subtree s ON p.parent_id = s.id WHERE p.trashed_at IS NULL
         )
         SELECT id, parent_id, position, database FROM subtree ORDER BY depth, parent_id NULLS FIRST, position",
    )
    .bind(id.0)
    .fetch_all(&mut *tx)
    .await?;
    let starts_at_id = rows.first().is_some_and(|row| row.0 == id.0);
    if !starts_at_id {
        return Err(Error::Trashed(id).into());
    }
    tx.commit().await?;
    Ok(rows
        .into_iter()
        .map(|(id, parent, position, database)| {
            Original { id: PageId(id), parent_id: parent.map(PageId), position, database }
        })
        .collect())
}

/// Where the top copy of [`place_copies`] stands, and whether it is a template.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TopAt {
    /// Immediately after the original under its current parent, counting trashed siblings: *Duplicate* (D-030). A
    /// template's copy is a template too, standing where templates stand.
    Beside,
    /// Last among the pages of the top level, the trashed counted, as a template.
    Template,
    /// Under `parent`, which must stand, after the sibling `after`, as [`crate::create`] places a page: an ordinary
    /// page made from a template. The original must be a template, or it is [`Error::NotFound`].
    FromTemplate { parent: Option<PageId>, after: Option<PageId> },
}

/// As the first operation in the caller's transaction, locks the tree and refuses unless `original`
/// stands. Inserts `root` where `top` says, then inserts `below` in order. Every row is untitled and created by `by`,
/// as [`crate::create`] makes one, and none but `root` is a template. A copy keeps its original's mark of a database
/// (D-052), the top one read from `original` under the lock. A top copy landing under a database that already holds
/// `rows_max` rows is [`Error::Full`]; those below land under copies, never under a database of the tree.
/// A copy whose parent is not `root` or a copy placed before it is refused, before anything is inserted: a copy never
/// lands under a page of the tree that is not its own set's.
/// Nothing commits here: the caller's commit or rollback makes all rows stand or leaves none.
pub async fn place_copies(
    conn: &mut PgConnection,
    by: UserId,
    original: PageId,
    root: PageId,
    top: TopAt,
    below: &[CopyBelow],
    rows_max: usize,
) -> erris::Result<()> {
    ensure_parents_placed(root, below)?;
    lock_tree(conn).await?;
    ensure_standing(conn, original).await?;
    let (parent, position, template) = match top {
        TopAt::Beside => {
            let parent = parent_of(conn, original).await?;
            let position = position_for(conn, parent, Some(original), root).await?;
            let template = is_template(conn, original).await?;
            (parent, position, template)
        }
        TopAt::Template => {
            let position = last_position_after(conn, None).await?;
            (None, position, true)
        }
        TopAt::FromTemplate { parent, after } => {
            let template = is_template(conn, original).await?;
            if !template {
                return Err(Error::NotFound(original).into());
            }
            if let Some(parent_id) = parent {
                ensure_standing(conn, parent_id).await?;
            }
            let position = position_for(conn, parent, after, root).await?;
            (parent, position, false)
        }
    };
    databases::ensure_room(conn, parent, 1, rows_max).await?;
    let database = is_database(conn, original).await?;
    insert_copy(conn, by, root, parent, &position, Mark { template, database }).await?;
    for copy in below {
        let mark = Mark { template: false, database: copy.database };
        insert_copy(conn, by, copy.id, Some(copy.parent), &copy.position, mark).await?;
    }
    databases::number_rows(conn, parent, &[root]).await?;
    number_copies(conn, database.then_some(root), below).await
}

/// As the first operation in the caller's transaction, locks the tree and refuses unless `page` stands, then inserts
/// `below` in order: a copy whose parent is `page` stands after the pages already under it, the trashed counted, in the
/// order `below` lists them; every other keeps its original's key under its own copied parent. Every row is untitled,
/// created by `by` and no template, and keeps its original's mark of a database. `page` itself is never a database:
/// nothing is written into one. A copy whose parent is not `page` or a copy placed before it is refused, before
/// anything is inserted. Nothing commits here.
pub async fn place_below(conn: &mut PgConnection, by: UserId, page: PageId, below: &[CopyBelow]) -> erris::Result<()> {
    ensure_parents_placed(page, below)?;
    lock_tree(conn).await?;
    ensure_standing(conn, page).await?;
    let mut last = last_position_after(conn, Some(page)).await?;
    for copy in below {
        let mark = Mark { template: false, database: copy.database };
        if copy.parent == page {
            insert_copy(conn, by, copy.id, Some(page), &last, mark).await?;
            last = key_between(Some(&last), None)?;
        } else {
            insert_copy(conn, by, copy.id, Some(copy.parent), &copy.position, mark).await?;
        }
    }
    number_copies(conn, None, below).await
}

/// Numbers the rows of every database among the copies (D-058): `root`, when it is one, and each copy of `below` that
/// is one. A copied database's rows are numbered anew from 1, in the order `below` lists them, which is their
/// originals' order.
async fn number_copies(conn: &mut PgConnection, root: Option<PageId>, below: &[CopyBelow]) -> erris::Result<()> {
    let marked: HashSet<PageId> =
        root.into_iter().chain(below.iter().filter(|copy| copy.database).map(|copy| copy.id)).collect();
    let mut rows: Vec<(PageId, Vec<PageId>)> = Vec::new();
    for copy in below.iter().filter(|copy| marked.contains(&copy.parent)) {
        let held = rows.iter_mut().find(|(database, _)| *database == copy.parent);
        match held {
            Some((_, ids)) => ids.push(copy.id),
            None => rows.push((copy.parent, vec![copy.id])),
        }
    }
    for (database, ids) in rows {
        databases::number_rows(conn, Some(database), &ids).await?;
    }
    Ok(())
}

/// Refuses, naming it, a copy of `below` whose parent is neither `root` nor a copy listed before it.
fn ensure_parents_placed(root: PageId, below: &[CopyBelow]) -> erris::Result<()> {
    let mut placed: HashSet<PageId> = HashSet::from([root]);
    for copy in below {
        if !placed.contains(&copy.parent) {
            let (id, parent) = (copy.id, copy.parent);
            return Err(erris::report!("copy {id} names {parent} as its parent, which is no copy placed before it"));
        }
        placed.insert(copy.id);
    }
    Ok(())
}

/// Whether the page `id` carries the template's mark; a page the table never saw carries none.
async fn is_template(conn: &mut PgConnection, id: PageId) -> erris::Result<bool> {
    let template: Option<bool> =
        sqlx::query_scalar("SELECT template FROM pages WHERE id = $1").bind(id.0).fetch_optional(&mut *conn).await?;
    Ok(template.unwrap_or(false))
}

/// Whether the page `id` carries the mark of a database; a page the table never saw carries none.
async fn is_database(conn: &mut PgConnection, id: PageId) -> erris::Result<bool> {
    let database: Option<bool> =
        sqlx::query_scalar("SELECT database FROM pages WHERE id = $1").bind(id.0).fetch_optional(&mut *conn).await?;
    Ok(database.unwrap_or(false))
}

/// The marks a copy's row carries.
#[derive(Debug, Clone, Copy)]
struct Mark {
    template: bool,
    database: bool,
}

/// A key after the last child of `parent` (none: the top level), the trashed counted, for they keep their seats; the
/// first key when the row is empty.
async fn last_position_after(conn: &mut PgConnection, parent: Option<PageId>) -> erris::Result<String> {
    let last: Option<String> = sqlx::query_scalar(
        "SELECT position FROM pages
         WHERE (($1::uuid IS NULL AND parent_id IS NULL) OR parent_id = $1)
         ORDER BY position DESC LIMIT 1",
    )
    .bind(parent.map(|parent_id| parent_id.0))
    .fetch_optional(&mut *conn)
    .await?;
    key_between(last.as_deref(), None)
}

async fn insert_copy(
    conn: &mut PgConnection,
    by: UserId,
    id: PageId,
    parent: Option<PageId>,
    position: &str,
    mark: Mark,
) -> erris::Result<()> {
    sqlx::query(
        "INSERT INTO pages (id, parent_id, position, title, created_by, template, database)
         VALUES ($1, $2, $3, '', $4, $5, $6)",
    )
    .bind(id.0)
    .bind(parent.map(|parent_id| parent_id.0))
    .bind(position)
    .bind(by.0)
    .bind(mark.template)
    .bind(mark.database)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// As the first operation in the caller's transaction, locks the tree and inserts the empty template `id`, created by
/// `by`, untitled, last among the pages of the top level, the trashed counted. Nothing commits here.
pub async fn place_template(conn: &mut PgConnection, by: UserId, id: PageId) -> erris::Result<()> {
    lock_tree(conn).await?;
    let position = last_position_after(conn, None).await?;
    insert_copy(conn, by, id, None, &position, Mark { template: true, database: false }).await
}

/// Sends the copies `ids` to the trash, marked by `by`, in one transaction under the tree lock: copies made for a
/// write into a page that was then refused. One already in the trash keeps its mark; one the table never saw is passed
/// over. Nothing is deleted.
pub async fn trash_copies(pool: &PgPool, by: UserId, ids: &[PageId]) -> erris::Result<()> {
    let uuids: Vec<uuid::Uuid> = ids.iter().map(|id| id.0).collect();
    let mut tx = pool.begin().await?;
    lock_tree(&mut tx).await?;
    sqlx::query(
        "UPDATE pages SET trashed_at = clock_timestamp(), trashed_by = $2 WHERE id = ANY($1) AND trashed_at IS NULL",
    )
    .bind(uuids)
    .bind(by.0)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(())
}
