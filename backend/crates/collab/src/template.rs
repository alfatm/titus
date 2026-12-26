//! A template's content written into a page that holds none, as one edit by the member who chose it, computed by the
//! page's room against the page as it holds it at that instant. The template arrives as its copy for this page
//! (`copy_update`): fresh block ids, its links re-pointed, no lock and no comment marks, so what is written here is
//! taken as it stands. Only an empty page takes it — nothing but one empty paragraph, or no block — so nothing a member
//! typed is ever written over; a locked page takes nothing (D-039).

use crate::append::{BlockSeen, giving_way, seen_blocks};
use crate::copy::{CopySpec, LOCKED, copy_block, load_original};
use erris::prelude::*;
use std::collections::HashMap;
use yrs::updates::decoder::Decode;
use yrs::{Any, Doc, GetString, Map, MapPrelim, MapRef, OffsetKind, Options, Out, ReadTxn, Text, Transact, Update};

/// What writing a template into a page comes to, against one state of the page.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Fill {
    /// The edit, one Yjs v1 update.
    Edit(Vec<u8>),
    /// The template brings nothing the page lacks: nothing to write.
    Unchanged,
    /// The page holds more than one empty paragraph.
    NotEmpty,
    /// The page is locked.
    Locked,
}

/// The editor's names (`page.ts`): the root text holding the title, the root map of page-wide fields with the cover
/// and its position, and the root map of block maps.
const TITLE: &str = "title";
const PAGE: &str = "page";
const COVER: &str = "cover";
const COVER_POS: &str = "coverPos";
const BLOCKS: &str = "blocks";
const DELETED: &str = "deleted";
/// The root map of a row's values (D-052): the client's name (`database/`).
const VALUES: &str = "values";

/// The edit that writes `template` (a template's copy for this page, a whole state as one Yjs v1 update) into a page
/// holding `current`: the template's title while the page has none; each page-wide field the page lacks (its icon, its
/// cover with the cover's position, its look), and each tag it does not wear yet; every block of the template, under
/// the id its copy gave it, its order key kept; the page's lone empty paragraph, when the template brings a block,
/// marked deleted (D-011); each value of a row template (D-060) under a property the page holds no value of. Refuses as
/// `append_update` does a state that does not decode, does not apply, or is left
/// waiting for updates, and a template's page-wide field that is not a plain value.
pub(crate) fn template_update(current: &[u8], template: &[u8]) -> erris::Result<Fill> {
    // A fresh random client id: the edit is new content of its own. Byte offsets, as `append_update` uses.
    let scratch = Doc::with_options(Options { offset_kind: OffsetKind::Bytes, ..Options::default() });
    let state = Update::decode_v1(current).wrap_report(format_args!("the current state does not decode"))?;
    scratch.transact_mut().apply_update(state).wrap_report(format_args!("the current state does not apply"))?;
    let waiting = scratch.transact().has_missing_updates();
    if waiting {
        return Err(erris::report!("the current state is left waiting for updates it does not hold"));
    }
    let source = load_original(template)?;

    // The roots of both before any live transaction: `get_or_insert_*` takes its own transaction and deadlocks beside
    // one.
    let title = scratch.get_or_insert_text(TITLE);
    let page = scratch.get_or_insert_map(PAGE);
    let blocks = scratch.get_or_insert_map(BLOCKS);
    let values = scratch.get_or_insert_map(VALUES);
    let source_title = source.get_or_insert_text(TITLE);
    let source_page = source.get_or_insert_map(PAGE);
    let source_blocks = source.get_or_insert_map(BLOCKS);
    let source_values = source.get_or_insert_map(VALUES);

    let read = source.transact();
    let mut txn = scratch.transact_mut();

    // 1. A locked page takes nothing; a page holding more than its lone empty paragraph takes nothing either.
    let seen = seen_blocks(&blocks, &txn);
    let fits = fits_of(&page, &seen, &txn);
    match fits {
        TemplateFits::Locked => return Ok(Fill::Locked),
        TemplateFits::NotEmpty => return Ok(Fill::NotEmpty),
        TemplateFits::Empty => {}
    }
    let empty_paragraph = giving_way(&seen);
    let mut written = false;

    // 2. The title, only while the page has none.
    let wanted = source_title.get_string(&read);
    let untitled = title.len(&txn) == 0;
    if untitled && !wanted.is_empty() {
        title.push(&mut txn, wanted.as_str());
        written = true;
    }

    // 3. The page-wide fields the page lacks, the cover's position with the cover it belongs to; a tag the page does
    // not wear. The copy holds no lock; one there anyway stays out.
    let mut cover_written = false;
    for (key, value) in source_page.iter(&read) {
        let Out::Any(value) = value else {
            return Err(erris::report!("the template's page-wide field {key:?} is not a value a write can carry"));
        };
        let skipped = key == LOCKED || key == COVER_POS;
        let held = page.get(&txn, key).is_some();
        if skipped || held {
            continue;
        }
        cover_written = cover_written || key == COVER;
        page.insert(&mut txn, key, value);
        written = true;
    }
    if cover_written {
        let position = source_page.get(&read, COVER_POS);
        match position {
            Some(Out::Any(position)) => {
                page.insert(&mut txn, COVER_POS, position);
            }
            _ => {
                // The page's own position, if one was left behind, belongs to no cover it holds.
                page.remove(&mut txn, COVER_POS);
            }
        }
    }

    // 4. Every block of the template, under its copy's id: nothing in the page holds it, the ids being fresh.
    let no_remap = HashMap::new();
    let no_blocks = HashMap::new();
    let spec = CopySpec {
        title: None,
        remap: &no_remap,
        top: uuid::Uuid::nil(),
        page: uuid::Uuid::nil(),
        blocks: &no_blocks,
        keep_lock: false,
        row: None,
    };
    let mut brought = false;
    for (id, value) in source_blocks.iter(&read) {
        let Out::YMap(block) = value else { continue };
        let deleted = matches!(block.get(&read, DELETED), Some(Out::Any(Any::Bool(true))));
        let taken = blocks.get(&txn, id).is_some();
        if deleted || taken {
            continue;
        }
        let entry = blocks.insert(&mut txn, id, MapPrelim::default());
        copy_block(&block, &read, &entry, &mut txn, &spec, id)?;
        brought = true;
    }

    // 5. A row template's values, each under a property the page holds no value of: what a member set stays.
    for (key, value) in source_values.iter(&read) {
        let Out::Any(value) = value else { continue };
        let held = values.get(&txn, key).is_some();
        if held {
            continue;
        }
        values.insert(&mut txn, key, value);
        written = true;
    }

    // 6. The lone empty paragraph gives way to the blocks brought, as to blocks moved in.
    if brought && let Some(held) = empty_paragraph {
        held.block.insert(&mut txn, DELETED, true);
    }
    let written = written || brought;
    if !written {
        return Ok(Fill::Unchanged);
    }
    Ok(Fill::Edit(txn.encode_update_v1()))
}

