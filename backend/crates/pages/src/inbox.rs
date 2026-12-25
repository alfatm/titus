//! Each member's Inbox (D-036): the comments they were told of, as a reply in a thread they wrote in or by their name
//! in the text. [`tell`] writes the entries inside the comment's own transaction, so they stand or fall with it;
//! [`list`] reads them, and [`read_thread`] and [`read_through`] mark them read.
//!
//! An entry only points at its comment: the text, the author, the thread's page and the names are read through it
//! at each read, so an edit, a delete and a move need no repair here. A deleted comment and a page in the trash are
//! neither shown nor counted; their entries stay, and a restore brings them back as they were.
//!
//! Both reads lock the member's rows in the order of their ids, so two tabs of one member reading at once wait for
//! each other instead of deadlocking, and a reply writing in the same moment is never lost to it.

use crate::comments::{Author, members_named};
use erris::prelude::*;
use model::comment::{excerpt, mentions_of};
use model::id::{CommentId, PageId, ThreadId, UserId};
use sqlx::{PgConnection, PgPool, Row as _};
use uuid::Uuid;

/// One thing the member was told of.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Entry {
    /// The entry itself: what *Mark all as read* names.
    pub id: Uuid,
    /// The comment it is about; `None`: the text of `block` itself names the member.
    pub comment: Option<OfComment>,
    pub page: PageId,
    pub page_title: String,
    pub page_icon: Option<String>,
    /// As `comments::Thread`'s.
    pub block: Option<String>,
    pub author: Author,
    /// The start of the text as it reads now, at most [`EXCERPT_CHARS`] characters.
    pub excerpt: String,
    /// The members the comment names.
    pub mentions: Vec<Author>,
    /// It names the member; false: a reply in a thread they wrote in.
    pub mention: bool,
    /// When the member was told, in milliseconds since the Unix epoch.
    pub told_at_ms: i64,
    pub read: bool,
}

/// The comment an entry is about.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OfComment {
    pub id: CommentId,
    pub thread: ThreadId,
    /// As `comments::Thread`'s.
    pub quote: Option<String>,
}

/// The unread entries, all of them counted, and the first [`SHOWN`]: unread before read, the newest first in each.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Inbox {
    pub unread: i64,
    pub entries: Vec<Entry>,
}

/// The most entries one read answers.
pub const SHOWN: i64 = 50;
/// The longest excerpt of an entry's text, in characters.
pub const EXCERPT_CHARS: usize = 300;

/// `member`'s Inbox: its number and its rows are of one moment, read by one statement. Only the entries of comments
/// are read here.
pub async fn list(pool: &PgPool, member: UserId) -> erris::Result<Inbox> {
    let mut conn = pool.acquire().await?;
    let rows = sqlx::query(
        "WITH RECURSIVE visible AS (
             SELECT id FROM pages WHERE parent_id IS NULL AND trashed_at IS NULL
             UNION ALL
             SELECT p.id FROM pages p JOIN visible v ON p.parent_id = v.id WHERE p.trashed_at IS NULL
         ),
         unread_arm AS (
             SELECT i.id, i.comment_id, i.mention, i.created_at, false AS is_read, count(*) OVER () AS unread
             FROM inbox i
             JOIN comments c ON c.id = i.comment_id AND c.deleted_at IS NULL
             JOIN comment_threads t ON t.id = c.thread_id
             JOIN visible v ON v.id = t.page_id
             WHERE i.user_id = $1 AND i.read_at IS NULL AND i.comment_id IS NOT NULL
             ORDER BY i.created_at DESC, i.id
             LIMIT $2
         ),
         read_arm AS (
             SELECT i.id, i.comment_id, i.mention, i.created_at, true AS is_read, 0::bigint AS unread
             FROM inbox i
             JOIN comments c ON c.id = i.comment_id AND c.deleted_at IS NULL
             JOIN comment_threads t ON t.id = c.thread_id
             JOIN visible v ON v.id = t.page_id
             WHERE i.user_id = $1 AND i.read_at IS NOT NULL AND i.comment_id IS NOT NULL
             ORDER BY i.created_at DESC, i.id
             LIMIT $2
         ),
         shown AS (
             SELECT * FROM unread_arm UNION ALL SELECT * FROM read_arm
             ORDER BY is_read, created_at DESC, id
             LIMIT $2
         )
         SELECT s.id, s.mention, s.is_read, s.unread,
                (floor(extract(epoch FROM s.created_at) * 1000))::bigint AS told_at_ms,
                c.id AS comment_id, c.body, t.id AS thread_id, t.block_id, t.quote,
                p.id AS page_id, p.title, p.icon,
                a.id AS author_id, a.name AS author_name, a.picture_url AS author_picture
         FROM shown s
         JOIN comments c ON c.id = s.comment_id
         JOIN comment_threads t ON t.id = c.thread_id
         JOIN pages p ON p.id = t.page_id
         JOIN users a ON a.id = c.author
         ORDER BY s.is_read, s.created_at DESC, s.id",
    )
    .bind(member.0)
    .bind(SHOWN)
    .fetch_all(&mut *conn)
    .await?;
    let mut ids: Vec<UserId> = rows.iter().flat_map(|row| mentions_of(row.get("body"))).collect();
    ids.sort_unstable_by_key(|id| id.0);
    ids.dedup();
    let named = members_named(&mut conn, &ids).await?;
    let mut unread = 0;
    let mut entries = Vec::with_capacity(rows.len());
    for row in &rows {
        let body: &str = row.get("body");
        let read: bool = row.get("is_read");
        if !read {
            unread = row.get("unread");
        }
        let mentions = mentions_of(body).into_iter().filter_map(|id| named.get(&id).cloned());
        entries.push(Entry {
            id: row.get("id"),
            comment: Some(OfComment {
                id: CommentId(row.get("comment_id")),
                thread: ThreadId(row.get("thread_id")),
                quote: row.get("quote"),
            }),
            page: PageId(row.get("page_id")),
            page_title: row.get("title"),
            page_icon: row.get("icon"),
            block: row.get("block_id"),
            author: Author {
                id: UserId(row.get("author_id")),
                name: row.get("author_name"),
                picture_url: row.get("author_picture"),
            },
            excerpt: excerpt(body, EXCERPT_CHARS),
            mentions: mentions.collect(),
            mention: row.get("mention"),
            told_at_ms: row.get("told_at_ms"),
            read,
        });
    }
    Ok(Inbox { unread, entries })
}

