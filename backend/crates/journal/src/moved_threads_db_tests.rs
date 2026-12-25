//! A move's threads (D-022, D-035) against a real PostgreSQL: the threads of a moved block, and those its text marks,
//! go to the block's new place in the edit's own transaction, and nothing else goes. Every test takes a database of
//! its own from `testkit` and inserts the `users`, `pages` and `comment_threads` rows it needs; they carry
//! `#[ignore = "database"]` and run under `just test-db`.

use crate::test_store::TestStore;
use crate::{PgJournal, SealLimits, append_in};
use erris::be;
use erris::prelude::*;
use model::id::{PageId, ThreadId, UserId};
use model::journal::{EditMeta, Forward, Journal};
use sqlx::PgPool;
use std::sync::Arc;
use testkit::Database;
use uuid::Uuid;

/// A member to author edits and resolve threads.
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

/// A page row for the tree, placed by its own id so that several stand side by side: a thread demands one.
async fn page_row(pool: &PgPool, author: UserId) -> erris::Result<PageId> {
    let page = PageId::generate();
    sqlx::query("INSERT INTO pages (id, position, title, created_by) VALUES ($1, $2, $3, $4)")
        .bind(page.0)
        .bind(page.to_string())
        .bind("Page")
        .bind(author.0)
        .execute(pool)
        .await?;
    Ok(page)
}

/// A thread on `page`: on the page itself (`block` `None`), on a block, or about a text of one (`quote`); resolved by
/// `resolved` when given. Its time lies in the past, so that a move rewriting it would show.
async fn thread(
    pool: &PgPool,
    page: PageId,
    block: Option<&str>,
    quote: Option<&str>,
    resolved: Option<UserId>,
) -> erris::Result<ThreadId> {
    let id = ThreadId::generate();
    sqlx::query(
        "INSERT INTO comment_threads (id, page_id, block_id, quote, created_at, resolved_at, resolved_by)
         VALUES ($1, $2, $3, $4, now() - interval '1 day', CASE WHEN $5::uuid IS NULL THEN NULL ELSE now() END, $5)",
    )
    .bind(id.0)
    .bind(page.0)
    .bind(block)
    .bind(quote)
    .bind(resolved.map(|by| by.0))
    .execute(pool)
    .await?;
    Ok(id)
}

/// Where a thread stands and what it holds: page, block, quote, creation and resolution time as text.
type Row = (Uuid, Option<String>, Option<String>, String, Option<String>);

/// The thread's row as [`Row`] reads it.
async fn row(pool: &PgPool, id: ThreadId) -> erris::Result<Row> {
    let row = sqlx::query_as(
        "SELECT page_id, block_id, quote, created_at::text, resolved_at::text FROM comment_threads WHERE id = $1",
    )
    .bind(id.0)
    .fetch_one(pool)
    .await?;
    Ok(row)
}

/// `before` with the place a move gave it: everything else as it was.
fn moved(before: &Row, page: PageId, block: &str) -> Row {
    let (_, _, quote, created, resolved) = before.clone();
    (page.0, Some(block.to_owned()), quote, created, resolved)
}

/// A payload of `len` bytes, distinct for distinct seeds.
fn blob(seed: u8, len: usize) -> Vec<u8> {
    (0..len).map(|i| seed.saturating_add(i as u8)).collect()
}

/// A journal on this pool, with a store that is never sealed into.
fn journal(pool: &PgPool) -> Arc<PgJournal<TestStore>> {
    Arc::new(PgJournal::new(pool.clone(), Arc::new(TestStore::new()), SealLimits::default()))
}

/// The forward of block `from_block` of `from_page` to `to_block`, bringing `marks`.
fn forward(from_page: PageId, from_block: &str, to_block: &str, marks: &[ThreadId]) -> Forward {
    Forward { from_page, from_block: from_block.to_owned(), to_block: to_block.to_owned(), marks: marks.to_vec() }
}

