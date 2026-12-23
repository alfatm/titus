//! Unit tests for the document of a page's copy ([`copy_update`]): plain, no runtime. Every test names the
//! mutation it exists to catch. A source is built with `yrs` the way `append_tests.rs` builds one.

use crate::copy::{CopySpec, copy_update};
use erris::prelude::*;
use erris::{WrapReport, be};
use std::collections::{BTreeMap, HashMap};
use uuid::Uuid;
use yrs::updates::decoder::Decode;
use yrs::{
    Any,
    ArrayPrelim,
    Doc,
    GetString,
    Map,
    MapPrelim,
    MapRef,
    Out,
    ReadTxn,
    StateVector,
    Text,
    TextPrelim,
    Transact,
    Update,
};

/// One block of a source: its id, `pos`, `type`, `html` and other plain fields (`indent` among them).
struct Src {
    id: &'static str,
    pos: &'static str,
    kind: &'static str,
    html: String,
    fields: Vec<(&'static str, Any)>,
}

fn src(id: &'static str, pos: &'static str, kind: &'static str, html: &str) -> Src {
    Src { id, pos, kind, html: html.to_owned(), fields: vec![("indent", Any::from(0_i64))] }
}

/// A whole source state (a Yjs v1 update): the root `title` text, `page.icon` when given, and one nested map per
/// block under `blocks`.
fn source(title: &str, icon: Option<&str>, blocks: &[Src]) -> Vec<u8> {
    let doc = Doc::new();
    let title_text = doc.get_or_insert_text("title");
    let page = doc.get_or_insert_map("page");
    let blocks_map = doc.get_or_insert_map("blocks");
    let mut txn = doc.transact_mut();
    if !title.is_empty() {
        title_text.push(&mut txn, title);
    }
    if let Some(icon) = icon {
        page.insert(&mut txn, "icon", icon);
    }
    for block in blocks {
        let entry = blocks_map.insert(&mut txn, block.id, MapPrelim::default());
        entry.insert(&mut txn, "pos", block.pos);
        entry.insert(&mut txn, "type", block.kind);
        for (key, value) in &block.fields {
            entry.insert(&mut txn, *key, value.clone());
        }
        entry.insert(&mut txn, "html", TextPrelim::new(block.html.as_str()));
    }
    drop(txn);
    let read = doc.transact();
    read.encode_state_as_update_v1(&StateVector::default())
}

/// One live block as read back: its id, its plain fields and its `html`.
#[derive(Debug)]
struct ReadBlock {
    id: String,
    fields: BTreeMap<String, Any>,
    html: String,
}

/// A document read back: its title, its `page.icon` string, its live blocks in page order (ascending pos).
struct ReadDoc {
    title: String,
    icon: Option<String>,
    blocks: Vec<ReadBlock>,
}

/// Applies `update` to an empty document.
fn load(update: &[u8]) -> erris::Result<Doc> {
    let doc = Doc::new();
    let decoded = Update::decode_v1(update).wrap_report(format_args!("an update does not decode"))?;
    doc.transact_mut().apply_update(decoded).wrap_report(format_args!("an update does not apply"))?;
    Ok(doc)
}

fn read_doc(update: &[u8]) -> erris::Result<ReadDoc> {
    let doc = load(update)?;
    let txn = doc.transact();
    let title = match txn.get_text("title") {
        Some(text) => text.get_string(&txn),
        None => String::new(),
    };
    let icon = match txn.get_map("page").and_then(|page| page.get(&txn, "icon")) {
        Some(Out::Any(Any::String(icon))) => Some(icon.to_string()),
        _ => None,
    };
    let mut blocks: Vec<(String, ReadBlock)> = Vec::new();
    if let Some(map) = txn.get_map("blocks") {
        for (id, value) in map.iter(&txn) {
            let Out::YMap(block) = value else { continue };
            let mut fields = BTreeMap::new();
            let mut html = String::new();
            for (key, field) in block.iter(&txn) {
                match field {
                    Out::Any(value) => {
                        fields.insert(key.to_owned(), value);
                    }
                    Out::YText(text) if key == "html" => html = text.get_string(&txn),
                    _ => {}
                }
            }
            if fields.get("deleted") == Some(&Any::Bool(true)) {
                continue;
            }
            let pos = match fields.get("pos") {
                Some(Any::String(pos)) => pos.to_string(),
                _ => String::new(),
            };
            blocks.push((pos, ReadBlock { id: id.to_owned(), fields, html }));
        }
    }
    blocks.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(ReadDoc { title, icon, blocks: blocks.into_iter().map(|(_, block)| block).collect() })
}

fn no_remap() -> HashMap<Uuid, Uuid> {
    HashMap::new()
}

/// Catches: a deleted block copied; ids kept; a field dropped; the order lost; the icon not reported.
#[test]
fn copies_the_title_the_icon_and_the_live_blocks_with_new_ids() -> erris::Result<()> {
    let mut todo = src("t", "a1", "todo", "Buy");
    todo.fields = vec![("indent", Any::from(1_i64)), ("checked", Any::Bool(true)), ("color", Any::from("red"))];
    let mut gone = src("g", "a2", "p", "Gone");
    gone.fields.push(("deleted", Any::Bool(true)));
    let state = source("Notes", Some("📄"), &[src("x", "a0", "p", "<b>x</b>"), todo, gone]);
    let remap = no_remap();

    let copied = copy_update(&state, &CopySpec { title: None, remap: &remap })?;
    let update = be::some!(copied.update, "the copy writes an update")?;
    let copy = read_doc(&update)?;
    let original = read_doc(&state)?;

    be::eq!(&copy.title, &"Notes".to_owned(), "the copy reads the original's title")?;
    be::eq!(&copy.icon, &Some("📄".to_owned()), "the copy holds the icon")?;
    be::eq!(&copied.title, &"Notes".to_owned(), "the title is reported")?;
    be::eq!(&copied.icon, &Some("📄".to_owned()), "the icon is reported")?;
    be::sure!(copy.blocks.len() == 2, "exactly the two live blocks are copied")?;
    let raw = load(&update)?;
    let raw_txn = raw.transact();
    let raw_count = raw_txn.get_map("blocks").map_or(0, |blocks| blocks.len(&raw_txn));
    be::eq!(raw_count, 2, "the deleted block is not in the copy at all, not even marked")?;
    for (copied_block, held) in copy.blocks.iter().zip(original.blocks.iter()) {
        be::eq!(&copied_block.fields, &held.fields, "every field, in the source's order")?;
        be::eq!(&copied_block.html, &held.html, "the text")?;
        let fresh = !["x", "t", "g"].contains(&copied_block.id.as_str());
        be::sure!(fresh, "a block of the copy has an id of its own")?;
    }
    let kinds: Vec<&Any> = copy.blocks.iter().filter_map(|block| block.fields.get("type")).collect();
    be::eq!(&kinds, &vec![&Any::from("p"), &Any::from("todo")], "the order kept")?;
    Ok(())
}

/// Catches: the spec ignored; an empty title written over the original's.
#[test]
fn the_title_given_replaces_the_original_title() -> erris::Result<()> {
    let state = source("Notes", None, &[src("x", "a0", "p", "One")]);
    let remap = no_remap();

    let copied = copy_update(&state, &CopySpec { title: Some("Notes (copy)"), remap: &remap })?;
    let update = be::some!(copied.update, "the copy writes an update")?;
    be::eq!(&read_doc(&update)?.title, &"Notes (copy)".to_owned(), "the title given")?;
    be::eq!(&copied.title, &"Notes (copy)".to_owned(), "reported as written")?;

    let copied = copy_update(&state, &CopySpec { title: Some(""), remap: &remap })?;
    let update = be::some!(copied.update, "the copy writes an update")?;
    be::eq!(&read_doc(&update)?.title, &"Notes".to_owned(), "an empty title keeps the original's")?;
    Ok(())
}

/// Catches: no re-pointing; every occurrence of the id rewritten (the plain link); only `href` rewritten (the
/// sanitiser then drops the `data-page`).
#[test]
fn a_sub_page_block_and_a_mention_name_the_copy() -> erris::Result<()> {
    let a = Uuid::from_u128(0xa1);
    let a2 = Uuid::from_u128(0xa2);
    let b = Uuid::from_u128(0xb1);
    let remap = HashMap::from([(a, a2)]);
    let mut sub_a = src("sa", "a0", "page", "");
    sub_a.fields.push(("page", Any::from(a.to_string())));
    let mut sub_b = src("sb", "a1", "page", "");
    sub_b.fields.push(("page", Any::from(b.to_string())));
    let html = format!(
        "<a href=\"#p/{a}\" data-page=\"{a}\">a</a> <a href=\"#p/{b}\" data-page=\"{b}\">b</a> \
         <a href=\"https://t.example/p/{a}#x\">l</a>"
    );
    let state = source("", None, &[sub_a, sub_b, src("m", "a2", "p", &html)]);

    let copied = copy_update(&state, &CopySpec { title: None, remap: &remap })?;
    let update = be::some!(copied.update, "the copy writes an update")?;
    let copy = read_doc(&update)?;
    let pages: Vec<Option<&Any>> = copy.blocks.iter().take(2).map(|block| block.fields.get("page")).collect();
    be::eq!(
        &pages,
        &vec![Some(&Any::from(a2.to_string())), Some(&Any::from(b.to_string()))],
        "the sub-page of the set names its copy; the other keeps its page"
    )?;
    let want = format!(
        "<a href=\"#p/{a2}\" data-page=\"{a2}\">a</a> <a href=\"#p/{b}\" data-page=\"{b}\">b</a> \
         <a href=\"https://t.example/p/{a}#x\">l</a>"
    );
    let mention = be::some!(copy.blocks.get(2), "the paragraph is copied")?;
    be::eq!(&mention.html, &want, "both attributes of the first mention re-pointed, the rest unchanged")?;
    Ok(())
}

/// Catches: an empty update stored for an empty page; the given title not written into an empty document.
#[test]
fn an_empty_page_copies_to_nothing() -> erris::Result<()> {
    let empty = Doc::new();
    let state = empty.transact().encode_state_as_update_v1(&StateVector::default());
    let remap = no_remap();

    let copied = copy_update(&state, &CopySpec { title: None, remap: &remap })?;
    be::sure!(copied.update.is_none(), "an empty page copies to no update")?;
    be::eq!(&copied.title, &String::new(), "and no title")?;
    be::eq!(&copied.icon, &None, "and no icon")?;

    let copied = copy_update(&state, &CopySpec { title: Some("Untitled (copy)"), remap: &remap })?;
    let update = be::some!(copied.update, "the title given is written")?;
    let copy = read_doc(&update)?;
    be::eq!(&copy.title, &"Untitled (copy)".to_owned(), "the copy reads the title given")?;
    be::sure!(copy.blocks.is_empty(), "and holds no block")?;
    Ok(())
}

/// Catches: content dropped from a copy without a word (an array in a block, a text under another key than
/// `html`, a shared type among the page-wide fields).
#[test]
fn a_value_the_copy_cannot_carry_refuses_it() -> erris::Result<()> {
    let remap = no_remap();
    let spec = CopySpec { title: None, remap: &remap };

    let with_array = written(|txn, _page, blocks| {
        let entry = blocks.insert(txn, "x", MapPrelim::default());
        entry.insert(txn, "pos", "a0");
        entry.insert(txn, "extra", ArrayPrelim::default());
    });
    be::sure!(copy_update(&with_array, &spec).is_err(), "an array in a block refuses the copy")?;

    let with_text = written(|txn, _page, blocks| {
        let entry = blocks.insert(txn, "x", MapPrelim::default());
        entry.insert(txn, "pos", "a0");
        entry.insert(txn, "note", TextPrelim::new("hidden"));
    });
    be::sure!(copy_update(&with_text, &spec).is_err(), "a text under another key refuses the copy")?;

    let with_nested_array = written(|txn, _page, blocks| {
        let entry = blocks.insert(txn, "x", MapPrelim::default());
        entry.insert(txn, "pos", "a0");
        let rows = entry.insert(txn, "rows", MapPrelim::default());
        let row = rows.insert(txn, "r1", MapPrelim::default());
        row.insert(txn, "extra", ArrayPrelim::default());
    });
    be::sure!(copy_update(&with_nested_array, &spec).is_err(), "an array inside a table row refuses the copy")?;

    let with_page_text = written(|txn, page, _blocks| {
        page.insert(txn, "note", TextPrelim::new("hidden"));
    });
    be::sure!(copy_update(&with_page_text, &spec).is_err(), "a text among the page-wide fields refuses the copy")?;
    Ok(())
}

/// A source state written by `write` into the roots `page` and `blocks`.
fn written(write: impl FnOnce(&mut yrs::TransactionMut<'_>, &MapRef, &MapRef)) -> Vec<u8> {
    let doc = Doc::new();
    let page = doc.get_or_insert_map("page");
    let blocks = doc.get_or_insert_map("blocks");
    let mut txn = doc.transact_mut();
    write(&mut txn, &page, &blocks);
    drop(txn);
    let read = doc.transact();
    read.encode_state_as_update_v1(&StateVector::default())
}

/// Catches: a broken page copied as an empty one.
#[test]
fn a_state_that_does_not_decode_is_refused() -> erris::Result<()> {
    let remap = no_remap();
    let refused = copy_update(&[0xff, 0x01, 0x02], &CopySpec { title: None, remap: &remap });
    be::sure!(refused.is_err(), "a state that does not decode is refused")?;
    Ok(())
}

/// Catches: a table refused or copied without its rows (D-031: it goes with its live rows and columns); a deleted
/// row or column copied; a cell's mention left naming the original.
#[test]
fn a_table_copies_its_live_rows_and_columns() -> erris::Result<()> {
    let a = Uuid::from_u128(0xa1);
    let a2 = Uuid::from_u128(0xa2);
    let remap = HashMap::from([(a, a2)]);
    let cell = format!("<a href=\"#p/{a}\" data-page=\"{a}\">a</a>");
    let state = written(|txn, _page, blocks| {
        let table = blocks.insert(txn, "t", MapPrelim::default());
        table.insert(txn, "pos", "a0");
        table.insert(txn, "type", "table");
        table.insert(txn, "hrow", true);
        table.insert(txn, "html", TextPrelim::new(""));
        let cols = table.insert(txn, "cols", MapPrelim::default());
        let c1 = cols.insert(txn, "c1", MapPrelim::default());
        c1.insert(txn, "pos", "a0");
        c1.insert(txn, "width", Any::from(120_i64));
        let c2 = cols.insert(txn, "c2", MapPrelim::default());
        c2.insert(txn, "pos", "a1");
        c2.insert(txn, "deleted", true);
        let rows = table.insert(txn, "rows", MapPrelim::default());
        let r1 = rows.insert(txn, "r1", MapPrelim::default());
        r1.insert(txn, "pos", "a0");
        r1.insert(txn, "color", "blue");
        let cells = r1.insert(txn, "cells", MapPrelim::default());
        cells.insert(txn, "c1", TextPrelim::new(cell.as_str()));
        cells.insert(txn, "c2", TextPrelim::new("under the deleted column"));
        let colors = r1.insert(txn, "colors", MapPrelim::default());
        colors.insert(txn, "c1", "red");
        colors.insert(txn, "c2", "green");
        let r2 = rows.insert(txn, "r2", MapPrelim::default());
        r2.insert(txn, "pos", "a1");
        r2.insert(txn, "deleted", true);
        r2.insert(txn, "cells", MapPrelim::default());
    });

    let copied = copy_update(&state, &CopySpec { title: None, remap: &remap })?;
    let update = be::some!(copied.update, "the copy writes an update")?;
    let doc = load(&update)?;
    let txn = doc.transact();
    let blocks = be::some!(txn.get_map("blocks"), "the copy holds blocks")?;
    let tables: Vec<MapRef> = blocks
        .iter(&txn)
        .filter_map(|(_, value)| {
            match value {
                Out::YMap(block) => Some(block),
                _ => None,
            }
        })
        .collect();
    be::sure!(tables.len() == 1, "the table is copied")?;
    let table = be::some!(tables.first(), "the table")?;
    be::eq!(&table.get(&txn, "hrow"), &Some(Out::Any(Any::Bool(true))), "its header flag")?;
    let cols = be::some!(map_at(table, &txn, "cols"), "its columns")?;
    let col_ids: Vec<String> = cols.keys(&txn).map(str::to_owned).collect();
    be::eq!(&col_ids, &vec!["c1".to_owned()], "only the live column")?;
    let c1 = be::some!(map_at(&cols, &txn, "c1"), "the live column")?;
    be::eq!(&c1.get(&txn, "width"), &Some(Out::Any(Any::from(120_i64))), "with its width")?;
    let rows = be::some!(map_at(table, &txn, "rows"), "its rows")?;
    let row_ids: Vec<String> = rows.keys(&txn).map(str::to_owned).collect();
    be::eq!(&row_ids, &vec!["r1".to_owned()], "only the live row")?;
    let r1 = be::some!(map_at(&rows, &txn, "r1"), "the live row")?;
    be::eq!(&r1.get(&txn, "color"), &Some(Out::Any(Any::from("blue"))), "with its colour")?;
    let colors = be::some!(map_at(&r1, &txn, "colors"), "its cell colours")?;
    be::eq!(&colors.get(&txn, "c1"), &Some(Out::Any(Any::from("red"))), "a cell's own colour")?;
    be::sure!(colors.get(&txn, "c2").is_none(), "no colour under the deleted column")?;
    let cells = be::some!(map_at(&r1, &txn, "cells"), "its cells")?;
    be::sure!(cells.get(&txn, "c2").is_none(), "no cell under the deleted column")?;
    let text = match cells.get(&txn, "c1") {
        Some(Out::YText(text)) => text.get_string(&txn),
        _ => String::new(),
    };
    let want = format!("<a href=\"#p/{a2}\" data-page=\"{a2}\">a</a>");
    be::eq!(&text, &want, "the cell's mention names the copy")?;
    Ok(())
}

/// The map `map` holds under `key`, when it holds one.
fn map_at<T: ReadTxn>(map: &MapRef, txn: &T, key: &str) -> Option<MapRef> {
    match map.get(txn, key) {
        Some(Out::YMap(inner)) => Some(inner),
        _ => None,
    }
}
