//! The journal's history reads against a real PostgreSQL: [`PgJournal::versions`] pages the version index
//! (D-019) newest first with its names joined, and [`Journal::load_through`] reads the page at an edit the
//! same way a whole load does — rows and sealed segments alike, refusing the numbers and the holes a whole
//! load refuses. Every test takes a database of its own from `testkit` and inserts the `users` rows it
//! authors with; they carry `#[ignore = "database"]` and run under `just test-db`. Times are moved with
//! `age`, never slept through.

use crate::test_store::TestStore;
use crate::{Error, PgJournal, SealLimits, Version};
use erris::be;
use erris::prelude::*;
use model::id::{PageId, UserId};
use model::journal::{EditMeta, Journal};
use sqlx::PgPool;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};
use testkit::Database;
use uuid::Uuid;

/// A member to author edits: every test inserts its own `users` row, because `edits` demands one.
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

/// Ages the page's newest version: its first edit `minutes_first` minutes ago, its last `minutes_last`
/// minutes ago. The pause and the cap read the database's clock, so a test moves the times instead of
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

/// A journal on this pool, sealing into this store.
fn journal(pool: &PgPool, store: Arc<TestStore>, limits: SealLimits) -> Arc<PgJournal<TestStore>> {
    Arc::new(PgJournal::new(pool.clone(), store, limits))
}

/// The page's versions, oldest first: `first_seq`, `last_seq`, the members' ids in the order of their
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

/// The listed versions' last edit numbers, in the order the list answers them.
fn last_seqs(versions: &[Version]) -> Vec<i64> {
    versions.iter().map(|version| version.last_seq).collect()
}

/// The listed versions' authors' names, flattened, in the order the list answers them.
fn author_names(versions: &[Version]) -> Vec<String> {
    versions.iter().flat_map(|version| version.authors.iter().map(|author| author.name.clone())).collect()
}

/// The list answers its authors' names, every version's span ordered and no version named.
fn check_list(versions: &[Version], names: &[&str]) -> erris::Result<()> {
    be::eq!(author_names(versions), names, "the list answers its authors' names")?;
    for version in versions {
        let ordered = version.first_at_ms <= version.last_at_ms;
        be::sure!(ordered, "the version's first edit is no later than its last")?;
        be::eq!(version.name, None, "no version is named")?;
    }
    Ok(())
}

/// The list pages newest first and cuts before an edit: five single-edit versions by two members, paged two
/// at a time, then cut at 4, at 2 and at 1.
///
/// Mutation this catches: ascending order; `<=` instead of `<` on `before`; names not joined.
#[tokio::test]
#[ignore = "database"]
async fn the_list_pages_newest_first() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ada = member(pool, "Ada").await?;
    let bo = member(pool, "Bo").await?;
    let journal = journal(pool, Arc::new(TestStore::new()), SealLimits::default());
    let page = PageId::generate();
    for (n, author) in [(1u8, ada), (2, bo), (3, ada), (4, bo), (5, ada)] {
        be::ok!(journal.append(page, author, &blob(n, 4), EditMeta::default()).await, "an append answers")?;
        be::ok!(age(pool, page, 3, 3).await, "ageing the version")?;
    }

    let top = be::ok!(journal.versions(page, None, 2).await, "the two newest versions answer")?;
    be::eq!(last_seqs(&top), vec![5, 4], "the list pages newest first")?;
    check_list(&top, &["Ada", "Bo"])?;

    let before4 = be::ok!(journal.versions(page, Some(4), 2).await, "the cut before edit 4 answers")?;
    be::eq!(last_seqs(&before4), vec![3, 2], "only the versions ending before edit 4 answer")?;
    check_list(&before4, &["Ada", "Bo"])?;

    let before2 = be::ok!(journal.versions(page, Some(2), 10).await, "the cut before edit 2 answers")?;
    be::eq!(last_seqs(&before2), vec![1], "only the version ending before edit 2 answers")?;
    check_list(&before2, &["Ada"])?;

    let before1 = be::ok!(journal.versions(page, Some(1), 10).await, "the cut before edit 1 answers")?;
    be::empty!(&before1, "no version ends before edit 1")?;
    Ok(())
}

/// A version of several edits is skipped whole by the cursor: versions [1-2], [3-5] and [6] stand, the
/// newest aged past the pause between the runs, so the cut before edit 5 answers [1-2] only — never
/// [3-5] again — and the cut before edit 6 answers [3-5] and then [1-2].
///
/// Mutation this catches: the cursor compared with first_seq instead of last_seq.
#[tokio::test]
#[ignore = "database"]
async fn the_cursor_skips_a_version_of_several_edits() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool, "Ada").await?;
    let journal = journal(pool, Arc::new(TestStore::new()), SealLimits::default());
    let page = PageId::generate();
    for n in 1..=2u8 {
        be::ok!(journal.append(page, author, &blob(n, 4), EditMeta::default()).await, "an append answers")?;
    }
    be::ok!(age(pool, page, 3, 3).await, "ageing the version past the pause")?;
    for n in 3..=5u8 {
        be::ok!(journal.append(page, author, &blob(n, 4), EditMeta::default()).await, "an append answers")?;
    }
    be::ok!(age(pool, page, 3, 3).await, "ageing the newest version past the pause")?;
    be::ok!(journal.append(page, author, &blob(6, 4), EditMeta::default()).await, "an append answers")?;

    let before5 = be::ok!(journal.versions(page, Some(5), 10).await, "the cut before edit 5 answers")?;
    be::eq!(last_seqs(&before5), vec![2], "the version [3-5] is skipped whole")?;

    let before6 = be::ok!(journal.versions(page, Some(6), 10).await, "the cut before edit 6 answers")?;
    be::eq!(last_seqs(&before6), vec![5, 2], "the older page answers [3-5] and [1-2], nothing twice")?;
    Ok(())
}

