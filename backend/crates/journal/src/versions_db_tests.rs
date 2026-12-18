//! [`PgJournal`]’s version index (D-019) and the copies the room sends with an edit (D-014, D-020, D-021)
//! against a real PostgreSQL: a burst is one version, a pause or the ten-minute cap opens the next, a
//! restore is a version of its own and a restore of no earlier edit refuses the whole edit, and the icon’s
//! copy stands or falls with the edit that carried it. Every test takes a database of its own from
//! `testkit` and inserts the `users` rows it authors with; they carry `#[ignore = "database"]` and run
//! under `just test-db`. Times are moved with `age`, never slept through.

use crate::test_store::TestStore;
use crate::{PgJournal, SealLimits};
use erris::be;
use erris::prelude::*;
use model::id::{PageId, UserId};
use model::journal::{EditMeta, Journal};
use sqlx::PgPool;
use std::sync::Arc;
use testkit::Database;
use uuid::Uuid;

/// A member to author edits: every test inserts its own `users` row, because `edits` demands one.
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

/// A payload of `len` bytes, distinct for distinct seeds.
fn blob(seed: u8, len: usize) -> Vec<u8> {
    (0..len).map(|i| seed.saturating_add(i as u8)).collect()
}

/// A page row for the tree, titled `title`, made by `author`: the journal writes copies into this row and
/// the tests read them back.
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

/// A journal on this pool, sealing into this store.
fn journal(pool: &PgPool, store: Arc<TestStore>, limits: SealLimits) -> Arc<PgJournal<TestStore>> {
    Arc::new(PgJournal::new(pool.clone(), store, limits))
}

/// The page’s versions, oldest first: `first_seq`, `last_seq`, the members’ ids in the order of their
/// first edit in the version, and the edit the version restored, if any.
async fn rows(pool: &PgPool, page: PageId) -> erris::Result<Vec<(i64, i64, Vec<Uuid>, Option<i64>)>> {
    let rows: Vec<(i64, i64, Vec<Uuid>, Option<i64>)> = sqlx::query_as(
        "SELECT first_seq, last_seq, authors, restored_from FROM versions WHERE page_id = $1 ORDER BY first_seq",
    )
    .bind(page.0)
    .fetch_all(pool)
    .await?;
    Ok(rows)
}

/// Ages the page’s newest version: its first edit `minutes_first` minutes ago, its last `minutes_last`
/// minutes ago. The pause and the cap read the database’s clock, so a test moves the times instead of
/// sleeping.
async fn age(pool: &PgPool, page: PageId, minutes_first: i32, minutes_last: i32) -> erris::Result<()> {
    sqlx::query(
        "UPDATE versions SET first_at = first_at - make_interval(mins => $2), \
         last_at = last_at - make_interval(mins => $3) \
         WHERE page_id = $1 AND last_seq = (SELECT max(last_seq) FROM versions WHERE page_id = $1)",
    )
    .bind(page.0)
    .bind(minutes_first)
    .bind(minutes_last)
    .execute(pool)
    .await?;
    Ok(())
}

/// An edit the page’s room made as a restore of edit `from` (D-020).
fn restore(from: i64) -> EditMeta<'static> {
    EditMeta { restored_from: Some(from), ..EditMeta::default() }
}

/// Three edits by one member in one burst are one version: `(1, 3, [m], None)`.
///
/// Mutation this catches: `EXTEND_VERSION` never matching (each edit would open a version of its own);
/// `last_seq` not advanced (the version would end at its first edit).
#[tokio::test]
#[ignore = "database"]
async fn edits_in_a_burst_are_one_version() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let journal = journal(pool, Arc::new(TestStore::new()), SealLimits::default());
    let page = PageId::generate();
    for n in 1..=3u8 {
        be::ok!(journal.append(page, author, &blob(n, 4), EditMeta::default()).await, "an append answers")?;
    }
    let versions = be::ok!(rows(pool, page).await, "asking the page’s versions")?;
    be::eq!(versions, vec![(1, 3, vec![author.0], None)], "the burst is one version of one author")?;
    Ok(())
}

