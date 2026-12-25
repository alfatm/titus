//! `pages::comments` against a real PostgreSQL: a page's threads in order, the resolve and the reply that reopens,
//! the author's own right to change and delete, the deleted comment kept and hidden, the trash that reads but takes
//! no write, and the thread's lock ordering a reply behind a delete. They take a database of their own from
//! `testkit` and carry `#[ignore = "database"]`, running under `just test-db`.

use crate as pages;
use crate::comments::{self, Thread};
use erris::be;
use erris::prelude::*;
use model::id::{CommentId, PageId, ThreadId, UserId};
use sqlx::PgPool;
use std::time::Duration;
use testkit::Database;

/// A member to write comments: every test inserts its own `users` rows, because the tree demands one.
async fn member(pool: &PgPool, name: &str, picture: Option<&str>) -> erris::Result<UserId> {
    let id = UserId::generate();
    sqlx::query("INSERT INTO users (id, oidc_issuer, oidc_subject, name, picture_url) VALUES ($1, $2, $3, $4, $5)")
        .bind(id.0)
        .bind("http://issuer.test")
        .bind(format!("subject-{name}-{id}"))
        .bind(name)
        .bind(picture)
        .execute(pool)
        .await?;
    Ok(id)
}

/// A report is the typed refusal `wanted`.
fn refused_as(report: &erris::Report, wanted: impl FnOnce(&pages::Error) -> bool) -> bool {
    report.unwrap_ref::<pages::Error>().is_some_and(wanted)
}

/// The ids of the threads [`comments::list`] answers for `page`, in its order.
async fn thread_ids(pool: &PgPool, page: PageId) -> erris::Result<Vec<ThreadId>> {
    let found = comments::list(pool, page).await?;
    Ok(found.into_iter().map(|thread| thread.id).collect())
}

/// The bodies of a thread's comments, in its order.
fn bodies(thread: &Thread) -> Vec<&str> {
    thread.comments.iter().map(|comment| comment.body.as_str()).collect()
}

/// The id of the thread's comment at `at`.
fn comment_at(thread: &Thread, at: usize) -> erris::Result<CommentId> {
    let comment = be::some!(thread.comments.get(at), "the thread holds a comment at {at}: {thread:?}")?;
    Ok(comment.id)
}

/// Every comment row of the table, deleted or not: the count, and a fingerprint of what they hold.
async fn rows_of(pool: &PgPool) -> erris::Result<(i64, String)> {
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM comments").fetch_one(pool).await?;
    let print: Option<String> = sqlx::query_scalar(
        "SELECT string_agg(c.id::text || c.body || coalesce(c.edited_at::text, '') || coalesce(c.deleted_at::text, '')
                || coalesce(t.resolved_at::text, ''), '|' ORDER BY c.id)
         FROM comments c JOIN comment_threads t ON t.id = c.thread_id",
    )
    .fetch_one(pool)
    .await?;
    Ok((count, print.unwrap_or_default()))
}

