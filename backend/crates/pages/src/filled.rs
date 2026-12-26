//! The tree's half of a page made with its content: its row, under the id its caller drew, inserted under the tree
//! lock inside the caller's transaction, which stores the page's first edit beside it. A database is made so too
//! (D-052), its mark set with its row.

use crate::{Error, Standing, databases, ensure_standing, lock_tree, position_for, standing_on};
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

/// What kind of page [`place_drawn`] makes, and how many rows a database it lands in may hold.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Drawn {
    /// The page is a database (D-052): the mark is set with its row and never changed.
    pub database: bool,
    /// The most rows a database `parent` may hold with this page among them ([`databases::ROWS_MAX`]).
    pub rows_max: usize,
}

impl Drawn {
    /// An ordinary page, held to [`databases::ROWS_MAX`].
    pub const PAGE: Drawn = Drawn { database: false, rows_max: databases::ROWS_MAX };
    /// A database, held to [`databases::ROWS_MAX`].
    pub const DATABASE: Drawn = Drawn { database: true, rows_max: databases::ROWS_MAX };
}

/// As the first operation in the caller's transaction, locks the tree and reads the id `id`. A page already under it
/// that `by` made, of the kind `drawn` names, and that stands is [`Placed::Standing`]; one of theirs in the trash, or
/// under a page there, is [`Error::Trashed`]; one of theirs of the other kind is [`Error::Elsewhere`]; one another
/// member made, in the trash or not, is [`Error::Taken`]. A fresh id gets its row as [`crate::create`] makes one: under
/// `parent`, which must stand and, when it is a database, have room for one more row; after the sibling `after`,
/// untitled, created by `by`, marked a database when `drawn` says so. The read and the insert share the lock, so two
/// requests drawing one id make one page. Nothing commits here.
pub async fn place_drawn(
    conn: &mut PgConnection,
    by: UserId,
    id: PageId,
    parent: Option<PageId>,
    after: Option<PageId>,
    drawn: Drawn,
) -> erris::Result<Placed> {
    lock_tree(conn).await?;
    let held: Option<(uuid::Uuid, bool)> = sqlx::query_as("SELECT created_by, database FROM pages WHERE id = $1")
        .bind(id.0)
        .fetch_optional(&mut *conn)
        .await?;
    if let Some((maker, database)) = held {
        if maker != by.0 {
            return Err(Error::Taken(id).into());
        }
        if database != drawn.database {
            return Err(Error::Elsewhere(id).into());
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
    databases::ensure_room(conn, parent, 1, drawn.rows_max).await?;
    let position = position_for(conn, parent, after, id).await?;
    sqlx::query(
        "INSERT INTO pages (id, parent_id, position, title, created_by, database) VALUES ($1, $2, $3, '', $4, $5)",
    )
    .bind(id.0)
    .bind(parent.map(|parent_id| parent_id.0))
    .bind(&position)
    .bind(by.0)
    .bind(drawn.database)
    .execute(&mut *conn)
    .await?;
    databases::number_rows(conn, parent, &[id]).await?;
    Ok(Placed::Made)
}