/// A version reads its own times and its own restore: a version of two edits whose first edit is aged
/// five minutes and whose last edit one minute, then a restore edit that opens a version of its own
/// naming the edit it restored.
///
/// Mutation this catches: first_at_ms and last_at_ms swapped; restored_from dropped.
#[tokio::test]
#[ignore = "database"]
async fn a_version_reads_its_own_times_and_restore() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool, "Ada").await?;
    let journal = journal(pool, Arc::new(TestStore::new()), SealLimits::default());
    let page = PageId::generate();
    for n in 1..=2u8 {
        be::ok!(journal.append(page, author, &blob(n, 4), EditMeta::default()).await, "an append answers")?;
    }
    be::ok!(age(pool, page, 5, 1).await, "ageing the first edit five minutes and the last one minute")?;
    let meta = EditMeta { restored_from: Some(1), ..Default::default() };
    be::ok!(journal.append(page, author, &blob(3, 4), meta).await, "a restore edit answers")?;

    let versions = be::ok!(journal.versions(page, None, 10).await, "the list answers")?;
    be::eq!(last_seqs(&versions), vec![3, 2], "the restore opened a version of its own")?;
    let restored = be::some!(versions.first(), "the restore version stands")?;
    be::eq!(restored.restored_from, Some(1), "it names the edit it restored")?;
    let aged = be::some!(versions.get(1), "the two-edit version stands")?;
    let ordered = aged.last_at_ms > aged.first_at_ms;
    be::sure!(ordered, "the version reads its first edit older than its last")?;
    let since = aged.last_at_ms.checked_sub(aged.first_at_ms);
    let off = since.map(|ms| (ms - 240_000).unsigned_abs());
    let about_four_minutes = off.is_some_and(|delta| delta <= 5_000);
    be::sure!(about_four_minutes, "the two times lie about four minutes apart")?;
    Ok(())
}

/// A version carries its name, and the namer need not be an author: a second member — who made no edit —
/// names it, and the list answers the name with who gave it and when.
///
/// Mutation this catches: `named_by` left out of the names query (the namer is not an author).
#[tokio::test]
#[ignore = "database"]
async fn the_list_carries_a_name_and_who_gave_it() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool, "Ada").await?;
    let namer = member(pool, "Bo").await?;
    let journal = journal(pool, Arc::new(TestStore::new()), SealLimits::default());
    let page = PageId::generate();
    be::ok!(journal.append(page, author, &blob(1, 4), EditMeta::default()).await, "an append answers")?;
    be::ok!(
        sqlx::query(
            "UPDATE versions SET name = 'Draft', named_by = $2, named_at = now(), closed = true WHERE page_id = $1"
        )
        .bind(page.0)
        .bind(namer.0)
        .execute(pool)
        .await,
        "naming the version"
    )?;

    let versions = be::ok!(journal.versions(page, None, 10).await, "the list answers")?;
    let version = be::some!(versions.first(), "one version stands")?;
    let named = be::some!(version.name.as_ref(), "the version is named")?;
    be::eq!(named.text, "Draft", "the name is what the member gave")?;
    be::eq!(named.by.id, namer, "the namer is the member who gave it")?;
    be::eq!(named.by.name, "Bo", "the namer is answered with their name")?;
    let now = SystemTime::now().duration_since(UNIX_EPOCH);
    let now_ms = now.map(|span| i64::try_from(span.as_millis()).unwrap_or(i64::MAX)).unwrap_or(0);
    let since = named.at_ms.checked_sub(now_ms);
    let close = since.map(i64::unsigned_abs).is_some_and(|delta| delta <= 60_000);
    be::sure!(close, "the name was given near now")?;
    Ok(())
}

/// An author the tree does not know is a refusal, never a skip: the list names the id it cannot answer.
///
/// Mutation this catches: an author skipped instead of refused.
#[tokio::test]
#[ignore = "database"]
async fn the_list_refuses_an_unknown_author() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool, "Ada").await?;
    let journal = journal(pool, Arc::new(TestStore::new()), SealLimits::default());
    let page = PageId::generate();
    be::ok!(journal.append(page, author, &blob(1, 4), EditMeta::default()).await, "an append answers")?;
    let stranger = Uuid::new_v4();
    be::ok!(
        sqlx::query("UPDATE versions SET authors = ARRAY[$2::uuid] WHERE page_id = $1")
            .bind(page.0)
            .bind(stranger)
            .execute(pool)
            .await,
        "replacing the version's author with an unknown id"
    )?;

    let refused = be::err!(journal.versions(page, None, 10).await, "the list refuses the unknown author")?;
    let names_it = refused.to_string().contains(&stranger.to_string());
    be::sure!(names_it, "the refusal names the unknown id")?;
    drop(refused);
    Ok(())
}

