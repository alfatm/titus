//! Comments on pages and their blocks (D-035): threads, each on a block of a page or on the page itself, each
//! holding its comments, one level deep. [`list`] reads a page's threads; [`create`], [`reply`], [`set_body`],
//! [`delete`] and [`set_resolved`] write, each answering the thread as it stands after the write.
//!
//! Any member starts a thread, replies, resolves and reopens; only its author changes or deletes a comment. A
//! deleted comment keeps its row (D-002) and is never answered again; a thread with none left is answered nowhere,
//! and takes no reply. A page in the trash answers its threads and takes no write.
//!
//! Every write locks its thread's row first (`FOR UPDATE`), under READ COMMITTED, so a reply and a resolve, or a
//! reply and the delete of the thread's last comment, are ordered, and each reads what the one before it committed.
//! Every moment is `clock_timestamp()`: `now()` is the transaction's start, so a write that waited for the lock
//! would stand before the one it waited for. No tree lock is taken: holding it would serialise every comment with
//! every tree change, and a page trashed in the moment a comment is written only keeps that comment, which shows
//! once the page is restored. A page purged for good takes its threads with it (`ON DELETE CASCADE`).
//!
//! A comment tells members of it through their Inbox (D-036): a reply tells everyone with an undeleted comment in the
//! thread, and any comment tells the members its text names, an edit only those it adds. Never its own author. The
//! entries are written in the comment's own transaction, so they stand or fall with it: a comment never stands
//! untold, and a refused one tells nobody. Who replies has read the thread: their entries of it are read by the reply.

use crate::inbox::{mark_thread, tell};
use crate::{Error, ensure_standing, standing};
use erris::prelude::*;
use model::comment::{comment_body, mentions_of};
use model::id::{CommentId, PageId, ThreadId, UserId};
use model::link::is_block_id;
use sqlx::{PgConnection, PgPool, Row as _};
use std::collections::HashMap;

/// The member as a comment shows them.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Author {
    pub id: UserId,
    /// The display name the member's last sign-in carried.
    pub name: String,
    /// The picture the member's last sign-in carried.
    pub picture_url: Option<String>,
}

/// The members `ids` names that exist, by id. No id: nothing is asked.
pub(crate) async fn members_named(conn: &mut PgConnection, ids: &[UserId]) -> erris::Result<HashMap<UserId, Author>> {
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    let ids: Vec<uuid::Uuid> = ids.iter().map(|id| id.0).collect();
    let rows = sqlx::query("SELECT id, name, picture_url FROM users WHERE id = ANY($1)")
        .bind(&ids)
        .fetch_all(&mut *conn)
        .await?;
    let named = rows.iter().map(|row| {
        let id = UserId(row.get("id"));
        (id, Author { id, name: row.get("name"), picture_url: row.get("picture_url") })
    });
    Ok(named.collect())
}

/// One comment of a thread, never a deleted one.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Comment {
    pub id: CommentId,
    pub author: Author,
    pub body: String,
    /// The members the text names that exist, in the order they first stand.
    pub mentions: Vec<Author>,
    /// When it was written, in milliseconds since the Unix epoch.
    pub created_at_ms: i64,
    /// When its text was last changed, in milliseconds since the Unix epoch; none when never.
    pub edited_at_ms: Option<i64>,
}

/// Who resolved a thread, and when.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Resolved {
    pub by: Author,
    /// In milliseconds since the Unix epoch.
    pub at_ms: i64,
}

/// A thread with its comments, the oldest first: at least one.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Thread {
    pub id: ThreadId,
    pub page: PageId,
    /// The block the thread is on, whether or not it still stands, by its id in the page a move took it to; none: the
    /// whole page.
    pub block: Option<String>,
    /// The start of the selected text the thread is about, as it read then; none: the whole block or page.
    pub quote: Option<String>,
    /// None while the thread is open.
    pub resolved: Option<Resolved>,
    pub comments: Vec<Comment>,
}

/// What a delete leaves: the page, and the thread unless none of its comments is left.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Deleted {
    pub page: PageId,
    pub thread: Option<Thread>,
}

/// The refusal of a body that holds no text or too much of it.
const BODY_REFUSED: &str = "a comment holds 1 to 10 000 characters";

/// Every thread of `page`, open and resolved, the oldest first, each with its comments, the oldest first; the
/// deleted comments left out, and the threads with none left. A page in the trash answers too; one the table never
/// saw is [`Error::NotFound`].
pub async fn list(pool: &PgPool, page: PageId) -> erris::Result<Vec<Thread>> {
    let standing = standing(pool, page).await?;
    if standing == crate::Standing::Missing {
        return Err(Error::NotFound(page).into());
    }
    let mut conn = pool.acquire().await?;
    threads_of(&mut conn, Which::OfPage(page)).await
}