/// A page thread, a block thread with two comments, a resolved one, and a thread of another page: the page lists
/// its three, the oldest first, each with its block, no quote, its resolver, and each comment's author by name and
/// picture; the other page's thread is not among them.
///
/// Mutation this catches: the page filter dropped (the other page's thread would be listed); resolved threads left
/// out (the third would be missing); the order by id instead of by creation (random ids would shuffle the three).
#[tokio::test]
#[ignore = "database"]
async fn a_page_lists_its_threads_oldest_first_open_and_resolved() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = be::ok!(member(pool, "Ann", Some("https://pictures.test/ann.png")).await, "Ann")?;
    let ben = be::ok!(member(pool, "Ben", None).await, "Ben")?;
    let page = be::ok!(pages::create(pool, ann, None, None).await, "a page")?;
    let other = be::ok!(pages::create(pool, ann, None, None).await, "another page")?;

    let whole = be::ok!(comments::create(pool, ann, page.id, None, "about the page").await, "a page thread")?;
    let block = be::ok!(comments::create(pool, ben, page.id, Some("blk-1"), "first").await, "a block thread")?;
    be::ok!(comments::reply(pool, ann, block.id, "second").await, "Ann replies")?;
    let done = be::ok!(comments::create(pool, ann, page.id, Some("blk-2"), "done").await, "a third thread")?;
    be::ok!(comments::set_resolved(pool, ben, done.id, true).await, "Ben resolves it")?;
    let away = be::ok!(comments::create(pool, ann, other.id, None, "elsewhere").await, "a thread elsewhere")?;

    let found = be::ok!(comments::list(pool, page.id).await, "the page's threads answer")?;
    let ids: Vec<ThreadId> = found.iter().map(|thread| thread.id).collect();
    be::eq!(ids.as_slice(), [whole.id, block.id, done.id], "the three, the oldest first")?;
    be::sure!(!ids.contains(&away.id), "and not the other page's")?;
    let [first, second, third] = found.as_slice() else {
        return Err(erris::report!("three threads: {found:?}"));
    };
    be::eq!(first.block, None, "the first is on the page itself")?;
    be::eq!(second.block.as_deref(), Some("blk-1"), "the second names its block")?;
    be::sure!(found.iter().all(|thread| thread.quote.is_none() && thread.page == page.id), "no quote, this page")?;
    be::eq!(bodies(second), ["first", "second"], "the block thread's comments, the oldest first")?;
    let authors: Vec<&str> = second.comments.iter().map(|comment| comment.author.name.as_str()).collect();
    be::eq!(authors, ["Ben", "Ann"], "each by its author")?;
    let ann_said = be::some!(second.comments.get(1), "Ann's reply")?;
    be::eq!(ann_said.author.picture_url.as_deref(), Some("https://pictures.test/ann.png"), "with her picture")?;
    be::eq!(first.resolved, None, "the page thread is open")?;
    let resolved = be::some!(third.resolved.as_ref(), "the third is resolved")?;
    be::eq!((resolved.by.id, resolved.by.name.as_str()), (ben, "Ben"), "by Ben, named")?;
    Ok(())
}

/// Three threads stored by hand, the largest id the oldest: the page lists them by when they were made, whatever their
/// ids say, every run.
///
/// Mutation this catches: the order by id instead of by creation (the three would come back reversed).
#[tokio::test]
#[ignore = "database"]
async fn threads_are_listed_by_their_moment_not_their_id() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = be::ok!(member(pool, "Ann", None).await, "Ann")?;
    let page = be::ok!(pages::create(pool, ann, None, None).await, "a page")?;
    let ids = [3_u128, 2, 1].map(|n| uuid::Uuid::from_u128(0x7e00 + n));
    for (age, id) in ids.iter().enumerate() {
        let minutes_ago = i32::try_from(10 - age).unwrap_or_default();
        sqlx::query(
            "INSERT INTO comment_threads (id, page_id, created_at) VALUES ($1, $2, now() - make_interval(mins => $3))",
        )
        .bind(id)
        .bind(page.id.0)
        .bind(minutes_ago)
        .execute(pool)
        .await?;
        sqlx::query("INSERT INTO comments (id, thread_id, author, body, created_at) VALUES ($1, $2, $3, 'hi', now())")
            .bind(uuid::Uuid::new_v4())
            .bind(id)
            .bind(ann.0)
            .execute(pool)
            .await?;
    }
    let found = be::ok!(comments::list(pool, page.id).await, "the page's threads answer")?;
    let listed: Vec<uuid::Uuid> = found.iter().map(|thread| thread.id.0).collect();
    be::eq!(listed, ids.to_vec(), "the oldest first, though its id is the largest")?;
    Ok(())
}

