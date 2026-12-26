//! Unit tests for [`crate::revert`]: the edit that makes a page read as it read after an earlier edit
//! (D-020). Everything runs over plain documents — no room, no journal — and each test names the mutation
//! of "restore the page, keep every caret and every keystroke" it exists to catch.

use crate::revert::revert_update;
use erris::be;
use erris::prelude::*;
use model::id::ThreadId;
use std::collections::BTreeMap;
use yrs::updates::decoder::Decode;
use yrs::{Any, Doc, GetString, Map, MapPrelim, Number, Out, ReadTxn, StateVector, Text, TextPrelim, Transact, Update};

/// The editor's names for the parts of a page (`page.ts`), the ones `revert.rs` matches on.
const TITLE: &str = "title";
const PAGE: &str = "page";
const BLOCKS: &str = "blocks";
const HTML: &str = "html";
const DELETED: &str = "deleted";
const ICON: &str = "icon";

/// One client's copy of a page, built the way the editor builds it: the root text `title`, the root map
/// `page` of page-wide fields, and the root map `blocks` of block maps, every block holding its `html`
/// text from birth (`page.ts`). Each change returns the transaction's update (v1), the bytes a peer or
/// the journal would receive.
struct Page {
    doc: Doc,
}

impl Page {
    /// A page of a client with its own id.
    fn new(client: u64) -> Self {
        Self { doc: Doc::with_client_id(client) }
    }

    /// The document's whole state as one v1 update: everything the journal would hold for it.
    fn state(&self) -> Vec<u8> {
        let txn = self.doc.transact();
        txn.encode_state_as_update_v1(&StateVector::default())
    }

    /// Give the page this title, replacing what it had.
    fn set_title(&self, text: &str) -> Vec<u8> {
        let title = self.doc.get_or_insert_text(TITLE);
        let mut txn = self.doc.transact_mut();
        let len = title.len(&txn);
        title.remove_range(&mut txn, 0, len);
        title.push(&mut txn, text);
        txn.encode_update_v1()
    }

    /// Set the page's icon, under the root map `page` (D-021).
    fn set_icon(&self, icon: &str) -> Vec<u8> {
        let page = self.doc.get_or_insert_map(PAGE);
        let mut txn = self.doc.transact_mut();
        page.insert(&mut txn, ICON, icon);
        txn.encode_update_v1()
    }

    /// Take the icon's key out of the page's map.
    fn remove_icon(&self) -> Vec<u8> {
        let page = self.doc.get_or_insert_map(PAGE);
        let mut txn = self.doc.transact_mut();
        page.remove(&mut txn, ICON);
        txn.encode_update_v1()
    }

    /// Insert a block: a map under `blocks` holding `fields` and its `html` text.
    fn insert_block(&self, key: &str, fields: &[(&str, Any)], html: &str) -> Vec<u8> {
        let blocks = self.doc.get_or_insert_map(BLOCKS);
        let mut txn = self.doc.transact_mut();
        let block = blocks.insert(&mut txn, key, MapPrelim::default());
        for (field, value) in fields {
            block.insert(&mut txn, *field, value.clone());
        }
        block.insert(&mut txn, HTML, TextPrelim::new(html));
        txn.encode_update_v1()
    }

    /// Rewrite the block's `html` as a whole string — a builder's blunt edit; the revert's minimal cut
    /// over prefix and suffix is what the tests measure.
    fn set_block_html(&self, key: &str, html: &str) -> erris::Result<Vec<u8>> {
        let blocks = self.doc.get_or_insert_map(BLOCKS);
        let mut txn = self.doc.transact_mut();
        let text = Self::html_of(&blocks, &mut txn, key)?;
        let len = text.len(&txn);
        text.remove_range(&mut txn, 0, len);
        text.push(&mut txn, html);
        Ok(txn.encode_update_v1())
    }

    /// Mark the block `deleted`, the editor's delete: no entry is removed (D-011).
    fn mark_deleted(&self, key: &str) -> erris::Result<Vec<u8>> {
        let blocks = self.doc.get_or_insert_map(BLOCKS);
        let mut txn = self.doc.transact_mut();
        let held = blocks.get(&txn, key);
        let found = be::some!(held, "the block the test marks deleted is in the map")?;
        let block = match found {
            Out::YMap(block) => block,
            _ => return Err(erris::report!("the entry the test marks deleted is not a block map")),
        };
        block.insert(&mut txn, DELETED, true);
        Ok(txn.encode_update_v1())
    }

    /// Place an embed in the block's `html` text at index `at`, the way a pasted image does: the text's
    /// length counts it and its string does not.
    fn embed_in_html(&self, key: &str, at: u32) -> erris::Result<Vec<u8>> {
        let blocks = self.doc.get_or_insert_map(BLOCKS);
        let mut txn = self.doc.transact_mut();
        let text = Self::html_of(&blocks, &mut txn, key)?;
        text.insert_embed(&mut txn, at, Any::from("img"));
        Ok(txn.encode_update_v1())
    }

    /// Write a value straight into the `blocks` map — the way an entry that is not a block gets in.
    fn set_blocks_entry(&self, key: &str, value: Any) -> Vec<u8> {
        let blocks = self.doc.get_or_insert_map(BLOCKS);
        let mut txn = self.doc.transact_mut();
        blocks.insert(&mut txn, key, value);
        txn.encode_update_v1()
    }

    /// Open a nested map under a block's `field`, holding one text under `inner` — the way a block
    /// holds a structured sub-part.
    fn insert_nested(&self, key: &str, field: &str, inner: &str) -> erris::Result<Vec<u8>> {
        let blocks = self.doc.get_or_insert_map(BLOCKS);
        let mut txn = self.doc.transact_mut();
        let held = blocks.get(&txn, key);
        let found = be::some!(held, "the block the test nests into is in the map")?;
        let block = match found {
            Out::YMap(block) => block,
            _ => return Err(erris::report!("the entry the test names is not a block map")),
        };
        let nested = block.insert(&mut txn, field, MapPrelim::default());
        nested.insert(&mut txn, "inner", TextPrelim::new(inner));
        Ok(txn.encode_update_v1())
    }

    /// Insert a one-row table, returning its shared maps for further edits.
    fn insert_table(&self, key: &str) -> (yrs::MapRef, yrs::MapRef, yrs::MapRef, yrs::MapRef) {
        let blocks = self.doc.get_or_insert_map(BLOCKS);
        let mut txn = self.doc.transact_mut();
        let table = blocks.insert(&mut txn, key, MapPrelim::default());
        table.insert(&mut txn, "type", "table");
        table.insert(&mut txn, "pos", "a0");
        table.insert(&mut txn, HTML, TextPrelim::new(""));
        let cols = table.insert(&mut txn, "cols", MapPrelim::default());
        let col = cols.insert(&mut txn, "c1", MapPrelim::default());
        col.insert(&mut txn, "pos", "a0");
        let rows = table.insert(&mut txn, "rows", MapPrelim::default());
        let row = rows.insert(&mut txn, "r1", MapPrelim::default());
        row.insert(&mut txn, "pos", "a0");
        let cells = row.insert(&mut txn, "cells", MapPrelim::default());
        cells.insert(&mut txn, "c1", TextPrelim::new("one"));
        row.insert(&mut txn, "colors", MapPrelim::default());
        (cols, rows, row, cells)
    }

