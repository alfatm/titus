//! The document of a page's copy (D-030): an original's document as one update for a new, empty document —
//! its title, its page-wide fields and every block not deleted, with new block ids, and the links to pages and
//! blocks of the copied set re-pointed at their copies. Deleted blocks and the history stay behind, and so do the
//! comments with their marks in the text (D-035): the discussion is the original's, and a copy's block moved back
//! into it would otherwise light a thread in two places.
//!
//! A database's properties and views, and a row's values (D-052), go with the copy as they stand, under their own
//! ids: a database and its rows are copied as separate pages, each naming the other's ids, so an id drawn anew would
//! leave every row's value under a property its copy no longer has. A property, an option or a view marked deleted
//! stays behind, as a deleted block does.
//!
//! A relation (D-055) names pages: the database a property points at (`target`) and the rows a value holds (`rows`).
//! A page of the copied set is named as its copy, as a link is; every other stays, so a copy names the same related
//! rows, and a relation to itself, or between two databases copied together, names the copies. So do the pages a
//! button's steps name (D-071: the database a step adds to or reads, the page it opens, the rows a set writes) and the
//! related rows a filter's condition names, a view's or a step's; and so would an automation's sets (D-069), which go
//! with the copy as its properties do.

use crate::values::any_of;
use erris::prelude::*;
use model::inline::strip_marks;
use model::link::{Target, anchors, attribute, attribute_range, target_of};
use model::values::Value;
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
    /// Every page of the copied set: its original id → its copy's id.
    pub remap: &'a HashMap<Uuid, Uuid>,
    /// The page copied, the one of the set every other stands under: the page it stands under is not copied.
    pub top: Uuid,
    /// The original page this document is: its own live blocks take their ids from `blocks[page]`.
    pub page: Uuid,
    /// Every page of the copied set: its original id → the ids [`fresh_block_ids`] drew for its document.
    pub blocks: &'a HashMap<Uuid, HashMap<String, String>>,
    /// Whether the copy keeps the original's lock (D-039): a duplicate does, as it carries every field of the page; a
    /// template, and a page made from one, start unlocked, since a lock guards a finished page and a copy made to be
    /// written in is none.
    pub keep_lock: bool,
    /// The copy is a row started from a row template (D-060): it takes no title, the template's being only its name,
    /// and these values stand over the template's, each under its property's id, as the web editor writes one.
    pub row: Option<&'a [(String, Value)]>,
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
/// The page-wide field holding the lock (D-039).
pub(crate) const LOCKED: &str = "locked";
/// A database's page-wide field naming its default row template (D-060).
const ROW_TEMPLATE: &str = "row_template";
/// The mark the editor puts on a block, a table's row or column, instead of removing it (D-011, D-031).
const DELETED: &str = "deleted";
/// A block's shared text: inline HTML, or a code block's escaped text.
const HTML: &str = "html";
/// A sub-page block's field naming the page it opens; a database block's too.
const SUB_PAGE: &str = "page";
/// The roots of a database's document (its properties, its views) and of a row's (its values), D-052: the client's
/// names (`database/`).
const PROPS: &str = "props";
const VIEWS: &str = "views";
const VALUES: &str = "values";
/// A database's automations (D-069).
const AUTOMATIONS: &str = "automations";
/// The sections of its rows' pages (D-070), which its properties name.
const SECTIONS: &str = "sections";

/// What a copy needs to know of an original before any copy is built.
#[derive(Debug)]
pub struct FreshIds {
    /// Each live block's key → the fresh `Uuid::new_v4` id its copy takes.
    pub ids: HashMap<String, String>,
    /// The bytes of the live blocks' texts (a block's own text, a table's live cells) without the marks of comments,
    /// which the copy does not carry: the copy's update holds at least these, so a set whose sum passes the limit can
    /// be refused before the rest of it is read.
    pub text_bytes: usize,
}

/// The ids a copy gives the live blocks of the document `source` (a whole state as one Yjs v1 update), and the size
/// of their text. A block is live as `copy_update` reads it: a map not marked deleted. Refuses as `copy_update` does
/// a state that does not decode, does not apply, or is left waiting for updates.
pub fn fresh_block_ids(source: &[u8]) -> erris::Result<FreshIds> {
    let original = load_original(source)?;
    let blocks = original.get_or_insert_map(BLOCKS);
    let read = original.transact();
    let mut ids = HashMap::new();
    let mut text_bytes = 0usize;
    for (id, value) in blocks.iter(&read) {
        let block = match value {
            Out::YMap(block) => block,
            _ => continue,
        };
        if is_deleted(&block, &read) {
            continue;
        }
        text_bytes = text_bytes.saturating_add(copied_text_bytes(&block, &read));
        ids.insert(id.to_owned(), Uuid::new_v4().to_string());
    }
    Ok(FreshIds { ids, text_bytes })
}

