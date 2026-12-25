//! [`PgJournal`] against a real PostgreSQL and a controllable in-memory store: everything the first
//! principle promises about storing, sealing and loading. Every test takes a database of its own from
//! `testkit` and inserts the `users` row it authors with; they carry `#[ignore = "database"]` and run
//! under `just test-db`. Ordering comes from gates and joins — no test depends on a sleep.

use crate::pg::Error;
use crate::segment::{self, Record};
use crate::test_store::TestStore;
use crate::{PgJournal, SealLimits};
use erris::be;
use erris::prelude::*;
use model::id::{PageId, UserId};
use model::journal::{EditMeta, Forward, Journal};
use sqlx::PgPool;
use std::sync::Arc;
use testkit::Database;
use tokio::sync::watch;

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

/// A journal on this pool, sealing into this store.
fn journal(pool: &PgPool, store: Arc<TestStore>, limits: SealLimits) -> Arc<PgJournal<TestStore>> {
    Arc::new(PgJournal::new(pool.clone(), store, limits))
}

/// The page's unsealed rows, oldest first.
async fn edit_rows(pool: &PgPool, page: PageId) -> erris::Result<Vec<(i64, Vec<u8>)>> {
    let rows = sqlx::query_as("SELECT seq, payload FROM edits WHERE page_id = $1 ORDER BY seq")
        .bind(page.0)
        .fetch_all(pool)
        .await?;
    Ok(rows)
}

/// The page's segment index, oldest run first.
async fn segment_rows(pool: &PgPool, page: PageId) -> erris::Result<Vec<(i64, i64, String, i64, String)>> {
    let rows = sqlx::query_as(
        "SELECT first_seq, last_seq, object_key, bytes, checksum FROM segments WHERE page_id = $1 ORDER BY first_seq",
    )
    .bind(page.0)
    .fetch_all(pool)
    .await?;
    Ok(rows)
}

/// The page's unsealed edits as the segment format holds them: number, author, time, payload.
async fn edit_records(pool: &PgPool, page: PageId) -> erris::Result<Vec<Record>> {
    let rows: Vec<(i64, uuid::Uuid, i64, Vec<u8>)> = sqlx::query_as(
        "SELECT seq, author_id, (extract(epoch FROM at) * 1000000)::bigint, payload \
         FROM edits WHERE page_id = $1 ORDER BY seq",
    )
    .bind(page.0)
    .fetch_all(pool)
    .await?;
    Ok(rows.into_iter().map(|(seq, author, at_us, payload)| Record { seq, author, at_us, payload }).collect())
}

/// The head number the page stands at, if it has ever been appended to.
async fn head_seq(pool: &PgPool, page: PageId) -> erris::Result<Option<i64>> {
    let head = sqlx::query_scalar("SELECT last_seq FROM page_heads WHERE page_id = $1")
        .bind(page.0)
        .fetch_optional(pool)
        .await?;
    Ok(head)
}

/// Waits until the store counted `wanted` arrivals of the watched call. The only ordering device a gated
/// test needs: it says “the call has reached the store”, and gates say the rest.
async fn arrived(arrivals: &mut watch::Receiver<usize>, wanted: usize, who: &str) -> erris::Result<()> {
    let counted = be::ok!(arrivals.wait_for(|count| *count >= wanted).await, "the store counted {who}")?;
    be::ge!(*counted, wanted, "the store counted {who}")?;
    Ok(())
}

/// A payload of `len` bytes, distinct for distinct seeds: byte-for-byte comparisons need content.
fn blob(seed: u8, len: usize) -> Vec<u8> {
    (0..len).map(|i| seed.saturating_add(i as u8)).collect()
}

/// A journal whose seals take at most two of these 10-byte edits per object.
const TWO_PER_SEAL: SealLimits = SealLimits { due_edits: 500, due_bytes: 1_048_576, max_segment_bytes: 20 };

