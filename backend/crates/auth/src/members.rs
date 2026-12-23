//! The read-only list of everyone who has signed in (D-029).

use crate::Member;
use erris::prelude::*;
use model::id::UserId;
use sqlx::{PgPool, Row as _};

/// Every member as last refreshed by sign-in, ordered by folded name and then id.
pub async fn list(pool: &PgPool) -> erris::Result<Vec<Member>> {
    let rows =
        sqlx::query("SELECT id, name, email, picture_url FROM users ORDER BY lower(name), id").fetch_all(pool).await?;
    Ok(rows
        .into_iter()
        .map(|row| {
            Member {
                id: UserId(row.get::<uuid::Uuid, _>("id")),
                name: row.get("name"),
                email: row.get("email"),
                picture_url: row.get("picture_url"),
            }
        })
        .collect())
}