/// The bytes of the texts the copy of the live block `block` holds, read as `copy_block` and `copy_nested` copy them:
/// its own text and every text in a nested map, without the marks of comments, a deleted row or column and the cells
/// under a deleted column left out. A link re-pointed may change a text's length by a few bytes either way; the count
/// is the floor the early refusal needs, not the copy's size.
fn copied_text_bytes<T: ReadTxn>(block: &MapRef, read: &T) -> usize {
    let dead_cols = deleted_columns(block, read);
    let mut bytes = 0usize;
    for (key, value) in block.iter(read) {
        match value {
            Out::YText(text) if key == HTML => {
                bytes = bytes.saturating_add(strip_marks(&text.get_string(read)).len());
            }
            Out::YMap(nested) => bytes = bytes.saturating_add(nested_text_bytes(&nested, read, &dead_cols, key)),
            _ => {}
        }
    }
    bytes
}

/// [`copied_text_bytes`] for a map nested in a block under `path`. Like [`copy_nested`] it recurses once a level, which
/// the room bounds: no stored page nests shared types deeper than [`crate::depth::SHARED_MAX`].
fn nested_text_bytes<T: ReadTxn>(map: &MapRef, read: &T, dead_cols: &HashSet<String>, path: &str) -> usize {
    let under_dead = path.ends_with(".cells") || path.ends_with(".colors");
    let mut bytes = 0usize;
    for (key, value) in map.iter(read) {
        if under_dead && dead_cols.contains(key) {
            continue;
        }
        match value {
            Out::YText(text) => bytes = bytes.saturating_add(strip_marks(&text.get_string(read)).len()),
            Out::YMap(nested) if !is_deleted(&nested, read) => {
                let deeper = format!("{path}.{key}");
                bytes = bytes.saturating_add(nested_text_bytes(&nested, read, dead_cols, &deeper));
            }
            _ => {}
        }
    }
    bytes
}

/// The original document `source`, whole, or nothing: the same refusals as `append_update`.
pub(crate) fn load_original(source: &[u8]) -> erris::Result<Doc> {
    let original = Doc::with_options(Options { offset_kind: OffsetKind::Bytes, ..Options::default() });
    let state = Update::decode_v1(source).wrap_report(format_args!("the current state does not decode"))?;
    original.transact_mut().apply_update(state).wrap_report(format_args!("the current state does not apply"))?;
    let waiting = original.transact().has_missing_updates();
    if waiting {
        return Err(erris::report!("the current state is left waiting for updates it does not hold"));
    }
    Ok(original)
}

