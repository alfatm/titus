//! The edit that ticks a to-do from outside its editor (the list of tasks, D-046): written by the page's room as one
//! edit by the member, as the editor ticks one. What decides is the document the room holds at that instant, never
//! an index: the block must stand and be a to-do, and the page must not be locked (D-039).

use erris::prelude::*;
use yrs::updates::decoder::Decode;
use yrs::{Any, Doc, Map, OffsetKind, Options, Out, ReadTxn, Transact, Update};

/// What ticking a to-do comes to, against one state of its page.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Check {
    /// The edit that ticks or unticks it, a Yjs v1 update.
    Edit(Vec<u8>),
    /// It already reads so: nothing to write.
    Unchanged,
    /// No block under that id, a deleted one, or one that is no to-do.
    Gone,
    /// The page is locked: nothing is written into it from outside.
    Locked,
}

/// The editor's names (`page.ts`): the root map of blocks, a block's `deleted` and `type`, the to-do's type and its
/// `checked`; the root map of page-wide fields and its `locked`.
const BLOCKS: &str = "blocks";
const DELETED: &str = "deleted";
const TYPE: &str = "type";
const TODO: &str = "todo";
const CHECKED: &str = "checked";
const PAGE: &str = "page";
const LOCKED: &str = "locked";

/// The edit that makes the to-do `block` of a document holding `current` (a whole state as a Yjs v1 update) read
/// `done`, stored as the editor stores a tick: `checked` set to `true`, or the key removed. A tick reads only as
/// `true`: any other value a peer left reads as not ticked, as the editor reads it. The same refusals as
/// `header_update`: a state that does not decode, does not apply, or is left waiting for updates.
pub(crate) fn check_update(current: &[u8], block: &str, done: bool) -> erris::Result<Check> {
    // A fresh random client id: the edit is new content of its own.
    let scratch = Doc::with_options(Options { offset_kind: OffsetKind::Bytes, ..Options::default() });
    let state = Update::decode_v1(current).wrap_report(format_args!("the current state does not decode"))?;
    scratch.transact_mut().apply_update(state).wrap_report(format_args!("the current state does not apply"))?;
    let waiting = scratch.transact().has_missing_updates();
    if waiting {
        return Err(erris::report!("the current state is left waiting for updates it does not hold"));
    }

    // The roots before any live transaction: `get_or_insert_*` takes its own transaction and deadlocks beside one.
    let blocks = scratch.get_or_insert_map(BLOCKS);
    let page = scratch.get_or_insert_map(PAGE);

    let mut txn = scratch.transact_mut();
    let Some(Out::YMap(map)) = blocks.get(&txn, block) else {
        return Ok(Check::Gone);
    };
    let deleted = matches!(map.get(&txn, DELETED), Some(Out::Any(Any::Bool(true))));
    let todo = matches!(map.get(&txn, TYPE), Some(Out::Any(Any::String(kind))) if kind.as_ref() == TODO);
    if deleted || !todo {
        return Ok(Check::Gone);
    }
    let held = map.get(&txn, CHECKED);
    let ticked = matches!(held, Some(Out::Any(Any::Bool(true))));
    if ticked == done {
        return Ok(Check::Unchanged);
    }
    let locked = matches!(page.get(&txn, LOCKED), Some(Out::Any(Any::Bool(true))));
    if locked {
        return Ok(Check::Locked);
    }
    if done {
        map.insert(&mut txn, CHECKED, true);
    } else {
        map.remove(&mut txn, CHECKED);
    }
    Ok(Check::Edit(txn.encode_update_v1()))
}
