//! Where a page's edits are kept (D-007, D-008): every edit, in the order it was taken, never dropped on its own.

use crate::id::{CommentId, PageId, ThreadId, UserId};
use std::future::Future;

/// What the room knows about one edit besides its bytes, stored with it in the same transaction.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct EditMeta<'a> {
    /// The page's new title copy, when this edit changed the document's title (D-014).
    pub title: Option<&'a str>,
    /// The page's new icon copy, when this edit changed the document's icon (D-021): `Some(None)` clears the
    /// tree's icon, `None` leaves it.
    pub icon: Option<Option<&'a str>>,
    /// The edit whose page this edit restores, when the page's room made this edit as a restore (D-020); `None`
    /// for every edit a client sent. It must name an earlier edit: the journal refuses any other number.
    pub restored_from: Option<i64>,
    /// The blocks this edit wrote that a move took from where they stood (D-022): the journal files each in the
    /// edit's own transaction, a later one from the same place replacing the earlier, and moves the block's threads,
    /// and those its text marks, to the block in this page in that same transaction (D-035). Empty for every edit but
    /// a move's.
    pub forwards: &'a [Forward],
    /// The thread this edit's mark belongs to, when the page's room made the edit for a comment on selected text
    /// (D-035); `None` for every other edit. The journal stores it with its first comment in the edit's transaction.
    /// Such an edit changes nothing the page says: it joins the newest version adding neither its author nor its time
    /// (D-019), and "last edited" does not see it (D-032).
    pub comment: Option<&'a NewThread>,
}

/// A thread a comment on selected text opens, with its first comment by the edit's author (D-035): the journal stores
/// both in the transaction of the edit that marks the text, so neither the mark nor the thread stands without the
/// other.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewThread {
    /// The thread's id: what the mark in the text names.
    pub id: ThreadId,
    /// The first comment's id.
    pub comment: CommentId,
    /// The block the text stands in; for a cell, its table.
    pub block: String,
    /// The text commented on as it read then: at most 120 characters, no control character, never blank.
    pub quote: String,
    /// The first comment, as `model::comment::comment_body` keeps it.
    pub body: String,
}

/// A block a move wrote into the edit's page, and where it stood before (D-022): a link naming it there follows it
/// here.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Forward {
    /// The page the block stood in.
    pub from_page: PageId,
    /// Its id there.
    pub from_block: String,
    /// The id the edit gave it in the edit's page.
    pub to_block: String,
    /// The threads whose marks the block's text brings (D-035), its cells' included: they go with it. A thread is named
    /// by one forward of an edit at most.
    pub marks: Vec<ThreadId>,
}

/// The store of every page's edits. An edit is one Yjs update in its v1 encoding.
///
/// The contract a room relies on:
/// - [`Journal::append`] returning `Ok` means the edit is stored durably. Returning `Err` — or its future being
///   dropped before it answered — leaves it UNKNOWN whether the edit was stored: a caller must not assume either
///   way, and a journal must tolerate the same update being appended twice, because that is what a caller that
///   could not learn the outcome does on retry (a Yjs update applied twice changes nothing).
/// - [`Journal::load`] returns updates that, applied in order to an empty document, give the page as of the last
///   stored edit. It may return fewer, merged updates than were appended, never a different page.
/// - [`Journal::load_through`] reads the page up to one edit: the stored updates from its first edit through
///   edit `seq`, or `None` when the history holds no such edit — the same contract, cut at that edit.
/// - a page nothing was appended to loads as no updates.
/// - an edit it cannot read is an `Err`, never an edit left out.
pub trait Journal: Send + Sync + 'static {
    /// The page's stored updates, oldest first.
    fn load(&self, page: PageId) -> impl Future<Output = erris::Result<Vec<Vec<u8>>>> + Send;

    /// The page's stored updates from its first edit through edit `seq`, oldest first: applied in order to an
    /// empty document they give the page as it read right after edit `seq`. `None` when the history holds no
    /// edit `seq` (below 1, or past the newest). The same refusals as [`Journal::load`]: an edit it cannot read
    /// is an `Err`, never an edit left out.
    fn load_through(&self, page: PageId, seq: i64) -> impl Future<Output = erris::Result<Option<Vec<Vec<u8>>>>> + Send;

    /// Stores one edit of `author` after every edit stored before it. What the room knows about the edit in
    /// `meta` — the title's copy, the icon's copy, the edit a restore restores, the forwards of the blocks a move
    /// wrote with the threads that go along with them, and the thread a comment on selected text opens — is written
    /// in the edit's own transaction, so the tree never shows a copy the journal does not hold, nor misses one it
    /// does, and a moved block's discussion never stands without the block, nor stays behind it; a `restored_from`
    /// naming no
    /// earlier edit refuses the append, and the whole edit rolls back with the refusal.
    fn append(
        &self,
        page: PageId,
        author: UserId,
        update: &[u8],
        meta: EditMeta<'_>,
    ) -> impl Future<Output = erris::Result<()>> + Send;
}