/// The copy of the document `source` (a whole state as one Yjs v1 update, as [`crate::state_at`] answers).
///
/// Refuses, writing nothing, a state that does not decode, does not apply or is left waiting for updates, a
/// page-wide field or a row's value that is not a plain value, a block holding a value the copy cannot carry (a
/// text under another key than `html`, an array), and a property or a view holding one (anything but plain values
/// and maps). A table's rows and columns, nested maps, are copied with their cells, those marked deleted left behind
/// (D-031); so are a property's options and a view's columns.
pub fn copy_update(source: &[u8], spec: &CopySpec<'_>) -> erris::Result<Copied> {
    // 1. The original, whole, or nothing: the same refusals as `append_update`.
    let original = load_original(source)?;

    // 2. A fresh document with a random client id. The roots of both before any transaction: `get_or_insert_*`
    // takes its own transaction and deadlocks beside one (`append.rs`).
    let copy = Doc::with_options(Options { offset_kind: OffsetKind::Bytes, ..Options::default() });
    let source_title = original.get_or_insert_text(TITLE);
    let source_page = original.get_or_insert_map(PAGE);
    let source_blocks = original.get_or_insert_map(BLOCKS);
    let copy_title = copy.get_or_insert_text(TITLE);
    let copy_page = copy.get_or_insert_map(PAGE);
    let copy_blocks = copy.get_or_insert_map(BLOCKS);
    // A database's and a row's roots, read only where the original holds them: a page without them gains none.
    let mut database_roots: Vec<(&str, MapRef, MapRef)> = Vec::new();
    for name in [PROPS, VIEWS, VALUES, AUTOMATIONS, SECTIONS] {
        let held = original.transact().get_map(name);
        if let Some(source) = held {
            database_roots.push((name, source, copy.get_or_insert_map(name)));
        }
    }
    // A row started from a template with values of its own: they need the root whether the template holds it or not.
    let given: &[(String, Value)] = spec.row.unwrap_or_default();
    let row_values = (!given.is_empty()).then(|| copy.get_or_insert_map(VALUES));

    let read = original.transact();
    let mut written = false;
    {
        let mut txn = copy.transact_mut();

        // 3. The title given, else the original's; an empty one is not written. A row started from a template takes
        // none.
        let named = spec.title.filter(|text| !text.is_empty());
        let title = match (named, spec.row) {
            (_, Some(_)) => String::new(),
            (Some(text), None) => text.to_owned(),
            (None, None) => source_title.get_string(&read),
        };
        if !title.is_empty() {
            copy_title.push(&mut txn, title.as_str());
            written = true;
        }

        // 4. The page-wide fields, plain values only: a field the copy cannot carry refuses the copy. The lock stays
        // behind when the spec says so. A database's default row template names its copy when the set holds it.
        for (key, value) in source_page.iter(&read) {
            if key == LOCKED && !spec.keep_lock {
                continue;
            }
            match value {
                Out::Any(value) => {
                    let value = match key {
                        ROW_TEMPLATE => remapped_page(&value, spec.remap).unwrap_or(value),
                        _ => value,
                    };
                    copy_page.insert(&mut txn, key, value);
                    written = true;
                }
                _ => return Err(erris::report!("the page-wide field {key:?} is not a value a copy can carry")),
            }
        }

        // 5. Every live block under the id the block map gives it, its fields as they are, its text and its
        // sub-page re-pointed. A live block the map does not name refuses the copy: the links of other copies
        // name the ids of that map, and a copy holding others would leave them pointing at nothing.
        let own = spec.blocks.get(&spec.page);
        for (id, value) in source_blocks.iter(&read) {
            let block = match value {
                Out::YMap(block) => block,
                _ => continue,
            };
            if is_deleted(&block, &read) {
                continue;
            }
            let fresh = own.and_then(|ids| ids.get(id));
            let fresh = fresh.ok_or_report(format_args!("block {id} has no id in the copy's block map"))?;
            let entry = copy_blocks.insert(&mut txn, fresh.as_str(), MapPrelim::default());
            copy_block(&block, &read, &entry, &mut txn, spec, id)?;
            written = true;
        }

        // 6. A database's properties, views, automations and sections and a row's values, as they stand under their
        // own ids.
        for (name, source, target) in &database_roots {
            let maps = *name != VALUES;
            let carried = copy_database_root(source, &read, target, &mut txn, name, maps, spec)?;
            written |= carried;
        }

        // 7. The values a row started from a template is given, over the template's.
        if let Some(target) = &row_values {
            for (key, value) in given {
                target.insert(&mut txn, key.as_str(), any_of(value));
                written = true;
            }
        }
    }

    // 8. The copy's whole state, read after the write transaction is dropped; nothing written answers none.
    let reread = copy.transact();
    let update = written.then(|| reread.encode_state_as_update_v1(&StateVector::default()));
    let title = copy_title.get_string(&reread);
    let icon = match copy_page.get(&reread, ICON) {
        Some(Out::Any(Any::String(icon))) => Some(icon.to_string()),
        _ => None,
    };
    Ok(Copied { update, title, icon })
}

/// Copies the root `name` of a database's or a row's document (`props`, `views`, `values`) into `target`, and says
/// whether it wrote anything: every entry under its own id, a plain value as it is (a row's value is one) but for the
/// pages a relation names ([`relation_remapped`]), and where `maps` allows them a map with its fields and the maps
/// nested in it (a property's options, a view's columns) by the same rule; an entry or a nested map marked deleted
/// stays behind. A text, an array or any other shared type, and a map where `maps` allows none, refuses the copy,
/// naming the root and the key, as a page-wide field the copy cannot carry does.
fn copy_database_root<T: ReadTxn>(
    source: &MapRef,
    read: &T,
    target: &MapRef,
    txn: &mut TransactionMut<'_>,
    name: &str,
    maps: bool,
    spec: &CopySpec<'_>,
) -> erris::Result<bool> {
    let mut written = false;
    for (key, value) in source.iter(read) {
        match value {
            Out::Any(held) => {
                let carried = relation_remapped(name, key, held, spec);
                target.insert(txn, key, carried);
            }
            Out::YMap(nested) if maps => {
                if is_deleted(&nested, read) {
                    continue;
                }
                let inner = target.insert(txn, key, MapPrelim::default());
                let path = format!("{name}.{key}");
                copy_database_root(&nested, read, &inner, txn, &path, maps, spec)?;
            }
            _ => return Err(erris::report!("{name:?} holds under {key:?} a value a copy cannot carry")),
        }
        written = true;
    }
    Ok(written)
}

