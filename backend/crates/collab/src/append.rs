//! The edit that writes blocks at the end of a page: the blocks a member moves into the page (*Move to*,
//! *Turn into page*), written there by the page's room as one edit by that member (D-008, D-009). Each block
//! lands after the greatest valid order key the page holds — deleted blocks included, so a block an undo
//! brings back never lands among the new ones — keyed after its neighbour plus a random tail, chained, so two
//! writers appending at once draw different keys; fresh ids, and `pos`, `type`, `indent` and `html` as the
//! editor and the seed write them; a table's grid with fresh row and column ids (D-031). The lone empty
//! paragraph gives way (offidia's `moveBlocksToPage`), the title is written only into an empty one, nothing to
//! write writes nothing, and the client's limit on one edit binds, since these are the client's bytes. The id
//! drawn for each block is answered with the edit: the room files a moved block's forward from it.

use erris::prelude::*;
use model::id::PageId;
use model::position::key_between;
use std::collections::HashSet;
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
    Text,
    TextPrelim,
    Transact,
    TransactionMut,
    Update,
};

/// One block to write: its type, depth and text as the editor stores them, and its other fields.
#[derive(Debug, Clone, PartialEq)]
pub struct NewBlock {
    /// The editor's block type (`p`, `h1`, … `page`); the caller has checked it.
    pub kind: String,
    /// The depth, 0 to 8; the caller has checked it.
    pub indent: u8,
    /// The block's shared text as stored: inline HTML, or a code block's escaped text.
    pub html: String,
    /// The other fields (`checked`, `open`, `toggle`, `lang`, `wrap`, `icon`, `color`, `src`, `name`, `size`,
    /// `width`, `align`, `page`, `mview`, `col`, `colw`, …), each at most once; never `pos`, `type`, `indent`,
    /// `html` or `deleted`.
    pub fields: Vec<(String, Field)>,
    /// A `table` block's grid; `None` for every other type: the caller has checked both.
    pub table: Option<NewTable>,
    /// Where the block stood before a move took it (D-022): its page and its id there; `None` for a block written
    /// fresh. The room files a forward from there to the id this edit gives the block.
    pub from: Option<(PageId, String)>,
}

/// A simple table's grid to write (D-031): its columns and rows in order, as the editor shows them.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct NewTable {
    /// The first row is a header.
    pub hrow: bool,
    /// The first column is a header.
    pub hcol: bool,
    /// The columns, left to right.
    pub cols: Vec<NewColumn>,
    /// The rows, top to bottom; the caller has checked each holds one cell per column.
    pub rows: Vec<NewRow>,
}

/// One column: its width in px and its colour, each when set; the caller has checked both.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct NewColumn {
    /// Its width in px, 60 to 1200; `None` is automatic. Stored rounded to a whole px, as the editor stores it.
    pub width: Option<f64>,
    /// Its colour, one of the editor's names.
    pub color: Option<String>,
}

/// One row: its colour, and its cells in the columns' order.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct NewRow {
    /// Its colour, one of the editor's names.
    pub color: Option<String>,
    /// Its cells, one per column, in the columns' order.
    pub cells: Vec<NewCell>,
}

/// One cell: its stored inline HTML and its own colour.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct NewCell {
    /// The cell's text as stored: inline HTML.
    pub html: String,
    /// Its own colour, one of the editor's names.
    pub color: Option<String>,
}

/// A block field's value as the editor stores one; the server crate names no `yrs` type (it holds `yrs` only for
/// its tests).
#[derive(Debug, Clone, PartialEq)]
pub enum Field {
    Text(String),
    Flag(bool),
    Number(f64),
}

/// What to write into a page.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Append {
    /// The title to give the page, written only while its title is empty.
    pub title: Option<String>,
    /// The blocks, in order, written after the page's last block.
    pub blocks: Vec<NewBlock>,
}

