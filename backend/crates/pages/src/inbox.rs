//! Each member's Inbox (D-036): the comments they were told of, as a reply in a thread they wrote in or by their name
//! in the text, and the blocks of pages whose text a member picked them in. [`tell`] writes the entries of a comment
//! inside the comment's own transaction, so they stand or fall with it; [`tell_on_block`] writes the entry of a block
//! at the pick; [`list`] reads both kinds, and [`read_thread`], [`read_block`] and [`read_through`] mark them read.
//! [`told_of`] and [`told_under`] answer whose Inbox an edit, a delete or a trash elsewhere changes.
//!
//! An entry only points at its comment: the text, the author, the thread's page and the names are read through it
//! at each read, so an edit, a delete and a move need no repair here. A deleted comment and a page in the trash are
//! neither shown, counted nor read by *Mark all as read*; their entries stay, and a restore brings them back as they
//! were.
//!
//! An entry of a block is written at the pick, the only moment that has an author and an intent, and shown through the
//! search index: while the block's text, as the index last read it, still names the member. It therefore appears a few
//! seconds after the typing pauses, and a name taken out hides it until it is back. A move of the block takes it along,
//! in the move's own edit.
//!
//! Both reads lock the member's rows in the order of their ids, so two tabs of one member reading at once wait for
//! each other instead of deadlocking, and a reply writing in the same moment is never lost to it.

use crate::comments::{Author, members_named};
use crate::{Error, ensure_standing};
use erris::prelude::*;
use model::comment::{excerpt, mentions_of};
use model::id::{CommentId, PageId, ThreadId, UserId};
use model::link::is_block_id;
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
    /// As `comments::Thread`'s; for an entry of a block, that block, always.
    pub block: Option<String>,
    /// Who wrote the comment, or who picked the member in the block's text.
    pub author: Author,
    /// The start of the text as it reads now, at most [`EXCERPT_CHARS`] characters: the comment's, or the block's as
    /// the index last read it.
    pub excerpt: String,
    /// The members the comment names; none for an entry of a block.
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

/// The entries of member `$1` the Inbox shows, as the start of a statement: `visible`, the pages that stand outside the
/// trash, and `standing`, the member's entries whose comment stands undeleted on such a page, or whose block's text, as
/// the index last read it, still names them on such a page. [`list`] shows these and [`read_through`] reads only these,
/// so an entry hidden now is never read unseen and a restore brings it back as it was.
macro_rules! standing {
    () => {
        "WITH RECURSIVE visible AS (
             SELECT id FROM pages WHERE parent_id IS NULL AND trashed_at IS NULL
             UNION ALL
             SELECT p.id FROM pages p JOIN visible v ON p.parent_id = v.id WHERE p.trashed_at IS NULL
         ),
         standing AS NOT MATERIALIZED (
             SELECT i.id, i.mention, i.created_at, i.read_at, true AS of_comment
             FROM inbox i
             JOIN comments c ON c.id = i.comment_id AND c.deleted_at IS NULL
             JOIN comment_threads t ON t.id = c.thread_id
             JOIN visible v ON v.id = t.page_id
             WHERE i.user_id = $1 AND i.comment_id IS NOT NULL
             UNION ALL
             SELECT i.id, i.mention, i.created_at, i.read_at, false AS of_comment
             FROM inbox i
             JOIN block_people b ON b.page_id = i.page_id AND b.block_id = i.block_id AND b.member_id = i.user_id
             JOIN visible v ON v.id = i.page_id
             WHERE i.user_id = $1 AND i.page_id IS NOT NULL
         )"
    };
}

