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
pub fn state_at(page: PageId, updates: &[Vec<u8>]) -> erris::Result<Vec<u8>> {
    let doc = Doc::new();
    {
        let mut txn = doc.transact_mut();
        for (number, update) in updates.iter().enumerate() {
            let decoded = Update::decode_v1(update)
                .wrap_report(format_args!("page {page} holds stored update #{number} that does not decode"));
            let decoded = match decoded {
                TrackedResult::Ok(decoded) => decoded,
                TrackedResult::Err(report) => return TrackedResult::Err(report),
            };
            let applied = txn
                .apply_update(decoded)
                .wrap_report(format_args!("page {page} holds stored update #{number} that does not apply"));
            let failed = applied.err();
            if let Some(report) = failed {
                return TrackedResult::Err(report);
            }
        }
        // A document loaded with pending structs is not the page the history describes: never half a page.
        let pending = txn.has_missing_updates();
        if pending {
            return TrackedResult::Err(erris::report!(
                "page {page} loads to a document left waiting for updates its history does not hold"
            ));
        }
    }
    let state = doc.transact().encode_state_as_update_v1(&StateVector::default());
    TrackedResult::Ok(state)
}
