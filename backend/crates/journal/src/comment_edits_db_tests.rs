//! A comment's edit (D-035) against a real PostgreSQL: the edit that marks the text a comment hangs on joins the
//! page's newest version without its author or its time (D-019), its thread and first comment stand and fall with
//! it, a seal names the run's last edit that is no comment's (D-032), and the page reads, names and restores through
//! it as through any edit. Every test takes a database of its own from `testkit` and inserts the `users` and `pages`
//! rows it needs; they carry `#[ignore = "database"]` and run under `just test-db`. Times are moved with `age`, never
//! slept through.

use crate::test_store::TestStore;
use crate::{PgJournal, SealLimits, append_in};
use erris::be;
use erris::prelude::*;
use model::id::{CommentId, PageId, ThreadId, UserId};
use model::journal::{EditMeta, Journal, NewThread};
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

/// A page row for the tree, made by `author`, placed by its own id so that several stand side by side: a thread
/// demands one.
async fn page_row(pool: &PgPool, author: UserId, page: PageId) -> erris::Result<()> {
    sqlx::query("INSERT INTO pages (id, position, title, created_by) VALUES ($1, $2, $3, $4)")
        .bind(page.0)
        .bind(page.to_string())
        .bind("Page")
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

/// The newest version's `last_at`, `closed`, name and `restored_from`, the time in microseconds since the epoch.
async fn newest(pool: &PgPool, page: PageId) -> erris::Result<(i64, bool, Option<String>, Option<i64>)> {
    let row: (i64, bool, Option<String>, Option<i64>) = sqlx::query_as(
        "SELECT (extract(epoch FROM last_at) * 1000000)::bigint, closed, name, restored_from FROM versions \
         WHERE page_id = $1 ORDER BY first_seq DESC LIMIT 1",
    )
    .bind(page.0)
    .fetch_one(pool)
    .await?;
    Ok(row)
}

/// A thread on block `block` with fresh ids.
fn thread(block: &str) -> NewThread {
    NewThread {
        id: ThreadId::generate(),
        comment: CommentId::generate(),
        block: block.to_owned(),
        quote: "the words".to_owned(),
        body: "A comment on them".to_owned(),
    }
}

/// The edit of a comment on selected text, opening `thread`.
fn comment(thread: &NewThread) -> EditMeta<'_> {
    EditMeta { comment: Some(thread), ..EditMeta::default() }
}

/// How many rows `table` holds for the page: `edits`, `versions`, `comment_threads` by `page_id`, `comments`
/// through their thread.
async fn count(pool: &PgPool, table: &str, page: PageId) -> erris::Result<i64> {
    let sql = match table {
        "comments" => {
            "SELECT count(*) FROM comments c JOIN comment_threads t ON t.id = c.thread_id WHERE t.page_id = $1"
        }
        "edits" => "SELECT count(*) FROM edits WHERE page_id = $1",
        "versions" => "SELECT count(*) FROM versions WHERE page_id = $1",
        "comment_threads" => "SELECT count(*) FROM comment_threads WHERE page_id = $1",
        _ => return Err(erris::report!("no count for table `{table}`")),
    };
    let counted: i64 = sqlx::query_scalar(sql).bind(page.0).fetch_one(pool).await?;
    Ok(counted)
}

/// Ana edits; a minute later Ben comments on her words: one version `(1, 2, [Ana], None)` whose `last_at` is still
/// Ana's edit's.
///
/// Mutation this catches: `EXTEND_VERSION` used for a comment (Ben listed, `last_at` moved to the comment's time).
#[tokio::test]
#[ignore = "database"]
async fn a_comments_edit_joins_the_newest_version_without_its_author_or_its_time() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ana = member(pool).await?;
    let ben = member(pool).await?;
    let journal = journal(pool, Arc::new(TestStore::new()), SealLimits::default());
    let page = PageId::generate();
    page_row(pool, ana, page).await?;
    be::ok!(journal.append(page, ana, &blob(1, 4), EditMeta::default()).await, "Ana's edit answers")?;
    be::ok!(age(pool, page, 1, 1).await, "ageing the version")?;
    let (before, ..) = be::ok!(newest(pool, page).await, "reading the version's end")?;

    let on = thread("b1");
    be::ok!(journal.append(page, ben, &blob(2, 4), comment(&on)).await, "Ben's comment answers")?;
    let versions = be::ok!(rows(pool, page).await, "asking the page's versions")?;
    be::eq!(versions, vec![(1, 2, vec![ana.0], None)], "the comment joined Ana's version, Ben not listed")?;
    let (after, ..) = be::ok!(newest(pool, page).await, "reading the version's end again")?;
    be::eq!(after, before, "the version's time stays Ana's edit's")?;
    Ok(())
}

