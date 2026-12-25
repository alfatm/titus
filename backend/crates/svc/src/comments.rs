//! `CommentsService` (`api/comments.graphql`): comments on pages and their blocks (D-035). Every write is made as
//! the caller — the session's member is the author, never a name the body carries — and answers the thread as it
//! stands after it. Each write that went through, whether or not it changed anything, tells everyone on the page
//! through its room that the comments changed; a refused write and a read tell nobody. A write that may have told a
//! member of it (D-036) also tells the sessions of everyone in the thread, on whatever page they are, that their
//! Inbox changed; an edit tells everyone the comment told as well, a name it took out included, and a delete tells
//! everyone the comment told.

use crate::Caller;
use crate::pages::{answered, iso_utc};
use async_trait::async_trait;
use generated_api::generated::{
    ApiError,
    ApiResponse,
    Comment as WireComment,
    CommentAuthor,
    CommentBodySetInput,
    CommentCreateInput,
    CommentDeleteInput,
    CommentListInput,
    CommentRangeInput,
    CommentReplyInput,
    CommentResolvedSetInput,
    CommentThread,
    CommentsServiceCreateCodes,
    CommentsServiceDeleteCodes,
    CommentsServiceListCodes,
    CommentsServiceReplyCodes,
    CommentsServiceService,
    CommentsServiceSetBodyCodes,
    CommentsServiceSetResolvedCodes,
    ErrorCode,
    error,
    error_and_message,
    success,
};
use model::comment::{comment_body, mentions_of};
use model::id::{CommentId, PageId, ThreadId, UserId};
use model::link::is_block_id;
use pages::Standing;
use sqlx::PgPool;
use std::sync::Arc;
use treat::rpc::Narrow;

/// The Comments service: the pool the threads live on, and the rooms that tell a page's open tabs its comments
/// changed; the caller rides every operation as `Ctx`.
#[derive(Clone)]
pub struct Comments {
    pool: PgPool,
    rooms: Arc<collab::Rooms<journal::PgJournal<s3store::S3Store>>>,
}

impl Comments {
    pub fn new(pool: PgPool, rooms: Arc<collab::Rooms<journal::PgJournal<s3store::S3Store>>>) -> Self {
        Self { pool, rooms }
    }
}

#[async_trait]
impl CommentsServiceService for Comments {
    type Ctx = Caller;

    async fn list(
        &self,
        _ctx: &Caller,
        input: CommentListInput,
    ) -> Result<ApiResponse<Vec<CommentThread>>, ApiError<CommentsServiceListCodes>> {
        let found = answered(pages::comments::list(&self.pool, PageId(input.id)).await)?;
        let mut wire = Vec::with_capacity(found.len());
        for thread in found {
            wire.push(answered(to_wire(thread))?);
        }
        Ok(success(wire))
    }

    async fn create(
        &self,
        ctx: &Caller,
        input: CommentCreateInput,
    ) -> Result<ApiResponse<CommentThread>, ApiError<CommentsServiceCreateCodes>> {
        let range = input.range.clone();
        if let Some(range) = range {
            return self.create_on_text(ctx, input, range).await;
        }
        let made = pages::comments::create(
            &self.pool,
            ctx.member.id,
            PageId(input.page_id),
            input.block_id.as_deref(),
            &input.body,
        )
        .await;
        let thread = answered(made)?;
        self.rooms.comments_changed(thread.page);
        self.rooms.inbox_changed(&people_of(&thread));
        Ok(success(answered(to_wire(thread))?))
    }

    async fn reply(
        &self,
        ctx: &Caller,
        input: CommentReplyInput,
    ) -> Result<ApiResponse<CommentThread>, ApiError<CommentsServiceReplyCodes>> {
        let replied = pages::comments::reply(&self.pool, ctx.member.id, ThreadId(input.thread_id), &input.body).await;
        let thread = answered(replied)?;
        self.rooms.comments_changed(thread.page);
        self.rooms.inbox_changed(&people_of(&thread));
        Ok(success(answered(to_wire(thread))?))
    }

