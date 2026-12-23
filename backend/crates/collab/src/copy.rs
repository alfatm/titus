//! The document of a page's copy (D-030): an original's document as one update for a new, empty document —
//! its title, its page-wide fields and every block not deleted, with new block ids, and the links to pages of
//! the copied set re-pointed at their copies. Deleted blocks and the history stay behind.

use erris::prelude::*;
use std::collections::{HashMap, HashSet};
use uuid::Uuid;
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
    StateVector,
    Text,
    TextPrelim,
    Transact,
    TransactionMut,
    Update,
};

/// How to copy one page's document.
#[derive(Debug, Clone, Copy)]
pub struct CopySpec<'a> {
    /// The copy's title; `None`, or an empty string, keeps the original document's own.
    pub title: Option<&'a str>,
    /// Every page of the copied set: its original id → its copy's id. A block's `page` field and a mention's
    /// `#p/<id>` naming a key are written with its value; every other id is left as it is.
    pub remap: &'a HashMap<Uuid, Uuid>,
}

/// One page's copy.
#[derive(Debug, Clone, PartialEq)]
pub struct Copied {
    /// The copy as one Yjs v1 update for an empty document; `None` when the copy holds nothing (no title, no
    /// page-wide field, no block).
    pub update: Option<Vec<u8>>,
    /// The title the copy holds; empty when it has none.
    pub title: String,
    /// The string the copy holds under `page.icon`, when it holds a string there.
    pub icon: Option<String>,
}

/// The root text holding the title: the editor's name (`page.ts`).
const TITLE: &str = "title";
/// The root map of page-wide fields: the editor's name (`page.ts`).
const PAGE: &str = "page";
/// The root map of block maps: the editor's name (`page.ts`).
const BLOCKS: &str = "blocks";
/// The page-wide field holding the icon (D-021).
const ICON: &str = "icon";
/// The mark the editor puts on a block, a table's row or column, instead of removing it (D-011, D-031).
const DELETED: &str = "deleted";
/// A block's shared text: inline HTML, or a code block's escaped text.
const HTML: &str = "html";
/// A sub-page block's field naming the page it opens.
const SUB_PAGE: &str = "page";

/// The copy of the document `source` (a whole state as one Yjs v1 update, as [`crate::state_at`] answers).
///
/// Refuses, writing nothing, a state that does not decode, does not apply or is left waiting for updates, a
/// page-wide field that is not a plain value, and a block holding a value the copy cannot carry (a text under
/// another key than `html`, an array). A table's rows and columns, nested maps, are copied with their cells,
/// those marked deleted left behind (D-031).
pub fn copy_update(source: &[u8], spec: &CopySpec<'_>) -> erris::Result<Copied> {
    // 1. The original, whole, or nothing: the same refusals as `append_update`.
    let original = Doc::with_options(Options { offset_kind: OffsetKind::Bytes, ..Options::default() });
    let state = Update::decode_v1(source).wrap_report(format_args!("the current state does not decode"))?;
    original.transact_mut().apply_update(state).wrap_report(format_args!("the current state does not apply"))?;
    let waiting = original.transact().has_missing_updates();
    if waiting {
        return Err(erris::report!("the current state is left waiting for updates it does not hold"));
    }

    // 2. A fresh document with a random client id. The roots of both before any transaction: `get_or_insert_*`
    // takes its own transaction and deadlocks beside one (`append.rs`).
    let copy = Doc::with_options(Options { offset_kind: OffsetKind::Bytes, ..Options::default() });
    let source_title = original.get_or_insert_text(TITLE);
    let source_page = original.get_or_insert_map(PAGE);
    let source_blocks = original.get_or_insert_map(BLOCKS);
    let copy_title = copy.get_or_insert_text(TITLE);
    let copy_page = copy.get_or_insert_map(PAGE);
    let copy_blocks = copy.get_or_insert_map(BLOCKS);

    let read = original.transact();
    let mut written = false;
    {
        let mut txn = copy.transact_mut();

        // 3. The title given, else the original's; an empty one is not written.
        let given = spec.title.filter(|text| !text.is_empty());
        let title = match given {
            Some(text) => text.to_owned(),
            None => source_title.get_string(&read),
        };
        if !title.is_empty() {
            copy_title.push(&mut txn, title.as_str());
            written = true;
        }

        // 4. The page-wide fields, plain values only: a field the copy cannot carry refuses the copy.
        for (key, value) in source_page.iter(&read) {
            match value {
                Out::Any(value) => {
                    copy_page.insert(&mut txn, key, value);
                    written = true;
                }
                _ => return Err(erris::report!("the page-wide field {key:?} is not a value a copy can carry")),
            }
        }

        // 5. Every live block under a fresh id, its fields as they are, its text and its sub-page re-pointed.
        for (id, value) in source_blocks.iter(&read) {
            let block = match value {
                Out::YMap(block) => block,
                _ => continue,
            };
            if is_deleted(&block, &read) {
                continue;
            }
            let fresh = Uuid::new_v4().to_string();
            let entry = copy_blocks.insert(&mut txn, fresh.as_str(), MapPrelim::default());
            copy_block(&block, &read, &entry, &mut txn, spec.remap, id)?;
            written = true;
        }
    }

    // 6. The copy's whole state, read after the write transaction is dropped; nothing written answers none.
    let reread = copy.transact();
    let update = written.then(|| reread.encode_state_as_update_v1(&StateVector::default()));
    let title = copy_title.get_string(&reread);
    let icon = match copy_page.get(&reread, ICON) {
        Some(Out::Any(Any::String(icon))) => Some(icon.to_string()),
        _ => None,
    };
    Ok(Copied { update, title, icon })
}

