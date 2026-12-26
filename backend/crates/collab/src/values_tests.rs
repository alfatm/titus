//! A row's values through its room (D-052): the copy that rides to the journal with the edit that changed them, and the
//! word the database's room is told when a row's title, icon or values change. Every test names the mutation it
//! catches.

use crate::room::{Event, Limits, Rooms, Session, ValuesSet};
use crate::test_journal::TestJournal;
use crate::values::{NewDatabase, NewOption, NewProperty, NewRowPage, NewView};
use erris::be;
use erris::prelude::*;
use model::id::{PageId, UserId};
use model::values::{FileRef, VALUES_MAX, Value};
use serde_json::json;
use std::collections::HashMap;
use std::sync::Arc;
use tokio::task::yield_now;
use tokio::time::{Duration, timeout};
use yrs::updates::decoder::Decode;
use yrs::{Any, Doc, GetString, Map, MapRef, Out, ReadTxn, Text, Transact, Update};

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

/// The values every kind writes, as `model::values` holds them, under ids `k0`… in order.
fn every_kind() -> erris::Result<Vec<(String, Value)>> {
    let member = UserId(uuid::Uuid::parse_str("0c1d2e3f-4a5b-4c6d-8e7f-8091a2b3c4d5")?);
    let values = vec![
        Value::Text("a\nb\tc".to_owned()),
        Value::Number(5.0),
        Value::Number(-2.5),
        Value::Check,
        Value::Options(vec!["o1".to_owned(), "o-2".to_owned()]),
        Value::Date { date: "2026-12-25".to_owned(), end: Some("2026-12-31T18:00".to_owned()) },
        Value::People(vec![member]),
        Value::Rows(vec![PageId(uuid::Uuid::parse_str("1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d")?), PageId::generate()]),
        Value::Files(vec![
            FileRef {
                src: format!("asset:{}", "0a".repeat(32)),
                name: "plan.pdf".to_owned(),
                media_type: Some("application/pdf".to_owned()),
                size: Some(3_000_000_000),
            },
            FileRef {
                src: "https://example.com/a.png".to_owned(),
                name: "a.png".to_owned(),
                media_type: None,
                size: None,
            },
        ]),
    ];
    Ok(values.into_iter().enumerate().map(|(at, value)| (format!("k{at}"), value)).collect())
}

/// The plain object the web editor writes for `value`: JavaScript's whole number an integer, any other a float.
fn as_client_writes(value: &Value) -> Vec<(&'static str, Any)> {
    let strings = |items: &[String]| Any::from(items.iter().map(|item| Any::from(item.as_str())).collect::<Vec<_>>());
    match value {
        Value::Text(text) => vec![("text", Any::from(text.as_str()))],
        Value::Number(number) if number.fract() == 0.0 => {
            #[expect(clippy::cast_possible_truncation, reason = "a whole number of the test's, well inside i64")]
            let whole = *number as i64;
            vec![("number", Any::Number(yrs::any::Number::Int(whole)))]
        }
        Value::Number(number) => vec![("number", Any::from(*number))],
        Value::Check => vec![("check", Any::from(true))],
        Value::Options(options) => vec![("options", strings(options))],
        Value::Date { date, end } => {
            let mut fields = vec![("date", Any::from(date.as_str()))];
            if let Some(end) = end {
                fields.push(("end", Any::from(end.as_str())));
            }
            fields
        }
        Value::People(people) => {
            let ids: Vec<String> = people.iter().map(|member| member.0.to_string()).collect();
            vec![("people", strings(&ids))]
        }
        Value::Rows(rows) => {
            let ids: Vec<String> = rows.iter().map(|row| row.0.to_string()).collect();
            vec![("rows", strings(&ids))]
        }
        Value::Files(files) => {
            let files: Vec<Any> = files
                .iter()
                .map(|file| {
                    let mut fields: HashMap<String, Any> = HashMap::new();
                    fields.insert("src".to_owned(), Any::from(file.src.as_str()));
                    fields.insert("name".to_owned(), Any::from(file.name.as_str()));
                    if let Some(media_type) = &file.media_type {
                        fields.insert("type".to_owned(), Any::from(media_type.as_str()));
                    }
                    if let Some(size) = file.size {
                        // JavaScript writes a whole number past 31 bits as a float.
                        #[expect(clippy::cast_precision_loss, reason = "a size of the test's, held exactly")]
                        fields.insert("size".to_owned(), Any::from(size as f64));
                    }
                    Any::from(fields)
                })
                .collect();
            vec![("files", Any::from(files))]
        }
    }
}