    /// The block's `html` text, the shared text every block holds.
    fn html_of(blocks: &yrs::MapRef, txn: &mut yrs::TransactionMut, key: &str) -> erris::Result<yrs::TextRef> {
        let held = blocks.get(txn, key);
        let found = be::some!(held, "the block the test names is in the map")?;
        let block = match found {
            Out::YMap(block) => block,
            _ => return Err(erris::report!("the entry the test names is not a block map")),
        };
        let held = block.get(txn, HTML);
        let found = be::some!(held, "the block the test names holds its html")?;
        match found {
            Out::YText(text) => Ok(text),
            _ => Err(erris::report!("the block's html is not a text")),
        }
    }
}

/// Load one v1 update into `doc`.
fn apply(doc: &Doc, update: &[u8]) -> erris::Result<()> {
    let decoded = Update::decode_v1(update).wrap_report(format_args!("a state made by the test does not decode"))?;
    doc.transact_mut().apply_update(decoded).wrap_report(format_args!("a state made by the test does not apply"))?;
    Ok(())
}

/// An update that depends on content an earlier update of its document wrote, without that earlier
/// update: it decodes and applies without error — yrs parks it as pending, waiting for a dependency it will
/// never see. That is the state a journal gap leaves behind.
fn dependent_update() -> Vec<u8> {
    let source = Doc::with_client_id(7);
    let title = source.get_or_insert_text(TITLE);
    {
        let mut txn = source.transact_mut();
        title.push(&mut txn, "hello");
    }
    let mut txn = source.transact_mut();
    title.push(&mut txn, " world");
    txn.encode_update_v1()
}

/// A peer's concurrent edit to `current`, merged with the revert's edit toward `target_state` in both
/// arrival orders, and the title both orders read. `peer` writes into the title of a second client's
/// document that loaded `current`, as a peer's edit builds on what it has.
fn merged_with_peer(
    current: &[u8],
    target_state: &[u8],
    peer: impl Fn(&yrs::TextRef, &mut yrs::TransactionMut),
) -> erris::Result<String> {
    let peer_doc = Doc::with_client_id(2);
    apply(&peer_doc, current)?;
    let peer_title = peer_doc.get_or_insert_text(TITLE);
    let peer_update = {
        let mut txn = peer_doc.transact_mut();
        peer(&peer_title, &mut txn);
        txn.encode_update_v1()
    };
    let edit = be::some!(revert_update(current, target_state)?, "a revert this test asks for has an edit to make")?;
    let mut both: Option<String> = None;
    for (first, second) in [(edit.as_slice(), peer_update.as_slice()), (peer_update.as_slice(), edit.as_slice())] {
        let doc = Doc::new();
        apply(&doc, current)?;
        apply(&doc, first)?;
        apply(&doc, second)?;
        let txn = doc.transact();
        let title = match txn.get_text(TITLE) {
            Some(text) => text.get_string(&txn),
            None => String::new(),
        };
        match &both {
            Some(seen) => be::eq!(seen.clone(), title, "both arrival orders read the same title")?,
            None => both = Some(title),
        };
    }
    match both {
        Some(title) => Ok(title),
        None => Err(erris::report!("the merge read a title in neither order")),
    }
}

/// A block as the editor reads it: every field rendered as text (`Any` via `to_string`, a text via
/// `get_string`).
type Fields = BTreeMap<String, String>;

/// The way the editor sees a page: its title, its icon, and for every block not marked `deleted`, its
/// fields rendered as text (`Any` via `to_string`, a text via `get_string`).
fn reading(state: &[u8]) -> erris::Result<(String, Option<String>, BTreeMap<String, Fields>)> {
    let doc = Doc::new();
    apply(&doc, state)?;
    let txn = doc.transact();
    let held = txn.get_text(TITLE);
    let title = match &held {
        Some(text) => text.get_string(&txn),
        None => String::new(),
    };
    let held = txn.get_map(PAGE);
    let icon = match &held {
        Some(page) => {
            let icon = page.get(&txn, ICON);
            match icon {
                Some(Out::Any(icon)) => Some(icon.to_string()),
                _ => None,
            }
        }
        None => None,
    };
    let mut blocks: BTreeMap<String, Fields> = BTreeMap::new();
    let held = txn.get_map(BLOCKS);
    if let Some(blocks_map) = held {
        let mut entries: Vec<(String, Out)> = Vec::new();
        for (key, value) in blocks_map.iter(&txn) {
            entries.push((key.to_string(), value));
        }
        for (key, value) in entries {
            let block = match value {
                Out::YMap(block) => block,
                _ => continue,
            };
            let mark = block.get(&txn, DELETED);
            let deleted = matches!(&mark, Some(Out::Any(Any::Bool(true))));
            if deleted {
                continue;
            }
            let mut fields: BTreeMap<String, String> = BTreeMap::new();
            let mut held_fields: Vec<(String, Out)> = Vec::new();
            for (field, value) in block.iter(&txn) {
                held_fields.push((field.to_string(), value));
            }
            for (field, value) in held_fields {
                let rendered = match value {
                    Out::Any(value) => value.to_string(),
                    Out::YText(text) => text.get_string(&txn),
                    _ => continue,
                };
                fields.insert(field, rendered);
            }
            blocks.insert(key, fields);
        }
    }
    Ok((title, icon, blocks))
}

/// The revert's edit for `current` toward `target_state`, applied: a fresh document that first loaded
/// `current`'s whole state and then took the edit. Returns that document's whole state.
fn revert_applied(current: &Page, target_state: &[u8]) -> erris::Result<Vec<u8>> {
    let current_state = current.state();
    let edit =
        be::some!(revert_update(&current_state, target_state)?, "a revert these tests ask for has an edit to make")?;
    let after = Doc::new();
    apply(&after, &current_state)?;
    apply(&after, &edit)?;
    let txn = after.transact();
    Ok(txn.encode_state_as_update_v1(&StateVector::default()))
}

/// The block map a state holds under `key`, with the document it was read from (the caller reads the
/// block through a transaction of its own on that document).
fn block_of(state: &[u8], key: &str) -> erris::Result<(Doc, yrs::MapRef)> {
    let doc = Doc::new();
    apply(&doc, state)?;
    let block = {
        let txn = doc.transact();
        let held = txn.get_map(BLOCKS);
        let blocks_map = be::some!(held, "the state holds the blocks root")?;
        let held = blocks_map.get(&txn, key);
        let found = be::some!(held, "the state holds the block the test names")?;
        match found {
            Out::YMap(block) => block,
            _ => return Err(erris::report!("the block the test names is not a map")),
        }
    };
    Ok((doc, block))
}

/// Restoring the title leaves the page reading exactly as the target version.
/// Mutation this catches: the `title` root being skipped; the insert landing at the wrong offset.
#[test]
fn a_title_reads_as_the_target() -> erris::Result<()> {
    let target = Page::new(1);
    target.set_title("Hello");
    let current = Page::new(2);
    current.set_title("Hello");
    current.set_title("Hello world");
    let after = revert_applied(&current, &target.state())?;
    be::eq!(reading(&after)?, reading(&target.state())?, "the reverted page reads as the target page does")
}

/// The revert cuts only what the target lacks, so a peer's character stays where it was typed, in
/// either arrival order (D-005): typed after the cut it keeps the end, typed inside the kept part it
/// stays inside it. A whole-text replacement would not lose the peer's character — Yjs keeps inserts
/// into deleted ranges — but it would move it to the front ("Xabc", "Xab").
/// Mutation this catches: whole-text replacement in `set_text` instead of the one cut and insert.
#[test]
fn typing_after_the_cut_survives() -> erris::Result<()> {
    // The target is an earlier state of the same document — what a real version is — not a second,
    // divergent history under the same client id.
    let page = Page::new(1);
    page.set_title("abc");
    let target_state = page.state();
    page.set_title("abcdef");
    let current_state = page.state();
    let title = merged_with_peer(&current_state, &target_state, |text, txn| text.push(txn, "X"))?;
    be::eq!(title, "abcX".to_string(), "a character typed after the cut keeps the end")?;

    let page = Page::new(1);
    page.set_title("ab");
    let target_state = page.state();
    page.set_title("abc");
    let current_state = page.state();
    let title = merged_with_peer(&current_state, &target_state, |text, txn| text.insert(txn, 1, "X"))?;
    be::eq!(title, "aXb".to_string(), "a character typed inside the kept part stays where it was typed")
}