/// Whether a block, a row or a column holds the `deleted: true` mark.
fn is_deleted<T: ReadTxn>(map: &MapRef, txn: &T) -> bool {
    matches!(map.get(txn, DELETED), Some(Out::Any(Any::Bool(true))))
}

/// Writes every field of the block `source` into `entry`: its `html` text with its mentions re-pointed, its
/// `page` re-pointed when the copied set holds it, a nested map (a table's `cols`, `rows`) copied whole, every
/// other plain value as it is. A text under another key, or any other shared type, refuses the copy, naming the
/// block `id` and the key.
fn copy_block<T: ReadTxn>(
    source: &MapRef,
    read: &T,
    entry: &MapRef,
    txn: &mut TransactionMut<'_>,
    remap: &HashMap<Uuid, Uuid>,
    id: &str,
) -> erris::Result<()> {
    // A table's deleted columns stay behind with their cells: a live row keeps no cell or colour under their ids.
    let dead_cols = deleted_columns(source, read);
    for (key, value) in source.iter(read) {
        match value {
            Out::YText(text) if key == HTML => {
                let remapped = remap_mentions(&text.get_string(read), remap);
                entry.insert(txn, key, TextPrelim::new(remapped));
            }
            Out::Any(Any::String(held)) if key == SUB_PAGE => {
                let named = Uuid::parse_str(&held).ok().and_then(|old| remap.get(&old));
                let written = match named {
                    Some(new) => Any::from(new.to_string()),
                    None => Any::String(held),
                };
                entry.insert(txn, key, written);
            }
            Out::Any(held) => {
                entry.insert(txn, key, held);
            }
            Out::YMap(nested) => {
                let inner = entry.insert(txn, key, MapPrelim::default());
                copy_nested(&nested, read, &inner, txn, remap, &dead_cols, id, key)?;
            }
            _ => return Err(erris::report!("block {id} holds under {key:?} a value a copy cannot carry")),
        }
    }
    Ok(())
}

/// Copies a map nested in block `id` under `path` (a table's `cols` or `rows`, a row's `cells` or `colors`):
/// plain values as they are, texts (a table's cells) with their mentions re-pointed, nested maps recursively —
/// a nested map marked deleted (a table's row or column) left behind, and in a row's `cells` and `colors` the
/// entries under a column of `dead_cols` with it. Any other shared type refuses the copy.
#[expect(clippy::too_many_arguments, reason = "the recursion carries the copy's whole context")]
fn copy_nested<T: ReadTxn>(
    source: &MapRef,
    read: &T,
    entry: &MapRef,
    txn: &mut TransactionMut<'_>,
    remap: &HashMap<Uuid, Uuid>,
    dead_cols: &HashSet<String>,
    id: &str,
    path: &str,
) -> erris::Result<()> {
    let under_dead = path.ends_with(".cells") || path.ends_with(".colors");
    for (key, value) in source.iter(read) {
        if under_dead && dead_cols.contains(key) {
            continue;
        }
        match value {
            Out::Any(held) => {
                entry.insert(txn, key, held);
            }
            Out::YText(text) => {
                let remapped = remap_mentions(&text.get_string(read), remap);
                entry.insert(txn, key, TextPrelim::new(remapped));
            }
            Out::YMap(nested) => {
                if is_deleted(&nested, read) {
                    continue;
                }
                let inner = entry.insert(txn, key, MapPrelim::default());
                let deeper = format!("{path}.{key}");
                copy_nested(&nested, read, &inner, txn, remap, dead_cols, id, &deeper)?;
            }
            _ => {
                return Err(erris::report!("block {id} holds under \"{path}.{key}\" a value a copy cannot carry"));
            }
        }
    }
    Ok(())
}

/// The ids of a table block's columns marked deleted; empty for any other block.
fn deleted_columns<T: ReadTxn>(block: &MapRef, read: &T) -> HashSet<String> {
    let mut dead = HashSet::new();
    if let Some(Out::YMap(cols)) = block.get(read, "cols") {
        for (col, value) in cols.iter(read) {
            if let Out::YMap(col_map) = value
                && is_deleted(&col_map, read)
            {
                dead.insert(col.to_owned());
            }
        }
    }
    dead
}

/// The mentions of `html` that name a page of `remap`, re-pointed: for each pair, every `"#p/<old>"` (with its
/// quotes) becomes `"#p/<new>"` and every `data-page="<old>"` becomes `data-page="<new>"`. Ids are written as
/// `Uuid`'s `Display` writes them (lower case, hyphens), as the editor writes them. Text without `#p/` is
/// answered as it is. A link that names the page another way (`/p/<old>#<block>`) is left alone.
fn remap_mentions(html: &str, remap: &HashMap<Uuid, Uuid>) -> String {
    if !html.contains("#p/") {
        return html.to_owned();
    }
    let mut out = html.to_owned();
    for (old, new) in remap {
        out = out
            .replace(&format!("\"#p/{old}\""), &format!("\"#p/{new}\""))
            .replace(&format!("data-page=\"{old}\""), &format!("data-page=\"{new}\""));
    }
    out
}
