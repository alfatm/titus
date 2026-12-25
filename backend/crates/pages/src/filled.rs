//! The tree's half of a page made with its content: its row, under the id its caller drew, inserted under the tree
//! lock inside the caller's transaction, which stores the page's first edit beside it.

use crate::{Error, Standing, ensure_standing, lock_tree, position_for, standing_on};
use erris::prelude::*;
use model::id::{PageId, UserId};
use sqlx::PgConnection;

/// What the tree did with the id drawn.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Placed {
    /// The row is inserted: the caller stores the first edit and commits.
    Made,
    /// A page the caller made already stands under the id: nothing is inserted, and the caller answers it as it is.
    Standing,
}

/// As the first operation in the caller's transaction, locks the tree and reads the id `id`. A page already under it
/// that `by` made and that stands is [`Placed::Standing`]; one of theirs in the trash, or under a page there, is
/// [`Error::Trashed`]; one another member made, in the trash or not, is [`Error::Taken`]. A fresh id gets its row
/// as [`crate::create`] makes one: under `parent`, which must stand, after the sibling `after`, untitled, created by
/// `by`. The read and the insert share the lock, so two requests drawing one id make one page. Nothing commits here.
pub async fn place_drawn(
    conn: &mut PgConnection,
    by: UserId,
    id: PageId,
    parent: Option<PageId>,
    after: Option<PageId>,
) -> erris::Result<Placed> {
    lock_tree(conn).await?;
    let maker: Option<uuid::Uuid> =
        sqlx::query_scalar("SELECT created_by FROM pages WHERE id = $1").bind(id.0).fetch_optional(&mut *conn).await?;
    if let Some(maker) = maker {
        if maker != by.0 {
            return Err(Error::Taken(id).into());
        }
        let standing = standing_on(conn, id).await?;
        return match standing {
            Standing::Open => Ok(Placed::Standing),
            Standing::Trashed => Err(Error::Trashed(id).into()),
            Standing::Missing => Err(erris::report!("page {id}: the row just read does not answer to its id")),
        };
    }
    if let Some(parent_id) = parent {
        ensure_standing(conn, parent_id).await?;
    }
    let position = position_for(conn, parent, after, id).await?;
    sqlx::query("INSERT INTO pages (id, parent_id, position, title, created_by) VALUES ($1, $2, $3, '', $4)")
        .bind(id.0)
        .bind(parent.map(|parent_id| parent_id.0))
        .bind(&position)
        .bind(by.0)
        .execute(&mut *conn)
        .await?;
    Ok(Placed::Made)
}