/// A comment joins the newest version whatever it is: paused for 30 minutes, named, or a restore. No version opens;
/// `last_seq` moves; the name, `closed` and `restored_from` stay.
///
/// Mutation this catches: any of `EXTEND_VERSION`'s conditions (the pause, the cap, `closed`, the restore) kept in
/// `JOIN_VERSION` (the comment would open a version of its own).
#[tokio::test]
#[ignore = "database"]
async fn a_comments_edit_joins_a_paused_a_named_and_a_restored_version() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ana = member(pool).await?;
    let ben = member(pool).await?;
    let journal = journal(pool, Arc::new(TestStore::new()), SealLimits::default());

    let paused = PageId::generate();
    page_row(pool, ana, paused).await?;
    be::ok!(journal.append(paused, ana, &blob(1, 4), EditMeta::default()).await, "an edit answers")?;
    be::ok!(age(pool, paused, 30, 30).await, "ageing the version")?;
    let on = thread("b1");
    be::ok!(journal.append(paused, ben, &blob(2, 4), comment(&on)).await, "a comment answers")?;
    let versions = be::ok!(rows(pool, paused).await, "asking the paused page's versions")?;
    be::eq!(versions, vec![(1, 2, vec![ana.0], None)], "the paused version took the comment")?;

    let named = PageId::generate();
    page_row(pool, ana, named).await?;
    be::ok!(journal.append(named, ana, &blob(1, 4), EditMeta::default()).await, "an edit answers")?;
    let answer = be::ok!(journal.name_version(named, 1, Some("Draft"), ana).await, "the name answers")?;
    be::some!(answer, "the history holds edit 1")?;
    let on = thread("b1");
    be::ok!(journal.append(named, ben, &blob(2, 4), comment(&on)).await, "a comment answers")?;
    let versions = be::ok!(rows(pool, named).await, "asking the named page's versions")?;
    be::eq!(versions, vec![(1, 2, vec![ana.0], None)], "the named version took the comment")?;
    let (_at, closed, name, _from) = be::ok!(newest(pool, named).await, "reading the named version")?;
    be::sure!(closed, "the version stays closed")?;
    be::eq!(name.as_deref(), Some("Draft"), "and keeps its name")?;

    let restored = PageId::generate();
    page_row(pool, ana, restored).await?;
    be::ok!(journal.append(restored, ana, &blob(1, 4), EditMeta::default()).await, "an edit answers")?;
    let meta = EditMeta { restored_from: Some(1), ..EditMeta::default() };
    be::ok!(journal.append(restored, ana, &blob(2, 4), meta).await, "a restore answers")?;
    let on = thread("b1");
    be::ok!(journal.append(restored, ben, &blob(3, 4), comment(&on)).await, "a comment answers")?;
    let versions = be::ok!(rows(pool, restored).await, "asking the restored page's versions")?;
    be::eq!(
        versions,
        vec![(1, 1, vec![ana.0], None), (2, 3, vec![ana.0], Some(1))],
        "the restore took the comment and stays a restore"
    )?;
    Ok(())
}

