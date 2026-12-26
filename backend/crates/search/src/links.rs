//! What a page links to, as the index keeps it (D-034): read from the same document as its text ([`crate::text`]),
//! from what a reader sees of each live block — never a deleted block, a deleted row or column of a table, or the
//! hidden text of a type that shows none — and the uploaded files a row's files values name (D-059).

use crate::text;
use model::link::{self, Target};
use std::collections::BTreeSet;
use uuid::Uuid;
use yrs::{Any, Doc, GetString, Map, MapRef, Out, ReadTxn, Transact};

/// The kind of a link, as `links.kind` names it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Kind {
    Mention,
    BlockMention,
    Url,
    PageBlock,
    Asset,
}

impl Kind {
    /// `mention` | `block_mention` | `url` | `page_block` | `asset`.
    pub fn as_sql(self) -> &'static str {
        match self {
            Kind::Mention => "mention",
            Kind::BlockMention => "block_mention",
            Kind::Url => "url",
            Kind::PageBlock => "page_block",
            Kind::Asset => "asset",
        }
    }
}

/// One link of a page: the block it stands in, and the page (with maybe one of its blocks) or the file it names.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Link {
    /// The key of the block the link stands in.
    pub block: String,
    pub kind: Kind,
    /// The page named; `None` for an asset.
    pub page: Option<Uuid>,
    /// The block named: a block mention's, an address's `#<block>`; `None` otherwise.
    pub target_block: Option<String>,
    /// The file named, its 64 hex digits; only for `Kind::Asset`.
    pub asset: Option<String>,
}

/// The prefix of an uploaded file's `src`, as the editor's `src.ts` writes it.
const ASSET_PREFIX: &str = "asset:";

/// The digits of an uploaded file's id: `src.ts`'s `ASSET_ID`, 64 lower-case hex digits.
const ASSET_DIGITS: usize = 64;

/// Every link of the live blocks of `doc`, each once, sorted (the derived order).
pub fn links(doc: &Doc) -> Vec<Link> {
    let shown = shown_blocks(doc);
    let txn = doc.transact();
    let mut found: BTreeSet<Link> = BTreeSet::new();
    for block in shown {
        for html in &block.texts {
            anchors_into(&block.key, html, &mut found);
        }
        // A database block opens its database as a page block opens its page (D-052): the same kind of link.
        let opens_page = block.kind == "page" || block.kind == "database";
        if opens_page {
            let named = page_named(&block.map, &txn);
            if let Some(page) = named {
                found.insert(Link {
                    block: block.key.clone(),
                    kind: Kind::PageBlock,
                    page: Some(page),
                    target_block: None,
                    asset: None,
                });
            }
        }
        for field in asset_fields(&block.kind) {
            let uploaded = asset_named(&block.map, field, &txn);
            if let Some(asset) = uploaded {
                found.insert(Link {
                    block: block.key.clone(),
                    kind: Kind::Asset,
                    page: None,
                    target_block: None,
                    asset: Some(asset),
                });
            }
        }
    }
    // A row's files (D-059) name uploaded files as a picture's block does, so whatever one day removes the files nobody
    // names sees them; they stand under the entry of the row's values, which their names give the page.
    for (_key, files) in text::files_of(&txn) {
        for file in files {
            let uploaded = model::values::asset_of(&file.src);
            if let Some(asset) = uploaded {
                found.insert(Link {
                    block: text::VALUES_ID.to_owned(),
                    kind: Kind::Asset,
                    page: None,
                    target_block: None,
                    asset: Some(asset.to_owned()),
                });
            }
        }
    }
    found.into_iter().collect()
}

/// One live block of a page as a reader sees it.
pub(crate) struct ShownBlock {
    /// The block's key.
    pub(crate) key: String,
    /// Its type, as [`text::block_kind`] reads it.
    pub(crate) kind: String,
    /// The block's map, for the fields a type shows besides its text.
    pub(crate) map: MapRef,
    /// Every inline HTML text it shows, as stored: its `html` where its type shows it (a card's caption among them),
    /// the cells of a table's live rows × live columns.
    pub(crate) texts: Vec<String>,
}