/// The title the tree holds for the page, `None` when the tree has no row for it.
async fn tree_title(pool: &PgPool, page: PageId) -> erris::Result<Option<String>> {
    let title = sqlx::query_scalar("SELECT title FROM pages WHERE id = $1").bind(page.0).fetch_optional(pool).await?;
    Ok(title)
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

/// `append` with a title copy writes it beside the edit, in the edit's own transaction (D-014): `Some`
/// sets it, `None` leaves it, an append whose edit insert fails leaves it too, and a page the tree never
/// saw is no error.
///
/// Mutation this catches: the title written outside the append's transaction — an edit whose title write
/// fails would stay stored with no copy in the tree (the NUL case below); the title update
/// turning its zero rows into a refusal — a page whose row a purge took, or a page the journal keeps for
/// a tree that never had it, could never store an edit again.
#[tokio::test]
#[ignore = "database"]
async fn an_append_with_a_title_writes_the_copy_beside_the_edit() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let journal = journal(pool, Arc::new(TestStore::new()), SealLimits::default());
    let page = PageId::generate();
    be::ok!(page_row(pool, author, page, "Old").await, "the tree holds the page")?;

    be::ok!(
        journal.append(page, author, &blob(1, 8), EditMeta { title: Some("New"), ..EditMeta::default() }).await,
        "an append with a title answers"
    )?;
    be::eq!(be::ok!(tree_title(pool, page).await, "the tree answers")?.as_deref(), Some("New"), "`Some` sets it")?;

    be::ok!(journal.append(page, author, &blob(2, 8), EditMeta::default()).await, "an append without one answers")?;
    be::eq!(
        be::ok!(tree_title(pool, page).await, "the tree answers again")?.as_deref(),
        Some("New"),
        "`None` leaves it"
    )?;

    // The stranger's edit insert fails (no `users` row): the whole transaction — the title update with it
    // — falls back, so the tree never holds a copy of an edit the journal does not.
    let stranger = UserId::generate();
    let refused = be::err!(
        journal.append(page, stranger, &blob(3, 8), EditMeta { title: Some("Broken"), ..EditMeta::default() }).await,
        "an edit by nobody is refused"
    )?;
    drop(refused);
    be::eq!(
        be::ok!(tree_title(pool, page).await, "the tree answers after the refusal")?.as_deref(),
        Some("New"),
        "the refused append left the title unchanged"
    )?;

    // The title write itself fails (PostgreSQL `text` refuses a NUL; the room never sends one, D-014): the
    // edit inserted before it in the transaction falls back with it — no edit row the tree has no copy of.
    let before = be::ok!(edit_rows(pool, page).await, "asking the page's rows")?.len();
    let refused = be::err!(
        journal.append(page, author, &blob(5, 8), EditMeta { title: Some("a\0b"), ..EditMeta::default() }).await,
        "a title the tree refuses"
    )?;
    drop(refused);
    let after = be::ok!(edit_rows(pool, page).await, "asking the page's rows again")?.len();
    be::eq!(after, before, "the edit fell back with its title")?;

    // A page the tree never saw: the update touches zero rows, which is no error, and the edit stands.
    let ghost = PageId::generate();
    be::ok!(
        journal.append(ghost, author, &blob(4, 8), EditMeta { title: Some("Ghosted"), ..EditMeta::default() }).await,
        "a page with no tree row is no error"
    )?;
    let rows = be::ok!(edit_rows(pool, ghost).await, "asking the ghost's rows")?;
    be::len!(rows, 1, "its edit stands stored")?;
    Ok(())
}

#[tokio::test]
#[ignore = "database"]
async fn appends_load_back_in_order_and_an_unknown_page_loads_empty() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let journal = journal(pool, Arc::new(TestStore::new()), SealLimits::default());
    let page = PageId::generate();

    let first = blob(1, 20);
    let second = blob(2, 5);
    let third = blob(3, 4000);
    for update in [&first, &second, &third] {
        be::ok!(journal.append(page, author, update, EditMeta::default()).await, "an append answers")?;
    }

    let loaded = be::ok!(journal.load(page).await, "loading the page")?;
    be::eq!(&loaded, &vec![first, second, third], "every edit byte for byte, in the order appended")?;

    let head = be::ok!(head_seq(pool, page).await, "asking where the page stands")?;
    be::eq!(head, Some(3), "three numbers given out, no more")?;

    let stranger = PageId::generate();
    let empty = be::ok!(journal.load(stranger).await, "loading a page nothing was appended to")?;
    be::empty!(&empty, "an unknown page loads as no updates")?;
    Ok(())
}

#[tokio::test]
#[ignore = "database"]
async fn fifty_appends_racing_on_one_page_take_each_number_once() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let journal = journal(pool, Arc::new(TestStore::new()), SealLimits::default());
    let page = PageId::generate();

    let mut tasks = Vec::new();
    for n in 1..=50u8 {
        let journal = Arc::clone(&journal);
        let update = blob(n, 30);
        tasks.push(tokio::spawn(async move { journal.append(page, author, &update, EditMeta::default()).await }));
    }
    for task in tasks {
        let answer = be::ok!(task.await, "the racing append task ran to its answer")?;
        be::ok!(answer, "every racing append answers Ok")?;
    }

    let head = be::ok!(head_seq(pool, page).await, "asking where the page stands after the race")?;
    be::eq!(head, Some(50), "the page stands at number 50")?;
    let rows = be::ok!(edit_rows(pool, page).await, "asking the rows after the race")?;
    let seqs: Vec<i64> = rows.iter().map(|(seq, _)| *seq).collect();
    let numbers: Vec<i64> = (1..=50).collect();
    be::eq!(&seqs, &numbers, "numbers 1..=50 each exactly once")?;

    // Racing appends wait on each other's head lock, so a time taken at the transaction's start would run
    // backwards here. Mutation: `now()` instead of `clock_timestamp()` in the insert (caught with high
    // probability, not on every run).
    let records = be::ok!(edit_records(pool, page).await, "reading the rows with their times")?;
    be::sure!(
        records.iter().zip(records.iter().skip(1)).all(|(older, newer)| older.at_us <= newer.at_us),
        "edit times follow their numbers"
    )?;

    let loaded = be::ok!(journal.load(page).await, "loading after the race")?;
    be::len!(loaded, 50, "the load returns all fifty updates")?;
    let mut loaded: Vec<Vec<u8>> = loaded;
    loaded.sort();
    let mut sent: Vec<Vec<u8>> = (1..=50u8).map(|n| blob(n, 30)).collect();
    sent.sort();
    be::eq!(&loaded, &sent, "the fifty updates, each once, byte for byte")?;
    Ok(())
}