/// The root text holding the title: the editor's name (`page.ts`).
const TITLE: &str = "title";
/// The root map of block maps: the editor's name (`page.ts`).
const BLOCKS: &str = "blocks";
/// The mark the editor puts on a block instead of removing it (D-011): the editor's name (`page.ts`).
const DELETED: &str = "deleted";
/// A block map's keys as the editor names them (`page.ts`): its order key, type, depth and shared text.
const POS: &str = "pos";
const TYPE: &str = "type";
const INDENT: &str = "indent";
const HTML: &str = "html";
/// The editor's paragraph type: the block that gives way to moved-in blocks when it stands alone and empty.
const PARAGRAPH: &str = "p";
/// A table block's keys as the editor names them (`table.ts`): its header flags, its column and row maps, and a
/// column's width, an entry's colour, a row's cell texts and cell colours.
const HROW: &str = "hrow";
const HCOL: &str = "hcol";
const COLS: &str = "cols";
const ROWS: &str = "rows";
const WIDTH: &str = "width";
const COLOR: &str = "color";
const CELLS: &str = "cells";
const COLORS: &str = "colors";

/// What an append wrote: the edit, and the id it gave each block.
#[derive(Debug, Clone, PartialEq)]
pub struct AppendEdit {
    /// The edit, one Yjs v1 update.
    pub update: Vec<u8>,
    /// The id given to each of [`Append::blocks`], in their order.
    pub ids: Vec<String>,
}

/// The edit that writes `append` into a document holding `current` (a whole state as a Yjs v1 update), as one
/// Yjs v1 update with the id drawn for each block — `None` when it writes nothing. Refuses a state that does not
/// decode, does not apply, or is left waiting for updates, as `revert_update` does, and a page whose order keys are
/// spent.
pub fn append_update(current: &[u8], append: &Append) -> erris::Result<Option<AppendEdit>> {
    // A fresh random client id: the edit is new content of its own. Byte offsets, as `revert_update` uses.
    let scratch = Doc::with_options(Options { offset_kind: OffsetKind::Bytes, ..Options::default() });
    let state = Update::decode_v1(current).wrap_report(format_args!("the current state does not decode"))?;
    scratch.transact_mut().apply_update(state).wrap_report(format_args!("the current state does not apply"))?;
    // The same refusal as `revert_update`: a half a page writes nonsense over the whole one.
    let waiting = scratch.transact().has_missing_updates();
    if waiting {
        return Err(erris::report!("the current state is left waiting for updates it does not hold"));
    }

    // The roots before any live transaction: `get_or_insert_*` takes its own transaction and deadlocks
    // beside one (as `revert_update` and `seed`'s `page_update` say).
    let title = scratch.get_or_insert_text(TITLE);
    let blocks = scratch.get_or_insert_map(BLOCKS);

    let mut txn = scratch.transact_mut();

    // 1. Every entry of the blocks map read first, before anything is written. The end to write after is the
    // greatest valid pos among them all — deleted blocks included, so a block an undo brings back never
    // lands among the new ones; a pos `key_between` refuses as a bound is no key, and is skipped.
    let seen = seen_blocks(&blocks, &txn);
    let mut prev: Option<String> = None;
    for held in &seen {
        let Some(pos) = held.pos.as_deref() else { continue };
        let drawn = key_between(Some(pos), None);
        if drawn.is_err() {
            continue;
        }
        let beyond = match &prev {
            Some(held) => pos > held.as_str(),
            None => true,
        };
        if beyond {
            prev = held.pos.clone();
        }
    }
    let mut written = false;

    // 2. The title, written only while the page's title is empty: *Turn into page* names the new page, and
    // a titled page keeps its title.
    let wanted = append.title.as_deref().filter(|text| !text.is_empty());
    if let Some(text) = wanted {
        let empty = title.len(&txn) == 0;
        if empty {
            title.push(&mut txn, text);
            written = true;
        }
    }

    // 3. The lone empty paragraph gives way (offidia's `moveBlocksToPage`): marked deleted — never removed (D-011).
    if let Some(held) = giving_way(&seen) {
        held.block.insert(&mut txn, DELETED, true);
        written = true;
    }

    // 4. Each block after the last, with a fresh id: a block keeps no id from the page it came from (a block moved
    // back would meet its own `deleted` entry).
    let ids = write_blocks(&mut txn, &blocks, prev, &append.blocks)?;
    let written = written || !ids.is_empty();

    // 5. Nothing written — no block, no title pushed, nothing marked — writes nothing.
    if !written {
        return Ok(None);
    }
    Ok(Some(AppendEdit { update: txn.encode_update_v1(), ids }))
}