/// A resolved thread, and another member replies: the thread is open again, both comments in it.
///
/// Mutation this catches: the reply not clearing the resolution (the thread would stay resolved with a fresh
/// question in it nobody sees).
#[tokio::test]
#[ignore = "database"]
async fn a_reply_reopens_a_resolved_thread() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = be::ok!(member(pool, "Ann", None).await, "Ann")?;
    let ben = be::ok!(member(pool, "Ben", None).await, "Ben")?;
    let page = be::ok!(pages::create(pool, ann, None, None).await, "a page")?;
    let thread = be::ok!(comments::create(pool, ann, page.id, None, "question").await, "a thread")?;
    let resolved = be::ok!(comments::set_resolved(pool, ann, thread.id, true).await, "Ann resolves it")?;
    be::sure!(resolved.resolved.is_some(), "it is resolved")?;

    let replied = be::ok!(comments::reply(pool, ben, thread.id, "not yet").await, "Ben replies")?;
    be::eq!(replied.resolved, None, "the reply reopened it")?;
    be::eq!(bodies(&replied), ["question", "not yet"], "both comments are there")?;
    let found = be::ok!(comments::list(pool, page.id).await, "the list answers")?;
    let listed = be::some!(found.first(), "the thread is listed")?;
    be::eq!(listed.resolved, None, "and listed open")?;
    Ok(())
}

/// Ann resolves, then Ben resolves again: Ann and her moment stay. Reopening twice is calm.
///
/// Mutation this catches: the `resolved_at IS NULL` guard dropped (Ben would take the resolution over).
#[tokio::test]
#[ignore = "database"]
async fn resolving_again_keeps_the_first_resolver() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = be::ok!(member(pool, "Ann", None).await, "Ann")?;
    let ben = be::ok!(member(pool, "Ben", None).await, "Ben")?;
    let page = be::ok!(pages::create(pool, ann, None, None).await, "a page")?;
    let thread = be::ok!(comments::create(pool, ann, page.id, None, "question").await, "a thread")?;

    let first = be::ok!(comments::set_resolved(pool, ann, thread.id, true).await, "Ann resolves")?;
    let by_ann = be::some!(first.resolved.clone(), "resolved")?;
    be::eq!(by_ann.by.id, ann, "by Ann")?;
    tokio::time::sleep(Duration::from_millis(5)).await;
    let again = be::ok!(comments::set_resolved(pool, ben, thread.id, true).await, "Ben resolves again")?;
    be::eq!(again.resolved, Some(by_ann), "Ann and her moment stay")?;

    let open = be::ok!(comments::set_resolved(pool, ben, thread.id, false).await, "Ben reopens")?;
    be::eq!(open.resolved, None, "it is open")?;
    let still = be::ok!(comments::set_resolved(pool, ann, thread.id, false).await, "reopening again is calm")?;
    be::eq!(still, open, "and changes nothing")?;
    Ok(())
}

