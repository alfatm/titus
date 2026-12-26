//! The document as Titus's editor would read it: the update applied to a fresh `yrs::Doc`, the title text
//! read back, one map per block under offidia's own block id, `html` a shared text, the `pos` keys ascending
//! in the order the blocks were given, the fields Titus does not store dropped, offidia's Korean translated
//! and its links answered with Titus ids — and its numbers carrying the tags the browser's own `Y.Map.set`
//! gives them.

use crate::dataset::{English, OffidiaPage};
use crate::doc::{
    self,
    BlockOut,
    Converted,
    Reading,
    Records,
    inline_dates,
    inline_formulas,
    page_look,
    page_update,
    text_to_html,
};
use erris::be;
use erris::prelude::*;
use model::id::PageId;
use serde_json::json;
use std::collections::{BTreeMap, HashMap};
use yrs::updates::decoder::Decode;
use yrs::{Any, Doc, GetString, Map, MapRef, Number, Out, ReadTxn, TextRef, Transact, Transaction, Update};

/// A dictionary over given entries, each key its English, or `null` where offidia leaves the original.
fn dictionary(entries: &[(&str, Option<&str>)]) -> English {
    let t = entries.iter().map(|(key, word)| ((*key).to_string(), (*word).map(|word| word.to_string()))).collect();
    English { t, assets: HashMap::new() }
}

/// English assets: an asset id to the data URL offidia lettered.
fn lettered(entries: &[(impl AsRef<str>, impl AsRef<str>)]) -> HashMap<String, String> {
    entries.iter().map(|(id, url)| (id.as_ref().to_string(), url.as_ref().to_string())).collect()
}

/// The Titus ids a test answers offidia's page ids with.
fn titus_ids(pairs: &[(&str, PageId)]) -> BTreeMap<String, PageId> {
    pairs.iter().map(|(id, page)| ((*id).to_string(), *page)).collect()
}

/// Nothing to translate, no assets, no seeded pages: the reading a shape test needs.
fn no_dictionary() -> English {
    English::default()
}

/// One block, read with nothing to translate and no page to answer.
fn read(one: serde_json::Value) -> erris::Result<Converted> {
    let english = English::default();
    let assets = HashMap::new();
    let pages = BTreeMap::new();
    let reading = Reading { english: &english, assets: &assets, pages: &pages };
    let map = be::some!(one.as_object(), "the test's block is a JSON object")?;
    doc::convert(map, &reading)
}

/// The blocks of a JSON array, read as one page's with a given dictionary, document assets and page ids —
/// and refused here if any of them would be skipped, which the caller did not come to test.
fn written(
    list: serde_json::Value,
    english: &English,
    assets: &HashMap<String, String>,
    pages: &BTreeMap<String, PageId>,
) -> erris::Result<Vec<BlockOut>> {
    let reading = Reading { english, assets, pages };
    let items = be::some!(list.as_array(), "the test's blocks are a JSON array")?;
    let mut blocks = Vec::with_capacity(items.len());
    for item in items {
        let map = be::some!(item.as_object(), "the test's block is a JSON object")?;
        let converted = doc::convert(map, &reading)?;
        match converted {
            Converted::Write(out) => blocks.push(out),
            Converted::Skip(skipped) => {
                return Err(erris::report!("the test fed a block the seed skips: {skipped:?}"));
            }
        }
    }
    Ok(blocks)
}

/// A page written and applied to a fresh doc, with the update's bytes beside it.
fn applied(title: &str, blocks: &[BlockOut]) -> erris::Result<(Doc, Vec<u8>)> {
    let update = page_update(title, None, &[], blocks, &Records::default())?;
    let doc = Doc::new();
    let decoded = be::ok!(Update::decode_v1(&update), "the bytes decode as a v1 update")?;
    let outcome = doc.transact_mut().apply_update(decoded);
    be::ok!(outcome, "the update applies to a fresh doc")?;
    Ok((doc, update))
}

/// The `blocks` root, taken before any transaction opens: `Doc::get_or_insert_map` takes its own write
/// transaction and would deadlock beside a live one.
fn blocks_root(doc: &Doc) -> MapRef {
    doc.get_or_insert_map("blocks")
}

/// The map one block stands under.
fn map_of(blocks: &MapRef, txn: &Transaction<'_>, id: &str) -> erris::Result<MapRef> {
    let entry = blocks.get(txn, id);
    let entry = be::some!(entry, "no block stands under `{id}`")?;
    match entry {
        Out::YMap(map) => Ok(map),
        other => Err(erris::report!("`{id}` holds {other:?} where a block map belongs")),
    }
}

/// A block's field as the string the editor would read, `None` when it holds anything else or nothing.
fn text_field(map: &MapRef, txn: &Transaction<'_>, key: &str) -> Option<String> {
    match map.get(txn, key) {
        Some(Out::Any(Any::String(s))) => Some(s.to_string()),
        _other => None,
    }
}

/// A block's field as the number the editor would read.
fn number_field(map: &MapRef, txn: &Transaction<'_>, key: &str) -> Option<Number> {
    match map.get(txn, key) {
        Some(Out::Any(Any::Number(number))) => Some(number),
        _other => None,
    }
}

/// A block's `html` text, which every block must carry.
fn html_text(map: &MapRef, txn: &Transaction<'_>) -> erris::Result<TextRef> {
    match map.get(txn, "html") {
        Some(Out::YText(text)) => Ok(text),
        other => Err(erris::report!("the block carries {other:?} where its `html` text belongs")),
    }
}

/// The keys of one block's map.
fn held(map: &MapRef, txn: &Transaction<'_>) -> Vec<String> {
    map.iter(txn).map(|(key, _out)| key.to_string()).collect()
}

/// Every entry of the `blocks` root: its key, its `pos`, and its map.
fn entries(blocks: &MapRef, txn: &Transaction<'_>) -> erris::Result<Vec<(String, MapRef)>> {
    let mut read = Vec::new();
    for (key, out) in blocks.iter(txn) {
        let Out::YMap(map) = out else {
            return Err(erris::report!("`{key}` holds {out:?} where a block map belongs"));
        };
        read.push((key.to_string(), map));
    }
    Ok(read)
}