/// The pause after a comment counts from the last typing: edit, three minutes, comment, edit → two versions, the
/// first ending at the comment. Edit, comment, edit at once → one version. A named version, a comment, an edit → the
/// edit opens a new one.
///
/// Mutation this catches: `last_at` moved by a comment (the third edit would extend the first version); a comment
/// reopening a closed version (the edit after it would extend the named one); a comment leaving the next edit unable
/// to extend (`last_seq` not moved: the burst would split in two).
#[tokio::test]
#[ignore = "database"]
async fn typing_after_a_comment_counts_its_pause_from_the_last_typing() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ana = member(pool).await?;
    let ben = member(pool).await?;
    let journal = journal(pool, Arc::new(TestStore::new()), SealLimits::default());

    let page = PageId::generate();
    page_row(pool, ana, page).await?;
    be::ok!(journal.append(page, ana, &blob(1, 4), EditMeta::default()).await, "an edit answers")?;
    be::ok!(age(pool, page, 3, 3).await, "ageing the version")?;
    let on = thread("b1");
    be::ok!(journal.append(page, ben, &blob(2, 4), comment(&on)).await, "a comment answers")?;
    be::ok!(journal.append(page, ana, &blob(3, 4), EditMeta::default()).await, "the next edit answers")?;
    let versions = be::ok!(rows(pool, page).await, "asking the page's versions")?;
    be::eq!(
        versions,
        vec![(1, 2, vec![ana.0], None), (3, 3, vec![ana.0], None)],
        "the pause counted from Ana's typing: the comment ends the first version, the edit opens the next"
    )?;

    let burst = PageId::generate();
    page_row(pool, ana, burst).await?;
    be::ok!(journal.append(burst, ana, &blob(1, 4), EditMeta::default()).await, "an edit answers")?;
    let on = thread("b1");
    be::ok!(journal.append(burst, ben, &blob(2, 4), comment(&on)).await, "a comment answers")?;
    be::ok!(journal.append(burst, ana, &blob(3, 4), EditMeta::default()).await, "the next edit answers")?;
    let versions = be::ok!(rows(pool, burst).await, "asking the burst's versions")?;
    be::eq!(versions, vec![(1, 3, vec![ana.0], None)], "one burst, one version, the comment inside it")?;

    let named = PageId::generate();
    page_row(pool, ana, named).await?;
    be::ok!(journal.append(named, ana, &blob(1, 4), EditMeta::default()).await, "an edit answers")?;
    let answer = be::ok!(journal.name_version(named, 1, Some("Draft"), ana).await, "the name answers")?;
    be::some!(answer, "the history holds edit 1")?;
    let on = thread("b1");
    be::ok!(journal.append(named, ben, &blob(2, 4), comment(&on)).await, "a comment answers")?;
    be::ok!(journal.append(named, ana, &blob(3, 4), EditMeta::default()).await, "the next edit answers")?;
    let versions = be::ok!(rows(pool, named).await, "asking the named page's versions")?;
    be::eq!(
        versions,
        vec![(1, 2, vec![ana.0], None), (3, 3, vec![ana.0], None)],
        "the comment did not reopen the named version"
    )?;
    Ok(())
}

/// A comment's append stores its thread (page, block, quote) and first comment (author, body). The same thread again
/// is refused, and so is a new thread whose comment's id is taken: either refusal leaves the head, the edits, the
/// versions and both tables as they were.
///
/// Mutation this catches: the inserts outside the edit's transaction (the refused edit's thread, or the edit itself,
/// would stay); a refused thread leaving its mark (the edit row and its number kept).
#[tokio::test]
#[ignore = "database"]
async fn the_thread_and_its_comment_stand_only_with_the_edit() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ana = member(pool).await?;
    let ben = member(pool).await?;
    let journal = journal(pool, Arc::new(TestStore::new()), SealLimits::default());
    let page = PageId::generate();
    page_row(pool, ana, page).await?;
    be::ok!(journal.append(page, ana, &blob(1, 4), EditMeta::default()).await, "an edit answers")?;
    let on = thread("b1");
    be::ok!(journal.append(page, ben, &blob(2, 4), comment(&on)).await, "a comment answers")?;

    let stored: (Uuid, Option<String>, Option<String>) =
        sqlx::query_as("SELECT page_id, block_id, quote FROM comment_threads WHERE id = $1")
            .bind(on.id.0)
            .fetch_one(pool)
            .await?;
    be::eq!(stored, (page.0, Some("b1".to_owned()), Some("the words".to_owned())), "the thread stands")?;
    let first: (Uuid, Uuid, String) = sqlx::query_as("SELECT thread_id, author, body FROM comments WHERE id = $1")
        .bind(on.comment.0)
        .fetch_one(pool)
        .await?;
    be::eq!(first, (on.id.0, ben.0, "A comment on them".to_owned()), "its first comment is the commenter's")?;

    let refused = be::err!(journal.append(page, ben, &blob(3, 4), comment(&on)).await, "the same thread is refused")?;
    drop(refused);
    let taken = NewThread { id: ThreadId::generate(), ..on.clone() };
    let refused = be::err!(
        journal.append(page, ben, &blob(4, 4), comment(&taken)).await,
        "a thread whose comment's id is taken is refused"
    )?;
    drop(refused);

    let head: i64 =
        sqlx::query_scalar("SELECT last_seq FROM page_heads WHERE page_id = $1").bind(page.0).fetch_one(pool).await?;
    be::eq!(head, 2, "the refusals burned no number")?;
    be::eq!(count(pool, "edits", page).await?, 2, "no refused edit stands")?;
    let versions = be::ok!(rows(pool, page).await, "asking the page's versions")?;
    be::eq!(versions, vec![(1, 2, vec![ana.0], None)], "the version stands as it was")?;
    be::eq!(count(pool, "comment_threads", page).await?, 1, "one thread, the first")?;
    be::eq!(count(pool, "comments", page).await?, 1, "one comment, the first")?;
    Ok(())
}

