//! [`PgJournal::name_version`] against a real PostgreSQL: naming a version closes it, any edit inside names
//! its whole version, a rename takes the new namer, a clear empties the name but leaves the version closed,
//! and numbers the history lacks name nothing. Every test takes a database of its own from `testkit` and
//! inserts the `users` rows it names with; they carry `#[ignore = "database"]` and run under `just test-db`.

use crate::test_store::TestStore;
use crate::{PgJournal, SealLimits};
use erris::be;
use erris::prelude::*;
use model::id::{PageId, UserId};
use model::journal::{EditMeta, Journal};
use sqlx::PgPool;
use std::sync::Arc;
use testkit::Database;

/// A member to author and name with: every test inserts its own `users` row, because `versions` and the
/// name's namer demand one.
async fn member(pool: &PgPool, name: &str) -> erris::Result<UserId> {
    let author = UserId::generate();
    sqlx::query("INSERT INTO users (id, oidc_issuer, oidc_subject, name) VALUES ($1, $2, $3, $4)")
        .bind(author.0)
        .bind("http://issuer.test")
        .bind(format!("subject-{author}"))
        .bind(name)
        .execute(pool)
        .await?;
    Ok(author)
}

/// A payload of `len` bytes, distinct for distinct seeds.
fn blob(seed: u8, len: usize) -> Vec<u8> {
    (0..len).map(|i| seed.saturating_add(i as u8)).collect()
}

/// A journal on this pool, sealing into this store.
fn journal(pool: &PgPool, store: Arc<TestStore>, limits: SealLimits) -> Arc<PgJournal<TestStore>> {
    Arc::new(PgJournal::new(pool.clone(), store, limits))
}

/// The page's `versions` rows, oldest first, as `(first_seq, last_seq)` with the name's three columns: the
/// name, its namer and its time, each as a plain null test.
async fn rows(pool: &PgPool, page: PageId) -> erris::Result<Vec<(i64, i64, bool, bool, bool)>> {
    let rows: Vec<(i64, i64, bool, bool, bool)> = sqlx::query_as(
        "SELECT first_seq, last_seq, name IS NULL, named_by IS NULL, named_at IS NULL \
         FROM versions WHERE page_id = $1 ORDER BY first_seq",
    )
    .bind(page.0)
    .fetch_all(pool)
    .await?;
    Ok(rows)
}

/// The name the journal answers: its text and the member who gave it, refused when the version is not named.
fn check_named(version: &crate::Version, text: &str, by: UserId) -> erris::Result<()> {
    let named = be::some!(version.name.as_ref(), "the version answers its name")?;
    be::eq!(named.text, text, "the name is the one the member gave")?;
    be::eq!(named.by.id, by, "the namer is the member who gave it")?;
    Ok(())
}

/// Naming the newest version closes it: one edit named "Draft" answers the version with that name and that
/// namer, and an edit appended right away opens a second version instead of extending the named one.
///
/// Mutation this catches: `closed` not set.
#[tokio::test]
#[ignore = "database"]
async fn naming_the_newest_version_closes_it() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ada = member(pool, "Ada").await?;
    let journal = journal(pool, Arc::new(TestStore::new()), SealLimits::default());
    let page = PageId::generate();
    be::ok!(journal.append(page, ada, &blob(1, 4), EditMeta::default()).await, "an append answers")?;

    let named = be::ok!(journal.name_version(page, 1, Some("Draft"), ada).await, "the name answers")?;
    let named = be::some!(named, "the history holds edit 1")?;
    be::eq!(named.last_seq, 1, "the answer is the version holding the edit")?;
    check_named(&named, "Draft", ada)?;

    be::ok!(journal.append(page, ada, &blob(2, 4), EditMeta::default()).await, "the next edit answers")?;
    let rows = rows(pool, page).await?;
    be::eq!(rows.len(), 2, "a name closes the version: the next edit opens a new one")?;
    Ok(())
}

/// Any edit inside a version names the whole version: three edits in one run (1-3), the middle one named,
/// and the answer carries the run's last edit, 3 — not the edit that was passed.
///
/// Mutation this catches: `last_seq = $2` instead of the range.
#[tokio::test]
#[ignore = "database"]
async fn any_edit_inside_names_its_version() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ada = member(pool, "Ada").await?;
    let journal = journal(pool, Arc::new(TestStore::new()), SealLimits::default());
    let page = PageId::generate();
    for n in 1..=3u8 {
        be::ok!(journal.append(page, ada, &blob(n, 4), EditMeta::default()).await, "an append answers")?;
    }

    let named = be::ok!(journal.name_version(page, 2, Some("Mid"), ada).await, "the middle edit answers")?;
    let named = be::some!(named, "the history holds edit 2")?;
    be::eq!(named.first_seq, 1, "the version named is the whole run")?;
    be::eq!(named.last_seq, 3, "and it ends at its own last edit, not the one named")?;
    check_named(&named, "Mid", ada)?;
    Ok(())
}