/// The tag an encoded field stands on: the byte lib0 wrote for the value stored under `key`. yrs puts a
/// one-byte marker (`1` for a value, `2` for a shared text) between a key and what it carries, so the tag is
/// the second byte behind the key.
fn tag_under(update: &[u8], key: &str) -> erris::Result<u8> {
    let name = key.as_bytes();
    let mut tags: Vec<u8> = Vec::new();
    for window in update.windows(name.len().saturating_add(2)) {
        if window.get(..name.len()) == Some(name) && window.get(name.len()) == Some(&1) {
            let tag = be::some!(window.last(), "a byte stands behind the field `{key}`")?;
            tags.push(*tag);
        }
    }
    be::eq!(tags.len(), 1, "the update stores the field `{key}` exactly once, on a value marker")?;
    let tag = be::some!(tags.first(), "the update stores the field `{key}`")?;
    Ok(*tag)
}

/// A `code` block reads as the editor reads one: its plain text translated and then escaped, its `lang` kept,
/// and the key it stands under still offidia's.
///
/// Mutation this catches: the escape dropped — a `<` stored raw becomes markup the renderer parses, and a
/// newline loses its `<br>`; the translation dropped for a code block — offidia's Korean stands in an English
/// page; `lang` dropped — the language offidia chose is gone.
#[test]
fn a_code_block_is_translated_then_escaped_as_the_editor_escapes_it() -> erris::Result<()> {
    const KOREAN: &str = "대포 열기 < 겹치기 >& 기호";
    const ENGLISH: &str = "cannon open < overlap >& sign\nnext line";
    let one = json!({ "id": "b-1", "type": "code", "lang": "rust", "text": KOREAN });
    let english = dictionary(&[(KOREAN, Some(ENGLISH))]);
    let assets = HashMap::new();
    let pages = BTreeMap::new();
    let converted = read_via(&one, &english, &assets, &pages)?;
    let out = match converted {
        Converted::Write(out) => Some(out),
        Converted::Skip(_skipped) => None,
    };
    let out = be::some!(out, "a code block is a block Titus shows")?;
    be::eq!(out.id.as_str(), "b-1", "offidia's block id is the key")?;
    be::eq!(
        out.html.as_str(),
        "cannon open &lt; overlap &gt;&amp; sign<br>next line",
        "translated whole, then escaped the way sanitize.ts escapes it"
    )?;
    let lang = out.fields.iter().find_map(|(key, value)| (key == "lang").then(|| value.clone()));
    let lang = be::some!(lang, "`lang` is one of the fields copied")?;
    be::eq!(lang, Any::from("rust"), "kept as the string it is")?;
    Ok(())
}

/// A Mermaid diagram's code block keeps the view offidia chose for it, as the string it is.
///
/// Mutation this catches: `mview` left out of the fields copied — a diagram offidia showed alone, or as its code,
/// shows both in the seeded page.
#[test]
fn a_diagram_keeps_its_view() -> erris::Result<()> {
    let one =
        json!({ "id": "b-1", "type": "code", "lang": "mermaid", "mview": "preview", "text": "graph TD; A --> B" });
    let converted = read_via(&one, &no_dictionary(), &HashMap::new(), &BTreeMap::new())?;
    let out = match converted {
        Converted::Write(out) => Some(out),
        Converted::Skip(_skipped) => None,
    };
    let out = be::some!(out, "a diagram is a block Titus shows")?;
    let mview = out.fields.iter().find_map(|(key, value)| (key == "mview").then(|| value.clone()));
    be::eq!(mview, Some(Any::from("preview")), "the view is one of the fields copied")?;
    Ok(())
}

/// One block read with the readings a test names.
fn read_via(
    one: &serde_json::Value,
    english: &English,
    assets: &HashMap<String, String>,
    pages: &BTreeMap<String, PageId>,
) -> erris::Result<Converted> {
    let map = be::some!(one.as_object(), "the test's block is a JSON object")?;
    doc::convert(map, &Reading { english, assets, pages })
}

/// A block of a type Titus has none for is skipped and counted under that type; a field Titus does not store
/// reaches no document, and a flag that is not set is no field at all.
///
/// Mutation this catches: the type list ignored — a `synced` block is stored as one the editor reads back as a
/// paragraph and its content is lost in silence; unknown fields copied — a `foo` sits in a document the editor
/// never writes; an unset flag written — the document carries `wrap: false`, which `createBlock` never stores.
#[test]
fn a_type_titus_has_none_for_is_skipped_and_a_field_it_has_none_for_is_dropped() -> erris::Result<()> {
    let synced = json!({ "id": "b-1", "type": "synced" });
    let converted = read(synced)?;
    let skip = match converted {
        Converted::Skip(skip) => Some(skip),
        Converted::Write(_) => None,
    };
    let skip = be::some!(skip, "a synced block is not a block Titus has")?;
    match skip {
        doc::Skipped::Kind(kind) => be::eq!(kind.as_str(), "synced", "counted under its own type")?,
        other => return Err(erris::report!("a synced block was refused for the wrong reason: {other:?}")),
    }
    let blocks = written(
        json!([
            {
                "id": "b-2",
                "type": "p",
                "html": "line",
                "foo": "bar",
                "wrap": false,
                "checked": true,
                "align": "center"
            }
        ]),
        &no_dictionary(),
        &HashMap::new(),
        &BTreeMap::new(),
    )?;
    let (doc, _update) = applied("t", &blocks)?;
    let root = blocks_root(&doc);
    let txn = doc.transact();
    let map = map_of(&root, &txn, "b-2")?;
    let keys = held(&map, &txn);
    for absent in ["foo", "wrap"] {
        be::sure!(!keys.iter().any(|key| key == absent), "the document carries no `{absent}`: {keys:?}")?;
    }
    let checked = map.get(&txn, "checked");
    be::sure!(matches!(checked, Some(Out::Any(Any::Bool(true)))), "a flag that is set is written: {checked:?}")?;
    be::eq!(text_field(&map, &txn, "align").as_deref(), Some("center"), "and a string field rides along")?;
    Ok(())
}

/// offidia's table of contents is written as the block it is: its type and nothing else, no text and no grid.
///
/// Mutation this catches: `toc` left out of the type list — offidia's demo loses its tables of contents to the
/// skip count; a field or a text invented for a block that stores only its type.
#[test]
fn a_table_of_contents_is_written_with_its_type_alone() -> erris::Result<()> {
    let blocks = written(json!([{ "id": "b-x", "type": "toc" }]), &no_dictionary(), &HashMap::new(), &BTreeMap::new())?;
    let out = be::some!(blocks.first(), "a table of contents is a block Titus shows")?;
    be::eq!(out.id.as_str(), "b-x", "offidia's block id is the key")?;
    be::eq!(&out.fields, &vec![("type".to_owned(), Any::from("toc"))], "the type, and no other field")?;
    be::eq!(out.html.as_str(), "", "no text")?;
    be::sure!(out.table.is_none(), "no grid")?;
    Ok(())
}