/// A block the target lacks keeps its entry in `blocks`, under the editor's mark; it is not removed.
/// Mutation this catches: `blocks.remove` on a block map.
#[test]
fn a_block_added_since_is_marked_deleted_not_removed() -> erris::Result<()> {
    let target = Page::new(1);
    target.set_title("a page");
    let current = Page::new(2);
    current.set_title("a page");
    current.insert_block("late", &[("type", Any::from("p"))], "typed after the version");
    let after = revert_applied(&current, &target.state())?;
    let (doc, block) = block_of(&after, "late")?;
    let txn = doc.transact();
    let mark = block.get(&txn, DELETED);
    be::eq!(mark, Some(Out::Any(Any::Bool(true))), "the block stands in the map under the editor's deleted mark")?;
    let (_, _, blocks) = reading(&after)?;
    be::sure!(!blocks.contains_key("late"), "and out of sight, the way a marked block reads")
}

/// A block the current page marked deleted since the target comes back: mark taken, text read as the
/// target's.
/// Mutation this catches: skipping the removal of fields the target lacks (the mark would stay).
#[test]
fn a_block_deleted_since_comes_back() -> erris::Result<()> {
    let target = Page::new(1);
    target.insert_block("k", &[("type", Any::from("p"))], "kept");
    let current = Page::new(2);
    current.insert_block("k", &[("type", Any::from("p"))], "kept");
    be::ok!(current.mark_deleted("k"), "the test marks the block deleted")?;
    be::ok!(current.set_block_html("k", "changed"), "the test rewrites the marked block's text")?;
    let after = revert_applied(&current, &target.state())?;
    let (_, _, blocks) = reading(&after)?;
    let fields = be::some!(blocks.get("k"), "the block is back in the page")?;
    let html = be::some!(fields.get(HTML), "and holds its html")?;
    be::eq!(html.clone(), "kept".to_string(), "the text reads as the target's")?;
    be::sure!(!fields.contains_key(DELETED), "the deleted mark is taken back")
}

/// A block the target holds is matched field by field: values set, numbers kept as numbers, fields the
/// target lacks removed.
/// Mutation this catches: added fields not removed; a number rewritten as another `Any` kind.
#[test]
fn fields_match_the_target() -> erris::Result<()> {
    let target = Page::new(1);
    target.insert_block(
        "k",
        &[("type", Any::from("h1")), ("indent", Any::Number(Number::Float(2.0))), ("color", Any::from("blue"))],
        "text",
    );
    let current = Page::new(2);
    current.insert_block("k", &[("type", Any::from("p")), ("checked", Any::Bool(true))], "text");
    let after = revert_applied(&current, &target.state())?;
    let (_, _, blocks) = reading(&after)?;
    let mut want: BTreeMap<String, String> = BTreeMap::new();
    want.insert("color".to_string(), "blue".to_string());
    want.insert("html".to_string(), "text".to_string());
    want.insert("indent".to_string(), "2".to_string());
    want.insert("type".to_string(), "h1".to_string());
    let fields = be::some!(blocks.get("k"), "the block is still the block")?;
    be::eq!(fields.clone(), want, "every field reads as the target's, the added one gone")?;
    let (doc, block) = block_of(&after, "k")?;
    let txn = doc.transact();
    let indent = block.get(&txn, "indent");
    be::eq!(
        indent,
        Some(Out::Any(Any::Number(Number::Float(2.0)))),
        "the target's number reaches the document as a number"
    )
}

/// A block the target holds and the map lacks entirely is written anew under the same key, its texts
/// real texts.
/// Mutation this catches: only matching blocks both sides hold.
#[test]
fn a_block_missing_from_the_map_is_written_anew() -> erris::Result<()> {
    let target = Page::new(1);
    target.insert_block("k", &[("type", Any::from("p"))], "fresh text");
    let current = Page::new(2);
    current.insert_block("other", &[("type", Any::from("p"))], "a block of its own");
    let after = revert_applied(&current, &target.state())?;
    let (_, _, blocks) = reading(&after)?;
    let fields = be::some!(blocks.get("k"), "the block the map lacked is there after the revert")?;
    let html = be::some!(fields.get(HTML), "and holds its html")?;
    be::eq!(html.as_str(), "fresh text", "the new block reads as the target's")?;
    let (doc, block) = block_of(&after, "k")?;
    let txn = doc.transact();
    let held = block.get(&txn, HTML);
    let found = be::some!(held, "the fresh block holds its html")?;
    match found {
        Out::YText(_) => Ok(()),
        _ => Err(erris::report!("the fresh block's html was not written as a text")),
    }
}

/// A page that already reads as the target answers `None`, and so does one whose only difference is a
/// block already marked deleted.
/// Mutation this catches: an empty edit stored as a version; re-marking a deleted block.
#[test]
fn nothing_to_change_answers_none() -> erris::Result<()> {
    let page = Page::new(1);
    page.set_title("same");
    page.set_icon("🌿");
    page.insert_block("k", &[("type", Any::from("p"))], "text");
    let state = page.state();
    be::none!(revert_update(&state, &state)?, "a page asked to read as itself has no edit to make")?;
    let target = Page::new(2);
    target.set_title("same");
    let current = Page::new(1);
    current.set_title("same");
    current.set_icon("🌿");
    current.remove_icon();
    current.insert_block("extra", &[("type", Any::from("p"))], "typed after the version");
    current.mark_deleted("extra")?;
    be::none!(
        revert_update(&current.state(), &target.state())?,
        "a block already marked deleted is not marked again, and an emptied page root reads as none"
    )
}

/// Titles that mix Cyrillic and emoji are cut and re-joined on `char` boundaries, every pair.
/// Mutation this catches: byte arithmetic off a char boundary; a suffix overlapping the prefix.
#[test]
fn multibyte_text_is_cut_on_char_boundaries() -> erris::Result<()> {
    let pairs = [("Привет 👋 мир", "Привет мир"), ("мир", "мир 👋"), ("👋a", "👍a"), ("ёж", ""), ("aaa", "aa")];
    for (now, then) in pairs {
        let current = Page::new(1);
        current.set_title(now);
        let target = Page::new(2);
        target.set_title(then);
        let after = revert_applied(&current, &target.state())?;
        let (title, _, _) = reading(&after)?;
        be::eq!(title, then.to_string(), format!("the revert of {now:?} toward {then:?} lands on char boundaries"))?;
    }
    Ok(())
}