/// An edit carrying both a comment and a restore is refused before anything is written: no edit, no number, no
/// thread.
///
/// Mutation this catches: the check dropped (the comment's edit stored and its restore's marker lost); the check made
/// after the edit row is written (a number burned in a transaction the caller may still commit).
#[tokio::test]
#[ignore = "database"]
async fn an_edit_both_a_comment_and_a_restore_is_refused() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ana = member(pool).await?;
    let journal = journal(pool, Arc::new(TestStore::new()), SealLimits::default());
    let page = PageId::generate();
    page_row(pool, ana, page).await?;
    be::ok!(journal.append(page, ana, &blob(1, 4), EditMeta::default()).await, "an edit answers")?;
    let on = thread("b1");

    let mut tx = pool.begin().await?;
    let meta = EditMeta { restored_from: Some(1), ..comment(&on) };
    let refused = be::err!(append_in(&mut tx, page, ana, &blob(2, 4), meta).await, "a comment and a restore")?;
    drop(refused);
    tx.commit().await?;

    let head: i64 =
        sqlx::query_scalar("SELECT last_seq FROM page_heads WHERE page_id = $1").bind(page.0).fetch_one(pool).await?;
    be::eq!(head, 1, "no number taken, even in a transaction committed after the refusal")?;
    be::eq!(count(pool, "edits", page).await?, 1, "no edit stored")?;
    be::eq!(count(pool, "comment_threads", page).await?, 0, "no thread")?;
    Ok(())
}

/// A name given by a number read before the comment covers the comment's edit too: edits 1 and 2, comment 3, a name
/// at 2 answers the version ending at 3.
///
/// Mutation this catches: the comment left outside the version it joined (`last_seq` not moved: the name would answer
/// 2, and edit 3 would belong to no version).
#[tokio::test]
#[ignore = "database"]
async fn a_name_given_by_an_older_number_covers_the_comments_edit() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ana = member(pool).await?;
    let ben = member(pool).await?;
    let journal = journal(pool, Arc::new(TestStore::new()), SealLimits::default());
    let page = PageId::generate();
    page_row(pool, ana, page).await?;
    be::ok!(journal.append(page, ana, &blob(1, 4), EditMeta::default()).await, "an edit answers")?;
    be::ok!(journal.append(page, ana, &blob(2, 4), EditMeta::default()).await, "an edit answers")?;
    let on = thread("b1");
    be::ok!(journal.append(page, ben, &blob(3, 4), comment(&on)).await, "a comment answers")?;

    let answer = be::ok!(journal.name_version(page, 2, Some("Draft"), ana).await, "the name answers")?;
    let named = be::some!(answer, "the history holds edit 2")?;
    be::eq!((named.first_seq, named.last_seq), (1, 3), "the named version runs through the comment's edit")?;
    Ok(())
}

