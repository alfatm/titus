//! Unit tests for the document of a page's copy ([`copy_update`]): plain, no runtime. Every test names the
//! mutation it exists to catch. A source is built with `yrs` the way `append_tests.rs` builds one.

use crate::copy::{CopySpec, copy_update, fresh_block_ids};
use erris::prelude::*;
use erris::{WrapReport, be};
use std::collections::{BTreeMap, HashMap, HashSet};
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

/// The page id the tests copy as.
const PAGE: Uuid = Uuid::from_u128(0x9a9e);

/// `state`'s own block map as the service builds it: [`fresh_block_ids`] under [`PAGE`].
fn own_ids(state: &[u8]) -> erris::Result<HashMap<Uuid, HashMap<String, String>>> {
    Ok(HashMap::from([(PAGE, fresh_block_ids(state)?.ids)]))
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
    let blocks = own_ids(&state)?;

    let copied = copy_update(
        &state,
        &CopySpec { title: None, remap: &remap, top: PAGE, page: PAGE, blocks: &blocks, keep_lock: true, row: None },
    )?;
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

/// Catches: a bookmark's own fields dropped from a copy (its address, title, description, picture, small icon) or
/// its caption lost; a number field (an embed's `height`) not carried as it is.
#[test]
fn a_bookmarks_fields_survive_a_copy() -> erris::Result<()> {
    let thumb = format!("asset:{}", "a".repeat(64));
    let icon = format!("asset:{}", "b".repeat(64));
    let mut bookmark = src("b", "a0", "bookmark", "A <b>caption</b>");
    bookmark.fields = vec![
        ("indent", Any::from(0_i64)),
        ("src", Any::from("https://example.com/post")),
        ("name", Any::from("A post")),
        ("desc", Any::from("What the post says")),
        ("thumb", Any::from(thumb.as_str())),
        ("icon", Any::from(icon.as_str())),
    ];
    let mut embed = src("e", "a1", "embed", "");
    embed.fields.push(("src", Any::from("https://example.com/map")));
    embed.fields.push(("height", Any::from(480.0_f64)));
    let state = source("Links", None, &[bookmark, embed]);
    let remap = no_remap();
    let blocks = own_ids(&state)?;

    let copied = copy_update(
        &state,
        &CopySpec { title: None, remap: &remap, top: PAGE, page: PAGE, blocks: &blocks, keep_lock: true, row: None },
    )?;
    let update = be::some!(copied.update, "the copy writes an update")?;
    let copy = read_doc(&update)?;
    let original = read_doc(&state)?;
    be::eq!(copy.blocks.len(), 2, "both blocks are copied")?;
    for (copied_block, held) in copy.blocks.iter().zip(original.blocks.iter()) {
        be::eq!(&copied_block.fields, &held.fields, "every field as it stood")?;
        be::eq!(&copied_block.html, &held.html, "the caption")?;
    }
    let first = be::some!(copy.blocks.first(), "the bookmark")?;
    be::eq!(first.fields.get("thumb"), Some(&Any::from(thumb.as_str())), "its picture")?;
    be::eq!(first.fields.get("desc"), Some(&Any::from("What the post says")), "its description")?;
    Ok(())
}

/// Catches: the spec ignored; an empty title written over the original's.
#[test]
fn the_title_given_replaces_the_original_title() -> erris::Result<()> {
    let state = source("Notes", None, &[src("x", "a0", "p", "One")]);
    let remap = no_remap();
    let blocks = own_ids(&state)?;

    let copied = copy_update(
        &state,
        &CopySpec {
            title: Some("Notes (copy)"),
            remap: &remap,
            top: PAGE,
            page: PAGE,
            blocks: &blocks,
            keep_lock: true,
            row: None,
        },
    )?;
    let update = be::some!(copied.update, "the copy writes an update")?;
    be::eq!(&read_doc(&update)?.title, &"Notes (copy)".to_owned(), "the title given")?;
    be::eq!(&copied.title, &"Notes (copy)".to_owned(), "reported as written")?;

    let copied = copy_update(
        &state,
        &CopySpec {
            title: Some(""),
            remap: &remap,
            top: PAGE,
            page: PAGE,
            blocks: &blocks,
            keep_lock: true,
            row: None,
        },
    )?;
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
    let blocks = own_ids(&state)?;

    let copied = copy_update(
        &state,
        &CopySpec { title: None, remap: &remap, top: PAGE, page: PAGE, blocks: &blocks, keep_lock: true, row: None },
    )?;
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
    let blocks = own_ids(&state)?;

    let copied = copy_update(
        &state,
        &CopySpec { title: None, remap: &remap, top: PAGE, page: PAGE, blocks: &blocks, keep_lock: true, row: None },
    )?;
    be::sure!(copied.update.is_none(), "an empty page copies to no update")?;
    be::eq!(&copied.title, &String::new(), "and no title")?;
    be::eq!(&copied.icon, &None, "and no icon")?;

    let copied = copy_update(
        &state,
        &CopySpec {
            title: Some("Untitled (copy)"),
            remap: &remap,
            top: PAGE,
            page: PAGE,
            blocks: &blocks,
            keep_lock: true,
            row: None,
        },
    )?;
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
    // Each state under its own block map, so each refuses for the reason it names, not for a missing id.
    let refuses = |state: &[u8]| -> erris::Result<bool> {
        let blocks = own_ids(state)?;
        Ok(copy_update(
            state,
            &CopySpec {
                title: None,
                remap: &remap,
                top: PAGE,
                page: PAGE,
                blocks: &blocks,
                keep_lock: true,
                row: None,
            },
        )
        .is_err())
    };

    let with_array = written(|txn, _page, blocks| {
        let entry = blocks.insert(txn, "x", MapPrelim::default());
        entry.insert(txn, "pos", "a0");
        entry.insert(txn, "extra", ArrayPrelim::default());
    });
    be::sure!(refuses(&with_array)?, "an array in a block refuses the copy")?;

    let with_text = written(|txn, _page, blocks| {
        let entry = blocks.insert(txn, "x", MapPrelim::default());
        entry.insert(txn, "pos", "a0");
        entry.insert(txn, "note", TextPrelim::new("hidden"));
    });
    be::sure!(refuses(&with_text)?, "a text under another key refuses the copy")?;

    let with_nested_array = written(|txn, _page, blocks| {
        let entry = blocks.insert(txn, "x", MapPrelim::default());
        entry.insert(txn, "pos", "a0");
        let rows = entry.insert(txn, "rows", MapPrelim::default());
        let row = rows.insert(txn, "r1", MapPrelim::default());
        row.insert(txn, "extra", ArrayPrelim::default());
    });
    be::sure!(refuses(&with_nested_array)?, "an array inside a table row refuses the copy")?;

    let with_page_text = written(|txn, page, _blocks| {
        page.insert(txn, "note", TextPrelim::new("hidden"));
    });
    be::sure!(refuses(&with_page_text)?, "a text among the page-wide fields refuses the copy")?;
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
    let blocks = HashMap::new();
    let refused = copy_update(
        &[0xff, 0x01, 0x02],
        &CopySpec { title: None, remap: &remap, top: PAGE, page: PAGE, blocks: &blocks, keep_lock: true, row: None },
    );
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

    // The early count holds the live cell, and neither the cell under the deleted column nor the deleted row.
    // Catches: a table's cells left out of the count the copy is refused by before it is built.
    be::eq!(fresh_block_ids(&state)?.text_bytes, cell.len(), "the early count reads the table's live cells")?;
    let blocks = own_ids(&state)?;
    let copied = copy_update(
        &state,
        &CopySpec { title: None, remap: &remap, top: PAGE, page: PAGE, blocks: &blocks, keep_lock: true, row: None },
    )?;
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

/// The text the cell `c1` of the row `r1` of the only table of the document `update` holds.
fn cell_of(update: &[u8]) -> erris::Result<String> {
    let doc = load(update)?;
    let txn = doc.transact();
    let blocks = be::some!(txn.get_map("blocks"), "the copy holds blocks")?;
    let mut tables = blocks.iter(&txn).filter_map(|(_, value)| {
        match value {
            Out::YMap(block) if block.get(&txn, "type") == Some(Out::Any(Any::from("table"))) => Some(block),
            _ => None,
        }
    });
    let table = be::some!(tables.next(), "the table is copied")?;
    let rows = be::some!(map_at(&table, &txn, "rows"), "its rows")?;
    let row = be::some!(map_at(&rows, &txn, "r1"), "its live row")?;
    let cells = be::some!(map_at(&row, &txn, "cells"), "its cells")?;
    match cells.get(&txn, "c1") {
        Some(Out::YText(text)) => Ok(text.get_string(&txn)),
        _ => Err(erris::report!("the cell c1 holds no text")),
    }
}

/// Inside the copied set a link to a block of a copied page names that block's copy; a page's address names the
/// copy's page; every other link stays byte for byte.
///
/// Catches: block links left on the original; `data-page` re-pointed on a link whose block stays (the blind
/// replace this replaced); a block outside the set re-pointed; the origin dropped; a table cell missed; the own
/// page's block link missed; a page address left on the original; an address outside the set re-pointed.
#[test]
fn a_block_link_inside_the_set_names_the_blocks_copy() -> erris::Result<()> {
    let p = PAGE;
    let p2 = Uuid::from_u128(0x9a9f);
    let q = Uuid::from_u128(0xb1);
    let q2 = Uuid::from_u128(0xb2);
    let r = Uuid::from_u128(0xc1);
    let remap = HashMap::from([(p, p2), (q, q2)]);
    let q1_copy = "0d1c6f0e-1111-4c2d-9a7e-3b8f2d1c4e5a";
    let q_mention = format!(r##"<a href="#p/{q}/b/q1" data-page="{q}" data-block="q1">1</a>"##);
    let stays = format!(
        concat!(
            r##"<a href="#p/{q}/b/q2" data-page="{q}" data-block="q2">4</a> "##,
            r##"<a href="#p/{r}/b/r1" data-page="{r}" data-block="r1">5</a> "##,
            r#"<a href="/p/{r}" data-page="{r}">6</a> "#,
        ),
        q = q,
        r = r
    );
    let html = format!(
        concat!(
            "{q_mention} ",
            r#"<a href="https://t.example/p/{q}#q1">2</a> "#,
            r#"<a href="/p/{p}#p2">3</a> "#,
            "{stays}",
            r#"<a href="/p/{q}" data-page="{q}">7</a> "#,
            r##"<a href="#p/{q}" data-page="{q}">8</a>"##,
        ),
        q_mention = q_mention,
        q = q,
        p = p,
        stays = stays
    );
    let state = written(|txn, _page, blocks| {
        let para = blocks.insert(txn, "p1", MapPrelim::default());
        para.insert(txn, "pos", "a0");
        para.insert(txn, "type", "p");
        para.insert(txn, "html", TextPrelim::new(html.as_str()));
        let second = blocks.insert(txn, "p2", MapPrelim::default());
        second.insert(txn, "pos", "a1");
        second.insert(txn, "type", "p");
        second.insert(txn, "html", TextPrelim::new("two"));
        let table = blocks.insert(txn, "t", MapPrelim::default());
        table.insert(txn, "pos", "a2");
        table.insert(txn, "type", "table");
        table.insert(txn, "html", TextPrelim::new(""));
        let cols = table.insert(txn, "cols", MapPrelim::default());
        let c1 = cols.insert(txn, "c1", MapPrelim::default());
        c1.insert(txn, "pos", "a0");
        let rows = table.insert(txn, "rows", MapPrelim::default());
        let r1 = rows.insert(txn, "r1", MapPrelim::default());
        r1.insert(txn, "pos", "a0");
        let cells = r1.insert(txn, "cells", MapPrelim::default());
        cells.insert(txn, "c1", TextPrelim::new(q_mention.as_str()));
    });
    let mut blocks = own_ids(&state)?;
    blocks.insert(q, HashMap::from([("q1".to_owned(), q1_copy.to_owned())]));
    let own = be::some!(blocks.get(&p), "P's own block map")?;
    let p2_copy = be::some!(own.get("p2").cloned(), "P's second block has an id in the map")?;

    let copied = copy_update(
        &state,
        &CopySpec { title: None, remap: &remap, top: p, page: p, blocks: &blocks, keep_lock: true, row: None },
    )?;
    let update = be::some!(copied.update, "the copy writes an update")?;
    let copy = read_doc(&update)?;
    let para = be::some!(copy.blocks.first(), "the paragraph is copied")?;
    let q_mention_copy = format!(r##"<a href="#p/{q2}/b/{q1_copy}" data-page="{q2}" data-block="{q1_copy}">1</a>"##);
    let want = format!(
        concat!(
            "{q_mention_copy} ",
            r#"<a href="https://t.example/p/{q2}#{q1_copy}">2</a> "#,
            r#"<a href="/p/{p2}#{p2_copy}">3</a> "#,
            "{stays}",
            r#"<a href="/p/{q2}" data-page="{q2}">7</a> "#,
            r##"<a href="#p/{q2}" data-page="{q2}">8</a>"##,
        ),
        q_mention_copy = q_mention_copy,
        q2 = q2,
        q1_copy = q1_copy,
        p2 = p2,
        p2_copy = p2_copy,
        stays = stays
    );
    be::eq!(&para.html, &want, "links into the set name the copy, the rest stay byte for byte")?;
    let second = be::some!(copy.blocks.get(1), "P's second block is copied")?;
    be::eq!(&second.id, &p2_copy, "under the id the links name")?;
    be::eq!(&cell_of(&update)?, &q_mention_copy, "the table cell's block mention names the block's copy")?;
    Ok(())
}

/// The copy's blocks are exactly the ids of its block map; a live block the map does not name refuses the copy.
///
/// Catches: `copy_update` drawing ids of its own (another page's links would name ids the copy does not hold).
#[test]
fn the_copy_takes_its_block_ids_from_the_map() -> erris::Result<()> {
    let mut gone = src("g", "a2", "p", "Gone");
    gone.fields.push(("deleted", Any::Bool(true)));
    let state = source("", None, &[src("x", "a0", "p", "One"), src("y", "a1", "p", "Two"), gone]);
    let remap = no_remap();
    let mut blocks = own_ids(&state)?;

    let copied = copy_update(
        &state,
        &CopySpec { title: None, remap: &remap, top: PAGE, page: PAGE, blocks: &blocks, keep_lock: true, row: None },
    )?;
    let update = be::some!(copied.update, "the copy writes an update")?;
    let doc = load(&update)?;
    let txn = doc.transact();
    let held = be::some!(txn.get_map("blocks"), "the copy holds blocks")?;
    let keys: HashSet<String> = held.keys(&txn).map(str::to_owned).collect();
    let own = be::some!(blocks.get_mut(&PAGE), "the page's own map")?;
    let wanted: HashSet<String> = own.values().cloned().collect();
    be::eq!(&keys, &wanted, "the copy's block keys are the map's ids, no other")?;

    own.remove("y");
    let refused = copy_update(
        &state,
        &CopySpec { title: None, remap: &remap, top: PAGE, page: PAGE, blocks: &blocks, keep_lock: true, row: None },
    );
    be::sure!(refused.is_err(), "a live block the map does not name refuses the copy")?;
    Ok(())
}

/// Every live block gets one fresh id of its own; a deleted block and a root entry that is no map get none.
///
/// Catches: a deleted block given an id; an id shared between blocks or kept from the original; a deleted block's
/// text counted (a copy within the limit refused early).
#[test]
fn fresh_block_ids_names_every_live_block_once() -> erris::Result<()> {
    let state = written(|txn, _page, blocks| {
        let para = blocks.insert(txn, "p", MapPrelim::default());
        para.insert(txn, "type", "p");
        para.insert(txn, "html", TextPrelim::new("héllo"));
        let divider = blocks.insert(txn, "d", MapPrelim::default());
        divider.insert(txn, "type", "divider");
        let table = blocks.insert(txn, "t", MapPrelim::default());
        table.insert(txn, "type", "table");
        let rows = table.insert(txn, "rows", MapPrelim::default());
        rows.insert(txn, "r1", MapPrelim::default());
        let gone = blocks.insert(txn, "g", MapPrelim::default());
        gone.insert(txn, "deleted", true);
        gone.insert(txn, "html", TextPrelim::new("left behind"));
        blocks.insert(txn, "s", "not a block");
    });

    let fresh = fresh_block_ids(&state)?;
    be::eq!(fresh.text_bytes, "héllo".len(), "the live text in bytes, the deleted block's left out")?;
    let ids = fresh.ids;
    let keys: HashSet<&str> = ids.keys().map(String::as_str).collect();
    be::eq!(&keys, &HashSet::from(["p", "d", "t"]), "the three live blocks, no other")?;
    let distinct: HashSet<&String> = ids.values().collect();
    be::eq!(distinct.len(), 3, "three distinct ids")?;
    for (key, id) in &ids {
        be::ok!(Uuid::parse_str(id), "block {key}'s id is a uuid")?;
        be::ne!(key, id, "block {key} takes a new id")?;
    }
    be::sure!(fresh_block_ids(&[0xff, 0x01, 0x02]).is_err(), "a state that does not decode is refused")?;
    Ok(())
}

/// A copy carries no comment (D-035): the marks go from a paragraph's text and from a cell's, their words and a
/// mention inside one kept and the mention re-pointed at the copy; the size counted ahead is the texts without them.
///
/// Catches: the cells forgotten; the marks copied; the marks counted in `text_bytes` (a set near the limit refused
/// for bytes the copy does not hold).
#[test]
fn a_copy_carries_no_comment() -> erris::Result<()> {
    let u = Uuid::new_v4();
    let v = Uuid::new_v4();
    let a = Uuid::from_u128(0xa1);
    let a2 = Uuid::from_u128(0xa2);
    let remap = HashMap::from([(a, a2)]);
    let mention = |page: Uuid| format!("<a href=\"#p/{page}\" data-page=\"{page}\">m</a>");
    let para = format!("a<span data-comment=\"{u}\">b {}</span>", mention(a));
    let cell = format!("<span data-comment=\"{v}\">c</span>");
    let state = written(|txn, _page, blocks| {
        let block = blocks.insert(txn, "p", MapPrelim::default());
        block.insert(txn, "pos", "a0");
        block.insert(txn, "type", "p");
        block.insert(txn, "html", TextPrelim::new(para.as_str()));
        let table = blocks.insert(txn, "t", MapPrelim::default());
        table.insert(txn, "pos", "a1");
        table.insert(txn, "type", "table");
        table.insert(txn, "html", TextPrelim::new(""));
        let cols = table.insert(txn, "cols", MapPrelim::default());
        let c1 = cols.insert(txn, "c1", MapPrelim::default());
        c1.insert(txn, "pos", "a0");
        let rows = table.insert(txn, "rows", MapPrelim::default());
        let r1 = rows.insert(txn, "r1", MapPrelim::default());
        r1.insert(txn, "pos", "a0");
        let cells = r1.insert(txn, "cells", MapPrelim::default());
        cells.insert(txn, "c1", TextPrelim::new(cell.as_str()));
    });

    let fresh = fresh_block_ids(&state)?;
    let stripped = format!("ab {}", mention(a));
    let counted = stripped.len().saturating_add("c".len());
    be::eq!(fresh.text_bytes, counted, "the size counted ahead is the texts without their marks, the cell's too")?;
    let blocks = own_ids(&state)?;
    let copied = copy_update(
        &state,
        &CopySpec { title: None, remap: &remap, top: PAGE, page: PAGE, blocks: &blocks, keep_lock: true, row: None },
    )?;
    let update = be::some!(copied.update, "the copy writes an update")?;
    let copy = read_doc(&update)?;
    let paragraph = copy.blocks.iter().find(|block| block.fields.get("type") == Some(&Any::from("p")));
    let paragraph = be::some!(paragraph, "the paragraph is copied")?;
    be::eq!(&paragraph.html, &format!("ab {}", mention(a2)), "the paragraph's words kept, the mention re-pointed")?;
    be::eq!(cell_of(&update)?, "c".to_owned(), "the cell's words kept, its mark gone")?;
    Ok(())
}

/// A plain JSON object as a row's value or a view's filter holds one.
fn object(pairs: &[(&str, Any)]) -> Any {
    let map: HashMap<String, Any> = pairs.iter().map(|(key, value)| ((*key).to_owned(), value.clone())).collect();
    Any::from(map)
}

/// A whole state written by `write` into the roots of a database's and a row's document: `props`, `views`, `values`.
fn database_state(write: impl FnOnce(&mut yrs::TransactionMut<'_>, &MapRef, &MapRef, &MapRef)) -> Vec<u8> {
    let doc = Doc::new();
    let props = doc.get_or_insert_map("props");
    let views = doc.get_or_insert_map("views");
    let values = doc.get_or_insert_map("values");
    let mut txn = doc.transact_mut();
    write(&mut txn, &props, &views, &values);
    drop(txn);
    let read = doc.transact();
    read.encode_state_as_update_v1(&StateVector::default())
}

/// The copy of `state` as its own page, no other page in the set.
fn copied_alone(state: &[u8]) -> erris::Result<crate::copy::Copied> {
    let remap = no_remap();
    let blocks = own_ids(state)?;
    copy_update(
        state,
        &CopySpec { title: None, remap: &remap, top: PAGE, page: PAGE, blocks: &blocks, keep_lock: true, row: None },
    )
}

/// A database's properties and views go with its copy under their own ids, a property, an option or a view marked
/// deleted left behind, a view's columns and filter as they stand.
/// Mutation this catches: `props` or `views` not copied; their ids drawn anew (the rows' values, copied apart, would
/// name properties the copy lacks); a deleted property, option or view carried; a nested map (options, columns) not
/// copied; a plain value (a filter) dropped.
#[test]
fn a_databases_properties_and_views_are_copied_under_their_ids() -> erris::Result<()> {
    let filter = object(&[("op", Any::from("and")), ("items", Any::from(Vec::<Any>::new()))]);
    let state = database_state(|txn, props, views, _values| {
        let status = props.insert(txn, "p1", MapPrelim::default());
        status.insert(txn, "name", "Status");
        status.insert(txn, "type", "status");
        status.insert(txn, "pos", "a0");
        let options = status.insert(txn, "options", MapPrelim::default());
        let todo = options.insert(txn, "o1", MapPrelim::default());
        todo.insert(txn, "name", "To do");
        todo.insert(txn, "group", "todo");
        let gone_option = options.insert(txn, "o2", MapPrelim::default());
        gone_option.insert(txn, "name", "Old");
        gone_option.insert(txn, "deleted", true);
        let gone = props.insert(txn, "p2", MapPrelim::default());
        gone.insert(txn, "name", "Old");
        gone.insert(txn, "deleted", true);
        let table = views.insert(txn, "v1", MapPrelim::default());
        table.insert(txn, "kind", "table");
        table.insert(txn, "filter", filter.clone());
        let cols = table.insert(txn, "cols", MapPrelim::default());
        let title = cols.insert(txn, "title", MapPrelim::default());
        title.insert(txn, "width", 240.0_f64);
        let old_view = views.insert(txn, "v2", MapPrelim::default());
        old_view.insert(txn, "deleted", true);
    });
    let copied = copied_alone(&state)?;
    let update = be::some!(copied.update, "a database copies to an update")?;
    let doc = load(&update)?;
    let txn = doc.transact();
    let props = be::some!(txn.get_map("props"), "the copy holds the properties")?;
    let views = be::some!(txn.get_map("views"), "the copy holds the views")?;
    let keys = |map: &MapRef| -> HashSet<String> { map.keys(&txn).map(str::to_owned).collect() };
    be::eq!(keys(&props), HashSet::from(["p1".to_owned()]), "the live property under its own id, the deleted left")?;
    be::eq!(keys(&views), HashSet::from(["v1".to_owned()]), "the live view under its own id, the deleted left")?;
    let status = be::some!(map_at(&props, &txn, "p1"), "the property is a map")?;
    be::eq!(status.get(&txn, "type"), Some(Out::Any(Any::from("status"))), "its fields as they stand")?;
    let options = be::some!(map_at(&status, &txn, "options"), "its options are a map")?;
    be::eq!(keys(&options), HashSet::from(["o1".to_owned()]), "the live option alone, under its id")?;
    let todo = be::some!(map_at(&options, &txn, "o1"), "the option is a map")?;
    be::eq!(todo.get(&txn, "group"), Some(Out::Any(Any::from("todo"))), "the option's fields")?;
    let table = be::some!(map_at(&views, &txn, "v1"), "the view is a map")?;
    be::eq!(table.get(&txn, "filter"), Some(Out::Any(filter)), "the view's filter as it stands")?;
    let cols = be::some!(map_at(&table, &txn, "cols"), "the view's columns")?;
    let title = be::some!(map_at(&cols, &txn, "title"), "the title column's settings")?;
    be::eq!(title.get(&txn, "width"), Some(Out::Any(Any::from(240.0_f64))), "its width")?;
    Ok(())
}

/// A row's values go with its copy as they stand, under their properties' ids, and a copy holding nothing else is
/// still a copy.
/// Mutation this catches: `values` not copied; a copy holding only values answered as nothing written (the row's
/// copy would lose them all); a value rewritten on the way.
#[test]
fn a_rows_values_are_copied_and_count_as_written() -> erris::Result<()> {
    let text = object(&[("text", Any::from("Call back"))]);
    let date = object(&[("date", Any::from("2026-12-25")), ("end", Any::from("2026-12-26"))]);
    let state = database_state(|txn, _props, _views, values| {
        values.insert(txn, "p1", text.clone());
        values.insert(txn, "p9", date.clone());
    });
    let copied = copied_alone(&state)?;
    let update = be::some!(copied.update, "a row with only values copies to an update")?;
    let doc = load(&update)?;
    let txn = doc.transact();
    let values = be::some!(txn.get_map("values"), "the copy holds the values")?;
    be::eq!(values.get(&txn, "p1"), Some(Out::Any(text)), "a text value as it stands")?;
    be::eq!(values.get(&txn, "p9"), Some(Out::Any(date)), "a date value under its property's id")?;
    be::eq!(values.len(&txn), 2, "nothing else")?;
    be::none!(txn.get_map("props"), "a row gains no root it did not hold")?;
    Ok(())
}

/// A value of a database's roots the copy cannot carry refuses it, as a page-wide field does.
/// Mutation this catches: a shared type under `values` (a map, a text) copied or dropped without a word; a text in a
/// property dropped; an array in a view dropped.
#[test]
fn a_database_value_the_copy_cannot_carry_refuses_it() -> erris::Result<()> {
    let map_value = database_state(|txn, _props, _views, values| {
        values.insert(txn, "p1", MapPrelim::default());
    });
    be::sure!(copied_alone(&map_value).is_err(), "a map among a row's values refuses the copy")?;
    let text_value = database_state(|txn, _props, _views, values| {
        values.insert(txn, "p1", TextPrelim::new("typed"));
    });
    be::sure!(copied_alone(&text_value).is_err(), "a text among a row's values refuses the copy")?;
    let text_prop = database_state(|txn, props, _views, _values| {
        let prop = props.insert(txn, "p1", MapPrelim::default());
        prop.insert(txn, "name", TextPrelim::new("Status"));
    });
    be::sure!(copied_alone(&text_prop).is_err(), "a text in a property refuses the copy")?;
    let array_view = database_state(|txn, _props, views, _values| {
        let view = views.insert(txn, "v1", MapPrelim::default());
        view.insert(txn, "sorts", ArrayPrelim::default());
    });
    be::sure!(copied_alone(&array_view).is_err(), "an array in a view refuses the copy")?;
    Ok(())
}

/// A database block opens its database as a sub-page block opens its page: a database of the copied set is named by
/// its copy, one outside it keeps its id; its place among the database's views (D-056) goes with it as it is.
/// Mutation this catches: the re-pointing of `page` limited to the type `page`, leaving a copied page's database
/// block opening the original database; the block's `set` left behind, so the copy shows the database's own views.
#[test]
fn a_database_block_names_the_databases_copy() -> erris::Result<()> {
    let inside = Uuid::from_u128(0xd1);
    let inside_copy = Uuid::from_u128(0xd2);
    let outside = Uuid::from_u128(0xd3);
    let remap = HashMap::from([(inside, inside_copy)]);
    let mut copied_db = src("da", "a0", "database", "");
    copied_db.fields.push(("page", Any::from(inside.to_string())));
    copied_db.fields.push(("set", Any::from("Ab3_-xYz09Qw")));
    let mut other_db = src("db", "a1", "database", "");
    other_db.fields.push(("page", Any::from(outside.to_string())));
    let state = source("", None, &[copied_db, other_db]);
    let blocks = own_ids(&state)?;

    let copied = copy_update(
        &state,
        &CopySpec { title: None, remap: &remap, top: PAGE, page: PAGE, blocks: &blocks, keep_lock: true, row: None },
    )?;
    let update = be::some!(copied.update, "the copy writes an update")?;
    let copy = read_doc(&update)?;
    let pages: Vec<Option<&Any>> = copy.blocks.iter().map(|block| block.fields.get("page")).collect();
    be::eq!(
        &pages,
        &vec![Some(&Any::from(inside_copy.to_string())), Some(&Any::from(outside.to_string()))],
        "the database of the set is named by its copy; the other keeps its id"
    )?;
    let sets: Vec<Option<&Any>> = copy.blocks.iter().map(|block| block.fields.get("set")).collect();
    be::eq!(&sets, &vec![Some(&Any::from("Ab3_-xYz09Qw")), None], "the place goes with its block")?;
    Ok(())
}

/// A relation (D-055) names the copies of the pages copied with it: in a property's `target`, a database copied along
/// or the database itself; in a row's `rows` value, a row copied along. A page outside the set, a row in the trash
/// which no copy is made of, `mirror`, and a page's id written anywhere else stay as they were; a value none of whose
/// ids change is written as it stood.
/// Mutation this catches: `target` or `rows` copied as they stood; every id dropped or re-pointed though the set does
/// not hold it; `mirror`, an option's or a view's key named `target`, or a text that spells an id taken for a relation.
#[test]
fn a_relation_names_the_copies_of_the_pages_copied_with_it() -> erris::Result<()> {
    let page_copy = Uuid::from_u128(0x9b9e);
    let along = Uuid::from_u128(0xa1);
    let along_copy = Uuid::from_u128(0xa2);
    let outside = Uuid::from_u128(0xa3);
    let row = Uuid::from_u128(0xb1);
    let row_copy = Uuid::from_u128(0xb2);
    let trashed = Uuid::from_u128(0xb3);
    let remap = HashMap::from([(PAGE, page_copy), (along, along_copy), (row, row_copy)]);
    let id = |uuid: Uuid| Any::from(uuid.to_string());
    let rows = |ids: &[Uuid]| object(&[("rows", Any::from(ids.iter().map(|one| id(*one)).collect::<Vec<Any>>()))]);
    let untouched = rows(&[outside, trashed]);
    let spelled = object(&[("text", id(row))]);
    let state = database_state(|txn, props, views, values| {
        for (key, target, mirror) in
            [("self", PAGE, None), ("along", along, None), ("out", outside, None), ("back", along, Some("m1"))]
        {
            let property = props.insert(txn, key, MapPrelim::default());
            property.insert(txn, "type", "relation");
            property.insert(txn, "target", target.to_string());
            if let Some(mirror) = mirror {
                property.insert(txn, "mirror", mirror);
            }
        }
        let select = props.insert(txn, "sel", MapPrelim::default());
        let options = select.insert(txn, "options", MapPrelim::default());
        let option = options.insert(txn, "o1", MapPrelim::default());
        option.insert(txn, "target", along.to_string());
        let view = views.insert(txn, "v1", MapPrelim::default());
        view.insert(txn, "target", along.to_string());
        values.insert(txn, "self", rows(&[row, trashed]));
        values.insert(txn, "out", untouched.clone());
        values.insert(txn, "note", spelled.clone());
    });
    let blocks = own_ids(&state)?;
    let spec =
        CopySpec { title: None, remap: &remap, top: PAGE, page: PAGE, blocks: &blocks, keep_lock: true, row: None };
    let copied = copy_update(&state, &spec)?;
    let update = be::some!(copied.update, "the copy holds something")?;
    let doc = load(&update)?;
    let txn = doc.transact();
    let props = be::some!(txn.get_map("props"), "the copy holds the properties")?;
    let key_of = |map: &MapRef, key: &str| map.get(&txn, key);
    let target_of = |prop: &str| map_at(&props, &txn, prop).and_then(|property| key_of(&property, "target"));
    be::eq!(target_of("self"), Some(Out::Any(id(page_copy))), "a relation to itself names the copy")?;
    be::eq!(target_of("along"), Some(Out::Any(id(along_copy))), "one to a database copied along, its copy")?;
    be::eq!(target_of("out"), Some(Out::Any(id(outside))), "one to a database outside, that database")?;
    be::eq!(target_of("back"), Some(Out::Any(id(along_copy))), "the other side reads the copy")?;
    let back = be::some!(map_at(&props, &txn, "back"), "the other side")?;
    be::eq!(key_of(&back, "mirror"), Some(Out::Any(Any::from("m1"))), "and keeps the relation it reads")?;
    let select = be::some!(map_at(&props, &txn, "sel"), "the select")?;
    let options = be::some!(map_at(&select, &txn, "options"), "its options")?;
    let option = be::some!(map_at(&options, &txn, "o1"), "its option")?;
    be::eq!(key_of(&option, "target"), Some(Out::Any(id(along))), "an option's key is no relation's")?;
    let views = be::some!(txn.get_map("views"), "the copy holds the views")?;
    let view = be::some!(map_at(&views, &txn, "v1"), "the view")?;
    be::eq!(key_of(&view, "target"), Some(Out::Any(id(along))), "nor is a view's")?;
    let values = be::some!(txn.get_map("values"), "the copy holds the values")?;
    be::eq!(key_of(&values, "self"), Some(Out::Any(rows(&[row_copy, trashed]))), "a row copied along, its copy")?;
    be::eq!(key_of(&values, "out"), Some(Out::Any(untouched)), "a value whose ids stay, as it stood")?;
    be::eq!(key_of(&values, "note"), Some(Out::Any(spelled)), "a text spelling an id, as it stood")?;
    Ok(())
}

/// The pages a button's steps name (D-071) name the copies of those copied with it, as a relation's values do: the
/// database a step adds to or reads, the database itself, the page it opens, the rows a set writes, the related row
/// its filter names, in a nested filter too. A page outside the set, and every other key of a step, stay as they were.
/// Mutation this catches: a step's `db`, `page` or `filter` copied as it stood; a set's `value.rows` left naming the
/// original's rows; an id outside the set re-pointed; a step's other keys (its `text`, `target`) read as pages.
#[test]
fn a_buttons_steps_name_the_copies_of_the_pages_copied_with_it() -> erris::Result<()> {
    let page_copy = Uuid::from_u128(0x9b9e);
    let along = Uuid::from_u128(0xa1);
    let along_copy = Uuid::from_u128(0xa2);
    let outside = Uuid::from_u128(0xa3);
    let row = Uuid::from_u128(0xb1);
    let row_copy = Uuid::from_u128(0xb2);
    let remap = HashMap::from([(PAGE, page_copy), (along, along_copy), (row, row_copy)]);
    let id = |uuid: Uuid| Any::from(uuid.to_string());
    let condition =
        |value: Uuid| object(&[("prop", Any::from("rel")), ("is", Any::from("contains")), ("value", id(value))]);
    let filter_of = |first: Uuid, nested: Uuid| {
        let inner = object(&[("op", Any::from("or")), ("items", Any::from(vec![condition(nested)]))]);
        object(&[("op", Any::from("and")), ("items", Any::from(vec![condition(first), inner]))])
    };
    let set_of = |ids: &[Uuid]| {
        let rows = object(&[("rows", Any::from(ids.iter().map(|one| id(*one)).collect::<Vec<Any>>()))]);
        object(&[("value", rows), ("mode", Any::from("add"))])
    };
    let plus = object(&[("plus", Any::from(1.0_f64))]);
    let state = database_state(|txn, props, _views, _values| {
        let button = props.insert(txn, "btn", MapPrelim::default());
        button.insert(txn, "type", "button");
        let steps = button.insert(txn, "steps", MapPrelim::default());
        let add = steps.insert(txn, "s1", MapPrelim::default());
        add.insert(txn, "kind", "add");
        add.insert(txn, "db", along.to_string());
        let out = steps.insert(txn, "s2", MapPrelim::default());
        out.insert(txn, "kind", "add");
        out.insert(txn, "db", outside.to_string());
        let open = steps.insert(txn, "s3", MapPrelim::default());
        open.insert(txn, "kind", "open");
        open.insert(txn, "target", "page");
        open.insert(txn, "page", row.to_string());
        let edit = steps.insert(txn, "s4", MapPrelim::default());
        edit.insert(txn, "kind", "edit");
        edit.insert(txn, "target", "db");
        edit.insert(txn, "db", PAGE.to_string());
        edit.insert(txn, "filter", filter_of(row, outside));
        let sets = edit.insert(txn, "sets", MapPrelim::default());
        sets.insert(txn, "rel", set_of(&[row, outside]));
        sets.insert(txn, "num", plus.clone());
        let ask = steps.insert(txn, "s5", MapPrelim::default());
        ask.insert(txn, "kind", "ask");
        ask.insert(txn, "text", row.to_string());
    });
    let blocks = own_ids(&state)?;
    let spec =
        CopySpec { title: None, remap: &remap, top: PAGE, page: PAGE, blocks: &blocks, keep_lock: true, row: None };
    let copied = copy_update(&state, &spec)?;
    let update = be::some!(copied.update, "the copy holds something")?;
    let doc = load(&update)?;
    let txn = doc.transact();
    let props = be::some!(txn.get_map("props"), "the copy holds the properties")?;
    let button = be::some!(map_at(&props, &txn, "btn"), "the button")?;
    let steps = be::some!(map_at(&button, &txn, "steps"), "its steps")?;
    let step = |key: &str| map_at(&steps, &txn, key);
    let key_of = |step: Option<MapRef>, key: &str| step.and_then(|one| one.get(&txn, key));
    be::eq!(key_of(step("s1"), "db"), Some(Out::Any(id(along_copy))), "a database copied along, its copy")?;
    be::eq!(key_of(step("s2"), "db"), Some(Out::Any(id(outside))), "one outside, that database")?;
    be::eq!(key_of(step("s3"), "page"), Some(Out::Any(id(row_copy))), "the page opened, its copy")?;
    be::eq!(key_of(step("s3"), "target"), Some(Out::Any(Any::from("page"))), "the kind of target as it stood")?;
    be::eq!(key_of(step("s4"), "db"), Some(Out::Any(id(page_copy))), "this database, its copy")?;
    be::eq!(key_of(step("s4"), "filter"), Some(Out::Any(filter_of(row_copy, outside))), "the filter's related row")?;
    let sets = be::some!(step("s4").and_then(|one| map_at(&one, &txn, "sets")), "the step's sets")?;
    be::eq!(sets.get(&txn, "rel"), Some(Out::Any(set_of(&[row_copy, outside]))), "the rows a set writes")?;
    be::eq!(sets.get(&txn, "num"), Some(Out::Any(plus)), "a set naming no page, as it stood")?;
    be::eq!(key_of(step("s5"), "text"), Some(Out::Any(id(row))), "a question spelling an id, as it stood")?;
    Ok(())
}

/// A view's filter (D-054) that names a related row names its copy when the row is copied along, in a nested group
/// too; a row outside the set, and a condition on anything but a row, stay.
/// Mutation this catches: a view's filter copied as it stood, so the copy's view shows the original's related rows; a
/// condition's value re-pointed though the set does not hold it.
#[test]
fn a_views_filter_names_the_copy_of_a_related_row() -> erris::Result<()> {
    let row = Uuid::from_u128(0xb1);
    let row_copy = Uuid::from_u128(0xb2);
    let outside = Uuid::from_u128(0xa3);
    let remap = HashMap::from([(PAGE, Uuid::from_u128(0x9b9e)), (row, row_copy)]);
    let condition =
        |prop: &str, value: Any| object(&[("prop", Any::from(prop)), ("is", Any::from("contains")), ("value", value)]);
    let filter_of = |first: Uuid| {
        let inner = object(&[
            ("op", Any::from("or")),
            ("items", Any::from(vec![condition("rel", Any::from(outside.to_string()))])),
        ]);
        let items = vec![condition("rel", Any::from(first.to_string())), condition("name", Any::from("Plan")), inner];
        object(&[("op", Any::from("and")), ("items", Any::from(items))])
    };
    let state = database_state(|txn, _props, views, _values| {
        let view = views.insert(txn, "v1", MapPrelim::default());
        view.insert(txn, "filter", filter_of(row));
    });
    let blocks = own_ids(&state)?;
    let spec =
        CopySpec { title: None, remap: &remap, top: PAGE, page: PAGE, blocks: &blocks, keep_lock: true, row: None };
    let copied = copy_update(&state, &spec)?;
    let update = be::some!(copied.update, "the copy holds something")?;
    let doc = load(&update)?;
    let txn = doc.transact();
    let views = be::some!(txn.get_map("views"), "the copy holds the views")?;
    let view = be::some!(map_at(&views, &txn, "v1"), "the view")?;
    be::eq!(view.get(&txn, "filter"), Some(Out::Any(filter_of(row_copy))), "the related row copied along, its copy")?;
    Ok(())
}

/// A database's automations (D-069) go with its copy under their ids, a deleted one left behind, their sets as they
/// stand but for the rows a set's value names, which name their copies as a relation's values do.
/// Mutation this catches: `automations` not copied (a copy of the database losing them); a deleted automation carried;
/// a set naming a row copied along left naming the original's.
#[test]
fn a_databases_automations_go_with_its_copy() -> erris::Result<()> {
    let row = Uuid::from_u128(0xb1);
    let row_copy = Uuid::from_u128(0xb2);
    let remap = HashMap::from([(PAGE, Uuid::from_u128(0x9b9e)), (row, row_copy)]);
    let done = object(&[("value", object(&[("check", Any::Bool(true))]))]);
    let linked = |one: Uuid| object(&[("value", object(&[("rows", Any::from(vec![Any::from(one.to_string())]))]))]);
    let on = object(&[("prop", Any::from("status"))]);
    let doc = Doc::new();
    let automations = doc.get_or_insert_map("automations");
    {
        let mut txn = doc.transact_mut();
        let live = automations.insert(&mut txn, "a1", MapPrelim::default());
        live.insert(&mut txn, "name", "Close");
        live.insert(&mut txn, "pos", "a0");
        live.insert(&mut txn, "on", on.clone());
        let sets = live.insert(&mut txn, "sets", MapPrelim::default());
        sets.insert(&mut txn, "done", done.clone());
        sets.insert(&mut txn, "rel", linked(row));
        let gone = automations.insert(&mut txn, "a2", MapPrelim::default());
        gone.insert(&mut txn, "deleted", true);
    }
    let state = doc.transact().encode_state_as_update_v1(&StateVector::default());
    let blocks = own_ids(&state)?;
    let spec =
        CopySpec { title: None, remap: &remap, top: PAGE, page: PAGE, blocks: &blocks, keep_lock: true, row: None };
    let copied = copy_update(&state, &spec)?;
    let update = be::some!(copied.update, "a database with automations copies to an update")?;
    let copy = load(&update)?;
    let txn = copy.transact();
    let automations = be::some!(txn.get_map("automations"), "the copy holds the automations")?;
    let keys: HashSet<String> = automations.keys(&txn).map(str::to_owned).collect();
    be::eq!(keys, HashSet::from(["a1".to_owned()]), "the live automation under its id, the deleted left")?;
    let live = be::some!(map_at(&automations, &txn, "a1"), "the automation")?;
    be::eq!(live.get(&txn, "on"), Some(Out::Any(on)), "its trigger as it stands")?;
    let sets = be::some!(map_at(&live, &txn, "sets"), "its sets")?;
    be::eq!(sets.get(&txn, "done"), Some(Out::Any(done)), "a set naming no page, as it stood")?;
    be::eq!(sets.get(&txn, "rel"), Some(Out::Any(linked(row_copy))), "a row copied along, its copy")?;
    Ok(())
}

/// The sections of a database's rows' pages (D-070) go with its copy under their ids, which its properties name, a
/// deleted one left behind.
/// Mutation this catches: `sections` not copied (every property of the copy falling to the first group of its rows'
/// pages); a deleted section carried.
#[test]
fn a_databases_sections_go_with_its_copy() -> erris::Result<()> {
    let doc = Doc::new();
    let sections = doc.get_or_insert_map("sections");
    {
        let mut txn = doc.transact_mut();
        let live = sections.insert(&mut txn, "s1", MapPrelim::default());
        live.insert(&mut txn, "name", "Money");
        live.insert(&mut txn, "pos", "a0");
        let gone = sections.insert(&mut txn, "s2", MapPrelim::default());
        gone.insert(&mut txn, "deleted", true);
    }
    let state = doc.transact().encode_state_as_update_v1(&StateVector::default());
    let blocks = own_ids(&state)?;
    let remap = HashMap::from([(PAGE, Uuid::from_u128(0x9b9e))]);
    let spec =
        CopySpec { title: None, remap: &remap, top: PAGE, page: PAGE, blocks: &blocks, keep_lock: true, row: None };
    let copied = copy_update(&state, &spec)?;
    let update = be::some!(copied.update, "a database with sections copies to an update")?;
    let copy = load(&update)?;
    let txn = copy.transact();
    let sections = be::some!(txn.get_map("sections"), "the copy holds the sections")?;
    let keys: HashSet<String> = sections.keys(&txn).map(str::to_owned).collect();
    be::eq!(keys, HashSet::from(["s1".to_owned()]), "the live section under its id, the deleted left")?;
    let live = be::some!(map_at(&sections, &txn, "s1"), "the section")?;
    be::eq!(live.get(&txn, "name"), Some(Out::Any(Any::from("Money"))), "its name")?;
    Ok(())
}

/// A row copied alone, related to itself and to a page under it that goes with it: its copy names the row it was made
/// from, as every other related row, and the copy of the page under it.
/// Mutation this catches: the page copied re-pointed at its own copy, so that the copy is related to itself and no more
/// to the row the original was related to.
#[test]
fn a_row_copied_alone_stays_related_to_the_rows_it_was() -> erris::Result<()> {
    let under = Uuid::from_u128(0xc1);
    let under_copy = Uuid::from_u128(0xc2);
    let remap = HashMap::from([(PAGE, Uuid::from_u128(0x9b9e)), (under, under_copy)]);
    let rows = |ids: &[Uuid]| {
        let ids: Vec<Any> = ids.iter().map(|one| Any::from(one.to_string())).collect();
        object(&[("rows", Any::from(ids))])
    };
    let state = database_state(|txn, _props, _views, values| {
        values.insert(txn, "self", rows(&[PAGE, under]));
    });
    let blocks = own_ids(&state)?;
    let spec =
        CopySpec { title: None, remap: &remap, top: PAGE, page: PAGE, blocks: &blocks, keep_lock: true, row: None };
    let copied = copy_update(&state, &spec)?;
    let update = be::some!(copied.update, "the copy holds something")?;
    let doc = load(&update)?;
    let txn = doc.transact();
    let values = be::some!(txn.get_map("values"), "the copy holds the values")?;
    be::eq!(
        values.get(&txn, "self"),
        Some(Out::Any(rows(&[PAGE, under_copy]))),
        "the row itself, and the page's copy"
    )?;
    Ok(())
}

/// A files value (D-059) goes with a row's copy as it stands: its uploads and links in their order, names, types and
/// sizes, the same upload twice under two names; nothing is uploaded again, the copy names the same files.
/// Mutation this catches: a value holding a list of maps dropped or flattened on the way; the files reordered or one of
/// two equal sources taken for a repeat and dropped; a size written as another number.
#[test]
fn a_files_value_is_copied_as_it_stands() -> erris::Result<()> {
    let asset = format!("asset:{}", "0a".repeat(32));
    let file = |src: &str, name: &str, typed: Option<(&str, f64)>| {
        let mut pairs = vec![("src", Any::from(src)), ("name", Any::from(name))];
        if let Some((media_type, size)) = typed {
            pairs.push(("type", Any::from(media_type)));
            pairs.push(("size", Any::from(size)));
        }
        object(&pairs)
    };
    let files = object(&[(
        "files",
        Any::from(vec![
            file(&asset, "plan.pdf", Some(("application/pdf", 3_000_000_000.0))),
            file("https://example.com/a.png", "a.png", None),
            file(&asset, "plan, again.pdf", Some(("application/pdf", 3_000_000_000.0))),
        ]),
    )]);
    let state = database_state(|txn, _props, _views, values| {
        values.insert(txn, "f1", files.clone());
    });
    let copied = copied_alone(&state)?;
    let update = be::some!(copied.update, "a row with a files value copies to an update")?;
    let doc = load(&update)?;
    let txn = doc.transact();
    let values = be::some!(txn.get_map("values"), "the copy holds the values")?;
    be::eq!(values.get(&txn, "f1"), Some(Out::Any(files)), "the files as they stand, in their order")?;
    Ok(())
}

/// A row started from a row template (D-060) takes none of the template's title, keeps its values where none is given
/// and takes the values given over them; a database's default template names its copy when the set holds it, and the
/// original otherwise.
/// Mutation this catches: the template's title written into the row; the values given dropped, written under the
/// template's or only where the template holds none; `row_template` copied as it stood, or re-pointed though the set
/// does not hold it.
#[test]
fn a_row_from_a_template_is_untitled_and_takes_the_values_given() -> erris::Result<()> {
    let kept = object(&[("text", Any::from("kept"))]);
    let over = object(&[("text", Any::from("theirs"))]);
    let doc = Doc::new();
    let title = doc.get_or_insert_text("title");
    let values = doc.get_or_insert_map("values");
    {
        let mut txn = doc.transact_mut();
        title.push(&mut txn, "Bug report");
        values.insert(&mut txn, "p1", kept.clone());
        values.insert(&mut txn, "p2", over);
    }
    let state = doc.transact().encode_state_as_update_v1(&StateVector::default());
    let remap = no_remap();
    let blocks = own_ids(&state)?;
    let given = [
        ("p2".to_owned(), model::values::Value::Text("given".to_owned())),
        ("p3".to_owned(), model::values::Value::Number(2.0)),
    ];
    let spec = CopySpec {
        title: None,
        remap: &remap,
        top: PAGE,
        page: PAGE,
        blocks: &blocks,
        keep_lock: false,
        row: Some(&given),
    };
    let copied = copy_update(&state, &spec)?;
    be::eq!(copied.title.as_str(), "", "the row is untitled")?;
    let update = be::some!(copied.update, "the row's copy writes an update")?;
    let doc = load(&update)?;
    let txn = doc.transact();
    let values = be::some!(txn.get_map("values"), "the row holds values")?;
    be::eq!(values.get(&txn, "p1"), Some(Out::Any(kept)), "the template's value where none is given")?;
    let given_text = object(&[("text", Any::from("given"))]);
    be::eq!(values.get(&txn, "p2"), Some(Out::Any(given_text)), "the value given over the template's")?;
    let number = object(&[("number", Any::from(2_i64))]);
    be::eq!(values.get(&txn, "p3"), Some(Out::Any(number)), "and one the template has not")?;

    let template = Uuid::from_u128(0x7e);
    let copy = Uuid::from_u128(0x7f);
    let database = Doc::new();
    let page = database.get_or_insert_map("page");
    page.insert(&mut database.transact_mut(), "row_template", template.to_string());
    let state = database.transact().encode_state_as_update_v1(&StateVector::default());
    let default_of = |remap: &HashMap<Uuid, Uuid>| -> erris::Result<Option<Out>> {
        let spec = CopySpec { title: None, remap, top: PAGE, page: PAGE, blocks: &blocks, keep_lock: true, row: None };
        let update = be::some!(copy_update(&state, &spec)?.update, "the database's copy")?;
        let doc = load(&update)?;
        let page = doc.get_or_insert_map("page");
        let txn = doc.transact();
        erris::Result::Ok(page.get(&txn, "row_template"))
    };
    let with_template = HashMap::from([(PAGE, PAGE), (template, copy)]);
    be::eq!(default_of(&with_template)?, Some(Out::Any(Any::from(copy.to_string()))), "the default names its copy")?;
    let alone = HashMap::from([(PAGE, PAGE)]);
    be::eq!(default_of(&alone)?, Some(Out::Any(Any::from(template.to_string()))), "or the template left behind")?;
    Ok(())
}