/// A row made on the server holds its title, icon and values as the web editor writes them: each value reads back as
/// exactly what was written, and a client's document holding the same values gives the same copy.
///
/// Mutations: a value written as a shared map instead of a plain object (the copy reads it as nothing), a whole number
/// written as text or a member's id in another spelling (the copy differs from the client's), the title written outside
/// the root text or the icon outside the page map, a row with nothing to write answered with an edit.
#[test]
fn a_row_made_on_the_server_reads_as_one_a_client_wrote() -> erris::Result<()> {
    let values = every_kind()?;
    let made = crate::values::row_update(&NewRowPage {
        title: "Plan".to_owned(),
        icon: Some("🧭".to_owned()),
        values: values.clone(),
    });
    let made = be::some!(made, "a row with something in it has a first edit")?;
    let doc = Doc::new();
    {
        let decoded = Update::decode_v1(&made).wrap_report("the first edit decodes")?;
        doc.transact_mut().apply_update(decoded).wrap_report("and applies")?;
    }
    let title = doc.get_or_insert_text("title");
    let page = doc.get_or_insert_map("page");
    let root = doc.get_or_insert_map("values");
    let txn = doc.transact();
    be::eq!(title.get_string(&txn), "Plan", "the title stands in the root text")?;
    let icon = page.get(&txn, "icon");
    be::sure!(matches!(icon, Some(Out::Any(Any::String(icon))) if icon.as_ref() == "🧭"), "the icon in the page map")?;
    for (key, value) in &values {
        let held = root.get(&txn, key);
        let Some(Out::Any(any)) = held else {
            return Err(erris::report!("{key}: no plain object stands under it: {held:?}"));
        };
        let json = be::ok!(serde_json::to_value(&any), "{key}: the object is JSON")?;
        be::eq!(model::values::read(key, &json), Some(value.clone()), "{key}: it reads back as written")?;
    }
    drop(txn);

    let client = Row::new(41);
    for (key, value) in &values {
        // The update is the client's to send; its document already holds it.
        let _sent = client.set(key, &as_client_writes(value));
    }
    let client_copy = crate::values::values_of(&client.doc.transact().encode_state_as_update_v1(&Default::default()))?;
    let server_copy = crate::values::values_of(&made)?;
    be::sure!(server_copy.is_some(), "the server's row has a copy")?;
    be::eq!(server_copy, client_copy, "the same values give the same copy, whoever wrote them")?;
    be::eq!(crate::values::row_update(&NewRowPage::default()), None, "a row with nothing to write has no edit")?;
    Ok(())
}

