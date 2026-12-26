//! The revert edit: the one edit that makes a page read as it read after an old edit (D-020). The page's
//! shape is the editor's (`frontend/src/lib/editor/model/page.ts`), and the edit is the smallest one that
//! does the job: carets and concurrent typing stay where they are (D-005), nothing leaves the document's
//! history (D-007), and a block the target lacks is marked `deleted` rather than removed (D-011). "Reads as" is
//! read past the marks of comments (D-035): a block's text that differs from the version's by marks alone is left
//! as it is, so a comment made since keeps its place in words nobody changed. A row's values and a database's
//! properties and views (D-052) are brought back with the rest of its document: a version of a row restores its
//! values with its text, one of a database its properties and views.

use erris::prelude::*;
use model::inline::strip_marks;
use yrs::updates::decoder::Decode;
use yrs::{
    Any,
    Doc,
    GetString,
    Map,
    MapPrelim,
    MapRef,
    OffsetKind,
    Options,
    Out,
    ReadTxn,
    Text,
    TextPrelim,
    TextRef,
    Transact,
    TransactionMut,
    Update,
};

/// The root text holding the title: the editor's name (`page.ts`).
const TITLE: &str = "title";
/// The root map of page-wide fields, its `icon` among them (D-021): the editor's name (`page.ts`).
const PAGE: &str = "page";
/// The root map of block maps: the editor's name (`page.ts`).
const BLOCKS: &str = "blocks";
/// The mark the editor puts on a block instead of removing it: the editor's name (`page.ts`).
const DELETED: &str = "deleted";
/// A row's values, a database's properties and its views (D-052): the client's names (`database/`).
const VALUES: &str = "values";
const PROPS: &str = "props";
const VIEWS: &str = "views";
/// A view's map of its columns' settings, whose entries hold no `deleted` mark.
const COLS: &str = "cols";

/// Where a map stands, for what becomes of a nested map the target lacks ([`match_map`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Within {
    /// A block, a property, or a map nested in one: an ordered entry (a table's row or column, an option) is marked.
    Block,
    /// A view: its `cols` holds settings of columns, not entries of their own.
    View,
    /// A view's `cols`: a column's settings the target lacks are emptied, never marked, since a mark there is no
    /// field the view reads and would leave the settings showing.
    Columns,
}

impl Within {
    /// Where a map nested under `key` stands.
    fn under(self, key: &str) -> Within {
        match self {
            Within::View if key == COLS => Within::Columns,
            _ => Within::Block,
        }
    }
}

