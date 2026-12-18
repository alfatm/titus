//! The document as the editor would read it: the update applied to a fresh `yrs::Doc`, the title text
//! read back, one block map per spec with its `html` text and an ascending `pos`, the indent a JS number
//! and never a BigInt, the code block's text escaped the way `sanitize.ts` escapes it, and the callout's
//! default icon kept to the callout.

use crate::dataset::BlockSpec;
use crate::doc::{page_update, text_to_html};
use erris::be;
use erris::prelude::*;
use yrs::updates::decoder::Decode;
use yrs::{Any, Doc, GetString, Map, MapRef, Number, Out, TextRef, Transact, Transaction, Update};

/// A text block with its inline HTML and everything else at its default.
fn text_block(kind: &str, html: &str) -> BlockSpec {
    BlockSpec {
        kind: kind.to_string(),
        html: Some(html.to_string()),
        text: None,
        indent: 0,
        checked: false,
        open: false,
        lang: None,
        color: None,
        icon: None,
    }
}

/// A code block over plain `text`.
fn code_block(text: &str) -> BlockSpec {
    let mut block = text_block("code", "");
    block.html = None;
    block.text = Some(text.to_string());
    block
}

/// The update applied to a fresh doc.
fn applied(update: &[u8]) -> erris::Result<Doc> {
    let doc = Doc::new();
    let decoded = be::ok!(Update::decode_v1(update), "the bytes decode as a v1 update")?;
    let outcome = doc.transact_mut().apply_update(decoded);
    be::ok!(outcome, "the update applies to a fresh doc")?;
    Ok(doc)
}

/// The block maps of the `blocks` root. The root is taken before a transaction opens:
/// `Doc::get_or_insert_map` takes its own write transaction and deadlocks beside a live one.
fn block_maps(blocks: &MapRef, txn: &Transaction) -> Vec<MapRef> {
    blocks
        .iter(txn)
        .filter_map(|(_key, out)| {
            match out {
                Out::YMap(map) => Some(map),
                _other => None,
            }
        })
        .collect()
}

/// A block field as the string the editor would read.
fn field(block: &MapRef, txn: &Transaction, key: &str) -> Option<String> {
    match block.get(txn, key) {
        Some(Out::Any(Any::String(s))) => Some(s.to_string()),
        _other => None,
    }
}

/// A block's `html` text, which every block must carry.
fn html_text(block: &MapRef, txn: &Transaction) -> erris::Result<TextRef> {
    match block.get(txn, "html") {
        Some(Out::YText(text)) => Ok(text),
        other => Err(erris::report!("the block carries {other:?} where its `html` text belongs")),
    }
}

/// A page applied whole: the title reads back, every spec has its map with its `html` text, the `pos`
/// keys ascend in spec order, an `indent: 2` block carries `Any::Number(2.0)` and an `indent: 0` block
/// carries no `indent` at all.
///
/// Mutation this catches: the indent written as `Number::Int` — Yjs hands the editor a `bigint` for
/// one, which its `typeof v === 'number'` refuses and the block loses its indent; a block created
/// without its `html` text — the editor expects the shared text of every block from birth; the `pos`
/// keys drawn out of order or all equal — the page order stops existing.
#[test]
fn the_update_holds_the_title_and_one_map_per_block() -> erris::Result<()> {
    let mut nested = text_block("bullet", "under");
    nested.indent = 2;
    let blocks = vec![text_block("p", "first"), nested, text_block("todo", "a task"), code_block("x")];
    let title = "О странице";
    let update = page_update(title, &blocks)?;

    let doc = applied(&update)?;
    let title_root = doc.get_or_insert_text("title");
    let blocks_root = doc.get_or_insert_map("blocks");
    let txn = doc.transact();
    let read_title = title_root.get_string(&txn);
    be::eq!(read_title.as_str(), title, "the title text reads back")?;

    let maps = block_maps(&blocks_root, &txn);
    be::eq!(maps.len(), blocks.len(), "one entry per spec")?;
    let mut positions = Vec::new();
    for block in &maps {
        be::ok!(html_text(block, &txn), "every entry is a map whose `html` is a text")?;
        let pos_field = field(block, &txn, "pos");
        let pos = be::some!(pos_field.as_deref(), "every entry carries its `pos`")?;
        positions.push(pos.to_string());
    }
    positions.sort();
    positions.dedup();
    be::eq!(positions.len(), blocks.len(), "the `pos` keys ascend in spec order, none shared")?;
    let mut expected: Vec<String> = Vec::new();
    let mut prev: Option<String> = None;
    for _ in &blocks {
        let key =
            be::ok!(model::position::key_between(prev.as_deref(), None), "the chain of keys the specs were placed on")?;
        expected.push(key.clone());
        prev = Some(key);
    }
    let read: Vec<&str> = positions.iter().map(String::as_str).collect();
    let want: Vec<&str> = expected.iter().map(String::as_str).collect();
    be::eq!(read.as_slice(), want.as_slice(), "and they are the chain a0, a1, …")?;

    for block in &maps {
        let kind = field(block, &txn, "type");
        match kind.as_deref() {
            Some("bullet") => {
                let indent = block.get(&txn, "indent");
                let float = matches!(&indent, Some(Out::Any(Any::Number(Number::Float(n)))) if *n == 2.0);
                let why = "a `Number::Int` encodes as a bigint the editor refuses";
                be::sure!(
                    float,
                    "the `indent: 2` block carries `Number::Float(2.0)`, never `Number::Int` — {why}; got {indent:?}"
                )?;
            }
            Some(other) => {
                let missing = block.get(&txn, "indent").is_none();
                be::sure!(missing, "the `indent: 0` block (`{other}`) carries no `indent` key")?;
            }
            None => return Err(erris::report!("a block map was written without its `type`")),
        }
    }
    Ok(())
}

