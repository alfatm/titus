//! What one block of a page says, as a reader sees it: the editor's own reading of the stored document,
//! ported from `frontend/src/lib/editor/model` (`sanitize.ts`, `caret-map.ts`, `page.ts`).
//!
//! A page's text lives only in its document — a history of Yjs updates — so the index reads that history the
//! same way the editor does: the `blocks` map, each block read through its type, hidden text left out. What
//! the editor shows, this says; what it hides, this never indexes.
//!
//! A row of a database (D-052) says the text of its values too, read from its `values` map, and the names of its files
//! (D-059): search finds a row by them. They are no block: nothing names a member in them or ticks them, and nothing
//! jumps to them; the one link they hold is an uploaded file a files value names ([`crate::links`]).

use erris::prelude::*;
use model::values::{FileRef, Value};
use yrs::updates::decoder::Decode;
use yrs::{Any, Doc, GetString, Map, MapRef, Out, ReadTxn, Transact, Update};

/// The longest text of one block the index keeps, in characters.
pub const BODY_MAX_CHARS: usize = 20_000;

/// The id the text of a row's values stands under in the index: no block can have it, since a block's id holds no
/// `=` (`model::link::is_block_id`).
pub const VALUES_ID: &str = "=values";

/// One block's text as the index keeps it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BlockText {
    /// The block's key in the page's `blocks` map: what the editor jumps to.
    pub id: String,
    /// The block's `pos` field, `""` when it holds none.
    pub pos: String,
    /// The plain text: see `blocks`.
    pub body: String,
}

/// The block types the editor knows — `BLOCK_TYPES` of `schema.ts`. A type outside these reads as a
/// paragraph, as the editor's `isRich` reads it.
const KNOWN_TYPES: [&str; 25] = [
    "p",
    "h1",
    "h2",
    "h3",
    "bullet",
    "number",
    "todo",
    "toggle",
    "quote",
    "callout",
    "code",
    "divider",
    "image",
    "file",
    "page",
    "database",
    "table",
    "toc",
    "breadcrumb",
    "equation",
    "video",
    "audio",
    "pdf",
    "bookmark",
    "embed",
];

/// The types whose kept `html` shows text to a reader: the rich types of `TEXT_TYPES`, `code` and `equation`, whose
/// tagless HTML with `<br>` is text too, and `image`, whose kept `html` is its caption (D-026). `divider`,
/// `page`, `database`, `toc` and `breadcrumb` keep an `html` out of sight (D-011); the types of [`CARD_TYPES`] show
/// fields of their own beside the caption their `html` holds.
pub(crate) const TEXT_TYPES: [&str; 13] =
    ["p", "h1", "h2", "h3", "bullet", "number", "todo", "toggle", "quote", "callout", "code", "equation", "image"];

/// The types drawn as a card whose `html` is a caption shown beside fields of their own: a file and the media a file
/// is (`name`), a bookmark (`name`, `desc`, `src`) and an embed (`src`).
pub(crate) const CARD_TYPES: [&str; 6] = ["file", "video", "audio", "pdf", "bookmark", "embed"];

/// The fields a card shows before its caption, in the order a reader meets them: [`CARD_TYPES`]' own.
fn card_fields(kind: &str) -> &'static [&'static str] {
    match kind {
        "file" | "video" | "audio" | "pdf" => &["name"],
        "bookmark" => &["name", "desc", "src"],
        "embed" => &["src"],
        _other => &[],
    }
}

/// The plain text of the editor's inline HTML: the editor's `htmlToText`, ported.
///
/// Tags drop out; `<br>` — and only a real `<br>`: the name, then whitespace, `/` or `>` — becomes a line
/// break. A tag runs to the first `>` outside quotes, so a `>` inside an attribute value does not end it, and
/// an unclosed tag runs to the end of the string. Entities decode within a text run only: an entity a tag
/// splits (`&am<b></b>p;`) is no entity, as the browser reads it.
pub fn html_to_text(html: &str) -> String {
    let mut out = String::with_capacity(html.len());
    let mut rest = html;
    while !rest.is_empty() {
        let opens_tag = rest.get(..1) == Some("<");
        if opens_tag {
            let end = model::link::tag_end(rest);
            let parts = rest.split_at_checked(end);
            let (tag, tail) = match parts {
                Some(pair) => pair,
                None => (rest, ""),
            };
            if model::inline::is_break_tag(tag) {
                out.push('\n');
            }
            rest = tail;
        } else {
            let bytes = rest.as_bytes();
            let mut run = 0;
            while run < bytes.len() && bytes.get(run) != Some(&b'<') {
                run = run.saturating_add(1);
            }
            let parts = rest.split_at_checked(run);
            let (text, tail) = match parts {
                Some(pair) => pair,
                None => (rest, ""),
            };
            decode_entities(text, &mut out);
            rest = tail;
        }
    }
    out
}