/// An edit that extends a version moves its end to the edit's own time, so the next pause is measured from
/// the last edit, not from an older one: steady typing stays one version.
///
/// Mutation this catches: `last_at = e.at` dropped from `EXTEND_VERSION` (a pause would be measured from
/// the version's first edit, and steady typing would split into a new version every 2 minutes).
#[tokio::test]
#[ignore = "database"]
async fn an_extending_edit_moves_the_version_end() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let journal = journal(pool, Arc::new(TestStore::new()), SealLimits::default());
    let page = PageId::generate();
    be::ok!(journal.append(page, author, &blob(1, 4), EditMeta::default()).await, "the first append answers")?;
    be::ok!(age(pool, page, 1, 1).await, "ageing the version")?;
    be::ok!(journal.append(page, author, &blob(2, 4), EditMeta::default()).await, "the second append answers")?;
    let ends_at_edit: bool = be::ok!(
        sqlx::query_scalar(
            "SELECT v.last_at = e.at FROM versions v JOIN edits e ON e.page_id = v.page_id AND e.seq = 2 \
             WHERE v.page_id = $1 AND v.last_seq = 2",
        )
        .bind(page.0)
        .fetch_one(pool)
        .await,
        "reading the version's end"
    )?;
    be::sure!(ends_at_edit, "the version ends at the time of the edit that extended it")?;
    Ok(())
}

/// Two members editing in one burst share the one version, each named once, in the order of their first
/// edit in it: `(1, 3, [a, b], None)` for a, b, a.
///
/// Mutation this catches: an author appended twice (`array_append` without the `= ANY` guard); an author
/// change splitting the version.
#[tokio::test]
#[ignore = "database"]
async fn members_who_edit_together_share_a_version() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let a = member(pool).await?;
    let b = member(pool).await?;
    let journal = journal(pool, Arc::new(TestStore::new()), SealLimits::default());
    let page = PageId::generate();
    be::ok!(journal.append(page, a, &blob(1, 4), EditMeta::default()).await, "an append answers")?;
    be::ok!(journal.append(page, b, &blob(2, 4), EditMeta::default()).await, "an append answers")?;
    be::ok!(journal.append(page, a, &blob(3, 4), EditMeta::default()).await, "an append answers")?;
    let versions = be::ok!(rows(pool, page).await, "asking the page’s versions")?;
    be::eq!(versions, vec![(1, 3, vec![a.0, b.0], None)], "both members share the one version, each named once")?;
    Ok(())
}

/// A pause of 2 minutes or more opens a version: the edit after it stands alone. A pause of 1 minute is
/// no pause: the edit extends the same version.
///
/// Mutation this catches: the pause dropped, turned around, or left at an older length.
#[tokio::test]
#[ignore = "database"]
async fn a_pause_of_two_minutes_opens_a_version() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let journal = journal(pool, Arc::new(TestStore::new()), SealLimits::default());
    let page = PageId::generate();
    be::ok!(journal.append(page, author, &blob(1, 4), EditMeta::default()).await, "an append answers")?;
    be::ok!(age(pool, page, 3, 3).await, "aging the version")?;
    be::ok!(journal.append(page, author, &blob(2, 4), EditMeta::default()).await, "the edit after the pause answers")?;
    let versions = be::ok!(rows(pool, page).await, "asking the page’s versions")?;
    be::eq!(
        versions,
        vec![(1, 1, vec![author.0], None), (2, 2, vec![author.0], None)],
        "the pause opened a version of its own"
    )?;

    // A minute is no pause: the second edit extends the first’s version.
    let steady = PageId::generate();
    be::ok!(journal.append(steady, author, &blob(1, 4), EditMeta::default()).await, "an append answers")?;
    be::ok!(age(pool, steady, 1, 1).await, "aging the version")?;
    be::ok!(journal.append(steady, author, &blob(2, 4), EditMeta::default()).await, "the next append answers")?;
    let versions = be::ok!(rows(pool, steady).await, "asking the steady page’s versions")?;
    be::eq!(versions, vec![(1, 2, vec![author.0], None)], "a minute of pause extends the version")?;
    Ok(())
}

/// A version holds at most 10 minutes of editing: the edit 10 minutes or more after the version’s first
/// opens a version of its own, however brief the pauses were. One 9 minutes old takes the edit.
///
/// Mutation this catches: the cap dropped (an old version would swallow any later edit); the cap measured
/// from `last_at` instead of `first_at`.
#[tokio::test]
#[ignore = "database"]
async fn ten_minutes_of_editing_open_a_version() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let journal = journal(pool, Arc::new(TestStore::new()), SealLimits::default());
    let page = PageId::generate();
    be::ok!(journal.append(page, author, &blob(1, 4), EditMeta::default()).await, "an append answers")?;
    be::ok!(age(pool, page, 11, 1).await, "aging the version")?;
    be::ok!(journal.append(page, author, &blob(2, 4), EditMeta::default()).await, "the edit past the cap answers")?;
    let versions = be::ok!(rows(pool, page).await, "asking the page’s versions")?;
    be::eq!(
        versions,
        vec![(1, 1, vec![author.0], None), (2, 2, vec![author.0], None)],
        "the cap opened a version of its own"
    )?;

    // Nine minutes is under the cap: the edit extends the same version.
    let young = PageId::generate();
    be::ok!(journal.append(young, author, &blob(1, 4), EditMeta::default()).await, "an append answers")?;
    be::ok!(age(pool, young, 9, 1).await, "aging the version")?;
    be::ok!(journal.append(young, author, &blob(2, 4), EditMeta::default()).await, "the next append answers")?;
    let versions = be::ok!(rows(pool, young).await, "asking the young page’s versions")?;
    be::eq!(versions, vec![(1, 2, vec![author.0], None)], "nine minutes extends the version")?;
    Ok(())
}