/// offidia's breadcrumb is written as the block it is: its type and nothing else, no text and no grid.
///
/// Mutation this catches: `breadcrumb` left out of the type list — offidia's demo loses its breadcrumb to the skip
/// count; a field or a text invented for a block that stores only its type.
#[test]
fn a_breadcrumb_is_written_with_its_type_alone() -> erris::Result<()> {
    let blocks =
        written(json!([{ "id": "b-x", "type": "breadcrumb" }]), &no_dictionary(), &HashMap::new(), &BTreeMap::new())?;
    let out = be::some!(blocks.first(), "a breadcrumb is a block Titus shows")?;
    be::eq!(out.id.as_str(), "b-x", "offidia's block id is the key")?;
    be::eq!(&out.fields, &vec![("type".to_owned(), Any::from("breadcrumb"))], "the type, and no other field")?;
    be::eq!(out.html.as_str(), "", "no text")?;
    be::sure!(out.table.is_none(), "no grid")?;
    Ok(())
}

/// The field `key` of a block the seed wrote, if it holds one.
fn field_of<'a>(out: &'a BlockOut, key: &str) -> Option<&'a Any> {
    out.fields.iter().find(|(name, _value)| name == key).map(|(_name, value)| value)
}

/// offidia's six new blocks are written under Titus's names: an equation's `tex` as its escaped text; a bookmark's
/// `url`, `title`, translated `desc` and translated `caption` as `src`, `name`, `desc` and `html`; an embed's `url`
/// and `height`; a PDF's `height`, `name` and `size` with its offidia file left out, and its caption as its text.
///
/// Mutation this catches: one of the six left out of the type list (offidia's demo loses it to the skip count);
/// `tex` not read or not escaped; `url` or `title` not renamed; the caption left out or untranslated; `desc` or
/// `height` dropped; an offidia `asset:` source of a medium kept (a source no Titus file answers) or answered with a
/// data URL; offidia's `thumb` copied.
#[test]
fn the_new_blocks_are_written_under_titus_names() -> erris::Result<()> {
    let english = dictionary(&[("설명", Some("About it")), ("캡션", Some("A caption"))]);
    let blocks = written(
        json!([
            { "id": "b-e", "type": "equation", "tex": "a<b & c" },
            { "id": "b-b", "type": "bookmark", "url": "https://example.com/", "title": "Example", "desc": "설명",
              "thumb": "asset:pic", "caption": "캡션" },
            { "id": "b-m", "type": "embed", "url": "https://example.com/v", "height": 360, "caption": "" },
            { "id": "b-p", "type": "pdf", "src": "asset:file-pdf", "name": "brief.pdf", "height": 420, "size": 945,
              "caption": "캡션" },
            { "id": "b-v", "type": "video", "src": "asset:video-demo", "name": "demo.webm" },
            { "id": "b-a", "type": "audio", "src": "https://example.com/a.ogg" },
        ]),
        &english,
        &lettered(&[("file-pdf", "data:application/pdf;base64,AA==")]),
        &BTreeMap::new(),
    )?;
    be::eq!(blocks.len(), 6, "all six are written")?;
    let [equation, bookmark, embed, pdf, video, audio] = blocks.as_slice() else {
        return Err(erris::report!("six blocks"));
    };
    be::eq!(equation.html.as_str(), "a&lt;b &amp; c", "the TeX as escaped text")?;
    be::eq!(field_of(bookmark, "src"), Some(&Any::from("https://example.com/")), "the address")?;
    be::eq!(field_of(bookmark, "name"), Some(&Any::from("Example")), "the title")?;
    be::eq!(field_of(bookmark, "desc"), Some(&Any::from("About it")), "the description, translated")?;
    be::eq!(field_of(bookmark, "thumb"), None, "offidia's picture is none of Titus's")?;
    be::eq!(bookmark.html.as_str(), "A caption", "the caption, translated")?;
    be::eq!(field_of(embed, "src"), Some(&Any::from("https://example.com/v")), "the embed's address")?;
    be::eq!(field_of(embed, "height"), Some(&Any::from(360_i64)), "the embed's height")?;
    be::eq!(field_of(pdf, "src"), None, "offidia's own file is left out")?;
    be::eq!(field_of(pdf, "height"), Some(&Any::from(420_i64)), "the PDF's height")?;
    be::eq!(field_of(pdf, "name"), Some(&Any::from("brief.pdf")), "the PDF's name")?;
    be::eq!(pdf.html.as_str(), "A caption", "the PDF's caption")?;
    be::eq!(field_of(video, "src"), None, "the video's offidia file left out")?;
    be::eq!(field_of(audio, "src"), Some(&Any::from("https://example.com/a.ogg")), "a web address stands")?;
    Ok(())
}