/// A seal names the run's last edit that is no comment's: Ana edits, Ben comments, seal → `last_by` Ana and
/// `last_at` edit 1's time. Ben comments again, seal → that run names nobody (`last_at`, `last_by` NULL). The page
/// loads its three payloads in order.
///
/// Mutation this catches: the run's last row read whatever it is (Ben, the comment's time); a run of comments
/// refused by the seal (the table's NOT NULL kept, or the lateral read as an inner join).
#[tokio::test]
#[ignore = "database"]
async fn a_seal_names_its_last_edit_that_is_no_comments() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ana = member(pool).await?;
    let ben = member(pool).await?;
    let journal = journal(pool, Arc::new(TestStore::new()), SealLimits::default());
    let page = PageId::generate();
    page_row(pool, ana, page).await?;
    let payloads = vec![blob(1, 8), blob(2, 8), blob(3, 8)];
    let first = thread("b1");
    let second = thread("b2");
    be::ok!(journal.append(page, ana, &blob(1, 8), EditMeta::default()).await, "Ana's edit answers")?;
    be::ok!(journal.append(page, ben, &blob(2, 8), comment(&first)).await, "Ben's comment answers")?;
    let typed_at: i64 = sqlx::query_scalar(
        "SELECT (extract(epoch FROM at) * 1000000)::bigint FROM edits WHERE page_id = $1 AND seq = 1",
    )
    .bind(page.0)
    .fetch_one(pool)
    .await?;

    let answer = be::ok!(journal.seal(page).await, "the first seal answers")?;
    let sealed = be::some!(answer, "two edits to seal")?;
    be::eq!((sealed.first_seq, sealed.last_seq), (1, 2), "the run holds the edit and the comment")?;
    let named: (Option<i64>, Option<Uuid>) = sqlx::query_as(
        "SELECT (extract(epoch FROM last_at) * 1000000)::bigint, last_by FROM segments \
         WHERE page_id = $1 AND first_seq = 1",
    )
    .bind(page.0)
    .fetch_one(pool)
    .await?;
    be::eq!(named, (Some(typed_at), Some(ana.0)), "the run names Ana's edit, not Ben's comment")?;

    be::ok!(journal.append(page, ben, &blob(3, 8), comment(&second)).await, "Ben's second comment answers")?;
    let answer = be::ok!(journal.seal(page).await, "the second seal answers")?;
    let sealed = be::some!(answer, "one edit to seal")?;
    be::eq!((sealed.first_seq, sealed.last_seq), (3, 3), "the run holds the comment alone")?;
    let nobody: (Option<i64>, Option<Uuid>) = sqlx::query_as(
        "SELECT (extract(epoch FROM last_at) * 1000000)::bigint, last_by FROM segments \
         WHERE page_id = $1 AND first_seq = 3",
    )
    .bind(page.0)
    .fetch_one(pool)
    .await?;
    be::eq!(nobody, (None, None), "a run of nothing but a comment names no edit")?;

    let loaded = be::ok!(journal.load(page).await, "the page loads across both runs")?;
    be::eq!(loaded, payloads, "every payload, the comments' included, in order")?;
    Ok(())
}

/// The page reads and restores through a comment's edit: edit, comment, edit → the page through edit 2 is the first
/// two payloads, and a restore of edit 2 is stored as a version of its own.
///
/// Mutation this catches: a comment's edit skipped by a replay; its number refused as a restore's source.
#[tokio::test]
#[ignore = "database"]
async fn the_page_reads_and_restores_through_a_comments_edit() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ana = member(pool).await?;
    let ben = member(pool).await?;
    let journal = journal(pool, Arc::new(TestStore::new()), SealLimits::default());
    let page = PageId::generate();
    page_row(pool, ana, page).await?;
    let on = thread("b1");
    be::ok!(journal.append(page, ana, &blob(1, 4), EditMeta::default()).await, "an edit answers")?;
    be::ok!(journal.append(page, ben, &blob(2, 4), comment(&on)).await, "a comment answers")?;
    be::ok!(journal.append(page, ana, &blob(3, 4), EditMeta::default()).await, "an edit answers")?;

    let through = be::ok!(journal.load_through(page, 2).await, "the page loads through the comment")?;
    let through = be::some!(through, "the history holds edit 2")?;
    be::eq!(through, vec![blob(1, 4), blob(2, 4)], "the edit and the comment's edit, in order")?;

    let meta = EditMeta { restored_from: Some(2), ..EditMeta::default() };
    be::ok!(journal.append(page, ana, &blob(4, 4), meta).await, "a restore of the comment's edit answers")?;
    let versions = be::ok!(rows(pool, page).await, "asking the page's versions")?;
    be::eq!(
        versions,
        vec![(1, 3, vec![ana.0], None), (4, 4, vec![ana.0], Some(2))],
        "the restore is a version of its own"
    )?;
    Ok(())
}

