//! `InboxService` (`api/inbox.graphql`): each member's Inbox (D-036). Every operation is the caller's own: the
//! session's member is whose Inbox is read and marked, never a name the body carries. Each answers the Inbox as it
//! stands after it, so the number and the list come from one read. A mark that went through tells the member's other
//! tabs, on whatever page they are, that their Inbox changed.
//!
//! `upcoming` lists the caller's reminders still to come (D-045); the reminders that came are entries like any other.
//!
//! `tell` is the one operation about another member: the caller names whom they picked in a page's text, and that
//! member's tabs are told. It answers who was told, not an Inbox: the caller's own did not change.

use crate::Caller;
use crate::comments::author_to_wire;
use crate::pages::{answered, iso_utc};
use async_trait::async_trait;
use generated_api::generated::{
    ApiError,
    ApiResponse,
    Inbox as WireInbox,
    InboxBlockReadSetInput,
    InboxEntry,
    InboxReadSetInput,
    InboxReminder,
    InboxServiceListCodes,
    InboxServiceService,
    InboxServiceSetBlockReadCodes,
    InboxServiceSetReadCodes,
    InboxServiceSetThreadReadCodes,
    InboxServiceTellCodes,
    InboxServiceUpcomingCodes,
    InboxTellInput,
    InboxThreadReadSetInput,
    InboxTold,
    success,
};
use model::id::{PageId, ThreadId, UserId};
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

    async fn tell(
        &self,
        ctx: &Caller,
        input: InboxTellInput,
    ) -> Result<ApiResponse<InboxTold>, ApiError<InboxServiceTellCodes>> {
        let member = UserId(input.member_id);
        let page = PageId(input.page_id);
        let told = pages::inbox::tell_on_block(&self.pool, ctx.member.id, page, &input.block_id, member).await;
        answered(told)?;
        // The index may have read the name before the pick came: the member's tabs ask again now, not at its next read.
        self.rooms.inbox_changed(&[member]);
        Ok(success(InboxTold { member_id: member.0 }))
    }

    async fn set_block_read(
        &self,
        ctx: &Caller,
        input: InboxBlockReadSetInput,
    ) -> Result<ApiResponse<WireInbox>, ApiError<InboxServiceSetBlockReadCodes>> {
        let page = PageId(input.page_id);
        let read = pages::inbox::read_block(&self.pool, ctx.member.id, page, &input.block_id).await;
        let inbox = answered(read)?;
        self.rooms.inbox_changed(&[ctx.member.id]);
        Ok(success(answered(to_wire(inbox))?))
    }

    async fn upcoming(
        &self,
        ctx: &Caller,
    ) -> Result<ApiResponse<Vec<InboxReminder>>, ApiError<InboxServiceUpcomingCodes>> {
        let upcoming = answered(pages::inbox::upcoming(&self.pool, ctx.member.id).await)?;
        let mut reminders = Vec::with_capacity(upcoming.len());
        for reminder in upcoming {
            reminders.push(InboxReminder {
                page_id: reminder.page.0,
                page_title: reminder.page_title,
                page_icon: reminder.page_icon,
                block_id: reminder.block,
                date: reminder.date,
                remind_at: answered(iso_utc(reminder.at_ms))?,
                excerpt: reminder.excerpt,
            });
        }
        Ok(success(reminders))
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
            author: entry.author.map(author_to_wire),
            remind_date: entry.remind_date,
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
