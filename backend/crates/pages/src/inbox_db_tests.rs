//! `pages::inbox` against a real PostgreSQL: who a reply and a name tell, an edit telling only the names it adds, the
//! deleted comment and the trashed page neither shown nor counted, a reply and the two reads marking exactly their
//! entries, the unread first and all counted, and an entry reading its page and names as they are now; a member picked
//! in a page's text shown while the index holds the name, the latest pick winning, and both kinds in one order and one
//! number; whom an edit, a delete and a trash concern. The index's rows are put in by hand, as the search indexer
//! would leave them. They take a database of their own from `testkit` and carry `#[ignore = "database"]`, running
//! under `just test-db`.

use crate as pages;
use crate::comments::{self, Thread};
use crate::inbox::{self, Entry, Inbox};
use erris::be;
use erris::prelude::*;
use model::id::{CommentId, PageId, UserId};
use sqlx::PgPool;
use testkit::Database;

/// A member to write comments: every test inserts its own `users` rows, because the tree demands one.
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

/// The mention of `member`, as a comment's text holds it.
fn at(member: UserId) -> String {
    format!("@[{}]", member.0)
}

/// The comment an entry is about.
fn comment_of(entry: &Entry) -> erris::Result<CommentId> {
    let comment = be::some!(entry.comment.as_ref(), "an entry of a comment: {entry:?}")?;
    Ok(comment.id)
}

/// `member`'s Inbox as `(comment, mention, read)`, in its order.
async fn told(pool: &PgPool, member: UserId) -> erris::Result<Vec<(CommentId, bool, bool)>> {
    let found = be::ok!(inbox::list(pool, member).await, "the Inbox answers")?;
    let mut rows = Vec::with_capacity(found.entries.len());
    for entry in &found.entries {
        rows.push((comment_of(entry)?, entry.mention, entry.read));
    }
    Ok(rows)
}

/// The id of the newest comment of a thread a write answered.
fn last_of(thread: &Thread) -> erris::Result<CommentId> {
    let comment = be::some!(thread.comments.last(), "the thread holds a comment: {thread:?}")?;
    Ok(comment.id)
}

/// `member`'s entry of `comment`.
async fn entry_of(pool: &PgPool, member: UserId, comment: CommentId) -> erris::Result<Entry> {
    let found = be::ok!(inbox::list(pool, member).await, "the Inbox answers")?;
    let entry = found.entries.into_iter().find(|entry| entry.comment.as_ref().is_some_and(|of| of.id == comment));
    be::some!(entry, "{member} has an entry of {comment}")
}

/// A fresh page at the top of the tree.
async fn page(pool: &PgPool, by: UserId) -> erris::Result<PageId> {
    let made = be::ok!(pages::create(pool, by, None, None).await, "a page")?;
    Ok(made.id)
}

/// Ann starts a thread, Ben replies: Ann is told, Ben is not. Cid replies: both are told. Dan replies and deletes his
/// comment; a later reply does not tell him. Ann's first comment told nobody.
///
/// Mutation this catches: the author told of their own comment (`u.id <> $3` dropped: Ben would hold an entry of his
/// reply); `deleted_at` ignored in the thread's authors (Dan would be told of the last reply).
#[tokio::test]
#[ignore = "database"]
async fn a_reply_tells_those_who_wrote_in_the_thread() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = member(pool, "Ann").await?;
    let ben = member(pool, "Ben").await?;
    let cid = member(pool, "Cid").await?;
    let dan = member(pool, "Dan").await?;
    let page = page(pool, ann).await?;
    let thread = be::ok!(comments::create(pool, ann, page, None, "start").await, "Ann starts a thread")?;
    for each in [ann, ben, cid, dan] {
        be::eq!(told(pool, each).await?, vec![], "a first comment tells nobody")?;
    }

    let b = last_of(&be::ok!(comments::reply(pool, ben, thread.id, "b").await, "Ben replies")?)?;
    be::eq!(told(pool, ann).await?, vec![(b, false, false)], "Ann is told of Ben's reply")?;
    be::eq!(told(pool, ben).await?, vec![], "Ben is not told of his own")?;

    let c = last_of(&be::ok!(comments::reply(pool, cid, thread.id, "c").await, "Cid replies")?)?;
    be::eq!(told(pool, ann).await?, vec![(c, false, false), (b, false, false)], "Ann is told of Cid's too")?;
    be::eq!(told(pool, ben).await?, vec![(c, false, false)], "and so is Ben")?;
    be::eq!(told(pool, cid).await?, vec![], "Cid is not told of his own")?;

    let d = last_of(&be::ok!(comments::reply(pool, dan, thread.id, "d").await, "Dan replies")?)?;
    be::ok!(comments::delete(pool, dan, d).await, "Dan deletes his comment")?;
    let e = last_of(&be::ok!(comments::reply(pool, ann, thread.id, "e").await, "Ann replies")?)?;
    be::eq!(told(pool, dan).await?, vec![], "Dan, whose only comment is deleted, is not told")?;
    be::eq!(told(pool, ben).await?, vec![(e, false, false), (c, false, false)], "Ben is told of Ann's reply")?;
    Ok(())
}

/// Ben named in Ann's first comment is told, as a mention. Cid's reply names Ann, who wrote in the thread, Cid
/// himself and an id no member has: Ann holds one entry of it, a mention; Cid none; the reply stands.
///
/// Mutation this catches: a reply and a name telling twice (two rows, refused by the key: the reply would fail); a
/// foreign key or a check on the named ids (the unknown id would fail the comment); the author's own name told.
#[tokio::test]
#[ignore = "database"]
async fn a_name_tells_the_member_once() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = member(pool, "Ann").await?;
    let ben = member(pool, "Ben").await?;
    let cid = member(pool, "Cid").await?;
    let page = page(pool, ann).await?;
    let body = format!("for {}", at(ben));
    let thread = be::ok!(comments::create(pool, ann, page, Some("blk-1"), &body).await, "Ann names Ben")?;
    let first = last_of(&thread)?;
    be::eq!(told(pool, ben).await?, vec![(first, true, false)], "Ben is told, as named")?;
    be::eq!(told(pool, ann).await?, vec![], "Ann is not")?;

    let body = format!("{} {} {}", at(ann), at(cid), at(UserId::generate()));
    let replied = be::ok!(comments::reply(pool, cid, thread.id, &body).await, "Cid's reply with a stranger stands")?;
    let reply = last_of(&replied)?;
    be::eq!(told(pool, ann).await?, vec![(reply, true, false)], "Ann holds one entry of it, a mention")?;
    be::eq!(told(pool, cid).await?, vec![], "Cid's own name tells nobody")?;
    be::eq!(told(pool, ben).await?, vec![(first, true, false)], "Ben wrote nothing there: not told of the reply")?;
    let rows: i64 =
        sqlx::query_scalar("SELECT count(*) FROM inbox WHERE comment_id = $1").bind(reply.0).fetch_one(pool).await?;
    be::eq!(rows, 1, "one row for the reply: Ann's")?;
    Ok(())
}

