//! Unit tests for [`crate::revert`]: the edit that makes a page read as it read after an earlier edit
//! (D-092). Everything runs over plain documents — no room, no journal — and each test names the mutation
//! of "restore the page, keep every caret and every keystroke" it exists to catch.

use crate::revert::revert_update;
use erris::be;
use erris::prelude::*;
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

    /// Set the page's icon, under the root map `page` (D-093).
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
        let block = match be::some!(held, "the block the test marks deleted is in the map")? {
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

    /// The block's `html` text, the shared text every block holds.
    fn html_of(blocks: &yrs::MapRef, txn: &mut yrs::TransactionMut, key: &str) -> erris::Result<yrs::TextRef> {
        let held = blocks.get(txn, key);
        let block = match be::some!(held, "the block the test names is in the map")? {
            Out::YMap(block) => block,
            _ => return Err(erris::report!("the entry the test names is not a block map")),
        };
        let held = block.get(txn, HTML);
        match be::some!(held, "the block the test names holds its html")? {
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
        match be::some!(held, "the state holds the block the test names")? {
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

/// The revert cuts only what the target lacks; a peer that typed beyond the cut keeps its character, in
/// either arrival order (D-005).
/// Mutation this catches: replacing the whole text — the peer's insert would land in deleted text and
/// vanish, the guarantee D-005 exists for.
#[test]
fn typing_after_the_cut_survives() -> erris::Result<()> {
    let target = Page::new(1);
    target.set_title("abc");
    let current = Page::new(1);
    current.set_title("abcdef");
    let current_state = current.state();
    let peer = Doc::with_client_id(2);
    apply(&peer, &current_state)?;
    let peer_title = peer.get_or_insert_text(TITLE);
    let peer_update = {
        let mut txn = peer.transact_mut();
        peer_title.push(&mut txn, "X");
        txn.encode_update_v1()
    };
    let edit = be::some!(revert_update(&current_state, &target.state())?, "the revert has an edit to make")?;
    for (first, second) in [(edit.as_slice(), peer_update.as_slice()), (peer_update.as_slice(), edit.as_slice())] {
        let doc = Doc::new();
        apply(&doc, &current_state)?;
        apply(&doc, first)?;
        apply(&doc, second)?;
        let txn = doc.transact();
        let held = txn.get_text(TITLE);
        let title = match &held {
            Some(text) => text.get_string(&txn),
            None => String::new(),
        };
        be::eq!(title, "abcX".to_string(), "the peer's typing survives the revert in this order")?;
    }
    Ok(())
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
    match be::some!(held, "the fresh block holds its html")? {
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
    let html = match be::some!(held, "the reverted block holds its html")? {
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

/// The page's icon is restored with the page: changed value, value the target lacks, and a page root
/// the current page never had (D-093).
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
