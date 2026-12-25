//! Whom a page's text names, read from documents built as the editor writes them: every text a reader sees, and the
//! texts a reader never sees. Plain `#[test]`s — nothing here needs a database.

use crate::people::people;
use erris::be;
use erris::prelude::*;
use model::id::UserId;
use yrs::{Doc, Map, MapPrelim, MapRef, TextPrelim, Transact, TransactionMut};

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

/// The chip of `member` as the editor stores it.
fn chip(member: UserId) -> String {
    format!("<span data-person=\"{member}\">@Name</span>")
}

/// `(block, member)` as `people` answers it.
fn named(block: &str, member: UserId) -> (String, UserId) {
    (block.to_owned(), member)
}

/// A paragraph naming Ann twice and Ben once, the caption of a picture and of a file each naming Cid, and a table's
/// live cell naming Dee: each member once a block, sorted.
///
/// Mutation this catches: a text a reader sees not read (a picture's caption, a file's caption, a table's cells); a
/// member named twice in one block; the pairs left unsorted.
#[test]
fn every_text_a_reader_sees_names_people() -> erris::Result<()> {
    let (ann, ben, cid, dee) = (UserId::generate(), UserId::generate(), UserId::generate(), UserId::generate());
    let doc = Doc::new();
    // The root before the transaction: `get_or_insert_map` takes a write transaction of its own.
    let root = doc.get_or_insert_map("blocks");
    let mut txn = doc.transact_mut();
    let paragraph = format!("{} and {}, {} again", chip(ann), chip(ben), chip(ann));
    block(&root, &mut txn, "b-par", "p0", "p", &paragraph);
    block(&root, &mut txn, "b-img", "p1", "image", &format!("by {}", chip(cid)));
    let file = block(&root, &mut txn, "b-file", "p2", "file", &chip(cid));
    file.insert(&mut txn, "name", "plan.pdf");
    let (cols, rows) = table(&root, &mut txn, "b-tab", "p3");
    entry(&cols, &mut txn, "c1", "a0", false);
    let row = entry(&rows, &mut txn, "r1", "a0", false);
    let cells = row.insert(&mut txn, "cells", MapPrelim::default());
    cells.insert(&mut txn, "c1", TextPrelim::new(chip(dee)));
    drop(txn);

    let mut wanted =
        vec![named("b-par", ann), named("b-par", ben), named("b-img", cid), named("b-file", cid), named("b-tab", dee)];
    wanted.sort();
    be::eq!(people(&doc), wanted, "every member a reader sees named, once a block, sorted")?;
    Ok(())
}

/// Text a reader never sees names nobody: a deleted block, a deleted row and a deleted column of a table, the kept
/// `html` of a divider and of a page block.
///
/// Mutation this catches: a deleted block, a deleted row or a deleted column read; the hidden `html` of a divider or a
/// page block read.
#[test]
fn hidden_text_and_dead_cells_name_nobody() -> erris::Result<()> {
    let ann = UserId::generate();
    let doc = Doc::new();
    let root = doc.get_or_insert_map("blocks");
    let mut txn = doc.transact_mut();
    let named = chip(ann);
    block(&root, &mut txn, "b-div", "p0", "divider", &named);
    let sub = block(&root, &mut txn, "b-sub", "p1", "page", &named);
    sub.insert(&mut txn, "page", UserId::generate().to_string());
    let gone = block(&root, &mut txn, "b-del", "p2", "p", &named);
    gone.insert(&mut txn, "deleted", true);
    let (cols, rows) = table(&root, &mut txn, "b-tab", "p3");
    entry(&cols, &mut txn, "c1", "a0", false);
    entry(&cols, &mut txn, "c2", "a1", true);
    let live = entry(&rows, &mut txn, "r1", "a0", false);
    let dead = entry(&rows, &mut txn, "r2", "a1", true);
    let cells = live.insert(&mut txn, "cells", MapPrelim::default());
    cells.insert(&mut txn, "c1", TextPrelim::new("plain"));
    cells.insert(&mut txn, "c2", TextPrelim::new(named.as_str()));
    let cells = dead.insert(&mut txn, "cells", MapPrelim::default());
    cells.insert(&mut txn, "c1", TextPrelim::new(named.as_str()));
    drop(txn);
    be::eq!(people(&doc), Vec::<(String, UserId)>::new(), "nothing a reader sees names anybody")?;
    Ok(())
}
