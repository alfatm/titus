//! What a page links to, read from documents built as the editor writes them: every place a reader sees a link,
//! and the places a reader never sees one. Plain `#[test]`s — nothing here needs a database.

use crate::links::{Kind, Link, links};
use crate::text;
use erris::be;
use erris::prelude::*;
use std::collections::BTreeSet;
use uuid::Uuid;
use yrs::{Doc, Map, MapPrelim, MapRef, TextPrelim, Transact, TransactionMut};

const T1: &str = "0c5e1a3e-6f1b-4c2d-9a7e-3b8f2d1c4e5a";
const T2: &str = "1d6f2b4f-7a2c-4d3e-8b8f-4c9a3e2d5f6b";
const T3: &str = "2e7a3c5a-8b3d-4e4f-9c9a-5dab4f3e6a7c";

/// One block as the editor writes it: `pos`, `type` and the shared `html`.
fn block(root: &MapRef, txn: &mut TransactionMut<'_>, id: &str, pos: &str, kind: &str, html: &str) -> MapRef {
    let entry = root.insert(txn, id, MapPrelim::default());
    entry.insert(txn, "pos", pos);
    entry.insert(txn, "type", kind);
    entry.insert(txn, "html", TextPrelim::new(html));
    entry
}

/// A table block and its initially empty column and row maps.
fn table(root: &MapRef, txn: &mut TransactionMut<'_>, id: &str, pos: &str) -> (MapRef, MapRef) {
    let block = block(root, txn, id, pos, "table", "");
    let cols = block.insert(txn, "cols", MapPrelim::default());
    let rows = block.insert(txn, "rows", MapPrelim::default());
    (cols, rows)
}

/// Insert one positioned row or column.
fn entry(entries: &MapRef, txn: &mut TransactionMut<'_>, id: &str, pos: &str, deleted: bool) -> MapRef {
    let map = entries.insert(txn, id, MapPrelim::default());
    map.insert(txn, "pos", pos);
    if deleted {
        map.insert(txn, "deleted", true);
    }
    map
}

/// An uploaded file's `src`: `asset:` and `digit` 64 times.
fn asset_src(digit: char) -> String {
    format!("asset:{}", digit.to_string().repeat(64))
}

