//! The tree's half of a page's copy (D-030): the pages to copy, read without the lock, and the copies' rows,
//! inserted under it inside the caller's transaction.

use crate::{Error, ensure_standing, lock_tree, parent_of, position_for};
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
}

/// The page `id` and every page under it that stands, excluding trash and everything hidden under it.
/// Ordered by depth, parent, then position: every parent comes before its children.
/// Refuses [`crate::Error::NotFound`] for no page and [`crate::Error::Trashed`] for a hidden page.
/// Reads without the tree lock, with the standing check and walk sharing one snapshot.
pub async fn standing_subtree(pool: &PgPool, id: PageId) -> erris::Result<Vec<Original>> {
    let mut tx = pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY").execute(&mut *tx).await?;
    ensure_standing(&mut tx, id).await?;
    let rows: Vec<(uuid::Uuid, Option<uuid::Uuid>, String)> = sqlx::query_as(
        "WITH RECURSIVE subtree AS (
             SELECT id, parent_id, position, 0 AS depth FROM pages WHERE id = $1 AND trashed_at IS NULL
             UNION ALL
             SELECT p.id, p.parent_id, p.position, s.depth + 1
             FROM pages p JOIN subtree s ON p.parent_id = s.id WHERE p.trashed_at IS NULL
         )
         SELECT id, parent_id, position FROM subtree ORDER BY depth, parent_id NULLS FIRST, position",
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
        .map(|(id, parent, position)| Original { id: PageId(id), parent_id: parent.map(PageId), position })
        .collect())
}

/// As the first operation in the caller's transaction, locks the tree and refuses unless `original`
/// stands. Inserts `root` immediately after it under its current parent, counting trashed siblings, then
/// inserts `below` in order. Every row is untitled and created by `by`, as [`crate::create`] makes one.
/// A copy whose parent is not `root` or a copy placed before it is refused, before anything is inserted: a copy never
/// lands under a page of the tree that is not its own set's.
/// Nothing commits here: the caller's commit or rollback makes all rows stand or leaves none.
pub async fn place_copies(
    conn: &mut PgConnection,
    by: UserId,
    original: PageId,
    root: PageId,
    below: &[CopyBelow],
) -> erris::Result<()> {
    let mut placed: HashSet<PageId> = HashSet::from([root]);
    for copy in below {
        if !placed.contains(&copy.parent) {
            let (id, parent) = (copy.id, copy.parent);
            return Err(erris::report!("copy {id} names {parent} as its parent, which is no copy placed before it"));
        }
        placed.insert(copy.id);
    }
    lock_tree(conn).await?;
    ensure_standing(conn, original).await?;
    let parent = parent_of(conn, original).await?;
    let position = position_for(conn, parent, Some(original), root).await?;
    insert_copy(conn, by, root, parent, &position).await?;
    for copy in below {
        insert_copy(conn, by, copy.id, Some(copy.parent), &copy.position).await?;
    }
    Ok(())
}

async fn insert_copy(
    conn: &mut PgConnection,
    by: UserId,
    id: PageId,
    parent: Option<PageId>,
    position: &str,
) -> erris::Result<()> {
    sqlx::query("INSERT INTO pages (id, parent_id, position, title, created_by) VALUES ($1, $2, $3, '', $4)")
        .bind(id.0)
        .bind(parent.map(|parent_id| parent_id.0))
        .bind(position)
        .bind(by.0)
        .execute(&mut *conn)
        .await?;
    Ok(())
}