/// Values set through the room: those already so are not written, nothing changed writes nothing, a clear removes the
/// entry and the copy follows, a locked row refuses what would change it; the database hears of the row it wrote.
///
/// Mutations: an unchanged value written again (a needless edit in the history), the comparison made by kind instead of
/// by the whole value (a change missed), a clear of an absent value writing an edit, the lock unread or read before the
/// comparison (an unchanged call on a locked row refused), the copy not carried with the edit, the database not told.
#[tokio::test(start_paused = true)]
async fn values_set_through_the_room_write_only_what_changed() -> erris::Result<()> {
    let (journal, rooms) = rooms();
    let database = PageId::generate();
    let page = PageId::generate();
    journal.set_database(page, database);
    let user = UserId::generate();
    let watcher = rooms.join(database, UserId::generate()).await;
    let mut watcher = be::ok!(watcher, "a member opens the database")?;
    let set = |values: Vec<(&str, Option<Value>)>| {
        let values: Vec<(String, Option<Value>)> =
            values.into_iter().map(|(key, value)| (key.to_owned(), value)).collect();
        rooms.set_values(page, user, values)
    };

    let first = set(vec![("p1", Some(Value::Text("a".to_owned()))), ("p2", Some(Value::Number(3.0)))]).await?;
    be::eq!(first, ValuesSet::Written, "new values are written")?;
    be::eq!(rows_of(next_event(&mut watcher).await)?, vec![page], "and the database hears of its row")?;
    let again = set(vec![("p1", Some(Value::Text("a".to_owned()))), ("p3", None)]).await?;
    be::eq!(again, ValuesSet::Unchanged, "values already so, and a clear of none, write nothing")?;
    let changed = set(vec![("p1", Some(Value::Text("a".to_owned()))), ("p2", Some(Value::Number(4.0)))]).await?;
    be::eq!(changed, ValuesSet::Written, "a value of the same kind but another is written")?;
    let cleared = set(vec![("p1", None)]).await?;
    be::eq!(cleared, ValuesSet::Written, "a clear is written")?;
    let want = vec![
        Some(Some(json!({ "p1": { "text": "a" }, "p2": { "number": 3.0 } }))),
        Some(Some(json!({ "p1": { "text": "a" }, "p2": { "number": 4.0 } }))),
        Some(Some(json!({ "p2": { "number": 4.0 } }))),
    ];
    be::eq!(journal.values(page), want, "three edits, each with its copy")?;

    let session = rooms.join(page, UserId::generate()).await;
    let session = be::ok!(session, "a member opens the row")?;
    let lock = {
        let client = Doc::with_client_id(51);
        let state = journal.appends(page);
        let mut txn = client.transact_mut();
        for update in state {
            let decoded = Update::decode_v1(&update).wrap_report("a stored update decodes")?;
            txn.apply_update(decoded).wrap_report("and applies")?;
        }
        drop(txn);
        let page_map = client.get_or_insert_map("page");
        let mut txn = client.transact_mut();
        page_map.insert(&mut txn, "locked", true);
        txn.encode_update_v1()
    };
    let took = session.edit(lock).await;
    be::sure!(took.is_ok(), "the member locks the row")?;
    let locked = set(vec![("p2", Some(Value::Number(5.0)))]).await?;
    be::eq!(locked, ValuesSet::Locked, "a locked row refuses a change")?;
    let calm = set(vec![("p2", Some(Value::Number(4.0)))]).await?;
    be::eq!(calm, ValuesSet::Unchanged, "and answers a call that changes nothing calmly")?;
    be::eq!(journal.values(page).len(), 4, "neither wrote anything but the lock")?;
    Ok(())
}