/// Ann's comment edited to name Cid tells Cid at the edit's moment, not the comment's. Cid reads it; the same text
/// again, and an edit that keeps the name, or drops it and puts it back, tell him nothing more. Ann, told of Ben's
/// reply and having read it, is told again, as named and unread, when Ben's edit adds her name; her *Mark all as read*
/// from the list she had before it reads nothing.
///
/// Mutation this catches: `DO NOTHING` on the conflict (Ann would stay read, a reply); the conflict updating whatever
/// stands (Cid unread again after the edit that puts his name back); the comment's moment for the entry's; the entry
/// told again keeping its id (the old list's *Mark all as read* would read the new mention).
#[tokio::test]
#[ignore = "database"]
async fn an_edit_tells_only_those_it_adds() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = member(pool, "Ann").await?;
    let ben = member(pool, "Ben").await?;
    let cid = member(pool, "Cid").await?;
    let page = page(pool, ann).await?;
    let thread = be::ok!(comments::create(pool, ann, page, None, "plain").await, "Ann starts a thread")?;
    let first = last_of(&thread)?;
    sqlx::query("UPDATE comments SET created_at = created_at - interval '1 hour' WHERE id = $1")
        .bind(first.0)
        .execute(pool)
        .await?;
    let reply = last_of(&be::ok!(comments::reply(pool, ben, thread.id, "ok").await, "Ben replies")?)?;
    be::ok!(inbox::read_thread(pool, ann, thread.id).await, "Ann reads the thread")?;
    be::eq!(told(pool, ann).await?, vec![(reply, false, true)], "Ann has read Ben's reply")?;

    let named = format!("plain {}", at(cid));
    let edited = be::ok!(comments::set_body(pool, ann, first, &named).await, "Ann names Cid")?;
    be::eq!(told(pool, cid).await?, vec![(first, true, false)], "Cid is told")?;
    let entry = entry_of(pool, cid, first).await?;
    let comment = be::some!(edited.comments.first(), "the edited comment")?;
    let edited_at = be::some!(comment.edited_at_ms, "the comment is marked edited")?;
    be::sure!(entry.told_at_ms >= edited_at, "told at the edit: {} against {edited_at}", entry.told_at_ms)?;
    be::sure!(entry.told_at_ms > comment.created_at_ms + 30 * 60 * 1000, "not at the comment's moment")?;

    be::ok!(inbox::read_through(pool, cid, entry.id).await, "Cid reads it")?;
    be::ok!(comments::set_body(pool, ann, first, &named).await, "the same text again")?;
    be::ok!(comments::set_body(pool, ann, first, &format!("{named}!")).await, "an edit keeping the name")?;
    be::ok!(comments::set_body(pool, ann, first, "plain").await, "an edit dropping it")?;
    be::ok!(comments::set_body(pool, ann, first, &named).await, "and one putting it back")?;
    be::eq!(told(pool, cid).await?, vec![(first, true, true)], "Cid stays read")?;

    let before = entry_of(pool, ann, reply).await?;
    be::ok!(comments::set_body(pool, ben, reply, &format!("ok {}", at(ann))).await, "Ben names Ann")?;
    be::eq!(told(pool, ann).await?, vec![(reply, true, false)], "Ann is told again, named, unread")?;
    let stale = be::ok!(inbox::read_through(pool, ann, before.id).await, "Ann marks the list she had")?;
    be::eq!(stale.unread, 1, "the mention that list never showed stays unread")?;
    Ok(())
}

/// Two of Ben's replies tell Ann; Ben deletes one: it is gone from her rows and her number. A reply on a page under a
/// parent sent to the trash is gone too; the restore brings it back, still unread. Both read, the same holds.
///
/// Mutation this catches: the number counted apart from the rows, without their joins (it would stay 2, then 3);
/// `visible` or the deleted comment's check left out of either arm (its entry would be shown).
#[tokio::test]
#[ignore = "database"]
async fn a_deleted_comment_and_a_trashed_page_are_neither_shown_nor_counted() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = member(pool, "Ann").await?;
    let ben = member(pool, "Ben").await?;
    let here = page(pool, ann).await?;
    let thread = be::ok!(comments::create(pool, ann, here, None, "start").await, "Ann's thread")?;
    let kept = last_of(&be::ok!(comments::reply(pool, ben, thread.id, "one").await, "Ben replies")?)?;
    let gone = last_of(&be::ok!(comments::reply(pool, ben, thread.id, "two").await, "Ben replies again")?)?;
    be::eq!(be::ok!(inbox::list(pool, ann).await, "the Inbox")?.unread, 2, "two unread")?;
    be::ok!(comments::delete(pool, ben, gone).await, "Ben deletes one")?;
    let after = be::ok!(inbox::list(pool, ann).await, "the Inbox")?;
    be::eq!(after.unread, 1, "the deleted one is not counted")?;
    be::eq!(told(pool, ann).await?, vec![(kept, false, false)], "nor shown")?;

    let parent = page(pool, ann).await?;
    let child = be::ok!(pages::create(pool, ann, Some(parent), None).await, "a child page")?;
    let under = be::ok!(comments::create(pool, ann, child.id, None, "below").await, "Ann's thread below")?;
    let below = last_of(&be::ok!(comments::reply(pool, ben, under.id, "seen").await, "Ben replies below")?)?;
    be::eq!(be::ok!(inbox::list(pool, ann).await, "the Inbox")?.unread, 2, "two unread again")?;
    be::ok!(pages::trash(pool, parent, ben).await, "the parent goes to the trash")?;
    let trashed: Inbox = be::ok!(inbox::list(pool, ann).await, "the Inbox")?;
    be::eq!(trashed.unread, 1, "the page under the trash is not counted")?;
    be::eq!(told(pool, ann).await?, vec![(kept, false, false)], "nor shown")?;
    be::ok!(pages::restore(pool, parent).await, "the parent comes back")?;
    be::eq!(be::ok!(inbox::list(pool, ann).await, "the Inbox")?.unread, 2, "counted again")?;
    be::eq!(told(pool, ann).await?, vec![(below, false, false), (kept, false, false)], "shown again, unread")?;

    be::ok!(inbox::read_thread(pool, ann, thread.id).await, "Ann reads the first thread")?;
    be::ok!(inbox::read_thread(pool, ann, under.id).await, "and the one below")?;
    be::eq!(told(pool, ann).await?, vec![(below, false, true), (kept, false, true)], "both read")?;
    be::ok!(pages::trash(pool, parent, ben).await, "the parent goes to the trash again")?;
    be::eq!(told(pool, ann).await?, vec![(kept, false, true)], "a read entry of a trashed page is not shown")?;
    be::ok!(comments::delete(pool, ben, kept).await, "Ben deletes the other reply")?;
    be::eq!(told(pool, ann).await?, Vec::new(), "nor one of a deleted comment")?;
    Ok(())
}