/// A text holding an embed cannot be diffed over its string — it is replaced whole.
/// Mutation this catches: running the prefix/suffix path on a text whose indexes do not match its
/// string.
#[test]
fn an_embed_is_replaced_whole() -> erris::Result<()> {
    let target = Page::new(1);
    target.insert_block("k", &[("type", Any::from("p"))], "plain words");
    let current = Page::new(2);
    current.insert_block("k", &[("type", Any::from("p"))], "some words");
    be::ok!(current.embed_in_html("k", 4), "the test places an embed in the block's text")?;
    let after = revert_applied(&current, &target.state())?;
    let (doc, block) = block_of(&after, "k")?;
    let txn = doc.transact();
    let held = block.get(&txn, HTML);
    let found = be::some!(held, "the reverted block holds its html")?;
    let html = match found {
        Out::YText(html) => html,
        _ => return Err(erris::report!("the reverted html is not a text")),
    };
    be::eq!(
        html.get_string(&txn),
        "plain words".to_string(),
        "the text with an embed reads as the target's, the embed gone"
    )?;
    be::eq!(html.len(&txn), 11, "and holds exactly the target's characters")
}

/// A text holding an embed is replaced whole even when its characters differ from the version's by a mark alone: its
/// string does not show the embed, so the two do not read the same.
///
/// Mutation this catches: the embed check gone from `set_rich`, so the embed stays in the restored text.
#[test]
fn an_embed_beside_a_mark_is_still_a_difference() -> erris::Result<()> {
    let target = Page::new(1);
    target.insert_block("k", &[("type", Any::from("p"))], "abc");
    let current = Page::new(2);
    current.insert_block("k", &[("type", Any::from("p"))], &format!("{}bc", mk(ThreadId::generate(), "a")));
    be::ok!(current.embed_in_html("k", 0), "the test places an embed in the block's text")?;
    let after = revert_applied(&current, &target.state())?;
    let (doc, block) = block_of(&after, "k")?;
    let txn = doc.transact();
    let held = block.get(&txn, HTML);
    let Some(Out::YText(html)) = held else {
        return Err(erris::report!("the reverted block holds no text"));
    };
    be::eq!(html.get_string(&txn), "abc".to_owned(), "the text reads as the version's")?;
    be::eq!(html.len(&txn), 3, "and holds its characters alone")
}

/// The page's icon is restored with the page: changed value, value the target lacks, and a page root
/// the current page never had (D-021).
/// Mutation this catches: the `page` root being skipped; a field the target lacks left in place; a
/// missing target root read as "leave alone".
#[test]
fn the_icon_reads_as_the_target() -> erris::Result<()> {
    let target = Page::new(1);
    target.set_icon("🌿");
    let current = Page::new(2);
    current.set_icon("🔥");
    let after = revert_applied(&current, &target.state())?;
    let (_, icon, _) = reading(&after)?;
    be::eq!(icon, Some("🌿".to_string()), "the restore brings the target's icon back")?;

    let target = Page::new(1);
    let current = Page::new(2);
    current.set_icon("🔥");
    let after = revert_applied(&current, &target.state())?;
    let (_, icon, _) = reading(&after)?;
    be::none!(icon, "a target without the page root at all takes the icon's key out")?;

    let target = Page::new(1);
    target.set_icon("🌿");
    let current = Page::new(2);
    current.set_title("only a title");
    let after = revert_applied(&current, &target.state())?;
    let (_, icon, _) = reading(&after)?;
    be::eq!(icon, Some("🌿".to_string()), "a page that never had the root grows the target's icon")
}

/// A state that does not decode is refused, naming which side failed, never read as an empty page.
/// Mutation this catches: a garbage state read as an empty page — a restore would then delete
/// everything, or nothing.
#[test]
fn a_state_that_does_not_decode_is_refused() -> erris::Result<()> {
    let page = Page::new(1);
    page.set_title("Hello");
    let state = page.state();
    let refused = be::err!(revert_update(&[1, 2, 3], &state), "a current state that does not decode is refused")?;
    be::contains!(&refused.to_string(), "current", "and the refusal names the current state")?;
    let refused = be::err!(revert_update(&state, &[1, 2, 3]), "a target state that does not decode is refused")?;
    be::contains!(&refused.to_string(), "target", "and the refusal names the target state")?;
    Ok(())
}

/// A target holding only an update that depends on content it lacks is refused, naming the target:
/// yrs parks the dependent update as pending rather than failing, and the pending document reads as
/// half a page — reverting toward that would clear the title and mark every live block deleted.
/// Mutation this catches: the target's `has_missing_updates` check removed.
#[test]
fn an_incomplete_target_is_refused() -> erris::Result<()> {
    let second = dependent_update();
    let current = Page::new(9);
    current.set_title("a full page");
    let refused =
        be::err!(revert_update(&current.state(), &second), "a target holding only a dependent update is refused")?;
    be::contains!(&refused.to_string(), "target", "the refusal names the target state")?;
    be::contains!(&refused.to_string(), "waiting", "and says it is left waiting for updates")
}

/// The same state as the current is refused too, naming the current: a document left waiting is half
/// a page, and a block it cannot see would be "written anew" over the live one the journal keeps.
/// Mutation this catches: the current's `has_missing_updates` check removed.
#[test]
fn an_incomplete_current_is_refused() -> erris::Result<()> {
    let second = dependent_update();
    let target = Page::new(9);
    target.set_title("a full page");
    let refused =
        be::err!(revert_update(&second, &target.state()), "a current holding only a dependent update is refused")?;
    be::contains!(&refused.to_string(), "current", "the refusal names the current state")?;
    be::contains!(&refused.to_string(), "waiting", "and says it is left waiting for updates")
}

/// Bytes that decode yet cannot be applied are refused with the "does not apply" message, naming the
/// side — never read as the empty scratch they leave behind.
/// Mutation this catches: an apply failure swallowed; the empty scratch would read as an empty page,
/// and a restore toward it would clear the live one.
#[test]
fn a_state_that_does_not_apply_is_refused() -> erris::Result<()> {
    // A missing dependency is parked as pending, not failed (the two tests above); the one update
    // yrs 0.28 refuses to apply is an item whose parent id lands on a plain, non-type item. No
    // editing of any document makes those bytes, so this is the v1 encoding written out by hand,
    // following lib0: one client (7) with two items. The first puts the `Any` string "junk" under
    // key "meta" of the root map "blocks" — item (7,0). The second has the shape of a nested write
    // into that map, parented to item (7,0). Decoding finds a string where the child needs a map,
    // and `apply_update` fails — while the update itself decodes clean.
    let forged: Vec<u8> = vec![
        1, // one client in the update
        2, // two blocks for it
        7, // the client id
        0, // the clock of the first block
        // item (7,0): a map entry (HAS_PARENT_SUB) of one `Any` (content ref 8) under root "blocks"
        0b0010_1000, // info: no origins, named root parent, parent_sub set, `Any` content
        1,           // the parent is a root name
        6,
        b'b',
        b'l',
        b'o',
        b'c',
        b'k',
        b's', // "blocks"
        4,
        b'm',
        b'e',
        b't',
        b'a', // the entry's key: "meta"
        1,    // one `Any` value follows
        119,
        4,
        b'j',
        b'u',
        b'n',
        b'k', // Any::String "junk"
        // item (7,1): the same entry shape, but parented to item (7,0) — a child of a string
        0b0010_1000, // info: no origins, item id parent, parent_sub set, `Any` content
        0,           // the parent is an item id
        7,
        0, // item (7,0)
        5,
        b'i',
        b'n',
        b'n',
        b'e',
        b'r', // the entry's key: "inner"
        1,    // one `Any` value follows
        125,
        2, // Any::Number(Int(1)) — a zigzag varint
        0, // and an empty delete set
    ];

    let page = Page::new(9);
    page.set_title("a full page");
    let refused = be::err!(revert_update(&forged, &page.state()), "bytes that decode but do not apply are refused")?;
    be::contains!(&refused.to_string(), "does not apply", "with the apply refusal")?;
    be::contains!(&refused.to_string(), "current", "naming the current state")?;
    let refused = be::err!(revert_update(&page.state(), &forged), "the same bytes are refused as the target")?;
    be::contains!(&refused.to_string(), "does not apply", "with the same refusal")?;
    be::contains!(&refused.to_string(), "target", "naming the target state")
}