/// One thread as `list` answers it, whatever page it stands on by now: a move takes it along with its block (D-022).
/// [`Error::NoThread`] when none of its comments is left.
pub async fn thread(pool: &PgPool, id: ThreadId) -> erris::Result<Thread> {
    let mut conn = pool.acquire().await?;
    one_thread(&mut conn, id).await
}

/// Start a thread on `block` of `page`, or on the page itself when none, with `by`'s first comment `body`.
pub async fn create(pool: &PgPool, by: UserId, page: PageId, block: Option<&str>, body: &str) -> erris::Result<Thread> {
    let body = checked_body(body)?;
    let named = block.is_some_and(|block| !is_block_id(block));
    if named {
        return Err(Error::CommentInvalid("that is no block id").into());
    }
    let mut tx = pool.begin().await?;
    read_committed(&mut tx).await?;
    // The page's row held against a purge until the thread is in: a purge already under way is waited for, and a
    // page it took is `NotFound`, never the thread's foreign key failing as a fault.
    let held: Option<uuid::Uuid> = sqlx::query_scalar("SELECT id FROM pages WHERE id = $1 FOR KEY SHARE")
        .bind(page.0)
        .fetch_optional(&mut *tx)
        .await?;
    if held.is_none() {
        return Err(Error::NotFound(page).into());
    }
    ensure_standing(&mut tx, page).await?;
    let thread = ThreadId::generate();
    sqlx::query(
        "INSERT INTO comment_threads (id, page_id, block_id, quote, created_at)
         VALUES ($1, $2, $3, NULL, clock_timestamp())",
    )
    .bind(thread.0)
    .bind(page.0)
    .bind(block)
    .execute(&mut *tx)
    .await?;
    let comment = insert_comment(&mut tx, thread, by, &body).await?;
    tell(&mut tx, by, comment, &mentions_of(&body), None).await?;
    let answer = one_thread(&mut tx, thread).await?;
    tx.commit().await?;
    Ok(answer)
}

/// Add `by`'s comment `body` to the end of `thread`, reopening it when it was resolved. A thread with none of its
/// comments left is [`Error::NoThread`]: the reply would land where nobody sees it. `by`'s entries of the thread are
/// read: who answers has read it.
pub async fn reply(pool: &PgPool, by: UserId, thread: ThreadId, body: &str) -> erris::Result<Thread> {
    let body = checked_body(body)?;
    let mut tx = pool.begin().await?;
    read_committed(&mut tx).await?;
    let page = lock_thread(&mut tx, thread).await?;
    ensure_standing(&mut tx, page).await?;
    ensure_shown(&mut tx, thread).await?;
    let comment = insert_comment(&mut tx, thread, by, &body).await?;
    tell(&mut tx, by, comment, &mentions_of(&body), Some(thread)).await?;
    mark_thread(&mut tx, by, thread).await?;
    sqlx::query("UPDATE comment_threads SET resolved_at = NULL, resolved_by = NULL WHERE id = $1")
        .bind(thread.0)
        .execute(&mut *tx)
        .await?;
    let answer = one_thread(&mut tx, thread).await?;
    tx.commit().await?;
    Ok(answer)
}

/// Replace the text of `by`'s own `comment` with `body`. The text it already has, once folded, writes nothing and
/// leaves no edited mark. A deleted comment is [`Error::NoComment`]; another member's is [`Error::NotYourComment`].
/// A new text tells the members it names that the old one did not, at the edit's moment.
pub async fn set_body(pool: &PgPool, by: UserId, comment: CommentId, body: &str) -> erris::Result<Thread> {
    let body = checked_body(body)?;
    let mut tx = pool.begin().await?;
    read_committed(&mut tx).await?;
    let held = lock_comment(&mut tx, comment).await?;
    ensure_standing(&mut tx, held.page).await?;
    if held.deleted {
        return Err(Error::NoComment(comment).into());
    }
    if held.author != by {
        return Err(Error::NotYourComment(comment).into());
    }
    if held.body != body {
        sqlx::query("UPDATE comments SET body = $2, edited_at = clock_timestamp() WHERE id = $1")
            .bind(comment.0)
            .bind(&body)
            .execute(&mut *tx)
            .await?;
        let before = mentions_of(&held.body);
        let added: Vec<UserId> = mentions_of(&body).into_iter().filter(|member| !before.contains(member)).collect();
        tell(&mut tx, by, comment, &added, None).await?;
    }
    let answer = one_thread(&mut tx, held.thread).await?;
    tx.commit().await?;
    Ok(answer)
}