#[tokio::test]
#[ignore = "database"]
async fn a_refused_append_burns_no_number_and_writes_no_row() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let journal = journal(pool, Arc::new(TestStore::new()), SealLimits::default());
    let page = PageId::generate();
    let stranger = UserId::generate(); // no `users` row: the edit insert must fail

    let update = blob(7, 16);
    for _ in 0..2 {
        let refused = be::err!(
            journal.append(page, stranger, &update, EditMeta::default()).await,
            "an edit by nobody is refused"
        )?;
        drop(refused);
    }
    let rows = be::ok!(edit_rows(pool, page).await, "asking the rows after the refusals")?;
    be::empty!(&rows, "a refused append wrote no edit row")?;
    let head = be::ok!(head_seq(pool, page).await, "asking the head after the refusals")?;
    be::eq!(&head, &None, "and burned no sequence number")?;

    be::ok!(
        journal.append(page, author, &update, EditMeta::default()).await,
        "an append by a real member goes through"
    )?;
    let head = be::ok!(head_seq(pool, page).await, "asking where the page stands now")?;
    be::eq!(head, Some(1), "the first accepted edit took number 1: the failures burned nothing")?;
    let rows = be::ok!(edit_rows(pool, page).await, "asking the row now")?;
    be::eq!(&rows, &vec![(1, update)], "the one edit, under the one number")?;
    Ok(())
}

#[tokio::test]
#[ignore = "database"]
async fn sealing_moves_the_rows_into_an_object_the_index_describes() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let store = Arc::new(TestStore::new());
    let journal = journal(pool, Arc::clone(&store), SealLimits::default());
    let page = PageId::generate();

    let edits: Vec<Vec<u8>> = (1..=3u8).map(|n| blob(n, 64)).collect();
    for update in &edits {
        be::ok!(journal.append(page, author, update, EditMeta::default()).await, "an append answers")?;
    }
    let before = be::ok!(journal.load(page).await, "loading before the seal")?;
    let records = be::ok!(edit_records(pool, page).await, "reading the rows with their authors and times")?;

    let answer = be::ok!(journal.seal(page).await, "the seal answers")?;
    let sealed = be::some!(answer, "the page's three edits were sealed")?;
    be::eq!(sealed.first_seq, 1, "the run starts at the page's first edit")?;
    be::eq!(sealed.last_seq, 3, "and takes every edit there was")?;
    let want_key = format!("pages/{page}/00000000000000000001-00000000000000000003.seg");
    be::eq!(&sealed.object_key, &want_key, "the key names the page and the run, zero-padded")?;

    let rows = be::ok!(edit_rows(pool, page).await, "asking the rows after the seal")?;
    be::empty!(&rows, "the sealed rows are gone from `edits`")?;

    let index = be::ok!(segment_rows(pool, page).await, "asking the index after the seal")?;
    be::len!(index, 1, "one segments row describes them")?;
    let row = be::some!(index.first(), "the index holds the one row")?;
    let object = be::some!(store.object(&sealed.object_key), "the object stands in the store")?;
    be::eq!(row.0, 1, "the row names first_seq")?;
    be::eq!(row.1, 3, "and last_seq")?;
    be::eq!(&row.2, &want_key, "and the very object")?;
    be::eq!(row.3, object.len() as i64, "its `bytes` is the stored object's length")?;
    let sum = blake3::hash(&object).to_hex().to_string();
    be::eq!(row.4.as_str(), sum.as_str(), "its `checksum` is the stored object's")?;

    // Mutation: a seal that writes a nil author or a zero time, or swaps the columns it reads, still loads
    // the same payloads; only the object's own records show it.
    let held = be::ok!(segment::decode(&object, page, &want_key, 1, 3), "the stored object decodes")?;
    be::eq!(&held, &records, "the object holds every edit's number, author, time and payload as stored")?;
    let times: (i64, i64) = sqlx::query_as(
        "SELECT (extract(epoch FROM first_at) * 1000000)::bigint, (extract(epoch FROM last_at) * 1000000)::bigint \
         FROM segments WHERE page_id = $1",
    )
    .bind(page.0)
    .fetch_one(pool)
    .await?;
    let first = be::some!(records.first(), "the first edit")?;
    let last = be::some!(records.last(), "the last edit")?;
    be::eq!(times, (first.at_us, last.at_us), "the index's times are the run's first and last edit times")?;

    let after = be::ok!(journal.load(page).await, "loading after the seal")?;
    be::eq!(&after, &before, "the same updates in the same order as before the seal")?;
    be::eq!(&after, &edits, "…which are the edits as appended")?;
    Ok(())
}

#[tokio::test]
#[ignore = "database"]
async fn a_seal_keeps_the_author_of_its_last_edit() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let first = member(pool).await?;
    let second = member(pool).await?;
    let store = Arc::new(TestStore::new());
    let journal = journal(pool, Arc::clone(&store), SealLimits::default());
    let page = PageId::generate();

    for (n, author) in [(1u8, first), (2, first), (3, second)] {
        be::ok!(journal.append(page, author, &blob(n, 16), EditMeta::default()).await, "an append answers")?;
    }
    let answer = be::ok!(journal.seal(page).await, "the seal answers")?;
    let sealed = be::some!(answer, "the page's three edits were sealed")?;
    be::eq!(sealed.last_seq, 3, "the run takes every edit there was")?;

    // Mutation: the seal keeping its first edit's author (the run's first author) names `first` here.
    let last_by: uuid::Uuid =
        sqlx::query_scalar("SELECT last_by FROM segments WHERE page_id = $1").bind(page.0).fetch_one(pool).await?;
    be::eq!(UserId(last_by), second, "the segment keeps the author of the run's last edit")?;
    Ok(())
}

