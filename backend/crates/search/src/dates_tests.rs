//! The to-dos and the reminders of a page, read from documents built as the editor writes them. Plain `#[test]`s —
//! nothing here needs a database.

use crate::dates::{Dates, Reminder, Task, dates};
use erris::be;
use erris::prelude::*;
use model::id::UserId;
use std::collections::BTreeMap;
use yrs::{Doc, Map, MapPrelim, MapRef, TextPrelim, Transact, TransactionMut};

/// One block as the editor writes it: `pos`, `type` and the shared `html`.
fn block(root: &MapRef, txn: &mut TransactionMut<'_>, id: &str, pos: &str, kind: &str, html: &str) -> MapRef {
    let entry = root.insert(txn, id, MapPrelim::default());
    entry.insert(txn, "pos", pos);
    entry.insert(txn, "type", kind);
    entry.insert(txn, "html", TextPrelim::new(html));
    entry
}

/// A date as the editor stores it, reminding `members` an hour before, its moment computed in UTC.
fn reminding(date: &str, at: &str, members: &[UserId]) -> String {
    let members: Vec<String> = members.iter().map(ToString::to_string).collect();
    let members = members.join(" ");
    let shown = date.replace('T', " ");
    format!("<span data-date=\"{date}\" data-remind=\"1h\" data-at=\"{at}\" data-for=\"{members}\">{shown}</span>")
}

/// A date with no reminder.
fn plain(date: &str) -> String {
    format!("<span data-date=\"{date}\">{}</span>", date.replace('T', " "))
}

/// 2026-12-26T14:00Z.
const AT_14: i64 = 1_798_293_600_000;
/// 2026-12-26T15:00Z.
const AT_15: i64 = 1_798_297_200_000;

/// A ticked to-do whose first date is a day and whose second reminds Ann; a to-do not ticked with no date; a to-do
/// whose `checked` holds something other than `true`; a paragraph with a date that is no to-do. Two dates of one block
/// reminding Ann at one moment remind her once, of the first; a second moment is a second reminder; a table's cell
/// reminds too.
///
/// Mutation this catches: a to-do's due taken from its last date or from a reminder's date only; a paragraph listed as
/// a to-do; a tick read from anything but `true`; one member reminded twice for one moment of one block; the date of
/// the second chip kept for a moment the first gave; a table cell's dates not read.
#[test]
fn a_page_reads_its_to_dos_and_reminders() -> erris::Result<()> {
    let (ann, ben) = (UserId::generate(), UserId::generate());
    let doc = Doc::new();
    // The root before the transaction: `get_or_insert_map` takes a write transaction of its own.
    let root = doc.get_or_insert_map("blocks");
    let mut txn = doc.transact_mut();
    let ticked = format!("{} then {}", plain("2026-12-24"), reminding("2026-12-26T15:00", "2026-12-26T14:00Z", &[ann]));
    let done = block(&root, &mut txn, "b-done", "p0", "todo", &ticked);
    done.insert(&mut txn, "checked", true);
    block(&root, &mut txn, "b-open", "p1", "todo", "no date");
    let odd = block(&root, &mut txn, "b-odd", "p2", "todo", &plain("2026-12-27T09:30"));
    odd.insert(&mut txn, "checked", "true");
    let twice = format!(
        "{} {} {}",
        reminding("2026-12-26T15:00", "2026-12-26T14:00Z", &[ann, ben]),
        reminding("2026-12-26T15:00", "2026-12-26T14:00Z", &[ann]),
        reminding("2026-12-26T16:00", "2026-12-26T15:00Z", &[ann]),
    );
    block(&root, &mut txn, "b-par", "p3", "p", &twice);
    let table = block(&root, &mut txn, "b-tab", "p4", "table", "");
    let cols = table.insert(&mut txn, "cols", MapPrelim::default());
    let rows = table.insert(&mut txn, "rows", MapPrelim::default());
    let col = cols.insert(&mut txn, "c1", MapPrelim::default());
    col.insert(&mut txn, "pos", "a0");
    let row = rows.insert(&mut txn, "r1", MapPrelim::default());
    row.insert(&mut txn, "pos", "a0");
    let cells = row.insert(&mut txn, "cells", MapPrelim::default());
    cells.insert(&mut txn, "c1", TextPrelim::new(reminding("2026-12-26T15:00", "2026-12-26T14:00Z", &[ben])));
    drop(txn);

    let tasks = BTreeMap::from([
        ("b-done".to_owned(), Task { done: true, due: Some("2026-12-24".to_owned()) }),
        ("b-odd".to_owned(), Task { done: false, due: Some("2026-12-27T09:30".to_owned()) }),
        ("b-open".to_owned(), Task { done: false, due: None }),
    ]);
    let reminder = |block: &str, member: UserId, at_ms: i64, date: &str| {
        Reminder { block: block.to_owned(), member, at_ms, date: date.to_owned() }
    };
    let mut reminders = vec![
        reminder("b-done", ann, AT_14, "2026-12-26T15:00"),
        reminder("b-par", ann, AT_14, "2026-12-26T15:00"),
        reminder("b-par", ben, AT_14, "2026-12-26T15:00"),
        reminder("b-par", ann, AT_15, "2026-12-26T16:00"),
        reminder("b-tab", ben, AT_14, "2026-12-26T15:00"),
    ];
    reminders.sort_by(|a, b| (&a.block, a.member, a.at_ms).cmp(&(&b.block, b.member, b.at_ms)));
    be::eq!(dates(&doc), Dates { tasks, reminders }, "every to-do and every reminder, once")?;
    Ok(())
}

/// Text a reader never sees reminds nobody and makes no to-do: a deleted to-do, the kept `html` of a divider.
///
/// Mutation this catches: a deleted block read; a hidden `html` read.
#[test]
fn hidden_text_reminds_nobody() -> erris::Result<()> {
    let ann = UserId::generate();
    let doc = Doc::new();
    let root = doc.get_or_insert_map("blocks");
    let mut txn = doc.transact_mut();
    let date = reminding("2026-12-26T15:00", "2026-12-26T14:00Z", &[ann]);
    let gone = block(&root, &mut txn, "b-del", "p0", "todo", &date);
    gone.insert(&mut txn, "deleted", true);
    block(&root, &mut txn, "b-div", "p1", "divider", &date);
    drop(txn);
    be::eq!(dates(&doc), Dates::default(), "nothing a reader sees")?;
    Ok(())
}
