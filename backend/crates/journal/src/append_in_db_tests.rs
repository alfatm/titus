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

/// The copy of a page's values as the table holds it, as text.
async fn row_values(pool: &PgPool, page: PageId) -> erris::Result<Option<String>> {
    let values = sqlx::query_scalar("SELECT \"values\"::text FROM row_values WHERE page_id = $1")
        .bind(page.0)
        .fetch_optional(pool)
        .await?;
    Ok(values)
}

// Mutation caught: the values' copy not written with the edit, written outside its transaction, left behind when the
// last value goes (`Some(None)` ignored), touched by an edit that changed none, or refused for a page the tree does not
// hold.
#[tokio::test]
#[ignore = "database"]
async fn the_copy_of_the_values_is_written_with_the_edit_and_gone_with_the_last_value() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let page = PageId::generate();
    page_row(pool, author, page, "").await?;
    let journal = PgJournal::new(pool.clone(), Arc::new(TestStore::new()), SealLimits::default());
    let text = model::values::Value::Text("x\u{1}y".to_owned()).to_json();
    let copy = model::values::copy([("p1", &text)]).ok_or_report("one value copies")?;

    let mut tx = pool.begin().await?;
    append_in(&mut tx, page, author, b"one", EditMeta { values: Some(Some(&copy)), ..EditMeta::default() }).await?;
    tx.rollback().await?;
    assert_eq!(row_values(pool, page).await?, None);

    journal.append(page, author, b"one", EditMeta { values: Some(Some(&copy)), ..EditMeta::default() }).await?;
    assert_eq!(row_values(pool, page).await?.as_deref(), Some(r#"{"p1": {"text": "x\u0001y"}}"#));
    journal.append(page, author, b"two", EditMeta::default()).await?;
    assert_eq!(row_values(pool, page).await?.as_deref(), Some(r#"{"p1": {"text": "x\u0001y"}}"#));
    journal.append(page, author, b"three", EditMeta { values: Some(None), ..EditMeta::default() }).await?;
    assert_eq!(row_values(pool, page).await?, None);

    // A page the tree does not hold writes no copy, and its edit is stored all the same.
    let loose = PageId::generate();
    journal.append(loose, author, b"one", EditMeta { values: Some(Some(&copy)), ..EditMeta::default() }).await?;
    assert_eq!(journal.load(loose).await?, vec![b"one".to_vec()]);
    assert_eq!(row_values(pool, loose).await?, None);
    Ok(())
}

// Mutation caught: `database_of` answering the parent whatever it is, the page itself, or a page under a row.
#[tokio::test]
#[ignore = "database"]
async fn a_row_names_its_database_and_no_other_page_does() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let journal = PgJournal::new(pool.clone(), Arc::new(TestStore::new()), SealLimits::default());
    let base = PageId::generate();
    let plain = PageId::generate();
    page_row(pool, author, base, "").await?;
    sqlx::query("UPDATE pages SET database = true, position = 'a1' WHERE id = $1").bind(base.0).execute(pool).await?;
    page_row(pool, author, plain, "").await?;
    let insert = "INSERT INTO pages (id, parent_id, position, created_by) VALUES ($1, $2, 'a0', $3)";
    let row = PageId::generate();
    let under_row = PageId::generate();
    let under_plain = PageId::generate();
    for (page, parent) in [(row, base), (under_row, row), (under_plain, plain)] {
        sqlx::query(insert).bind(page.0).bind(parent.0).bind(author.0).execute(pool).await?;
    }
    assert_eq!(journal.database_of(row).await?, Some(base));
    assert_eq!(journal.database_of(under_row).await?, None);
    assert_eq!(journal.database_of(under_plain).await?, None);
    assert_eq!(journal.database_of(base).await?, None);
    assert_eq!(journal.database_of(PageId::generate()).await?, None);
    Ok(())
}