/// A row never comes past the values its copy carries: one more is refused with nothing stored, while a value in
/// another's place, and one set as another is cleared, are written; a clear in a row already past the limit too.
///
/// Mutations: the values counted in the call alone (one drops out of the copy unsaid), a replaced value counted as a
/// new one, a clear not counted, the limit off by one, a row past the limit refusing a clear.
#[tokio::test(start_paused = true)]
async fn a_row_is_not_set_past_the_values_its_copy_carries() -> erris::Result<()> {
    let (journal, rooms) = rooms();
    let page = PageId::generate();
    let user = UserId::generate();
    let wrote = |value: &str| Some(Value::Text(value.to_owned()));
    let set = |values: Vec<(String, Option<Value>)>| rooms.set_values(page, user, values);
    let id = |number: usize| format!("p{number:03}");
    let count = || {
        let last = journal.values(page).pop().flatten().flatten();
        last.and_then(|copy| copy.as_object().map(serde_json::Map::len))
    };

    let full = set((0..VALUES_MAX).map(|number| (id(number), wrote("a"))).collect()).await?;
    be::eq!(full, ValuesSet::Written, "a row holds as many as the limit")?;
    let more = set(vec![("a-first".to_owned(), wrote("b"))]).await?;
    be::eq!(more, ValuesSet::TooMany, "and not one more")?;
    be::eq!(journal.values(page).len(), 1, "nothing is stored")?;
    let other = set(vec![(id(0), wrote("b"))]).await?;
    be::eq!(other, ValuesSet::Written, "a value takes another's place")?;
    let swapped = set(vec![("a-first".to_owned(), wrote("b")), (id(1), None)]).await?;
    be::eq!(swapped, ValuesSet::Written, "one is set as another is cleared")?;
    be::eq!(count(), Some(VALUES_MAX), "and the copy carries them all")?;

    // Past the limit, as only the row's own editor can bring it.
    let session = rooms.join(page, UserId::generate()).await;
    let session = be::ok!(session, "a member opens the row")?;
    let client = Row::new(61);
    for key in ["y1", "y2"] {
        let took = session.edit(client.set(key, &[text("c")])).await;
        be::sure!(took.is_ok(), "the member sets {key}")?;
    }
    let cleared = set(vec![(id(2), None)]).await?;
    be::eq!(cleared, ValuesSet::Written, "a row past the limit takes a clear")?;
    let still = set(vec![(id(2), wrote("d"))]).await?;
    be::eq!(still, ValuesSet::TooMany, "and no new value while it is past it")?;
    Ok(())
}

