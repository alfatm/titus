//! The read-only page a version opens: the journal's stored updates replayed into one Yjs update.

use erris::WrapReport;
use erris::tracked::TrackedResult;
use model::id::PageId;
use yrs::updates::decoder::Decode;
use yrs::{Doc, ReadTxn, StateVector, Transact, Update};

/// The page as it reads once `updates` are applied in order to an empty document, as one Yjs update (v1) that
/// loads it whole into an empty document: what a browser opens read-only, and what a restore aims at. Refuses,
/// naming the page and the update's index, an update that does not decode or does not apply, and a document
/// left waiting for updates it lacks (`has_missing_updates`): the same refusals as a room's load, never half a
/// page.
///
/// Each stored update is applied in a transaction of its own, as it was applied live; the room's load and the search
/// index's read do the same, for this reason. yrs collects what a transaction deleted only when it ends, by recursing
/// through the deleted types. Live, a type put under one already deleted is collected with the edit that put it, so no
/// chain of deleted types ever stands; in one transaction over the whole history nothing is collected until the end,
/// every such type stays, and a history of edits each legal live (a map put under the map the edit before put, the
/// first deleted) becomes a chain thousands deep that overflows the stack and aborts the process. A transaction per
/// update costs about twice the time of one (20 000 typing edits: 5 ms against 11 ms) and reaches the same state.
pub fn state_at(page: PageId, updates: &[Vec<u8>]) -> erris::Result<Vec<u8>> {
    let doc = Doc::new();
    for (number, update) in updates.iter().enumerate() {
        let decoded = Update::decode_v1(update)
            .wrap_report(format_args!("page {page} holds stored update #{number} that does not decode"));
        let decoded = match decoded {
            TrackedResult::Ok(decoded) => decoded,
            TrackedResult::Err(report) => return TrackedResult::Err(report),
        };
        let applied = doc
            .transact_mut()
            .apply_update(decoded)
            .wrap_report(format_args!("page {page} holds stored update #{number} that does not apply"));
        let failed = applied.err();
        if let Some(report) = failed {
            return TrackedResult::Err(report);
        }
    }
    let txn = doc.transact();
    // A document loaded with pending structs is not the page the history describes: never half a page.
    let pending = txn.has_missing_updates();
    if pending {
        return TrackedResult::Err(erris::report!(
            "page {page} loads to a document left waiting for updates its history does not hold"
        ));
    }
    let state = txn.encode_state_as_update_v1(&StateVector::default());
    TrackedResult::Ok(state)
}