#[tokio::test]
#[ignore = "database"]
async fn several_seals_with_appends_between_keep_the_whole_history() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let store = Arc::new(TestStore::new());
    let journal = journal(pool, Arc::clone(&store), TWO_PER_SEAL); // 10-byte edits: two per object
    let page = PageId::generate();

    let mut edits: Vec<Vec<u8>> = Vec::new();
    for round in 0..3u8 {
        for n in 0..2u8 {
            let update = blob(round.saturating_mul(2).saturating_add(n).saturating_add(1), 10);
            be::ok!(journal.append(page, author, &update, EditMeta::default()).await, "an append answers")?;
            edits.push(update);
        }
        let answer = be::ok!(journal.seal(page).await, "the seal between the appends answers")?;
        let sealed = be::some!(answer, "there were two edits to seal")?;
        be::eq!(sealed.last_seq, sealed.first_seq.saturating_add(1), "each seal took exactly its two edits")?;
    }
    for n in 7..=8u8 {
        let update = blob(n, 10);
        be::ok!(
            journal.append(page, author, &update, EditMeta::default()).await,
            "the newest edits append after the last seal"
        )?;
        edits.push(update);
    }

    let loaded = be::ok!(journal.load(page).await, "loading across three segments and two rows")?;
    be::eq!(&loaded, &edits, "the full history, once each, in order")?;

    let index = be::ok!(segment_rows(pool, page).await, "asking the index")?;
    be::len!(index, 3, "three runs stand sealed")?;
    let mut next: i64 = 1;
    for row in &index {
        be::eq!(row.0, next, "runs abut: the next starts where its predecessor stopped")?;
        be::some!(store.object(&row.2), "each row names an object the store still holds")?;
        next = row.1.saturating_add(1);
    }
    be::eq!(next, 7, "the three runs cover exactly 1..=6")?;
    let rows = be::ok!(edit_rows(pool, page).await, "asking the rows")?;
    be::len!(rows, 2, "the newest two edits are still unsealed")?;
    Ok(())
}

#[tokio::test]
#[ignore = "database"]
async fn a_refused_put_keeps_every_row_and_a_later_seal_succeeds() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let store = Arc::new(TestStore::new());
    let journal = journal(pool, Arc::clone(&store), SealLimits::default());
    let page = PageId::generate();
    let edits: Vec<Vec<u8>> = (1..=3u8).map(|n| blob(n, 32)).collect();
    for update in &edits {
        be::ok!(journal.append(page, author, update, EditMeta::default()).await, "an append answers")?;
    }

    store.fail_next_put();
    let refused = be::err!(journal.seal(page).await, "a seal whose object cannot be stored is refused")?;
    drop(refused);
    let rows = be::ok!(edit_rows(pool, page).await, "asking the rows after the refusal")?;
    be::len!(rows, 3, "every row still stands in `edits`")?;
    let index = be::ok!(segment_rows(pool, page).await, "asking the index after the refusal")?;
    be::empty!(&index, "no segments row was written")?;

    let answer = be::ok!(journal.seal(page).await, "the later seal answers")?;
    be::some!(answer, "and seals the same run")?;
    let loaded = be::ok!(journal.load(page).await, "loading after the recovery")?;
    be::eq!(&loaded, &edits, "the history is whole across the recovery")?;
    Ok(())
}

#[tokio::test]
#[ignore = "database"]
async fn a_put_that_keeps_nothing_refuses_the_seal() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let store = Arc::new(TestStore::new());
    let journal = journal(pool, Arc::clone(&store), SealLimits::default());
    let page = PageId::generate();
    let edits: Vec<Vec<u8>> = (1..=3u8).map(|n| blob(n, 32)).collect();
    for update in &edits {
        be::ok!(journal.append(page, author, update, EditMeta::default()).await, "an append answers")?;
    }

    // The store answers `Ok` and keeps nothing: a seal that trusted the answer would delete the rows
    // for bytes nobody holds.
    store.swallow_next_put();
    let refused = be::err!(journal.seal(page).await, "a seal whose object was never really kept is refused")?;
    drop(refused);
    let rows = be::ok!(edit_rows(pool, page).await, "asking the rows after the lie")?;
    be::len!(rows, 3, "the rows are where they were")?;
    let index = be::ok!(segment_rows(pool, page).await, "asking the index after the lie")?;
    be::empty!(&index, "and no index row names a phantom object")?;

    let answer = be::ok!(journal.seal(page).await, "the next honest seal answers")?;
    be::some!(answer, "and seals the run")?;
    let loaded = be::ok!(journal.load(page).await, "loading after the recovery")?;
    be::eq!(&loaded, &edits, "the history is whole")?;
    Ok(())
}

