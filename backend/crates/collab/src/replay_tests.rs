//! [`state_at`](crate::state_at) against documents the tests build: three edits into one root text, and the
//! refusals a half page earns.

use crate::replay::state_at;
use erris::prelude::*;
use erris::{WrapReport, be};
use model::id::PageId;
use yrs::updates::decoder::Decode;
use yrs::{Doc, GetString, ReadTxn, StateVector, Text, Transact, Update};

/// Three updates that each replace the root text `title`, made on one document with client id 1, oldest
/// first: each carries the delta from the state before it, so leaving one out leaves the next waiting.
fn three_titles() -> Vec<Vec<u8>> {
    let doc = Doc::with_client_id(1);
    let title = doc.get_or_insert_text("title");
    let mut updates: Vec<Vec<u8>> = Vec::new();
    let mut since = StateVector::default();
    for text in ["one", "two", "three"] {
        let mut txn = doc.transact_mut();
        let len = title.len(&txn);
        title.remove_range(&mut txn, 0, len);
        title.push(&mut txn, text);
        updates.push(txn.encode_state_as_update_v1(&since));
        since = txn.state_vector();
    }
    updates
}

/// One replayed update applied to an empty document, read back as the root text `title`.
fn title_of(update: &[u8]) -> erris::Result<String> {
    let doc = Doc::new();
    let decoded = Update::decode_v1(update).wrap_report(format_args!("the replayed page decodes"))?;
    doc.transact_mut().apply_update(decoded).wrap_report(format_args!("the replayed page applies"))?;
    let title = doc.get_or_insert_text("title");
    Ok(title.get_string(&doc.transact()))
}

/// The replay loads the whole page: all three edits, in order, so the page reads as the third one read it —
/// and an empty history answers the update of an empty document, which loads cleanly and stays empty.
///
/// Mutation this catches: only the first or last update applied.
#[test]
fn state_at_loads_the_page() -> erris::Result<()> {
    let page = PageId::generate();
    let updates = three_titles();
    let state = be::ok!(state_at(page, &updates), "the replay of the three edits answers")?;
    let title = title_of(&state)?;
    be::eq!(title, "three", "the page reads as its third edit read it")?;

    let empty = be::ok!(state_at(page, &[]), "the replay of no edits answers")?;
    let title = title_of(&empty)?;
    be::eq!(title, "", "the empty page reads as empty")?;
    Ok(())
}

/// A half page is refused, never answered: the second of three dependent updates left out leaves the third
/// waiting for updates the history does not hold, and bytes that are no update at all do not decode.
///
/// Mutation this catches: the pending check dropped.
#[test]
fn state_at_refuses_half_a_page() -> erris::Result<()> {
    let page = PageId::generate();
    let mut updates = three_titles();
    updates.remove(1);
    let half = be::err!(state_at(page, &updates), "a page missing its second update is refused")?;
    drop(half);

    let garbage = vec![vec![1u8, 2, 3]];
    let refused = be::err!(state_at(page, &garbage), "an update that does not decode is refused")?;
    drop(refused);
    Ok(())
}