/// The threads of one source page, one of each kind a move must tell apart.
struct Threads {
    /// On `b1`.
    on_block: ThreadId,
    /// On `b1`, resolved.
    resolved: ThreadId,
    /// About a text of `b1` whose mark the move brings.
    text_moved: ThreadId,
    /// About a text of `b1` whose mark the move does not bring: the text was deleted before.
    text_left: ThreadId,
    /// Made on a text of `b2` whose mark now stands in `b1`: the text moved between the blocks.
    text_from_other: ThreadId,
    /// On `b2`.
    other_block: ThreadId,
    /// On the page itself.
    page: ThreadId,
}

impl Threads {
    async fn on(pool: &PgPool, page: PageId, by: UserId) -> erris::Result<Self> {
        Ok(Self {
            on_block: thread(pool, page, Some("b1"), None, None).await?,
            resolved: thread(pool, page, Some("b1"), None, Some(by)).await?,
            text_moved: thread(pool, page, Some("b1"), Some("moved words"), None).await?,
            text_left: thread(pool, page, Some("b1"), Some("deleted words"), None).await?,
            text_from_other: thread(pool, page, Some("b2"), Some("carried words"), None).await?,
            other_block: thread(pool, page, Some("b2"), None, None).await?,
            page: thread(pool, page, None, None, None).await?,
        })
    }

    /// Every thread, in the order of the fields.
    fn all(&self) -> [ThreadId; 7] {
        [
            self.on_block,
            self.resolved,
            self.text_moved,
            self.text_left,
            self.text_from_other,
            self.other_block,
            self.page,
        ]
    }

    /// The threads that go with `b1`.
    fn going(&self) -> [ThreadId; 4] {
        [self.on_block, self.resolved, self.text_moved, self.text_from_other]
    }

    /// The marks `b1`'s text brings.
    fn marks(&self) -> [ThreadId; 2] {
        [self.text_moved, self.text_from_other]
    }
}

/// Every thread's row, in the order of `ids`.
async fn rows(pool: &PgPool, ids: &[ThreadId]) -> erris::Result<Vec<Row>> {
    let mut out = Vec::new();
    for id in ids {
        out.push(row(pool, *id).await?);
    }
    Ok(out)
}

/// A move of `b1` from S to T as `n1` takes the threads on `b1`, a resolved one among them, and those whose marks its
/// text brings, wherever on S they were made; each keeps its quote, its time and its resolution. A thread about a text
/// of `b1` whose mark is not brought, the threads of `b2` and the page's own stay on S, and those of another page's
/// block of the same id `b1` stay there, one whose mark the moved text holds among them.
///
/// Mutation this catches: every thread of the block taken, its text's included; only the threads by `block_id` taken;
/// the page's own taken; a resolved one left; the quote, time or resolution rewritten; the page the block left not
/// compared (`page_id = from_page` missing), so another page's threads are pulled off it.
#[tokio::test]
#[ignore = "database"]
async fn a_moved_block_takes_its_threads() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let source = page_row(pool, author).await?;
    let target = page_row(pool, author).await?;
    let threads = Threads::on(pool, source, author).await?;
    let before = rows(pool, &threads.all()).await?;
    let bystander = page_row(pool, author).await?;
    let elsewhere = [
        thread(pool, bystander, Some("b1"), None, None).await?,
        thread(pool, bystander, Some("b1"), Some("pasted words"), None).await?,
    ];
    let elsewhere_before = rows(pool, &elsewhere).await?;
    let journal = journal(pool);

    let [_, pasted] = elsewhere;
    let marks: Vec<ThreadId> = threads.marks().into_iter().chain([pasted]).collect();
    let forwards = [forward(source, "b1", "n1", &marks)];
    let meta = EditMeta { forwards: &forwards, ..EditMeta::default() };
    be::ok!(journal.append(target, author, &blob(1, 8), meta).await, "the move is stored")?;
    be::eq!(&rows(pool, &elsewhere).await?, &elsewhere_before, "another page's threads stay on it")?;

    let going = threads.going();
    let after = rows(pool, &threads.all()).await?;
    for ((id, was), now) in threads.all().iter().zip(&before).zip(&after) {
        let goes = going.contains(id);
        let wanted = if goes { moved(was, target, "n1") } else { was.clone() };
        be::eq!(now, &wanted, "thread {id}: {}", if goes { "on the moved block" } else { "where it was" })?;
    }
    Ok(())
}

