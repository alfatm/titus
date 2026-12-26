//! *Duplicate* (D-030): a page and the pages under it copied as new pages, in one transaction — the tree rows
//! and every copy's first edit stand together or not at all. A template is made the same way, and so is a page made
//! from one, a row template and a row made from one (D-060); a template written into a page builds its copies here too.

use erris::prelude::*;
use model::id::{PageId, UserId};
use model::journal::{EditMeta, Journal};
use model::values::Value;
use pages::copy::CopyBelow;
use pages::filled::Placed;
use sqlx::{PgConnection, PgPool};
use std::collections::HashMap;
use std::sync::Arc;
use uuid::Uuid;

/// The most pages one copy makes.
pub(crate) const COPY_MAX_PAGES: usize = 200;
/// The most bytes of documents one copy writes: 64 MiB.
pub(crate) const COPY_MAX_BYTES: usize = 67_108_864;

/// Why a copy was refused before anything was written: past one of the limits.
#[derive(Debug, thiserror::Error)]
#[error("a copy holds at most {COPY_MAX_PAGES} pages and {COPY_MAX_BYTES} bytes of documents")]
pub(crate) struct CopyTooLarge;

/// The limits one copy is held to (D-030).
#[derive(Debug, Clone, Copy)]
pub(crate) struct CopyLimits {
    /// The most pages one copy makes.
    pub(crate) pages: usize,
    /// The most bytes of documents one copy writes.
    pub(crate) bytes: usize,
    /// The most rows a database the top copy lands in may hold with it (D-052).
    pub(crate) rows: usize,
}

/// The limits D-030 names: 200 pages, 64 MiB; and a database's 10 000 rows (D-052).
pub(crate) const COPY_LIMITS: CopyLimits =
    CopyLimits { pages: COPY_MAX_PAGES, bytes: COPY_MAX_BYTES, rows: pages::databases::ROWS_MAX };

/// How one copy is made: where its top copy stands, and what its documents carry.
#[derive(Debug, Clone, Copy)]
pub(crate) struct CopyAs<'a> {
    /// Where the top copy stands, and whether it is a template.
    pub(crate) top: pages::copy::TopAt,
    /// What the copies' documents carry.
    pub(crate) carry: Carry<'a>,
}

/// What the documents of one copy carry of their originals'.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Carry<'a> {
    /// The top copy's title; `None`, or an empty string, keeps the original's.
    pub(crate) title: Option<&'a str>,
    /// Whether the copies keep their originals' lock (D-039): a duplicate does, a template's copy in or out does not.
    pub(crate) keep_lock: bool,
    /// The top copy is a row started from a row template (D-060): untitled, these values standing over the
    /// template's.
    pub(crate) row: Option<&'a [(String, Value)]>,
}

impl Carry<'_> {
    /// A template's copy, in or out: titled `title`, unlocked.
    pub(crate) fn unlocked(title: Option<&str>) -> Carry<'_> {
        Carry { title, keep_lock: false, row: None }
    }
}

impl CopyAs<'_> {
    /// *Duplicate* (D-030): beside the original, every field carried.
    pub(crate) fn duplicate(title: Option<&str>) -> CopyAs<'_> {
        CopyAs { top: pages::copy::TopAt::Beside, carry: Carry { title, keep_lock: true, row: None } }
    }
}

/// Copies `original` with the pages under it that stand, as pages `by` creates, and answers the top copy's id.
pub(crate) async fn copy_page<J: Journal>(
    pool: &PgPool,
    journal: &J,
    by: UserId,
    original: PageId,
    copy: CopyAs<'_>,
) -> erris::Result<PageId> {
    let top = PageId::generate();
    copy_page_within(pool, journal, by, original, top, copy, COPY_LIMITS).await?;
    Ok(top)
}

/// `copy_page` under the id `top`, held to `limits` instead of D-030's (the tests' door to the byte limit). Answers
/// whether the copy was made, or a page `by` drew under `top` already stood where `copy.top` places it
/// ([`pages::copy::place_copies`]): then nothing is written.
pub(crate) async fn copy_page_within<J: Journal>(
    pool: &PgPool,
    journal: &J,
    by: UserId,
    original: PageId,
    top: PageId,
    copy: CopyAs<'_>,
    limits: CopyLimits,
) -> erris::Result<Placed> {
    let prepared = prepare(pool, journal, original, top, copy.carry, limits).await?;

    // The rows and the first edits in one transaction: any `?` before the commit drops `tx`, which rolls back, and no
    // copy stands.
    let mut tx = pool.begin().await?;
    let placed = pages::copy::place_copies(&mut tx, by, original, top, copy.top, &prepared.below, limits.rows).await?;
    if placed == Placed::Standing {
        return Ok(placed);
    }
    store_first_edits(&mut tx, by, &prepared.copies).await?;
    tx.commit().await?;
    Ok(placed)
}

/// One copy of a copied set, built and not yet written.
pub(crate) struct Made {
    /// The copy's id.
    pub(crate) id: PageId,
    /// Its document.
    pub(crate) copied: collab::Copied,
    /// The copy of the values its document holds (D-052), read from its first edit, which files it.
    pub(crate) values: Option<serde_json::Value>,
}

/// A copied set, built and not yet written.
pub(crate) struct Prepared {
    /// Every copy, the top copy first, then parents before their children.
    pub(crate) copies: Vec<Made>,
    /// The copies below the top one, each under its parent's copy, in the subtree's order.
    pub(crate) below: Vec<CopyBelow>,
}