/// A block's nested map is matched recursively, an `Any` collection is set as the target's, an `Any`
/// entry under `blocks` is set from the target, and a stray non-map entry the target lacks is removed.
/// Mutation this catches: no recursion into a nested map (`Some(Out::YMap(_)) => false`); an `Any`
/// arm never setting; the stray non-map entry kept (`Some(_) => {}`).
#[test]
fn nested_maps_and_stray_entries_match_the_target() -> erris::Result<()> {
    let target = Page::new(1);
    target.insert_block("k", &[("type", Any::from("p")), ("tags", Any::from(vec!["a", "b"]))], "text");
    target.insert_nested("k", "meta", "then")?;
    target.set_blocks_entry("stamp", Any::from("then"));

    let current = Page::new(2);
    current.insert_block("k", &[("type", Any::from("p")), ("tags", Any::from(vec!["a"]))], "text");
    current.insert_nested("k", "meta", "now")?;
    current.set_blocks_entry("stamp", Any::from("now"));
    current.set_blocks_entry("stray", Any::from("junk"));

    let after = revert_applied(&current, &target.state())?;
    let doc = Doc::new();
    apply(&doc, &after)?;
    let txn = doc.transact();
    let blocks_map = be::some!(txn.get_map(BLOCKS), "the reverted page holds its blocks root")?;

    let held = blocks_map.get(&txn, "k");
    let found = be::some!(held, "the block is still the block")?;
    let block = match found {
        Out::YMap(block) => block,
        _ => return Err(erris::report!("the block the test names is not a map")),
    };
    let held = block.get(&txn, "meta");
    let found = be::some!(held, "the block still holds its nested map")?;
    let meta = match found {
        Out::YMap(meta) => meta,
        _ => return Err(erris::report!("the block's nested field is not a map")),
    };
    let held = meta.get(&txn, "inner");
    let found = be::some!(held, "the nested map holds its text")?;
    let inner = match found {
        Out::YText(inner) => inner,
        _ => return Err(erris::report!("the nested map's field is not a text")),
    };
    be::eq!(inner.get_string(&txn), "then".to_string(), "the nested map's text reads as the target's")?;
    be::eq!(
        block.get(&txn, "tags"),
        Some(Out::Any(Any::from(vec!["a", "b"]))),
        "the block's `Any` array reads as the target's"
    )?;
    be::eq!(
        blocks_map.get(&txn, "stamp"),
        Some(Out::Any(Any::from("then"))),
        "an `Any` entry under `blocks` is set from the target"
    )?;
    be::none!(blocks_map.get(&txn, "stray"), "the stray non-map entry the target lacks is gone")
}

/// Find a nested map in a test document.
fn map_at<T: ReadTxn>(parent: &yrs::MapRef, txn: &T, key: &str) -> erris::Result<yrs::MapRef> {
    match parent.get(txn, key) {
        Some(Out::YMap(map)) => Ok(map),
        _ => Err(erris::report!("expected a map under {key}")),
    }
}

/// Find a nested shared text and read it.
fn text_at<T: ReadTxn>(parent: &yrs::MapRef, txn: &T, key: &str) -> erris::Result<String> {
    match parent.get(txn, key) {
        Some(Out::YText(text)) => Ok(text.get_string(txn)),
        _ => Err(erris::report!("expected a text under {key}")),
    }
}

/// Mutation this catches: removing an added row or column, removing rather than emptying an added cell,
/// or retaining a plain field absent from the target.
#[test]
fn rows_and_columns_added_since_are_marked_deleted_and_keep_their_text() -> erris::Result<()> {
    let current = Page::new(1);
    let (cols, rows, row, cells) = current.insert_table("k");
    let target = current.state();
    {
        let mut txn = current.doc.transact_mut();
        let col = cols.insert(&mut txn, "c2", MapPrelim::default());
        col.insert(&mut txn, "pos", "a1");
        let added = rows.insert(&mut txn, "r2", MapPrelim::default());
        added.insert(&mut txn, "pos", "a1");
        let added_cells = added.insert(&mut txn, "cells", MapPrelim::default());
        added_cells.insert(&mut txn, "c1", TextPrelim::new("typed"));
        let colors = added.insert(&mut txn, "colors", MapPrelim::default());
        colors.insert(&mut txn, "c1", "red");
        cells.insert(&mut txn, "c2", TextPrelim::new("x"));
        row.insert(&mut txn, "color", "blue");
    }
    let after = revert_applied(&current, &target)?;
    let doc = Doc::new();
    apply(&doc, &after)?;
    let txn = doc.transact();
    let blocks = be::some!(txn.get_map(BLOCKS), "blocks exist")?;
    let table = map_at(&blocks, &txn, "k")?;
    let cols = map_at(&table, &txn, "cols")?;
    let rows = map_at(&table, &txn, "rows")?;
    let c2 = map_at(&cols, &txn, "c2")?;
    let r2 = map_at(&rows, &txn, "r2")?;
    be::eq!(c2.get(&txn, DELETED), Some(Out::Any(Any::Bool(true))), "added column is hidden")?;
    be::eq!(r2.get(&txn, DELETED), Some(Out::Any(Any::Bool(true))), "added row is hidden")?;
    let r2_cells = map_at(&r2, &txn, "cells")?;
    be::eq!(text_at(&r2_cells, &txn, "c1")?, "typed", "added row keeps typing")?;
    let r2_colors = map_at(&r2, &txn, "colors")?;
    be::eq!(r2_colors.get(&txn, "c1"), Some(Out::Any(Any::from("red"))), "added row keeps cell color")?;
    let r1 = map_at(&rows, &txn, "r1")?;
    be::none!(r1.get(&txn, "color"), "added plain color is removed")?;
    let r1_cells = map_at(&r1, &txn, "cells")?;
    be::eq!(text_at(&r1_cells, &txn, "c2")?, "", "added cell exists empty")?;
    be::eq!(text_at(&r1_cells, &txn, "c1")?, "one", "target cell survives")?;
    Ok(())
}

/// A cell restored while a peer types in it: the cell read `one` in the version and `one two` now; the restore cuts
/// ` two` while a peer appends `!`. Both arrival orders read `one!`: the peer's typing stays, the restore's cut lands.
///
/// Mutation this catches: a cell's text written whole instead of by one cut and insert (the peer's `!` lost in one
/// order, doubled or kept beside ` two` in the other).
#[test]
fn a_cell_restored_while_a_peer_types_keeps_the_typing_in_both_orders() -> erris::Result<()> {
    let current = Page::new(1);
    let (_cols, _rows, _row, cells) = current.insert_table("k");
    let target = current.state();
    {
        let mut txn = current.doc.transact_mut();
        let Some(Out::YText(cell)) = cells.get(&txn, "c1") else {
            return Err(erris::report!("the cell is a text"));
        };
        cell.push(&mut txn, " two");
    }
    let now = current.state();
    let peer = Doc::with_client_id(2);
    apply(&peer, &now)?;
    let typed = {
        let blocks = peer.get_or_insert_map(BLOCKS);
        let mut txn = peer.transact_mut();
        let table = map_at(&blocks, &txn, "k")?;
        let rows = map_at(&table, &txn, "rows")?;
        let row = map_at(&rows, &txn, "r1")?;
        let cells = map_at(&row, &txn, "cells")?;
        let Some(Out::YText(cell)) = cells.get(&txn, "c1") else {
            return Err(erris::report!("the peer's cell is a text"));
        };
        cell.push(&mut txn, "!");
        txn.encode_update_v1()
    };
    let edit = be::some!(revert_update(&now, &target)?, "the restore has a cut to make")?;
    for (first, second) in [(edit.as_slice(), typed.as_slice()), (typed.as_slice(), edit.as_slice())] {
        let doc = Doc::new();
        apply(&doc, &now)?;
        apply(&doc, first)?;
        apply(&doc, second)?;
        let txn = doc.transact();
        let blocks = be::some!(txn.get_map(BLOCKS), "blocks exist")?;
        let table = map_at(&blocks, &txn, "k")?;
        let rows = map_at(&table, &txn, "rows")?;
        let row = map_at(&rows, &txn, "r1")?;
        let cells = map_at(&row, &txn, "cells")?;
        be::eq!(text_at(&cells, &txn, "c1")?, "one!", "the restore's cut and the peer's typing, in either order")?;
    }
    Ok(())
}