/// Ann's entries, told one after the other: of a reply Ben then deletes, of a reply on a page under a parent sent to
/// the trash, of a reply on a page sent to the trash by its own mark, of Ben's pick of her in a block whose name is
/// then taken out, and last of a reply that stands. *Mark all as read* through the last reads it alone; the pages
/// restored and the name back, the three show again, unread, and the deleted comment's entry is unread still.
///
/// Mutation this catches: *Mark all as read* not kept to what the Inbox shows (`i.id IN (SELECT id FROM standing)`
/// dropped: all five read, and a restore brings them back read).
#[tokio::test]
#[ignore = "database"]
async fn mark_all_as_read_reads_only_what_is_shown() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = member(pool, "Ann").await?;
    let ben = member(pool, "Ben").await?;
    let here = page(pool, ann).await?;
    let thread = be::ok!(comments::create(pool, ann, here, None, "start").await, "Ann's thread")?;
    let deleted = last_of(&be::ok!(comments::reply(pool, ben, thread.id, "deleted").await, "Ben replies")?)?;
    let parent = page(pool, ann).await?;
    let child = be::ok!(pages::create(pool, ann, Some(parent), None).await, "a child page")?;
    let below = be::ok!(comments::create(pool, ann, child.id, None, "below").await, "Ann's thread below")?;
    let under = last_of(&be::ok!(comments::reply(pool, ben, below.id, "under").await, "Ben replies below")?)?;
    let own = page(pool, ann).await?;
    let apart = be::ok!(comments::create(pool, ann, own, None, "apart").await, "Ann's thread apart")?;
    let trashed = last_of(&be::ok!(comments::reply(pool, ben, apart.id, "trashed").await, "Ben replies apart")?)?;
    indexed(pool, here, "blk-1", "Ann", &[ann]).await?;
    be::ok!(inbox::tell_on_block(pool, ben, here, "blk-1", ann).await, "Ben picks Ann")?;
    let shown = last_of(&be::ok!(comments::reply(pool, ben, thread.id, "shown").await, "Ben replies again")?)?;

    be::ok!(comments::delete(pool, ben, deleted).await, "Ben deletes his first reply")?;
    be::ok!(pages::trash(pool, parent, ben).await, "the parent goes to the trash")?;
    be::ok!(pages::trash(pool, own, ben).await, "the page apart goes to the trash")?;
    indexed(pool, here, "blk-1", "nobody", &[]).await?;
    let last = entry_of(pool, ann, shown).await?;
    let read = be::ok!(inbox::read_through(pool, ann, last.id).await, "Ann marks all as read")?;
    be::eq!(read.unread, 0, "nothing shown is left unread")?;
    be::eq!(told(pool, ann).await?, vec![(shown, false, true)], "the one shown is read")?;

    be::ok!(pages::restore(pool, parent).await, "the parent comes back")?;
    be::ok!(pages::restore(pool, own).await, "the page apart comes back")?;
    indexed(pool, here, "blk-1", "Ann", &[ann]).await?;
    let (shown_now, unread) = abouts(pool, ann).await?;
    be::eq!(unread, 3, "the three hidden come back unread")?;
    let unread_ones = vec![
        "block Some(\"blk-1\")".to_owned(),
        format!("comment {trashed}"),
        format!("comment {under}"),
        format!("comment {shown}"),
    ];
    be::eq!(shown_now, unread_ones, "the three unread first, then the one read")?;
    let kept: Option<bool> =
        sqlx::query_scalar("SELECT read_at IS NULL FROM inbox WHERE comment_id = $1 AND user_id = $2")
            .bind(deleted.0)
            .bind(ann.0)
            .fetch_optional(pool)
            .await?;
    be::eq!(kept, Some(true), "the deleted comment's entry is unread still")?;
    Ok(())
}

/// Ben's threads one and two, Ann replying in both, Cid in the first: Ben's reply in the first reads his entries of
/// it, not those of the second; Ann's entry of Cid's reply stays unread.
///
/// Mutation this catches: the member left out of the read's `WHERE` (Ann's entries would be read by Ben's reply); the
/// thread left out (Ben's entry of the second thread would be read).
#[tokio::test]
#[ignore = "database"]
async fn answering_reads_the_thread_and_no_other() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = member(pool, "Ann").await?;
    let ben = member(pool, "Ben").await?;
    let cid = member(pool, "Cid").await?;
    let page = page(pool, ben).await?;
    let one = be::ok!(comments::create(pool, ben, page, None, "one").await, "Ben's first thread")?;
    let two = be::ok!(comments::create(pool, ben, page, Some("blk-2"), "two").await, "Ben's second thread")?;
    let a1 = last_of(&be::ok!(comments::reply(pool, ann, one.id, "a1").await, "Ann in the first")?)?;
    let a2 = last_of(&be::ok!(comments::reply(pool, ann, two.id, "a2").await, "Ann in the second")?)?;
    let c1 = last_of(&be::ok!(comments::reply(pool, cid, one.id, "c1").await, "Cid in the first")?)?;
    be::eq!(
        told(pool, ben).await?,
        vec![(c1, false, false), (a2, false, false), (a1, false, false)],
        "Ben is told of the three"
    )?;

    let b = last_of(&be::ok!(comments::reply(pool, ben, one.id, "b").await, "Ben answers in the first")?)?;
    be::eq!(
        told(pool, ben).await?,
        vec![(a2, false, false), (c1, false, true), (a1, false, true)],
        "his entries of the first are read, of the second not"
    )?;
    be::eq!(told(pool, ann).await?, vec![(b, false, false), (c1, false, false)], "Ann's are untouched")?;
    Ok(())
}

/// Ben replies three times to Ann: Ann reading through her entry of the second reads the first two, the third stays
/// unread. Before that, Ben names Ann's entry of the third, which is not his: nothing of his or hers is read. Ann
/// reading through the third leaves Ben's older entry unread.
///
/// Mutation this catches: `now()` (or the newest entry) for the bound (the third would be read); the bound read from
/// another member's row, or the update not kept to the member (Ben's call would read his entry or Ann's).
#[tokio::test]
#[ignore = "database"]
async fn read_through_reads_up_to_the_entry_and_a_strangers_reads_nothing() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = member(pool, "Ann").await?;
    let ben = member(pool, "Ben").await?;
    let page = page(pool, ann).await?;
    let hers = be::ok!(comments::create(pool, ann, page, None, "hers").await, "Ann's thread")?;
    let r1 = last_of(&be::ok!(comments::reply(pool, ben, hers.id, "r1").await, "Ben replies")?)?;
    let r2 = last_of(&be::ok!(comments::reply(pool, ben, hers.id, "r2").await, "Ben replies again")?)?;
    // Ben's own entry is older than Ann's newest: a bound read from her row would reach it.
    let his = be::ok!(comments::create(pool, ben, page, Some("blk-9"), "his").await, "Ben's thread")?;
    let a = last_of(&be::ok!(comments::reply(pool, ann, his.id, "a").await, "Ann replies to Ben")?)?;
    let r3 = last_of(&be::ok!(comments::reply(pool, ben, hers.id, "r3").await, "Ben replies a third time")?)?;

    let newest = entry_of(pool, ann, r3).await?;
    let read = be::ok!(inbox::read_through(pool, ben, newest.id).await, "Ben names Ann's entry")?;
    be::eq!(read.unread, 1, "Ben's entry stays unread")?;
    be::eq!(told(pool, ben).await?, vec![(a, false, false)], "and shown so")?;
    be::eq!(be::ok!(inbox::list(pool, ann).await, "Ann's Inbox")?.unread, 3, "and Ann's three stay unread")?;

    let middle = entry_of(pool, ann, r2).await?;
    let read = be::ok!(inbox::read_through(pool, ann, middle.id).await, "Ann reads through the second")?;
    be::eq!(read.unread, 1, "one left unread")?;
    be::eq!(
        told(pool, ann).await?,
        vec![(r3, false, false), (r2, false, true), (r1, false, true)],
        "the third unread, the first two read"
    )?;
    be::ok!(inbox::read_through(pool, ann, newest.id).await, "Ann reads through the third")?;
    be::eq!(told(pool, ben).await?, vec![(a, false, false)], "Ben's older entry is his own")?;
    Ok(())
}

/// 51 replies tell Ann, and a newer entry she has read: she is shown 50 rows, all unread and the newest first,
/// counted 51, and no read row.
///
/// Mutation this catches: the limit applied before the count (50); the read arm sorted before the unread one (the
/// newer read entry would come first); the order by `created_at` dropped or turned.
#[tokio::test]
#[ignore = "database"]
async fn the_unread_stand_first_and_all_are_counted() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = member(pool, "Ann").await?;
    let ben = member(pool, "Ben").await?;
    let page = page(pool, ann).await?;
    let thread = be::ok!(comments::create(pool, ann, page, None, "start").await, "Ann's thread")?;
    let mut replies = Vec::new();
    for n in 0..51 {
        let replied = be::ok!(comments::reply(pool, ben, thread.id, &format!("r{n}")).await, "Ben replies")?;
        replies.push(last_of(&replied)?);
    }
    let named = be::ok!(comments::create(pool, ben, page, Some("blk-1"), &at(ann)).await, "Ben names Ann")?;
    be::ok!(inbox::read_thread(pool, ann, named.id).await, "Ann reads that one")?;

    let found = be::ok!(inbox::list(pool, ann).await, "the Inbox")?;
    be::eq!(found.unread, 51, "all the unread are counted")?;
    be::eq!(i64::try_from(found.entries.len()).ok(), Some(inbox::SHOWN), "50 are shown")?;
    be::sure!(found.entries.iter().all(|entry| !entry.read), "all of them unread")?;
    let mut shown: Vec<CommentId> = Vec::new();
    for entry in &found.entries {
        shown.push(comment_of(entry)?);
    }
    let newest: Vec<CommentId> = replies.iter().rev().take(50).copied().collect();
    be::eq!(shown, newest, "the newest first")?;
    Ok(())
}

