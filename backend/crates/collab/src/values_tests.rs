//! A row's values through its room (D-052): the copy that rides to the journal with the edit that changed them, and the
//! word the database's room is told when a row's title, icon or values change. Every test names the mutation it
//! catches.

use crate::room::{Event, Limits, Rooms, Session};
use crate::test_journal::TestJournal;
use erris::be;
use erris::prelude::*;
use model::id::{PageId, UserId};
use serde_json::json;
use std::collections::HashMap;
use std::sync::Arc;
use tokio::task::yield_now;
use tokio::time::{Duration, timeout};
use yrs::updates::decoder::Decode;
use yrs::{Any, Doc, Map, MapRef, Text, Transact, Update};

/// Long enough that only a broken promise (or a paused clock with nothing else to run) reaches it.
const PATIENCE: Duration = Duration::from_secs(60);

fn rooms() -> (Arc<TestJournal>, Rooms<TestJournal>) {
    let journal = Arc::new(TestJournal::new());
    let rooms = Rooms::new(Arc::clone(&journal), Limits::default());
    (journal, rooms)
}

/// The next event, or none when the session stays quiet past the paused clock's patience.
async fn next_event(session: &mut Session<TestJournal>) -> Option<Event> {
    let arrived = timeout(PATIENCE, session.next()).await;
    arrived.ok().flatten()
}

/// The rows an event names, when it is the database's word.
fn rows_of(event: Option<Event>) -> erris::Result<Vec<PageId>> {
    match event {
        Some(Event::Rows(rows)) => Ok(rows.to_vec()),
        other => Err(erris::report!("expected the rows' word, got {other:?}")),
    }
}

/// A client's document of a row, writing into its `values` root as the editor does: one plain object a property.
struct Row {
    doc: Doc,
    values: MapRef,
}

impl Row {
    fn new(client: u64) -> Self {
        let doc = Doc::with_client_id(client);
        let values = doc.get_or_insert_map("values");
        Self { doc, values }
    }

    /// The update that sets property `key` to the plain object `fields`.
    fn set(&self, key: &str, fields: &[(&str, Any)]) -> Vec<u8> {
        let object: HashMap<String, Any> =
            fields.iter().map(|(name, value)| ((*name).to_owned(), value.clone())).collect();
        let mut txn = self.doc.transact_mut();
        self.values.insert(&mut txn, key, Any::from(object));
        txn.encode_update_v1()
    }

    /// The update that clears property `key`.
    fn clear(&self, key: &str) -> Vec<u8> {
        let mut txn = self.doc.transact_mut();
        self.values.remove(&mut txn, key);
        txn.encode_update_v1()
    }

    /// The update that types `what` into the title.
    fn title(&self, what: &str) -> Vec<u8> {
        let title = self.doc.get_or_insert_text("title");
        let mut txn = self.doc.transact_mut();
        title.push(&mut txn, what);
        txn.encode_update_v1()
    }

    /// The update that types `what` into a body text.
    fn body(&self, what: &str) -> Vec<u8> {
        let body = self.doc.get_or_insert_text("t");
        let mut txn = self.doc.transact_mut();
        body.push(&mut txn, what);
        txn.encode_update_v1()
    }
}

fn text(value: &str) -> (&'static str, Any) {
    ("text", Any::from(value))
}

/// The copy rides with the edit that changed it and with no other; a NUL is taken out of it; a value of no known shape
/// is left out of it while the document keeps it; the edit that takes the last value out removes the copy.
///
/// Mutations: the values never read (no copy ever), read always (every body edit rewrites the copy), the NUL kept (the
/// store refuses the edit for good), a malformed value copied, or the copy compared by the document instead of by what
/// it carries (an edit of a malformed value rewrites it); the last value's removal handing on nothing instead of
/// `Some(None)`.
#[tokio::test(start_paused = true)]
async fn the_copy_of_the_values_rides_with_the_edit_that_changed_them() -> erris::Result<()> {
    let (journal, rooms) = rooms();
    let page = PageId::generate();
    let session = rooms.join(page, UserId::generate()).await;
    let session = be::ok!(session, "a member opens the row")?;
    let row = Row::new(21);

    let edits = [
        row.set("p1", &[text("hello")]),
        row.body("body"),
        row.set("p1", &[text("a\0b")]),
        row.set("p2", &[text("x"), ("number", Any::from(1.0))]),
        row.set("p2", &[text("y"), ("number", Any::from(2.0))]),
        row.clear("p1"),
    ];
    for (at, edit) in edits.into_iter().enumerate() {
        let took = session.edit(edit).await;
        be::sure!(took.is_ok(), "the room takes edit {at}")?;
    }
    let want = vec![
        Some(Some(json!({ "p1": { "text": "hello" } }))),
        None,
        Some(Some(json!({ "p1": { "text": "ab" } }))),
        None,
        None,
        Some(None),
    ];
    be::eq!(journal.values(page), want, "each edit carries the copy it changed, and only that")?;

    // The document keeps what the copy leaves out: a peer reading the journal finds the malformed value.
    let replayed = Doc::new();
    {
        let mut txn = replayed.transact_mut();
        for update in journal.appends(page) {
            let decoded = Update::decode_v1(&update).wrap_report("a stored update decodes")?;
            txn.apply_update(decoded).wrap_report("a stored update applies")?;
        }
    }
    let values = replayed.get_or_insert_map("values");
    let kept = values.get(&replayed.transact(), "p2");
    be::sure!(kept.is_some(), "the document keeps the value the copy left out")?;
    Ok(())
}