/// A page holding every form a reader sees: a paragraph with a mention, a block mention, an address with a
/// block and the mention again; a picture whose caption mentions another page and whose `src` is an uploaded
/// file; a file with an uploaded `src`; a page block; a table whose live cell holds a block mention.
fn linked_doc() -> Doc {
    let doc = Doc::new();
    // The root before the transaction: `get_or_insert_map` takes a write transaction of its own.
    let root = doc.get_or_insert_map("blocks");
    let mut txn = doc.transact_mut();
    let paragraph = format!(
        concat!(
            r##"<a href="#p/{T1}" data-page="{T1}">m</a> <a href="#p/{T1}/b/tb">b</a> "##,
            r##"<a href="https://h.test/p/{T1}#tb">u</a> <a href="#p/{T1}">again</a>"##,
        ),
        T1 = T1
    );
    block(&root, &mut txn, "b-par", "p0", "p", &paragraph);
    let image = block(&root, &mut txn, "b-img", "p1", "image", &format!(r##"see <a href="#p/{T2}">t2</a>"##));
    image.insert(&mut txn, "src", asset_src('a'));
    let file = block(&root, &mut txn, "b-file", "p2", "file", "");
    file.insert(&mut txn, "name", "plan.pdf");
    file.insert(&mut txn, "src", asset_src('b'));
    let sub = block(&root, &mut txn, "b-sub", "p3", "page", "");
    sub.insert(&mut txn, "page", T3);
    let (cols, rows) = table(&root, &mut txn, "b-tab", "p4");
    entry(&cols, &mut txn, "c1", "a0", false);
    let row = entry(&rows, &mut txn, "r1", "a0", false);
    let cells = row.insert(&mut txn, "cells", MapPrelim::default());
    cells.insert(&mut txn, "c1", TextPrelim::new(format!(r##"<a href="#p/{T1}/b/tc">x</a>"##)));
    drop(txn);
    doc
}

/// A link to a page, with maybe a block of it.
fn to_page(block: &str, kind: Kind, page: &str, target_block: Option<&str>) -> erris::Result<Link> {
    Ok(Link {
        block: block.to_owned(),
        kind,
        page: Some(Uuid::try_parse(page)?),
        target_block: target_block.map(str::to_owned),
        asset: None,
    })
}

/// A link to an uploaded file whose id is `digit` 64 times.
fn to_asset(block: &str, digit: char) -> Link {
    Link {
        block: block.to_owned(),
        kind: Kind::Asset,
        page: None,
        target_block: None,
        asset: Some(digit.to_string().repeat(64)),
    }
}

/// Every place a reader sees a link is read, each link once, in the derived order.
///
/// Mutation this catches: a place not read (a picture's caption, a table's cells, a page block, an uploaded
/// file); a duplicate kept (the unique index would fail the reindex); the block an address names dropped.
#[test]
fn every_form_a_reader_sees_is_a_link() -> erris::Result<()> {
    let doc = linked_doc();
    let mut wanted = vec![
        to_page("b-par", Kind::Mention, T1, None)?,
        to_page("b-par", Kind::BlockMention, T1, Some("tb"))?,
        to_page("b-par", Kind::Url, T1, Some("tb"))?,
        to_page("b-img", Kind::Mention, T2, None)?,
        to_asset("b-img", 'a'),
        to_asset("b-file", 'b'),
        to_page("b-sub", Kind::PageBlock, T3, None)?,
        to_page("b-tab", Kind::BlockMention, T1, Some("tc"))?,
    ];
    wanted.sort();
    be::eq!(links(&doc), wanted, "every link a reader sees, once each, sorted")?;
    Ok(())
}

/// Text a reader never sees, and fields no type shows as a link, link nothing.
///
/// Mutation this catches: the hidden `html` of a divider or a page block read; a deleted block, a deleted row or
/// a deleted column read; any type's `src` read, or an `src` that is not exactly `asset:` and 64 lower-case hex
/// digits; a page block's `page` taken without checking it is a page id.
#[test]
fn hidden_text_and_dead_cells_link_nothing() -> erris::Result<()> {
    let doc = Doc::new();
    let root = doc.get_or_insert_map("blocks");
    let mut txn = doc.transact_mut();
    let mention = format!(r##"<a href="#p/{T1}">m</a>"##);
    block(&root, &mut txn, "b-div", "p0", "divider", &mention);
    let sub = block(&root, &mut txn, "b-sub", "p1", "page", &mention);
    sub.insert(&mut txn, "page", "not-a-uuid");
    let gone = block(&root, &mut txn, "b-del", "p2", "p", &mention);
    gone.insert(&mut txn, "deleted", true);
    let (cols, rows) = table(&root, &mut txn, "b-tab", "p3");
    entry(&cols, &mut txn, "c1", "a0", false);
    entry(&cols, &mut txn, "c2", "a1", true);
    let live = entry(&rows, &mut txn, "r1", "a0", false);
    let dead = entry(&rows, &mut txn, "r2", "a1", true);
    let cells = live.insert(&mut txn, "cells", MapPrelim::default());
    cells.insert(&mut txn, "c1", TextPrelim::new("plain"));
    cells.insert(&mut txn, "c2", TextPrelim::new(mention.as_str()));
    let cells = dead.insert(&mut txn, "cells", MapPrelim::default());
    cells.insert(&mut txn, "c1", TextPrelim::new(mention.as_str()));
    let para = block(&root, &mut txn, "b-p", "p4", "p", "");
    para.insert(&mut txn, "src", asset_src('a'));
    let remote = block(&root, &mut txn, "b-remote", "p5", "image", "");
    remote.insert(&mut txn, "src", "https://h/x.png");
    let upper = block(&root, &mut txn, "b-upper", "p6", "image", "");
    upper.insert(&mut txn, "src", asset_src('A'));
    let short = block(&root, &mut txn, "b-short", "p7", "file", "");
    short.insert(&mut txn, "src", format!("asset:{}", "a".repeat(63)));
    drop(txn);
    be::eq!(links(&doc), Vec::<Link>::new(), "nothing a reader sees links anywhere")?;
    Ok(())
}

/// The media's files, a bookmark's picture and small icon are links to uploaded files, and a link in a caption of
/// any of the new cards is read as in a file's; a bookmark's `src` (a web address, even one shaped as a file's), an
/// embed's `src` and an equation's text link nothing.
///
/// Mutation this catches: a medium's `src` not read (its file reads as unused and could be swept); a bookmark's
/// `thumb` or `icon` not read; a bookmark's `src` read as a file; the caption of a new card skipped (a mention under a
/// video is no backlink).
#[test]
fn the_new_cards_link_their_files_and_their_captions() -> erris::Result<()> {
    let doc = Doc::new();
    let root = doc.get_or_insert_map("blocks");
    let mut txn = doc.transact_mut();
    let mention = format!(r##"<a href="#p/{T1}">m</a>"##);
    for (id, pos, kind, digit) in
        [("b-v", "p0", "video", 'a'), ("b-a", "p1", "audio", 'b'), ("b-pdf", "p2", "pdf", 'c')]
    {
        let media = block(&root, &mut txn, id, pos, kind, "");
        media.insert(&mut txn, "src", asset_src(digit));
    }
    let bookmark = block(&root, &mut txn, "b-bm", "p3", "bookmark", &mention);
    bookmark.insert(&mut txn, "src", asset_src('f'));
    bookmark.insert(&mut txn, "thumb", asset_src('d'));
    bookmark.insert(&mut txn, "icon", asset_src('e'));
    let embed = block(&root, &mut txn, "b-em", "p4", "embed", &mention);
    embed.insert(&mut txn, "src", asset_src('f'));
    block(&root, &mut txn, "b-eq", "p5", "equation", "x");
    drop(txn);
    let mut wanted = vec![
        to_asset("b-v", 'a'),
        to_asset("b-a", 'b'),
        to_asset("b-pdf", 'c'),
        to_asset("b-bm", 'd'),
        to_asset("b-bm", 'e'),
        to_page("b-bm", Kind::Mention, T1, None)?,
        to_page("b-em", Kind::Mention, T1, None)?,
    ];
    wanted.sort();
    be::eq!(links(&doc), wanted, "the files and the captions' links")?;
    Ok(())
}

/// Every link stands in a block `text::blocks` answers: the two walks agree on what is live.
///
/// Mutation this catches: the two walks disagreeing on what is live (the foreign key from `links` to
/// `search_blocks` would refuse the whole reindex).
#[test]
fn every_link_stands_in_a_block_the_index_keeps() -> erris::Result<()> {
    let doc = linked_doc();
    let kept: BTreeSet<String> = text::blocks(&doc).into_iter().map(|block| block.id).collect();
    let found = links(&doc);
    be::sure!(!found.is_empty(), "the document links somewhere")?;
    for link in found {
        be::sure!(kept.contains(&link.block), "`{}` links but the index keeps no row of it", link.block)?;
    }
    Ok(())
}

/// A database block links to its database as a page block links to its page, and its kept `html` links nothing; a
/// row's values link nothing, even a value whose text holds a mention.
///
/// Mutation this catches: the database block left out of the page blocks (its parent's backlinks, and a reference to
/// it labelled by the database's title, would lose it); its hidden `html` read; the values read as a block that links.
#[test]
fn a_database_block_links_its_database_and_values_link_nothing() -> erris::Result<()> {
    let doc = Doc::new();
    let root = doc.get_or_insert_map("blocks");
    let values = doc.get_or_insert_map("values");
    let mut txn = doc.transact_mut();
    let shown = block(&root, &mut txn, "d", "a0", "database", &format!(r##"<a href="#p/{T2}">hidden</a>"##));
    shown.insert(&mut txn, "page", T1);
    let mention = format!(r##"<a href="#p/{T3}">x</a>"##);
    let value: std::collections::HashMap<String, yrs::Any> =
        std::collections::HashMap::from([("text".to_owned(), yrs::Any::from(mention))]);
    values.insert(&mut txn, "p1", yrs::Any::from(value));
    drop(txn);
    let found: BTreeSet<Link> = links(&doc).into_iter().collect();
    let want: BTreeSet<Link> = BTreeSet::from([to_page("d", Kind::PageBlock, T1, None)?]);
    be::eq!(found, want, "the database it opens, nothing else")
}

/// A row's files (D-059) link the uploaded files they name under the entry of its values, each once, as a picture's
/// block does; a link to a file elsewhere, and a files value the server would not read, link nothing.
///
/// Mutation this catches: the files not read (whatever removes unused files one day would take a row's); a link's
/// address taken for an upload; a file under another block id than the entry its names give the page, which the
/// index's foreign key refuses.
#[test]
fn a_rows_files_link_their_uploads_under_its_values() -> erris::Result<()> {
    let doc = Doc::new();
    let values = doc.get_or_insert_map("values");
    let mut txn = doc.transact_mut();
    let file = |src: &str, name: &str| {
        let map: std::collections::HashMap<String, yrs::Any> = std::collections::HashMap::from([
            ("src".to_owned(), yrs::Any::from(src)),
            ("name".to_owned(), yrs::Any::from(name)),
        ]);
        yrs::Any::from(map)
    };
    let files = |items: Vec<yrs::Any>| {
        let map: std::collections::HashMap<String, yrs::Any> =
            std::collections::HashMap::from([("files".to_owned(), yrs::Any::from(items))]);
        yrs::Any::from(map)
    };
    values.insert(
        &mut txn,
        "p1",
        files(vec![
            file(&asset_src('a'), "a.png"),
            file("https://example.com/b.png", "b"),
            file(&asset_src('a'), "again"),
        ]),
    );
    values.insert(&mut txn, "p2", files(vec![file(&asset_src('c'), "c.pdf")]));
    values.insert(&mut txn, "p3", files(vec![file(&asset_src('d'), "")]));
    drop(txn);
    let found: BTreeSet<Link> = links(&doc).into_iter().collect();
    let want: BTreeSet<Link> = BTreeSet::from([to_asset(text::VALUES_ID, 'a'), to_asset(text::VALUES_ID, 'c')]);
    be::eq!(found, want, "the uploads, each once, under the values' entry")?;
    be::sure!(text::values(&doc).is_some(), "and that entry stands")
}