/// The key of a relation's property naming the database it points at (D-055), and the key of a row's value naming
/// the related rows: the client's names (`database/`).
const TARGET: &str = "target";
const ROWS: &str = "rows";
/// A button's steps on its property, a step's or an automation's sets, the value a set writes, a step's database and
/// the page it opens (D-071), a view's or a step's filter with its conditions' `items` and `value`: the client's names.
const STEPS: &str = "steps";
const SETS: &str = "sets";
const VALUE: &str = "value";
const DB: &str = "db";
const OPENED_PAGE: &str = "page";
const FILTER: &str = "filter";
const ITEMS: &str = "items";

/// Where under a database's or a row's document `path` stands, as far as it names pages.
#[derive(Debug, PartialEq, Eq)]
enum Place {
    /// A property: `props.<id>`.
    Property,
    /// A button's step: `props.<id>.steps.<id>`.
    Step,
    /// What a step or an automation sets: `props.<id>.steps.<id>.sets`, `automations.<id>.sets`.
    Sets,
    /// A view: `views.<id>`.
    View,
    /// A row's values: `values`.
    Values,
    /// Anything else.
    Other,
}

fn place_of(path: &str) -> Place {
    let parts: Vec<&str> = path.split('.').collect();
    match parts.as_slice() {
        [VALUES] => Place::Values,
        [PROPS, _] => Place::Property,
        [PROPS, _, STEPS, _] => Place::Step,
        [PROPS, _, STEPS, _, SETS] | [AUTOMATIONS, _, SETS] => Place::Sets,
        [VIEWS, _] => Place::View,
        _ => Place::Other,
    }
}

/// The plain value `held`, found under `key` at `path` of a database's or a row's document, as its copy holds it: what
/// names a page of the set names its copy, everything else, and a value none of whose ids change, as it stood. A
/// property's `target`; a step's database and the page it opens; the rows of a row's relation value and of a value a
/// set writes; the related row a filter's condition names, a view's or a step's. A row that is itself the page copied
/// is named as it stood: its database is not copied, so its copy is a new row beside it, and what was related to the
/// row is not related to that one.
fn relation_remapped(path: &str, key: &str, held: Any, spec: &CopySpec<'_>) -> Any {
    match place_of(path) {
        Place::Property if key == TARGET => remapped_page(&held, spec.remap).unwrap_or(held),
        Place::Step if key == DB || key == OPENED_PAGE => remapped_page(&held, spec.remap).unwrap_or(held),
        Place::Step | Place::View if key == FILTER => filter_remapped(&held, spec).unwrap_or(held),
        Place::Values => rows_remapped(&held, spec).unwrap_or(held),
        Place::Sets => set_remapped(&held, spec).unwrap_or(held),
        _ => held,
    }
}

/// A row's id as its copy names it: the copy of a row of the set, but for the page copied itself; `None` when it stays.
fn remapped_row(held: &Any, spec: &CopySpec<'_>) -> Option<Any> {
    remapped_page(held, spec.remap).filter(|_| !names(held, spec.top))
}

/// A value `{ rows: [...] }` with the rows of the set named as their copies; `None` when none changes or it holds no
/// rows.
fn rows_remapped(held: &Any, spec: &CopySpec<'_>) -> Option<Any> {
    let Any::Map(fields) = held else {
        return None;
    };
    let Some(Any::Array(rows)) = fields.get(ROWS) else {
        return None;
    };
    let mut changed = false;
    let ids: Vec<Any> = rows
        .iter()
        .map(|row| {
            let copy = remapped_row(row, spec);
            changed |= copy.is_some();
            copy.unwrap_or_else(|| row.clone())
        })
        .collect();
    if !changed {
        return None;
    }
    let mut fields: HashMap<String, Any> = (**fields).clone();
    fields.insert(ROWS.to_owned(), Any::Array(ids.into()));
    Some(Any::Map(fields.into()))
}