/// A row's title, icon or values changed: every session on its database's page hears which row, and nobody else; a body
/// edit, or an edit of a page that is no row, tells nobody; a database nobody has open gets no room for it; a failure
/// to learn the database costs the edit nothing.
///
/// Mutations: the word never sent, sent on every edit, sent to the row's own page instead of the database's, the
/// database's room opened for it, the edit's answer waiting on (or failing with) the question of where the row stands.
#[tokio::test(start_paused = true)]
async fn a_row_tells_its_database_of_a_title_or_a_value() -> erris::Result<()> {
    let (journal, rooms) = rooms();
    let database = PageId::generate();
    let page = PageId::generate();
    journal.set_database(page, database);
    let watcher = rooms.join(database, UserId::generate()).await;
    let mut watcher = be::ok!(watcher, "a member opens the database")?;
    let writer = rooms.join(page, UserId::generate()).await;
    let mut writer = be::ok!(writer, "another opens one of its rows")?;
    let row = Row::new(31);

    let took = writer.edit(row.title("Plan")).await;
    be::sure!(took.is_ok(), "the room takes the title")?;
    be::eq!(rows_of(next_event(&mut watcher).await)?, vec![page], "the database hears the row's title changed")?;
    let took = writer.edit(row.set("p1", &[text("x")])).await;
    be::sure!(took.is_ok(), "the room takes the value")?;
    be::eq!(rows_of(next_event(&mut watcher).await)?, vec![page], "and its value")?;

    // Where the row stands is slow to read: the edit is answered meanwhile, and the word follows.
    let held = journal.hold_database_of(page).await?;
    let took = timeout(PATIENCE, writer.edit(row.set("p1", &[text("z")]))).await;
    let answered = took.is_ok_and(|edit| edit.is_ok());
    be::sure!(answered, "the edit is answered while its database is still being read")?;
    drop(held);
    be::eq!(rows_of(next_event(&mut watcher).await)?, vec![page], "and the word comes once it is")?;

    let took = writer.edit(row.body("words")).await;
    be::sure!(took.is_ok(), "the room takes the body")?;
    be::sure!(next_event(&mut watcher).await.is_none(), "a body edit tells the database nothing")?;
    be::sure!(next_event(&mut writer).await.is_none(), "and the row's own page hears no word of rows")?;

    // A page that is no row tells nobody.
    let lone = PageId::generate();
    let alone = rooms.join(lone, UserId::generate()).await;
    let alone = be::ok!(alone, "a member opens a page outside any database")?;
    let took = alone.edit(Row::new(32).title("Solo")).await;
    be::sure!(took.is_ok(), "the room takes its title")?;
    be::sure!(next_event(&mut watcher).await.is_none(), "the database hears nothing of a page that is no row")?;

    // Nobody has the database open: no room is opened for the word.
    drop(watcher);
    let took = writer.edit(row.title(" B")).await;
    be::sure!(took.is_ok(), "the room takes the second title")?;
    for _ in 0..8 {
        yield_now().await;
    }
    be::sure!(!rooms.open_pages().contains(&database), "no room is opened for a database nobody has open")?;
    be::eq!(journal.loads(database), 1, "and it is not loaded again")?;

    // Where the row stands cannot be read: the edit is stored and answered all the same.
    journal.fail_database_of();
    let watcher = rooms.join(database, UserId::generate()).await;
    let mut watcher = be::ok!(watcher, "the database is opened again")?;
    let took = writer.edit(row.set("p1", &[text("y")])).await;
    be::sure!(took.is_ok(), "the edit is answered though its database could not be read")?;
    be::sure!(next_event(&mut watcher).await.is_none(), "and nobody is told")?;
    be::eq!(journal.values(page).len(), 6, "every edit is stored")?;
    Ok(())
}

/// `rows_changed` names the rows to every session on the database's page, the writer's own included, up to 500 of
/// them; past that it names none, which means all; a database nobody has open gets no room for it.
///
/// Mutations: the limit off by one, the ids sent past it, a room opened for a database nobody has open.
#[tokio::test(start_paused = true)]
async fn rows_changed_names_at_most_five_hundred_and_opens_no_room() -> erris::Result<()> {
    let (journal, rooms) = rooms();
    let database = PageId::generate();
    let one = rooms.join(database, UserId::generate()).await;
    let mut one = be::ok!(one, "a member opens the database")?;
    let two = rooms.join(database, UserId::generate()).await;
    let mut two = be::ok!(two, "and another")?;

    let five_hundred: Vec<PageId> = (0..500).map(|_| PageId::generate()).collect();
    rooms.rows_changed(database, &five_hundred);
    be::eq!(rows_of(next_event(&mut one).await)?, five_hundred.clone(), "500 rows are named")?;
    be::eq!(rows_of(next_event(&mut two).await)?, five_hundred.clone(), "to every session")?;
    let more: Vec<PageId> = (0..501).map(|_| PageId::generate()).collect();
    rooms.rows_changed(database, &more);
    be::eq!(rows_of(next_event(&mut one).await)?, Vec::new(), "501 rows are named as none")?;

    let closed = PageId::generate();
    rooms.rows_changed(closed, &five_hundred);
    be::sure!(!rooms.open_pages().contains(&closed), "no room is opened for a database nobody has open")?;
    be::eq!(journal.loads(closed), 0, "and nothing is loaded")?;
    Ok(())
}
