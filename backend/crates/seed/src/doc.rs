//! One offidia block, and one page of them, as Titus's editor keeps them: a nested `Map` per block under
//! `blocks`, keyed by offidia's block id so offidia's block links keep pointing at it, carrying the fields
//! `createBlock` copies, the numbers the editor's own bytes make, and a `Text` of `html` — offidia's Korean
//! read through offidia's dictionary, its links answered with the Titus pages they point at.
//!
//! A block whose type Titus has none for, and a sub-page block pointing at a page the seed does not write,
//! are skipped and counted rather than guessed at: what the editor cannot show, the seed does not write.

use crate::dataset::{ASSET, Block, English, translate};
use erris::prelude::*;
use model::id::PageId;
use std::collections::{BTreeMap, HashMap};
use yrs::{Any, Doc, Map, MapPrelim, Text, TextPrelim, Transact};

/// The icon the editor gives a callout that was made without one.
const CALLOUT_DEFAULT_ICON: &str = "💡";

/// The `href="` that opens both link forms, spelled once so the patterns cannot drift apart.
const HREF: &str = "href=\"";

/// The block types Titus's editor knows — `BLOCK_TYPES` of
/// `frontend/src/lib/editor/model/schema.ts`. A block of any other type offidia's demo carries waits for
/// the wave that ports it.
const BLOCK_TYPES: [&str; 18] = [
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
    "table",
    "toc",
    "breadcrumb",
];

/// What a field must be for the document to keep it, as the editor's `createBlock` writes it.
#[derive(Debug, Clone, Copy)]
enum Shape {
    /// A string; an empty one is no value.
    Text,
    /// A number, integer or not.
    Number,
    /// A boolean, and only a set one is written at all.
    Flag,
}

/// The fields the seed copies through: `page.ts`'s `COPY_KEYS` without `pos`, which the seed draws itself,
/// and without `html`, which it translates. Nothing else of an offidia block reaches a Titus document.
const COPY: [(&str, Shape); 17] = [
    ("type", Shape::Text),
    ("indent", Shape::Number),
    ("checked", Shape::Flag),
    ("open", Shape::Flag),
    ("toggle", Shape::Flag),
    ("lang", Shape::Text),
    ("wrap", Shape::Flag),
    ("icon", Shape::Text),
    ("color", Shape::Text),
    ("src", Shape::Text),
    ("name", Shape::Text),
    ("size", Shape::Number),
    ("width", Shape::Number),
    ("align", Shape::Text),
    ("page", Shape::Text),
    ("hrow", Shape::Flag),
    ("hcol", Shape::Flag),
];

/// The editor's colour names, each with its background twin.
const COLOURS: [&str; 18] = [
    "gray",
    "brown",
    "orange",
    "yellow",
    "green",
    "blue",
    "purple",
    "pink",
    "red",
    "gray_bg",
    "brown_bg",
    "orange_bg",
    "yellow_bg",
    "green_bg",
    "blue_bg",
    "purple_bg",
    "pink_bg",
    "red_bg",
];

/// A simple table's grid as the seed writes it: offidia's `rows`, `bg` and `colW`, translated.
#[derive(Debug, Clone, PartialEq)]
pub struct TableOut {
    /// Each column's width in px when offidia set one between 60 and 1200; `None` otherwise.
    pub widths: Vec<Option<f64>>,
    /// Rows in order, each cell's translated HTML and recognised colour.
    pub rows: Vec<Vec<(String, Option<String>)>>,
}

/// One block as the seed writes it: the key its map stands under, the fields to store, and the text of its
/// `html`.
#[derive(Debug)]
pub struct BlockOut {
    /// offidia's block id, kept: the target of offidia's block links.
    pub id: String,
    /// The fields, in the order `createBlock` reaches them.
    pub fields: Vec<(String, Any)>,
    /// The shared text: translated, escaped where the editor escapes it, and its links rewritten.
    pub html: String,
    /// A table block's grid; `None` for every other type.
    pub table: Option<TableOut>,
}

/// Why a block is not written.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Skipped {
    /// Its type is one Titus has no block for; the type is what the count is kept under.
    Kind(String),
    /// A sub-page block whose page the seed does not write.
    SubPage(String),
}