/// The live blocks of `doc` and the texts a reader sees of each: what both a page's links and the people its text
/// names are read from, so the two never disagree on what is shown. A deleted block, a deleted row or column of a table
/// and the hidden `html` of a type that shows none give nothing.
pub(crate) fn shown_blocks(doc: &Doc) -> Vec<ShownBlock> {
    // The root is taken before the transaction opens: `get_or_insert_map` takes a write transaction of its
    // own and would deadlock beside a live one.
    let root = doc.get_or_insert_map("blocks");
    let txn = doc.transact();
    let mut shown = Vec::new();
    for (key, value) in root.iter(&txn) {
        let Out::YMap(map) = value else {
            continue;
        };
        if !text::is_live(&map, &txn) {
            continue;
        }
        let kind = text::block_kind(&map, &txn);
        let mut texts = Vec::new();
        let reads_html = text::TEXT_TYPES.contains(&kind.as_str()) || text::CARD_TYPES.contains(&kind.as_str());
        if reads_html {
            texts.push(html_of(&map, "html", &txn));
        }
        if kind == "table" {
            texts.extend(cells(&map, &txn));
        }
        shown.push(ShownBlock { key: key.to_owned(), kind, map, texts });
    }
    shown
}

/// The text under `field` of `map`, as stored; empty when it holds none.
fn html_of<T: ReadTxn>(map: &MapRef, field: &str, txn: &T) -> String {
    match map.get(txn, field) {
        Some(Out::YText(text)) => text.get_string(txn),
        _other => String::new(),
    }
}

/// The stored HTML of every cell a table shows: its live rows × its live columns, as its text reads them.
fn cells<T: ReadTxn>(table: &MapRef, txn: &T) -> Vec<String> {
    let cols = match table.get(txn, "cols") {
        Some(Out::YMap(cols)) => text::live_in_order(&cols, txn),
        _other => return Vec::new(),
    };
    let rows = match table.get(txn, "rows") {
        Some(Out::YMap(rows)) => text::live_in_order(&rows, txn),
        _other => return Vec::new(),
    };
    let mut found = Vec::new();
    for (_row_id, row) in rows {
        let Some(Out::YMap(cells)) = row.get(txn, "cells") else {
            continue;
        };
        for (col_id, _col) in &cols {
            let cell = cells.get(txn, col_id.as_str());
            if let Some(Out::YText(text)) = cell {
                found.push(text.get_string(txn));
            }
        }
    }
    found
}

/// Every link the `<a …>` tags of `html` name, inserted as links of the block `block`.
fn anchors_into(block: &str, html: &str, found: &mut BTreeSet<Link>) {
    for range in link::anchors(html) {
        let Some(tag) = html.get(range) else {
            continue;
        };
        let target = link::attribute(tag, "href").and_then(link::target_of);
        let Some(target) = target else {
            continue;
        };
        let kind = match &target {
            Target::Mention { .. } => Kind::Mention,
            Target::BlockMention { .. } => Kind::BlockMention,
            Target::Url { .. } => Kind::Url,
        };
        found.insert(Link {
            block: block.to_owned(),
            kind,
            page: Some(target.page()),
            target_block: target.block().map(str::to_owned),
            asset: None,
        });
    }
}

/// The page a page block or a database block opens: its `page` field when it is a string that is a page id (the 36
/// bytes of the hyphenated form).
fn page_named<T: ReadTxn>(map: &MapRef, txn: &T) -> Option<Uuid> {
    let Some(Out::Any(Any::String(held))) = map.get(txn, "page") else {
        return None;
    };
    if held.len() != 36 {
        return None;
    }
    Uuid::try_parse(&held).ok()
}

/// The fields of a block of `kind` that name an uploaded file: the `src` of a picture, a file and the media a file
/// is; a bookmark's picture (`thumb`) and small icon (`icon`), whose `src` is a web address.
fn asset_fields(kind: &str) -> &'static [&'static str] {
    match kind {
        "image" | "file" | "video" | "audio" | "pdf" => &["src"],
        "bookmark" => &["thumb", "icon"],
        _other => &[],
    }
}

/// The uploaded file `field` of a block names: its value when it is `asset:` and exactly 64 lower-case hex digits.
fn asset_named<T: ReadTxn>(map: &MapRef, field: &str, txn: &T) -> Option<String> {
    let Some(Out::Any(Any::String(src))) = map.get(txn, field) else {
        return None;
    };
    let digits = src.strip_prefix(ASSET_PREFIX)?;
    let hex = digits.bytes().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c));
    (digits.len() == ASSET_DIGITS && hex).then(|| digits.to_owned())
}