/// Ben may neither change nor delete Ann's comment, and the text stays; the same Ben replies and resolves; Ann
/// edits her own (the edited mark set) and deletes it.
///
/// Mutation this catches: the author check missing on `set_body` or on `delete` (Ben would change or hide Ann's
/// words); the check put on replies or resolves as well (Ben could not answer a thread he did not start).
#[tokio::test]
#[ignore = "database"]
async fn only_its_author_changes_or_deletes_a_comment() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = be::ok!(member(pool, "Ann", None).await, "Ann")?;
    let ben = be::ok!(member(pool, "Ben", None).await, "Ben")?;
    let page = be::ok!(pages::create(pool, ann, None, None).await, "a page")?;
    let thread = be::ok!(comments::create(pool, ann, page.id, None, "Ann's words").await, "Ann starts a thread")?;
    let hers = comment_at(&thread, 0)?;

    let outcome = comments::set_body(pool, ben, hers, "Ben's words").await.into_std();
    let report = be::err!(outcome, "Ben cannot change Ann's comment")?;
    be::sure!(refused_as(&report, |err| matches!(err, pages::Error::NotYourComment(id) if *id == hers)), "hers")?;
    let outcome = comments::delete(pool, ben, hers).await.into_std();
    let report = be::err!(outcome, "nor delete it")?;
    be::sure!(refused_as(&report, |err| matches!(err, pages::Error::NotYourComment(id) if *id == hers)), "hers")?;
    let found = be::ok!(comments::list(pool, page.id).await, "the list answers")?;
    let listed = be::some!(found.first(), "the thread stands")?;
    be::eq!(bodies(listed), ["Ann's words"], "her text unchanged")?;

    be::ok!(comments::reply(pool, ben, thread.id, "Ben's reply").await, "Ben replies")?;
    be::ok!(comments::set_resolved(pool, ben, thread.id, true).await, "Ben resolves")?;

    let edited = be::ok!(comments::set_body(pool, ann, hers, "Ann's new words").await, "Ann edits her own")?;
    let first = be::some!(edited.comments.first(), "her comment")?;
    be::eq!(first.body.as_str(), "Ann's new words", "with the new text")?;
    be::sure!(first.edited_at_ms.is_some(), "and the edited mark")?;
    let deleted = be::ok!(comments::delete(pool, ann, hers).await, "Ann deletes her own")?;
    let left = be::some!(deleted.thread, "Ben's reply is left")?;
    be::eq!(bodies(&left), ["Ben's reply"], "only it")?;
    Ok(())
}

/// The same text, once folded, set again: nothing is written and no edited mark appears.
///
/// Mutation this catches: the no-op writing `edited_at` (a comment would read "edited" though nothing changed).
#[tokio::test]
#[ignore = "database"]
async fn the_same_text_leaves_no_edited_mark() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = be::ok!(member(pool, "Ann", None).await, "Ann")?;
    let page = be::ok!(pages::create(pool, ann, None, None).await, "a page")?;
    let thread = be::ok!(comments::create(pool, ann, page.id, None, "hello").await, "a thread")?;
    let hers = comment_at(&thread, 0)?;

    let set = be::ok!(comments::set_body(pool, ann, hers, "  hello \n").await, "the same text, padded")?;
    let first = be::some!(set.comments.first(), "her comment")?;
    be::eq!(first.body.as_str(), "hello", "the text is as it was")?;
    be::eq!(first.edited_at_ms, None, "and carries no edited mark")?;
    let edited: Option<String> =
        sqlx::query_scalar("SELECT edited_at::text FROM comments WHERE id = $1").bind(hers.0).fetch_one(pool).await?;
    be::eq!(edited, None, "nor does the row")?;
    Ok(())
}

