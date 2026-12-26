//! [`state_at`](crate::state_at) against documents the tests build: three edits into one root text, and the
//! refusals a half page earns.

use crate::replay::state_at;
use crate::room::{Limits, Rooms};
use crate::test_journal::TestJournal;
use erris::prelude::*;
use erris::{WrapReport, be};
use model::id::{PageId, UserId};
use std::sync::Arc;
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

/// A varint as lib0 writes it, onto `bytes`.
fn varint(bytes: &mut Vec<u8>, mut value: u32) {
    while value > 0x7f {
        bytes.push(u8::try_from(value & 0x7f).unwrap_or_default() | 0x80);
        value >>= 7;
    }
    bytes.push(u8::try_from(value).unwrap_or_default());
}

/// Update `i` of a chain by client 2, written by hand: a map at clock `i` under the key `k` of the map update `i - 1`
/// put, the first under the root `r`, which its own update deletes. Each is legal live, one transaction each: the
/// parent is gone when the child arrives, and the child is collected with it.
fn chain_link(i: u32) -> Vec<u8> {
    let mut bytes = vec![1, 1];
    varint(&mut bytes, 2);
    varint(&mut bytes, i);
    bytes.push(0b0010_0111);
    match i.checked_sub(1) {
        None => bytes.extend_from_slice(&[1, 1, b'r']),
        Some(parent) => {
            bytes.extend_from_slice(&[0, 2]);
            varint(&mut bytes, parent);
        }
    }
    bytes.extend_from_slice(&[1, b'k', 1]);
    if i == 0 {
        bytes.extend_from_slice(&[1, 2, 1, 0, 1]);
    } else {
        bytes.push(0);
    }
    bytes
}

/// The 5 000 updates of [`chain_link`], oldest first.
pub(crate) fn deleted_chain() -> Vec<Vec<u8>> {
    (0..5_000).map(chain_link).collect()
}

/// Runs `test` on a thread with the 2 MiB stack of a tokio worker.
fn on_a_worker_stack(test: impl FnOnce() -> erris::Result<()> + Send + 'static) -> erris::Result<()> {
    let ran = std::thread::Builder::new().stack_size(2 << 20).spawn(test);
    let ran = be::ok!(ran, "the test's thread starts")?.join().ok();
    be::some!(ran, "the test's thread ends")?
}

/// A journal of 5 000 updates, each a map under the map of the update before and the first deleted, replays on a 2 MiB
/// stack, to a page with nothing left of the chain.
///
/// Mutation this catches: the replay applying every update in one transaction, where nothing is collected until its
/// end and the collection recurses through the whole chain of deleted maps: the stack overflows and the process
/// aborts.
#[test]
fn state_at_replays_a_chain_under_a_deleted_map_on_a_small_stack() -> erris::Result<()> {
    on_a_worker_stack(|| {
        let state = be::ok!(state_at(PageId::generate(), &deleted_chain()), "the chain replays")?;
        let doc = Doc::new();
        let decoded = Update::decode_v1(&state).wrap_report(format_args!("the replayed page decodes"))?;
        doc.transact_mut().apply_update(decoded).wrap_report(format_args!("the replayed page applies"))?;
        let root = doc.get_or_insert_map("r");
        be::eq!(yrs::Map::len(&root, &doc.transact()), 0, "nothing of the chain stands")?;
        Ok(())
    })
}

/// The same journal opens a room on a 2 MiB stack.
///
/// Mutation this catches: the room's load applying every update in one transaction (the process aborts).
#[test]
fn a_room_loads_a_chain_under_a_deleted_map_on_a_small_stack() -> erris::Result<()> {
    on_a_worker_stack(|| {
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().start_paused(true).build();
        let runtime = be::ok!(runtime, "a runtime starts")?;
        runtime.block_on(async {
            let journal = Arc::new(TestJournal::new());
            let page = PageId::generate();
            journal.set_page(page, deleted_chain());
            let rooms = Rooms::new(Arc::clone(&journal), Limits::default());
            let joined = rooms.join(page, UserId::generate()).await;
            let session = be::ok!(joined, "the page opens")?;
            drop(session);
            Ok(())
        })
    })
}