/// The copy of `original` with the pages under it that stand, and the row templates of every database among them with
/// the pages under those (D-060), built and checked against `limits` before anything is written: the top copy under the
/// id `top`, every other under a fresh one. `carry` says what the documents carry.
pub(crate) async fn prepare<J: Journal>(
    pool: &PgPool,
    journal: &J,
    original: PageId,
    top: PageId,
    carry: Carry<'_>,
    limits: CopyLimits,
) -> erris::Result<Prepared> {
    // 1. The pages to copy, parents first; a missing or trashed page refuses here.
    let originals = pages::copy::standing_subtree(pool, original).await?;
    // 2. The page limit, before any document is read.
    if originals.len() > limits.pages {
        return Err(CopyTooLarge.into());
    }
    // 3. Every original's copy id: the top one's given, the rest drawn.
    let remap: HashMap<Uuid, Uuid> = originals
        .iter()
        .map(|page| {
            let copy = if page.id == original { top } else { PageId::generate() };
            (page.id.0, copy.0)
        })
        .collect();
    let remap = Arc::new(remap);
    // 4. Every original read, before anything is built: a page may link to a block of a page copied after it, so
    // every block's new id is drawn before any copy is built. A set whose texts alone (the blocks' own and the
    // tables' live cells, all of which the copies will hold) pass the byte limit is refused as soon as they do, the
    // rest of it unread.
    let mut states: Vec<(PageId, Vec<u8>)> = Vec::with_capacity(originals.len());
    let mut blocks: HashMap<Uuid, HashMap<String, String>> = HashMap::with_capacity(originals.len());
    let mut text_bytes: usize = 0;
    for page in &originals {
        let id = page.id;
        let updates = journal.load(id).await?;
        let read = tokio::task::spawn_blocking(move || {
            let state = collab::state_at(id, &updates)?;
            let fresh = collab::fresh_block_ids(&state)?;
            erris::Result::Ok((state, fresh))
        })
        .await
        .wrap_report(format_args!("page {id}: the reading of its document did not finish"))?;
        let (state, fresh) = read?;
        text_bytes = text_bytes.saturating_add(fresh.text_bytes);
        if text_bytes > limits.bytes {
            return Err(CopyTooLarge.into());
        }
        blocks.insert(id.0, fresh.ids);
        states.push((id, state));
    }
    let blocks = Arc::new(blocks);

    // 5. Every copy's document built from that map, before anything is written; any failure leaves no copy.
    let mut copies: Vec<Made> = Vec::with_capacity(states.len());
    let mut bytes: usize = 0;
    for (id, state) in states {
        let map = Arc::clone(&remap);
        let ids = Arc::clone(&blocks);
        let is_top = id == original;
        let given = carry.title.filter(|_| is_top).map(str::to_owned);
        let row: Option<Vec<(String, Value)>> = carry.row.filter(|_| is_top).map(<[(String, Value)]>::to_vec);
        let keep_lock = carry.keep_lock;
        let built = tokio::task::spawn_blocking(move || {
            let spec = collab::CopySpec {
                title: given.as_deref(),
                remap: &map,
                top: original.0,
                page: id.0,
                blocks: &ids,
                keep_lock,
                row: row.as_deref(),
            };
            let copied = collab::copy_update(&state, &spec)?;
            // The copy of its values, read from the very bytes its first edit stores.
            let values = match copied.update.as_deref() {
                Some(update) => collab::values_of(update)?,
                None => None,
            };
            erris::Result::Ok((copied, values))
        })
        .await
        .wrap_report(format_args!("page {id}: the copy of its document did not finish"))?;
        let (copied, values) = built?;
        let size = copied.update.as_ref().map_or(0, Vec::len);
        bytes = bytes.checked_add(size).ok_or_report("the copy's documents pass the bytes a count holds")?;
        if bytes > limits.bytes {
            return Err(CopyTooLarge.into());
        }
        let copy = *remap.get(&id.0).ok_or_report(format_args!("page {id}: the subtree lists it without a copy"))?;
        copies.push(Made { id: PageId(copy), copied, values });
    }

    // 6. The copies below the top one, each under its parent's copy, in the subtree's order.
    let mut below: Vec<CopyBelow> = Vec::with_capacity(originals.len().saturating_sub(1));
    for page in &originals {
        if page.id == original {
            continue;
        }
        let id = page.id;
        let copy = *remap.get(&id.0).ok_or_report(format_args!("page {id}: the subtree lists it without a copy"))?;
        // A row template stands under nothing: its database's copy is what it names.
        let under = page.template_of.or(page.parent_id);
        let parent = under.and_then(|parent| remap.get(&parent.0).copied());
        let parent = parent.ok_or_report(format_args!("page {id}: the subtree lists a page before its parent"))?;
        below.push(CopyBelow {
            id: PageId(copy),
            parent: PageId(parent),
            position: page.position.clone(),
            database: page.database,
            template_of: page.template_of.is_some(),
        });
    }

    Ok(Prepared { copies, below })
}

/// Stores each copy's first edit, by `by`, in the caller's transaction, beside the copies' rows, with the copies of its
/// title, icon and values; a copy that holds nothing has none.
pub(crate) async fn store_first_edits(tx: &mut PgConnection, by: UserId, copies: &[Made]) -> erris::Result<()> {
    for made in copies {
        let Some(update) = made.copied.update.as_deref() else {
            continue;
        };
        let title = model::title::title_copy(&made.copied.title);
        let icon = made.copied.icon.as_deref().and_then(model::icon::icon_copy);
        let meta = EditMeta {
            title: Some(&title),
            icon: Some(icon.as_deref()),
            values: Some(made.values.as_ref()),
            restored_from: None,
            forwards: &[],
            comment: None,
        };
        journal::append_in(tx, made.id, by, update, meta).await?;
    }
    Ok(())
}