/// Mutation this catches: leaving a row's deleted mark in place instead of restoring its version.
#[test]
fn a_row_deleted_since_comes_back_with_the_versions_cells() -> erris::Result<()> {
    let current = Page::new(1);
    let (_, _, row, cells) = current.insert_table("k");
    let target = current.state();
    {
        let mut txn = current.doc.transact_mut();
        row.insert(&mut txn, DELETED, true);
        let text = match cells.get(&txn, "c1") {
            Some(Out::YText(text)) => text,
            _ => return Err(erris::report!("test cell is not text")),
        };
        let len = text.len(&txn);
        text.remove_range(&mut txn, 0, len);
        text.push(&mut txn, "two");
    }
    let after = revert_applied(&current, &target)?;
    let doc = Doc::new();
    apply(&doc, &after)?;
    let txn = doc.transact();
    let blocks = be::some!(txn.get_map(BLOCKS), "blocks exist")?;
    let table = map_at(&blocks, &txn, "k")?;
    let rows = map_at(&table, &txn, "rows")?;
    let r1 = map_at(&rows, &txn, "r1")?;
    be::none!(r1.get(&txn, DELETED), "the row is live again")?;
    let cells = map_at(&r1, &txn, "cells")?;
    be::eq!(text_at(&cells, &txn, "c1")?, "one", "the version's cell is restored")?;
    Ok(())
}

/// Mutation this catches: a nested map the target lacks that is not a row or a column (a row's `colors` or
/// `cells` made since) marked `deleted` instead of matched against nothing, keeping the colour set since.
#[test]
fn a_row_map_the_version_lacks_is_emptied_not_marked() -> erris::Result<()> {
    let current = Page::new(1);
    let (_, _, row, _) = current.insert_table("k");
    {
        let mut txn = current.doc.transact_mut();
        row.remove(&mut txn, "colors");
    }
    let target = current.state();
    {
        let mut txn = current.doc.transact_mut();
        let colors = row.insert(&mut txn, "colors", MapPrelim::default());
        colors.insert(&mut txn, "c1", "red");
    }
    let after = revert_applied(&current, &target)?;
    let doc = Doc::new();
    apply(&doc, &after)?;
    let txn = doc.transact();
    let blocks = be::some!(txn.get_map(BLOCKS), "blocks exist")?;
    let table = map_at(&blocks, &txn, "k")?;
    let rows = map_at(&table, &txn, "rows")?;
    let r1 = map_at(&rows, &txn, "r1")?;
    be::none!(r1.get(&txn, DELETED), "the row the version has stays live")?;
    let colors = map_at(&r1, &txn, "colors")?;
    be::none!(colors.get(&txn, DELETED), "no deleted mark is written into a colours map")?;
    be::none!(colors.get(&txn, "c1"), "the colour set since is gone")?;
    Ok(())
}

/// `x` marked for thread `thread`: the mark the server writes around a comment's words (D-035).
fn mk(thread: ThreadId, x: &str) -> String {
    format!("<span data-comment=\"{thread}\">{x}</span>")
}

/// A page holding, for each `(key, html)` of `paragraphs`, a paragraph of that text, and a table `t` whose one row
/// holds a cell of each text of `cells`, under `c1`, `c2`, ….
fn page_of(client: u64, paragraphs: &[(&str, &str)], cells: &[&str]) -> Page {
    let page = Page::new(client);
    for (key, html) in paragraphs {
        page.insert_block(key, &[("type", Any::from("p"))], html);
    }
    let (_, _, _, held) = page.insert_table("t");
    let mut txn = page.doc.transact_mut();
    for (at, html) in cells.iter().enumerate() {
        let name = format!("c{}", at.saturating_add(1));
        held.insert(&mut txn, name, TextPrelim::new(*html));
    }
    drop(txn);
    page
}

/// The `html` of each paragraph `keys` names and the text of each cell of table `t`, `c1` first, as `state` holds them.
fn texts_of(state: &[u8], keys: &[&str], cells: usize) -> erris::Result<Vec<String>> {
    let doc = Doc::new();
    apply(&doc, state)?;
    let txn = doc.transact();
    let blocks = be::some!(txn.get_map(BLOCKS), "blocks exist")?;
    let mut out = Vec::new();
    for key in keys {
        let block = map_at(&blocks, &txn, key)?;
        out.push(text_at(&block, &txn, HTML)?);
    }
    let table = map_at(&blocks, &txn, "t")?;
    let rows = map_at(&table, &txn, "rows")?;
    let row = map_at(&rows, &txn, "r1")?;
    let held = map_at(&row, &txn, "cells")?;
    for at in 1..=cells {
        out.push(text_at(&held, &txn, &format!("c{at}"))?);
    }
    Ok(out)
}

/// A text that reads as the version's but for a mark, in a paragraph and in a cell, is left as it is: a mark made
/// since stays, and a mark the version held and the page lost is not written back; a second block that does differ is
/// restored beside them.
///
/// Mutation this catches: the rule missing for cells; the version's marks written over the page's; `set_rich` that
/// leaves a changed text alone.
#[test]
fn a_comment_made_since_keeps_its_place_in_an_unchanged_text() -> erris::Result<()> {
    let u = ThreadId::generate();
    let v = ThreadId::generate();
    let marked_now = format!("a{}c", mk(u, "b"));
    let marked_then = format!("a{}c", mk(v, "b"));
    let target = page_of(1, &[("p1", "abc"), ("p2", &marked_then), ("q", "old words")], &["abc", &marked_then]);
    let current = page_of(2, &[("p1", &marked_now), ("p2", "abc"), ("q", "new words")], &[&marked_now, "abc"]);
    let after = revert_applied(&current, &target.state())?;
    be::eq!(
        texts_of(&after, &["p1", "p2", "q"], 2)?,
        vec![marked_now.clone(), "abc".to_owned(), "old words".to_owned(), marked_now, "abc".to_owned()],
        "the marks as they were in the texts that read the same; the other block restored"
    )
}

/// A text whose words changed since reads as the version did, marks included: the page's mark goes with words that go,
/// and the version's comes back with its words.
///
/// Mutation this catches: the current marks kept in a text whose words went; the comparison made past the words too.
#[test]
fn a_text_that_changed_reads_as_the_version() -> erris::Result<()> {
    let u = ThreadId::generate();
    let then = format!("a{}", mk(u, "b"));
    let now = format!("a{}cX", mk(u, "b"));
    let target = page_of(1, &[("p1", "abc"), ("p2", &then)], &[&then]);
    let current = page_of(2, &[("p1", &now), ("p2", "abX")], &["abX"]);
    let after = revert_applied(&current, &target.state())?;
    be::eq!(
        texts_of(&after, &["p1", "p2"], 1)?,
        vec!["abc".to_owned(), then.clone(), then],
        "each text reads as the version's, its marks included"
    )
}