/// Two comments: the first deleted leaves the thread with the other; the second deleted leaves no thread, an empty
/// list, and both rows in the table. Deleting again is calm and moves nothing. The empty thread takes no reply and
/// no resolve, and the deleted comment no new text.
///
/// Mutation this catches: `DELETE FROM` instead of the mark (the rows would be gone); an empty thread answered (the
/// delete or the list would show a thread of nothing); the second delete moving `deleted_at`.
#[tokio::test]
#[ignore = "database"]
async fn a_deleted_comment_keeps_its_row_and_an_empty_thread_shows_nowhere() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = be::ok!(member(pool, "Ann", None).await, "Ann")?;
    let page = be::ok!(pages::create(pool, ann, None, None).await, "a page")?;
    let thread = be::ok!(comments::create(pool, ann, page.id, None, "one").await, "a thread")?;
    let thread = be::ok!(comments::reply(pool, ann, thread.id, "two").await, "a second comment")?;
    let one = comment_at(&thread, 0)?;
    let two = comment_at(&thread, 1)?;

    let deleted = be::ok!(comments::delete(pool, ann, one).await, "the first is deleted")?;
    be::eq!(deleted.page, page.id, "the delete names the page")?;
    let left = be::some!(deleted.thread, "the thread is left")?;
    be::eq!(bodies(&left), ["two"], "with the other comment")?;

    let deleted = be::ok!(comments::delete(pool, ann, two).await, "the second is deleted")?;
    be::eq!(deleted.thread, None, "no thread is left")?;
    let ids = be::ok!(thread_ids(pool, page.id).await, "the list answers")?;
    be::sure!(ids.is_empty(), "and lists nothing: {ids:?}")?;
    let rows: i64 = sqlx::query_scalar("SELECT count(*) FROM comments WHERE thread_id = $1")
        .bind(thread.id.0)
        .fetch_one(pool)
        .await?;
    be::eq!(rows, 2, "both rows stay")?;

    let mark = "SELECT deleted_at::text FROM comments WHERE id = $1";
    let before: Option<String> = sqlx::query_scalar(mark).bind(two.0).fetch_one(pool).await?;
    tokio::time::sleep(Duration::from_millis(5)).await;
    let again = be::ok!(comments::delete(pool, ann, two).await, "deleting again is calm")?;
    be::eq!(again.thread, None, "and answers the same")?;
    let after: Option<String> = sqlx::query_scalar(mark).bind(two.0).fetch_one(pool).await?;
    be::sure!(before.is_some(), "the first delete marked the row")?;
    be::eq!(after, before, "the second moved nothing")?;

    let outcome = comments::reply(pool, ann, thread.id, "three").await.into_std();
    let report = be::err!(outcome, "the empty thread takes no reply")?;
    be::sure!(refused_as(&report, |err| matches!(err, pages::Error::NoThread(id) if *id == thread.id)), "NoThread")?;
    let outcome = comments::set_resolved(pool, ann, thread.id, true).await.into_std();
    let report = be::err!(outcome, "nor a resolve")?;
    be::sure!(refused_as(&report, |err| matches!(err, pages::Error::NoThread(id) if *id == thread.id)), "NoThread")?;
    let outcome = comments::set_body(pool, ann, two, "back").await.into_std();
    let report = be::err!(outcome, "the deleted comment takes no new text")?;
    be::sure!(refused_as(&report, |err| matches!(err, pages::Error::NoComment(id) if *id == two)), "NoComment")?;
    Ok(())
}

/// The five writes on the thread of `page`, each refused as [`pages::Error::Trashed`] for `page`.
async fn every_write_is_trashed(pool: &PgPool, by: UserId, page: PageId, thread: &Thread) -> erris::Result<()> {
    let comment = comment_at(thread, 0)?;
    let trashed =
        |report: &erris::Report| refused_as(report, |err| matches!(err, pages::Error::Trashed(id) if *id == page));
    let outcome = comments::create(pool, by, page, None, "new").await.into_std();
    be::sure!(trashed(&be::err!(outcome, "create is refused")?), "as trashed")?;
    let outcome = comments::reply(pool, by, thread.id, "reply").await.into_std();
    be::sure!(trashed(&be::err!(outcome, "reply is refused")?), "as trashed")?;
    let outcome = comments::set_body(pool, by, comment, "changed").await.into_std();
    be::sure!(trashed(&be::err!(outcome, "set_body is refused")?), "as trashed")?;
    let outcome = comments::delete(pool, by, comment).await.into_std();
    be::sure!(trashed(&be::err!(outcome, "delete is refused")?), "as trashed")?;
    let outcome = comments::set_resolved(pool, by, thread.id, true).await.into_std();
    be::sure!(trashed(&be::err!(outcome, "set_resolved is refused")?), "as trashed")?;
    Ok(())
}

