//! `pages::assets` against a real PostgreSQL: the write-once record — the second upload of an id answers the
//! row that stands — and the find's answer for an id no row names. They take a database of their own from
//! `testkit` and carry `#[ignore = "database"]`, running under `just test-db`.

use crate as pages;
use erris::be;
use erris::prelude::*;
use model::id::UserId;
use sqlx::PgPool;
use testkit::Database;

/// A member to upload an asset: every test inserts its own `users` rows, because the table demands one.
async fn member(pool: &PgPool, name: &str) -> erris::Result<UserId> {
    let id = UserId::generate();
    sqlx::query("INSERT INTO users (id, oidc_issuer, oidc_subject, name) VALUES ($1, $2, $3, $4)")
        .bind(id.0)
        .bind("http://issuer.test")
        .bind(format!("subject-{name}-{id}"))
        .bind(name)
        .execute(pool)
        .await?;
    Ok(id)
}

/// A valid asset id no row stands for: 64 lowercase hex digits, which the table's check accepts.
const UNUSED_ID: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

/// The second upload of an id keeps the first row: both answer it, the table holds one row, and `find` answers
/// the standing row — and nothing for a valid id no row names.
///
/// Mutation this catches: `ON CONFLICT DO UPDATE` (the second upload would rewrite the first's type and
/// author); `record` answering its input instead of the standing row (the second upload would answer octet-stream
/// and member 2 where the png row stands).
#[tokio::test]
#[ignore = "database"]
async fn a_second_record_of_an_id_keeps_the_first_row() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ana = be::ok!(member(pool, "Ana").await, "the first member")?;
    let boris = be::ok!(member(pool, "Boris").await, "the second member")?;

    let png = pages::assets::AssetRow { id: "a".repeat(64), size: 8, media_type: "image/png".to_string() };
    let first = be::ok!(pages::assets::record(pool, &png, ana).await, "the first record answers")?;
    be::eq!(&first, &png, "the first upload answers its own row")?;

    let again =
        pages::assets::AssetRow { id: png.id.clone(), size: 8, media_type: "application/octet-stream".to_string() };
    let second = be::ok!(pages::assets::record(pool, &again, boris).await, "the second record answers")?;
    be::eq!(&second, &png, "the standing row is what both answer")?;

    let count: i64 =
        sqlx::query_scalar("SELECT count(*) FROM assets WHERE id = $1").bind(&png.id).fetch_one(pool).await?;
    be::eq!(count, 1, "one row per distinct content")?;

    let found = be::ok!(pages::assets::find(pool, &png.id).await, "the find answers")?;
    be::eq!(found, Some(png), "the find answers the standing row")?;
    let found = be::ok!(pages::assets::find(pool, UNUSED_ID).await, "the find answers")?;
    be::eq!(found, None, "a valid id no row names is nothing")?;
    Ok(())
}