    async fn set_body(
        &self,
        ctx: &Caller,
        input: CommentBodySetInput,
    ) -> Result<ApiResponse<CommentThread>, ApiError<CommentsServiceSetBodyCodes>> {
        let set = pages::comments::set_body(&self.pool, ctx.member.id, CommentId(input.comment_id), &input.body).await;
        let thread = answered(set)?;
        self.rooms.comments_changed(thread.page);
        // Everyone it told, before the edit and since: a member whose name it took out reads the new text too.
        let told = pages::inbox::told_of(&self.pool, CommentId(input.comment_id)).await;
        let people = together(people_of(&thread), told_or_none(told, "an edited comment"));
        self.rooms.inbox_changed(&people);
        Ok(success(answered(to_wire(thread))?))
    }

    async fn delete(
        &self,
        ctx: &Caller,
        input: CommentDeleteInput,
    ) -> Result<ApiResponse<Option<CommentThread>>, ApiError<CommentsServiceDeleteCodes>> {
        let deleted = pages::comments::delete(&self.pool, ctx.member.id, CommentId(input.comment_id)).await;
        let left = answered(deleted)?;
        self.rooms.comments_changed(left.page);
        let told = pages::inbox::told_of(&self.pool, CommentId(input.comment_id)).await;
        self.rooms.inbox_changed(&told_or_none(told, "a deleted comment"));
        let Some(thread) = left.thread else {
            return Ok(success(None));
        };
        Ok(success(Some(answered(to_wire(thread))?)))
    }

    async fn set_resolved(
        &self,
        ctx: &Caller,
        input: CommentResolvedSetInput,
    ) -> Result<ApiResponse<CommentThread>, ApiError<CommentsServiceSetResolvedCodes>> {
        let set =
            pages::comments::set_resolved(&self.pool, ctx.member.id, ThreadId(input.thread_id), input.resolved).await;
        let thread = answered(set)?;
        self.rooms.comments_changed(thread.page);
        Ok(success(answered(to_wire(thread))?))
    }
}

impl Comments {
    /// `create` with a `range` (D-035): the page's room marks the text and stores the thread with that edit. Nothing
    /// is written before the room is asked, and everything the database could refuse is refused before that: a
    /// refused insert would close the page's room for everyone on it.
    async fn create_on_text(
        &self,
        ctx: &Caller,
        input: CommentCreateInput,
        range: CommentRangeInput,
    ) -> Result<ApiResponse<CommentThread>, ApiError<CommentsServiceCreateCodes>> {
        let body = comment_body(&input.body);
        let Some(body) = body else {
            return Err(invalid("a comment holds 1 to 10 000 characters")).narrow();
        };
        let named = input.block_id.as_deref().is_some_and(|block| !is_block_id(block));
        if named {
            return Err(invalid("that is no block id")).narrow();
        }
        let page = PageId(input.page_id);
        // A write into the page, refused as `createBlocks` refuses one: a page in the trash (restore it first), and a
        // page the tree never knew.
        let standing = answered(pages::standing(&self.pool, page).await)?;
        match standing {
            Standing::Missing => {
                return Err(error_and_message(ErrorCode::not_found, format!("page {page} does not exist"))).narrow();
            }
            Standing::Trashed => {
                let message = format!("page {page} is in the trash; restore it first");
                return Err(error_and_message(ErrorCode::page_trashed, message)).narrow();
            }
            Standing::Open => {}
        }
        let Some(block) = input.block_id else {
            return Err(invalid("a comment on selected text names its block")).narrow();
        };
        let cell = match (range.row, range.col) {
            (None, None) => None,
            (Some(row), Some(col)) => Some((row, col)),
            _ => return Err(invalid("a cell is named by its row and its column together")).narrow(),
        };
        let start = usize::try_from(range.start).ok();
        let end = usize::try_from(range.end).ok();
        let (Some(start), Some(end)) = (start, end) else {
            return Err(invalid("a range starts at 0 or later")).narrow();
        };
        if end <= start {
            return Err(invalid("a range ends after its start")).narrow();
        }
        let blank = range.text.chars().all(|c| c.is_whitespace() || matches!(c, '\r' | '\n' | '\u{200b}'));
        if blank {
            return Err(invalid("a comment on selected text needs some text")).narrow();
        }
        // Whom the stored comment may have told: its author and the members its text names, as `people_of` reads a
        // thread back. Known before the write, so a thread that cannot be read back still has them told.
        let told = together(vec![ctx.member.id], mentions_of(&body));
        let thread = ThreadId::generate();
        let comment = collab::TextComment {
            thread,
            comment: CommentId::generate(),
            block: block.clone(),
            cell,
            start,
            end,
            text: range.text,
            body,
        };
        let commented = answered(self.rooms.comment_text(page, ctx.member.id, comment).await)?;
        match commented {
            collab::Commented::Written => {}
            collab::Commented::Gone => {
                let message = format!("block {block}, or the cell named, is not in page {page}");
                return Err(error_and_message(ErrorCode::not_found, message)).narrow();
            }
            collab::Commented::TextChanged => {
                return Err(error(ErrorCode::comment_text_changed)).narrow();
            }
            collab::Commented::TooLarge { limit } => {
                let message = format!("the mark passes the limit of {limit} bytes on one edit");
                return Err(error_and_message(ErrorCode::comment_invalid, message)).narrow();
            }
        }
        // The entries stand with the thread: their members are told before it is read back, which may fail. The room
        // told everyone on the page as it stored the thread; another member may have moved its block since.
        self.rooms.inbox_changed(&told);
        let thread = answered(pages::comments::thread(&self.pool, thread).await)?;
        Ok(success(answered(to_wire(thread))?))
    }
}