#[tokio::test]
#[ignore = "database"]
async fn a_seal_held_at_the_put_seals_only_the_edits_it_read() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let store = Arc::new(TestStore::new());
    let journal = journal(pool, Arc::clone(&store), TWO_PER_SEAL);
    let page = PageId::generate();

    let mut edits: Vec<Vec<u8>> = Vec::new();
    for n in 1..=2u8 {
        let update = blob(n, 10);
        be::ok!(journal.append(page, author, &update, EditMeta::default()).await, "the sealed pair appends")?;
        edits.push(update);
    }

    let gate = be::ok!(store.hold_puts().await, "the test holds the store's put door")?;
    let mut arrivals = store.put_arrivals();
    let sealing_journal = Arc::clone(&journal);
    let sealing = tokio::spawn(async move { sealing_journal.seal(page).await });
    arrived(&mut arrivals, 1, "the seal's put").await?;

    // Five edits land while the seal waits at the store — its object is already written in the seal's
    // plan, so none of these may end up deleted by it.
    for n in 3..=7u8 {
        let update = blob(n, 10);
        be::ok!(
            journal.append(page, author, &update, EditMeta::default()).await,
            "an append commits while the seal waits at the store"
        )?;
        edits.push(update);
    }

    drop(gate); // let the put through: the seal finishes with what it had read
    let joined = be::ok!(sealing.await, "the seal finishes when its put passes")?;
    let answer = be::ok!(joined, "and answers")?;
    let sealed = be::some!(answer, "it sealed a run")?;
    be::eq!(sealed.first_seq, 1, "the run it sealed")?;
    be::eq!(sealed.last_seq, 2, "holds exactly the two edits its object was written from")?;

    let rows = be::ok!(edit_rows(pool, page).await, "asking the rows after the seal")?;
    let seqs: Vec<i64> = rows.iter().map(|(seq, _)| *seq).collect();
    be::eq!(&seqs, &vec![3, 4, 5, 6, 7], "all five later edits are still unsealed")?;
    let loaded = be::ok!(journal.load(page).await, "loading after the release")?;
    be::eq!(&loaded, &edits, "the load answers everything, each edit once, in order")?;
    Ok(())
}

#[tokio::test]
#[ignore = "database"]
async fn loads_before_during_and_after_a_seal_answer_the_same_history() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let store = Arc::new(TestStore::new());
    let journal = journal(pool, Arc::clone(&store), TWO_PER_SEAL);
    let page = PageId::generate();

    let edits: Vec<Vec<u8>> = (1..=4u8).map(|n| blob(n, 10)).collect();
    for update in &edits {
        be::ok!(journal.append(page, author, update, EditMeta::default()).await, "an append answers")?;
    }

    let before = be::ok!(journal.load(page).await, "the load before any seal")?;
    be::eq!(&before, &edits, "the whole history")?;

    let answer = be::ok!(journal.seal(page).await, "the first seal answers")?;
    let first_run = be::some!(answer, "it sealed the oldest pair")?;

    // A second seal, held at its put: while it waits, a load reads the index and the not-yet-deleted
    // edits, and is then held at fetching the first run's object. The held seal commits before that fetch
    // passes: a load that read the rows lazily, after its fetches, would find them gone from `edits` and
    // absent from the index it read. (Both of the load's queries finish before the seal commits, so this
    // test does not prove the snapshot, and no test pins it. The snapshot keeps a commit landing between the
    // load's queries invisible; without it the load would fail safe — a refusal (`Gap` or `Truncated`),
    // also of a healthy page an append was committing to — never a shortened history.)
    let gate = be::ok!(store.hold_puts().await, "the test holds the store's put door")?;
    let mut put_arrivals = store.put_arrivals();
    let sealing_journal = Arc::clone(&journal);
    let sealing = tokio::spawn(async move { sealing_journal.seal(page).await });
    arrived(&mut put_arrivals, 1, "the second seal's put").await?;

    let held_get = be::ok!(store.hold_get(&first_run.object_key).await, "the test holds the load's segment fetch")?;
    let mut get_arrivals = store.get_arrivals();
    let loading_journal = Arc::clone(&journal);
    let loading = tokio::spawn(async move { loading_journal.load(page).await });
    arrived(&mut get_arrivals, 1, "the straddling load's fetch").await?;

    drop(gate); // the second seal writes, verifies and commits — deleting the rows this load saw unsealed
    let joined = be::ok!(sealing.await, "the second seal finishes")?;
    let answer = be::ok!(joined, "and answers")?;
    let second_run = be::some!(answer, "having sealed the newest pair")?;

    drop(held_get); // …and only now does the load's fetch pass
    let joined = be::ok!(loading.await, "the straddling load answers")?;
    let during = be::ok!(joined, "with a history")?;
    be::eq!(
        &during,
        &before,
        "a load straddling a seal's commit answers the identical history — no edit in neither place, none in both"
    )?;

    let after = be::ok!(journal.load(page).await, "the load after everything settled")?;
    be::eq!(&after, &before, "and the later load answers the same history from the two runs")?;
    be::eq!(second_run.first_seq, 3, "the second run took the newest pair")?;
    Ok(())
}