/// A thread moved to another page: Ann's entry of a reply in it leads to the new page, by its title now.
///
/// Mutation this catches: the page or its title copied into the entry when told (the old page would be answered).
#[tokio::test]
#[ignore = "database"]
async fn a_moved_thread_leads_to_its_page_now() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = member(pool, "Ann").await?;
    let ben = member(pool, "Ben").await?;
    let from = page(pool, ann).await?;
    let to = page(pool, ann).await?;
    sqlx::query("UPDATE pages SET title = 'There', icon = '🌊' WHERE id = $1").bind(to.0).execute(pool).await?;
    let thread = be::ok!(comments::create(pool, ann, from, Some("blk-1"), "start").await, "Ann's thread")?;
    let reply = last_of(&be::ok!(comments::reply(pool, ben, thread.id, "moved?").await, "Ben replies")?)?;
    sqlx::query("UPDATE comment_threads SET page_id = $2 WHERE id = $1")
        .bind(thread.id.0)
        .bind(to.0)
        .execute(pool)
        .await?;

    let entry = entry_of(pool, ann, reply).await?;
    be::eq!(entry.page, to, "the entry leads to the page the thread stands on now")?;
    be::eq!((entry.page_title.as_str(), entry.page_icon.as_deref()), ("There", Some("🌊")), "by its title now")?;
    be::eq!(entry.block.as_deref(), Some("blk-1"), "and the thread's block")?;
    let of = be::some!(entry.comment.as_ref(), "the entry's comment")?;
    be::eq!(of.thread, thread.id, "in its thread")?;
    be::eq!(
        (entry.author.as_ref().map(|author| author.id), entry.excerpt.as_str()),
        (Some(ben), "moved?"),
        "by Ben, reading as it does"
    )?;
    Ok(())
}

/// A comment names Ben and an id no member has; Ben changes his name: the thread's comment answers him by the new
/// one, and the stranger not at all; so does Cid's entry of it.
///
/// Mutation this catches: the name stored with the comment or the entry (the old name would be answered); an unknown
/// id answered as a member.
#[tokio::test]
#[ignore = "database"]
async fn a_comment_answers_whom_it_names_by_their_name_now() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = member(pool, "Ann").await?;
    let ben = member(pool, "Ben").await?;
    let cid = member(pool, "Cid").await?;
    let page = page(pool, ann).await?;
    let body = format!("{} and {} and {}", at(UserId::generate()), at(ben), at(cid));
    be::ok!(comments::create(pool, ann, page, None, &body).await, "Ann names three")?;
    sqlx::query("UPDATE users SET name = 'Benjamin' WHERE id = $1").bind(ben.0).execute(pool).await?;

    let threads = be::ok!(comments::list(pool, page).await, "the page's threads")?;
    let thread = be::some!(threads.first(), "the thread")?;
    let comment = be::some!(thread.comments.first(), "its comment")?;
    let names: Vec<(UserId, &str)> = comment.mentions.iter().map(|named| (named.id, named.name.as_str())).collect();
    be::eq!(names, vec![(ben, "Benjamin"), (cid, "Cid")], "the members by their name now, the stranger left out")?;
    let entry = entry_of(pool, cid, comment.id).await?;
    be::eq!(entry.mentions, comment.mentions, "the entry names them alike")?;
    Ok(())
}

/// Whether `report` carries the pages error `wanted` accepts.
fn refused_as(report: &erris::Report, wanted: impl FnOnce(&pages::Error) -> bool) -> bool {
    report.unwrap_ref::<pages::Error>().is_some_and(wanted)
}

/// The index's reading of `block` of `page`, as the search indexer leaves it: its text `body`, naming `people`. A
/// reading before replaces the block's rows whole.
async fn indexed(pool: &PgPool, page: PageId, block: &str, body: &str, people: &[UserId]) -> erris::Result<()> {
    sqlx::query("INSERT INTO search_pages (page_id, indexed_seq) VALUES ($1, 0) ON CONFLICT (page_id) DO NOTHING")
        .bind(page.0)
        .execute(pool)
        .await?;
    sqlx::query("DELETE FROM search_blocks WHERE page_id = $1 AND block_id = $2")
        .bind(page.0)
        .bind(block)
        .execute(pool)
        .await?;
    sqlx::query("INSERT INTO search_blocks (page_id, block_id, pos, body) VALUES ($1, $2, $2, $3)")
        .bind(page.0)
        .bind(block)
        .bind(body)
        .execute(pool)
        .await?;
    let ids: Vec<uuid::Uuid> = people.iter().map(|member| member.0).collect();
    sqlx::query("INSERT INTO block_people (page_id, block_id, member_id) SELECT $1, $2, unnest($3::uuid[])")
        .bind(page.0)
        .bind(block)
        .bind(&ids)
        .execute(pool)
        .await?;
    Ok(())
}

/// What an entry is about, to compare orders by: its comment, or its block.
fn about(entry: &Entry) -> String {
    match &entry.comment {
        Some(of) => format!("comment {}", of.id),
        None => format!("block {:?}", entry.block),
    }
}

/// `member`'s Inbox as what each entry is about, in its order, and its number.
async fn abouts(pool: &PgPool, member: UserId) -> erris::Result<(Vec<String>, i64)> {
    let found = be::ok!(inbox::list(pool, member).await, "the Inbox answers")?;
    Ok((found.entries.iter().map(about).collect(), found.unread))
}

/// How many entries of pages' text the table holds.
async fn block_rows(pool: &PgPool) -> erris::Result<i64> {
    let rows: i64 = sqlx::query_scalar("SELECT count(*) FROM inbox WHERE page_id IS NOT NULL").fetch_one(pool).await?;
    Ok(rows)
}