/// `run` pushed onto `out` with its character references decoded — the editor's `decodeEntities`
/// (`sanitize.ts`), whose window the caret map reads in too.
fn decode_entities(run: &str, out: &mut String) {
    let bytes = run.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        let at_amp = bytes.get(i) == Some(&b'&');
        if !at_amp {
            let mut j = i;
            while bytes.get(j).is_some_and(|c| *c != b'&') {
                j = j.saturating_add(1);
            }
            let plain = run.get(i..j);
            if let Some(text) = plain {
                out.push_str(text);
            }
            i = j;
            continue;
        }
        let entity = model::inline::entity_at(run, i);
        match entity {
            Some((decoded, consumed)) => {
                out.push_str(&decoded);
                i = i.saturating_add(consumed);
            }
            None => {
                out.push('&');
                i = i.saturating_add(1);
            }
        }
    }
}

/// The page's document: `updates` applied in order to an empty document.
///
/// This reads a page the way opening its room does, and refuses the same ways: an update that does not
/// decode or does not apply fails the whole read, and so does a document left waiting for updates the
/// journal does not hold — half a page is never an answer.
pub fn document(updates: &[Vec<u8>]) -> erris::Result<Doc> {
    let doc = Doc::new();
    // A transaction per stored update, as each was applied live: see `collab::state_at` for why.
    for (number, update) in updates.iter().enumerate() {
        let decoded = Update::decode_v1(update).wrap_report(format_args!("stored update #{number} does not decode"));
        let decoded = match decoded {
            Ok(decoded) => decoded,
            Err(report) => return Err(report),
        };
        let applied = doc
            .transact_mut()
            .apply_update(decoded)
            .wrap_report(format_args!("stored update #{number} does not apply"));
        let failed = applied.err();
        if let Some(report) = failed {
            return Err(report);
        }
    }
    let pending = doc.transact().has_missing_updates();
    if pending {
        return Err(erris::report!(
            "the stored updates leave the document waiting for updates the journal does not hold"
        ));
    }
    Ok(doc)
}

/// The text of every live block, sorted by `(pos, id)` — the page's own order — with an empty body for one that
/// shows no text: the index must tell a block that stands from one that is gone (D-034); an empty body is never a
/// hit.
///
/// A block is what the editor's `view` shows: the plain text of its `html` for the types that show text —
/// an `image`'s `html` is its caption (D-026) —, a card's fields and then its caption ([`card_text`]), a table's
/// live cells, row by row, as one text (D-031), nothing for a type that hides its text; a deleted block, and a root
/// entry that is no map, are no block at all. Control characters read as spaces (a `<br>`'s line break among them), the
/// result is trimmed, and a block longer than [`BODY_MAX_CHARS`] keeps its first that many characters.
pub fn blocks(doc: &Doc) -> Vec<BlockText> {
    // The root is taken before the transaction opens: `get_or_insert_map` takes a write transaction of its
    // own and would deadlock beside a live one.
    let root = doc.get_or_insert_map("blocks");
    let txn = doc.transact();
    let mut found: Vec<BlockText> = Vec::new();
    for (key, value) in root.iter(&txn) {
        let Out::YMap(map) = value else {
            continue;
        };
        if !is_live(&map, &txn) {
            continue;
        }
        let kind = block_kind(&map, &txn);
        let shows_html = TEXT_TYPES.contains(&kind.as_str());
        let shows_card = CARD_TYPES.contains(&kind.as_str());
        let shows_table = kind == "table";
        let raw = if shows_table {
            table_text(&map, &txn)
        } else if shows_card {
            card_text(&map, &kind, &txn)
        } else if shows_html {
            // A text block's, and an image's caption (D-026): read from the same kept `html`.
            match map.get(&txn, "html") {
                Some(Out::YText(text)) => html_to_text(text.get_string(&txn).as_str()),
                _other => String::new(),
            }
        } else {
            // `divider`, `page` and `database`: their kept `html` is text out of sight (D-011).
            String::new()
        };
        let cleaned: String = raw.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
        let trimmed = cleaned.trim();
        let body: String = trimmed.chars().take(BODY_MAX_CHARS).collect();
        let pos = match map.get(&txn, "pos") {
            Some(Out::Any(Any::String(pos))) => pos.to_string(),
            _other => String::new(),
        };
        found.push(BlockText { id: key.to_string(), pos, body });
    }
    found.sort_by(|a, b| (&a.pos, &a.id).cmp(&(&b.pos, &b.id)));
    found
}

/// The text of a row's values (D-052) as one entry of the index under [`VALUES_ID`], first in the page: every value of
/// the text kind (`{"text": …}`, nothing beside it), and the names of the files of every files value (D-059) joined by
/// `, `, in the order of its property's id, its control characters read as spaces, trimmed, those left empty dropped,
/// joined by line breaks, and cut as a block's body. `None` when the document holds no such value, or no `values` map:
/// a page that is no row has no such entry. The map is read, never created.
pub fn values(doc: &Doc) -> Option<BlockText> {
    let txn = doc.transact();
    let root = txn.get_map("values")?;
    let mut texts: Vec<(String, String)> = Vec::new();
    for (key, files) in files_of(&txn) {
        let names: Vec<String> = files.into_iter().map(|file| file.name).collect();
        texts.push((key, names.join(", ")));
    }
    for (key, value) in root.iter(&txn) {
        let Out::Any(Any::Map(fields)) = value else {
            continue;
        };
        let Some(Any::String(text)) = fields.get("text") else {
            continue;
        };
        if fields.len() != 1 {
            continue;
        }
        let cleaned: String = text.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
        let trimmed = cleaned.trim();
        if !trimmed.is_empty() {
            texts.push((key.to_owned(), trimmed.to_owned()));
        }
    }
    if texts.is_empty() {
        return None;
    }
    texts.sort();
    let joined = texts.into_iter().map(|(_key, text)| text).collect::<Vec<_>>().join("\n");
    let body: String = joined.chars().take(BODY_MAX_CHARS).collect();
    Some(BlockText { id: VALUES_ID.to_owned(), pos: String::new(), body })
}

