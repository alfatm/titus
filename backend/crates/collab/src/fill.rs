//! The first edit of a page made with its content: its title, icon, tags and blocks written into an empty document
//! as one edit, for the transaction that inserts the page's row to store (as a copy's first edit is, D-030). No room
//! holds such a page before its row commits, so nothing else can have written to it.

use crate::append::{AppendEdit, NewBlock, write_blocks};
use erris::prelude::*;
use model::tag::KEY_PREFIX;
use yrs::{Doc, Map, OffsetKind, Options, Text, Transact};

/// What a new page is made with.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Filled {
    /// The title as the document holds it; empty leaves the page untitled.
    pub title: String,
    /// The icon as the editor stores one; the caller has checked it.
    pub icon: Option<String>,
    /// The tags' names, each clean (`model::tag::clean`), no two of one key, at most fifty: the caller has seen to it.
    pub tags: Vec<String>,
    /// The blocks, in order; the caller has checked them, and none names where it stood before.
    pub blocks: Vec<NewBlock>,
}

/// The root text holding the title, the root map of page-wide fields with its icon key, and the root map of block
/// maps: the editor's names (`page.ts`).
const TITLE: &str = "title";
const PAGE: &str = "page";
const ICON: &str = "icon";
const BLOCKS: &str = "blocks";

/// The edit that writes `filled` into an empty document, as one Yjs v1 update with the id drawn for each block —
/// `None` when it writes nothing (no title, icon, tag or block). The title goes into the root text, the icon and
/// each tag (`tag:<key>` holding its name, D-047) into the page map, as the editor writes them; the blocks as
/// `append_update` writes them, keyed from the start.
pub fn filled_update(filled: &Filled) -> erris::Result<Option<AppendEdit>> {
    // A fresh random client id: the edit is new content of its own. Byte offsets, as `append_update` uses.
    let scratch = Doc::with_options(Options { offset_kind: OffsetKind::Bytes, ..Options::default() });
    // The roots before any live transaction: `get_or_insert_*` takes its own transaction and deadlocks beside one.
    let title = scratch.get_or_insert_text(TITLE);
    let page = scratch.get_or_insert_map(PAGE);
    let blocks = scratch.get_or_insert_map(BLOCKS);

    let mut txn = scratch.transact_mut();
    let mut written = false;
    if !filled.title.is_empty() {
        title.push(&mut txn, filled.title.as_str());
        written = true;
    }
    if let Some(icon) = &filled.icon {
        page.insert(&mut txn, ICON, icon.as_str());
        written = true;
    }
    for name in &filled.tags {
        let key = format!("{KEY_PREFIX}{}", model::tag::key(name));
        page.insert(&mut txn, key, name.as_str());
        written = true;
    }
    let ids = write_blocks(&mut txn, &blocks, None, &filled.blocks)?;
    let written = written || !ids.is_empty();
    if !written {
        return Ok(None);
    }
    Ok(Some(AppendEdit { update: txn.encode_update_v1(), ids }))
}