#[tokio::test]
#[ignore = "database"]
async fn two_seals_of_one_page_seal_each_edit_exactly_once() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let store = Arc::new(TestStore::new());
    let journal = journal(pool, Arc::clone(&store), TWO_PER_SEAL);
    let page = PageId::generate();
    let edits: Vec<Vec<u8>> = (1..=6u8).map(|n| blob(n, 10)).collect();
    for update in &edits {
        be::ok!(journal.append(page, author, update, EditMeta::default()).await, "an append answers")?;
    }

    // Two sealers at once: without the per-page lock they read the same two oldest edits and one of
    // them deletes rows it never wrote — or names an object the other's index row already took.
    let left = {
        let journal = Arc::clone(&journal);
        tokio::spawn(async move { journal.seal(page).await })
    };
    let right = {
        let journal = Arc::clone(&journal);
        tokio::spawn(async move { journal.seal(page).await })
    };
    let left_joined = be::ok!(left.await, "the first sealer finishes")?;
    let right_joined = be::ok!(right.await, "the second sealer finishes too, after waiting")?;
    let left_answer = be::ok!(left_joined, "the first sealer answers Ok")?;
    let right_answer = be::ok!(right_joined, "the second sealer answers Ok too")?;
    let left = be::some!(left_answer, "the first sealed a run")?;
    let right = be::some!(right_answer, "and the second a run")?;

    let mut runs = vec![(left.first_seq, left.last_seq), (right.first_seq, right.last_seq)];
    runs.sort();
    be::eq!(&runs, &vec![(1, 2), (3, 4)], "the two runs abut without overlapping: each edit sealed once")?;
    let mut keys = store.put_keys();
    keys.sort();
    let mut want = vec![left.object_key.clone(), right.object_key.clone()];
    want.sort();
    be::eq!(&keys, &want, "exactly the two runs' objects were written, nothing more")?;

    let loaded = be::ok!(journal.load(page).await, "loading after both seals")?;
    be::eq!(&loaded, &edits, "the whole history, unchanged")?;
    let index = be::ok!(segment_rows(pool, page).await, "asking the index")?;
    be::len!(index, 2, "the index holds exactly the two runs")?;
    Ok(())
}

#[tokio::test]
#[ignore = "database"]
async fn a_history_with_a_hole_or_a_broken_object_is_refused_not_skipped() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let store = Arc::new(TestStore::new());
    let journal = journal(pool, Arc::clone(&store), TWO_PER_SEAL);

    // Four pages, each edited to the same shape — one sealed run 1..=2 and two unsealed rows 3..=4 —
    // and each then damaged in one way. A journal that skipped the damage would answer four shortened
    // histories; this one answers four refusals.
    let mut damaged = Vec::new();
    for _ in 0..4 {
        let page = PageId::generate();
        for n in 1..=4u8 {
            let update = blob(n, 10);
            be::ok!(journal.append(page, author, &update, EditMeta::default()).await, "an append answers")?;
        }
        let answer = be::ok!(journal.seal(page).await, "the seal answers")?;
        let run = be::some!(answer, "the oldest pair is sealed")?;
        damaged.push((page, run.object_key));
    }
    let lost = be::some!(damaged.first(), "the first damaged page")?;
    let corrupt = be::some!(damaged.get(1), "the second damaged page")?;
    let lost_edit = be::some!(damaged.get(2), "the third damaged page")?;
    let lost_index = be::some!(damaged.get(3), "the fourth damaged page")?;

    store.remove_object(&lost.1);
    let report = be::err!(journal.load(lost.0).await, "a load whose segment object is gone")?;
    be::sure!(
        matches!(report.unwrap_ref::<Error>(), Some(Error::SegmentMissing { page, object_key })
            if *page == lost.0 && object_key == &lost.1),
        "…and it names the missing object, got {report:?}"
    )?;

    let flipped = store.corrupt_object(&corrupt.1);
    be::sure!(flipped, "the object was there to corrupt")?;
    let report = be::err!(journal.load(corrupt.0).await, "a load whose segment object has one byte flipped")?;
    be::sure!(
        matches!(report.unwrap_ref::<Error>(), Some(Error::SegmentCorrupt { page, object_key })
            if *page == corrupt.0 && object_key == &corrupt.1),
        "…and it names the damaged object, got {report:?}"
    )?;

    sqlx::query("DELETE FROM edits WHERE page_id = $1 AND seq = 3").bind(lost_edit.0.0).execute(pool).await?;
    let report = be::err!(journal.load(lost_edit.0).await, "a load whose middle edit row was deleted by hand")?;
    let defect = report.unwrap_ref::<Error>();
    be::sure!(
        matches!(defect, Some(Error::Gap { page, expected: 3, found: 4 }) if *page == lost_edit.0),
        "…and it names the hole between 2 and 4, got {report:?}"
    )?;

    sqlx::query("DELETE FROM segments WHERE page_id = $1").bind(lost_index.0.0).execute(pool).await?;
    let report = be::err!(journal.load(lost_index.0).await, "a load whose index row was deleted by hand")?;
    let defect = report.unwrap_ref::<Error>();
    be::sure!(
        matches!(defect, Some(Error::Gap { page, expected: 1, found: 3 }) if *page == lost_index.0),
        "…and it names the hole where the sealed run was, got {report:?}"
    )?;
    Ok(())
}