/// Ben picks Ann in `blk-1` before the index has read it: neither a row nor the number shows it. Once the index holds
/// her name there, one entry: a mention by Ben, the block's text as the excerpt, no comment. Her name gone from the
/// block, or the page in the trash: none again; back, it is still unread. A text longer than an excerpt is cut at its
/// characters.
///
/// Mutation this catches: the entry shown without the index's row (`block_people` left out of the join: it would show
/// at once and after the name is gone); the page's entries left out of either arm or of the number; `visible` left out
/// of the block's arm (shown in the trash); the excerpt uncut, or cut by bytes; the author taken from anyone but
/// `inbox.author`.
#[tokio::test]
#[ignore = "database"]
async fn a_name_in_a_page_shows_once_the_index_holds_it() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = member(pool, "Ann").await?;
    let ben = member(pool, "Ben").await?;
    let page = page(pool, ben).await?;
    be::ok!(inbox::tell_on_block(pool, ben, page, "blk-1", ann).await, "Ben picks Ann")?;
    let found = be::ok!(inbox::list(pool, ann).await, "the Inbox")?;
    be::eq!((found.entries.len(), found.unread), (0, 0), "not read by the index yet: neither row nor number")?;

    indexed(pool, page, "blk-1", "ask Ann", &[ann]).await?;
    let found = be::ok!(inbox::list(pool, ann).await, "the Inbox")?;
    be::eq!(found.unread, 1, "counted")?;
    let entry = be::some!(found.entries.first(), "one entry")?;
    be::eq!(found.entries.len(), 1, "and only one")?;
    be::eq!(entry.comment, None, "about no comment")?;
    be::eq!((entry.page, entry.block.as_deref()), (page, Some("blk-1")), "on the block")?;
    let author = be::some!(entry.author.as_ref(), "a pick has its author")?;
    be::eq!((author.id, author.name.as_str()), (ben, "Ben"), "by Ben")?;
    be::eq!(entry.excerpt.as_str(), "ask Ann", "the block's text")?;
    be::eq!((entry.mention, entry.read, entry.mentions.len()), (true, false, 0), "a mention, unread, naming none")?;
    be::eq!(told(pool, ben).await?, vec![], "Ben is told of nothing")?;

    indexed(pool, page, "blk-1", "ask", &[]).await?;
    be::eq!(abouts(pool, ann).await?, (vec![], 0), "her name gone from the block: none")?;
    let long = "é".repeat(400);
    indexed(pool, page, "blk-1", &long, &[ann]).await?;
    let found = be::ok!(inbox::list(pool, ann).await, "the Inbox")?;
    let entry = be::some!(found.entries.first(), "the entry is back")?;
    be::eq!(entry.read, false, "still unread")?;
    be::eq!(entry.excerpt, "é".repeat(inbox::EXCERPT_CHARS), "cut at its characters")?;

    be::ok!(pages::trash(pool, page, ben).await, "the page goes to the trash")?;
    be::eq!(abouts(pool, ann).await?, (vec![], 0), "a page in the trash: none")?;
    be::ok!(pages::restore(pool, page).await, "the page comes back")?;
    be::eq!(abouts(pool, ann).await?.1, 1, "and so does the entry")?;
    Ok(())
}

/// Ben picks Ann in `blk-1`, she reads it; Cid picks her in the same block: one entry, unread, by Cid, under a new id.
/// Cid picks her in `blk-2`: a second entry.
///
/// Mutation this catches: `DO NOTHING` on the conflict (the entry would stay read, by Ben); the id kept (a list seen
/// before would read the new pick); the author or the time kept; the key not the block's (the second block would
/// replace the first).
#[tokio::test]
#[ignore = "database"]
async fn the_latest_pick_wins() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = member(pool, "Ann").await?;
    let ben = member(pool, "Ben").await?;
    let cid = member(pool, "Cid").await?;
    let page = page(pool, ben).await?;
    indexed(pool, page, "blk-1", "Ann", &[ann]).await?;
    indexed(pool, page, "blk-2", "Ann", &[ann]).await?;
    be::ok!(inbox::tell_on_block(pool, ben, page, "blk-1", ann).await, "Ben picks Ann")?;
    let read = be::ok!(inbox::read_block(pool, ann, page, "blk-1").await, "Ann reads it")?;
    let first = be::some!(read.entries.first(), "the entry")?.clone();
    be::eq!((read.unread, first.read), (0, true), "read")?;

    be::ok!(inbox::tell_on_block(pool, cid, page, "blk-1", ann).await, "Cid picks Ann in the same block")?;
    let found = be::ok!(inbox::list(pool, ann).await, "the Inbox")?;
    let again = be::some!(found.entries.first(), "the entry")?;
    be::eq!(found.entries.len(), 1, "one entry")?;
    be::eq!((again.read, again.author.as_ref().map(|author| author.id)), (false, Some(cid)), "unread, by Cid")?;
    be::sure!(again.id != first.id, "under a new id")?;
    be::sure!(again.told_at_ms >= first.told_at_ms, "at the new pick's moment")?;

    be::ok!(inbox::tell_on_block(pool, cid, page, "blk-2", ann).await, "Cid picks Ann in another block")?;
    let found = be::ok!(inbox::list(pool, ann).await, "the Inbox")?;
    be::eq!(found.unread, 2, "a second entry")?;
    let blocks: Vec<Option<&str>> = found.entries.iter().map(|entry| entry.block.as_deref()).collect();
    be::eq!(blocks, vec![Some("blk-2"), Some("blk-1")], "the newest first")?;
    Ok(())
}

/// Ann picking herself writes nothing; a member who does not exist is `NoMember`, a page that is gone `NotFound`, a
/// page in the trash `Trashed`, a text that is no block id refused as a comment's; none of them leaves a row.
///
/// Mutation this catches: `by` told of their own pick; the member not looked for (the foreign key would answer an
/// internal error); the page's standing not checked (an entry written on a trashed or missing page); the block id not
/// checked.
#[tokio::test]
#[ignore = "database"]
async fn naming_oneself_a_stranger_or_a_page_in_the_trash() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = member(pool, "Ann").await?;
    let ben = member(pool, "Ben").await?;
    let here = page(pool, ann).await?;
    let stranger = UserId::generate();
    indexed(pool, here, "blk-1", "Ann", &[ann, stranger]).await?;
    be::ok!(inbox::tell_on_block(pool, ann, here, "blk-1", ann).await, "Ann picks herself")?;
    be::eq!(abouts(pool, ann).await?, (vec![], 0), "and is told nothing")?;

    let report = be::err!(inbox::tell_on_block(pool, ann, here, "blk-1", stranger).await, "a stranger")?;
    be::sure!(refused_as(&report, |err| matches!(err, pages::Error::NoMember(id) if *id == stranger)), "{report:?}")?;
    let gone = PageId::generate();
    let report = be::err!(inbox::tell_on_block(pool, ann, gone, "blk-1", ben).await, "a page that is gone")?;
    be::sure!(refused_as(&report, |err| matches!(err, pages::Error::NotFound(id) if *id == gone)), "NotFound")?;
    let report = be::err!(inbox::tell_on_block(pool, ann, here, "a b", ben).await, "no block id")?;
    be::sure!(refused_as(&report, |err| matches!(err, pages::Error::CommentInvalid(_))), "refused: {report:?}")?;
    be::ok!(pages::trash(pool, here, ann).await, "the page goes to the trash")?;
    let report = be::err!(inbox::tell_on_block(pool, ann, here, "blk-1", ben).await, "a page in the trash")?;
    be::sure!(refused_as(&report, |err| matches!(err, pages::Error::Trashed(id) if *id == here)), "Trashed")?;
    be::eq!(block_rows(pool).await?, 0, "no row in any")?;
    Ok(())
}

/// Replies to Ann and picks of her in blocks, one after the other, 51 together: one order across both kinds, the newest
/// first, 50 shown and 51 counted; the same 50 once all are read, and none counted.
///
/// Mutation this catches: the two kinds ordered apart (all the blocks after all the comments); no limit once they are
/// in one order (51 rows); the number counting one kind (26 or 25); one kind left out of the read entries.
#[tokio::test]
#[ignore = "database"]
async fn both_kinds_stand_in_one_order_and_one_number() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = member(pool, "Ann").await?;
    let ben = member(pool, "Ben").await?;
    let page = page(pool, ann).await?;
    let thread = be::ok!(comments::create(pool, ann, page, None, "start").await, "Ann's thread")?;
    let mut told_of = Vec::new();
    for n in 0..51 {
        if n % 2 == 0 {
            let replied = be::ok!(comments::reply(pool, ben, thread.id, &format!("r{n}")).await, "Ben replies")?;
            told_of.push(format!("comment {}", last_of(&replied)?));
        } else {
            let block = format!("blk-{n}");
            indexed(pool, page, &block, "Ann", &[ann]).await?;
            be::ok!(inbox::tell_on_block(pool, ben, page, &block, ann).await, "Ben picks Ann")?;
            told_of.push(format!("block {:?}", Some(block)));
        }
    }
    let (shown, unread) = abouts(pool, ann).await?;
    be::eq!(unread, 51, "both kinds counted together")?;
    let newest: Vec<String> = told_of.iter().rev().take(50).cloned().collect();
    be::eq!(shown, newest, "50 shown, the newest first, both kinds in one order")?;
    let listed = be::ok!(inbox::list(pool, ann).await, "her Inbox")?;
    let first = be::some!(listed.entries.first(), "its newest entry")?;
    be::ok!(inbox::read_through(pool, ann, first.id).await, "all of it read")?;
    let (shown, unread) = abouts(pool, ann).await?;
    be::eq!(unread, 0, "none left unread")?;
    be::eq!(shown, newest, "the read ones in the same one order")?;
    Ok(())
}

