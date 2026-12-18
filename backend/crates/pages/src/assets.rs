//! Uploaded files' rows (D-025): what each asset is served as and how big it is. The bytes are the S3 store's;
//! `svc::asset_store` writes them before it calls [`record`].

use erris::prelude::*;
use model::id::UserId;
use sqlx::{PgPool, Row as _};

/// One asset's row.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AssetRow {
    /// The BLAKE3 hash of the bytes, 64 lowercase hex digits.
    pub id: String,
    pub size: i64,
    /// What the server serves the bytes as.
    pub media_type: String,
}

/// Note asset `row`, uploaded by `member`, and answer the row that stands afterwards: a row already standing for
/// the id is kept as it is (the first upload's type and author win), and is what is answered.
pub async fn record(pool: &PgPool, row: &AssetRow, member: UserId) -> erris::Result<AssetRow> {
    sqlx::query(
        "INSERT INTO assets (id, size, media_type, created_by) VALUES ($1, $2, $3, $4)
         ON CONFLICT (id) DO NOTHING",
    )
    .bind(&row.id)
    .bind(row.size)
    .bind(&row.media_type)
    .bind(member.0)
    .execute(pool)
    .await?;
    // The row never changes once written, so two statements need no transaction: the select answers whichever
    // insert — this one's or an earlier upload's — stands.
    let standing =
        sqlx::query("SELECT id, size, media_type FROM assets WHERE id = $1").bind(&row.id).fetch_one(pool).await?;
    Ok(AssetRow { id: standing.get("id"), size: standing.get("size"), media_type: standing.get("media_type") })
}

/// Asset `id`'s row; `None` when no row names it.
pub async fn find(pool: &PgPool, id: &str) -> erris::Result<Option<AssetRow>> {
    let standing =
        sqlx::query("SELECT id, size, media_type FROM assets WHERE id = $1").bind(id).fetch_optional(pool).await?;
    Ok(standing.map(|row| AssetRow { id: row.get("id"), size: row.get("size"), media_type: row.get("media_type") }))
}