#[tokio::test]
#[ignore = "database"]
async fn due_lists_the_pages_past_their_limits() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    // Due above 3 unsealed edits or 64 of unsealed payload.
    let limits = SealLimits { due_edits: 3, due_bytes: 64, max_segment_bytes: 4096 };
    let journal = journal(pool, Arc::new(TestStore::new()), limits);

    let many = PageId::generate(); // four 2-byte edits: past the count (4 > 3), under the bytes (8)
    for n in 1..=4u8 {
        be::ok!(journal.append(many, author, &blob(n, 2), EditMeta::default()).await, "an append answers")?;
    }
    let heavy = PageId::generate(); // two 40-byte edits: past the bytes (80 > 64), under the count
    for n in 5..=6u8 {
        be::ok!(journal.append(heavy, author, &blob(n, 40), EditMeta::default()).await, "an append answers")?;
    }
    let small = PageId::generate(); // two 2-byte edits: under both limits
    for n in 7..=8u8 {
        be::ok!(journal.append(small, author, &blob(n, 2), EditMeta::default()).await, "an append answers")?;
    }

    let mut due = be::ok!(journal.due().await, "the due sweep answers")?;
    due.sort();
    let mut want = vec![many, heavy];
    want.sort();
    be::eq!(&due, &want, "the pages past `due_edits` or `due_bytes`, and only they")?;
    Ok(())
}

#[tokio::test]
#[ignore = "database"]
async fn the_same_update_appended_twice_is_stored_twice() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let journal = journal(pool, Arc::new(TestStore::new()), SealLimits::default());
    let page = PageId::generate();

    // The trait's contract: identical bytes are two edits. A journal that deduplicated by content would
    // drop the second — and a Yjs update that merely looks the same is not necessarily the same edit.
    let update = blob(9, 33);
    be::ok!(journal.append(page, author, &update, EditMeta::default()).await, "the first append answers")?;
    be::ok!(journal.append(page, author, &update, EditMeta::default()).await, "the second append answers")?;

    let loaded = be::ok!(journal.load(page).await, "loading")?;
    be::eq!(&loaded, &vec![update.clone(), update.clone()], "it loads twice, in order")?;

    let answer = be::ok!(journal.seal(page).await, "the seal answers")?;
    be::some!(answer, "and seals both")?;
    let loaded = be::ok!(journal.load(page).await, "loading through the object")?;
    be::eq!(&loaded, &vec![update.clone(), update], "it still loads twice")?;
    Ok(())
}

/// The newest rows lost (by hand here) leave a history without a hole that simply stops short; the page's
/// head still says how many edits were acknowledged, so the load refuses instead of answering less.
/// Mutation: dropping the head check — the load answers three updates for a page that stored four.
#[tokio::test]
#[ignore = "database"]
async fn a_history_that_stops_short_of_its_head_is_refused() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let journal = journal(pool, Arc::new(TestStore::new()), SealLimits::default());

    let page = PageId::generate();
    for n in 1..=4u8 {
        be::ok!(journal.append(page, author, &blob(n, 10), EditMeta::default()).await, "an append answers")?;
    }
    sqlx::query("DELETE FROM edits WHERE page_id = $1 AND seq = 4").bind(page.0).execute(pool).await?;
    let report = be::err!(journal.load(page).await, "a load whose newest row was deleted by hand")?;
    be::sure!(
        matches!(report.unwrap_ref::<Error>(), Some(Error::Truncated { page: p, wanted: 4, through: 3 }) if *p == page),
        "…names where it stops and what the head says, got {report:?}"
    )?;

    let emptied = PageId::generate();
    be::ok!(journal.append(emptied, author, &blob(9, 10), EditMeta::default()).await, "an append answers")?;
    sqlx::query("DELETE FROM edits WHERE page_id = $1").bind(emptied.0).execute(pool).await?;
    let report = be::err!(journal.load(emptied).await, "a load of a page whose every row was deleted by hand")?;
    be::sure!(
        matches!(report.unwrap_ref::<Error>(), Some(Error::Truncated { wanted: 1, through: 0, .. })),
        "…is refused, not answered as an empty page, got {report:?}"
    )?;
    Ok(())
}

/// A hole among the unsealed rows (a row lost by hand) must not be sealed over: an object indexed 1..=3
/// that holds only 1 and 3 could never be read back. The seal refuses, writes no object and moves nothing.
/// Mutation: dropping the seal's walk — the seal commits and every later load fails on a corrupt segment.
#[tokio::test]
#[ignore = "database"]
async fn a_seal_over_a_hole_is_refused_and_moves_nothing() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let store = Arc::new(TestStore::new());
    let journal = journal(pool, Arc::clone(&store), SealLimits::default());

    let page = PageId::generate();
    for n in 1..=3u8 {
        be::ok!(journal.append(page, author, &blob(n, 10), EditMeta::default()).await, "an append answers")?;
    }
    sqlx::query("DELETE FROM edits WHERE page_id = $1 AND seq = 2").bind(page.0).execute(pool).await?;

    let report = be::err!(journal.seal(page).await, "a seal over the hole")?;
    be::sure!(
        matches!(report.unwrap_ref::<Error>(), Some(Error::Gap { expected: 2, found: 3, .. })),
        "…names the hole, got {report:?}"
    )?;
    let rows = be::ok!(edit_rows(pool, page).await, "asking the rows after the refusal")?;
    let seqs: Vec<i64> = rows.iter().map(|(seq, _)| *seq).collect();
    be::eq!(seqs, vec![1, 3], "the rows stay where they were")?;
    let index = be::ok!(segment_rows(pool, page).await, "asking the index after the refusal")?;
    be::empty!(&index, "no segment is indexed")?;
    let key = format!("pages/{page}/00000000000000000001-00000000000000000003.seg");
    be::none!(store.object(&key), "and no object was written")?;
    Ok(())
}