/// Delete `by`'s own `comment`: its row stays, hidden for good. Deleting it again writes nothing. Another member's
/// is [`Error::NotYourComment`]. Answers the thread, none when none of its comments is left.
pub async fn delete(pool: &PgPool, by: UserId, comment: CommentId) -> erris::Result<Deleted> {
    let mut tx = pool.begin().await?;
    read_committed(&mut tx).await?;
    let held = lock_comment(&mut tx, comment).await?;
    ensure_standing(&mut tx, held.page).await?;
    if held.author != by {
        return Err(Error::NotYourComment(comment).into());
    }
    if !held.deleted {
        sqlx::query("UPDATE comments SET deleted_at = clock_timestamp() WHERE id = $1")
            .bind(comment.0)
            .execute(&mut *tx)
            .await?;
    }
    let mut left = threads_of(&mut tx, Which::One(held.thread)).await?;
    tx.commit().await?;
    Ok(Deleted { page: held.page, thread: left.pop() })
}

/// Resolve `thread` as `by` (`on`) or reopen it. The state it already has writes nothing: a thread resolved again
/// keeps the member who resolved it first, and the moment. A thread with none of its comments left is
/// [`Error::NoThread`].
pub async fn set_resolved(pool: &PgPool, by: UserId, thread: ThreadId, on: bool) -> erris::Result<Thread> {
    let mut tx = pool.begin().await?;
    read_committed(&mut tx).await?;
    let page = lock_thread(&mut tx, thread).await?;
    ensure_standing(&mut tx, page).await?;
    ensure_shown(&mut tx, thread).await?;
    if on {
        sqlx::query(
            "UPDATE comment_threads SET resolved_at = clock_timestamp(), resolved_by = $2
             WHERE id = $1 AND resolved_at IS NULL",
        )
        .bind(thread.0)
        .bind(by.0)
        .execute(&mut *tx)
        .await?;
    } else {
        sqlx::query("UPDATE comment_threads SET resolved_at = NULL, resolved_by = NULL WHERE id = $1")
            .bind(thread.0)
            .execute(&mut *tx)
            .await?;
    }
    let answer = one_thread(&mut tx, thread).await?;
    tx.commit().await?;
    Ok(answer)
}

/// The body as it is kept, or [`Error::CommentInvalid`] before anything touches the database.
fn checked_body(raw: &str) -> erris::Result<String> {
    let body = comment_body(raw);
    let Some(body) = body else {
        return Err(Error::CommentInvalid(BODY_REFUSED).into());
    };
    Ok(body)
}

/// The first statement of every write: each statement after the thread's lock must see what the lock's last holder
/// committed, which a snapshot taken before the lock would not.
async fn read_committed(conn: &mut PgConnection) -> erris::Result<()> {
    sqlx::query("SET TRANSACTION ISOLATION LEVEL READ COMMITTED").execute(&mut *conn).await?;
    Ok(())
}

/// Lock `thread`'s row for the transaction and answer its page; no row is [`Error::NoThread`].
async fn lock_thread(conn: &mut PgConnection, thread: ThreadId) -> erris::Result<PageId> {
    let row = sqlx::query("SELECT page_id FROM comment_threads WHERE id = $1 FOR UPDATE")
        .bind(thread.0)
        .fetch_optional(&mut *conn)
        .await?;
    let Some(row) = row else {
        return Err(Error::NoThread(thread).into());
    };
    Ok(PageId(row.get("page_id")))
}

/// A comment as a write finds it once its thread is locked.
struct Held {
    thread: ThreadId,
    page: PageId,
    author: UserId,
    body: String,
    deleted: bool,
}

/// Lock the thread of `comment`, then read the comment: its thread never changes, so it is read first, but its
/// author, text and deletion are read only once the lock is held — read with the lock, they could be from before it.
/// No row is [`Error::NoComment`].
async fn lock_comment(conn: &mut PgConnection, comment: CommentId) -> erris::Result<Held> {
    let row =
        sqlx::query("SELECT thread_id FROM comments WHERE id = $1").bind(comment.0).fetch_optional(&mut *conn).await?;
    let Some(row) = row else {
        return Err(Error::NoComment(comment).into());
    };
    let thread = ThreadId(row.get("thread_id"));
    let page = lock_thread(conn, thread).await?;
    let row = sqlx::query("SELECT author, body, deleted_at IS NOT NULL AS deleted FROM comments WHERE id = $1")
        .bind(comment.0)
        .fetch_one(&mut *conn)
        .await?;
    Ok(Held { thread, page, author: UserId(row.get("author")), body: row.get("body"), deleted: row.get("deleted") })
}

/// [`Error::NoThread`] for a thread none of whose comments is left: it is shown nowhere and takes no write.
async fn ensure_shown(conn: &mut PgConnection, thread: ThreadId) -> erris::Result<()> {
    let row =
        sqlx::query("SELECT EXISTS (SELECT 1 FROM comments WHERE thread_id = $1 AND deleted_at IS NULL) AS shown")
            .bind(thread.0)
            .fetch_one(&mut *conn)
            .await?;
    let shown: bool = row.get("shown");
    if !shown {
        return Err(Error::NoThread(thread).into());
    }
    Ok(())
}