/// A code block's `html` is its text escaped the way `textToHtml` escapes it: `a < b && c\nd` is stored
/// as `a &lt; b &amp;&amp; c<br>d`.
///
/// Mutation this catches: unescaped code — a `<` stored raw into the shared text becomes markup the
/// editor's renderer parses, and the line break without its `<br>` vanishes.
#[test]
fn the_code_block_text_is_escaped_as_the_editor_escapes_it() -> erris::Result<()> {
    let update = page_update("t", &[code_block("a < b && c\nd")])?;
    let doc = applied(&update)?;
    let blocks_root = doc.get_or_insert_map("blocks");
    let txn = doc.transact();
    let maps = block_maps(&blocks_root, &txn);
    let block = be::some!(maps.first(), "the one block")?;
    let html = be::ok!(html_text(block, &txn), "the code block carries its text")?;
    be::eq!(html.get_string(&txn).as_str(), "a &lt; b &amp;&amp; c<br>d", "escaped whole")?;
    Ok(())
}

/// The escapes themselves: `&`, `<`, `>` and U+00A0 take the serializer's entities and every newline
/// stands as `<br>` — a `&` in an input is never eaten by a later substitution.
///
/// Mutation this catches: escaping `&` after the other entities — `&lt;` would come out as
/// `&amp;lt;`; the U+00A0 arm dropped — a non-breaking space reaches the editor raw.
#[test]
fn text_to_html_escapes_in_the_right_order() -> erris::Result<()> {
    be::eq!(text_to_html("a & b").as_str(), "a &amp; b", "a bare & escapes once")?;
    be::eq!(text_to_html("<a>&\u{a0}").as_str(), "&lt;a&gt;&amp;&nbsp;", "all four at once")?;
    be::eq!(text_to_html("one\ntwo").as_str(), "one<br>two", "a newline is a break")?;
    be::eq!(text_to_html("plain").as_str(), "plain", "and plain text passes whole")?;
    Ok(())
}

/// A callout without an icon stores the light bulb — the editor's own default — and a `p` stores no
/// `icon` at all.
///
/// Mutation this catches: the default dropped — the callout renders iconless where the editor always
/// gives it one; the default spread to the other types — a paragraph carries an icon chip.
#[test]
fn the_callout_default_icon_is_kept_to_the_callout() -> erris::Result<()> {
    let update = page_update("t", &[text_block("callout", "note"), text_block("p", "line")])?;
    let doc = applied(&update)?;
    let blocks_root = doc.get_or_insert_map("blocks");
    let txn = doc.transact();
    let maps = block_maps(&blocks_root, &txn);
    be::eq!(maps.len(), 2, "both blocks")?;
    for block in &maps {
        match field(block, &txn, "type").as_deref() {
            Some("callout") => {
                let icon_field = field(block, &txn, "icon");
                let icon = be::some!(icon_field.as_deref(), "the callout carries the default icon")?;
                be::eq!(icon, "💡", "the light bulb the editor gives")?;
            }
            Some(other) => {
                let no_icon = block.get(&txn, "icon").is_none();
                be::sure!(no_icon, "the `{other}` block carries no icon")?;
            }
            None => return Err(erris::report!("a block map was written without its `type`")),
        }
    }
    Ok(())
}