/// A move whose transaction rolls back after its last statement leaves every thread on S; the same move then stored
/// takes them to T.
///
/// Mutation this catches: the threads moved outside the edit's transaction.
#[tokio::test]
#[ignore = "database"]
async fn a_move_rolled_back_leaves_the_threads() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let source = page_row(pool, author).await?;
    let target = page_row(pool, author).await?;
    let threads = Threads::on(pool, source, author).await?;
    let before = rows(pool, &threads.all()).await?;
    let journal = journal(pool);
    let forwards = [forward(source, "b1", "n1", &threads.marks())];

    let meta = EditMeta { forwards: &forwards, ..EditMeta::default() };
    let mut tx = pool.begin().await?;
    append_in(&mut tx, target, author, &blob(1, 8), meta).await?;
    tx.rollback().await?;
    be::eq!(&rows(pool, &threads.all()).await?, &before, "every thread stays on S, as it was")?;

    let meta = EditMeta { forwards: &forwards, ..EditMeta::default() };
    be::ok!(journal.append(target, author, &blob(2, 8), meta).await, "the same move, stored")?;
    for id in threads.going() {
        let (page, block, ..) = row(pool, id).await?;
        be::eq!((page, block.as_deref()), (target.0, Some("n1")), "thread {id} went with the stored move")?;
    }
    Ok(())
}

/// A second move of the same block from S, to R, finds its threads gone to T and takes none; a move from T, where the
/// first one put the block, takes them on to R.
///
/// Mutation this catches: the page a marked thread left not compared (`page_id = from_page` missing in
/// `MOVE_TEXT_THREADS`), so a stale or forged forward pulls it off the page holding it.
#[tokio::test]
#[ignore = "database"]
async fn a_second_move_of_the_same_block_takes_nothing() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let source = page_row(pool, author).await?;
    let target = page_row(pool, author).await?;
    let third = page_row(pool, author).await?;
    let threads = Threads::on(pool, source, author).await?;
    let journal = journal(pool);
    let marks = threads.marks();

    let first = [forward(source, "b1", "n1", &marks)];
    let meta = EditMeta { forwards: &first, ..EditMeta::default() };
    be::ok!(journal.append(target, author, &blob(1, 8), meta).await, "the first move is stored")?;
    let on_target = rows(pool, &threads.going()).await?;

    let again = [forward(source, "b1", "n9", &marks)];
    let meta = EditMeta { forwards: &again, ..EditMeta::default() };
    be::ok!(journal.append(third, author, &blob(2, 8), meta).await, "the second move from S is stored")?;
    be::eq!(&rows(pool, &threads.going()).await?, &on_target, "the threads stay on T")?;

    let onward = [forward(target, "n1", "n2", &marks)];
    let meta = EditMeta { forwards: &onward, ..EditMeta::default() };
    be::ok!(journal.append(third, author, &blob(3, 8), meta).await, "the move from T is stored")?;
    for id in threads.going() {
        let (page, block, ..) = row(pool, id).await?;
        be::eq!((page, block.as_deref()), (third.0, Some("n2")), "thread {id} went on from T")?;
    }
    Ok(())
}

/// A move into a page the tree no longer holds is refused: no edit of it is stored, and the threads stay on S.
///
/// Mutation this catches: the failed re-homing swallowed and the edit kept, so the blocks stand in the target while
/// their threads stay behind.
#[tokio::test]
#[ignore = "database"]
async fn a_page_that_is_gone_refuses_the_move() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let source = page_row(pool, author).await?;
    let gone = PageId::generate();
    let threads = Threads::on(pool, source, author).await?;
    let before = rows(pool, &threads.all()).await?;
    let journal = journal(pool);

    let forwards = [forward(source, "b1", "n1", &threads.marks())];
    let meta = EditMeta { forwards: &forwards, ..EditMeta::default() };
    let refusal =
        be::err!(journal.append(gone, author, &blob(1, 8), meta).await, "a move into a page that is gone is refused")?;
    drop(refusal);
    let edits: i64 =
        sqlx::query_scalar("SELECT count(*) FROM edits WHERE page_id = $1").bind(gone.0).fetch_one(pool).await?;
    be::eq!(edits, 0, "no edit of the gone page stored")?;
    be::eq!(&rows(pool, &threads.all()).await?, &before, "every thread stays on S")?;
    Ok(())
}