/// `member`'s Inbox: its number and its rows are of one moment, read by one statement, both kinds of entry together.
/// An entry of a comment stands while its comment does; one of a block while the search index holds the member's name
/// in that block, so it follows the page's text by the few seconds the index takes to read it.
///
/// The read entries are cut to [`SHOWN`] in each kind before the two are put in one order: what was ever read only
/// grows, and one sort over both kinds would walk all of it at every read.
pub async fn list(pool: &PgPool, member: UserId) -> erris::Result<Inbox> {
    let mut conn = pool.acquire().await?;
    let excerpt_chars = i32::try_from(EXCERPT_CHARS).unwrap_or(i32::MAX);
    let rows = sqlx::query(concat!(
        standing!(),
        ",
         unread_arm AS (
             SELECT id, mention, created_at, false AS is_read, count(*) OVER () AS unread
             FROM standing
             WHERE read_at IS NULL
             ORDER BY created_at DESC, id
             LIMIT $2
         ),
         read_arm AS (
             (SELECT id, mention, created_at, true AS is_read, 0::bigint AS unread
              FROM standing
              WHERE read_at IS NOT NULL AND of_comment
              ORDER BY created_at DESC, id
              LIMIT $2)
             UNION ALL
             (SELECT id, mention, created_at, true AS is_read, 0::bigint AS unread
              FROM standing
              WHERE read_at IS NOT NULL AND NOT of_comment
              ORDER BY created_at DESC, id
              LIMIT $2)
         ),
         shown AS (
             SELECT * FROM unread_arm UNION ALL SELECT * FROM read_arm
             ORDER BY is_read, created_at DESC, id
             LIMIT $2
         )
         SELECT s.id, s.mention, s.is_read, s.unread,
                (floor(extract(epoch FROM s.created_at) * 1000))::bigint AS told_at_ms,
                c.id AS comment_id, c.body, t.id AS thread_id, coalesce(t.block_id, i.block_id) AS block_id, t.quote,
                left(sb.body, $3) AS block_text,
                p.id AS page_id, p.title, p.icon,
                a.id AS author_id, a.name AS author_name, a.picture_url AS author_picture
         FROM shown s
         JOIN inbox i ON i.id = s.id
         LEFT JOIN comments c ON c.id = i.comment_id
         LEFT JOIN comment_threads t ON t.id = c.thread_id
         LEFT JOIN search_blocks sb ON sb.page_id = i.page_id AND sb.block_id = i.block_id
         JOIN pages p ON p.id = coalesce(t.page_id, i.page_id)
         JOIN users a ON a.id = coalesce(c.author, i.author)
         ORDER BY s.is_read, s.created_at DESC, s.id",
    ))
    .bind(member.0)
    .bind(SHOWN)
    .bind(excerpt_chars)
    .fetch_all(&mut *conn)
    .await?;
    let mut ids: Vec<UserId> =
        rows.iter().filter_map(|row| row.get::<Option<&str>, _>("body")).flat_map(mentions_of).collect();
    ids.sort_unstable_by_key(|id| id.0);
    ids.dedup();
    let named = members_named(&mut conn, &ids).await?;
    let mut unread = 0;
    let mut entries = Vec::with_capacity(rows.len());
    for row in &rows {
        let read: bool = row.get("is_read");
        if !read {
            unread = row.get("unread");
        }
        let body: Option<&str> = row.get("body");
        let comment_id: Option<Uuid> = row.get("comment_id");
        let thread_id: Option<Uuid> = row.get("thread_id");
        // The comment's columns stand all together or not at all: the block's own entry has none of them.
        let (comment, excerpt, mentions) = match (comment_id, thread_id, body) {
            (Some(comment), Some(thread), Some(body)) => {
                let of = OfComment { id: CommentId(comment), thread: ThreadId(thread), quote: row.get("quote") };
                let mentions = mentions_of(body).into_iter().filter_map(|id| named.get(&id).cloned()).collect();
                (Some(of), excerpt(body, EXCERPT_CHARS), mentions)
            }
            _ => {
                let text: Option<String> = row.get("block_text");
                (None, text.unwrap_or_default(), Vec::new())
            }
        };
        entries.push(Entry {
            id: row.get("id"),
            comment,
            page: PageId(row.get("page_id")),
            page_title: row.get("title"),
            page_icon: row.get("icon"),
            block: row.get("block_id"),
            author: Author {
                id: UserId(row.get("author_id")),
                name: row.get("author_name"),
                picture_url: row.get("author_picture"),
            },
            excerpt,
            mentions,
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

/// Tell `member` that `by` named them in the text of `block` of `page`. The latest pick wins: an entry already standing
/// for that member and block is unread again, by `by`, at this moment, under a new id, as [`tell`]'s. Naming oneself
/// writes nothing. The block is not looked for: the pick may come before the edit that holds it, and [`list`] shows the
/// entry once the index has read the name there. A page that is gone: [`Error::NotFound`]; a page in the trash:
/// [`Error::Trashed`]; a member that does not exist: [`Error::NoMember`]. A `block` that is no block's id is refused
/// as a comment's is.
pub async fn tell_on_block(pool: &PgPool, by: UserId, page: PageId, block: &str, member: UserId) -> erris::Result<()> {
    let named = is_block_id(block);
    if !named {
        return Err(Error::CommentInvalid("that is no block id").into());
    }
    let mut tx = pool.begin().await?;
    ensure_standing(&mut tx, page).await?;
    if by == member {
        return Ok(());
    }
    let told = sqlx::query(
        "INSERT INTO inbox (page_id, block_id, user_id, author, mention, created_at)
         SELECT $1, $2, u.id, $4, true, clock_timestamp()
         FROM users u
         WHERE u.id = $3
         ON CONFLICT (page_id, block_id, user_id) DO UPDATE
             SET id = EXCLUDED.id, author = EXCLUDED.author, created_at = EXCLUDED.created_at, read_at = NULL",
    )
    .bind(page.0)
    .bind(block)
    .bind(member.0)
    .bind(by.0)
    .execute(&mut *tx)
    .await?;
    let nobody = told.rows_affected() == 0;
    if nobody {
        return Err(Error::NoMember(member).into());
    }
    tx.commit().await?;
    Ok(())
}

/// Read `member`'s entry about the text of `block` of `page`; answers the Inbox after it. No such entry, or a `block`
/// that is no block's id: nothing changes.
pub async fn read_block(pool: &PgPool, member: UserId, page: PageId, block: &str) -> erris::Result<Inbox> {
    let named = is_block_id(block);
    if !named {
        return list(pool, member).await;
    }
    sqlx::query(
        "UPDATE inbox SET read_at = clock_timestamp()
         WHERE user_id = $1 AND page_id = $2 AND block_id = $3 AND read_at IS NULL",
    )
    .bind(member.0)
    .bind(page.0)
    .bind(block)
    .execute(pool)
    .await?;
    list(pool, member).await
}

/// Read every entry of `member` told no later than their entry `through` that [`list`] shows now; an entry that is
/// not theirs reads nothing. One hidden by a deleted comment, by a page in the trash (its own or an ancestor's) or by
/// a name gone from its block stays as it is, so a restore brings it back unread.
pub async fn read_through(pool: &PgPool, member: UserId, through: Uuid) -> erris::Result<Inbox> {
    sqlx::query(concat!(
        standing!(),
        "
         UPDATE inbox SET read_at = clock_timestamp()
         WHERE id IN (
             SELECT i.id FROM inbox i
             WHERE i.user_id = $1 AND i.read_at IS NULL
               AND i.id IN (SELECT id FROM standing)
               AND i.created_at <= (SELECT b.created_at FROM inbox b WHERE b.id = $2 AND b.user_id = $1)
             ORDER BY i.id
             FOR UPDATE OF i
         )",
    ))
    .bind(member.0)
    .bind(through)
    .execute(pool)
    .await?;
    list(pool, member).await
}

/// The members with an entry of `comment`, read or not, its comment deleted or not, each once: those whose Inbox shows
/// it differently once it is edited or deleted. An edit only ever adds entries, so after it this is everyone the
/// comment told before it and since.
pub async fn told_of(pool: &PgPool, comment: CommentId) -> erris::Result<Vec<UserId>> {
    let rows =
        sqlx::query("SELECT DISTINCT user_id FROM inbox WHERE comment_id = $1").bind(comment.0).fetch_all(pool).await?;
    Ok(rows.iter().map(|row| UserId(row.get("user_id"))).collect())
}

/// The members with an entry, of a comment or of a block, on `page` or on a page under it, each once: those whose Inbox
/// changes when `page` goes to the trash or comes back. A page under it in the trash by its own mark is passed over,
/// with what is under it: it stays hidden either way.
pub async fn told_under(pool: &PgPool, page: PageId) -> erris::Result<Vec<UserId>> {
    let rows = sqlx::query(
        "WITH RECURSIVE moved AS (
             SELECT id FROM pages WHERE id = $1
             UNION ALL
             SELECT p.id FROM pages p JOIN moved m ON p.parent_id = m.id WHERE p.trashed_at IS NULL
         )
         SELECT i.user_id
         FROM moved m
         JOIN comment_threads t ON t.page_id = m.id
         JOIN comments c ON c.thread_id = t.id
         JOIN inbox i ON i.comment_id = c.id
         UNION
         SELECT i.user_id FROM moved m JOIN inbox i ON i.page_id = m.id",
    )
    .bind(page.0)
    .fetch_all(pool)
    .await?;
    Ok(rows.iter().map(|row| UserId(row.get("user_id"))).collect())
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
