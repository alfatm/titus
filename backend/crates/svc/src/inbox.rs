//! `InboxService` (`api/inbox.graphql`): each member's Inbox (D-036). Every operation is the caller's own: the
//! session's member is whose Inbox is read and marked, never a name the body carries. Each answers the Inbox as it
//! stands after it, so the number and the list come from one read. A mark that went through tells the member's other
//! tabs, on whatever page they are, that their Inbox changed.

use crate::Caller;
use crate::comments::author_to_wire;
use crate::pages::{answered, iso_utc};
use async_trait::async_trait;
use generated_api::generated::{
    ApiError,
    ApiResponse,
    Inbox as WireInbox,
    InboxEntry,
    InboxReadSetInput,
    InboxServiceListCodes,
    InboxServiceService,
    InboxServiceSetReadCodes,
    InboxServiceSetThreadReadCodes,
    InboxThreadReadSetInput,
    success,
};
use model::id::ThreadId;
use sqlx::PgPool;
use std::sync::Arc;

/// The Inbox service: the pool the entries live on, and the rooms that tell the member's other tabs; the caller rides
/// every operation as `Ctx`.
#[derive(Clone)]
pub struct Inbox {
    pool: PgPool,
    rooms: Arc<collab::Rooms<journal::PgJournal<s3store::S3Store>>>,
}

impl Inbox {
    pub fn new(pool: PgPool, rooms: Arc<collab::Rooms<journal::PgJournal<s3store::S3Store>>>) -> Self {
        Self { pool, rooms }
    }
}

#[async_trait]
impl InboxServiceService for Inbox {
    type Ctx = Caller;

    async fn list(&self, ctx: &Caller) -> Result<ApiResponse<WireInbox>, ApiError<InboxServiceListCodes>> {
        let inbox = answered(pages::inbox::list(&self.pool, ctx.member.id).await)?;
        Ok(success(answered(to_wire(inbox))?))
    }

    async fn set_read(
        &self,
        ctx: &Caller,
        input: InboxReadSetInput,
    ) -> Result<ApiResponse<WireInbox>, ApiError<InboxServiceSetReadCodes>> {
        let read = pages::inbox::read_through(&self.pool, ctx.member.id, input.through).await;
        let inbox = answered(read)?;
        self.rooms.inbox_changed(&[ctx.member.id]);
        Ok(success(answered(to_wire(inbox))?))
    }

    async fn set_thread_read(
        &self,
        ctx: &Caller,
        input: InboxThreadReadSetInput,
    ) -> Result<ApiResponse<WireInbox>, ApiError<InboxServiceSetThreadReadCodes>> {
        let read = pages::inbox::read_thread(&self.pool, ctx.member.id, ThreadId(input.thread_id)).await;
        let inbox = answered(read)?;
        self.rooms.inbox_changed(&[ctx.member.id]);
        Ok(success(answered(to_wire(inbox))?))
    }
}

/// The Inbox, from the domain's shape to the wire's: ids unwrapped, the members gathered, the times told. A number
/// past what the wire's `Int` holds is told as the largest it holds.
fn to_wire(inbox: pages::inbox::Inbox) -> erris::Result<WireInbox> {
    let mut entries = Vec::with_capacity(inbox.entries.len());
    for entry in inbox.entries {
        let (comment_id, thread_id, quote) = match entry.comment {
            Some(comment) => (Some(comment.id.0), Some(comment.thread.0), comment.quote),
            None => (None, None, None),
        };
        entries.push(InboxEntry {
            id: entry.id,
            comment_id,
            thread_id,
            page_id: entry.page.0,
            page_title: entry.page_title,
            page_icon: entry.page_icon,
            block_id: entry.block,
            quote,
            author: author_to_wire(entry.author),
            excerpt: entry.excerpt,
            mentions: entry.mentions.into_iter().map(author_to_wire).collect(),
            mention: entry.mention,
            told_at: iso_utc(entry.told_at_ms)?,
            read: entry.read,
        });
    }
    let unread = i32::try_from(inbox.unread).unwrap_or(i32::MAX);
    erris::Result::Ok(WireInbox { unread, entries })
}