/// A comment lands right behind a name: a trigger of the test's own moves the named version's end by one the moment
/// the name is written, as a comment's edit committed just after it does. The answer is still the version named, with
/// its name; read back by its old end, it would be the version before it, or none.
///
/// Mutation this catches: the answer read by a second statement that looks the version up by the end the first one
/// returned.
#[tokio::test]
#[ignore = "database"]
async fn a_name_answers_its_own_version_when_a_comment_lands_behind_it() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ana = member(pool).await?;
    let journal = journal(pool, Arc::new(TestStore::new()), SealLimits::default());
    let page = PageId::generate();
    be::ok!(journal.append(page, ana, &blob(1, 4), EditMeta::default()).await, "an edit answers")?;
    age(pool, page, 30, 30).await?;
    be::ok!(journal.append(page, ana, &blob(2, 4), EditMeta::default()).await, "an edit opens a second version")?;
    sqlx::query(
        "CREATE FUNCTION comment_behind() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN \
         UPDATE versions SET last_seq = last_seq + 1 WHERE page_id = NEW.page_id AND first_seq = NEW.first_seq; \
         RETURN NULL; END $$",
    )
    .execute(pool)
    .await?;
    sqlx::query(
        "CREATE TRIGGER comment_behind AFTER UPDATE OF name ON versions FOR EACH ROW EXECUTE FUNCTION comment_behind()",
    )
    .execute(pool)
    .await?;

    let answer = be::ok!(journal.name_version(page, 2, Some("Draft"), ana).await, "the name answers")?;
    let named = be::some!(answer, "the history holds edit 2")?;
    be::eq!(named.first_seq, 2, "the version answered is the one named")?;
    be::eq!(named.name.map(|name| name.text).as_deref(), Some("Draft"), "with the name it was given")?;
    let ends: i64 = sqlx::query_scalar("SELECT last_seq FROM versions WHERE page_id = $1 AND first_seq = 2")
        .bind(page.0)
        .fetch_one(pool)
        .await?;
    be::eq!(ends, 3, "and its end did move behind the name")?;
    Ok(())
}

/// A comment on selected text whose body names Ben and its own author Ana: one `inbox` row, Ben's, a mention, written
/// with the edit. The same thread sent again is refused, and leaves no row more.
///
/// Mutation this catches: the entries not written by the edit's transaction (no row would stand); the author's own
/// name told (a second row, Ana's); a refused append leaving an entry behind.
#[tokio::test]
#[ignore = "database"]
async fn a_name_in_a_text_comment_is_told_with_the_edit() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ana = member(pool).await?;
    let ben = member(pool).await?;
    let journal = journal(pool, Arc::new(TestStore::new()), SealLimits::default());
    let page = PageId::generate();
    page_row(pool, ana, page).await?;
    let on = NewThread { body: format!("For @[{}], says @[{}]", ben.0, ana.0), ..thread("b1") };
    be::ok!(journal.append(page, ana, &blob(1, 4), comment(&on)).await, "a comment naming Ben answers")?;

    let told: Vec<(Uuid, bool)> = sqlx::query_as("SELECT user_id, mention FROM inbox WHERE comment_id = $1")
        .bind(on.comment.0)
        .fetch_all(pool)
        .await?;
    be::eq!(told, vec![(ben.0, true)], "Ben is told, as named; Ana is not")?;

    let refused = be::err!(journal.append(page, ana, &blob(2, 4), comment(&on)).await, "the same thread is refused")?;
    drop(refused);
    let rows: i64 = sqlx::query_scalar("SELECT count(*) FROM inbox").fetch_one(pool).await?;
    be::eq!(rows, 1, "the refusal left no entry")?;
    Ok(())
}