/// A move into a page the tree no longer holds is refused even when it takes no thread along: no edit and no forward
/// of it is stored.
///
/// Mutation this catches: the page's row checked only by the threads' foreign key (a move of a block without threads
/// would be stored, its forward pointing into a page nobody can open).
#[tokio::test]
#[ignore = "database"]
async fn a_page_that_is_gone_refuses_a_move_without_threads() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let source = page_row(pool, author).await?;
    let gone = PageId::generate();
    let journal = journal(pool);

    let forwards = [forward(source, "lonely", "n1", &[])];
    let meta = EditMeta { forwards: &forwards, ..EditMeta::default() };
    let refusal =
        be::err!(journal.append(gone, author, &blob(1, 8), meta).await, "a move into a page that is gone is refused")?;
    drop(refusal);
    let edits: i64 =
        sqlx::query_scalar("SELECT count(*) FROM edits WHERE page_id = $1").bind(gone.0).fetch_one(pool).await?;
    be::eq!(edits, 0, "no edit of the gone page stored")?;
    let forwarded: i64 = sqlx::query_scalar("SELECT count(*) FROM block_forwards WHERE from_page = $1")
        .bind(source.0)
        .fetch_one(pool)
        .await?;
    be::eq!(forwarded, 0, "no forward filed")?;
    Ok(())
}

/// An Inbox entry of a page's text where the move found it: `(page, block, created_at, read_at)` as text.
type Told = (Uuid, String, String, Option<String>);

/// `member`'s entry about the text of `block` of `page`, told in the past, read then when `read`; answers its id.
async fn told_on(
    pool: &PgPool,
    page: PageId,
    block: &str,
    member: UserId,
    by: UserId,
    read: bool,
) -> erris::Result<Uuid> {
    let id: Uuid = sqlx::query_scalar(
        "INSERT INTO inbox (page_id, block_id, user_id, author, mention, created_at, read_at)
         VALUES ($1, $2, $3, $4, true, now() - interval '1 day', CASE WHEN $5 THEN now() - interval '1 hour' END)
         RETURNING id",
    )
    .bind(page.0)
    .bind(block)
    .bind(member.0)
    .bind(by.0)
    .bind(read)
    .fetch_one(pool)
    .await?;
    Ok(id)
}

/// The entries' rows as [`Told`] reads them, in the order of `ids`.
async fn told_rows(pool: &PgPool, ids: &[Uuid]) -> erris::Result<Vec<Told>> {
    let mut out = Vec::new();
    for id in ids {
        let row: Told =
            sqlx::query_as("SELECT page_id, block_id, created_at::text, read_at::text FROM inbox WHERE id = $1")
                .bind(id)
                .fetch_one(pool)
                .await?;
        out.push(row);
    }
    Ok(out)
}