/// What reading one offidia block came to.
#[derive(Debug)]
pub enum Converted {
    /// The block, ready to write.
    Write(BlockOut),
    /// No block, and why.
    Skip(Skipped),
}

/// What a block is read against: offidia's dictionary, offidia's own assets, and the Titus ids of the pages
/// the seed wrote — what `page` fields and links are answered with.
pub struct Reading<'a> {
    /// offidia's English dictionary.
    pub english: &'a English,
    /// The document's own assets, for a picture the dictionary has no English lettering of.
    pub assets: &'a HashMap<String, String>,
    /// offidia's page id to the Titus page the seed wrote for it.
    pub pages: &'a BTreeMap<String, PageId>,
}

impl Reading<'_> {
    /// A block's source: an `asset:` reference answered with the English picture the dictionary carries,
    /// else with the document's own; a plain source as it stands; nothing when neither place holds the
    /// asset — a block of a picture nobody has is no block to show.
    fn source(&self, src: &str) -> Option<String> {
        let Some(id) = src.strip_prefix(ASSET) else {
            return Some(src.to_string());
        };
        let url = self.english.assets.get(id).or_else(|| self.assets.get(id));
        url.map(|url| url.to_string())
    }
}

/// One offidia block, read for the seed.
pub fn convert(block: &Block, reading: &Reading<'_>) -> erris::Result<Converted> {
    let id = text(block, "id").ok_or_report("an offidia block carries no `id`: the seed has no key for it")?;
    let kind = text(block, "type").ok_or_report(format_args!("block `{id}` carries no `type`"))?;
    if !BLOCK_TYPES.contains(&kind) {
        return Ok(Converted::Skip(Skipped::Kind(kind.to_string())));
    }
    // A sub-page block names a page of the document: its offidia id gives way to the Titus id of the page the
    // seed wrote, and a block pointing at a page the seed left out goes the way of the databases.
    let mut subpage: Option<PageId> = None;
    if let Some(target) = text(block, "page") {
        let mapped = reading.pages.get(target).copied();
        let Some(mapped) = mapped else {
            return Ok(Converted::Skip(Skipped::SubPage(target.to_string())));
        };
        subpage = Some(mapped);
    }
    let mut fields: Vec<(String, Any)> = Vec::with_capacity(COPY.len());
    for (key, shape) in COPY {
        let value = match (key, block.get(key)) {
            ("page", _) => subpage.map(|mapped| Any::from(mapped.to_string())),
            // A file's name is lettering, and offidia translates it with the block.
            ("name", Some(value)) => text_of(value).map(|name| Any::from(translate(reading.english, id, name))),
            ("src", Some(value)) => text_of(value).and_then(|src| reading.source(src)).map(Any::from),
            // A picture offidia keeps among its assets is no mark Titus's icon slot can show: no icon, so a
            // callout falls back to its light bulb below.
            ("icon", Some(value)) => text_of(value).filter(|icon| !icon.starts_with(ASSET)).map(Any::from),
            (_, Some(value)) => keep(value, shape),
            (_, None) => None,
        };
        let Some(value) = value else {
            continue;
        };
        fields.push((key.to_string(), value));
    }
    // What `createBlock` does: the light bulb for a callout made without an icon, and no icon for any other
    // type that was not given one.
    let iconless_callout = kind == "callout" && !fields.iter().any(|(key, _)| key == "icon");
    if iconless_callout {
        fields.push(("icon".to_string(), Any::from(CALLOUT_DEFAULT_ICON)));
    }
    let html = block_html(block, reading, kind, id);
    let table = if kind == "table" { Some(table_of(block, reading, id)?) } else { None };
    Ok(Converted::Write(BlockOut { id: id.to_string(), fields, html, table }))
}