/// Ann's entries of `blk-1` and `blk-2` and of a reply, Cid's of `blk-1`: `read_block` of `blk-1` reads Ann's entry of
/// it alone; `read_through` her newest then reads both kinds.
///
/// Mutation this catches: `read_block` not kept to the member (Cid's read) or to the block (`blk-2` read) or to the
/// page; `read_through` kept to comments.
#[tokio::test]
#[ignore = "database"]
async fn read_through_and_read_block() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = member(pool, "Ann").await?;
    let ben = member(pool, "Ben").await?;
    let cid = member(pool, "Cid").await?;
    let other = page(pool, ann).await?;
    let page = page(pool, ann).await?;
    let thread = be::ok!(comments::create(pool, ann, page, None, "start").await, "Ann's thread")?;
    be::ok!(comments::reply(pool, ben, thread.id, "reply").await, "Ben replies")?;
    for (on, block) in [(page, "blk-1"), (page, "blk-2"), (other, "blk-1")] {
        indexed(pool, on, block, "Ann and Cid", &[ann, cid]).await?;
        be::ok!(inbox::tell_on_block(pool, ben, on, block, ann).await, "Ben picks Ann")?;
    }
    be::ok!(inbox::tell_on_block(pool, ben, page, "blk-1", cid).await, "Ben picks Cid")?;

    let read = be::ok!(inbox::read_block(pool, ann, page, "blk-1").await, "Ann reads blk-1")?;
    be::eq!(read.unread, 3, "three of Ann's four stay unread")?;
    let read_ones: Vec<(PageId, Option<&str>)> =
        read.entries.iter().filter(|entry| entry.read).map(|entry| (entry.page, entry.block.as_deref())).collect();
    be::eq!(read_ones, vec![(page, Some("blk-1"))], "that block's entry alone")?;
    be::eq!(abouts(pool, cid).await?.1, 1, "Cid's stays unread")?;

    let newest = be::some!(read.entries.first(), "Ann's newest")?;
    let read = be::ok!(inbox::read_through(pool, ann, newest.id).await, "Ann marks all as read")?;
    be::eq!(read.unread, 0, "both kinds read")?;
    be::sure!(read.entries.iter().all(|entry| entry.read), "every entry shown read")?;
    be::eq!(read.entries.len(), 4, "all four still shown")?;
    Ok(())
}

/// Whom `read` answered, sorted, so that a test compares sets.
fn sorted(read: erris::Result<Vec<UserId>>) -> erris::Result<Vec<UserId>> {
    let mut people = be::ok!(read, "whom to tell is read")?;
    people.sort_unstable_by_key(|member| member.0);
    Ok(people)
}

/// `people` sorted, as [`sorted`] answers.
fn set_of(mut people: Vec<UserId>) -> Vec<UserId> {
    people.sort_unstable_by_key(|member| member.0);
    people
}

/// Ann's comment names Ben and Cid; her edit takes Cid out and names Dan: the comment concerns all three, Cid too,
/// whose entry still shows the old text in an open Inbox, and never Ann.
///
/// Mutation this catches: whom to tell read from the names the text holds now (Cid, named no more, would hear nothing);
/// the author counted (Ann told of her own edit); one row per entry kept (a member named twice listed twice).
#[tokio::test]
#[ignore = "database"]
async fn an_edit_concerns_everyone_the_comment_told() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = member(pool, "Ann").await?;
    let ben = member(pool, "Ben").await?;
    let cid = member(pool, "Cid").await?;
    let dan = member(pool, "Dan").await?;
    let page = page(pool, ann).await?;
    let body = format!("{} {} {}", at(ben), at(cid), at(ben));
    let first = last_of(&be::ok!(comments::create(pool, ann, page, None, &body).await, "Ann names Ben and Cid")?)?;
    let edited = format!("{} {}", at(ben), at(dan));
    be::ok!(comments::set_body(pool, ann, first, &edited).await, "Ann takes Cid out and names Dan")?;
    be::eq!(sorted(inbox::told_of(pool, first).await)?, set_of(vec![ben, cid, dan]), "all three it told")?;
    Ok(())
}

/// Ann starts a thread, Ben's reply names Cid; Ben deletes it: the deleted reply still concerns Ann, told as one who
/// wrote in the thread, and Cid, told by name.
///
/// Mutation this catches: the deleted comment's entries left out of the read (`deleted_at IS NULL`: nobody would hear
/// that the entry went, and the number would stay too high in an open tab).
#[tokio::test]
#[ignore = "database"]
async fn a_delete_concerns_everyone_the_comment_told() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = member(pool, "Ann").await?;
    let ben = member(pool, "Ben").await?;
    let cid = member(pool, "Cid").await?;
    let page = page(pool, ann).await?;
    let thread = be::ok!(comments::create(pool, ann, page, None, "start").await, "Ann starts a thread")?;
    let reply = last_of(&be::ok!(comments::reply(pool, ben, thread.id, &at(cid)).await, "Ben names Cid")?)?;
    be::ok!(comments::delete(pool, ben, reply).await, "Ben deletes his reply")?;
    be::eq!(sorted(inbox::told_of(pool, reply).await)?, set_of(vec![ann, cid]), "both it told")?;
    Ok(())
}

/// Under the page Ann trashes stand a child, with a block naming Cid, and a grandchild, with a thread where Ben was
/// told; beside them a child already in the trash by its own mark, with a thread where Dan was told. Before the trash
/// and after it, the page concerns Ben and Cid, not Dan, whose entry stays hidden either way; Ann, told of nothing, is
/// not among them.
///
/// Mutation this catches: the page alone read, not what is under it (Ben, told two levels down, would hear nothing);
/// the entries of blocks left out (Cid); a page in the trash by its own mark walked into (Dan); the walk stopped at the
/// root's own mark (after the trash nobody, and a restore would tell nobody).
#[tokio::test]
#[ignore = "database"]
async fn a_trash_concerns_everyone_with_an_entry_under_the_page() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = member(pool, "Ann").await?;
    let ben = member(pool, "Ben").await?;
    let cid = member(pool, "Cid").await?;
    let dan = member(pool, "Dan").await?;
    let root = page(pool, ann).await?;
    let child = be::ok!(pages::create(pool, ann, Some(root), None).await, "a child")?.id;
    let grandchild = be::ok!(pages::create(pool, ann, Some(child), None).await, "a grandchild")?.id;
    let hidden = be::ok!(pages::create(pool, ann, Some(root), None).await, "another child")?.id;

    be::ok!(comments::create(pool, ann, grandchild, None, &at(ben)).await, "Ann names Ben below")?;
    be::eq!(told(pool, ben).await?.len(), 1, "Ben is told")?;
    be::ok!(inbox::tell_on_block(pool, ann, child, "blk-1", cid).await, "Ann picks Cid in the child")?;
    be::ok!(comments::create(pool, ann, hidden, None, &at(dan)).await, "Ann names Dan in the other child")?;
    be::ok!(pages::trash(pool, hidden, ann).await, "the other child goes to the trash first")?;

    be::eq!(sorted(inbox::told_under(pool, root).await)?, set_of(vec![ben, cid]), "before the trash")?;
    be::ok!(pages::trash(pool, root, ann).await, "Ann trashes the page")?;
    be::eq!(sorted(inbox::told_under(pool, root).await)?, set_of(vec![ben, cid]), "and after it")?;
    Ok(())
}

