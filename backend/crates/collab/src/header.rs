//! The edit that sets a page's title and icon from outside its editor (*Rename* in the page tree): written by the
//! page's room as one edit by the member (D-014, D-021, D-022). The title is written as the change from the title
//! the page holds — the common start and end kept — so a member typing elsewhere in it at that moment keeps what
//! they typed; the icon is set or removed under the page map's `icon` key, as the editor does.

use erris::prelude::*;
use yrs::updates::decoder::Decode;
use yrs::{Any, Doc, GetString, Map, OffsetKind, Options, Out, ReadTxn, Text, Transact, Update};

/// What to set; `None` leaves that field as it is.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Header {
    /// The whole new title.
    pub title: Option<String>,
    /// `Some(None)` removes the icon, `Some(Some(icon))` sets it.
    pub icon: Option<Option<String>>,
}

/// The root text holding the title: the editor's name (`page.ts`).
const TITLE: &str = "title";
/// The root map of page-wide fields, and its key holding the icon: the editor's names (`page.ts`).
const PAGE: &str = "page";
const ICON: &str = "icon";

/// The edit that writes `header` into a document holding `current` (a whole state as a Yjs v1 update), as one Yjs v1
/// update — `None` when it writes nothing (the title and the icon already as asked). The same refusals as
/// `append_update`: a state that does not decode, does not apply, or is left waiting for updates.
pub fn header_update(current: &[u8], header: &Header) -> erris::Result<Option<Vec<u8>>> {
    // A fresh random client id: the edit is new content of its own. Byte offsets, as `append_update` uses.
    let scratch = Doc::with_options(Options { offset_kind: OffsetKind::Bytes, ..Options::default() });
    let state = Update::decode_v1(current).wrap_report(format_args!("the current state does not decode"))?;
    scratch.transact_mut().apply_update(state).wrap_report(format_args!("the current state does not apply"))?;
    // The same refusal as `append_update`: a half a page writes nonsense over the whole one.
    let waiting = scratch.transact().has_missing_updates();
    if waiting {
        return Err(erris::report!("the current state is left waiting for updates it does not hold"));
    }

    // The roots before any live transaction: `get_or_insert_*` takes its own transaction and deadlocks
    // beside one (as `append_update` says).
    let title = scratch.get_or_insert_text(TITLE);
    let page = scratch.get_or_insert_map(PAGE);

    let mut txn = scratch.transact_mut();
    let mut written = false;

    // 1. The title, as the change from the one held: the common start and end stay, so characters a member
    // typed there at this moment stand; only the middle is removed and the new middle inserted in its place.
    if let Some(wanted) = &header.title {
        let held = title.get_string(&txn);
        let change = title_change(&held, wanted)?;
        if let Some(change) = change {
            if change.removed > 0 {
                title.remove_range(&mut txn, change.at, change.removed);
            }
            if !change.inserted.is_empty() {
                title.insert(&mut txn, change.at, change.inserted.as_str());
            }
            written = true;
        }
    }

    // 2. The icon: removed only when the map holds one, set only when it holds another value or none.
    if let Some(wanted) = &header.icon {
        let held = page.get(&txn, ICON);
        match wanted {
            None => {
                if held.is_some() {
                    page.remove(&mut txn, ICON);
                    written = true;
                }
            }
            Some(icon) => {
                let same = matches!(&held, Some(Out::Any(Any::String(held))) if held.as_ref() == icon.as_str());
                if !same {
                    page.insert(&mut txn, ICON, icon.as_str());
                    written = true;
                }
            }
        }
    }

    // 3. Nothing written writes nothing.
    if !written {
        return Ok(None);
    }
    Ok(Some(txn.encode_update_v1()))
}

/// The change from one title to another, in byte offsets of the held title: at `at`, `removed` bytes go and
/// `inserted` comes in.
struct TitleChange {
    at: u32,
    removed: u32,
    inserted: String,
}

/// The change from `held` to `wanted`: their common start and their common end, counted in whole characters and
/// never overlapping, kept; `None` when the two are equal.
fn title_change(held: &str, wanted: &str) -> erris::Result<Option<TitleChange>> {
    if held == wanted {
        return Ok(None);
    }
    // The common start: whole characters, so a byte offset never splits one.
    let prefix: usize = held.chars().zip(wanted.chars()).take_while(|(a, b)| a == b).map(|(a, _)| a.len_utf8()).sum();
    let held_rest = held.get(prefix..).ok_or_report("the common start ends inside a character of the title")?;
    let wanted_rest = wanted.get(prefix..).ok_or_report("the common start ends inside a character of the new title")?;
    // The common end, counted on what is left after the start: the two never overlap.
    let suffix: usize = held_rest
        .chars()
        .rev()
        .zip(wanted_rest.chars().rev())
        .take_while(|(a, b)| a == b)
        .map(|(a, _)| a.len_utf8())
        .sum();
    let removed = held_rest.len().checked_sub(suffix).ok_or_report("the common end is longer than the title")?;
    let inserted_len =
        wanted_rest.len().checked_sub(suffix).ok_or_report("the common end is longer than the new title")?;
    let inserted = wanted_rest.get(..inserted_len).ok_or_report("the common end starts inside a character")?;
    let at = u32::try_from(prefix).wrap_report(format_args!("the title's {prefix} bytes pass a text's offsets"))?;
    let removed = u32::try_from(removed).wrap_report(format_args!("{removed} bytes pass a text's offsets"))?;
    Ok(Some(TitleChange { at, removed, inserted: inserted.to_owned() }))
}