/// The files values (D-059) of a row's `values` map, by property id, as `model::values` reads them: a value it would
/// not read, as the server's copy would not hold it, gives nothing. None without the map, which is read, never created.
pub(crate) fn files_of<T: ReadTxn>(txn: &T) -> Vec<(String, Vec<FileRef>)> {
    let Some(root) = txn.get_map("values") else {
        return Vec::new();
    };
    let mut found = Vec::new();
    for (key, value) in root.iter(txn) {
        let Out::Any(any @ Any::Map(_)) = value else {
            continue;
        };
        let mut spelt = String::new();
        any.to_json(&mut spelt);
        let read = model::values::read_spelt(key, &spelt);
        if let Some(Value::Files(files)) = read {
            found.push((key.to_owned(), files));
        }
    }
    found
}

/// A card's text: the fields [`card_fields`] names for `kind`, then its caption's text (D-026); the parts that are
/// strings and read non-empty, joined by one space. A field of another value reads as nothing.
fn card_text<T: ReadTxn>(map: &MapRef, kind: &str, txn: &T) -> String {
    let mut parts: Vec<String> = Vec::new();
    for field in card_fields(kind) {
        if let Some(Out::Any(Any::String(held))) = map.get(txn, field) {
            parts.push(held.to_string());
        }
    }
    if let Some(Out::YText(text)) = map.get(txn, "html") {
        parts.push(html_to_text(text.get_string(txn).as_str()));
    }
    parts.retain(|part| !part.is_empty());
    parts.join(" ")
}

/// Whether the block, row or column `map` stands: its `deleted` is not `true`, as the editor's `remove` marks it.
pub(crate) fn is_live<T: ReadTxn>(map: &MapRef, txn: &T) -> bool {
    let deleted = map.get(txn, "deleted");
    !matches!(deleted, Some(Out::Any(Any::Bool(true))))
}

/// The block's type as the editor reads it: one of [`KNOWN_TYPES`], and `p` for an unknown one or none.
pub(crate) fn block_kind<T: ReadTxn>(map: &MapRef, txn: &T) -> String {
    match map.get(txn, "type") {
        Some(Out::Any(Any::String(name))) if KNOWN_TYPES.contains(&name.as_ref()) => name.to_string(),
        _other => "p".to_owned(),
    }
}

/// A simple table's text as one block's (D-031): its live rows in `(pos, id)` order, in each its live columns'
/// cells in `(pos, id)` order, each cell's `html` read through [`html_to_text`]; the cells that read non-empty,
/// joined by one space. A missing cell, a cell that is not a text, and a `cols` or `rows` that is not a map read as
/// nothing.
fn table_text<T: ReadTxn>(table: &MapRef, txn: &T) -> String {
    let cols = match table.get(txn, "cols") {
        Some(Out::YMap(cols)) => live_in_order(&cols, txn),
        _ => return String::new(),
    };
    let rows = match table.get(txn, "rows") {
        Some(Out::YMap(rows)) => live_in_order(&rows, txn),
        _ => return String::new(),
    };
    let mut parts = Vec::new();
    for (_, row) in rows {
        let cells = match row.get(txn, "cells") {
            Some(Out::YMap(cells)) => cells,
            _ => continue,
        };
        for (id, _) in &cols {
            if let Some(Out::YText(text)) = cells.get(txn, id.as_str()) {
                let plain = html_to_text(&text.get_string(txn));
                if !plain.is_empty() {
                    parts.push(plain);
                }
            }
        }
    }
    parts.join(" ")
}

/// The live entries of a table's `cols` or `rows` map, as `(id, map)` in `(pos, id)` order: entries that are maps and
/// whose `deleted` is not `true`; a `pos` that is not a string reads as `""`.
pub(crate) fn live_in_order<T: ReadTxn>(entries: &MapRef, txn: &T) -> Vec<(String, MapRef)> {
    let mut found = Vec::new();
    for (id, value) in entries.iter(txn) {
        let Out::YMap(map) = value else { continue };
        if !is_live(&map, txn) {
            continue;
        }
        let pos = match map.get(txn, "pos") {
            Some(Out::Any(Any::String(pos))) => pos.to_string(),
            _ => String::new(),
        };
        found.push((pos, id.to_string(), map));
    }
    found.sort_by(|a, b| (&a.0, &a.1).cmp(&(&b.0, &b.1)));
    found.into_iter().map(|(_, id, map)| (id, map)).collect()
}