/// Read `member`'s entries of `thread`; answers the Inbox after it. A thread with no entry of theirs changes nothing.
pub async fn read_thread(pool: &PgPool, member: UserId, thread: ThreadId) -> erris::Result<Inbox> {
    let mut tx = pool.begin().await?;
    mark_thread(&mut tx, member, thread).await?;
    tx.commit().await?;
    list(pool, member).await
}

/// Read every entry of `member` told no later than their entry `through`; an entry that is not theirs reads nothing.
pub async fn read_through(pool: &PgPool, member: UserId, through: Uuid) -> erris::Result<Inbox> {
    sqlx::query(
        "UPDATE inbox SET read_at = clock_timestamp()
         WHERE id IN (
             SELECT i.id FROM inbox i
             WHERE i.user_id = $1 AND i.read_at IS NULL
               AND i.created_at <= (SELECT b.created_at FROM inbox b WHERE b.id = $2 AND b.user_id = $1)
             ORDER BY i.id
             FOR UPDATE
         )",
    )
    .bind(member.0)
    .bind(through)
    .execute(pool)
    .await?;
    list(pool, member).await
}

/// Tell the members `comment` is for, inside its write's transaction: those in `named` and, for a reply, those with an
/// undeleted comment in `replied`. Never `by`; an id no member has is passed over.
///
/// An entry already standing as a reply turns into a mention, unread again at this moment, when `named` holds its
/// member: an edit that adds a name tells that member, once. Any other entry already standing is left as it is.
/// The entry told again takes a new id: a *Mark all as read* sent from a list that showed it as it was then names no
/// entry and reads nothing, instead of reading up to a moment that list never showed.
pub(crate) async fn tell(
    conn: &mut PgConnection,
    by: UserId,
    comment: CommentId,
    named: &[UserId],
    replied: Option<ThreadId>,
) -> erris::Result<()> {
    if named.is_empty() && replied.is_none() {
        return Ok(());
    }
    let named: Vec<Uuid> = named.iter().map(|member| member.0).collect();
    sqlx::query(
        "INSERT INTO inbox (comment_id, user_id, mention, created_at)
         SELECT $1, u.id, u.id = ANY($2), clock_timestamp()
         FROM users u
         WHERE u.id <> $3
           AND (u.id = ANY($2) OR EXISTS (
               SELECT 1 FROM comments c WHERE c.thread_id = $4 AND c.author = u.id AND c.deleted_at IS NULL))
         ON CONFLICT (comment_id, user_id) DO UPDATE
             SET id = EXCLUDED.id, mention = true, created_at = EXCLUDED.created_at, read_at = NULL
             WHERE EXCLUDED.mention AND NOT inbox.mention",
    )
    .bind(comment.0)
    .bind(&named)
    .bind(by.0)
    .bind(replied.map(|thread| thread.0))
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Read `member`'s entries of `thread` inside a write's transaction.
pub(crate) async fn mark_thread(conn: &mut PgConnection, member: UserId, thread: ThreadId) -> erris::Result<()> {
    sqlx::query(
        "UPDATE inbox SET read_at = clock_timestamp()
         WHERE id IN (
             SELECT i.id FROM inbox i JOIN comments c ON c.id = i.comment_id
             WHERE i.user_id = $1 AND c.thread_id = $2 AND i.read_at IS NULL
             ORDER BY i.id
             FOR UPDATE OF i
         )",
    )
    .bind(member.0)
    .bind(thread.0)
    .execute(&mut *conn)
    .await?;
    Ok(())
}