/// A page that differs from the version by marks alone, in its paragraphs and its cells, has nothing to restore.
///
/// Mutation this catches: an edit in the history that shows nothing, the marks counted as a difference.
#[test]
fn marks_alone_are_no_difference() -> erris::Result<()> {
    let u = ThreadId::generate();
    let marked = format!("a{}c", mk(u, "b"));
    let target = page_of(1, &[("p1", "abc"), ("p2", &marked)], &[&marked, "abc"]);
    let current = page_of(2, &[("p1", &marked), ("p2", "abc")], &["abc", &marked]);
    target.set_title("same");
    current.set_title("same");
    be::none!(revert_update(&current.state(), &target.state())?, "marks alone ask for no edit")
}

/// The title is plain text: a `span` with a thread's id in it is words a member typed, and the title is restored to
/// the letter, in both directions.
///
/// Mutation this catches: the rule applied to the title.
#[test]
fn a_title_is_no_marked_text() -> erris::Result<()> {
    let u = ThreadId::generate();
    let marked = mk(u, "a");
    for (now, then) in [("a", marked.as_str()), (marked.as_str(), "a")] {
        let current = Page::new(1);
        current.set_title(now);
        let target = Page::new(2);
        target.set_title(then);
        let after = revert_applied(&current, &target.state())?;
        let (title, _, _) = reading(&after)?;
        be::eq!(title, then.to_owned(), format!("the title {now:?} restored to {then:?}"))?;
    }
    Ok(())
}

/// The root maps of a database's and a row's document (D-052), as the client names them.
const VALUES: &str = "values";
const PROPS: &str = "props";
const VIEWS: &str = "views";

/// A plain JSON object as a row's value or a view's filter holds one.
fn object(pairs: &[(&str, Any)]) -> Any {
    let map: std::collections::HashMap<String, Any> =
        pairs.iter().map(|(key, value)| ((*key).to_owned(), value.clone())).collect();
    Any::from(map)
}

/// The entry under `key` of the root map `root` of a document, a nested map.
fn root_entry<T: ReadTxn>(txn: &T, root: &str, key: &str) -> erris::Result<yrs::MapRef> {
    let held = txn.get_map(root);
    let map = be::some!(held, "the document holds the root")?;
    map_at(&map, txn, key)
}

/// A row's values are made to match the version's key by key: a value changed since reads as the version's, one
/// removed since comes back, one added since goes.
/// Mutation this catches: the `values` root skipped by a restore; a value added since kept (`values` matched as
/// entries that are marked, or the absent keys never removed); a changed value left as it stands.
#[test]
fn a_rows_values_read_as_the_versions() -> erris::Result<()> {
    let row = Page::new(1);
    let values = row.doc.get_or_insert_map(VALUES);
    {
        let mut txn = row.doc.transact_mut();
        values.insert(&mut txn, "a", object(&[("text", Any::from("then"))]));
        values.insert(&mut txn, "b", object(&[("number", Any::from(1.5_f64))]));
    }
    let version = row.state();
    {
        let mut txn = row.doc.transact_mut();
        values.insert(&mut txn, "a", object(&[("text", Any::from("now"))]));
        values.remove(&mut txn, "b");
        values.insert(&mut txn, "c", object(&[("check", Any::Bool(true))]));
    }
    let after = revert_applied(&row, &version)?;
    let doc = Doc::new();
    apply(&doc, &after)?;
    let txn = doc.transact();
    let restored = be::some!(txn.get_map(VALUES), "the row still holds its values")?;
    be::eq!(
        restored.get(&txn, "a"),
        Some(Out::Any(object(&[("text", Any::from("then"))]))),
        "a value changed since reads as the version's"
    )?;
    be::eq!(
        restored.get(&txn, "b"),
        Some(Out::Any(object(&[("number", Any::from(1.5_f64))]))),
        "a value removed since comes back"
    )?;
    be::none!(restored.get(&txn, "c"), "a value added since goes")?;
    be::eq!(restored.len(&txn), 2, "nothing else is left in the values")
}

/// A database's properties and views are matched as blocks are: what the version lacks is marked deleted and kept,
/// what it has is matched, a property deleted since comes back, an option added since is marked, a view's column
/// settings made since are emptied, never marked, and its filter reads as the version's.
/// Mutation this catches: `props` or `views` skipped by a restore; a property, a view or an option added since
/// removed instead of marked (its values in the rows would point at nothing for good); the deleted mark of a property
/// the version has not taken back; a column's settings marked `deleted` (a key the view does not read) and so left
/// showing; a view's filter not set back.
#[test]
fn a_databases_properties_and_views_read_as_the_versions() -> erris::Result<()> {
    let db = Page::new(1);
    let props = db.doc.get_or_insert_map(PROPS);
    let views = db.doc.get_or_insert_map(VIEWS);
    let then_filter = object(&[("op", Any::from("and")), ("items", Any::from(Vec::<Any>::new()))]);
    {
        let mut txn = db.doc.transact_mut();
        let status = props.insert(&mut txn, "p1", MapPrelim::default());
        status.insert(&mut txn, "name", "Status");
        status.insert(&mut txn, "type", "status");
        status.insert(&mut txn, "pos", "a0");
        let options = status.insert(&mut txn, "options", MapPrelim::default());
        let todo = options.insert(&mut txn, "o1", MapPrelim::default());
        todo.insert(&mut txn, "name", "To do");
        todo.insert(&mut txn, "pos", "a0");
        let notes = props.insert(&mut txn, "p3", MapPrelim::default());
        notes.insert(&mut txn, "name", "Notes");
        notes.insert(&mut txn, "type", "text");
        notes.insert(&mut txn, "pos", "a2");
        let table = views.insert(&mut txn, "v1", MapPrelim::default());
        table.insert(&mut txn, "name", "All");
        table.insert(&mut txn, "kind", "table");
        table.insert(&mut txn, "pos", "a0");
        table.insert(&mut txn, "filter", then_filter.clone());
        let cols = table.insert(&mut txn, "cols", MapPrelim::default());
        let p1_col = cols.insert(&mut txn, "p1", MapPrelim::default());
        p1_col.insert(&mut txn, "width", 200.0_f64);
    }
    let version = db.state();
    {
        let mut txn = db.doc.transact_mut();
        let added = props.insert(&mut txn, "p2", MapPrelim::default());
        added.insert(&mut txn, "name", "Due");
        added.insert(&mut txn, "type", "date");
        added.insert(&mut txn, "pos", "a1");
        let status = map_at(&props, &txn, "p1")?;
        let options = map_at(&status, &txn, "options")?;
        let todo = map_at(&options, &txn, "o1")?;
        todo.insert(&mut txn, "name", "Later");
        let done = options.insert(&mut txn, "o2", MapPrelim::default());
        done.insert(&mut txn, "name", "Done");
        done.insert(&mut txn, "pos", "a1");
        let notes = map_at(&props, &txn, "p3")?;
        notes.insert(&mut txn, DELETED, true);
        let board = views.insert(&mut txn, "v2", MapPrelim::default());
        board.insert(&mut txn, "kind", "board");
        board.insert(&mut txn, "pos", "a1");
        let table = map_at(&views, &txn, "v1")?;
        table.insert(&mut txn, "filter", object(&[("op", Any::from("or")), ("items", Any::from(Vec::<Any>::new()))]));
        let cols = map_at(&table, &txn, "cols")?;
        let p1_col = map_at(&cols, &txn, "p1")?;
        p1_col.insert(&mut txn, "width", 300.0_f64);
        let title_col = cols.insert(&mut txn, "title", MapPrelim::default());
        title_col.insert(&mut txn, "pos", "a5");
        title_col.insert(&mut txn, "hidden", true);
    }
    let after = revert_applied(&db, &version)?;
    let doc = Doc::new();
    apply(&doc, &after)?;
    let txn = doc.transact();

    let added = root_entry(&txn, PROPS, "p2")?;
    be::eq!(added.get(&txn, DELETED), Some(Out::Any(Any::Bool(true))), "a property added since is marked deleted")?;
    be::eq!(added.get(&txn, "name"), Some(Out::Any(Any::from("Due"))), "and kept whole")?;
    let notes = root_entry(&txn, PROPS, "p3")?;
    be::none!(notes.get(&txn, DELETED), "a property deleted since comes back")?;
    let status = root_entry(&txn, PROPS, "p1")?;
    let options = map_at(&status, &txn, "options")?;
    let todo = map_at(&options, &txn, "o1")?;
    be::eq!(
        todo.get(&txn, "name"),
        Some(Out::Any(Any::from("To do"))),
        "an option renamed since reads as the version"
    )?;
    let done = map_at(&options, &txn, "o2")?;
    be::eq!(done.get(&txn, DELETED), Some(Out::Any(Any::Bool(true))), "an option added since is marked deleted")?;

    let board = root_entry(&txn, VIEWS, "v2")?;
    be::eq!(board.get(&txn, DELETED), Some(Out::Any(Any::Bool(true))), "a view added since is marked deleted")?;
    let table = root_entry(&txn, VIEWS, "v1")?;
    be::none!(table.get(&txn, DELETED), "the version's view stays")?;
    be::eq!(table.get(&txn, "filter"), Some(Out::Any(then_filter)), "the view's filter reads as the version's")?;
    let cols = map_at(&table, &txn, "cols")?;
    let p1_col = map_at(&cols, &txn, "p1")?;
    be::eq!(p1_col.get(&txn, "width"), Some(Out::Any(Any::from(200.0_f64))), "a column's width reads as the version")?;
    let title_col = map_at(&cols, &txn, "title")?;
    be::none!(title_col.get(&txn, DELETED), "a column's settings are never marked deleted")?;
    be::none!(title_col.get(&txn, "hidden"), "the settings made since are emptied")?;
    be::none!(title_col.get(&txn, "pos"), "its order too")?;
    Ok(())
}