/// A set `{ value: { rows: [...] }, mode? }` with the rows of its value re-pointed; `None` when none changes.
fn set_remapped(held: &Any, spec: &CopySpec<'_>) -> Option<Any> {
    let Any::Map(fields) = held else {
        return None;
    };
    let value = rows_remapped(fields.get(VALUE)?, spec)?;
    let mut fields: HashMap<String, Any> = (**fields).clone();
    fields.insert(VALUE.to_owned(), value);
    Some(Any::Map(fields.into()))
}

/// A filter `{ op, items: [...] }` with each condition's `value` that names a row of the set (a relation's condition
/// compares by the related row's id) named as its copy, nested filters alike; `None` when none changes.
fn filter_remapped(held: &Any, spec: &CopySpec<'_>) -> Option<Any> {
    let Any::Map(fields) = held else {
        return None;
    };
    let Some(Any::Array(items)) = fields.get(ITEMS) else {
        return None;
    };
    let mut changed = false;
    let next: Vec<Any> = items
        .iter()
        .map(|item| {
            let copy = condition_remapped(item, spec).or_else(|| filter_remapped(item, spec));
            changed |= copy.is_some();
            copy.unwrap_or_else(|| item.clone())
        })
        .collect();
    if !changed {
        return None;
    }
    let mut fields: HashMap<String, Any> = (**fields).clone();
    fields.insert(ITEMS.to_owned(), Any::Array(next.into()));
    Some(Any::Map(fields.into()))
}

/// A condition whose `value` names a row of the set, naming its copy; `None` for any other.
fn condition_remapped(held: &Any, spec: &CopySpec<'_>) -> Option<Any> {
    let Any::Map(fields) = held else {
        return None;
    };
    let value = remapped_row(fields.get(VALUE)?, spec)?;
    let mut fields: HashMap<String, Any> = (**fields).clone();
    fields.insert(VALUE.to_owned(), value);
    Some(Any::Map(fields.into()))
}

/// Whether `held` names the page `page`.
fn names(held: &Any, page: Uuid) -> bool {
    matches!(held, Any::String(id) if Uuid::parse_str(id).is_ok_and(|id| id == page))
}

/// The copy's id, written as the editor writes one, of the page `held` names when `remap` holds it; `None` otherwise.
fn remapped_page(held: &Any, remap: &HashMap<Uuid, Uuid>) -> Option<Any> {
    let Any::String(id) = held else {
        return None;
    };
    let copy = Uuid::parse_str(id).ok().and_then(|old| remap.get(&old))?;
    Some(Any::from(copy.to_string()))
}

/// Whether a block, a row or a column holds the `deleted: true` mark.
fn is_deleted<T: ReadTxn>(map: &MapRef, txn: &T) -> bool {
    matches!(map.get(txn, DELETED), Some(Out::Any(Any::Bool(true))))
}

/// Writes every field of the block `source` into `entry`: its `html` text, and a table's cells, without the marks of
/// comments, which stay with the original (D-035), and with its links re-pointed; its `page` re-pointed when the
/// copied set holds it; a nested map (a table's `cols`, `rows`) copied whole; every other plain value as it is. A text
/// under another key, or any other shared type, refuses the copy, naming the block `id` and the key.
pub(crate) fn copy_block<T: ReadTxn>(
    source: &MapRef,
    read: &T,
    entry: &MapRef,
    txn: &mut TransactionMut<'_>,
    spec: &CopySpec<'_>,
    id: &str,
) -> erris::Result<()> {
    // A table's deleted columns stay behind with their cells: a live row keeps no cell or colour under their ids.
    let dead_cols = deleted_columns(source, read);
    for (key, value) in source.iter(read) {
        match value {
            Out::YText(text) if key == HTML => {
                let remapped = remap_links(&strip_marks(&text.get_string(read)), spec);
                entry.insert(txn, key, TextPrelim::new(remapped));
            }
            Out::Any(Any::String(held)) if key == SUB_PAGE => {
                // The page a sub-page block opens: a page of the copied set is written as its copy (`spec.remap`),
                // every other id is left as it is.
                let named = Uuid::parse_str(&held).ok().and_then(|old| spec.remap.get(&old));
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
                copy_nested(&nested, read, &inner, txn, spec, &dead_cols, id, key)?;
            }
            _ => return Err(erris::report!("block {id} holds under {key:?} a value a copy cannot carry")),
        }
    }
    Ok(())
}