/// A restore is a version of its own, whatever the pause, and nothing extends it: the edit after the
/// restore — even a typed one by another member — opens a new version.
///
/// Mutation this catches: a restore folded into a typed version (`$4 IS NULL` dropped); a restore extending
/// a restore or typing folded into one (`v.restored_from IS NULL` dropped).
#[tokio::test]
#[ignore = "database"]
async fn a_restore_is_a_version_of_its_own() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let m = member(pool).await?;
    let b = member(pool).await?;
    let journal = journal(pool, Arc::new(TestStore::new()), SealLimits::default());
    let page = PageId::generate();
    be::ok!(journal.append(page, m, &blob(1, 4), EditMeta::default()).await, "an append answers")?;
    be::ok!(journal.append(page, m, &blob(2, 4), EditMeta::default()).await, "an append answers")?;

    // The room’s restore of edit 1: a version of its own, marked with the edit it restored.
    be::ok!(journal.append(page, m, &blob(3, 4), restore(1)).await, "a restore answers")?;
    // Another restore, right after the first: it extends nothing — the version before it is a restore.
    be::ok!(journal.append(page, m, &blob(4, 4), restore(1)).await, "the next restore answers")?;
    // Typed editing after the restores: a version of its own, and another member’s typing grows it.
    be::ok!(journal.append(page, m, &blob(5, 4), EditMeta::default()).await, "typed editing answers")?;
    be::ok!(journal.append(page, b, &blob(6, 4), EditMeta::default()).await, "another member’s typing answers")?;

    let versions = be::ok!(rows(pool, page).await, "asking the page’s versions")?;
    be::eq!(
        versions,
        vec![
            (1, 2, vec![m.0], None),
            (3, 3, vec![m.0], Some(1)),
            (4, 4, vec![m.0], Some(1)),
            (5, 6, vec![m.0, b.0], None),
        ],
        "the restores stand alone and the typing after them is one growing version"
    )?;
    Ok(())
}

/// A restore naming no earlier edit is refused whole: the table’s check refuses it, and the transaction
/// rolls the number, the edit and the head back with the refusal — the page stands as it was.
///
/// Mutation this catches: the CHECK on `restored_from` dropped (a restore naming no earlier edit stored);
/// the refusal leaving the edit or its head behind.
#[tokio::test]
#[ignore = "database"]
async fn a_restore_of_no_earlier_edit_is_refused_whole() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let journal = journal(pool, Arc::new(TestStore::new()), SealLimits::default());
    let page = PageId::generate();
    be::ok!(journal.append(page, author, &blob(1, 4), EditMeta::default()).await, "an append answers")?;
    be::ok!(journal.append(page, author, &blob(2, 4), EditMeta::default()).await, "an append answers")?;

    // `0` names no edit at all; `3` names the very number the refused edit would have taken.
    let refused =
        be::err!(journal.append(page, author, &blob(3, 4), restore(0)).await, "a restore of no edit is refused")?;
    drop(refused);
    let refused = be::err!(
        journal.append(page, author, &blob(4, 4), restore(3)).await,
        "a restore naming its own number is refused"
    )?;
    drop(refused);

    let edits: i64 = be::ok!(
        sqlx::query_scalar("SELECT count(*) FROM edits WHERE page_id = $1").bind(page.0).fetch_one(pool).await,
        "asking the page’s edits"
    )?;
    be::eq!(edits, 2, "no refused edit stands")?;
    let head: i64 = be::ok!(
        sqlx::query_scalar("SELECT last_seq FROM page_heads WHERE page_id = $1").bind(page.0).fetch_one(pool).await,
        "asking the page’s head"
    )?;
    be::eq!(head, 2, "the refusals burned no number")?;
    let versions = be::ok!(rows(pool, page).await, "asking the page’s versions")?;
    be::eq!(versions, vec![(1, 2, vec![author.0], None)], "one version stands, as it did before")?;
    Ok(())
}

