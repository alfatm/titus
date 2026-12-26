//! Unit tests for a template's content written into a page ([`template_update`]) and for the lock a copy drops: plain,
//! no runtime. Every test names the mutation it exists to catch.

use crate::copy::{CopySpec, copy_update, fresh_block_ids};
use crate::template::{Fill, template_update};
use erris::prelude::*;
use erris::{WrapReport, be};
use std::collections::{BTreeMap, HashMap};
use uuid::Uuid;
use yrs::updates::decoder::Decode;
use yrs::{Any, Doc, GetString, Map, MapPrelim, Out, ReadTxn, StateVector, Text, TextPrelim, Transact, Update};

/// One block: its id, `pos`, `type` and `html`.
type Block<'a> = (&'a str, &'a str, &'a str, &'a str);

/// A whole state (a Yjs v1 update): the root `title`, the page-wide `fields`, and one map per block.
fn state(title: &str, fields: &[(&str, Any)], blocks: &[Block<'_>]) -> Vec<u8> {
    let doc = Doc::new();
    let title_text = doc.get_or_insert_text("title");
    let page = doc.get_or_insert_map("page");
    let blocks_map = doc.get_or_insert_map("blocks");
    let mut txn = doc.transact_mut();
    if !title.is_empty() {
        title_text.push(&mut txn, title);
    }
    for (key, value) in fields {
        page.insert(&mut txn, *key, value.clone());
    }
    for (id, pos, kind, html) in blocks {
        let entry = blocks_map.insert(&mut txn, *id, MapPrelim::default());
        entry.insert(&mut txn, "pos", *pos);
        entry.insert(&mut txn, "type", *kind);
        entry.insert(&mut txn, "html", TextPrelim::new(*html));
    }
    drop(txn);
    doc.transact().encode_state_as_update_v1(&StateVector::default())
}

/// What a page reads after `edit` is applied over `current`: its title, its page-wide fields, and its live blocks as
/// id → html.
struct Read {
    title: String,
    fields: BTreeMap<String, Any>,
    blocks: BTreeMap<String, String>,
}

fn after(current: &[u8], edit: &[u8]) -> erris::Result<Read> {
    let doc = Doc::new();
    for update in [current, edit] {
        let decoded = Update::decode_v1(update).wrap_report(format_args!("an update does not decode"))?;
        doc.transact_mut().apply_update(decoded).wrap_report(format_args!("an update does not apply"))?;
    }
    let txn = doc.transact();
    let title = txn.get_text("title").map(|text| text.get_string(&txn)).unwrap_or_default();
    let mut fields = BTreeMap::new();
    if let Some(page) = txn.get_map("page") {
        for (key, value) in page.iter(&txn) {
            if let Out::Any(value) = value {
                fields.insert(key.to_owned(), value);
            }
        }
    }
    let mut blocks = BTreeMap::new();
    if let Some(map) = txn.get_map("blocks") {
        for (id, value) in map.iter(&txn) {
            let Out::YMap(block) = value else { continue };
            let deleted = matches!(block.get(&txn, "deleted"), Some(Out::Any(Any::Bool(true))));
            if deleted {
                continue;
            }
            let html = match block.get(&txn, "html") {
                Some(Out::YText(text)) => text.get_string(&txn),
                _ => String::new(),
            };
            blocks.insert(id.to_owned(), html);
        }
    }
    Ok(Read { title, fields, blocks })
}

fn edit_of(fill: Fill) -> erris::Result<Vec<u8>> {
    match fill {
        Fill::Edit(update) => Ok(update),
        other => Err(erris::report!("expected an edit, got {other:?}")),
    }
}

/// The template every test writes: a title, an icon, a picture cover at 30, a font, a tag and two blocks.
fn template() -> Vec<u8> {
    let fields = [
        ("icon", Any::from("📋")),
        ("cover", Any::from("https://example.test/c.png")),
        ("coverPos", Any::from(30_i64)),
        ("font", Any::from("serif")),
        ("tag:plan", Any::from("Plan")),
    ];
    state("Meeting", &fields, &[("t1", "a0", "h1", "Agenda"), ("t2", "a1", "todo", "Decide")])
}

// Mutation caught: the template's title, icon, cover, its position, the look or a tag not written into an empty page;
// a block left out.
#[test]
fn an_empty_page_takes_the_whole_template() -> erris::Result<()> {
    let current = state("", &[], &[]);
    let edit = edit_of(template_update(&current, &template())?)?;
    let read = after(&current, &edit)?;
    be::eq!(read.title.as_str(), "Meeting", "the title")?;
    be::eq!(read.fields.get("icon"), Some(&Any::from("📋")), "the icon")?;
    be::eq!(read.fields.get("coverPos"), Some(&Any::from(30_i64)), "the cover's position")?;
    be::eq!(read.fields.get("font"), Some(&Any::from("serif")), "the font")?;
    be::eq!(read.fields.get("tag:plan"), Some(&Any::from("Plan")), "the tag")?;
    let ids: Vec<&str> = read.blocks.keys().map(String::as_str).collect();
    be::eq!(ids, vec!["t1", "t2"], "both blocks, under the copy's ids")?;
    Ok(())
}

// Mutation caught: the lone empty paragraph left standing above the template's blocks, or removed instead of marked.
#[test]
fn the_lone_empty_paragraph_gives_way() -> erris::Result<()> {
    let current = state("", &[], &[("p", "Zz", "p", "")]);
    let edit = edit_of(template_update(&current, &template())?)?;
    let read = after(&current, &edit)?;
    be::sure!(!read.blocks.contains_key("p"), "the empty paragraph gives way")?;
    be::eq!(read.blocks.len(), 2, "the template's blocks stand")?;
    Ok(())
}

// Mutation caught: a field the page holds overwritten (its title, icon, font, its own tag), the cover's position
// written over the page's own cover, or a tag the page lacks not added.
#[test]
fn what_the_page_holds_stays_and_tags_are_added() -> erris::Result<()> {
    let fields = [
        ("icon", Any::from("🌲")),
        ("cover", Any::from("preset:sky")),
        ("font", Any::from("mono")),
        ("tag:plan", Any::from("PLAN")),
        ("tag:home", Any::from("Home")),
    ];
    let current = state("Mine", &fields, &[]);
    let edit = edit_of(template_update(&current, &template())?)?;
    let read = after(&current, &edit)?;
    be::eq!(read.title.as_str(), "Mine", "the page's title stays")?;
    be::eq!(read.fields.get("icon"), Some(&Any::from("🌲")), "the page's icon stays")?;
    be::eq!(read.fields.get("cover"), Some(&Any::from("preset:sky")), "the page's cover stays")?;
    be::eq!(read.fields.get("coverPos"), None, "no position lands on the page's own cover")?;
    be::eq!(read.fields.get("font"), Some(&Any::from("mono")), "the page's font stays")?;
    be::eq!(read.fields.get("tag:plan"), Some(&Any::from("PLAN")), "the tag the page wears keeps its name")?;
    be::eq!(read.fields.get("tag:home"), Some(&Any::from("Home")), "the page's own tag stays")?;
    Ok(())
}

// Mutation caught: a page with text, or with two empty paragraphs, written into; a locked page written into; the lock
// read after the emptiness so a locked page with text answers as not empty.
#[test]
fn a_page_with_content_or_a_lock_takes_nothing() -> erris::Result<()> {
    let typed = state("", &[], &[("p", "a0", "p", "Hello")]);
    be::eq!(template_update(&typed, &template())?, Fill::NotEmpty, "a page with text")?;
    let two = state("", &[], &[("p", "a0", "p", ""), ("q", "a1", "p", "")]);
    be::eq!(template_update(&two, &template())?, Fill::NotEmpty, "two empty paragraphs")?;
    let heading = state("", &[], &[("h", "a0", "h1", "")]);
    be::eq!(template_update(&heading, &template())?, Fill::NotEmpty, "an empty heading is no empty paragraph")?;
    let locked = state("", &[("locked", Any::Bool(true))], &[("p", "a0", "p", "Hello")]);
    be::eq!(template_update(&locked, &template())?, Fill::Locked, "a locked page")?;
    Ok(())
}

// Mutation caught: an empty template into an empty page writing an edit of nothing.
#[test]
fn an_empty_template_writes_nothing() -> erris::Result<()> {
    let current = state("", &[], &[("p", "a0", "p", "")]);
    be::eq!(template_update(&current, &state("", &[], &[]))?, Fill::Unchanged, "nothing to write")?;
    Ok(())
}

// Mutation caught: `keep_lock` ignored, so a template or a page made from one comes out locked, or a duplicate loses
// the lock.
#[test]
fn a_copy_keeps_the_lock_only_when_asked() -> erris::Result<()> {
    let page = Uuid::from_u128(7);
    let source = state("Done", &[("locked", Any::Bool(true)), ("font", Any::from("serif"))], &[("b", "a0", "p", "x")]);
    let remap = HashMap::new();
    let blocks = HashMap::from([(page, fresh_block_ids(&source)?.ids)]);
    for keep_lock in [true, false] {
        let spec = CopySpec { title: None, remap: &remap, top: page, page, blocks: &blocks, keep_lock, row: None };
        let copied = copy_update(&source, &spec)?;
        let update = be::some!(copied.update, "the copy writes an update")?;
        let read = after(&state("", &[], &[]), &update)?;
        be::eq!(read.fields.contains_key("locked"), keep_lock, "the lock as asked")?;
        be::eq!(read.fields.get("font"), Some(&Any::from("serif")), "the look is carried either way")?;
    }
    Ok(())
}

/// A whole state holding `title` and the row's `values` by property id.
fn row_state(title: &str, values: &[(&str, &str)]) -> Vec<u8> {
    let doc = Doc::new();
    let title_text = doc.get_or_insert_text("title");
    let map = doc.get_or_insert_map("values");
    let mut txn = doc.transact_mut();
    if !title.is_empty() {
        title_text.push(&mut txn, title);
    }
    for (key, text) in values {
        let value: HashMap<String, Any> = HashMap::from([("text".to_owned(), Any::from(*text))]);
        map.insert(&mut txn, *key, Any::from(value));
    }
    drop(txn);
    doc.transact().encode_state_as_update_v1(&StateVector::default())
}

/// A row template's values fill a row's (D-060) only under the properties the row holds no value of.
/// Mutation this catches: the template's values left out of the fill; a value the row holds written over.
#[test]
fn a_row_templates_values_fill_only_what_the_row_has_not() -> erris::Result<()> {
    let current = row_state("Mine", &[("p1", "mine")]);
    let template = row_state("", &[("p1", "theirs"), ("p2", "added")]);
    let edit = edit_of(template_update(&current, &template)?)?;
    let doc = Doc::new();
    for update in [current.as_slice(), edit.as_slice()] {
        let decoded = Update::decode_v1(update).wrap_report("an update decodes")?;
        doc.transact_mut().apply_update(decoded).wrap_report("an update applies")?;
    }
    let txn = doc.transact();
    let values = be::some!(txn.get_map("values"), "the row's values")?;
    let text = |key: &str| -> Option<String> {
        match values.get(&txn, key) {
            Some(Out::Any(Any::Map(fields))) => {
                match fields.get("text") {
                    Some(Any::String(text)) => Some(text.to_string()),
                    _ => None,
                }
            }
            _ => None,
        }
    };
    be::eq!(text("p1"), Some("mine".to_owned()), "the row's own value stays")?;
    be::eq!(text("p2"), Some("added".to_owned()), "the template's fills what the row has not")?;
    Ok(())
}

/// The lock a page holds is read as it is written (D-039).
/// Mutation this catches: `locked` answering false for a locked page, or true for one without the field.
#[test]
fn the_lock_is_read_from_the_page() -> erris::Result<()> {
    be::eq!(crate::template::locked(&state("", &[("locked", Any::Bool(true))], &[]))?, true, "a locked page")?;
    be::eq!(crate::template::locked(&state("", &[], &[]))?, false, "an unlocked one")?;
    Ok(())
}