/// Writes `new` into the page's `blocks` map after the order key `prev` (none: from the start), and answers the id
/// drawn for each, in order. Each key is drawn after the previous one's and chained, plus a random tail, so two
/// writers appending at once draw different keys. The fields as the editor and `seed::doc::page_update` write them:
/// `pos`, `type`, `indent` as the integer `Y.Map.set` writes for one, the other fields, and `html` a shared text
/// from birth; a table's grid as [`write_table`] writes it.
pub(crate) fn write_blocks(
    txn: &mut TransactionMut,
    blocks: &MapRef,
    mut prev: Option<String>,
    new: &[NewBlock],
) -> erris::Result<Vec<String>> {
    let mut ids: Vec<String> = Vec::with_capacity(new.len());
    for block in new {
        let base = key_between(prev.as_deref(), None)
            .wrap_report(format_args!("the page's order keys are spent after {prev:?}"))?;
        let pos = base + tail().as_str();
        prev = Some(pos.clone());
        let id = Uuid::new_v4().to_string();
        let entry = blocks.insert(txn, id.as_str(), MapPrelim::default());
        entry.insert(txn, POS, pos.as_str());
        entry.insert(txn, TYPE, block.kind.as_str());
        entry.insert(txn, INDENT, Any::from(i64::from(block.indent)));
        for (key, field) in &block.fields {
            let value = match field {
                Field::Text(text) => Any::from(text.as_str()),
                Field::Flag(flag) => Any::from(*flag),
                Field::Number(number) => Any::from(*number),
            };
            entry.insert(txn, key.as_str(), value);
        }
        entry.insert(txn, HTML, TextPrelim::new(block.html.as_str()));
        if let Some(table) = &block.table {
            write_table(txn, &entry, table)?;
        }
        ids.push(id);
    }
    Ok(ids)
}

/// Writes a table's grid into its fresh block map, in the shape the editor's `writeTable` writes (`table.ts`):
/// `hrow` / `hcol` only when true; `cols` holding, per column, a fresh id → its `pos` and its `width` and `color`
/// when set; `rows` holding, per row, a fresh id → its `pos`, its `color` when set, `cells` (every column's id →
/// the cell's shared text) and `colors` (each coloured cell's column id → its colour; present, possibly empty).
/// The keys of the columns and of the rows are each chained from the first: a new table, nobody else draws in it.
fn write_table(txn: &mut TransactionMut, entry: &MapRef, table: &NewTable) -> erris::Result<()> {
    if table.hrow {
        entry.insert(txn, HROW, true);
    }
    if table.hcol {
        entry.insert(txn, HCOL, true);
    }
    let cols = entry.insert(txn, COLS, MapPrelim::default());
    let rows = entry.insert(txn, ROWS, MapPrelim::default());
    let mut taken: HashSet<String> = HashSet::new();

    let mut prev: Option<String> = None;
    let mut col_ids: Vec<String> = Vec::with_capacity(table.cols.len());
    for column in &table.cols {
        let pos = key_between(prev.as_deref(), None)
            .wrap_report(format_args!("a table's column keys are spent after {prev:?}"))?;
        let id = fresh_table_id(&mut taken);
        let held = cols.insert(txn, id.as_str(), MapPrelim::default());
        held.insert(txn, POS, pos.as_str());
        if let Some(width) = column.width {
            held.insert(txn, WIDTH, Any::from(width.round()));
        }
        if let Some(color) = &column.color {
            held.insert(txn, COLOR, color.as_str());
        }
        prev = Some(pos);
        col_ids.push(id);
    }

    let mut prev: Option<String> = None;
    for row in &table.rows {
        let pos = key_between(prev.as_deref(), None)
            .wrap_report(format_args!("a table's row keys are spent after {prev:?}"))?;
        let id = fresh_table_id(&mut taken);
        let held = rows.insert(txn, id.as_str(), MapPrelim::default());
        held.insert(txn, POS, pos.as_str());
        if let Some(color) = &row.color {
            held.insert(txn, COLOR, color.as_str());
        }
        let cells = held.insert(txn, CELLS, MapPrelim::default());
        let colors = held.insert(txn, COLORS, MapPrelim::default());
        // Every column gets its cell; the caller has checked the row holds one per column, so none reads empty
        // here but a row shorter than its columns would.
        for (index, col) in col_ids.iter().enumerate() {
            let cell = row.cells.get(index);
            let html = cell.map_or("", |cell| cell.html.as_str());
            cells.insert(txn, col.as_str(), TextPrelim::new(html));
            let color = cell.and_then(|cell| cell.color.as_deref());
            if let Some(color) = color {
                colors.insert(txn, col.as_str(), color);
            }
        }
        prev = Some(pos);
    }
    Ok(())
}