/// A move of `b1` from S to T as `n1` takes the entries of `b1`'s text, Ann's read one, Ben's unread one and Ann's
/// reminder beside her name, each keeping its id, its time, its moment and whether it was read; Ann's entry of `b2` and
/// of another page's `b1` stay. An edit with
/// two forwards from one block, `b3`, is refused whole by the forwards' own key before any move, and its entry stays.
///
/// Mutation this catches: the Inbox left out of the move (the entries stay on S); the page the block left not compared
/// (another page's `b1` pulled along); `read_at` or `created_at` rewritten by the move; a reminder's entry left behind
/// or its moment lost.
#[tokio::test]
#[ignore = "database"]
async fn a_moved_block_takes_its_inbox_entries() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = member(pool).await?;
    let ben = member(pool).await?;
    let source = page_row(pool, ann).await?;
    let target = page_row(pool, ann).await?;
    let bystander = page_row(pool, ann).await?;
    let ann_b1 = told_on(pool, source, "b1", ann, ben, true).await?;
    let ben_b1 = told_on(pool, source, "b1", ben, ann, false).await?;
    let reminded: Uuid = sqlx::query_scalar(
        "INSERT INTO inbox (page_id, block_id, user_id, mention, created_at, remind_at, remind_date)
         VALUES ($1, 'b1', $2, false, now() - interval '1 day', now() - interval '1 day', '2026-12-24')
         RETURNING id",
    )
    .bind(source.0)
    .bind(ann.0)
    .fetch_one(pool)
    .await?;
    let ann_b2 = told_on(pool, source, "b2", ann, ben, false).await?;
    let elsewhere = told_on(pool, bystander, "b1", ann, ben, false).await?;
    let ids = [ann_b1, ben_b1, reminded, ann_b2, elsewhere];
    let moment: Option<String> =
        sqlx::query_scalar("SELECT remind_at::text FROM inbox WHERE id = $1").bind(reminded).fetch_one(pool).await?;
    let before = told_rows(pool, &ids).await?;
    let journal = journal(pool);

    let forwards = [forward(source, "b1", "n1", &[])];
    let meta = EditMeta { forwards: &forwards, ..EditMeta::default() };
    be::ok!(journal.append(target, ann, &blob(1, 8), meta).await, "the move is stored")?;
    let after = told_rows(pool, &ids).await?;
    for (index, (was, now)) in before.iter().zip(&after).enumerate() {
        let (_, _, created, read) = was.clone();
        let goes = index < 3;
        let wanted = if goes { (target.0, "n1".to_owned(), created, read) } else { was.clone() };
        be::eq!(now, &wanted, "entry {index}: {}", if goes { "on the moved block" } else { "where it was" })?;
    }

    let kept: Option<String> =
        sqlx::query_scalar("SELECT remind_at::text FROM inbox WHERE id = $1").bind(reminded).fetch_one(pool).await?;
    be::eq!(kept, moment, "the reminder's moment goes with it")?;

    let twice = told_on(pool, source, "b3", ann, ben, false).await?;
    let held = told_rows(pool, &[twice]).await?;
    let forwards = [forward(source, "b3", "n2", &[]), forward(source, "b3", "n3", &[])];
    let meta = EditMeta { forwards: &forwards, ..EditMeta::default() };
    let refusal = be::err!(
        journal.append(target, ann, &blob(2, 8), meta).await,
        "two forwards from one block: the forwards' key refuses the edit whole, as the API refuses it at the door"
    )?;
    be::sure!(format!("{refusal:?}").contains("ON CONFLICT"), "refused by the forwards, not the Inbox: {refusal:?}")?;
    be::eq!(&told_rows(pool, &[twice]).await?, &held, "and the entry stays where it was")?;
    Ok(())
}

/// A move finds the threads of the blocks it takes by the page and the block they left, through the index on both,
/// not by reading every thread of the source page once per block: here a page of 3 000 threads, a move of one block.
///
/// Mutation this catches: the index on `comment_threads (page_id, block_id)` dropped, or the statement's join no longer
/// one the index can answer.
#[tokio::test]
#[ignore = "database"]
async fn a_move_reads_the_threads_by_their_block() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let from = page_row(pool, author).await?;
    let to = page_row(pool, author).await?;
    sqlx::query(
        "INSERT INTO comment_threads (id, page_id, block_id, created_at)
         SELECT gen_random_uuid(), $1, 'b' || n, now() FROM generate_series(1, 3000) n",
    )
    .bind(from.0)
    .execute(pool)
    .await?;
    sqlx::query("ANALYZE comment_threads").execute(pool).await?;
    let explained: Vec<String> =
        sqlx::query_scalar(sqlx::AssertSqlSafe(format!("EXPLAIN {}", crate::pg::MOVE_BLOCK_THREADS)))
            .bind(to.0)
            .bind(vec![from.0])
            .bind(vec!["b7"])
            .bind(vec!["c7"])
            .fetch_all(pool)
            .await?;
    let plan = explained.join("\n");
    be::sure!(plan.contains("comment_threads_of_block"), format!("the plan reads the block's index:\n{plan}"))?;
    Ok(())
}