/// A database's roots that read as the version's write nothing, and a page without them gains none by a restore.
/// Mutation this catches: an unchanged root reported as changed (an empty version stored for nothing); the roots
/// created in a page's document by every restore.
#[test]
fn database_roots_unchanged_write_nothing_and_are_never_created() -> erris::Result<()> {
    let row = Page::new(1);
    let values = row.doc.get_or_insert_map(VALUES);
    let props = row.doc.get_or_insert_map(PROPS);
    {
        let mut txn = row.doc.transact_mut();
        values.insert(&mut txn, "a", object(&[("text", Any::from("same"))]));
        let prop = props.insert(&mut txn, "p1", MapPrelim::default());
        prop.insert(&mut txn, "name", "Same");
        prop.insert(&mut txn, "pos", "a0");
    }
    let state = row.state();
    be::none!(revert_update(&state, &state)?, "a database reading as its version has no edit to make")?;

    let page = Page::new(2);
    page.set_title("then");
    let version = page.state();
    page.set_title("now");
    let after = revert_applied(&page, &version)?;
    let doc = Doc::new();
    apply(&doc, &after)?;
    let txn = doc.transact();
    for root in [VALUES, PROPS, VIEWS] {
        be::none!(txn.get_map(root), "a page without the root gains none")?;
    }
    Ok(())
}

/// A relation (D-055) comes back with a version: the database its property points at, the relation its other side
/// reads, and the rows a row's value names.
/// Mutation this catches: a property's plain keys matched only by its name and type, so a `target` changed or a
/// `mirror` removed since stays as it is now; a row's `rows` value matched by kind and not by its ids.
#[test]
fn a_relation_reads_as_the_versions() -> erris::Result<()> {
    let one = "0c1d2e3f-4a5b-4c6d-8e7f-8091a2b3c4d5";
    let two = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
    let rows = |ids: &[&str]| object(&[("rows", Any::from(ids.iter().map(|id| Any::from(*id)).collect::<Vec<Any>>()))]);
    let db = Page::new(1);
    let props = db.doc.get_or_insert_map(PROPS);
    let values = db.doc.get_or_insert_map(VALUES);
    {
        let mut txn = db.doc.transact_mut();
        let back = props.insert(&mut txn, "back", MapPrelim::default());
        back.insert(&mut txn, "type", "relation");
        back.insert(&mut txn, "target", one);
        back.insert(&mut txn, "mirror", "m1");
        values.insert(&mut txn, "rel", rows(&[one, two]));
    }
    let version = db.state();
    {
        let mut txn = db.doc.transact_mut();
        let back = map_at(&props, &txn, "back")?;
        back.insert(&mut txn, "target", two);
        back.remove(&mut txn, "mirror");
        values.insert(&mut txn, "rel", rows(&[two]));
    }
    let after = revert_applied(&db, &version)?;
    let doc = Doc::new();
    apply(&doc, &after)?;
    let txn = doc.transact();
    let back = root_entry(&txn, PROPS, "back")?;
    be::eq!(back.get(&txn, "target"), Some(Out::Any(Any::from(one))), "the database pointed at comes back")?;
    be::eq!(back.get(&txn, "mirror"), Some(Out::Any(Any::from("m1"))), "and the relation the other side reads")?;
    let restored = be::some!(txn.get_map(VALUES), "the values")?;
    be::eq!(restored.get(&txn, "rel"), Some(Out::Any(rows(&[one, two]))), "and the rows the value named")?;
    Ok(())
}

/// A files value (D-059) comes back with a version as it read then: the files removed since return, the names
/// changed since read as they were, the order as it was.
/// Mutation this catches: a value matched by its kind and not by its files, so the value as it is now stays; the
/// files matched as a set, so a reorder stays.
#[test]
fn a_files_value_reads_as_the_versions() -> erris::Result<()> {
    let asset = format!("asset:{}", "0a".repeat(32));
    let file = |src: &str, name: &str| object(&[("src", Any::from(src)), ("name", Any::from(name))]);
    let files = |items: Vec<Any>| object(&[("files", Any::from(items))]);
    let then = files(vec![file(&asset, "plan.pdf"), file("https://example.com/a.png", "a.png")]);
    let db = Page::new(1);
    let values = db.doc.get_or_insert_map(VALUES);
    {
        let mut txn = db.doc.transact_mut();
        values.insert(&mut txn, "f1", then.clone());
    }
    let version = db.state();
    {
        let mut txn = db.doc.transact_mut();
        let now = files(vec![file("https://example.com/a.png", "a.png"), file(&asset, "renamed.pdf")]);
        values.insert(&mut txn, "f1", now);
    }
    let after = revert_applied(&db, &version)?;
    let doc = Doc::new();
    apply(&doc, &after)?;
    let txn = doc.transact();
    let restored = be::some!(txn.get_map(VALUES), "the values")?;
    be::eq!(restored.get(&txn, "f1"), Some(Out::Any(then)), "the files as the version held them")?;
    Ok(())
}
