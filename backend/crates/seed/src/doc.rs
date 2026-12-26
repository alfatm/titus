//! One offidia block, and one page of them, as Titus's editor keeps them: a nested `Map` per block under
//! `blocks`, keyed by offidia's block id so offidia's block links keep pointing at it, carrying the fields
//! `createBlock` copies, the numbers the editor's own bytes make, and a `Text` of `html` — offidia's Korean
//! read through offidia's dictionary, its links answered with the Titus pages they point at.
//!
//! A block whose type Titus has none for, and a sub-page block pointing at a page the seed does not write,
//! are skipped and counted rather than guessed at: what the editor cannot show, the seed does not write.

use crate::database::{self, DatabaseOut};
use crate::dataset::{ASSET, Block, English, OffidiaPage, translate};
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
const BLOCK_TYPES: [&str; 25] = [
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

/// The types whose text is offidia's `caption`, and whose `asset:` source is offidia's own file, left out: the
/// media, a bookmark and an embed.
const CAPTIONED: [&str; 5] = ["video", "audio", "pdf", "bookmark", "embed"];

/// The types whose `src` and `name` offidia calls `url` and `title`.
const ADDRESSED: [&str; 2] = ["bookmark", "embed"];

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
/// and without `html`, which it translates, `thumb`, which only ever names a file of offidia's, and `set`, which is no
/// field of offidia's: a database block holding views of its own is a place, named by the block's id. Nothing else
/// of an offidia block reaches a Titus document.
const COPY: [(&str, Shape); 22] = [
    ("type", Shape::Text),
    ("indent", Shape::Number),
    ("checked", Shape::Flag),
    ("open", Shape::Flag),
    ("toggle", Shape::Flag),
    ("lang", Shape::Text),
    ("wrap", Shape::Flag),
    ("mview", Shape::Text),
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
    ("height", Shape::Number),
    ("desc", Shape::Text),
    ("col", Shape::Text),
    ("colw", Shape::Number),
];

/// The smallest and largest share of the width a column takes: the editor's `SHARE_MIN` and `SHARE_MAX` (`columns.ts`).
const SHARE_MIN: f64 = 0.1;
const SHARE_MAX: f64 = 10.0;

/// What a row's and a column's name in `col` begin with: a row is `r` and its place in the page, a column `c` and
/// its number in its row, both within the editor's 16 characters.
const ROW_PREFIX: &str = "r";
const COLUMN_PREFIX: &str = "c";

/// One `columns` block the walk of [`unfold_columns`] stands inside.
struct OpenRow {
    /// Its depth in offidia's page.
    depth: usize,
    /// Its depth once the rows around it are unfolded: what its content's depth never goes under.
    floor: usize,
    /// Its name in `col`: `r` and its place in the page.
    name: String,
    /// The `column` blocks met in it so far.
    columns: usize,
    /// The column met last, and its share when it is one the editor keeps and not 1.
    current: Option<(String, Option<f64>)>,
}

/// offidia's rows of columns as Titus keeps them (D-049): a `columns` block and its `column` blocks are not written;
/// every block inside them comes up by two levels a row; and a block reaching the page's top inside a row at the
/// page's top says which column it stands in (`col`, its row's and its column's names) and the column's share
/// (`colw`, offidia's `w`, kept only from 0.1 to 10 and not 1, rounded to a thousandth). A row deeper than the page's
/// top, or inside a column, is written one block after another, inside the block or the column it stands in. Any `col`
/// or `colw` a block of offidia's carries of its own goes. A `column` block outside a row stands as it is, for
/// [`convert`] to skip and count.
pub fn unfold_columns(blocks: &[Block]) -> Vec<Block> {
    let mut out: Vec<Block> = Vec::with_capacity(blocks.len());
    let mut rows: Vec<OpenRow> = Vec::new();
    for (place, block) in blocks.iter().enumerate() {
        let depth = block
            .get("indent")
            .and_then(serde_json::Value::as_u64)
            .and_then(|depth| usize::try_from(depth).ok())
            .unwrap_or(0);
        while rows.last().is_some_and(|row| row.depth >= depth) {
            rows.pop();
        }
        let kind = text(block, "type");
        let unfolded = depth.saturating_sub(rows.len().saturating_mul(2));
        let floor = rows.last().map_or(0, |row| row.floor);
        if kind == Some("columns") {
            let name = format!("{ROW_PREFIX}{place}");
            rows.push(OpenRow { depth, floor: unfolded.max(floor), name, columns: 0, current: None });
            continue;
        }
        let innermost = rows.len();
        let marks_column =
            kind == Some("column") && rows.last().is_some_and(|row| row.depth.saturating_add(1) == depth);
        if marks_column {
            // only the columns of one row at the page's top are columns; a deeper row's are read through
            let top = innermost == 1 && rows.first().is_some_and(|row| row.floor == 0);
            if let (true, Some(row)) = (top, rows.first_mut()) {
                row.columns = row.columns.saturating_add(1);
                row.current = Some((format!("{COLUMN_PREFIX}{}", row.columns), share_of(block)));
            }
            continue;
        }
        let mut copy = block.clone();
        copy.remove("col");
        copy.remove("colw");
        let held = unfolded.max(floor);
        if !rows.is_empty() {
            copy.insert("indent".to_string(), serde_json::Value::from(held));
        }
        let column = rows.first().filter(|row| row.floor == 0).and_then(|row| row.current.as_ref().map(|c| (row, c)));
        if let (0, Some((row, (key, share)))) = (held, column) {
            copy.insert("col".to_string(), serde_json::Value::from(format!("{}/{key}", row.name)));
            if let Some(share) = share {
                copy.insert("colw".to_string(), serde_json::Value::from(*share));
            }
        }
        out.push(copy);
    }
    out
}

/// A `column` block's share of the width as the editor keeps one: offidia's `w` from 0.1 to 10, rounded to a
/// thousandth; none for 1, which is what no share reads as, and for anything else.
fn share_of(column: &Block) -> Option<f64> {
    let share = column.get("w").and_then(serde_json::Value::as_f64)?;
    let rounded = (share * 1000.0).round() / 1000.0;
    let kept = rounded.is_finite() && (SHARE_MIN..=SHARE_MAX).contains(&rounded) && rounded != 1.0;
    kept.then_some(rounded)
}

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
    pub fn source(&self, src: &str) -> Option<String> {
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
    // seed wrote, as a database block names its database; one naming a page the run did not make is no block to show.
    let mut subpage: Option<PageId> = None;
    let target = if kind == "database" { text(block, "db") } else { text(block, "page") };
    if let Some(target) = target {
        let mapped = reading.pages.get(target).copied();
        let Some(mapped) = mapped else {
            return Ok(Converted::Skip(Skipped::SubPage(target.to_string())));
        };
        subpage = Some(mapped);
    }
    let captioned = CAPTIONED.contains(&kind);
    let addressed = ADDRESSED.contains(&kind);
    let mut fields: Vec<(String, Any)> = Vec::with_capacity(COPY.len());
    for (key, shape) in COPY {
        // A bookmark's and an embed's address and title stand under offidia's own names.
        let source_key = match key {
            "src" if addressed => "url",
            "name" if addressed => "title",
            other => other,
        };
        let value = match (key, block.get(source_key)) {
            ("page", _) => subpage.map(|mapped| Any::from(mapped.to_string())),
            // A file's name and a bookmark's description are lettering, and offidia translates them with the block.
            ("name" | "desc", Some(value)) => {
                text_of(value).map(|name| Any::from(translate(reading.english, id, name)))
            }
            // A medium's file of offidia's own is none Titus has uploaded: the block stands without it.
            ("src", Some(value)) if captioned => text_of(value).filter(|src| !src.starts_with(ASSET)).map(Any::from),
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
    if kind == "database" && block.contains_key("views") {
        fields.push(("set".to_string(), Any::from(id)));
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
                    let html = inline_dates(&rewrite_links(
                        &translate(reading.english, id, row.get(c).copied().unwrap_or("")),
                        reading.pages,
                    ));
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

/// How offidia draws the page, as the page's own fields Titus keeps under `page` (D-039): `font` when it is `serif`
/// or `mono`, `smallText` and `fullWidth` when set, a `cover` that is one of offidia's presets with its `coverPos`.
/// A cover that is a picture names a file of offidia's and is left out with its place; `locked` stays behind, as a
/// lock against accidents is no part of a demo. The tags it wears go as Titus keeps them (D-047): one `tag:<key>` a tag
/// holding its clean name, the first of a key in offidia's order, at most fifty; a name that is no string goes.
pub fn page_look(page: &OffidiaPage) -> Vec<(String, Any)> {
    let mut look: Vec<(String, Any)> = Vec::new();
    let font = page.font.as_ref().and_then(serde_json::Value::as_str).filter(|font| ["serif", "mono"].contains(font));
    if let Some(font) = font {
        look.push(("font".to_string(), Any::from(font)));
    }
    for (key, value) in [("smallText", &page.small_text), ("fullWidth", &page.full_width)] {
        let set = value.as_ref().and_then(serde_json::Value::as_bool) == Some(true);
        if set {
            look.push((key.to_string(), Any::from(true)));
        }
    }
    let cover = page.cover.as_ref().and_then(serde_json::Value::as_str).filter(|cover| cover.starts_with("preset:"));
    if let Some(cover) = cover {
        look.push(("cover".to_string(), Any::from(cover)));
        let place = page.cover_pos.as_ref().and_then(number);
        if let Some(place) = place {
            look.push(("coverPos".to_string(), place));
        }
    }
    let names = page.tags.as_ref().and_then(serde_json::Value::as_array).map(Vec::as_slice).unwrap_or_default();
    let mut keys: Vec<String> = Vec::new();
    for name in names.iter().filter_map(serde_json::Value::as_str) {
        let name = model::tag::clean(name);
        let key = name.to_lowercase();
        let fresh = !key.is_empty() && !keys.contains(&key) && keys.len() < model::tag::TAGS_PER_PAGE;
        if fresh {
            look.push((format!("{}{key}", model::tag::KEY_PREFIX), Any::from(name)));
            keys.push(key);
        }
    }
    look
}

/// What a page's document holds of databases (D-052): a database's properties and views, a row's values by property id.
#[derive(Debug, Default)]
pub struct Records {
    pub database: Option<DatabaseOut>,
    pub values: Vec<(String, serde_json::Value)>,
}

/// The whole page document as one Yjs update, v1 encoding: the root `title` text, the root map `page` with
/// its key `icon` when the page has a mark and the fields of its `look` (and nothing under `page` when it has
/// neither), and one nested `Map` per block under `blocks`, each holding its `pos` — the keys chained in order — and
/// its `html` text; for a database its `records`' properties, views, automations and sections, and the switches of
/// the layout of its rows' pages under `page`; for a row its values.
pub fn page_update(
    title: &str,
    icon: Option<&str>,
    look: &[(String, Any)],
    blocks: &[BlockOut],
    records: &Records,
) -> erris::Result<Vec<u8>> {
    // The roots are taken before the transaction opens: `Doc::get_or_insert_*` takes its own write
    // transaction and would deadlock beside a live one.
    let doc = Doc::new();
    let title_text = doc.get_or_insert_text("title");
    let page_root = doc.get_or_insert_map("page");
    let blocks_map = doc.get_or_insert_map("blocks");
    let props = doc.get_or_insert_map("props");
    let views = doc.get_or_insert_map("views");
    let values = doc.get_or_insert_map("values");
    let automations = doc.get_or_insert_map("automations");
    let sections = doc.get_or_insert_map("sections");
    let mut txn = doc.transact_mut();
    if let Some(database) = &records.database {
        database::write_entries(&mut txn, &props, &database.props);
        database::write_entries(&mut txn, &views, &database.views);
        database::write_entries(&mut txn, &automations, &database.automations);
        database::write_entries(&mut txn, &sections, &database.sections);
        for (key, value) in &database.page {
            page_root.insert(&mut txn, *key, value.clone());
        }
    }
    for (property, value) in &records.values {
        values.insert(&mut txn, property.as_str(), database::any_of(value));
    }
    title_text.push(&mut txn, title);
    if let Some(icon) = icon {
        page_root.insert(&mut txn, "icon", icon);
    }
    for (key, value) in look {
        page_root.insert(&mut txn, key.as_str(), value.clone());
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
    // An equation's TeX is its text, as a code block's is, and no lettering to translate.
    if kind == "equation" {
        return text(block, "tex").map(text_to_html).unwrap_or_default();
    }
    let html = if CAPTIONED.contains(&kind) { text(block, "caption") } else { text(block, "html") };
    let plain = text(block, "text");
    let translated = match (kind, html, plain) {
        ("code", _, Some(text)) => text_to_html(&translate(reading.english, id, text)),
        (_, Some(html), _) => translate(reading.english, id, html),
        (_, None, Some(text)) => text_to_html(&translate(reading.english, id, text)),
        (_, None, None) => String::new(),
    };
    inline_dates(&inline_formulas(&rewrite_links(&translated, reading.pages)))
}

/// offidia's dates, `<time data-date="D">drawn</time>`, as Titus stores one (D-044): `<span data-date="D">D</span>`,
/// the date its own text with its `T` as a space, whatever offidia drew gone. Its reminder (`data-remind`) goes: it
/// names nobody to remind. A `<time>` whose date Titus would not read as one leaves its text alone; one whose closing
/// tag never comes stands as it is.
pub(crate) fn inline_dates(html: &str) -> String {
    const OPEN: &str = "<time";
    const CLOSE: &str = "</time>";
    let mut out = String::with_capacity(html.len());
    let mut rest = html;
    while let Some(at) = rest.find(OPEN) {
        let (before, from) = rest.split_at(at);
        out.push_str(before);
        let tag_len = model::link::tag_end(from);
        let tag = from.get(..tag_len).unwrap_or(from);
        let named =
            tag.get(OPEN.len()..).and_then(|tail| tail.chars().next()).is_some_and(|c| c.is_whitespace() || c == '>');
        let after_tag = from.get(tag_len..).unwrap_or_default();
        let close = after_tag.find(CLOSE);
        let (Some(close), true) = (close, named) else {
            out.push_str(tag);
            rest = after_tag;
            continue;
        };
        let stored = model::link::attribute(tag, "data-date")
            .map(|date| format!("<span data-date=\"{date}\">{}</span>", date.replace('T', " ")))
            .filter(|stored| !model::inline::dates_of(stored).is_empty());
        match stored {
            Some(stored) => out.push_str(&stored),
            None => out.push_str(after_tag.get(..close).unwrap_or_default()),
        }
        rest = after_tag.get(close.saturating_add(CLOSE.len())..).unwrap_or_default();
    }
    out.push_str(rest);
    out
}

/// offidia's inline formulas, `<span data-tex="X">…</span>`, as Titus stores one: `<span data-tex="">X</span>`, the
/// TeX the span's text, escaped as text, and whatever offidia drew inside it gone. A span with no `data-tex`, or one
/// whose closing tag never comes, stands as it is.
pub(crate) fn inline_formulas(html: &str) -> String {
    const OPEN: &str = "<span";
    const CLOSE: &str = "</span>";
    let mut out = String::with_capacity(html.len());
    let mut rest = html;
    while let Some(at) = rest.find(OPEN) {
        let (before, from) = rest.split_at(at);
        out.push_str(before);
        let tag_len = model::link::tag_end(from);
        let tag = from.get(..tag_len).unwrap_or(from);
        let tex = model::link::attribute(tag, "data-tex");
        let after_tag = from.get(tag_len..).unwrap_or_default();
        let close = after_tag.find(CLOSE);
        match (tex, close) {
            (Some(tex), Some(close)) => {
                out.push_str("<span data-tex=\"\">");
                out.push_str(&text_to_html(&decoded(tex)));
                out.push_str(CLOSE);
                rest = after_tag.get(close.saturating_add(CLOSE.len())..).unwrap_or_default();
            }
            _ => {
                out.push_str(tag);
                rest = after_tag;
            }
        }
    }
    out.push_str(rest);
    out
}

/// An attribute's value with its character references decoded, as the browser reads it.
fn decoded(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    let mut i = 0;
    while i < value.len() {
        let next = value.get(i..).and_then(|tail| tail.chars().next());
        let Some(c) = next else {
            break;
        };
        let entity = if c == '&' { model::inline::entity_at(value, i) } else { None };
        match entity {
            Some((text, consumed)) => {
                out.push_str(&text);
                i = i.saturating_add(consumed);
            }
            None => {
                out.push(c);
                i = i.saturating_add(c.len_utf8());
            }
        }
    }
    out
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
