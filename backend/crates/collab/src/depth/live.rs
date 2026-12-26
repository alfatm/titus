//! How deep the live shared types of a document nest: walked after an update holding a shared type is applied, and
//! before it is stored, since an update's bytes tell its depth only from the types it holds itself (see the parent
//! module).
//!
//! The walk reaches every live shared type wherever it hangs, with an explicit stack: every root (a root this server
//! never named among them, which yrs hands out as `Out::UndefinedRef`), the entries of a type's map part (a map's
//! entries, an XML element's attributes) and the items of its sequence part (an array's elements, an XML node's
//! children, the types embedded in a text). Every type is read both ways whatever its kind, as yrs's deletion and
//! collection recurse through both. A subdocument is a document of its own and is not entered.

use super::SHARED_MAX;
use yrs::branch::BranchPtr;
use yrs::{GetString, Map, MapRef, Out, ReadTxn, Text, TextRef};

/// Whether a live shared type of the document stands deeper than [`SHARED_MAX`] below its root (the root is level 0).
pub(crate) fn too_deep<T: ReadTxn>(txn: &T) -> bool {
    let mut open: Vec<(BranchPtr, usize)> =
        txn.root_refs().filter_map(|(_, root)| branch(&root)).map(|root| (root, 0)).collect();
    while let Some((parent, level)) = open.pop() {
        let mut children: Vec<BranchPtr> =
            MapRef::from(parent).iter(txn).filter_map(|(_, value)| branch(&value)).collect();
        let sequenced = holds_more_than_strings(parent, txn);
        if sequenced {
            let embedded = TextRef::from(parent).diff(txn, |_| ());
            children.extend(embedded.iter().filter_map(|chunk| branch(&chunk.insert)));
        }
        let below = level.saturating_add(1);
        if below > SHARED_MAX && !children.is_empty() {
            return true;
        }
        open.extend(children.into_iter().map(|child| (child, below)));
    }
    false
}

/// The shared type `value` is, if it is one held in this document.
fn branch(value: &Out) -> Option<BranchPtr> {
    value.try_branch().map(BranchPtr::from)
}

/// Whether the sequence part of `parent` holds a live item other than a string, so that it may hold a shared type: its
/// length counts every live string by its bytes (a document made with `Doc::new` counts in bytes) and every other live
/// item of the sequence by its own length, so it equals the bytes of its strings only when nothing else stands there.
/// A text of plain typing is so read without being split into its pieces.
fn holds_more_than_strings<T: ReadTxn>(parent: BranchPtr, txn: &T) -> bool {
    let text = TextRef::from(parent);
    let counted = text.len(txn);
    let strings = text.get_string(txn).len();
    u32::try_from(strings) != Ok(counted)
}
