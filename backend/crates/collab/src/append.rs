//! The edit that writes blocks at the end of a page: the blocks a member moves into the page (*Move to*,
//! *Turn into page*), written there by the page's room as one edit by that member (D-008, D-009). Each block
//! lands after the greatest valid order key the page holds — deleted blocks included, so a block an undo
//! brings back never lands among the new ones — keyed after its neighbour plus a random tail, chained, so two
//! writers appending at once draw different keys; fresh ids, and `pos`, `type`, `indent` and `html` as the
//! editor and the seed write them. The lone empty paragraph gives way (offidia's `moveBlocksToPage`), the
//! title is written only into an empty one, nothing to write writes nothing, and the client's limit on one
//! edit binds, since these are the client's bytes.

use erris::prelude::*;
use model::position::key_between;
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
    /// `width`, `align`, `page`), each at most once; never `pos`, `type`, `indent`, `html` or `deleted`.
    pub fields: Vec<(String, Field)>,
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

/// The edit that writes `append` into a document holding `current` (a whole state as a Yjs v1 update), as one
/// Yjs v1 update — `None` when it writes nothing. Refuses a state that does not decode, does not apply, or is left
/// waiting for updates, as `revert_update` does, and a page whose order keys are spent.
pub fn append_update(current: &[u8], append: &Append) -> erris::Result<Option<Vec<u8>>> {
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
    let seen: Vec<BlockSeen> = blocks
        .iter(&txn)
        .filter_map(|(_key, value)| {
            match value {
                Out::YMap(block) => Some(BlockSeen::read(&block, &txn)),
                _ => None,
            }
        })
        .collect();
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

    // 3. The lone empty paragraph gives way (offidia's `moveBlocksToPage`): a page holding exactly one live
    // block, a `p` (type `p` or absent) whose text is empty, is marked deleted — never removed (D-011).
    let live: Vec<&BlockSeen> = seen.iter().filter(|held| !held.deleted).collect();
    if live.len() == 1
        && let Some(held) = live.first()
    {
        let kind = held.kind.as_deref();
        let plain = match kind {
            Some(kind) => kind == PARAGRAPH,
            None => true,
        };
        let empty = match &held.html {
            Some(text) => text.is_empty(),
            None => false,
        };
        if plain && empty {
            held.block.insert(&mut txn, DELETED, true);
            written = true;
        }
    }

    // 4. Each block after the last: its key drawn after the previous one's and chained, plus a random tail,
    // so two writers appending at once draw different keys; a fresh id, for a block keeps no id from the page
    // it came from (a block moved back would meet its own `deleted` entry). The fields as the editor and
    // `seed::doc::page_update` write them: `pos`, `type`, `indent` as the integer `Y.Map.set` writes for one,
    // the other fields, and `html` a shared text from birth.
    for block in &append.blocks {
        let base = key_between(prev.as_deref(), None)
            .wrap_report(format_args!("the page's order keys are spent after {prev:?}"))?;
        let pos = base + tail().as_str();
        prev = Some(pos.clone());
        let id = Uuid::new_v4().to_string();
        let entry = blocks.insert(&mut txn, id.as_str(), MapPrelim::default());
        entry.insert(&mut txn, POS, pos.as_str());
        entry.insert(&mut txn, TYPE, block.kind.as_str());
        entry.insert(&mut txn, INDENT, Any::from(i64::from(block.indent)));
        for (key, field) in &block.fields {
            let value = match field {
                Field::Text(text) => Any::from(text.as_str()),
                Field::Flag(flag) => Any::from(*flag),
                Field::Number(number) => Any::from(*number),
            };
            entry.insert(&mut txn, key.as_str(), value);
        }
        entry.insert(&mut txn, HTML, TextPrelim::new(block.html.as_str()));
        written = true;
    }

    // 5. Nothing written — no block, no title pushed, nothing marked — writes nothing.
    if !written {
        return Ok(None);
    }
    Ok(Some(txn.encode_update_v1()))
}

/// What one entry of the page's `blocks` map holds, read before anything is written.
struct BlockSeen {
    /// The block map itself, to mark it when it gives way.
    block: MapRef,
    /// Its `pos`, when it holds a string there.
    pos: Option<String>,
    /// Its `deleted` mark: `true` only when it holds `true` there.
    deleted: bool,
    /// Its `type`, when it holds a string there.
    kind: Option<String>,
    /// Its `html` text's string, when `html` is a text.
    html: Option<String>,
}

impl BlockSeen {
    /// Reads one block map's fields through the given transaction.
    fn read(block: &MapRef, txn: &impl ReadTxn) -> Self {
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