/// Clearing a name keeps the version closed: after a name and a clear the version answers no name and its
/// row carries no namer and no time, and the next edit opens a new version all the same.
///
/// Mutation this catches: `closed = $3 IS NOT NULL` (a clear reopening the version).
#[tokio::test]
#[ignore = "database"]
async fn clearing_a_name_keeps_the_version_closed() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ada = member(pool, "Ada").await?;
    let journal = journal(pool, Arc::new(TestStore::new()), SealLimits::default());
    let page = PageId::generate();
    be::ok!(journal.append(page, ada, &blob(1, 4), EditMeta::default()).await, "an append answers")?;
    let named = be::some!(
        be::ok!(journal.name_version(page, 1, Some("Draft"), ada).await, "the name answers")?,
        "the history holds edit 1"
    )?;
    check_named(&named, "Draft", ada)?;

    let cleared = be::some!(
        be::ok!(journal.name_version(page, 1, None, ada).await, "the clear answers")?,
        "the history holds edit 1"
    )?;
    be::eq!(cleared.name, None, "the version answers no name")?;
    let cleared_rows = rows(pool, page).await?;
    let row = be::some!(cleared_rows.first(), "the version row stands")?;
    be::eq!((row.2, row.3, row.4), (true, true, true), "the row holds no name, no namer and no time")?;

    be::ok!(journal.append(page, ada, &blob(2, 4), EditMeta::default()).await, "the next edit answers")?;
    let rows = rows(pool, page).await?;
    be::eq!(rows.len(), 2, "a clear leaves the version closed: the next edit opens a new one")?;
    Ok(())
}

/// A rename is the same call with another name and another hand: named by one member and renamed by a
/// second, the version answers the new name and the second member as its namer.
///
/// Mutation this catches: `named_by` kept from the first name.
#[tokio::test]
#[ignore = "database"]
async fn a_rename_takes_the_new_namer() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ada = member(pool, "Ada").await?;
    let bo = member(pool, "Bo").await?;
    let journal = journal(pool, Arc::new(TestStore::new()), SealLimits::default());
    let page = PageId::generate();
    be::ok!(journal.append(page, ada, &blob(1, 4), EditMeta::default()).await, "an append answers")?;
    let named = be::some!(
        be::ok!(journal.name_version(page, 1, Some("First"), ada).await, "the first name answers")?,
        "the history holds edit 1"
    )?;
    check_named(&named, "First", ada)?;

    let renamed = be::some!(
        be::ok!(journal.name_version(page, 1, Some("Second"), bo).await, "the rename answers")?,
        "the history holds edit 1"
    )?;
    check_named(&renamed, "Second", bo)?;
    be::eq!(renamed.name.map(|given| given.by.name), Some("Bo".to_owned()), "the namer is answered by name")?;
    Ok(())
}

/// An edit number the history does not hold names nothing and changes nothing: `seq` 0 and 99 on a page of
/// one edit both answer `Ok(None)`, and the one version row stands with no name on it.
///
/// Mutation this catches: the `None` read as an error, or the bounds dropped.
#[tokio::test]
#[ignore = "database"]
async fn numbers_the_history_lacks_name_nothing() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ada = member(pool, "Ada").await?;
    let journal = journal(pool, Arc::new(TestStore::new()), SealLimits::default());
    let page = PageId::generate();
    be::ok!(journal.append(page, ada, &blob(1, 4), EditMeta::default()).await, "an append answers")?;

    let below = be::ok!(journal.name_version(page, 0, Some("Nope"), ada).await, "the number below 1 answers")?;
    be::eq!(below, None, "edit 0 is no edit of the history")?;
    let past = be::ok!(journal.name_version(page, 99, Some("Nope"), ada).await, "the number past the head answers")?;
    be::eq!(past, None, "edit 99 is no edit of the history")?;

    let rows = rows(pool, page).await?;
    be::eq!(rows.len(), 1, "the one version still stands")?;
    let row = be::some!(rows.first(), "its row stands")?;
    be::eq!((row.2, row.3, row.4), (true, true, true), "and no row carries a name")?;
    Ok(())
}