/// Read a rectangular table, refusing malformed rows, padding short rows, and translating each cell.
fn table_of(block: &Block, reading: &Reading<'_>, id: &str) -> erris::Result<TableOut> {
    let invalid = || erris::report!("table block `{id}` has invalid `rows`");
    let source = block.get("rows").and_then(serde_json::Value::as_array).ok_or_else(invalid)?;
    let mut parsed = Vec::with_capacity(source.len());
    for row in source {
        let row = row.as_array().ok_or_else(invalid)?;
        let mut cells = Vec::with_capacity(row.len());
        for cell in row {
            cells.push(cell.as_str().ok_or_else(invalid)?);
        }
        parsed.push(cells);
    }
    let count = parsed.iter().map(Vec::len).max().unwrap_or(0).max(1);
    let widths = (0..count)
        .map(|c| {
            block
                .get("colW")
                .and_then(|v| v.as_array())
                .and_then(|v| v.get(c))
                .and_then(|v| v.as_f64())
                .filter(|width| (60.0..=1200.0).contains(width))
        })
        .collect();
    let rows = parsed
        .iter()
        .enumerate()
        .map(|(r, row)| {
            (0..count)
                .map(|c| {
                    let html = rewrite_links(
                        &translate(reading.english, id, row.get(c).copied().unwrap_or("")),
                        reading.pages,
                    );
                    let color = block
                        .get("bg")
                        .and_then(|v| v.as_array())
                        .and_then(|v| v.get(r))
                        .and_then(|v| v.as_array())
                        .and_then(|v| v.get(c))
                        .and_then(|v| v.as_str())
                        .filter(|color| COLOURS.contains(color))
                        .map(str::to_string);
                    (html, color)
                })
                .collect()
        })
        .collect();
    Ok(TableOut { widths, rows })
}

/// The whole page document as one Yjs update, v1 encoding: the root `title` text, the root map `page` with
/// its key `icon` when the page has a mark (and nothing under `page` when it does not), and one nested `Map`
/// per block under `blocks`, each holding its `pos` — the keys chained in order — and its `html` text.
pub fn page_update(title: &str, icon: Option<&str>, blocks: &[BlockOut]) -> erris::Result<Vec<u8>> {
    // The roots are taken before the transaction opens: `Doc::get_or_insert_*` takes its own write
    // transaction and would deadlock beside a live one.
    let doc = Doc::new();
    let title_text = doc.get_or_insert_text("title");
    let page_root = doc.get_or_insert_map("page");
    let blocks_map = doc.get_or_insert_map("blocks");
    let mut txn = doc.transact_mut();
    title_text.push(&mut txn, title);
    if let Some(icon) = icon {
        page_root.insert(&mut txn, "icon", icon);
    }
    let mut prev: Option<String> = None;
    for block in blocks {
        let pos = next_pos(prev.as_deref())?;
        let entry = blocks_map.insert(&mut txn, block.id.as_str(), MapPrelim::default());
        entry.insert(&mut txn, "pos", pos.as_str());
        for (key, value) in &block.fields {
            entry.insert(&mut txn, key.as_str(), value.clone());
        }
        entry.insert(&mut txn, "html", TextPrelim::new(block.html.as_str()));
        if let Some(table) = &block.table {
            let cols = entry.insert(&mut txn, "cols", MapPrelim::default());
            let mut previous = None;
            for (c, width) in table.widths.iter().enumerate() {
                let pos = next_pos(previous.as_deref())?;
                let col = cols.insert(&mut txn, format!("c{c}"), MapPrelim::default());
                col.insert(&mut txn, "pos", pos.as_str());
                if let Some(width) = width {
                    col.insert(&mut txn, "width", Any::from(*width));
                }
                previous = Some(pos);
            }
            let rows = entry.insert(&mut txn, "rows", MapPrelim::default());
            let mut previous = None;
            for (r, cells) in table.rows.iter().enumerate() {
                let pos = next_pos(previous.as_deref())?;
                let row = rows.insert(&mut txn, format!("r{r}"), MapPrelim::default());
                row.insert(&mut txn, "pos", pos.as_str());
                let texts = row.insert(&mut txn, "cells", MapPrelim::default());
                let colors = row.insert(&mut txn, "colors", MapPrelim::default());
                for (c, (html, color)) in cells.iter().enumerate() {
                    let key = format!("c{c}");
                    texts.insert(&mut txn, key.as_str(), TextPrelim::new(html.as_str()));
                    if let Some(color) = color {
                        colors.insert(&mut txn, key.as_str(), color.as_str());
                    }
                }
                previous = Some(pos);
            }
        }
        prev = Some(pos);
    }
    Ok(txn.encode_update_v1())
}