/// The edit that makes a document holding `current` read as `target` (both whole states as Yjs v1 updates),
/// as one Yjs v1 update — `None` when it already reads so. The page's shape is the editor's (page.ts): the
/// root text `title`, the root map `page` of page-wide fields (its `icon`), and the root map `blocks` of block
/// maps. What "read" means, part by part:
///
/// - a text (the title, any text inside a block) gets the target's characters through one cut and one
///   insert between their common prefix and suffix; a text that holds anything but characters (an embed) is
///   replaced whole;
/// - a block's text (its `html`, a table's cell) already reads as the target's when both are the same once
///   the marks of comments are out of them (D-035), and is left as it is: neither a comment made since nor
///   one removed since is a difference. The title is plain text, where such a tag typed by a member is words;
/// - the root map `page` is made to match the target's field by field; a field the target lacks is removed,
///   and a target without that root reads as an empty map;
/// - a block the target has is made to match it field by field — a plain value set where it differs, a text
///   as above, a nested map recursively — and a plain field the target lacks is removed, which takes back a
///   `deleted` mark;
/// - inside a block, a nested map the target lacks — a table's row or column added since — is marked
///   `deleted: true`, and a text it lacks — a cell made since — is emptied; neither is removed (D-031);
/// - a block the target has and the document does not (or holds as something other than a map) is written
///   anew under the same key, with the target's fields and texts;
/// - a block map the target lacks is marked `deleted: true`, as the editor deletes; never removed from the
///   map, so typing that lands in it meanwhile is kept, out of sight; a non-map entry the target lacks is
///   removed;
/// - a row's `values` are made to match the target's key by key, as `page` is: a value the target lacks is
///   removed;
/// - a database's `props` and `views` are matched as `blocks` are: an entry the target lacks is marked
///   `deleted: true`, one it has is matched or written anew, and inside one a nested map the target lacks — an
///   option — is marked too; a view's column settings the target lacks are emptied instead, as their map reads no
///   mark;
/// - arrays, XML types and other roots, which the editor never writes, are left as they are.
///
/// Refuses, naming which, a state that does not decode, does not apply, or is left waiting for updates
/// it does not hold.
pub fn revert_update(current: &[u8], target: &[u8]) -> erris::Result<Option<Vec<u8>>> {
    // A fresh random client id: the edit is new content of its own. Byte offsets, so every offset below
    // is a UTF-8 byte offset on a `char` boundary.
    let scratch = Doc::with_options(Options { offset_kind: OffsetKind::Bytes, ..Options::default() });
    let state = Update::decode_v1(current).wrap_report(format_args!("the current state does not decode"))?;
    scratch.transact_mut().apply_update(state).wrap_report(format_args!("the current state does not apply"))?;
    // `apply_update` does not fail on structs whose dependencies the document lacks — it parks them as
    // pending. A document left waiting is half a page, and matching half a page writes nonsense over the
    // whole one; the room's load refuses the same pending state (room.rs), and so does this.
    let waiting = scratch.transact().has_missing_updates();
    if waiting {
        return Err(erris::report!("the current state is left waiting for updates it does not hold"));
    }

    // The roots before any live transaction: `get_or_insert_*` takes its own transaction and deadlocks
    // beside one (`seed`'s `page_update` says the same).
    let title = scratch.get_or_insert_text(TITLE);
    let page = scratch.get_or_insert_map(PAGE);
    let blocks = scratch.get_or_insert_map(BLOCKS);
    // Creating a root writes nothing: a page without these roots, whose target lacks them too, gains none.
    let values = scratch.get_or_insert_map(VALUES);
    let props = scratch.get_or_insert_map(PROPS);
    let views = scratch.get_or_insert_map(VIEWS);

    let target_doc = Doc::with_options(Options { offset_kind: OffsetKind::Bytes, ..Options::default() });
    let state = Update::decode_v1(target).wrap_report(format_args!("the target state does not decode"))?;
    target_doc.transact_mut().apply_update(state).wrap_report(format_args!("the target state does not apply"))?;
    // The same refusal on the target's side: a version whose stored updates have a gap reads as an empty
    // page, and reverting toward that clears the title and marks every block deleted.
    let waiting = target_doc.transact().has_missing_updates();
    if waiting {
        return Err(erris::report!("the target state is left waiting for updates it does not hold"));
    }
    // Applied only, and its roots read through a read transaction: no `get_or_insert_*` here, so a root
    // the version never had stays absent rather than reads as a created empty one.
    let ttxn = target_doc.transact();
    let target_title = ttxn.get_text(TITLE);
    let target_page = ttxn.get_map(PAGE);
    let target_blocks = ttxn.get_map(BLOCKS);
    let target_values = ttxn.get_map(VALUES);
    let target_props = ttxn.get_map(PROPS);
    let target_views = ttxn.get_map(VIEWS);

    let mut txn = scratch.transact_mut();
    let mut changed = false;

    let want = match &target_title {
        Some(text) => text.get_string(&ttxn),
        None => String::new(),
    };
    let title_changed = set_text(&mut txn, &title, &want)?;
    changed |= title_changed;

    let page_changed = match_map(&mut txn, &page, &ttxn, target_page.as_ref(), Within::Block)?;
    changed |= page_changed;

    let blocks_changed = match_entries(&mut txn, &blocks, &ttxn, target_blocks.as_ref(), Within::Block)?;
    changed |= blocks_changed;

    let values_changed = match_map(&mut txn, &values, &ttxn, target_values.as_ref(), Within::Block)?;
    changed |= values_changed;

    let props_changed = match_entries(&mut txn, &props, &ttxn, target_props.as_ref(), Within::Block)?;
    changed |= props_changed;

    let views_changed = match_entries(&mut txn, &views, &ttxn, target_views.as_ref(), Within::View)?;
    changed |= views_changed;

    if !changed {
        return Ok(None);
    }
    Ok(Some(txn.encode_update_v1()))
}