/// A page whose thread told nobody, a first comment and a page with no entry: nobody to tell.
///
/// Mutation this catches: a read not bound to its comment or its pages (every entry of the database would answer:
/// the other page's Ben).
#[tokio::test]
#[ignore = "database"]
async fn nobody_told_is_nobody_to_tell() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = member(pool, "Ann").await?;
    let ben = member(pool, "Ben").await?;
    let quiet = page(pool, ann).await?;
    let other = page(pool, ann).await?;
    let first = last_of(&be::ok!(comments::create(pool, ann, quiet, None, "alone").await, "Ann writes")?)?;
    be::ok!(comments::create(pool, ann, other, None, &at(ben)).await, "Ann names Ben elsewhere")?;
    be::eq!(sorted(inbox::told_of(pool, first).await)?, vec![], "the first comment told nobody")?;
    be::eq!(sorted(inbox::told_under(pool, quiet).await)?, vec![], "the page concerns nobody")?;
    Ok(())
}

/// A reminder of `member` at `at` (a moment PostgreSQL reads) in `block` of `page`, as the search indexer leaves it:
/// the page's and the block's rows put in when missing, the reminder `pending` or told. Its date is `date`.
async fn reminder(
    pool: &PgPool,
    page: PageId,
    block: &str,
    member: UserId,
    at: &str,
    date: &str,
    pending: bool,
) -> erris::Result<()> {
    sqlx::query("INSERT INTO search_pages (page_id, indexed_seq) VALUES ($1, 0) ON CONFLICT (page_id) DO NOTHING")
        .bind(page.0)
        .execute(pool)
        .await?;
    sqlx::query(
        "INSERT INTO search_blocks (page_id, block_id, pos, body) VALUES ($1, $2, $2, 'call the printer')
         ON CONFLICT (page_id, block_id) DO NOTHING",
    )
    .bind(page.0)
    .bind(block)
    .execute(pool)
    .await?;
    sqlx::query(
        "INSERT INTO block_reminders (page_id, block_id, member_id, at, date, pending)
         VALUES ($1, $2, $3, $4::timestamptz, $5, $6)",
    )
    .bind(page.0)
    .bind(block)
    .bind(member.0)
    .bind(at)
    .bind(date)
    .bind(pending)
    .execute(pool)
    .await?;
    Ok(())
}

/// The reminders of `member` still to be told, by moment as text in UTC.
async fn pending_of(pool: &PgPool, member: UserId) -> erris::Result<Vec<String>> {
    let rows = sqlx::query_scalar(
        "SELECT to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') FROM block_reminders
         WHERE member_id = $1 AND pending ORDER BY at",
    )
    .bind(member.0)
    .fetch_all(pool)
    .await?;
    Ok(rows)
}

/// A moment long gone and one far ahead.
const GONE: &str = "2000-01-01 10:00+00";
const AHEAD: &str = "2199-01-01 10:00+00";

/// Ann's reminder whose moment came is told: one unread entry with no author, naming nobody, its date and the block's
/// text, told now; the reminder no longer pending. A stranger's id due beside it tells nobody and is cleared too; Ben's
/// reminder still to come is left pending. A second round tells nobody.
///
/// Mutation this catches: `pending` not cleared (told every round); a reminder told before its moment; an id no member
/// has written (the foreign key fails the round); the entry written with an author or as a mention; the date or the
/// moment not carried into the entry; the members told answered twice.
#[tokio::test]
#[ignore = "database"]
async fn a_reminder_whose_moment_came_is_told_once() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = member(pool, "Ann").await?;
    let ben = member(pool, "Ben").await?;
    let here = page(pool, ann).await?;
    reminder(pool, here, "blk-1", ann, GONE, "2000-01-01T11:00", true).await?;
    reminder(pool, here, "blk-2", ann, GONE, "2000-01-01", true).await?;
    reminder(pool, here, "blk-1", UserId::generate(), GONE, "2000-01-01T11:00", true).await?;
    reminder(pool, here, "blk-1", ben, AHEAD, "2199-01-01T11:00", true).await?;

    let told = be::ok!(inbox::remind_due(pool, 100).await, "a round")?.told;
    be::eq!(told, vec![ann], "Ann is told, once")?;
    let found = be::ok!(inbox::list(pool, ann).await, "Ann's Inbox")?;
    be::eq!(found.unread, 2, "two entries, unread")?;
    let entry = be::some!(found.entries.iter().find(|entry| entry.block.as_deref() == Some("blk-1")), "blk-1's")?;
    be::eq!(entry.author, None, "sent by nobody")?;
    be::eq!((entry.mention, entry.read, entry.comment.is_none()), (false, false, true), "no mention, unread")?;
    be::eq!(entry.remind_date.as_deref(), Some("2000-01-01T11:00"), "about its date")?;
    be::eq!((entry.page, entry.excerpt.as_str()), (here, "call the printer"), "on its page, the block's text")?;
    let late: bool = sqlx::query_scalar("SELECT created_at > now() - interval '1 hour' FROM inbox WHERE id = $1")
        .bind(entry.id)
        .fetch_one(pool)
        .await?;
    be::sure!(late, "told now, not at the moment it was for")?;
    let pending: i64 = sqlx::query_scalar("SELECT count(*) FROM block_reminders WHERE pending").fetch_one(pool).await?;
    be::eq!(pending, 1, "only Ben's reminder to come stays pending")?;
    be::eq!(pending_of(pool, ben).await?, vec!["2199-01-01 10:00".to_owned()], "Ben's")?;
    be::eq!(be::ok!(inbox::remind_due(pool, 100).await, "a second round")?.told, vec![], "tells nobody")?;
    be::eq!(be::ok!(inbox::list(pool, ann).await, "Ann's Inbox")?.unread, 2, "still two")?;
    Ok(())
}

/// A round takes at most its limit, soonest first; the next takes the rest. A reminder another transaction holds is
/// passed over, not waited for, and told by the round after it lets go.
///
/// Mutation this catches: the limit dropped or the order turned (the latest told first); `SKIP LOCKED` dropped (the
/// round waits on the held row) or `FOR UPDATE` dropped (the held row told under its holder).
#[tokio::test]
#[ignore = "database"]
async fn a_round_takes_its_limit_and_passes_over_what_is_held() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = member(pool, "Ann").await?;
    let here = page(pool, ann).await?;
    for (block, at) in
        [("blk-1", "2000-01-01 10:00+00"), ("blk-2", "2000-01-01 09:00+00"), ("blk-3", "2000-01-01 11:00+00")]
    {
        reminder(pool, here, block, ann, at, "2000-01-01", true).await?;
    }
    be::eq!(be::ok!(inbox::remind_due(pool, 2).await, "a round of two")?.told, vec![ann], "Ann told")?;
    be::eq!(pending_of(pool, ann).await?, vec!["2000-01-01 11:00".to_owned()], "the latest left for later")?;

    reminder(pool, here, "blk-4", ann, "2000-01-01 12:00+00", "2000-01-01", true).await?;
    let mut held = pool.begin().await?;
    sqlx::query("SELECT 1 FROM block_reminders WHERE block_id = 'blk-3' FOR UPDATE").execute(&mut *held).await?;
    let round = tokio::time::timeout(std::time::Duration::from_secs(5), inbox::remind_due(pool, 10)).await;
    let round = be::some!(round.ok(), "the round does not wait on the held reminder")?;
    be::eq!(be::ok!(round, "the round answers")?.told, vec![ann], "the free one told")?;
    be::eq!(pending_of(pool, ann).await?, vec!["2000-01-01 11:00".to_owned()], "the held one still pending")?;
    held.rollback().await?;
    be::eq!(be::ok!(inbox::remind_due(pool, 10).await, "the next round")?.told, vec![ann], "the held one told now")?;
    be::empty!(&pending_of(pool, ann).await?, "none left")?;
    Ok(())
}