/// offidia's links inside a translated text, answered with the pages the seed wrote: a block link
/// `href="#p/P/b/B"` becomes `href="/p/U#B"`, a page link `href="#p/P"` becomes `href="/p/U"`, and a
/// `data-page` attribute carries the Titus id. Plain replacements over the ids it is given, so a link to a
/// page the seed left out stands exactly as offidia wrote it.
pub fn rewrite_links(html: &str, pages: &BTreeMap<String, PageId>) -> String {
    let mut text = html.to_string();
    for (offidia, id) in pages {
        let block_link = format!("{HREF}#p/{offidia}/b/");
        let anchor = format!("{HREF}/p/{id}#");
        text = text.replace(block_link.as_str(), anchor.as_str());
        let page_link = format!("{HREF}#p/{offidia}\"");
        let here = format!("{HREF}/p/{id}\"");
        text = text.replace(page_link.as_str(), here.as_str());
        let attribute = format!("data-page=\"{offidia}\"");
        let titus = format!("data-page=\"{id}\"");
        text = text.replace(attribute.as_str(), titus.as_str());
    }
    text
}

/// The key the block at `prev`'s place is followed by: the document's order, chained from the first key.
fn next_pos(prev: Option<&str>) -> erris::Result<String> {
    model::position::key_between(prev, None).wrap_report(format_args!("drawing the block order key after {prev:?}"))
}

/// The block's shared text: its inline HTML translated, a code block's plain text translated and escaped the
/// way the editor writes one, and an empty text for a block that carries neither — every block holds its
/// shared text from birth.
fn block_html(block: &Block, reading: &Reading<'_>, kind: &str, id: &str) -> String {
    let html = text(block, "html");
    let plain = text(block, "text");
    let translated = match (kind, html, plain) {
        ("code", _, Some(text)) => text_to_html(&translate(reading.english, id, text)),
        (_, Some(html), _) => translate(reading.english, id, html),
        (_, None, Some(text)) => text_to_html(&translate(reading.english, id, text)),
        (_, None, None) => String::new(),
    };
    rewrite_links(&translated, reading.pages)
}

/// A field of the document, kept the way the editor writes it: a non-empty string, a number, or a flag that
/// is set — `createBlock` stores no flag that is not.
fn keep(value: &serde_json::Value, shape: Shape) -> Option<Any> {
    match shape {
        Shape::Text => text_of(value).map(Any::from),
        Shape::Number => number(value),
        Shape::Flag => value.as_bool().filter(|set| *set).map(Any::from),
    }
}

/// A JSON number as the editor writes one: an integer as yrs's integer number — lib0's tag `125`, the bytes
/// `Y.Map.set` makes in the browser, which Yjs hands back as a plain JS number — and a fractional one as a
/// float. `serde_json` answers an integral literal as an integer and a fractional one as a float only.
fn number(value: &serde_json::Value) -> Option<Any> {
    let integer = value.as_i64().map(Any::from);
    integer.or_else(|| value.as_f64().map(Any::from))
}

/// A field of the block as a string that says something: offidia's fields are absent, not empty, but an
/// empty one carries nothing the editor would show.
fn text<'a>(block: &'a Block, key: &str) -> Option<&'a str> {
    block.get(key).and_then(text_of)
}

/// A JSON value as a non-empty string.
fn text_of(value: &serde_json::Value) -> Option<&str> {
    value.as_str().filter(|text| !text.is_empty())
}

/// The HTML of a plain string, as `sanitize.ts`'s `textToHtml` gives it: the serializer's escapes —
/// `&`, `<`, `>` and U+00A0 — and every newline standing as the break the editor writes for one.
pub(crate) fn text_to_html(text: &str) -> String {
    let mut html = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '&' => html.push_str("&amp;"),
            '<' => html.push_str("&lt;"),
            '>' => html.push_str("&gt;"),
            '\u{00a0}' => html.push_str("&nbsp;"),
            '\n' => html.push_str("<br>"),
            other => html.push(other),
        }
    }
    html
}