/// The refusal of a comment that is not one, with what is wrong with it.
fn invalid(message: &'static str) -> ApiError<ErrorCode> {
    error_and_message(ErrorCode::comment_invalid, message)
}

/// One thread, from the domain's shape to the wire's: ids unwrapped, the authors gathered, the times told.
fn to_wire(thread: pages::comments::Thread) -> erris::Result<CommentThread> {
    let (resolved_at, resolved_by) = match thread.resolved {
        Some(resolved) => (Some(iso_utc(resolved.at_ms)?), Some(author_to_wire(resolved.by))),
        None => (None, None),
    };
    let mut comments = Vec::with_capacity(thread.comments.len());
    for comment in thread.comments {
        let edited_at = match comment.edited_at_ms {
            Some(ms) => Some(iso_utc(ms)?),
            None => None,
        };
        comments.push(WireComment {
            id: comment.id.0,
            author: author_to_wire(comment.author),
            body: comment.body,
            mentions: comment.mentions.into_iter().map(author_to_wire).collect(),
            created_at: iso_utc(comment.created_at_ms)?,
            edited_at,
        });
    }
    erris::Result::Ok(CommentThread {
        id: thread.id.0,
        block_id: thread.block,
        quote: thread.quote,
        resolved_at,
        resolved_by,
        comments,
    })
}

/// Everyone who may have been told by a write to `thread`: its authors and the members its comments name, each once.
/// Told or not does not matter: the signal carries nothing, and the browser asks for its own Inbox.
fn people_of(thread: &pages::comments::Thread) -> Vec<UserId> {
    let mut people: Vec<UserId> = Vec::new();
    for comment in &thread.comments {
        let named = comment.mentions.iter().map(|member| member.id);
        for member in std::iter::once(comment.author.id).chain(named) {
            if !people.contains(&member) {
                people.push(member);
            }
        }
    }
    people
}

/// The members a read of whom to tell answered; none when it failed, which is logged: the write it follows is committed
/// already, and a missed signal only leaves an open Inbox behind until it next asks.
pub(crate) fn told_or_none(read: erris::Result<Vec<UserId>>, after: &str) -> Vec<UserId> {
    match read.into_std() {
        Ok(people) => people,
        Err(report) => {
            tracing::warn!(error = ?report, "inbox: whom {after} concerns could not be read");
            Vec::new()
        }
    }
}

/// `people`, then each of `more` not among them.
fn together(mut people: Vec<UserId>, more: Vec<UserId>) -> Vec<UserId> {
    for member in more {
        if !people.contains(&member) {
            people.push(member);
        }
    }
    people
}

/// A member as the wire shows a comment's author, a thread's resolver, a member a text names, or an entry's author.
pub(crate) fn author_to_wire(author: pages::comments::Author) -> CommentAuthor {
    CommentAuthor { id: author.id.0, name: author.name, picture_url: author.picture_url }
}
