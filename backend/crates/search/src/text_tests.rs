//! The port of the editor's reading: `htmlToText` with its quote-aware tag scan and entity window, the
//! document read that refuses a history with a hole in it, and the per-block text a reader sees. Plain
//! `#[test]`s — nothing here needs a database.

use crate::text::{BODY_MAX_CHARS, BlockText, VALUES_ID, blocks, document, html_to_text, values};
use erris::be;
use erris::prelude::*;
use yrs::updates::decoder::Decode;
use yrs::{Doc, GetString, Map, MapPrelim, MapRef, ReadTxn, Text, TextPrelim, Transact, TransactionMut};

/// Mutation this catches: quotes not tracked in a tag; `<br` matched without the character after it; a
/// case-sensitive `br`.
#[test]
fn html_to_text_drops_tags_and_breaks_lines() {
    assert_eq!(html_to_text("<b>Hi</b> <i>there</i>"), "Hi there");
    assert_eq!(html_to_text("a<br>b<br/>c<BR >d"), "a\nb\nc\nd");
    assert_eq!(html_to_text("a<bra>b"), "ab");
    assert_eq!(html_to_text("a<br"), "a");
    assert_eq!(html_to_text(r#"<a href="x>y">t</a>"#), "t");
    assert_eq!(html_to_text("x<b"), "x");
}

/// Mutation this catches: names outside the six decoded; a surrogate or 0 decoded (or a panic); decoding
/// across a tag.
#[test]
fn html_to_text_decodes_entities_as_the_editor_does() {
    assert_eq!(html_to_text("&amp;&lt;&gt;&quot;&apos;&nbsp;"), "&<>\"'\u{a0}");
    assert_eq!(html_to_text("&#65;&#x42;&#X43;"), "ABC");
    assert_eq!(html_to_text("&#0;&#xD800;&#1114112;"), "\u{fffd}\u{fffd}\u{fffd}");
    assert_eq!(html_to_text("&copy; &unknown;"), "&copy; &unknown;");
    assert_eq!(html_to_text("&am<b></b>p;"), "&amp;");
    assert_eq!(html_to_text("&#; & x"), "&#; & x");
    let too_long = format!("&#{};", "7".repeat(31));
    assert_eq!(html_to_text(&too_long), too_long);
}

/// One text-showing block as the editor writes it: `pos`, its `type` when it has one, and the shared
/// `html`.
fn page(root: &MapRef, txn: &mut TransactionMut<'_>, id: &str, pos: &str, kind: Option<&str>, html: &str) {
    let entry = root.insert(txn, id, MapPrelim::default());
    entry.insert(txn, "pos", pos);
    if let Some(kind) = kind {
        entry.insert(txn, "type", kind);
    }
    entry.insert(txn, "html", TextPrelim::new(html));
}

/// A table block and its initially empty column and row maps.
fn table(root: &MapRef, txn: &mut TransactionMut<'_>, id: &str) -> (MapRef, MapRef) {
    let block = root.insert(txn, id, MapPrelim::default());
    block.insert(txn, "type", "table");
    block.insert(txn, "pos", "a0");
    block.insert(txn, "html", TextPrelim::new(""));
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

/// Mutation this catches: table skipped, map iteration order or id order used instead of `(pos, id)` (the ids
/// here sort against their positions, and two columns share one position), deleted entries indexed, HTML
/// retained, or an empty or missing cell joined with an extra space (one sits between two non-empty cells).
#[test]
fn a_tables_live_cells_read_row_by_row_as_one_text() -> erris::Result<()> {
    let doc = Doc::new();
    let root = doc.get_or_insert_map("blocks");
    let mut txn = doc.transact_mut();
    let (cols, rows) = table(&root, &mut txn, "table");
    entry(&cols, &mut txn, "cz", "a0", false);
    entry(&cols, &mut txn, "cy", "a1", false);
    entry(&cols, &mut txn, "cx", "a1", false);
    entry(&cols, &mut txn, "cw", "a2", true);
    let rz = entry(&rows, &mut txn, "rz", "a0", false);
    let ry = entry(&rows, &mut txn, "ry", "a1", false);
    let rx = entry(&rows, &mut txn, "rx", "a2", true);
    let cells = rz.insert(&mut txn, "cells", MapPrelim::default());
    cells.insert(&mut txn, "cz", TextPrelim::new("<b>one</b>"));
    cells.insert(&mut txn, "cx", TextPrelim::new(""));
    cells.insert(&mut txn, "cy", TextPrelim::new("two"));
    cells.insert(&mut txn, "cw", TextPrelim::new("hidden"));
    let cells = ry.insert(&mut txn, "cells", MapPrelim::default());
    cells.insert(&mut txn, "cx", TextPrelim::new("three"));
    cells.insert(&mut txn, "cy", TextPrelim::new("four"));
    cells.insert(&mut txn, "cw", TextPrelim::new("hidden"));
    let cells = rx.insert(&mut txn, "cells", MapPrelim::default());
    for id in ["cz", "cy", "cx", "cw"] {
        cells.insert(&mut txn, id, TextPrelim::new("hidden"));
    }
    page(&root, &mut txn, "paragraph", "a1", Some("p"), "after");
    drop(txn);
    let wanted = vec![
        BlockText { id: "table".to_owned(), pos: "a0".to_owned(), body: "one two three four".to_owned() },
        BlockText { id: "paragraph".to_owned(), pos: "a1".to_owned(), body: "after".to_owned() },
    ];
    be::eq!(blocks(&doc), wanted, "the table is one block before the paragraph, its cells in (pos, id) order")?;
    Ok(())
}

/// A table a broken peer wrote reads what it can: a column or a row that is no map, a `pos` that is no string, a row
/// whose `cells` is no map and a cell that is no text read as nothing, and the rest of the table still reads.
///
/// Mutation this catches: a malformed entry read as a live one (a plain value under `cols` counted as a column), or
/// refusing the whole table (a non-text cell answering an empty body), or a non-string `pos` sorting ahead of `a0`
/// by anything but `""`.
#[test]
fn a_tables_malformed_entries_and_non_text_cells_read_as_nothing() -> erris::Result<()> {
    let doc = Doc::new();
    let root = doc.get_or_insert_map("blocks");
    let mut txn = doc.transact_mut();
    let (cols, rows) = table(&root, &mut txn, "table");
    entry(&cols, &mut txn, "c1", "a1", false);
    let c0 = cols.insert(&mut txn, "c0", MapPrelim::default());
    c0.insert(&mut txn, "pos", 7_i64);
    cols.insert(&mut txn, "plain", "no map");
    rows.insert(&mut txn, "plain", 3_i64);
    let row = entry(&rows, &mut txn, "r1", "a0", false);
    let cells = row.insert(&mut txn, "cells", MapPrelim::default());
    cells.insert(&mut txn, "c0", TextPrelim::new("first"));
    cells.insert(&mut txn, "c1", "a value, no text");
    cells.insert(&mut txn, "plain", TextPrelim::new("no column"));
    let broken = entry(&rows, &mut txn, "r2", "a1", false);
    broken.insert(&mut txn, "cells", "no map");
    let last = entry(&rows, &mut txn, "r3", "a2", false);
    let cells = last.insert(&mut txn, "cells", MapPrelim::default());
    cells.insert(&mut txn, "c1", TextPrelim::new("last"));
    drop(txn);
    let found = blocks(&doc);
    let body = found.first().map(|block| block.body.clone());
    be::eq!(body.as_deref(), Some("first last"), "the readable cells, in order, the rest as nothing")?;
    Ok(())
}

/// Mutation this catches: applying the character limit to each cell instead of the whole table.
#[test]
fn a_table_keeps_its_first_20000_characters() -> erris::Result<()> {
    let doc = Doc::new();
    let root = doc.get_or_insert_map("blocks");
    let mut txn = doc.transact_mut();
    let (cols, rows) = table(&root, &mut txn, "table");
    let row = entry(&rows, &mut txn, "r1", "a0", false);
    let cells = row.insert(&mut txn, "cells", MapPrelim::default());
    for id in ["c1", "c2", "c3"] {
        entry(&cols, &mut txn, id, id, false);
        cells.insert(&mut txn, id, TextPrelim::new("x".repeat(8_000)));
    }
    drop(txn);
    let found = blocks(&doc);
    let body = found.first().map(|block| block.body.chars().count());
    be::eq!(body, Some(BODY_MAX_CHARS), "the table as a whole is capped")?;
    Ok(())
}

/// One page document as the editor's own writes make it: `blocks` entries with their `pos`, `type` and
/// shared `html` — and the entries a reader never sees text of: a marked block, a divider's, a page's, a
/// table of contents' and a breadcrumb's hidden `html`, a type the editor reads as a paragraph, a block with none,
/// a blank, a control character, one over the cap, and a root entry that is no map at all. An empty-captioned
/// `file` shows its name; captions of their own (D-026) are the next test's.
fn reader_doc() -> Doc {
    let doc = Doc::new();
    // The root is taken before the transaction opens: `get_or_insert_map` takes a write transaction of
    // its own and would deadlock beside a live one.
    let root = doc.get_or_insert_map("blocks");
    let mut txn = doc.transact_mut();
    page(&root, &mut txn, "b-par", "p0", Some("p"), "<b>Hello</b> world");
    page(&root, &mut txn, "b-code", "p1", Some("code"), "a &lt; b<br>c");
    page(&root, &mut txn, "b-odd", "p2", Some("zz"), "odd");
    page(&root, &mut txn, "b-plain", "p3", None, "plain");
    let file = root.insert(&mut txn, "b-file", MapPrelim::default());
    file.insert(&mut txn, "pos", "p4");
    file.insert(&mut txn, "type", "file");
    file.insert(&mut txn, "name", "report.pdf");
    file.insert(&mut txn, "html", TextPrelim::new(""));
    page(&root, &mut txn, "b-ctl", "p5", Some("p"), "a\u{0}b");
    page(&root, &mut txn, "b-long", "p6", Some("p"), "я".repeat(20_005).as_str());
    let deleted = root.insert(&mut txn, "b-del", MapPrelim::default());
    deleted.insert(&mut txn, "pos", "p7");
    deleted.insert(&mut txn, "type", "p");
    deleted.insert(&mut txn, "html", TextPrelim::new("gone"));
    deleted.insert(&mut txn, "deleted", true);
    page(&root, &mut txn, "b-div", "p8", Some("divider"), "hidden");
    page(&root, &mut txn, "b-page", "p9", Some("page"), "hidden");
    page(&root, &mut txn, "b-blank", "pA", Some("p"), "   ");
    page(&root, &mut txn, "b-toc", "pB", Some("toc"), "hidden");
    page(&root, &mut txn, "b-crumb", "pC", Some("breadcrumb"), "hidden");
    root.insert(&mut txn, "junk", "not a block");
    drop(txn);
    doc
}

/// Mutation this catches: a deleted block indexed; the hidden `html` of a divider, a page, a table of contents or a
/// breadcrumb indexed; an unknown type skipped; a control character (NUL) kept; the cap gone; a live block that
/// shows no text left out (a link to it would read as gone).
#[test]
fn blocks_hold_what_a_reader_sees() -> erris::Result<()> {
    let doc = reader_doc();
    let found = blocks(&doc);
    let wanted = vec![
        BlockText { id: "b-par".to_owned(), pos: "p0".to_owned(), body: "Hello world".to_owned() },
        BlockText { id: "b-code".to_owned(), pos: "p1".to_owned(), body: "a < b c".to_owned() },
        BlockText { id: "b-odd".to_owned(), pos: "p2".to_owned(), body: "odd".to_owned() },
        BlockText { id: "b-plain".to_owned(), pos: "p3".to_owned(), body: "plain".to_owned() },
        BlockText { id: "b-file".to_owned(), pos: "p4".to_owned(), body: "report.pdf".to_owned() },
        BlockText { id: "b-ctl".to_owned(), pos: "p5".to_owned(), body: "a b".to_owned() },
        BlockText { id: "b-long".to_owned(), pos: "p6".to_owned(), body: "я".repeat(BODY_MAX_CHARS) },
        BlockText { id: "b-div".to_owned(), pos: "p8".to_owned(), body: String::new() },
        BlockText { id: "b-page".to_owned(), pos: "p9".to_owned(), body: String::new() },
        BlockText { id: "b-blank".to_owned(), pos: "pA".to_owned(), body: String::new() },
        BlockText { id: "b-toc".to_owned(), pos: "pB".to_owned(), body: String::new() },
        BlockText { id: "b-crumb".to_owned(), pos: "pC".to_owned(), body: String::new() },
    ];
    be::eq!(found, wanted, "the blocks a reader sees, in `(pos, id)` order")?;
    Ok(())
}

/// A picture's caption and a file's name and caption are text (D-026): an image reads its `html` like a
/// text block's, a file reads its `name`, a space, then the caption's text — either alone when the other
/// is empty — and a divider still keeps its `html` out of sight.
///
/// Mutation this catches: image left out of the text types (every word under a picture hides from
/// search); a file's caption ignored (a caption typed is a caption never found).
#[test]
fn a_pictures_caption_and_a_files_name_and_caption_are_text() -> erris::Result<()> {
    let doc = Doc::new();
    let root = doc.get_or_insert_map("blocks");
    let mut txn = doc.transact_mut();
    page(&root, &mut txn, "b-img", "p0", Some("image"), "<b>sea</b> view");
    let both = root.insert(&mut txn, "b-file-both", MapPrelim::default());
    both.insert(&mut txn, "pos", "p1");
    both.insert(&mut txn, "type", "file");
    both.insert(&mut txn, "name", "plan.pdf");
    both.insert(&mut txn, "html", TextPrelim::new("draft"));
    let bare = root.insert(&mut txn, "b-file-bare", MapPrelim::default());
    bare.insert(&mut txn, "pos", "p2");
    bare.insert(&mut txn, "type", "file");
    bare.insert(&mut txn, "name", "plan.pdf");
    bare.insert(&mut txn, "html", TextPrelim::new(""));
    page(&root, &mut txn, "b-div", "p3", Some("divider"), "hidden");
    drop(txn);

    let found = blocks(&doc);
    let wanted = vec![
        BlockText { id: "b-img".to_owned(), pos: "p0".to_owned(), body: "sea view".to_owned() },
        BlockText { id: "b-file-both".to_owned(), pos: "p1".to_owned(), body: "plan.pdf draft".to_owned() },
        BlockText { id: "b-file-bare".to_owned(), pos: "p2".to_owned(), body: "plan.pdf".to_owned() },
        BlockText { id: "b-div".to_owned(), pos: "p3".to_owned(), body: String::new() },
    ];
    be::eq!(found, wanted, "the text a reader sees under a picture or a card")?;
    Ok(())
}

/// What a search reads of the new blocks: an equation its text; a video, an audio and a PDF their name and caption
/// as a file does; a bookmark its title, description, address and caption; an embed its address and caption; the
/// parts joined by one space, empty ones left out.
///
/// Mutation this catches: one of the six left out of the known types (it reads as a paragraph: a bookmark would show
/// only its caption); an equation's text hidden; a medium's name skipped; a bookmark's description or address
/// skipped, or its parts in another order; an empty part joined with an extra space.
#[test]
fn the_new_blocks_read_as_a_reader_sees_them() -> erris::Result<()> {
    let doc = Doc::new();
    let root = doc.get_or_insert_map("blocks");
    let mut txn = doc.transact_mut();
    page(&root, &mut txn, "b-eq", "p0", Some("equation"), "a &lt; b<br>c");
    for (id, pos, kind) in [("b-v", "p1", "video"), ("b-a", "p2", "audio"), ("b-pdf", "p3", "pdf")] {
        let media = root.insert(&mut txn, id, MapPrelim::default());
        media.insert(&mut txn, "pos", pos);
        media.insert(&mut txn, "type", kind);
        media.insert(&mut txn, "name", format!("{kind}.bin"));
        media.insert(&mut txn, "html", TextPrelim::new("<i>seen</i>"));
    }
    let bookmark = root.insert(&mut txn, "b-bm", MapPrelim::default());
    bookmark.insert(&mut txn, "pos", "p4");
    bookmark.insert(&mut txn, "type", "bookmark");
    bookmark.insert(&mut txn, "src", "https://example.com/");
    bookmark.insert(&mut txn, "name", "Example");
    bookmark.insert(&mut txn, "desc", "");
    bookmark.insert(&mut txn, "html", TextPrelim::new("mine"));
    let full = root.insert(&mut txn, "b-bm2", MapPrelim::default());
    full.insert(&mut txn, "pos", "p5");
    full.insert(&mut txn, "type", "bookmark");
    full.insert(&mut txn, "src", "https://x.org/");
    full.insert(&mut txn, "name", "X");
    full.insert(&mut txn, "desc", "About");
    full.insert(&mut txn, "html", TextPrelim::new(""));
    let embed = root.insert(&mut txn, "b-em", MapPrelim::default());
    embed.insert(&mut txn, "pos", "p6");
    embed.insert(&mut txn, "type", "embed");
    embed.insert(&mut txn, "src", "https://example.com/map");
    embed.insert(&mut txn, "html", TextPrelim::new("a map"));
    drop(txn);

    let body =
        |id: &str, pos: &str, text: &str| BlockText { id: id.to_owned(), pos: pos.to_owned(), body: text.to_owned() };
    let wanted = vec![
        body("b-eq", "p0", "a < b c"),
        body("b-v", "p1", "video.bin seen"),
        body("b-a", "p2", "audio.bin seen"),
        body("b-pdf", "p3", "pdf.bin seen"),
        body("b-bm", "p4", "Example https://example.com/ mine"),
        body("b-bm2", "p5", "X About https://x.org/"),
        body("b-em", "p6", "https://example.com/map a map"),
    ];
    be::eq!(blocks(&doc), wanted, "what a reader sees of each")?;
    Ok(())
}

/// Mutation this catches: the pending check dropped.
#[test]
fn document_refuses_what_the_journal_could_not_hold() -> erris::Result<()> {
    let junk = document(&[vec![0xFF, 0xFF, 0xFF]]);
    let report = be::err!(junk, "bytes that decode to no update are refused")?;
    be::sure!(report.to_string().contains("does not decode"), "the refusal names the update it gave up on")?;

    // Two edits of one document, as two journals would hold them: the first's whole state, then the diff
    // that only makes sense after it.
    let author = Doc::new();
    let text = author.get_or_insert_text("t");
    text.insert(&mut author.transact_mut(), 0, "x");
    let u1 = author.transact().encode_state_as_update_v1(&yrs::StateVector::default());

    let peer = Doc::new();
    let decoded = be::ok!(yrs::Update::decode_v1(&u1), "the first update decodes")?;
    be::ok!(peer.transact_mut().apply_update(decoded), "the first update applies to the peer")?;
    let after_first = peer.transact().state_vector();

    text.insert(&mut author.transact_mut(), 1, "y");
    let u2 = author.transact().encode_diff_v1(&after_first);

    let alone = document(std::slice::from_ref(&u2));
    let report = be::err!(alone, "a diff whose base the journal does not hold is refused")?;
    be::sure!(report.to_string().contains("waiting"), "the pending document is refused, not answered half-read")?;
    let whole = document(&[u1, u2])?;
    let read = whole.get_or_insert_text("t");
    let seen = read.get_string(&whole.transact());
    be::eq!(seen, "xy", "the two updates together are the page")?;
    Ok(())
}

/// A plain JSON object as a row's value holds one.
fn object(pairs: &[(&str, yrs::Any)]) -> yrs::Any {
    let map: std::collections::HashMap<String, yrs::Any> =
        pairs.iter().map(|(key, value)| ((*key).to_owned(), value.clone())).collect();
    yrs::Any::from(map)
}

/// The text values of a row are one entry under `=values`: by the property's id, control characters read as spaces,
/// empty ones dropped, joined by line breaks; a value of another kind, or with a field beside its text, says nothing;
/// a database block says no text of its own, as a page block.
///
/// Mutation this catches: the values not read; a number, an option or a malformed value read as text; the order of
/// the map's iteration kept instead of the ids'; a control character (a NUL PostgreSQL refuses) kept; an empty value
/// joined in; a database block's hidden `html` read as text.
#[test]
fn a_rows_text_values_read_as_one_entry() -> erris::Result<()> {
    let doc = Doc::new();
    let root = doc.get_or_insert_map("blocks");
    let held = doc.get_or_insert_map("values");
    let mut txn = doc.transact_mut();
    page(&root, &mut txn, "d", "a0", Some("database"), "hidden");
    held.insert(&mut txn, "p2", object(&[("text", yrs::Any::from("second\u{0}line"))]));
    held.insert(&mut txn, "p1", object(&[("text", yrs::Any::from("  first  "))]));
    held.insert(&mut txn, "p3", object(&[("text", yrs::Any::from("   "))]));
    held.insert(&mut txn, "p4", object(&[("number", yrs::Any::from(7.0_f64))]));
    held.insert(&mut txn, "p5", object(&[("text", yrs::Any::from("odd")), ("number", yrs::Any::from(1.0_f64))]));
    held.insert(&mut txn, "p6", object(&[("options", yrs::Any::from(vec!["o1"]))]));
    drop(txn);
    let entry = be::some!(values(&doc), "a row with text values has an entry")?;
    be::eq!(
        entry,
        BlockText { id: VALUES_ID.to_owned(), pos: String::new(), body: "first\nsecond line".to_owned() },
        "the text values in the ids' order, cleaned, joined by line breaks"
    )?;
    let database = be::some!(blocks(&doc).into_iter().next(), "the database block stands")?;
    be::eq!(database.body, String::new(), "a database block shows no text of its own")?;
    Ok(())
}

/// A page without text values has no entry, and its document gains no `values` map by being read; a long text is
/// cut as a block's body.
///
/// Mutation this catches: an empty entry written for every page; the map created by the read (`get_or_insert_map`);
/// the body left uncut.
#[test]
fn values_without_text_give_no_entry_and_a_long_one_is_cut() -> erris::Result<()> {
    let page_only = Doc::new();
    be::none!(values(&page_only), "a page that is no row has no entry")?;
    let created = page_only.transact().get_map("values").is_some();
    be::sure!(!created, "and gains no values map")?;

    let doc = Doc::new();
    let held = doc.get_or_insert_map("values");
    let mut txn = doc.transact_mut();
    held.insert(&mut txn, "p1", object(&[("check", yrs::Any::Bool(true))]));
    drop(txn);
    be::none!(values(&doc), "a row with no text value has no entry")?;

    let long = Doc::new();
    let held = long.get_or_insert_map("values");
    let mut txn = long.transact_mut();
    held.insert(&mut txn, "p1", object(&[("text", yrs::Any::from("é".repeat(BODY_MAX_CHARS + 5)))]));
    drop(txn);
    let entry = be::some!(values(&long), "a long text has an entry")?;
    be::eq!(entry.body.chars().count(), BODY_MAX_CHARS, "cut at the block's limit, in characters")?;
    Ok(())
}

/// The names of a row's files (D-059) are found as its texts are: one value's names joined by `, `, in the order of
/// its property's id among the texts; a files value the server would not read says nothing.
///
/// Mutation this catches: the files not read, so a row is not found by a file's name; the names joined without a
/// separator, so two names read as one word; a malformed files value (a `data:` source) read.
#[test]
fn a_rows_file_names_read_with_its_texts() -> erris::Result<()> {
    let file = |src: &str, name: &str| object(&[("src", yrs::Any::from(src)), ("name", yrs::Any::from(name))]);
    let asset = format!("asset:{}", "0".repeat(64));
    let doc = Doc::new();
    let held = doc.get_or_insert_map("values");
    let mut txn = doc.transact_mut();
    held.insert(&mut txn, "p1", object(&[("text", yrs::Any::from("note"))]));
    let files = vec![file(&asset, "plan.pdf"), file("https://example.com/a.png", "photo")];
    held.insert(&mut txn, "p2", object(&[("files", yrs::Any::from(files))]));
    let bad = vec![file("data:image/png;base64,AAAA", "hidden")];
    held.insert(&mut txn, "p3", object(&[("files", yrs::Any::from(bad))]));
    drop(txn);
    let entry = be::some!(values(&doc), "a row with files has an entry")?;
    be::eq!(entry.body.as_str(), "note\nplan.pdf, photo", "the names after the text, by the ids' order")?;

    let only = Doc::new();
    let held = only.get_or_insert_map("values");
    let mut txn = only.transact_mut();
    held.insert(&mut txn, "p1", object(&[("files", yrs::Any::from(vec![file(&asset, "a.png")]))]));
    drop(txn);
    let entry = be::some!(values(&only), "a row with files alone has an entry: its links stand under it")?;
    be::eq!(entry.body.as_str(), "a.png", "its names")?;
    Ok(())
}

/// A varint as lib0 writes it, onto `bytes`.
fn varint(bytes: &mut Vec<u8>, mut value: u32) {
    while value > 0x7f {
        bytes.push(u8::try_from(value & 0x7f).unwrap_or_default() | 0x80);
        value >>= 7;
    }
    bytes.push(u8::try_from(value).unwrap_or_default());
}

/// Update `i` of a chain by client 2, written by hand: a map at clock `i` under the key `k` of the map update `i - 1`
/// put, the first under the root `r`, which its own update deletes.
fn chain_link(i: u32) -> Vec<u8> {
    let mut bytes = vec![1, 1];
    varint(&mut bytes, 2);
    varint(&mut bytes, i);
    bytes.push(0b0010_0111);
    match i.checked_sub(1) {
        None => bytes.extend_from_slice(&[1, 1, b'r']),
        Some(parent) => {
            bytes.extend_from_slice(&[0, 2]);
            varint(&mut bytes, parent);
        }
    }
    bytes.extend_from_slice(&[1, b'k', 1]);
    if i == 0 {
        bytes.extend_from_slice(&[1, 2, 1, 0, 1]);
    } else {
        bytes.push(0);
    }
    bytes
}

/// A history of 5 000 updates, each a map under the map of the update before and the first deleted, reads on the 2 MiB
/// stack of a tokio worker, to a page with nothing left of the chain.
///
/// Mutation this catches: the read applying every update in one transaction, where nothing is collected until its end
/// and the collection recurses through the whole chain of deleted maps: the stack overflows and the process aborts.
#[test]
fn a_chain_under_a_deleted_map_reads_on_a_small_stack() -> erris::Result<()> {
    let ran = std::thread::Builder::new().stack_size(2 << 20).spawn(|| {
        let updates: Vec<Vec<u8>> = (0..5_000).map(chain_link).collect();
        let doc = be::ok!(document(&updates), "the chain reads")?;
        let root = doc.get_or_insert_map("r");
        be::eq!(root.len(&doc.transact()), 0, "nothing of the chain stands")?;
        Ok(())
    });
    let ran = be::ok!(ran, "the test's thread starts")?.join().ok();
    be::some!(ran, "the test's thread ends")?
}