/// A page in the trash, itself or under a trashed parent: its threads are listed, and all five writes are refused
/// with the rows unchanged. A page that never was is `NotFound` for `list` and for `create`.
///
/// Mutation this catches: `ensure_standing` missing from one write (it would land on a trashed page); `list`
/// refusing the trash (a trashed page's discussion could not be read).
#[tokio::test]
#[ignore = "database"]
async fn a_trashed_page_shows_its_threads_and_takes_no_write() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = be::ok!(member(pool, "Ann", None).await, "Ann")?;
    let page = be::ok!(pages::create(pool, ann, None, None).await, "a page")?;
    let parent = be::ok!(pages::create(pool, ann, None, None).await, "a parent")?;
    let child = be::ok!(pages::create(pool, ann, Some(parent.id), None).await, "a child")?;
    let on_page = be::ok!(comments::create(pool, ann, page.id, None, "on the page").await, "a thread")?;
    let on_child = be::ok!(comments::create(pool, ann, child.id, None, "on the child").await, "a thread")?;
    be::ok!(pages::trash(pool, page.id, ann).await, "the page goes to the trash")?;
    be::ok!(pages::trash(pool, parent.id, ann).await, "the parent goes to the trash")?;
    let before = be::ok!(rows_of(pool).await, "the rows before")?;

    let ids = be::ok!(thread_ids(pool, page.id).await, "the trashed page answers")?;
    be::eq!(ids.as_slice(), [on_page.id], "with its thread")?;
    let ids = be::ok!(thread_ids(pool, child.id).await, "the page under a trashed parent answers")?;
    be::eq!(ids.as_slice(), [on_child.id], "with its thread")?;

    be::ok!(every_write_is_trashed(pool, ann, page.id, &on_page).await, "the trashed page takes no write")?;
    be::ok!(every_write_is_trashed(pool, ann, child.id, &on_child).await, "nor the page under a trashed parent")?;
    let after = be::ok!(rows_of(pool).await, "the rows after")?;
    be::eq!(after, before, "and nothing was written")?;

    let never = PageId::generate();
    let outcome = comments::list(pool, never).await.into_std();
    let report = be::err!(outcome, "a page that never was answers no list")?;
    be::sure!(refused_as(&report, |err| matches!(err, pages::Error::NotFound(id) if *id == never)), "NotFound")?;
    let outcome = comments::create(pool, ann, never, None, "hello").await.into_std();
    let report = be::err!(outcome, "and takes no thread")?;
    be::sure!(refused_as(&report, |err| matches!(err, pages::Error::NotFound(id) if *id == never)), "NotFound")?;
    Ok(())
}

/// A transaction of the test's own holds the thread's lock and deletes its only comment: a reply waits for it,
/// and once it commits the reply sees the thread empty and answers `NoThread`, adding no row.
///
/// Mutation this catches: the thread not locked before its comments are read (the reply would not wait, would see
/// the comment still there, and would land in a thread nobody sees).
#[tokio::test]
#[ignore = "database"]
async fn a_reply_waits_for_the_thread_and_sees_what_became_of_it() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = be::ok!(member(pool, "Ann", None).await, "Ann")?;
    let ben = be::ok!(member(pool, "Ben", None).await, "Ben")?;
    let page = be::ok!(pages::create(pool, ann, None, None).await, "a page")?;
    let thread = be::ok!(comments::create(pool, ann, page.id, None, "only").await, "a thread")?;
    let only = comment_at(&thread, 0)?;

    let mut holder = pool.begin().await?;
    sqlx::query("SELECT id FROM comment_threads WHERE id = $1 FOR UPDATE")
        .bind(thread.id.0)
        .execute(&mut *holder)
        .await?;
    sqlx::query("UPDATE comments SET deleted_at = clock_timestamp() WHERE id = $1")
        .bind(only.0)
        .execute(&mut *holder)
        .await?;

    let reply = comments::reply(pool, ben, thread.id, "late");
    tokio::pin!(reply);
    let early = tokio::time::timeout(Duration::from_millis(300), &mut reply).await;
    be::sure!(early.is_err(), "the reply waits for the thread's lock")?;
    holder.commit().await?;
    let outcome = reply.await.into_std();
    let report = be::err!(outcome, "the reply sees the thread emptied")?;
    be::sure!(refused_as(&report, |err| matches!(err, pages::Error::NoThread(id) if *id == thread.id)), "NoThread")?;
    let rows: i64 = sqlx::query_scalar("SELECT count(*) FROM comments WHERE thread_id = $1")
        .bind(thread.id.0)
        .fetch_one(pool)
        .await?;
    be::eq!(rows, 1, "and no row was added")?;
    Ok(())
}