/// The entry of a reminder shows while the index holds that reminder: its date changed (the old moment gone, a new one
/// in its place), the entry of the old one is neither shown nor counted, and the new one is told when it comes. A page
/// in the trash hides it; a reminder due while the page lies there is told and shows, unread, after the restore. An
/// entry already standing for the member, block and moment (brought along by a move) is left as it was, read, and
/// tells nobody anew.
///
/// Mutation this catches: the reminder's arm joined without the moment (the old entry shown beside the new one);
/// without `visible` (shown in the trash); a reminder of a page in the trash never told (lost after the restore); the
/// conflict updating the entry (a moved entry unread again) or counted as told anew.
#[tokio::test]
#[ignore = "database"]
async fn a_reminders_entry_follows_the_index_and_the_trash() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = member(pool, "Ann").await?;
    let here = page(pool, ann).await?;
    reminder(pool, here, "blk-1", ann, "2000-01-01 10:00+00", "2000-01-01T11:00", true).await?;
    be::ok!(inbox::remind_due(pool, 10).await, "told")?;
    be::eq!(be::ok!(inbox::list(pool, ann).await, "Ann's Inbox")?.unread, 1, "one entry")?;

    sqlx::query("DELETE FROM block_reminders WHERE page_id = $1").bind(here.0).execute(pool).await?;
    reminder(pool, here, "blk-1", ann, "2000-01-02 10:00+00", "2000-01-02T11:00", true).await?;
    let found = be::ok!(inbox::list(pool, ann).await, "Ann's Inbox")?;
    be::eq!(
        (found.unread, found.entries.len()),
        (0, 0),
        "the date changed: the old entry hidden, the new not yet told"
    )?;
    be::ok!(inbox::remind_due(pool, 10).await, "the new moment comes")?;
    let found = be::ok!(inbox::list(pool, ann).await, "Ann's Inbox")?;
    let dates: Vec<Option<String>> = found.entries.iter().map(|entry| entry.remind_date.clone()).collect();
    be::eq!(dates, vec![Some("2000-01-02T11:00".to_owned())], "the new one alone")?;

    be::ok!(pages::trash(pool, here, ann).await, "the page goes to the trash")?;
    reminder(pool, here, "blk-2", ann, "2000-01-03 10:00+00", "2000-01-03", true).await?;
    be::eq!(be::ok!(inbox::remind_due(pool, 10).await, "due in the trash")?.told, vec![ann], "told even so")?;
    be::eq!(be::ok!(inbox::list(pool, ann).await, "Ann's Inbox")?.unread, 0, "hidden in the trash")?;
    be::ok!(pages::restore(pool, here).await, "the page comes back")?;
    be::eq!(be::ok!(inbox::list(pool, ann).await, "Ann's Inbox")?.unread, 2, "both back, unread")?;

    sqlx::query(
        "INSERT INTO inbox (page_id, block_id, user_id, mention, created_at, read_at, remind_at, remind_date)
         VALUES ($1, 'blk-3', $2, false, now(), now(), '2000-01-04 10:00+00', '2000-01-04')",
    )
    .bind(here.0)
    .bind(ann.0)
    .execute(pool)
    .await?;
    reminder(pool, here, "blk-3", ann, "2000-01-04 10:00+00", "2000-01-04", true).await?;
    be::eq!(be::ok!(inbox::remind_due(pool, 10).await, "a moved one due")?.told, vec![], "nobody told anew")?;
    let found = be::ok!(inbox::list(pool, ann).await, "Ann's Inbox")?;
    let moved = be::some!(found.entries.iter().find(|entry| entry.block.as_deref() == Some("blk-3")), "blk-3's")?;
    be::sure!(moved.read, "left read, as it stood")?;
    be::empty!(&pending_of(pool, ann).await?, "and no longer pending")?;
    Ok(())
}

/// Ben's name for Ann and Ann's reminder in one block stand side by side, two entries; reading the block reads both.
///
/// Mutation this catches: one key for a block's name and its reminders (the second refused, or replacing the first);
/// the name's arm taking a reminder's entry too (shown twice); reading the block reading the name alone.
#[tokio::test]
#[ignore = "database"]
async fn a_name_and_a_reminder_of_one_block_stand_side_by_side() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = member(pool, "Ann").await?;
    let ben = member(pool, "Ben").await?;
    let here = page(pool, ben).await?;
    be::ok!(inbox::tell_on_block(pool, ben, here, "blk-1", ann).await, "Ben picks Ann")?;
    indexed(pool, here, "blk-1", "ask Ann", &[ann]).await?;
    reminder(pool, here, "blk-1", ann, GONE, "2000-01-01", true).await?;
    be::ok!(inbox::remind_due(pool, 10).await, "the reminder told")?;
    be::ok!(inbox::tell_on_block(pool, ben, here, "blk-1", ann).await, "Ben picks Ann again")?;
    let found = be::ok!(inbox::list(pool, ann).await, "Ann's Inbox")?;
    be::eq!((found.unread, found.entries.len()), (2, 2), "two entries")?;
    let kinds: Vec<bool> = found.entries.iter().map(|entry| entry.remind_date.is_some()).collect();
    be::eq!(kinds, vec![false, true], "the pick, the newest, then the reminder")?;
    let read = be::ok!(inbox::read_block(pool, ann, here, "blk-1").await, "Ann reads the block")?;
    be::eq!(read.unread, 0, "both read")?;
    Ok(())
}

/// Ann's reminders still to come, the soonest first, with the page and the block's text; not one gone by, one told,
/// one on a page in the trash, nor Ben's.
///
/// Mutation this catches: `pending` or the moment left out (a past or told reminder listed); `visible` left out (the
/// trashed page's listed); the member left out (Ben's listed); the order turned.
#[tokio::test]
#[ignore = "database"]
async fn upcoming_lists_what_is_still_to_come() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = member(pool, "Ann").await?;
    let ben = member(pool, "Ben").await?;
    let here = page(pool, ann).await?;
    let binned = page(pool, ann).await?;
    reminder(pool, here, "blk-1", ann, "2199-01-02 10:00+00", "2199-01-02T11:00", true).await?;
    reminder(pool, here, "blk-2", ann, AHEAD, "2199-01-01", true).await?;
    reminder(pool, here, "blk-3", ann, GONE, "2000-01-01", true).await?;
    reminder(pool, here, "blk-4", ann, "2199-01-03 10:00+00", "2199-01-03", false).await?;
    reminder(pool, here, "blk-1", ben, AHEAD, "2199-01-01", true).await?;
    reminder(pool, binned, "blk-1", ann, AHEAD, "2199-01-01", true).await?;
    be::ok!(pages::trash(pool, binned, ann).await, "a page to the trash")?;

    let upcoming = be::ok!(inbox::upcoming(pool, ann).await, "Ann's reminders to come")?;
    let listed: Vec<(PageId, &str, &str, i64, &str)> = upcoming
        .iter()
        .map(|up| (up.page, up.block.as_str(), up.date.as_str(), up.at_ms, up.excerpt.as_str()))
        .collect();
    be::eq!(
        listed,
        vec![
            (here, "blk-2", "2199-01-01", 7_226_618_400_000, "call the printer"),
            (here, "blk-1", "2199-01-02T11:00", 7_226_704_800_000, "call the printer"),
        ],
        "the two to come, the soonest first"
    )?;
    Ok(())
}