/// A database made on the server holds its properties and views as the web client reads them: shared maps under their
/// ids in `props` and `views`, each with its name, its type or kind and an order key drawn in the order given, a
/// number's format, the options as a map of maps under `options` with their colour and group, a view's group; the title
/// column's name as the client's rename writes it, a map under `title` holding a `name` and no type, and nothing there
/// when it has none.
///
/// Mutations: an entry written as a plain object (the client's reader skips what is no shared map), the keys drawn out
/// of order or all alike, the options written for a property that has none, a format or a group dropped, the title
/// column's name dropped, written with a type or an order key (it would read as a property), or written empty.
#[test]
fn a_database_is_written_as_the_client_reads_it() -> erris::Result<()> {
    let option = |id: &str, color: Option<&str>, group: Option<&str>| {
        NewOption {
            id: id.to_owned(),
            name: format!("Option {id}"),
            color: color.map(str::to_owned),
            group: group.map(str::to_owned),
        }
    };
    let database = NewDatabase {
        title: "Tasks".to_owned(),
        icon: None,
        title_name: "Task".to_owned(),
        properties: vec![
            NewProperty {
                id: "status".to_owned(),
                name: "Status".to_owned(),
                kind: "status".to_owned(),
                format: None,
                prefix: None,
                options: vec![option("s1", Some("gray"), Some("todo")), option("s2", None, Some("done"))],
            },
            NewProperty {
                id: "cost".to_owned(),
                name: "Cost".to_owned(),
                kind: "number".to_owned(),
                format: Some("comma".to_owned()),
                prefix: None,
                options: Vec::new(),
            },
            NewProperty {
                id: "note".to_owned(),
                name: String::new(),
                kind: "text".to_owned(),
                format: None,
                prefix: None,
                options: Vec::new(),
            },
            NewProperty {
                id: "key".to_owned(),
                name: "ID".to_owned(),
                kind: "row_number".to_owned(),
                format: None,
                prefix: Some("TASK".to_owned()),
                options: Vec::new(),
            },
        ],
        views: vec![
            NewView { id: "v1".to_owned(), name: "Board".to_owned(), kind: "board".to_owned(), group: None },
            NewView {
                id: "v2".to_owned(),
                name: String::new(),
                kind: "table".to_owned(),
                group: Some("status".to_owned()),
            },
        ],
    };
    let made = be::some!(crate::values::database_update(&database)?, "a database with something has a first edit")?;
    let doc = Doc::new();
    {
        let decoded = Update::decode_v1(&made).wrap_report("the first edit decodes")?;
        doc.transact_mut().apply_update(decoded).wrap_report("and applies")?;
    }
    let title = doc.get_or_insert_text("title");
    let props = doc.get_or_insert_map("props");
    let views = doc.get_or_insert_map("views");
    let txn = doc.transact();
    be::eq!(title.get_string(&txn), "Tasks", "the title stands in the root text")?;

    let entry = |root: &MapRef, id: &str| -> erris::Result<MapRef> {
        match root.get(&txn, id) {
            Some(Out::YMap(map)) => Ok(map),
            other => Err(erris::report!("{id}: no shared map stands under it: {other:?}")),
        }
    };
    let text_of = |map: &MapRef, key: &str| -> Option<String> {
        match map.get(&txn, key) {
            Some(Out::Any(Any::String(text))) => Some(text.to_string()),
            _ => None,
        }
    };
    let mut keys: Vec<String> = Vec::new();
    for (id, kind) in [("status", "status"), ("cost", "number"), ("note", "text"), ("key", "row_number")] {
        let property = entry(&props, id)?;
        be::eq!(text_of(&property, "type").as_deref(), Some(kind), "{id}: its type")?;
        be::sure!(text_of(&property, "name").is_some(), "{id}: a name, even empty")?;
        keys.push(be::some!(text_of(&property, "pos"), "{id}: an order key")?);
    }
    let mut sorted = keys.clone();
    sorted.sort();
    sorted.dedup();
    be::eq!(sorted, keys, "the properties' keys rise in the order given")?;

    let cost = entry(&props, "cost")?;
    be::eq!(text_of(&cost, "format").as_deref(), Some("comma"), "a number keeps its format")?;
    be::sure!(cost.get(&txn, "options").is_none(), "a property with no options has no options map")?;
    be::eq!(text_of(&cost, "prefix"), None, "no prefix where none is given")?;
    let key = entry(&props, "key")?;
    be::eq!(text_of(&key, "prefix").as_deref(), Some("TASK"), "a row number keeps its prefix")?;
    let status = entry(&props, "status")?;
    let options = entry(&status, "options")?;
    let first = entry(&options, "s1")?;
    let second = entry(&options, "s2")?;
    be::eq!(text_of(&first, "color").as_deref(), Some("gray"), "an option's colour")?;
    be::eq!(text_of(&second, "color"), None, "none where none is given")?;
    be::eq!(text_of(&second, "group").as_deref(), Some("done"), "a status option's group")?;
    let (one, two) = (be::some!(text_of(&first, "pos"), "a key")?, be::some!(text_of(&second, "pos"), "a key")?);
    be::sure!(one < two, "the options' keys rise in the order given")?;

    let board = entry(&views, "v1")?;
    let table = entry(&views, "v2")?;
    be::eq!(text_of(&board, "kind").as_deref(), Some("board"), "a view's kind")?;
    be::eq!(text_of(&table, "group").as_deref(), Some("status"), "and its group")?;
    be::eq!(text_of(&board, "group"), None, "none where none is given")?;
    let (one, two) = (be::some!(text_of(&board, "pos"), "a key")?, be::some!(text_of(&table, "pos"), "a key")?);
    be::sure!(one < two, "the views' keys rise in the order given")?;

    let column = entry(&props, "title")?;
    be::eq!(text_of(&column, "name").as_deref(), Some("Task"), "the title column's name")?;
    be::eq!(column.len(&txn), 1, "and nothing beside it: no type, no order key")?;
    drop(txn);
    be::eq!(crate::values::database_update(&NewDatabase::default())?, None, "nothing to write is no edit")?;

    let unnamed = NewDatabase { title: "Plain".to_owned(), ..NewDatabase::default() };
    let made = be::some!(crate::values::database_update(&unnamed)?, "a title is an edit")?;
    let doc = Doc::new();
    {
        let decoded = Update::decode_v1(&made).wrap_report("the first edit decodes")?;
        doc.transact_mut().apply_update(decoded).wrap_report("and applies")?;
    }
    let txn = doc.transact();
    let props = txn.get_map("props");
    be::sure!(props.is_none_or(|props| props.get(&txn, "title").is_none()), "no name writes no title entry")?;
    Ok(())
}