/// Makes `text` hold exactly `want` and says whether it changed anything. A text whose length and string
/// disagree holds an embed, whose indexes are not its string's: it is replaced whole. Otherwise one cut
/// and one insert between the common prefix and suffix leave everything outside it — and any caret in
/// there — in place (D-005), the editor's own rule (`text-diff.ts`) in byte offsets.
fn set_text(txn: &mut TransactionMut, text: &TextRef, want: &str) -> erris::Result<bool> {
    let have = text.get_string(txn);
    if have == want {
        return Ok(false);
    }
    // `len` counts what `get_string` renders (in this document, bytes) plus one per embed: where the two
    // disagree, prefix/suffix arithmetic over the string would cut and land in the wrong places.
    let len = text.len(txn);
    let len_bytes = usize::try_from(len).unwrap_or(usize::MAX);
    if len_bytes != have.len() {
        text.remove_range(txn, 0, len);
        text.insert(txn, 0, want);
        return Ok(true);
    }
    // The common prefix, by `char`; its byte length.
    let mut p: usize = 0;
    for (a, b) in have.chars().zip(want.chars()) {
        if a != b {
            break;
        }
        let advanced = p.checked_add(a.len_utf8());
        match advanced {
            Some(next) => p = next,
            None => break,
        }
    }
    // The common suffix of what follows the prefix in both, by `char`; its byte length. Measuring it
    // only past the prefix keeps it from ever overlapping the prefix's cut.
    let rest_have: &str = have.get(p..).unwrap_or_default();
    let rest_want: &str = want.get(p..).unwrap_or_default();
    let mut s: usize = 0;
    for (a, b) in rest_have.chars().rev().zip(rest_want.chars().rev()) {
        if a != b {
            break;
        }
        let advanced = s.checked_add(a.len_utf8());
        match advanced {
            Some(next) => s = next,
            None => break,
        }
    }
    // The cut sits at the prefix's end and runs to the suffix's start; the insert carries what the
    // target has between them. Both are UTF-8 byte offsets on `char` boundaries.
    let after_prefix = have.len().saturating_sub(p);
    let cut: usize = after_prefix.saturating_sub(s);
    let p32 = u32::try_from(p).unwrap_or(len);
    if cut > 0 {
        // `cut <= have.len() == len`, so it fits where `len` already did.
        let cut32 = u32::try_from(cut).unwrap_or(len);
        text.remove_range(txn, p32, cut32);
    }
    let middle_end = want.len().saturating_sub(s);
    let middle: &str = want.get(p..middle_end).unwrap_or_default();
    if !middle.is_empty() {
        text.insert(txn, p32, middle);
    }
    Ok(true)
}

/// Makes a block's own text or a cell hold `want`, as [`set_text`] does, unless both read the same once the marks of
/// comments are out of them (D-035): then nothing is written, and a comment made since the version keeps its place.
/// A text holding an embed goes to [`set_text`] whole: its string does not show all it holds.
fn set_rich(txn: &mut TransactionMut, text: &TextRef, want: &str) -> erris::Result<bool> {
    let have = text.get_string(txn);
    let len = text.len(txn);
    let len_bytes = usize::try_from(len).unwrap_or(usize::MAX);
    let embedded = len_bytes != have.len();
    if !embedded {
        let same = strip_marks(&have) == strip_marks(want);
        if same {
            return Ok(false);
        }
    }
    set_text(txn, text, want)
}