/// offidia's inline formula, `<span data-tex="X">drawn</span>`, is written as Titus stores one: the TeX the span's
/// text, escaped as text, the attribute empty, what offidia drew gone; the text around it and a span of another kind
/// stand as they were.
///
/// Mutation this catches: the TeX kept in the attribute (Titus's sanitizer would read a non-empty one as text, losing
/// the formula's shape); the attribute's references left undecoded (`&amp;` written as `&amp;amp;`); the TeX not
/// escaped (a `<` opens a tag); the drawn text kept beside the TeX; an ordinary span rewritten.
#[test]
fn an_inline_formula_is_written_as_titus_stores_one() -> erris::Result<()> {
    let html = r#"x <span data-tex="a&lt;b &amp; c">drawn</span> y <span data-color="red">r</span>"#;
    be::eq!(
        inline_formulas(html).as_str(),
        r#"x <span data-tex="">a&lt;b &amp; c</span> y <span data-color="red">r</span>"#,
        "the formula rewritten, the rest as it was"
    )?;
    let blocks = written(
        json!([{ "id": "b-x", "type": "p", "html": "E: <span data-tex=\"E=mc^2\">E=mc^2</span>." }]),
        &no_dictionary(),
        &HashMap::new(),
        &BTreeMap::new(),
    )?;
    let out = be::some!(blocks.first(), "the paragraph")?;
    be::eq!(out.html.as_str(), r#"E: <span data-tex="">E=mc^2</span>."#, "a block's text carries it so")?;
    Ok(())
}

/// offidia's `<time data-date>` is written as Titus stores a date: a span whose text is the date with its `T` as a
/// space, offidia's drawn words gone, its reminder dropped; a `<time>` whose date is none keeps its text, and a tag
/// that only starts with `time` stands. A block's text carries it so.
///
/// Mutation this catches: the drawn words kept (two members' languages would rewrite each other); `data-remind` carried
/// over (a reminder naming nobody); a date Titus would refuse written as one; the text of a refused date lost; the
/// `T` kept in the text.
#[test]
fn an_offidia_date_is_written_as_titus_stores_one() -> erris::Result<()> {
    let html = concat!(
        r#"a <time data-date="2026-12-25">Dec 25</time>, "#,
        r#"<time data-date="2027-01-08T14:00" data-remind="1h">Jan 8 14:00</time>, "#,
        r#"<time data-date="2026-02-30">Feb 30</time>, <timer data-date="2026-12-25">t</timer>"#,
    );
    be::eq!(
        inline_dates(html).as_str(),
        concat!(
            r#"a <span data-date="2026-12-25">2026-12-25</span>, "#,
            r#"<span data-date="2027-01-08T14:00">2027-01-08 14:00</span>, "#,
            r#"Feb 30, <timer data-date="2026-12-25">t</timer>"#,
        ),
        "each date as Titus stores it, the rest as it was"
    )?;
    let blocks = written(
        json!([{ "id": "b-x", "type": "p", "html": "On <time data-date=\"2026-12-16\">Dec 16</time>." }]),
        &no_dictionary(),
        &HashMap::new(),
        &BTreeMap::new(),
    )?;
    let out = be::some!(blocks.first(), "the paragraph")?;
    be::eq!(
        out.html.as_str(),
        r#"On <span data-date="2026-12-16">2026-12-16</span>."#,
        "a block's text carries it so"
    )?;
    Ok(())
}

/// A page's look goes through: `font` when serif or mono, `smallText` and `fullWidth` when set, a `preset:` cover
/// with its place; an `asset:` cover goes with its place, `locked` and an unknown font stay behind; the fields land
/// in the document's root map `page`.
///
/// Mutation this catches: `locked` carried (a demo page that will not take a key); a picture cover kept (a file of
/// offidia's no Titus asset answers); `coverPos` kept without its cover; an unknown font kept; a flag set to `false`
/// written; the look written outside `page`.
#[test]
fn a_pages_look_goes_through_and_its_lock_does_not() -> erris::Result<()> {
    let page: OffidiaPage = serde_json::from_value(json!({
        "id": "p", "font": "serif", "smallText": true, "fullWidth": false, "cover": "preset:peach", "coverPos": 30,
        "locked": true
    }))?;
    let look = page_look(&page);
    let wanted = vec![
        ("font".to_owned(), Any::from("serif")),
        ("smallText".to_owned(), Any::from(true)),
        ("cover".to_owned(), Any::from("preset:peach")),
        ("coverPos".to_owned(), Any::from(30_i64)),
    ];
    be::eq!(&look, &wanted, "the look, the lock left behind")?;
    let pictured: OffidiaPage = serde_json::from_value(json!({
        "id": "p", "font": "comic", "fullWidth": true, "cover": "asset:cover-grid", "coverPos": 30
    }))?;
    be::eq!(&page_look(&pictured), &vec![("fullWidth".to_owned(), Any::from(true))], "a picture cover left out")?;

    let update = page_update("T", None, &look, &[], &Records::default())?;
    let doc = Doc::new();
    let decoded = be::ok!(Update::decode_v1(&update), "the bytes decode as a v1 update")?;
    be::ok!(doc.transact_mut().apply_update(decoded), "the update applies to a fresh doc")?;
    let txn = doc.transact();
    let root = be::some!(txn.get_map("page"), "the look stands in `page`")?;
    let font = match root.get(&txn, "font") {
        Some(Out::Any(Any::String(font))) => Some(font.to_string()),
        _other => None,
    };
    be::eq!(font.as_deref(), Some("serif"), "the font")?;
    be::sure!(root.get(&txn, "locked").is_none(), "no lock")?;
    Ok(())
}

/// Mutation this catches: untranslated cells, misplaced colours or widths, missing padding, or strings
/// instead of texts.
#[test]
fn a_table_is_written_with_its_grid_translated_and_painted() -> erris::Result<()> {
    let english = dictionary(&[("가", Some("A"))]);
    let blocks = written(
        json!([{ "id": "b-t", "type": "table", "rows": [["가", "<b>b</b>"], ["c"]],
            "bg": [["", "red_bg"], ["teal", ""]], "colW": [null, 240], "hrow": true }]),
        &english,
        &HashMap::new(),
        &BTreeMap::new(),
    )?;
    let (doc, _) = applied("t", &blocks)?;
    let root = blocks_root(&doc);
    let txn = doc.transact();
    let table = map_of(&root, &txn, "b-t")?;
    be::sure!(matches!(table.get(&txn, "hrow"), Some(Out::Any(Any::Bool(true)))), "header row is set")?;
    be::sure!(table.get(&txn, "hcol").is_none(), "header column is absent")?;
    let cols = map_of(&table, &txn, "cols")?;
    let c0 = map_of(&cols, &txn, "c0")?;
    let c1 = map_of(&cols, &txn, "c1")?;
    be::eq!(held(&cols, &txn).len(), 2, "two columns")?;
    let c0pos = be::some!(text_field(&c0, &txn, "pos"), "first column has a position")?;
    let c1pos = be::some!(text_field(&c1, &txn, "pos"), "second column has a position")?;
    be::sure!(c0pos < c1pos, "columns in order")?;
    be::sure!(c0.get(&txn, "width").is_none(), "first column has no width")?;
    be::sure!(
        matches!(number_field(&c1, &txn, "width"), Some(Number::Int(240)) | Some(Number::Float(240.0))),
        "second column width"
    )?;
    let rows = map_of(&table, &txn, "rows")?;
    let r0 = map_of(&rows, &txn, "r0")?;
    let r1 = map_of(&rows, &txn, "r1")?;
    be::eq!(held(&rows, &txn).len(), 2, "two rows")?;
    let r0pos = be::some!(text_field(&r0, &txn, "pos"), "first row has a position")?;
    let r1pos = be::some!(text_field(&r1, &txn, "pos"), "second row has a position")?;
    be::sure!(r0pos < r1pos, "rows in order")?;
    for (row, expected) in [(&r0, ["A", "<b>b</b>"]), (&r1, ["c", ""])] {
        let cells = map_of(row, &txn, "cells")?;
        be::eq!(held(&cells, &txn).len(), 2, "one cell per column")?;
        for (c, want) in expected.iter().enumerate() {
            let value = cells.get(&txn, &format!("c{c}"));
            let text = match value {
                Some(Out::YText(text)) => text,
                other => return Err(erris::report!("cell is not a text: {other:?}")),
            };
            be::eq!(text.get_string(&txn).as_str(), *want, "cell content")?;
        }
    }
    let colors0 = map_of(&r0, &txn, "colors")?;
    let colors1 = map_of(&r1, &txn, "colors")?;
    be::eq!(held(&colors0, &txn).len(), 1, "one painted cell")?;
    be::eq!(text_field(&colors0, &txn, "c1").as_deref(), Some("red_bg"), "paint belongs to the second cell")?;
    be::sure!(held(&colors1, &txn).is_empty(), "unknown colour is dropped")?;
    Ok(())
}

/// Mutation this catches: malformed rows silently written as an empty table.
#[test]
fn a_table_whose_rows_are_not_lists_is_an_error() -> erris::Result<()> {
    let result = read(json!({ "id": "b-t", "type": "table", "rows": "x" }));
    let error = match result {
        Err(error) => error,
        Ok(other) => return Err(erris::report!("invalid table was accepted: {other:?}")),
    };
    be::sure!(format!("{error:?}").contains("b-t"), "the error names the block: {error:?}")?;
    Ok(())
}

/// A table's edges: a link in a cell is rewritten as a block's text is, a width counts from 60 to 1200 and no further,
/// a grid of no rows still has one column, and a cell that is no string refuses the table, naming it.
///
/// Mutation this catches: cells written without the link rewrite (a cell's link points at offidia's `#p/…`); the width
/// bounds off by one or gone; the minimum column dropped (an empty grid the editor cannot draw); a malformed cell
/// written as an empty one.
#[test]
fn a_tables_links_widths_empty_grid_and_malformed_cell() -> erris::Result<()> {
    let start = PageId::generate();
    let pages = titus_ids(&[("p-start", start)]);
    let cell = "<a href=\"#p/p-start\" data-page=\"p-start\">s</a>";
    let blocks = written(
        json!([
            { "id": "b-t", "type": "table", "rows": [[cell, "", "", ""]], "colW": [59, 60, 1200, 1201] },
            { "id": "b-e", "type": "table", "rows": [] },
        ]),
        &no_dictionary(),
        &HashMap::new(),
        &pages,
    )?;
    let table = be::some!(blocks.first().and_then(|block| block.table.as_ref()), "the first table")?;
    let first = table.rows.first().and_then(|row| row.first()).map(|(html, _)| html.as_str());
    let want = format!("<a href=\"/p/{start}\" data-page=\"{start}\">s</a>");
    be::eq!(first, Some(want.as_str()), "the cell's link names the page the seed wrote")?;
    be::eq!(&table.widths, &vec![None, Some(60.0), Some(1200.0), None], "widths from 60 to 1200")?;
    let empty = be::some!(blocks.get(1).and_then(|block| block.table.as_ref()), "the empty table")?;
    be::eq!(empty.widths.len(), 1, "an empty grid keeps one column")?;
    be::sure!(empty.rows.is_empty(), "and no row")?;

    let refused = read(json!({ "id": "b-m", "type": "table", "rows": [["a", 7]] }));
    let error = match refused {
        Err(error) => error,
        Ok(other) => return Err(erris::report!("a cell that is no string was accepted: {other:?}")),
    };
    be::sure!(format!("{error:?}").contains("b-m"), "the error names the block: {error:?}")?;
    Ok(())
}

/// An image's `asset:` source becomes the English picture the dictionary carries; a picture the dictionary
/// has nothing for falls back to the document's own; one in neither place drops the field; and a plain source
/// stands as it is.
///
/// Mutation this catches: the dictionary arm dropped — the seeded image keeps Korean lettering; the document
/// arm dropped — an image offidia never relettered vanishes from the page; a missing asset kept as
/// `asset:id` — the editor is handed a source it cannot open.
#[test]
fn an_images_asset_becomes_the_english_picture_and_a_missing_one_no_field_at_all() -> erris::Result<()> {
    let english = English { t: HashMap::new(), assets: lettered(&[("img-hero", "data:en")]) };
    let assets = lettered(&[("img-hero", "data:ko"), ("img-mood", "data:doc")]);
    let blocks = written(
        json!([
            { "id": "b-1", "type": "image", "src": "asset:img-hero" },
            { "id": "b-2", "type": "image", "src": "asset:img-mood" },
            { "id": "b-3", "type": "image", "src": "asset:img-gone" },
            { "id": "b-4", "type": "image", "src": "https://example.test/pic.png" }
        ]),
        &english,
        &assets,
        &BTreeMap::new(),
    )?;
    let (doc, _update) = applied("t", &blocks)?;
    let root = blocks_root(&doc);
    let txn = doc.transact();
    let src_of = |id: &str| -> erris::Result<Option<String>> { Ok(text_field(&map_of(&root, &txn, id)?, &txn, "src")) };
    be::eq!(src_of("b-1")?.as_deref(), Some("data:en"), "the English lettering wins")?;
    be::eq!(src_of("b-2")?.as_deref(), Some("data:doc"), "the document's own picture answers the rest")?;
    be::eq!(src_of("b-3")?, None, "a picture nobody has is no field")?;
    be::eq!(src_of("b-4")?.as_deref(), Some("https://example.test/pic.png"), "and a plain source stands")?;
    Ok(())
}

/// offidia's links inside a block's text are answered with the Titus pages the seed wrote — a page link, a
/// block link and a `data-page` — while a link to a page the seed left out stands as offidia wrote it.
///
/// Mutation this catches: the rewrite dropped — every link of the demo points at an offidia `#p/…` the Titus
/// router has no route for; the block form missed — a block link lands at the top of the page; `data-page`
/// missed — the editor's link chip names a page that does not exist; an unseeded page rewritten too — a link
/// points at an id no page answers to.
#[test]
fn offidias_links_are_answered_with_the_pages_the_seed_wrote() -> erris::Result<()> {
    let start = PageId::generate();
    let tour = PageId::generate();
    let pages = titus_ids(&[("p-start", start), ("p-demo", tour)]);
    let html = "<a href=\"#p/p-start\" data-page=\"p-start\">시작</a> \
                <a href=\"#p/p-demo/b/b-help028\" data-page=\"p-demo\">블록</a> \
                <a href=\"#p/p-dm-tasks\" data-page=\"p-dm-tasks\">작업</a>";
    let blocks =
        written(json!([{ "id": "b-1", "type": "p", "html": html }]), &no_dictionary(), &HashMap::new(), &pages)?;
    let out = be::some!(blocks.first(), "the block is written")?;
    let want = format!(
        "<a href=\"/p/{start}\" data-page=\"{start}\">시작</a> <a href=\"/p/{tour}#b-help028\" \
         data-page=\"{tour}\">블록</a> <a href=\"#p/p-dm-tasks\" data-page=\"p-dm-tasks\">작업</a>"
    );
    be::eq!(out.html.as_str(), want.as_str(), "two pages rewritten, the waiting one left alone")?;
    Ok(())
}

/// A sub-page block stores the Titus id of the page it names, and one pointing at a page the seed does not
/// write is skipped and counted as a sub-page.
///
/// Mutation this catches: offidia's id kept — the editor opens a page id that answers to nothing; the block
/// written anyway — a link to a page that was never seeded; the block counted under a type — the report
/// blames the editor for a page that is not there.
#[test]
fn a_page_block_stores_the_titus_id_of_the_page_it_names() -> erris::Result<()> {
    let kickoff = PageId::generate();
    let pages = titus_ids(&[("p-dm-kickoff", kickoff)]);
    let blocks = written(
        json!([{ "id": "b-1", "type": "page", "page": "p-dm-kickoff" }]),
        &no_dictionary(),
        &HashMap::new(),
        &pages,
    )?;
    let out = be::some!(blocks.first(), "the sub-page block is written")?;
    let field = out.fields.iter().find_map(|(key, value)| (key == "page").then(|| value.clone()));
    let field = be::some!(field, "`page` is one of the fields")?;
    be::eq!(field, Any::from(kickoff.to_string()), "the Titus id of the page offidia named")?;
    let waiting = json!({ "id": "b-2", "type": "page", "page": "p-dm-tasks" });
    let converted = read_via(&waiting, &no_dictionary(), &HashMap::new(), &pages)?;
    let skip = match converted {
        Converted::Skip(skip) => Some(skip),
        Converted::Write(_) => None,
    };
    let skip = be::some!(skip, "a page the seed left out is no block to write")?;
    match skip {
        doc::Skipped::SubPage(target) => {
            be::eq!(target.as_str(), "p-dm-tasks", "counted as a sub-page, not as a type")?;
        }
        other => return Err(erris::report!("the block was refused for the wrong reason: {other:?}")),
    }
    Ok(())
}

/// A database block names its database's page, as a sub-page block its page; one that keeps views of its own is a
/// place, named by the block's id (D-056), and one that keeps none shows the database's own.
///
/// Mutations this catches: `db` not read — a block that shows nothing; the `set` left out — the block shows every view
/// of the database's own; the `set` written on both — the plain one shows an empty place's table.
#[test]
fn a_database_block_names_its_database_and_its_place() -> erris::Result<()> {
    let tasks = PageId::generate();
    let blocks = written(
        json!([
            { "id": "b-1", "type": "database", "db": "p-dm-tasks" },
            { "id": "b-2", "type": "database", "db": "p-dm-tasks", "views": [] }
        ]),
        &no_dictionary(),
        &HashMap::new(),
        &titus_ids(&[("p-dm-tasks", tasks)]),
    )?;
    let page = Any::from(tasks.to_string());
    let [own, place] = blocks.as_slice() else {
        return Err(erris::report!("both blocks are written, not {}", blocks.len()));
    };
    be::eq!((field_of(own, "page"), field_of(own, "set")), (Some(&page), None), "the database's own views")?;
    let set = Any::from("b-2");
    be::eq!((field_of(place, "page"), field_of(place, "set")), (Some(&page), Some(&set)), "the block's own")?;
    Ok(())
}

/// A file block's name is lettering, and offidia translates it with the block; a callout made without an icon
/// gets the light bulb `createBlock` gives it, and so does one marked with an offidia asset, which no icon slot
/// shows; no other type gets an icon of its own.
///
/// Mutation this catches: the name left untranslated — a Korean file name in an English page; the default
/// dropped — the callout renders iconless where the editor always gives it one; the default spread — a
/// paragraph carries an icon chip; an `asset:` icon kept — the callout shows the reference as text.
#[test]
fn a_files_name_is_lettered_and_a_callouts_icon_is_the_editors_default() -> erris::Result<()> {
    const KOREAN: &str = "작업 요약.csv";
    let english = dictionary(&[(KOREAN, Some("task-summary.csv"))]);
    let blocks = written(
        json!([
            { "id": "b-1", "type": "file", "name": KOREAN, "src": "data:csv", "size": 220 },
            { "id": "b-2", "type": "callout", "html": "note" },
            { "id": "b-3", "type": "p", "html": "line" },
            { "id": "b-4", "type": "callout", "html": "brand", "icon": "asset:emoji-offidia" }
        ]),
        &english,
        &HashMap::new(),
        &BTreeMap::new(),
    )?;
    let (doc, _update) = applied("t", &blocks)?;
    let root = blocks_root(&doc);
    let txn = doc.transact();
    let field_of =
        |id: &str, key: &str| -> erris::Result<Option<String>> { Ok(text_field(&map_of(&root, &txn, id)?, &txn, key)) };
    be::eq!(field_of("b-1", "name")?.as_deref(), Some("task-summary.csv"), "the file's name, lettered")?;
    let size = number_field(&map_of(&root, &txn, "b-1")?, &txn, "size");
    let size = be::some!(size, "a file's size is a number the editor reads")?;
    be::sure!(matches!(size, Number::Int(220)), "a whole number, written as one: {size:?}")?;
    be::eq!(field_of("b-2", "icon")?.as_deref(), Some("💡"), "the light bulb for the callout")?;
    be::eq!(field_of("b-3", "icon")?, None, "and none for the paragraph")?;
    be::eq!(field_of("b-4", "icon")?.as_deref(), Some("💡"), "an asset is no mark: the light bulb instead")?;
    Ok(())
}

/// A page applied whole: the title reads back, every block has its map under offidia's id with its `html`
/// text, and the maps sorted by `pos` come in the order the blocks were given; `indent` is yrs's integer
/// number on lib0's integer tag, a fractional `width` stays a float on one of its tags, and a block with no
/// indent carries no `indent` key.
///
/// Mutation this catches: the maps compared in insertion order and never sorted by `pos` — a page whose keys
/// were drawn in reverse would read as a shuffled page; `indent` written as a float where offidia wrote a
/// whole number — the bytes stop being the ones `Y.Map.set` makes for `2`; a fractional number forced to an
/// integer — a half of a pixel is a whole one; a block written without its `html` text — the editor expects
/// the shared text of every block from birth.
#[test]
fn the_update_holds_the_title_and_one_map_per_block_in_the_order_of_its_keys() -> erris::Result<()> {
    let blocks = written(
        json!([
            { "id": "b-1", "type": "p", "html": "first" },
            { "id": "b-2", "type": "bullet", "html": "under", "indent": 2 },
            { "id": "b-3", "type": "image", "src": "https://example.test/pic.png", "width": 48.5 },
            { "id": "b-4", "type": "todo", "html": "a task", "checked": true }
        ]),
        &no_dictionary(),
        &HashMap::new(),
        &BTreeMap::new(),
    )?;
    let title = "Getting started";
    let (doc, update) = applied(title, &blocks)?;
    let title_root = doc.get_or_insert_text("title");
    let root = blocks_root(&doc);
    let txn = doc.transact();
    be::eq!(title_root.get_string(&txn).as_str(), title, "the title text reads back")?;

    let mut in_order = entries(&root, &txn)?;
    be::eq!(in_order.len(), blocks.len(), "one entry per block")?;
    for (_key, map) in &in_order {
        be::ok!(html_text(map, &txn), "every entry is a map whose `html` is a text")?;
    }
    in_order.sort_by(|(left, _lhs), (right, _rhs)| left.cmp(right));

    let mut chain: Vec<String> = Vec::with_capacity(blocks.len());
    let mut prev: Option<String> = None;
    for _ in &blocks {
        let key = be::ok!(model::position::key_between(prev.as_deref(), None), "the chain the blocks were placed on")?;
        chain.push(key.clone());
        prev = Some(key);
    }
    for (index, (id, map)) in in_order.iter().enumerate() {
        let want_key = be::some!(chain.get(index), "the chain reaches {index}")?;
        let got_key = text_field(map, &txn, "pos");
        be::eq!(got_key.as_deref(), Some(want_key.as_str()), "the `pos` keys are the chain a0, a1, … in order")?;
        let want_id = be::some!(blocks.get(index), "a block was placed at {index}")?;
        be::eq!(id.as_str(), want_id.id.as_str(), "each under offidia's own block id")?;
        let want_type = type_of(&blocks, index);
        let got_type = text_field(map, &txn, "type").unwrap_or_default();
        be::eq!(
            got_type.as_str(),
            want_type.as_str(),
            "the {index}th map in `pos` order is the {index}th block given"
        )?;
    }

    let indented = map_of(&root, &txn, "b-2")?;
    let indent = number_field(&indented, &txn, "indent");
    let indent = be::some!(indent, "the `indent: 2` block carries its indent")?;
    be::sure!(matches!(indent, Number::Int(2)), "a whole number is yrs's integer, not a float: {indent:?}")?;
    be::eq!(tag_under(&update, "indent")?, 125, "lib0's integer tag, the bytes the browser writes, not bigint's 122")?;
    let image = map_of(&root, &txn, "b-3")?;
    let width = number_field(&image, &txn, "width");
    let width = be::some!(width, "the `width: 48.5` block carries its width")?;
    let fractional = matches!(width, Number::Float(value) if value == 48.5);
    be::sure!(fractional, "a fractional number stays a float; got {width:?}")?;
    let tag = tag_under(&update, "width")?;
    be::sure!(tag == 123 || tag == 124, "a float on a float tag, which Yjs reads as a number; got {tag}")?;
    let plain = map_of(&root, &txn, "b-1")?;
    be::sure!(plain.get(&txn, "indent").is_none(), "a block with no indent carries no `indent` key")?;
    Ok(())
}

/// An icon goes into the document's root map `page`, under the key `icon`; a page written without one
/// leaves no `page` root at all.
///
/// Mutation this catches: the icon written into a block or under another key — the copy rule reads a
/// place nothing writes; an empty `page` root written for every page — every document carries a map
/// holding nothing, and a page cannot tell "no mark" from "no document".
#[test]
fn the_icon_goes_into_the_page_root() -> erris::Result<()> {
    let update = page_update("T", Some("🌿"), &[], &[], &Records::default())?;
    let doc = Doc::new();
    let decoded = be::ok!(Update::decode_v1(&update), "the bytes decode as a v1 update")?;
    be::ok!(doc.transact_mut().apply_update(decoded), "the update applies to a fresh doc")?;
    let txn = doc.transact();
    let page = be::some!(txn.get_map("page"), "the document grew a root map `page`")?;
    let icon = match page.get(&txn, "icon") {
        Some(Out::Any(Any::String(mark))) => Some(mark.to_string()),
        _other => None,
    };
    be::eq!(icon.as_deref(), Some("🌿"), "and its `icon` is the mark")?;
    drop(txn);

    let update = page_update("T", None, &[], &[], &Records::default())?;
    let plain = Doc::new();
    let decoded = be::ok!(Update::decode_v1(&update), "the bytes decode as a v1 update")?;
    be::ok!(plain.transact_mut().apply_update(decoded), "the update applies to a fresh doc")?;
    let txn = plain.transact();
    be::sure!(txn.get_map("page").is_none(), "a page with no icon writes nothing under `page`")?;
    Ok(())
}

/// The `type` field of the block a test wrote at `index`, to read the same block back.
fn type_of(blocks: &[BlockOut], index: usize) -> String {
    let field = blocks
        .get(index)
        .and_then(|out| out.fields.iter().find(|(key, _value)| key == "type"))
        .map(|(_key, value)| value.to_string());
    field.unwrap_or_default()
}

/// The escapes themselves: `&`, `<`, `>` and U+00A0 take the serializer's entities and every newline stands
/// as `<br>` — a `&` in the input is never eaten by a later substitution.
///
/// Mutation this catches: escaping `&` after the other entities — `&lt;` would come out as `&amp;lt;`; the
/// U+00A0 arm dropped — a non-breaking space reaches the editor raw.
#[test]
fn text_to_html_escapes_in_the_right_order() -> erris::Result<()> {
    be::eq!(text_to_html("a & b").as_str(), "a &amp; b", "a bare & escapes once")?;
    be::eq!(text_to_html("<a>&\u{a0}").as_str(), "&lt;a&gt;&amp;&nbsp;", "all four at once")?;
    be::eq!(text_to_html("one\ntwo").as_str(), "one<br>two", "a newline is a break")?;
    be::eq!(text_to_html("plain").as_str(), "plain", "and plain text passes whole")?;
    Ok(())
}

/// offidia's `tags` list becomes Titus's stored form (D-047): one `tag:<key>` a tag holding its clean name, the
/// first of a key in the list's order, at most fifty; a name that is no string, or cleans to nothing, goes.
///
/// Mutation this catches: the list stored as one value (two members' tags would overwrite each other); the key not
/// lowered (`Work` and `work` two tags); the last of a key winning; the name stored uncleaned; a number or a blank
/// kept; no limit.
#[test]
fn a_pages_tags_become_one_key_a_tag() -> erris::Result<()> {
    let page: OffidiaPage =
        serde_json::from_value(json!({"id": "p", "tags": [" #Work / Titus ", "work/titus", 7, "  ", "Home"]}))?;
    let wanted =
        vec![("tag:work/titus".to_owned(), Any::from("Work/Titus")), ("tag:home".to_owned(), Any::from("Home"))];
    be::eq!(&page_look(&page), &wanted, "each tag its own key, the first form of a key kept")?;
    let names: Vec<String> = (0..60).map(|n| format!("t{n}")).collect();
    let many: OffidiaPage = serde_json::from_value(json!({"id": "p", "tags": names}))?;
    be::eq!(page_look(&many).len(), model::tag::TAGS_PER_PAGE, "fifty at most")?;
    Ok(())
}

/// One block `unfold_columns` gives back, as `(id, indent, col, colw)`.
type Unfolded = (String, u64, Option<String>, Option<f64>);

/// The blocks `unfold_columns` gives back.
fn unfolded(list: serde_json::Value) -> erris::Result<Vec<Unfolded>> {
    let items = be::some!(list.as_array(), "the test's blocks are a JSON array")?;
    let mut blocks = Vec::with_capacity(items.len());
    for item in items {
        blocks.push(be::some!(item.as_object(), "the test's block is a JSON object")?.clone());
    }
    Ok(doc::unfold_columns(&blocks)
        .iter()
        .map(|block| {
            let id = block.get("id").and_then(serde_json::Value::as_str).unwrap_or_default().to_owned();
            let indent = block.get("indent").and_then(serde_json::Value::as_u64).unwrap_or(0);
            let col = block.get("col").and_then(serde_json::Value::as_str).map(str::to_owned);
            let colw = block.get("colw").and_then(serde_json::Value::as_f64);
            (id, indent, col, colw)
        })
        .collect())
}

/// offidia's row of columns at the page's top: the `columns` and `column` blocks go, each column's content comes up by
/// two and says its column at depth 0 (a child keeps its depth under it, with no column of its own), a share is kept
/// rounded and a share of 1 or out of range is none, and a block after the row stands at full width; an own `col` of
/// offidia's goes.
///
/// Mutation this catches: the markers written (or counted as skipped); the depth left as it was (the content two levels
/// in); a child given a `col`; `w` not read, or a `w` of 1 or 40 written; a block after the row still in its last
/// column; a stray `col` of offidia's kept.
#[test]
fn a_row_of_columns_becomes_blocks_that_name_their_column() -> erris::Result<()> {
    let got = unfolded(json!([
        { "id": "a", "type": "p", "col": "x/y" },
        { "id": "row", "type": "columns" },
        { "id": "c1", "type": "column", "indent": 1, "w": 1.4004 },
        { "id": "l", "type": "p", "indent": 2 },
        { "id": "lk", "type": "p", "indent": 3 },
        { "id": "c2", "type": "column", "indent": 1, "w": 1 },
        { "id": "r", "type": "h2", "indent": 2 },
        { "id": "c3", "type": "column", "indent": 1, "w": 40 },
        { "id": "s", "type": "p", "indent": 2 },
        { "id": "after", "type": "p" },
    ]))?;
    let want = vec![
        ("a".to_owned(), 0, None, None),
        ("l".to_owned(), 0, Some("r1/c1".to_owned()), Some(1.4)),
        ("lk".to_owned(), 1, None, None),
        ("r".to_owned(), 0, Some("r1/c2".to_owned()), None),
        ("s".to_owned(), 0, Some("r1/c3".to_owned()), None),
        ("after".to_owned(), 0, None, None),
    ];
    be::eq!(got, want, "the markers gone, the content up by two, each top block naming its column")?;
    Ok(())
}

/// A row inside a toggle, and a row inside a column, are written one block after another: the first inside the toggle,
/// up by two, with no column; the second in the outer column, up by four.
///
/// Mutation this catches: a deeper row read as columns (a `col` on blocks under a toggle, which the editor would ignore
/// but a later outdent would not); an inner row's blocks given columns of their own, or left two levels too deep.
#[test]
fn a_row_deeper_or_inside_a_column_stands_one_block_after_another() -> erris::Result<()> {
    let got = unfolded(json!([
        { "id": "t", "type": "toggle" },
        { "id": "row", "type": "columns", "indent": 1 },
        { "id": "c1", "type": "column", "indent": 2 },
        { "id": "a", "type": "p", "indent": 3 },
        { "id": "c2", "type": "column", "indent": 2 },
        { "id": "b", "type": "p", "indent": 3 },
        { "id": "outer", "type": "columns" },
        { "id": "o1", "type": "column", "indent": 1 },
        { "id": "inner", "type": "columns", "indent": 2 },
        { "id": "i1", "type": "column", "indent": 3 },
        { "id": "x", "type": "p", "indent": 4 },
        { "id": "i2", "type": "column", "indent": 3 },
        { "id": "y", "type": "p", "indent": 4 },
        { "id": "o2", "type": "column", "indent": 1 },
        { "id": "z", "type": "p", "indent": 2 },
    ]))?;
    let want = vec![
        ("t".to_owned(), 0, None, None),
        ("a".to_owned(), 1, None, None),
        ("b".to_owned(), 1, None, None),
        ("x".to_owned(), 0, Some("r6/c1".to_owned()), None),
        ("y".to_owned(), 0, Some("r6/c1".to_owned()), None),
        ("z".to_owned(), 0, Some("r6/c2".to_owned()), None),
    ];
    be::eq!(got, want, "a deeper row inside its toggle, an inner row in the outer column")?;
    Ok(())
}