/// Sealing moves payloads, never the index or the reads: with five 10-byte edits sealed two by two under a
/// 20-byte cap, the versions rows stand the same before and after, and the page through any edit reads the
/// same updates a whole load reads — rows and sealed segments alike.
///
/// Mutation this catches: an off-by-one at the cut; records past `seq` handed back from the last segment.
#[tokio::test]
#[ignore = "database"]
async fn sealing_keeps_versions_and_loads_through_any_edit() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool, "Ada").await?;
    let limits = SealLimits { due_edits: 500, due_bytes: 1_048_576, max_segment_bytes: 20 };
    let journal = journal(pool, Arc::new(TestStore::new()), limits);
    let page = PageId::generate();
    for n in 1..=5u8 {
        be::ok!(journal.append(page, author, &blob(n, 10), EditMeta::default()).await, "an append answers")?;
    }
    let before = rows(pool, page).await?;
    be::ok!(journal.seal(page).await, "the first seal answers")?;
    be::ok!(journal.seal(page).await, "the second seal answers")?;
    let after = rows(pool, page).await?;
    be::eq!(after, before, "the seals moved payloads, never the index")?;

    let two = be::ok!(journal.load_through(page, 2).await, "the page through edit 2 answers")?;
    let two = be::some!(two, "the history holds edit 2")?;
    be::eq!(two, vec![blob(1, 10), blob(2, 10)], "the first two payloads, from the first segment")?;

    let three = be::ok!(journal.load_through(page, 3).await, "the page through edit 3 answers")?;
    let three = be::some!(three, "the history holds edit 3")?;
    be::eq!(three, vec![blob(1, 10), blob(2, 10), blob(3, 10)], "the cut inside the second segment")?;

    let whole = be::ok!(journal.load(page).await, "the whole load answers")?;
    let five = be::ok!(journal.load_through(page, 5).await, "the page through edit 5 answers")?;
    let five = be::some!(five, "the history holds edit 5")?;
    be::eq!(five, whole, "the page through the newest edit is the whole load")?;
    Ok(())
}

/// A number the history lacks is `None` without a fetch: below 1 and past the head, the store is not read
/// at all.
///
/// Mutation this catches: a refused number still reading S3, or answering the whole page.
#[tokio::test]
#[ignore = "database"]
async fn load_through_refuses_numbers_the_history_lacks() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool, "Ada").await?;
    let limits = SealLimits { due_edits: 500, due_bytes: 1_048_576, max_segment_bytes: 20 };
    let store = Arc::new(TestStore::new());
    let journal = journal(pool, Arc::clone(&store), limits);
    let page = PageId::generate();
    for n in 1..=5u8 {
        be::ok!(journal.append(page, author, &blob(n, 10), EditMeta::default()).await, "an append answers")?;
    }
    be::ok!(journal.seal(page).await, "the first seal answers")?;
    be::ok!(journal.seal(page).await, "the second seal answers")?;

    let gets = *store.get_arrivals().borrow();
    let below = be::ok!(journal.load_through(page, 0).await, "the number below 1 answers")?;
    be::eq!(below, None, "a number below 1 is no edit of the history")?;
    let past = be::ok!(journal.load_through(page, 6).await, "the number past the head answers")?;
    be::eq!(past, None, "a number past the head is no edit of the history")?;
    let after = *store.get_arrivals().borrow();
    be::eq!(after, gets, "a refused number fetches no object")?;
    Ok(())
}

/// A hole refuses the partial read exactly as it refuses the whole: the walk runs on the cut path, and the
/// edit before the hole still answers.
///
/// Mutation this catches: the walk skipped on the partial path.
#[tokio::test]
#[ignore = "database"]
async fn load_through_refuses_a_hole() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool, "Ada").await?;
    let journal = journal(pool, Arc::new(TestStore::new()), SealLimits::default());
    let page = PageId::generate();
    for n in 1..=3u8 {
        be::ok!(journal.append(page, author, &blob(n, 4), EditMeta::default()).await, "an append answers")?;
    }
    be::ok!(
        sqlx::query("DELETE FROM edits WHERE page_id = $1 AND seq = 2").bind(page.0).execute(pool).await,
        "the hole"
    )?;

    let refused = be::err!(journal.load_through(page, 3).await, "the history with a hole refuses")?;
    let gapped = matches!(refused.unwrap_ref::<Error>(), Some(Error::Gap { expected: 2, found: 3, .. }));
    be::sure!(gapped, "the refusal names the hole")?;
    drop(refused);

    let first = be::ok!(journal.load_through(page, 1).await, "the edit before the hole answers")?;
    let first = be::some!(first, "the history holds edit 1")?;
    be::eq!(first, vec![blob(1, 4)], "the first payload stands")?;
    Ok(())
}