/// Makes `map` read as the target map, field by field, and says whether it changed anything: a field the
/// target holds is written as its value (set, diffed into a text, or matched recursively), a field the
/// target lacks is removed if plain, a nested map is marked deleted, and a text is emptied, neither removed
/// (D-031). A target of `None` reads as an empty map; a value of a kind the editor never writes is left alone.
/// `within` says where `map` stands, which decides whether a nested map the target lacks may be marked. It recurses
/// once a level, which the room bounds: no stored page nests shared types deeper than [`crate::depth::SHARED_MAX`].
fn match_map<T: ReadTxn>(
    txn: &mut TransactionMut,
    map: &MapRef,
    ttxn: &T,
    target: Option<&MapRef>,
    within: Within,
) -> erris::Result<bool> {
    // Both sides are collected before anything is written: the transaction is borrowed to read and to
    // write, and the iteration would sit on top of every write below.
    let mut wants: Vec<(String, Out)> = Vec::new();
    if let Some(target) = target {
        for (key, value) in target.iter(ttxn) {
            wants.push((key.to_string(), value));
        }
    }
    let mut held_keys: Vec<String> = Vec::new();
    for key in map.keys(txn) {
        held_keys.push(key.to_string());
    }

    let mut changed = false;
    for (key, want) in wants {
        let held = map.get(txn, key.as_str());
        match want {
            Out::Any(want) => {
                let same = match &held {
                    Some(Out::Any(held)) => held == &want,
                    _ => false,
                };
                if !same {
                    map.insert(txn, key.as_str(), want);
                    changed = true;
                }
            }
            Out::YText(want) => {
                let want = want.get_string(ttxn);
                let text_changed = match &held {
                    Some(Out::YText(held)) => set_rich(txn, held, &want)?,
                    _ => {
                        // A concurrent creation of this same missing cell can win the key over this new text,
                        // or lose to it; the editor re-adds the member's text if it loses.
                        map.insert(txn, key.as_str(), TextPrelim::new(want));
                        true
                    }
                };
                changed |= text_changed;
            }
            Out::YMap(want) => {
                let inner = within.under(&key);
                let deep_changed = match &held {
                    Some(Out::YMap(held)) => match_map(txn, held, ttxn, Some(&want), inner)?,
                    _ => {
                        let fresh = map.insert(txn, key.as_str(), MapPrelim::default());
                        match_map(txn, &fresh, ttxn, Some(&want), inner)?;
                        true
                    }
                };
                changed |= deep_changed;
            }
            _ => {}
        }
    }

    for key in held_keys {
        let in_target = match target {
            Some(target) => {
                let held = target.get(ttxn, key.as_str());
                held.is_some()
            }
            None => false,
        };
        if !in_target {
            let held = map.get(txn, key.as_str());
            match held {
                Some(Out::YMap(nested)) => {
                    // Only an ordered entry (a row or a column, an option, which holds `pos`) can be hidden by a
                    // mark; any other map, and a view's column settings, are matched against nothing: its plain
                    // fields go, its texts are emptied, and nothing nested in it is removed.
                    let inner = within.under(&key);
                    let ordered = within != Within::Columns && nested.get(txn, "pos").is_some();
                    if ordered {
                        let mark = nested.get(txn, DELETED);
                        let already = matches!(mark, Some(Out::Any(Any::Bool(true))));
                        if !already {
                            nested.insert(txn, DELETED, true);
                            changed = true;
                        }
                    } else {
                        changed |= match_map(txn, &nested, ttxn, None, inner)?;
                    }
                }
                Some(Out::YText(text)) => {
                    changed |= set_text(txn, &text, "")?;
                }
                _ => {
                    map.remove(txn, key.as_str());
                    changed = true;
                }
            }
        }
    }
    Ok(changed)
}

/// Makes a root map of entries (`blocks`, a database's `props` and `views`) read as the target's, and says whether
/// it changed anything. An entry the target lacks keeps its place in the map under the editor's `deleted` mark
/// (D-011): removed from sight, kept whole, so typing that lands in it meanwhile comes back with a later undo; a
/// non-map entry the target lacks has nothing the editor could keep, and goes. Each entry is matched as a map
/// standing `within`.
fn match_entries<T: ReadTxn>(
    txn: &mut TransactionMut,
    blocks: &MapRef,
    ttxn: &T,
    target: Option<&MapRef>,
    within: Within,
) -> erris::Result<bool> {
    let mut wants: Vec<(String, Out)> = Vec::new();
    if let Some(target) = target {
        for (key, value) in target.iter(ttxn) {
            wants.push((key.to_string(), value));
        }
    }
    let mut held_keys: Vec<String> = Vec::new();
    for key in blocks.keys(txn) {
        held_keys.push(key.to_string());
    }

    let mut changed = false;
    for (key, want) in wants {
        let held = blocks.get(txn, key.as_str());
        match want {
            Out::Any(want) => {
                let same = match &held {
                    Some(Out::Any(held)) => held == &want,
                    _ => false,
                };
                if !same {
                    blocks.insert(txn, key.as_str(), want);
                    changed = true;
                }
            }
            Out::YMap(want) => {
                let deep_changed = match &held {
                    Some(Out::YMap(held)) => match_map(txn, held, ttxn, Some(&want), within)?,
                    _ => {
                        let fresh = blocks.insert(txn, key.as_str(), MapPrelim::default());
                        match_map(txn, &fresh, ttxn, Some(&want), within)?
                    }
                };
                changed |= deep_changed;
            }
            _ => {}
        }
    }

    for key in held_keys {
        let in_target = match target {
            Some(target) => {
                let held = target.get(ttxn, key.as_str());
                held.is_some()
            }
            None => false,
        };
        if in_target {
            continue;
        }
        let held = blocks.get(txn, key.as_str());
        match held {
            Some(Out::YMap(block)) => {
                let mark = block.get(txn, DELETED);
                let already = matches!(&mark, Some(Out::Any(Any::Bool(true))));
                if !already {
                    block.insert(txn, DELETED, true);
                    changed = true;
                }
            }
            Some(_) => {
                blocks.remove(txn, key.as_str());
                changed = true;
            }
            None => {}
        }
    }
    Ok(changed)
}