/// The seal's walk starts right after the last sealed edit, not at its own first row: with 1..=2 sealed and
/// row 3 lost by hand, a run 4..=5 does not continue the history and is refused before any object is written.
/// Mutation: starting the walk at the run's own first number — 4..=5 is sealed over the hole.
#[tokio::test]
#[ignore = "database"]
async fn a_seal_that_does_not_continue_the_sealed_history_is_refused() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let store = Arc::new(TestStore::new());
    let journal = journal(pool, Arc::clone(&store), TWO_PER_SEAL);

    let page = PageId::generate();
    for n in 1..=3u8 {
        be::ok!(journal.append(page, author, &blob(n, 10), EditMeta::default()).await, "an append answers")?;
    }
    let answer = be::ok!(journal.seal(page).await, "the first seal answers")?;
    be::some!(answer, "1..=2 is sealed")?;
    sqlx::query("DELETE FROM edits WHERE page_id = $1 AND seq = 3").bind(page.0).execute(pool).await?;
    for n in 4..=5u8 {
        be::ok!(journal.append(page, author, &blob(n, 10), EditMeta::default()).await, "an append answers")?;
    }

    let report = be::err!(journal.seal(page).await, "a seal of 4..=5 after the lost 3")?;
    be::sure!(
        matches!(report.unwrap_ref::<Error>(), Some(Error::Gap { expected: 3, found: 4, .. })),
        "…names the hole after the sealed run, got {report:?}"
    )?;
    let key = format!("pages/{page}/00000000000000000004-00000000000000000005.seg");
    be::none!(store.object(&key), "no object was written")?;
    let index = be::ok!(segment_rows(pool, page).await, "asking the index after the refusal")?;
    be::len!(index, 1, "only the first run is indexed")?;
    Ok(())
}

/// The page's `block_forwards` rows from `from_page`, by the id the block had there.
async fn forward_rows(pool: &PgPool, from_page: PageId) -> erris::Result<Vec<(String, uuid::Uuid, String)>> {
    let rows = sqlx::query_as(
        "SELECT from_block, to_page, to_block FROM block_forwards WHERE from_page = $1 ORDER BY from_block",
    )
    .bind(from_page.0)
    .fetch_all(pool)
    .await?;
    Ok(rows)
}

/// An append carrying two forwards files both, to the edit's page; a second from the same place replaces the
/// first; an append the journal refuses (a `restored_from` naming no earlier edit) files none of its own.
///
/// Mutation this catches: forwards written outside the edit's transaction (the refused append's row stays); a
/// second row instead of the replacement (the primary key refuses it, the append with it); the page bound wrong.
#[tokio::test]
#[ignore = "database"]
async fn an_append_files_its_forwards_in_its_transaction() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let journal = journal(pool, Arc::new(TestStore::new()), SealLimits::default());
    let page = PageId::generate();
    // A move goes into a page the tree holds: one without its row refuses it whole.
    page_row(pool, author, page, "Target").await?;
    let source = PageId::generate();
    let forward = |from: &str, to: &str| {
        Forward { from_page: source, from_block: from.to_owned(), to_block: to.to_owned(), marks: Vec::new() }
    };

    let two = [forward("a", "n1"), forward("b", "n2")];
    let meta = EditMeta { forwards: &two, ..EditMeta::default() };
    be::ok!(journal.append(page, author, &blob(1, 8), meta).await, "an append with two forwards answers")?;
    let rows = forward_rows(pool, source).await?;
    let wanted = vec![("a".to_owned(), page.0, "n1".to_owned()), ("b".to_owned(), page.0, "n2".to_owned())];
    be::eq!(&rows, &wanted, "both forwards filed, each to the edit's page")?;

    let again = [forward("a", "n3")];
    let meta = EditMeta { forwards: &again, ..EditMeta::default() };
    be::ok!(journal.append(page, author, &blob(2, 8), meta).await, "a second move from the same place answers")?;
    let rows = forward_rows(pool, source).await?;
    let wanted = vec![("a".to_owned(), page.0, "n3".to_owned()), ("b".to_owned(), page.0, "n2".to_owned())];
    be::eq!(&rows, &wanted, "the later move replaced the forward, one row still")?;

    let refused = [forward("c", "n4")];
    let meta = EditMeta { restored_from: Some(9), forwards: &refused, ..EditMeta::default() };
    let refusal =
        be::err!(journal.append(page, author, &blob(3, 8), meta).await, "a restore of no earlier edit is refused")?;
    drop(refusal);
    let rows = forward_rows(pool, source).await?;
    be::len!(rows, 2, "the refused append's forward rolled back with it")?;
    Ok(())
}
