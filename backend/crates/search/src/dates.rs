//! The dates of a page's text and the reminders they carry (D-044, D-045), and its to-dos, as the index keeps them:
//! read from exactly the texts its links and names are read from ([`crate::links`]), so a reminder stands where a
//! reader sees its date and nowhere else.

use crate::links;
use model::id::UserId;
use model::inline::dates_of;
use std::collections::BTreeMap;
use yrs::{Any, Doc, Map, Out, Transact};

/// What the dates and to-dos of one page say.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Dates {
    /// Every live to-do block: whether it is ticked, and its first date as the text holds it.
    pub tasks: BTreeMap<String, Task>,
    /// Whom the dates remind and when, each `(block, member, moment)` once, sorted by those three.
    pub reminders: Vec<Reminder>,
}

/// A to-do block.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Task {
    /// Whether it is ticked: its `checked` is `true`, as the editor stores a tick.
    pub done: bool,
    /// Its first date, as the text holds it; `None`: it holds none.
    pub due: Option<String>,
}

/// One member reminded by the dates of one block at one moment.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reminder {
    pub block: String,
    pub member: UserId,
    /// The moment, in milliseconds since the Unix epoch.
    pub at_ms: i64,
    /// The first date of the block that reminds the member at that moment, as the text holds it.
    pub date: String,
}

/// The to-dos and the reminders of the live blocks of `doc`. A member named by two dates of one block for one moment
/// is reminded once, of the first.
pub fn dates(doc: &Doc) -> Dates {
    let shown = links::shown_blocks(doc);
    let txn = doc.transact();
    let mut tasks = BTreeMap::new();
    let mut reminders: BTreeMap<(String, UserId, i64), String> = BTreeMap::new();
    for block in shown {
        let mut first: Option<String> = None;
        for html in &block.texts {
            for chip in dates_of(html) {
                if first.is_none() {
                    first = Some(chip.date.clone());
                }
                let Some(remind) = chip.remind else {
                    continue;
                };
                for member in remind.members {
                    reminders.entry((block.key.clone(), member, remind.at_ms)).or_insert_with(|| chip.date.clone());
                }
            }
        }
        if block.kind == "todo" {
            let done = matches!(block.map.get(&txn, "checked"), Some(Out::Any(Any::Bool(true))));
            tasks.insert(block.key.clone(), Task { done, due: first });
        }
    }
    let reminders =
        reminders.into_iter().map(|((block, member, at_ms), date)| Reminder { block, member, at_ms, date }).collect();
    Dates { tasks, reminders }
}