/// A transaction of the test's own purges the page: a new thread on it waits for the purge, and once it commits the
/// thread answers `NotFound`, adding no row.
///
/// Mutation this catches: the page's row not held before the thread is inserted (the insert's foreign key fails once
/// the purge commits, and the member is told of a fault instead of a page that is gone).
#[tokio::test]
#[ignore = "database"]
async fn a_thread_on_a_page_purged_meanwhile_is_not_found() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = be::ok!(member(pool, "Ann", None).await, "Ann")?;
    let page = be::ok!(pages::create(pool, ann, None, None).await, "a page")?;

    let mut purge = pool.begin().await?;
    sqlx::query("DELETE FROM pages WHERE id = $1").bind(page.id.0).execute(&mut *purge).await?;
    let create = comments::create(pool, ann, page.id, None, "too late");
    tokio::pin!(create);
    let early = tokio::time::timeout(Duration::from_millis(300), &mut create).await;
    be::sure!(early.is_err(), "the thread waits for the purge")?;
    purge.commit().await?;
    let outcome = create.await.into_std();
    let report = be::err!(outcome, "the thread sees the page gone")?;
    be::sure!(refused_as(&report, |err| matches!(err, pages::Error::NotFound(id) if *id == page.id)), "NotFound")?;
    let rows: i64 = sqlx::query_scalar("SELECT count(*) FROM comment_threads").fetch_one(pool).await?;
    be::eq!(rows, 0, "and no thread was added")?;
    Ok(())
}

/// A transaction of the test's own holds the thread's lock and deletes the comment: its author's edit waits for it,
/// and once it commits the edit sees the comment deleted and answers `NoComment`, changing no text.
///
/// Mutation this catches: the comment read before its thread is locked (the edit would act on the row as it stood
/// before the delete, and write into a comment nobody sees).
#[tokio::test]
#[ignore = "database"]
async fn an_edit_waits_for_the_thread_and_sees_its_comment_deleted() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = be::ok!(member(pool, "Ann", None).await, "Ann")?;
    let page = be::ok!(pages::create(pool, ann, None, None).await, "a page")?;
    let thread = be::ok!(comments::create(pool, ann, page.id, None, "as written").await, "a thread")?;
    let hers = comment_at(&thread, 0)?;

    let mut holder = pool.begin().await?;
    sqlx::query("SELECT id FROM comment_threads WHERE id = $1 FOR UPDATE")
        .bind(thread.id.0)
        .execute(&mut *holder)
        .await?;
    sqlx::query("UPDATE comments SET deleted_at = clock_timestamp() WHERE id = $1")
        .bind(hers.0)
        .execute(&mut *holder)
        .await?;

    let edit = comments::set_body(pool, ann, hers, "too late");
    tokio::pin!(edit);
    let early = tokio::time::timeout(Duration::from_millis(300), &mut edit).await;
    be::sure!(early.is_err(), "the edit waits for the thread's lock")?;
    holder.commit().await?;
    let outcome = edit.await.into_std();
    let report = be::err!(outcome, "the edit sees the comment deleted")?;
    be::sure!(refused_as(&report, |err| matches!(err, pages::Error::NoComment(id) if *id == hers)), "NoComment")?;
    let body: String =
        sqlx::query_scalar("SELECT body FROM comments WHERE id = $1").bind(hers.0).fetch_one(pool).await?;
    be::eq!(body, "as written", "and its text was not changed")?;
    Ok(())
}