/// Copies a map nested in block `id` under `path` (a table's `cols` or `rows`, a row's `cells` or `colors`):
/// plain values as they are, texts (a table's cells) without the marks of comments and with their links re-pointed,
/// nested maps recursively — a nested map marked deleted (a table's row or column) left behind, and in a row's `cells`
/// and `colors` the entries under a column of `dead_cols` with it. Any other shared type refuses the copy.
#[expect(clippy::too_many_arguments, reason = "the recursion carries the copy's whole context")]
fn copy_nested<T: ReadTxn>(
    source: &MapRef,
    read: &T,
    entry: &MapRef,
    txn: &mut TransactionMut<'_>,
    spec: &CopySpec<'_>,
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
                let remapped = remap_links(&strip_marks(&text.get_string(read)), spec);
                entry.insert(txn, key, TextPrelim::new(remapped));
            }
            Out::YMap(nested) => {
                if is_deleted(&nested, read) {
                    continue;
                }
                let inner = entry.insert(txn, key, MapPrelim::default());
                let deeper = format!("{path}.{key}");
                copy_nested(&nested, read, &inner, txn, spec, dead_cols, id, &deeper)?;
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

/// The links of `html` re-pointed into the copied set (D-030): each `<a …>` start tag (`model::link::anchors`)
/// whose `href` names (`model::link::target_of`)
/// - a page of `spec.remap`, as a page mention or as an address naming the page alone → its copy, an address
///   keeping its origin;
/// - a block mention, or an address with a block, naming a page of `spec.remap` and a key of that page's entry in
///   `spec.blocks` → the copy's page and the block's new id, an address keeping its origin;
///
/// is written again with `href` (`Target::href`), `data-page` and `data-block` — those the tag holds — naming the
/// copy. Every other tag, and everything outside tags, stays byte for byte: a link outside the set, a link to a
/// block the copy leaves behind (deleted, or never there). Ids are written as `Uuid`'s `Display` writes them
/// (lower case, hyphens), as the editor writes them. Text without `<a` is answered as it is.
fn remap_links(html: &str, spec: &CopySpec<'_>) -> String {
    let tags = anchors(html);
    if tags.is_empty() {
        return html.to_owned();
    }
    let mut out = String::with_capacity(html.len());
    let mut at = 0usize;
    for range in tags {
        let before = html.get(at..range.start);
        let tag = html.get(range.clone());
        let (Some(before), Some(tag)) = (before, tag) else {
            // Ranges `anchors` answers lie on char boundaries of `html`; were one not to, nothing is rewritten.
            return html.to_owned();
        };
        out.push_str(before);
        let remapped = remap_tag(tag, spec);
        out.push_str(remapped.as_deref().unwrap_or(tag));
        at = range.end;
    }
    let rest = html.get(at..);
    let Some(rest) = rest else {
        return html.to_owned();
    };
    out.push_str(rest);
    out
}

/// The start tag `tag` naming the copy, or `None` when it stays as it is (see [`remap_links`]).
fn remap_tag(tag: &str, spec: &CopySpec<'_>) -> Option<String> {
    let target = target_of(attribute(tag, "href")?)?;
    let page = *spec.remap.get(&target.page())?;
    let block_copy = |old: Uuid, block: &str| spec.blocks.get(&old).and_then(|ids| ids.get(block)).cloned();
    let (copy, block) = match target {
        Target::Mention { .. } => (Target::Mention { page }, None),
        Target::Url { origin, block: None, .. } => (Target::Url { origin, page, block: None }, None),
        Target::BlockMention { page: old, block } => {
            let fresh = block_copy(old, &block)?;
            (Target::BlockMention { page, block: fresh.clone() }, Some(fresh))
        }
        Target::Url { origin, page: old, block: Some(block) } => {
            let fresh = block_copy(old, &block)?;
            (Target::Url { origin, page, block: Some(fresh.clone()) }, Some(fresh))
        }
    };
    let mut written = with_value(tag, "href", &copy.href());
    written = with_value(&written, "data-page", &page.to_string());
    if let Some(block) = block {
        written = with_value(&written, "data-block", &block);
    }
    Some(written)
}

/// `tag` with the value of its attribute `name` (as [`attribute`] reads it) replaced by `value`; `tag` as it is
/// when it holds no such attribute.
fn with_value(tag: &str, name: &str, value: &str) -> String {
    let Some(held) = attribute_range(tag, name) else {
        return tag.to_owned();
    };
    let head = tag.get(..held.start);
    let tail = tag.get(held.end..);
    match (head, tail) {
        (Some(head), Some(tail)) => format!("{head}{value}{tail}"),
        _ => tag.to_owned(),
    }
}
