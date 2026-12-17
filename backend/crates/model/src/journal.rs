//! Where a page's edits are kept (D-007, D-008): every edit, in the order it was taken, never dropped on its own.

use crate::id::{PageId, UserId};
use std::future::Future;

/// The store of every page's edits. An edit is one Yjs update in its v1 encoding.
///
/// The contract a room relies on:
/// - [`Journal::append`] returning `Ok` means the edit is stored durably. Returning `Err` — or its future being
///   dropped before it answered — leaves it UNKNOWN whether the edit was stored: a caller must not assume either
///   way, and a journal must tolerate the same update being appended twice, because that is what a caller that
///   could not learn the outcome does on retry (a Yjs update applied twice changes nothing).
/// - [`Journal::load`] returns updates that, applied in order to an empty document, give the page as of the last
///   stored edit. It may return fewer, merged updates than were appended, never a different page.
/// - a page nothing was appended to loads as no updates.
/// - an edit it cannot read is an `Err`, never an edit left out.
pub trait Journal: Send + Sync + 'static {
    /// The page's stored updates, oldest first.
    fn load(&self, page: PageId) -> impl Future<Output = erris::Result<Vec<Vec<u8>>>> + Send;

    /// Stores one edit of `author` after every edit stored before it. `title` is the page's new title copy when
    /// this edit changed the document's title: it is written in the same transaction, so the tree never shows a
    /// title the journal does not hold, nor misses one it does.
    fn append(
        &self,
        page: PageId,
        author: UserId,
        update: &[u8],
        title: Option<&str>,
    ) -> impl Future<Output = erris::Result<()>> + Send;
}