/// A table id no row or column of this table holds yet: the editor's `uniqueId` (`table.ts`).
fn fresh_table_id(taken: &mut HashSet<String>) -> String {
    let mut id = table_id();
    while taken.contains(&id) {
        id = table_id();
    }
    taken.insert(id.clone());
    id
}

/// A fresh id for a table's row or column: 10 base62 characters off a fresh uuid's first ten bytes, as the editor
/// draws one (`freshTableId`); unique within its table, which is all the editor asks.
fn table_id() -> String {
    let fresh = Uuid::new_v4();
    fresh
        .as_bytes()
        .iter()
        .take(10)
        .map(|byte| {
            let index = usize::from(*byte) % 62;
            BASE62.get(index).map_or('0', |chosen| char::from(*chosen))
        })
        .collect()
}

/// What one entry of the page's `blocks` map holds, read before anything is written.
pub(crate) struct BlockSeen {
    /// The block map itself, to mark it when it gives way.
    pub(crate) block: MapRef,
    /// Its `pos`, when it holds a string there.
    pos: Option<String>,
    /// Its `deleted` mark: `true` only when it holds `true` there.
    pub(crate) deleted: bool,
    /// Its `type`, when it holds a string there.
    kind: Option<String>,
    /// Its `html` text's string, when `html` is a text.
    html: Option<String>,
}

impl BlockSeen {
    /// Reads one block map's fields through the given transaction.
    pub(crate) fn read(block: &MapRef, txn: &impl ReadTxn) -> Self {
        let pos = string_at(block, txn, POS);
        let kind = string_at(block, txn, TYPE);
        let deleted = matches!(block.get(txn, DELETED), Some(Out::Any(Any::Bool(true))));
        let html = match block.get(txn, HTML) {
            Some(Out::YText(text)) => Some(text.get_string(txn)),
            _ => None,
        };
        Self { block: block.clone(), pos, deleted, kind, html }
    }
}

/// The string a block map holds under `key`, when it holds one.
fn string_at<T: ReadTxn>(block: &MapRef, txn: &T, key: &str) -> Option<String> {
    match block.get(txn, key) {
        Some(Out::Any(Any::String(held))) => Some(held.to_string()),
        _ => None,
    }
}

/// The base62 alphabet order keys are made of, ascending — the editor's `BASE62` (`page.ts`).
const BASE62: &[u8; 62] = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/// Three base62 characters drawn off a fresh uuid's first bytes, the last never `0` — the editor's
/// `randomTail` (`page.ts`): two writers appending at the same place draw different keys and never collide.
fn tail() -> String {
    let fresh = Uuid::new_v4();
    let bytes = fresh.as_bytes();
    let drawn: Vec<usize> = bytes.iter().take(3).map(|byte| usize::from(*byte) % 62).collect();
    let mut out = String::new();
    for (index, value) in drawn.iter().enumerate() {
        // The last character is never `0`: a key may not end in one (the editor's `randomTail`).
        let chosen = if index == 2 && *value == 0 { 1 } else { *value };
        let character = BASE62.get(chosen).map_or('0', |byte| char::from(*byte));
        out.push(character);
    }
    out
}

/// Every block map of a page's `blocks` map, read as [`BlockSeen`] through `txn`; an entry that is no map is passed
/// over.
pub(crate) fn seen_blocks<T: ReadTxn>(blocks: &MapRef, txn: &T) -> Vec<BlockSeen> {
    blocks
        .iter(txn)
        .filter_map(|(_key, value)| {
            match value {
                Out::YMap(block) => Some(BlockSeen::read(&block, txn)),
                _ => None,
            }
        })
        .collect()
}

/// The lone empty paragraph of a page, the block that gives way to blocks written in (offidia's `moveBlocksToPage`):
/// the one live block of a page holding exactly one, when it is a `p` (type `p` or absent) whose text is empty.
pub(crate) fn giving_way(seen: &[BlockSeen]) -> Option<&BlockSeen> {
    let mut live = seen.iter().filter(|held| !held.deleted);
    let first = live.next()?;
    let more = live.next().is_some();
    if more {
        return None;
    }
    let plain = match first.kind.as_deref() {
        Some(kind) => kind == PARAGRAPH,
        None => true,
    };
    let empty = first.html.as_deref().is_some_and(str::is_empty);
    (plain && empty).then_some(first)
}