/// Whether a page takes a template.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TemplateFits {
    /// It holds nothing but one empty paragraph, or no block, and is unlocked.
    Empty,
    /// It holds more.
    NotEmpty,
    /// It is locked (D-039).
    Locked,
}

/// Whether the page holding `current` (a whole state as one Yjs v1 update) takes a template, as the room asks it again
/// when it writes one: a locked page does not, nor one holding more than one empty paragraph. Refuses as
/// `append_update` does a state that does not decode, does not apply, or is left waiting for updates.
pub fn template_fits(current: &[u8]) -> erris::Result<TemplateFits> {
    let doc = load_original(current)?;
    let page = doc.get_or_insert_map(PAGE);
    let blocks = doc.get_or_insert_map(BLOCKS);
    let read = doc.transact();
    let seen = seen_blocks(&blocks, &read);
    Ok(fits_of(&page, &seen, &read))
}

/// Whether the page holding `current` (a whole state as one Yjs v1 update) is locked (D-039). Refuses as
/// `append_update` does a state that does not decode, does not apply, or is left waiting for updates.
pub fn locked(current: &[u8]) -> erris::Result<bool> {
    let doc = load_original(current)?;
    let page = doc.get_or_insert_map(PAGE);
    let read = doc.transact();
    Ok(matches!(page.get(&read, LOCKED), Some(Out::Any(Any::Bool(true)))))
}

/// Whether a page whose page-wide map is `page` and whose blocks read `seen` takes a template: the lock first, since a
/// locked page takes nothing, whatever it holds.
fn fits_of<T: ReadTxn>(page: &MapRef, seen: &[BlockSeen], txn: &T) -> TemplateFits {
    let locked = matches!(page.get(txn, LOCKED), Some(Out::Any(Any::Bool(true))));
    if locked {
        return TemplateFits::Locked;
    }
    let live = seen.iter().filter(|held| !held.deleted).count();
    let empty = live == 0 || giving_way(seen).is_some();
    if empty { TemplateFits::Empty } else { TemplateFits::NotEmpty }
}