/// A closed version takes no further edit: naming the newest version closes it, and the edit after the
/// closing opens a version of its own.
///
/// Mutation this catches: `NOT v.closed` dropped (a named version would swallow later typing).
#[tokio::test]
#[ignore = "database"]
async fn a_closed_version_takes_no_edit() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let journal = journal(pool, Arc::new(TestStore::new()), SealLimits::default());
    let page = PageId::generate();
    be::ok!(journal.append(page, author, &blob(1, 4), EditMeta::default()).await, "an append answers")?;
    be::ok!(
        sqlx::query("UPDATE versions SET closed = true WHERE page_id = $1").bind(page.0).execute(pool).await,
        "closing the version"
    )?;
    be::ok!(
        journal.append(page, author, &blob(2, 4), EditMeta::default()).await,
        "the edit after the closing answers"
    )?;
    let versions = be::ok!(rows(pool, page).await, "asking the page’s versions")?;
    be::eq!(
        versions,
        vec![(1, 1, vec![author.0], None), (2, 2, vec![author.0], None)],
        "the closed version took no edit"
    )?;
    Ok(())
}

/// The icon’s copy rides with the edit that changed it (D-021), as the title’s does (D-014): `Some`
/// writes it, `Some(None)` clears it, `None` leaves it.
///
/// Mutation this catches: `SET_ICON` skipped (the tree would never see the icon); `SET_ICON` run when
/// `icon` is `None` (an edit that changed no icon would clear it).
#[tokio::test]
#[ignore = "database"]
async fn the_icon_copy_rides_with_the_edit() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let journal = journal(pool, Arc::new(TestStore::new()), SealLimits::default());
    let page = PageId::generate();
    be::ok!(page_row(pool, author, page, "Page").await, "the tree holds the page")?;

    be::ok!(
        journal.append(page, author, &blob(1, 4), EditMeta { icon: Some(Some("🌿")), ..EditMeta::default() }).await,
        "an append with an icon answers"
    )?;
    let icon: Option<String> = be::ok!(
        sqlx::query_scalar("SELECT icon FROM pages WHERE id = $1").bind(page.0).fetch_one(pool).await,
        "asking the tree’s icon"
    )?;
    be::eq!(icon.as_deref(), Some("🌿"), "`Some` writes the copy")?;

    be::ok!(journal.append(page, author, &blob(2, 4), EditMeta::default()).await, "an append without one answers")?;
    let icon: Option<String> = be::ok!(
        sqlx::query_scalar("SELECT icon FROM pages WHERE id = $1").bind(page.0).fetch_one(pool).await,
        "asking the tree’s icon"
    )?;
    be::eq!(icon.as_deref(), Some("🌿"), "`None` leaves it")?;

    be::ok!(
        journal.append(page, author, &blob(3, 4), EditMeta { icon: Some(None), ..EditMeta::default() }).await,
        "an append clearing the icon answers"
    )?;
    let icon: Option<String> = be::ok!(
        sqlx::query_scalar("SELECT icon FROM pages WHERE id = $1").bind(page.0).fetch_one(pool).await,
        "asking the tree’s icon"
    )?;
    be::eq!(icon, None, "`Some(None)` clears it")?;
    Ok(())
}

/// A failed append leaves nothing: the icon write — the last one — fails after the version, the title copy
/// and the edit were written, and the rollback takes all of them, and the number with it.
///
/// Mutation this catches: a write moved out of the edit’s transaction (onto the pool).
#[tokio::test]
#[ignore = "database"]
async fn a_failed_append_leaves_nothing() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let journal = journal(pool, Arc::new(TestStore::new()), SealLimits::default());
    let page = PageId::generate();
    be::ok!(page_row(pool, author, page, "").await, "the tree holds the page")?;

    // PostgreSQL `text` refuses a NUL (as it refuses one in a title, D-014): the last write fails.
    let refused = be::err!(
        journal
            .append(
                page,
                author,
                &blob(1, 4),
                EditMeta { title: Some("New"), icon: Some(Some("bad\0icon")), ..EditMeta::default() }
            )
            .await,
        "an icon the database refuses"
    )?;
    drop(refused);

    let edits: i64 = be::ok!(
        sqlx::query_scalar("SELECT count(*) FROM edits WHERE page_id = $1").bind(page.0).fetch_one(pool).await,
        "asking the page’s edits"
    )?;
    be::eq!(edits, 0, "no edit of the failed append stands")?;
    let heads: i64 = be::ok!(
        sqlx::query_scalar("SELECT count(*) FROM page_heads WHERE page_id = $1").bind(page.0).fetch_one(pool).await,
        "asking the page’s head"
    )?;
    be::eq!(heads, 0, "the failed append burned no number")?;
    let versions = be::ok!(rows(pool, page).await, "asking the page’s versions")?;
    be::empty!(&versions, "the failed append opened no version")?;
    let title: String = be::ok!(
        sqlx::query_scalar("SELECT title FROM pages WHERE id = $1").bind(page.0).fetch_one(pool).await,
        "asking the tree’s title"
    )?;
    be::eq!(title, "", "the tree’s title is the one it always held")?;
    Ok(())
}