/// Add `by`'s comment to the end of `thread`; answers the comment's id.
async fn insert_comment(conn: &mut PgConnection, thread: ThreadId, by: UserId, body: &str) -> erris::Result<CommentId> {
    let comment = CommentId::generate();
    sqlx::query(
        "INSERT INTO comments (id, thread_id, author, body, created_at) VALUES ($1, $2, $3, $4, clock_timestamp())",
    )
    .bind(comment.0)
    .bind(thread.0)
    .bind(by.0)
    .bind(body)
    .execute(&mut *conn)
    .await?;
    Ok(comment)
}

/// The thread a write answers, as it stands now; [`Error::NoThread`] when none of its comments is left.
async fn one_thread(conn: &mut PgConnection, thread: ThreadId) -> erris::Result<Thread> {
    let mut found = threads_of(conn, Which::One(thread)).await?;
    let Some(one) = found.pop() else {
        return Err(Error::NoThread(thread).into());
    };
    Ok(one)
}

/// Which threads a read takes.
enum Which {
    OfPage(PageId),
    One(ThreadId),
}

/// The threads `which` names, each with its undeleted comments, a thread with none left out: one read, its rows folded
/// into threads in the order they come; then one read of every member the comments name.
async fn threads_of(conn: &mut PgConnection, which: Which) -> erris::Result<Vec<Thread>> {
    let (page, one) = match which {
        Which::OfPage(page) => (Some(page.0), None),
        Which::One(thread) => (None, Some(thread.0)),
    };
    let rows = sqlx::query(
        "SELECT t.id AS thread_id, t.page_id, t.block_id, t.quote,
                (floor(extract(epoch FROM t.resolved_at) * 1000))::bigint AS resolved_at_ms,
                r.id AS resolver_id, r.name AS resolver_name, r.picture_url AS resolver_picture,
                c.id AS comment_id, c.body,
                (floor(extract(epoch FROM c.created_at) * 1000))::bigint AS created_at_ms,
                (floor(extract(epoch FROM c.edited_at) * 1000))::bigint AS edited_at_ms,
                a.id AS author_id, a.name AS author_name, a.picture_url AS author_picture
         FROM comment_threads t
         JOIN comments c ON c.thread_id = t.id AND c.deleted_at IS NULL
         JOIN users a ON a.id = c.author
         LEFT JOIN users r ON r.id = t.resolved_by
         WHERE t.page_id = $1 OR t.id = $2
         ORDER BY t.created_at, t.id, c.created_at, c.id",
    )
    .bind(page)
    .bind(one)
    .fetch_all(&mut *conn)
    .await?;
    let mut threads: Vec<Thread> = Vec::new();
    for row in &rows {
        let id = ThreadId(row.get("thread_id"));
        let comment = Comment {
            id: CommentId(row.get("comment_id")),
            author: Author {
                id: UserId(row.get("author_id")),
                name: row.get("author_name"),
                picture_url: row.get("author_picture"),
            },
            body: row.get("body"),
            mentions: Vec::new(),
            created_at_ms: row.get("created_at_ms"),
            edited_at_ms: row.get("edited_at_ms"),
        };
        let last = threads.last_mut().filter(|thread| thread.id == id);
        if let Some(thread) = last {
            thread.comments.push(comment);
            continue;
        }
        let resolved_at_ms: Option<i64> = row.get("resolved_at_ms");
        let resolver_id: Option<uuid::Uuid> = row.get("resolver_id");
        let resolver_name: Option<String> = row.get("resolver_name");
        let resolved = match (resolved_at_ms, resolver_id, resolver_name) {
            (Some(at_ms), Some(resolver), Some(name)) => {
                Some(Resolved {
                    by: Author { id: UserId(resolver), name, picture_url: row.get("resolver_picture") },
                    at_ms,
                })
            }
            _ => None,
        };
        threads.push(Thread {
            id,
            page: PageId(row.get("page_id")),
            block: row.get("block_id"),
            quote: row.get("quote"),
            resolved,
            comments: vec![comment],
        });
    }
    let comments = || threads.iter().flat_map(|thread| thread.comments.iter());
    let mut ids: Vec<UserId> = comments().flat_map(|comment| mentions_of(&comment.body)).collect();
    ids.sort_unstable_by_key(|id| id.0);
    ids.dedup();
    let named = members_named(conn, &ids).await?;
    for comment in threads.iter_mut().flat_map(|thread| thread.comments.iter_mut()) {
        let mentions = mentions_of(&comment.body).into_iter().filter_map(|id| named.get(&id).cloned());
        comment.mentions = mentions.collect();
    }
    Ok(threads)
}
