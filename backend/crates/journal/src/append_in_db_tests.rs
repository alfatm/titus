//! Caller-owned journal transactions against PostgreSQL.

use crate::test_store::TestStore;
use crate::{PgJournal, SealLimits, append_in};
use erris::prelude::*;
use model::id::{PageId, UserId};
use model::journal::{EditMeta, Journal};
use sqlx::PgPool;
use std::sync::Arc;
use testkit::Database;

async fn member(pool: &PgPool) -> erris::Result<UserId> {
    let author = UserId::generate();
    sqlx::query("INSERT INTO users (id, oidc_issuer, oidc_subject, name) VALUES ($1, $2, $3, $4)")
        .bind(author.0)
        .bind("http://issuer.test")
        .bind(format!("subject-{author}"))
        .bind("A member")
        .execute(pool)
        .await?;
    Ok(author)
}

async fn page_row(pool: &PgPool, author: UserId, page: PageId, title: &str) -> erris::Result<()> {
    sqlx::query("INSERT INTO pages (id, position, title, created_by) VALUES ($1, $2, $3, $4)")
        .bind(page.0)
        .bind("a0")
        .bind(title)
        .bind(author.0)
        .execute(pool)
        .await?;
    Ok(())
}

async fn tree_title(pool: &PgPool, page: PageId) -> erris::Result<Option<String>> {
    let title = sqlx::query_scalar("SELECT title FROM pages WHERE id = $1").bind(page.0).fetch_optional(pool).await?;
    Ok(title)
}

// Mutation caught: committing independently, or writing the version or title outside the caller's transaction.
#[tokio::test]
#[ignore = "database"]
async fn an_edit_in_the_callers_transaction_stands_only_with_its_commit() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let page = PageId::generate();
    page_row(pool, author, page, "").await?;
    let journal = PgJournal::new(pool.clone(), Arc::new(TestStore::new()), SealLimits::default());
    let meta = || EditMeta { title: Some("Copy"), ..EditMeta::default() };

    let mut tx = pool.begin().await?;
    append_in(&mut tx, page, author, b"one", meta()).await?;
    tx.rollback().await?;
    assert!(journal.load(page).await?.is_empty());
    let head: Option<i64> = sqlx::query_scalar("SELECT last_seq FROM page_heads WHERE page_id = $1")
        .bind(page.0)
        .fetch_optional(pool)
        .await?;
    assert_eq!(head, None);
    assert!(journal.versions(page, None, 10).await?.is_empty());
    assert_eq!(tree_title(pool, page).await?.as_deref(), Some(""));

    let mut tx = pool.begin().await?;
    append_in(&mut tx, page, author, b"one", meta()).await?;
    tx.commit().await?;
    assert_eq!(journal.load(page).await?, vec![b"one".to_vec()]);
    let versions = journal.versions(page, None, 10).await?;
    assert_eq!(versions.len(), 1);
    let version = versions.first().ok_or_report("the committed version exists")?;
    assert_eq!((version.first_seq, version.last_seq), (1, 1));
    assert_eq!(version.authors.iter().map(|author| author.id).collect::<Vec<_>>(), vec![author]);
    assert_eq!(tree_title(pool, page).await?.as_deref(), Some("Copy"));
    Ok(())
}

// Mutation caught: append does not commit, or uses different numbering from append_in.
#[tokio::test]
#[ignore = "database"]
async fn append_runs_the_same_statements_in_its_own_transaction() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let page = PageId::generate();
    page_row(pool, author, page, "").await?;
    let journal = PgJournal::new(pool.clone(), Arc::new(TestStore::new()), SealLimits::default());
    journal.append(page, author, b"one", EditMeta::default()).await?;
    journal.append(page, author, b"two", EditMeta::default()).await?;
    assert_eq!(journal.load(page).await?, vec![b"one".to_vec(), b"two".to_vec()]);
    let head: i64 =
        sqlx::query_scalar("SELECT last_seq FROM page_heads WHERE page_id = $1").bind(page.0).fetch_one(pool).await?;
    assert_eq!(head, 2);
    let versions = journal.versions(page, None, 10).await?;
    assert_eq!(versions.len(), 1);
    let version = versions.first().ok_or_report("the version exists")?;
    assert_eq!((version.first_seq, version.last_seq), (1, 2));
    Ok(())
}
