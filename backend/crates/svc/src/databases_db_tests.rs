//! `DatabasesService` over a real PostgreSQL, through the same router a browser hits (D-052): a database and its rows
//! made once however often they are asked for, every kind of value read back as it was written, the refusals by name,
//! nothing written into a database's page, the limit at a copy, and the word a database's open page hears when its rows
//! come, go or move. They carry `#[ignore = "database"]` and run under `just test-db -p svc databases`.

use crate::pages_db_tests::{call, code_of, data_of, member, state_on};
use axum::http::StatusCode;
use erris::prelude::*;
use erris::{WrapReport, be};
use model::id::{PageId, UserId};
use model::journal::{EditMeta, Journal};
use serde_json::{Value, json};
use sqlx::PgPool;
use testkit::Database;
use yrs::{Doc, Map, Out, ReadTxn, StateVector, Transact};

const CREATE: &str = "/v1/api/databases/database/create";
const ROWS: &str = "/v1/api/databases/rows";
const CREATE_ROWS: &str = "/v1/api/databases/rows/create";
const SET_VALUES: &str = "/v1/api/databases/row/values/set";

/// A member signed in on the router riding the test database.
struct Signed {
    state: crate::State,
    token: String,
    user: UserId,
}

impl Signed {
    async fn new(pool: &PgPool, name: &str) -> erris::Result<Self> {
        let user = member(pool, name).await?;
        let token = auth::session::issue(pool, user, 1).await?;
        let state = state_on(pool)?;
        Ok(Self { state, token: token.as_str().to_owned(), user })
    }

    /// The `data` of a call that must answer 200.
    async fn ok(&self, path: &str, body: Value) -> erris::Result<Value> {
        let (status, envelope) = call(&self.state, path, Some(&self.token), body).await?;
        be::eq!(status, StatusCode::OK, "{path} answers 200: {envelope}")?;
        data_of(&envelope)
    }

    /// The code of a call that must be refused.
    async fn refused(&self, path: &str, body: Value) -> erris::Result<String> {
        let (_, envelope) = call(&self.state, path, Some(&self.token), body).await?;
        be::sure!(envelope.get("data").is_none(), "{path} refuses: {envelope}")?;
        code_of(&envelope)
    }

    /// A new database under `parent`, with one status property `st` and one view.
    async fn database(&self, parent: Option<PageId>) -> erris::Result<PageId> {
        let id = PageId::generate();
        self.ok(
            CREATE,
            json!({
                "id": id.0, "parent_id": parent.map(|parent| parent.0), "title": "Tasks",
                "properties": [{
                    "id": "st", "name": "Status", "type": "status", "options": [{ "id": "s1", "name": "Todo" }],
                }],
                "views": [{ "id": "v1", "name": "", "kind": "board", "group": "st" }],
            }),
        )
        .await?;
        Ok(id)
    }

    /// New rows of `database`, given only their ids.
    async fn rows(&self, database: PageId, count: usize) -> erris::Result<Vec<PageId>> {
        let ids: Vec<PageId> = (0..count).map(|_| PageId::generate()).collect();
        let rows: Vec<Value> = ids.iter().map(|id| json!({ "id": id.0 })).collect();
        self.ok(CREATE_ROWS, json!({ "database_id": database.0, "rows": rows })).await?;
        Ok(ids)
    }
}

async fn edit_count(pool: &PgPool, page: PageId) -> erris::Result<i64> {
    let held = sqlx::query_scalar("SELECT count(*) FROM edits WHERE page_id = $1").bind(page.0).fetch_one(pool).await?;
    erris::Result::Ok(held)
}

async fn children(pool: &PgPool, parent: PageId) -> erris::Result<i64> {
    let held =
        sqlx::query_scalar("SELECT count(*) FROM pages WHERE parent_id = $1").bind(parent.0).fetch_one(pool).await?;
    erris::Result::Ok(held)
}

async fn exists(pool: &PgPool, page: PageId) -> erris::Result<bool> {
    let held: Option<bool> =
        sqlx::query_scalar("SELECT true FROM pages WHERE id = $1").bind(page.0).fetch_optional(pool).await?;
    erris::Result::Ok(held.is_some())
}

/// The values of every kind, as the wire writes them, by property id in order.
fn every_kind(member: UserId) -> Vec<Value> {
    vec![
        json!({ "property_id": "a-text", "text": "line\nand\ttab" }),
        json!({ "property_id": "b-whole", "number": 5.0 }),
        json!({ "property_id": "c-part", "number": -2.5 }),
        json!({ "property_id": "d-check", "checked": true }),
        json!({ "property_id": "e-options", "options": ["o1", "o-2"] }),
        json!({ "property_id": "f-date", "date": "2026-12-25", "date_end": "2026-12-31T18:00" }),
        json!({ "property_id": "g-people", "people": [member.0] }),
        json!({
            "property_id": "h-rows",
            "rows": ["0c1d2e3f-4a5b-4c6d-8e7f-8091a2b3c4d5", "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d"],
        }),
        json!({
            "property_id": "i-files",
            "files": [
                {
                    "src": format!("asset:{}", "0a".repeat(32)),
                    "name": "plan.pdf",
                    "type": "application/pdf",
                    "size": 3_000_000_000.0,
                },
                { "src": "https://example.com/a.png", "name": "a.png" },
            ],
        }),
    ]
}

/// A database is made once however often it is asked for, marked and holding its properties and views; rows are made
/// once too, and `rows`, `createRows` and `setValues` answer every kind of value exactly as it was written.
///
/// Mutations: the mark not set, a request sent twice making two pages or two first edits, the properties written
/// outside `props`, the title column's name not taken from the wire or written elsewhere than the client's rename puts
/// it (a map under `title` in `props`), a value written in a shape the copy cannot read (the row answers without it),
/// a whole number written as another, a date's end, a member, a related row or a file's type or size dropped, rows sent
/// twice made twice, values answered out of their order, the copy of a row made by `createRows` not filed with its
/// first edit, a row number's prefix not written, the rows' numbers not answered or answered out of the order they
/// were made; a files property refused.
#[tokio::test]
#[ignore = "database"]
async fn a_database_and_its_rows_are_made_once_and_read_back_as_written() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = Signed::new(pool, "db-made").await?;
    let id = PageId::generate();
    let body = json!({
        "id": id.0, "title": "Tasks", "icon": "🧭", "title_name": "Task",
        "properties": [
            {
                "id": "st", "name": "Status", "type": "status",
                "options": [{ "id": "s1", "name": "Todo", "color": "gray" }],
            },
            { "id": "n", "name": "Cost", "type": "number", "format": "comma" },
            { "id": "key", "name": "ID", "type": "row_number", "prefix": "TASK" },
            { "id": "att", "name": "Files", "type": "files" },
        ],
        "views": [{ "id": "v1", "name": "", "kind": "board", "group": "st" }],
    });
    let made = ann.ok(CREATE, body.clone()).await?;
    be::eq!(made.get("database"), Some(&json!(true)), "the page is marked a database")?;
    be::eq!(made.get("title"), Some(&json!("Tasks")), "its title copied for the tree at once")?;
    let again = ann.ok(CREATE, body).await?;
    be::eq!(again.get("id"), made.get("id"), "sent again, the same database answers")?;
    be::eq!(edit_count(pool, id).await?, 1, "with one first edit")?;
    let updates = ann.state.rooms.journal().load(id).await?;
    let state = collab::state_at(id, &updates)?;
    let doc = Doc::new();
    {
        let decoded = <yrs::Update as yrs::updates::decoder::Decode>::decode_v1(&state).wrap_report("decodes")?;
        doc.transact_mut().apply_update(decoded).wrap_report("applies")?;
    }
    let props = doc.get_or_insert_map("props");
    let views = doc.get_or_insert_map("views");
    let txn = doc.transact();
    be::sure!(matches!(props.get(&txn, "st"), Some(Out::YMap(_))), "the property stands in `props`")?;
    be::sure!(matches!(views.get(&txn, "v1"), Some(Out::YMap(_))), "the view in `views`")?;
    let column = match props.get(&txn, "title") {
        Some(Out::YMap(column)) => column,
        other => return Err(erris::report!("no shared map names the title's column: {other:?}")),
    };
    let name = column.get(&txn, "name");
    be::eq!(name, Some(Out::Any(yrs::Any::String("Task".into()))), "the title's column keeps its name")?;
    drop(txn);
    be::eq!(property_key(&ann, id, "key", "prefix").await?.as_deref(), Some("TASK"), "a row number's prefix")?;
    be::eq!(property_key(&ann, id, "n", "prefix").await?, None, "and none where none is given")?;

    let first = PageId::generate();
    let second = PageId::generate();
    let rows = json!({ "database_id": id.0, "rows": [
        { "id": first.0, "title": "One", "icon": "🌱", "values": every_kind(ann.user) },
        { "id": second.0 },
    ]});
    let made = ann.ok(CREATE_ROWS, rows.clone()).await?;
    let want_values: Vec<Value> = every_kind(ann.user);
    let answered = be::some!(made.as_array(), "the rows answer as a list")?;
    let ids: Vec<Value> = answered.iter().map(|row| row.get("id").cloned().unwrap_or_default()).collect();
    be::eq!(ids, vec![json!(first.0), json!(second.0)], "in the order asked")?;
    let one = be::some!(answered.first(), "the first row")?;
    be::eq!(one.get("title"), Some(&json!("One")), "with its title")?;
    be::eq!(one.get("icon"), Some(&json!("🌱")), "its icon")?;
    be::eq!(one.get("values"), Some(&json!(want_values)), "and every value as it was written")?;
    be::eq!(answered.get(1).and_then(|row| row.get("values")), Some(&json!([])), "a row with none holds none")?;
    let given: Vec<Option<&Value>> = answered.iter().map(|row| row.get("number")).collect();
    be::eq!(given, vec![Some(&json!(1)), Some(&json!(2))], "each with its number, in the order made")?;
    let read = ann.ok(ROWS, json!({ "database_id": id.0 })).await?;
    be::eq!(read, made.clone(), "`rows` answers what `createRows` wrote")?;

    let again = ann.ok(CREATE_ROWS, rows).await?;
    be::eq!(again, made, "sent again, the same rows answer as they are")?;
    be::eq!(children(pool, id).await?, 2, "and no row is made twice")?;
    be::eq!(edit_count(pool, first).await?, 1, "nor a first edit")?;

    let set = ann.ok(SET_VALUES, json!({ "id": second.0, "values": every_kind(ann.user) })).await?;
    be::eq!(set.get("values"), Some(&json!(want_values)), "`setValues` answers every value as it was written")?;
    let read = ann.ok(ROWS, json!({ "database_id": id.0, "ids": [second.0] })).await?;
    be::eq!(read.as_array().and_then(|rows| rows.first()), Some(&set), "and `rows` reads it back so")?;
    Ok(())
}

/// An id already used elsewhere, or named twice, is `page_exists`, and a refusal of any row leaves none of the request
/// standing; a request of no row or of 201 is `limit_out_of_range`.
///
/// Mutations: one of the caller's pages that is no database answered as the database asked for, a row of the caller's
/// elsewhere taken as theirs to answer, an id named twice reaching the insert (`internal_error`), the rows before a bad
/// one left standing, the count of rows unchecked.
#[tokio::test]
#[ignore = "database"]
async fn ids_used_elsewhere_are_refused_and_a_refusal_leaves_nothing() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = Signed::new(pool, "db-ids-ann").await?;
    let bob = Signed::new(pool, "db-ids-bob").await?;
    let base = ann.database(None).await?;
    let plain = be::ok!(pages::create(pool, ann.user, None, None).await, "a page of Ann's")?.id;
    let theirs = be::ok!(pages::create(pool, bob.user, None, None).await, "a page of Bob's")?.id;
    let other_base = ann.database(None).await?;
    let elsewhere = be::some!(ann.rows(other_base, 1).await?.first().copied(), "a row of another database")?;

    for (id, what) in [(plain, "a page of the caller's that is no database"), (theirs, "another member's page")] {
        let body = json!({ "id": id.0, "title": "", "properties": [], "views": [] });
        be::eq!(ann.refused(CREATE, body).await?, "page_exists", "{what} is no database to answer")?;
    }
    let cases = [(plain, "a page elsewhere"), (theirs, "another member's page"), (elsewhere, "a row of another")];
    for (id, what) in cases {
        let fresh = PageId::generate();
        let body = json!({ "database_id": base.0, "rows": [{ "id": fresh.0 }, { "id": id.0 }] });
        be::eq!(ann.refused(CREATE_ROWS, body).await?, "page_exists", "{what} is refused")?;
        be::sure!(!exists(pool, fresh).await?, "and the row before it was not made: {what}")?;
    }
    let twice = PageId::generate();
    let body = json!({ "database_id": base.0, "rows": [{ "id": twice.0 }, { "id": twice.0 }] });
    be::eq!(ann.refused(CREATE_ROWS, body).await?, "page_exists", "an id named twice is refused")?;
    let fresh = PageId::generate();
    let body = json!({ "database_id": base.0, "rows": [
        { "id": fresh.0, "title": "fine" },
        { "id": PageId::generate().0, "values": [{ "property_id": "p", "text": "a", "number": 1.0 }] },
    ]});
    be::eq!(ann.refused(CREATE_ROWS, body).await?, "value_invalid", "a bad value in the second row refuses all")?;
    be::sure!(!exists(pool, fresh).await?, "and the first was not made")?;
    be::eq!(children(pool, base).await?, 0, "the database holds no row")?;

    let none = json!({ "database_id": base.0, "rows": [] });
    be::eq!(ann.refused(CREATE_ROWS, none).await?, "limit_out_of_range", "no row is refused")?;
    let many: Vec<Value> = (0..201).map(|_| json!({ "id": PageId::generate().0 })).collect();
    let many = json!({ "database_id": base.0, "rows": many });
    be::eq!(ann.refused(CREATE_ROWS, many).await?, "limit_out_of_range", "201 rows are refused")?;
    let lost = json!({ "database_id": plain.0, "rows": [{ "id": PageId::generate().0 }] });
    be::eq!(ann.refused(CREATE_ROWS, lost).await?, "not_found", "a page that is no database is not found")?;
    Ok(())
}

/// Properties and views that do not fit the stored shape are `database_invalid`, and nothing is made.
///
/// Mutations: an id's form, the title's id, an id given twice, a format beside another type than a number, options
/// beside a type that keeps none, a group on an option that is no status's, a colour the editor lacks, a view grouped
/// by no property given, a name past its limit, the title column's name past it, a prefix beside another type than a
/// row number, past 20 characters, with a blank at its end or holding a control character, each admitted.
#[tokio::test]
#[ignore = "database"]
async fn a_database_that_does_not_fit_the_shape_is_refused_by_name() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = Signed::new(pool, "db-shape").await?;
    let text = |id: &str| json!({ "id": id, "name": "", "type": "text" });
    let long = "x".repeat(201);
    let cases: Vec<(Value, Value, &str)> = vec![
        (json!([text("a b")]), json!([]), "an id that is no id"),
        (json!([text("title")]), json!([]), "the title's id"),
        (json!([text("p"), text("p")]), json!([]), "an id given twice"),
        (json!([{ "id": "p", "name": "", "type": "text", "format": "comma" }]), json!([]), "a text's format"),
        (
            json!([{ "id": "p", "name": "", "type": "text", "options": [{ "id": "o", "name": "" }] }]),
            json!([]),
            "a text's options",
        ),
        (
            json!([{
                "id": "p", "name": "", "type": "select", "options": [{ "id": "o", "name": "", "group": "done" }],
            }]),
            json!([]),
            "a select option's group",
        ),
        (
            json!([{
                "id": "p", "name": "", "type": "select", "options": [{ "id": "o", "name": "", "color": "teal" }],
            }]),
            json!([]),
            "a colour the editor lacks",
        ),
        (json!([text("p")]), json!([{ "id": "v", "name": "", "kind": "board", "group": "q" }]), "a group of nothing"),
        (json!([{ "id": "p", "name": long, "type": "text" }]), json!([]), "a name too long"),
        (json!([{ "id": "p", "name": "", "type": "text", "prefix": "T" }]), json!([]), "a text's prefix"),
        (
            json!([{ "id": "p", "name": "", "type": "row_number", "prefix": "x".repeat(21) }]),
            json!([]),
            "a prefix too long",
        ),
        (json!([{ "id": "p", "name": "", "type": "row_number", "prefix": "T " }]), json!([]), "a prefix's blank"),
        (json!([{ "id": "p", "name": "", "type": "row_number", "prefix": "T\u{7}" }]), json!([]), "a control"),
    ];
    for (properties, views, what) in cases {
        let id = PageId::generate();
        let body = json!({ "id": id.0, "title": "", "properties": properties, "views": views });
        be::eq!(ann.refused(CREATE, body).await?, "database_invalid", "{what} is refused")?;
        be::sure!(!exists(pool, id).await?, "and nothing is made: {what}")?;
    }
    let id = PageId::generate();
    let body = json!({ "id": id.0, "title": "", "title_name": long, "properties": [], "views": [] });
    be::eq!(ann.refused(CREATE, body).await?, "database_invalid", "a title column's name too long is refused")?;
    be::sure!(!exists(pool, id).await?, "and nothing is made for it")?;
    Ok(())
}

/// `setValues` writes only what changes, clears, and refuses by name: a value that does not fit the shape, a page that
/// is no row, a locked row.
///
/// Mutations: an unchanged value written again, an empty text written instead of cleared, any check of a value left
/// out (two kinds, a control character, an option twice, a day that does not exist, an end with no date, the title's
/// id, a property twice, a related row twice, 501 related rows, a file's source, name, type or size, 101 files), a page
/// that is no row written into, the lock unread; a file's name not folded to one line as a title's is.
#[tokio::test]
#[ignore = "database"]
async fn set_values_writes_what_changed_and_refuses_by_name() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = Signed::new(pool, "db-set").await?;
    let base = ann.database(None).await?;
    let row = PageId::generate();
    let body =
        json!({ "database_id": base.0, "rows": [{ "id": row.0, "values": [{ "property_id": "p", "text": "a" }] }] });
    ann.ok(CREATE_ROWS, body).await?;

    let same = ann.ok(SET_VALUES, json!({ "id": row.0, "values": [{ "property_id": "p", "text": "a" }] })).await?;
    be::eq!(same.get("values"), Some(&json!([{ "property_id": "p", "text": "a" }])), "the row answers as it is")?;
    be::eq!(edit_count(pool, row).await?, 1, "and a value already so writes nothing")?;
    let cleared = ann.ok(SET_VALUES, json!({ "id": row.0, "values": [{ "property_id": "p", "text": "" }] })).await?;
    be::eq!(cleared.get("values"), Some(&json!([])), "an empty text clears the value")?;
    be::eq!(edit_count(pool, row).await?, 2, "as one edit")?;
    let nothing = ann.ok(SET_VALUES, json!({ "id": row.0, "values": [{ "property_id": "p" }] })).await?;
    be::eq!(nothing.get("values"), Some(&json!([])), "a value with no field clears too")?;
    be::eq!(edit_count(pool, row).await?, 2, "and clearing what is not there writes nothing")?;

    let past_rows: Vec<uuid::Uuid> = (0..=model::values::ROWS_MAX).map(|_| uuid::Uuid::new_v4()).collect();
    let file = |src: &str, name: &str| json!({ "src": src, "name": name });
    let asset = format!("asset:{}", "0a".repeat(32));
    let past_files: Vec<Value> = (0..=model::values::FILES_MAX).map(|_| file("https://e.com/a", "a")).collect();
    let files = |files: &[Value]| json!([{ "property_id": "p", "files": files }]);
    let bad = [
        (json!([{ "property_id": "p", "text": "a", "number": 1.0 }]), "fields of two kinds"),
        (json!([{ "property_id": "p", "text": "a\u{7}" }]), "a control character"),
        (json!([{ "property_id": "p", "options": ["o", "o"] }]), "an option twice"),
        (json!([{ "property_id": "p", "options": ["o p"] }]), "an option that is no id"),
        (json!([{ "property_id": "p", "date": "2026-02-30" }]), "a day that does not exist"),
        (json!([{ "property_id": "p", "date_end": "2026-02-28" }]), "an end with no date"),
        (json!([{ "property_id": "title", "text": "a" }]), "the title's id"),
        (json!([{ "property_id": "p", "text": "a" }, { "property_id": "p", "text": "b" }]), "a property twice"),
        (json!([{ "property_id": "p", "rows": [row.0, row.0] }]), "a related row twice"),
        (json!([{ "property_id": "p", "rows": past_rows }]), "501 related rows"),
        (files(&[file("data:image/png;base64,AAAA", "a")]), "a `data:` file"),
        (files(&[file("file:///etc/passwd", "a")]), "a `file:` file"),
        (files(&[file("/v1/assets/x", "a")]), "a relative address"),
        (files(&[file(&format!("https://e.com/{}", "a".repeat(1_990)), "a")]), "a long address"),
        (files(&[file(&format!("asset:{}", "A".repeat(64)), "a")]), "an upper-case asset"),
        (files(&[file("https://e.com/a", "")]), "an empty name"),
        (files(&[file("https://e.com/a", "\n")]), "a blank name"),
        (files(&[file("https://e.com/a", &"a".repeat(201))]), "a long name"),
        (files(&[json!({ "src": "https://e.com/a", "name": "a", "type": "image/png" })]), "a link's type"),
        (files(&[json!({ "src": "https://e.com/a", "name": "a", "size": 1.0 })]), "a link's size"),
        (files(&[json!({ "src": asset, "name": "a", "size": 1.5 })]), "a size in parts"),
        (files(&[json!({ "src": asset, "name": "a", "size": -1.0 })]), "a size below 0"),
        (files(&[json!({ "src": asset, "name": "a", "type": "t".repeat(101) })]), "a long type"),
        (files(&past_files), "101 files"),
    ];
    for (values, what) in bad {
        let code = ann.refused(SET_VALUES, json!({ "id": row.0, "values": values })).await?;
        be::eq!(code, "value_invalid", "{what} is refused")?;
    }
    be::eq!(edit_count(pool, row).await?, 2, "and none of them wrote anything")?;
    let folded = json!([{ "property_id": "f", "files": [file("https://e.com/a", "one\r\ntwo")] }]);
    let set = ann.ok(SET_VALUES, json!({ "id": row.0, "values": folded })).await?;
    let want = json!([{ "property_id": "f", "files": [{ "src": "https://e.com/a", "name": "one two" }] }]);
    be::eq!(set.get("values"), Some(&want), "a file's name is one line, a run of breaks one space")?;
    be::eq!(edit_count(pool, row).await?, 3, "as one edit")?;

    let plain = be::ok!(pages::create(pool, ann.user, None, None).await, "a page that is no row")?.id;
    let values = json!([{ "property_id": "p", "text": "a" }]);
    let code = ann.refused(SET_VALUES, json!({ "id": plain.0, "values": values })).await?;
    be::eq!(code, "not_found", "a page that is no row is not found")?;
    let code = ann.refused(SET_VALUES, json!({ "id": PageId::generate().0, "values": values })).await?;
    be::eq!(code, "not_found", "nor is a page that never was")?;

    // The row locked in its document, as a member locks it in the page.
    let lock = Doc::new();
    let page_map = lock.get_or_insert_map("page");
    {
        let mut txn = lock.transact_mut();
        page_map.insert(&mut txn, "locked", true);
    }
    let update = lock.transact().encode_state_as_update_v1(&StateVector::default());
    ann.state.rooms.journal().append(row, ann.user, &update, EditMeta::default()).await?;
    let code = ann.refused(SET_VALUES, json!({ "id": row.0, "values": [{ "property_id": "p", "text": "b" }] })).await?;
    be::eq!(code, "page_locked", "a locked row refuses a change")?;
    be::eq!(edit_count(pool, row).await?, 4, "and writes nothing")?;
    Ok(())
}

/// A database in the trash still answers its rows, as it opens read-only, and refuses every write: rows made in it,
/// values set in one of them. A row in the trash is not among its rows.
///
/// Mutations: `rows` asking that the database stand, a trashed row answered, a write into a trashed database admitted.
#[tokio::test]
#[ignore = "database"]
async fn a_trashed_database_answers_its_rows_and_refuses_writes() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = Signed::new(pool, "db-trash").await?;
    let base = ann.database(None).await?;
    let rows = ann.rows(base, 2).await?;
    let (kept, binned) = (be::some!(rows.first().copied(), "a row")?, be::some!(rows.get(1).copied(), "another")?);
    ann.ok("/v1/api/pages/page/delete", json!({ "id": binned.0 })).await?;
    ann.ok("/v1/api/pages/page/delete", json!({ "id": base.0 })).await?;

    let read = ann.ok(ROWS, json!({ "database_id": base.0 })).await?;
    let ids: Vec<Value> =
        be::some!(read.as_array(), "a list")?.iter().filter_map(|row| row.get("id").cloned()).collect();
    be::eq!(ids, vec![json!(kept.0)], "the rows outside the trash answer, the database in it or not")?;
    let body = json!({ "database_id": base.0, "rows": [{ "id": PageId::generate().0 }] });
    be::eq!(ann.refused(CREATE_ROWS, body).await?, "page_trashed", "no row is made in it")?;
    let body = json!({ "id": kept.0, "values": [{ "property_id": "p", "checked": true }] });
    be::eq!(ann.refused(SET_VALUES, body).await?, "page_trashed", "no value is set in its rows")?;
    Ok(())
}

/// Nothing is written into a database's page: blocks, a template; and a template that is a database fills no page.
///
/// Mutations: the mark unread before blocks are written (they vanish from a page that shows none), the page's mark or
/// the template's unread before a template is written, a template made from a database losing the mark.
#[tokio::test]
#[ignore = "database"]
async fn nothing_is_written_into_a_databases_page() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = Signed::new(pool, "db-blocks").await?;
    let base = ann.database(None).await?;
    let blocks = json!({ "id": base.0, "blocks": [{ "type": "p", "indent": 0, "html": "lost" }] });
    be::eq!(ann.refused("/v1/api/pages/page/blocks/create", blocks).await?, "page_is_database", "blocks are refused")?;
    be::eq!(edit_count(pool, base).await?, 1, "and nothing is written")?;

    let template = ann.ok("/v1/api/pages/template/create", json!({ "title": "Plain" })).await?;
    let template = be::some!(template.get("id").cloned(), "a template")?;
    let into = json!({ "id": base.0, "template_id": template });
    be::eq!(ann.refused("/v1/api/pages/page/content/create", into).await?, "page_is_database", "a template too")?;

    let kept = ann.ok("/v1/api/pages/template/create", json!({ "from": base.0 })).await?;
    be::eq!(kept.get("database"), Some(&json!(true)), "a template made from a database is one")?;
    let page = be::ok!(pages::create(pool, ann.user, None, None).await, "an empty page")?.id;
    let from = json!({ "id": page.0, "template_id": kept.get("id").cloned() });
    be::eq!(ann.refused("/v1/api/pages/page/content/create", from).await?, "page_is_database", "it fills no page")?;
    Ok(())
}

/// A copy of a database is one, its rows copied with it keep their values and the copy of them, and a copy that would
/// stand in a full database is refused.
///
/// Mutations: the mark dropped from a copy or from its rows, a copy's first edit filed without its values' copy (the
/// copied row answering none), the limit unchecked for a copy.
#[tokio::test]
#[ignore = "database"]
async fn a_copy_keeps_the_mark_and_the_values_and_meets_the_limit() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = Signed::new(pool, "db-copy").await?;
    let base = ann.database(None).await?;
    let row = PageId::generate();
    let values = json!([{ "property_id": "n", "number": 3.0 }, { "property_id": "st", "options": ["s1"] }]);
    let body = json!({ "database_id": base.0, "rows": [{ "id": row.0, "title": "One", "values": values }] });
    ann.ok(CREATE_ROWS, body).await?;

    let copy = ann.ok("/v1/api/pages/page/copy/create", json!({ "id": base.0 })).await?;
    be::eq!(copy.get("database"), Some(&json!(true)), "the copy of a database is one")?;
    let copy_id = be::some!(copy.get("id").cloned(), "its id")?;
    let read = ann.ok(ROWS, json!({ "database_id": copy_id })).await?;
    let copied = be::some!(read.as_array().and_then(|rows| rows.first()), "its row: {read}")?;
    be::eq!(copied.get("title"), Some(&json!("One")), "the row copied with it")?;
    be::eq!(copied.get("values"), Some(&values), "with its values, read from the copy kept beside it: {copied}")?;

    let limits = crate::page_copy::CopyLimits { pages: 200, bytes: 67_108_864, rows: 1 };
    let journal = ann.state.rooms.journal();
    let duplicate = crate::page_copy::CopyAs::duplicate(None);
    let top = PageId::generate();
    let refused = crate::page_copy::copy_page_within(pool, journal.as_ref(), ann.user, row, top, duplicate, limits)
        .await
        .into_std();
    let report = be::some!(refused.err(), "a row's copy in a database already full is refused")?;
    let full = matches!(report.unwrap_ref::<pages::Error>(), Some(pages::Error::Full(id)) if *id == base);
    be::sure!(full, "as full: {report}")?;
    be::eq!(children(pool, base).await?, 1, "and nothing is copied")?;
    Ok(())
}

/// A database holding as many rows as one may refuses one more by the name the client words, whether it is made as a
/// row or as a page.
///
/// Mutations: the refusal answered as a failure of the server.
#[tokio::test]
#[ignore = "database"]
async fn a_full_database_refuses_a_row_by_name() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = Signed::new(pool, "db-full").await?;
    let base = ann.database(None).await?;
    let fill = "INSERT INTO pages (id, parent_id, position, title, created_by)
        SELECT gen_random_uuid(), $1, 'd' || lpad(n::text, 4, '0'), '', $2 FROM generate_series(0, $3 - 1) AS n";
    let rows = i32::try_from(pages::databases::ROWS_MAX).wrap_report("the limit fits")?;
    sqlx::query(fill).bind(base.0).bind(ann.user.0).bind(rows).execute(pool).await?;

    let row = json!({ "database_id": base.0, "rows": [{ "id": PageId::generate().0 }] });
    be::eq!(ann.refused(CREATE_ROWS, row).await?, "database_full", "a row")?;
    let page = json!({ "parent_id": base.0 });
    be::eq!(ann.refused("/v1/api/pages/page/create", page).await?, "database_full", "a page made there")?;
    Ok(())
}

/// The rows a session on a database's page hears of next; none when it stays quiet for five seconds.
async fn next_rows(session: &mut collab::Session<journal::PgJournal<s3store::S3Store>>) -> Option<Vec<PageId>> {
    let deadline = std::time::Duration::from_secs(5);
    while let std::result::Result::Ok(Some(event)) = tokio::time::timeout(deadline, session.next()).await {
        if let collab::Event::Rows(rows) = event {
            return Some(rows.to_vec());
        }
    }
    None
}

/// Those who have a database open hear of the rows that come, go or move, whatever brought them: a page made under it,
/// rows made, a database made in it, a row moved to another database (both hear), trashed, restored, copied, its values
/// set.
///
/// Mutations: an operation that tells nobody, the database a row left not told, the database told of a page made
/// elsewhere, the word sent to the row's page instead of the database's.
#[tokio::test]
#[ignore = "database"]
async fn a_database_hears_of_the_rows_that_come_go_and_move() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = Signed::new(pool, "db-told").await?;
    let first = ann.database(None).await?;
    let second = ann.database(None).await?;
    let mut one = ann.state.rooms.join(first, ann.user).await?;
    let mut two = ann.state.rooms.join(second, ann.user).await?;
    let id_of = |page: &Value| -> erris::Result<PageId> {
        let text = be::some!(page.get("id").and_then(Value::as_str), "an id: {page}")?;
        Ok(PageId(uuid::Uuid::parse_str(text)?))
    };

    let made = ann.ok("/v1/api/pages/page/create", json!({ "parent_id": first.0 })).await?;
    let made = id_of(&made)?;
    be::eq!(next_rows(&mut one).await, Some(vec![made]), "a page made in it")?;
    let rows = ann.rows(first, 2).await?;
    be::eq!(next_rows(&mut one).await, Some(rows.clone()), "rows made in it")?;
    let inner = ann.database(Some(first)).await?;
    be::eq!(next_rows(&mut one).await, Some(vec![inner]), "a database made in it")?;

    let row = be::some!(rows.first().copied(), "a row")?;
    ann.ok("/v1/api/pages/page/place/set", json!({ "id": row.0, "parent_id": second.0 })).await?;
    be::eq!(next_rows(&mut one).await, Some(vec![row]), "the database a row left")?;
    be::eq!(next_rows(&mut two).await, Some(vec![row]), "and the one it entered")?;
    ann.ok(SET_VALUES, json!({ "id": row.0, "values": [{ "property_id": "p", "checked": true }] })).await?;
    be::eq!(next_rows(&mut two).await, Some(vec![row]), "its values set")?;
    let copy = ann.ok("/v1/api/pages/page/copy/create", json!({ "id": row.0 })).await?;
    be::eq!(next_rows(&mut two).await, Some(vec![id_of(&copy)?]), "its copy made beside it")?;

    ann.ok("/v1/api/pages/page/delete", json!({ "id": made.0 })).await?;
    be::eq!(next_rows(&mut one).await, Some(vec![made]), "a row trashed")?;
    ann.ok("/v1/api/pages/page/restore", json!({ "id": made.0 })).await?;
    be::eq!(next_rows(&mut one).await, Some(vec![made]), "and restored")?;

    ann.ok("/v1/api/pages/page/create", json!({})).await?;
    be::eq!(next_rows(&mut one).await, None, "a page made elsewhere tells it nothing")?;
    Ok(())
}

/// The ids of the pages right under `parent`, in their order.
async fn ids_under(pool: &PgPool, parent: PageId) -> erris::Result<Vec<PageId>> {
    let held: Vec<uuid::Uuid> = sqlx::query_scalar("SELECT id FROM pages WHERE parent_id = $1 ORDER BY position, id")
        .bind(parent.0)
        .fetch_all(pool)
        .await?;
    erris::Result::Ok(held.into_iter().map(PageId).collect())
}

/// The string the property `prop` of database `id` holds under `key`, read from its document.
async fn property_key(ann: &Signed, id: PageId, prop: &str, key: &str) -> erris::Result<Option<String>> {
    let updates = ann.state.rooms.journal().load(id).await?;
    let state = collab::state_at(id, &updates)?;
    let doc = Doc::new();
    {
        let decoded = <yrs::Update as yrs::updates::decoder::Decode>::decode_v1(&state).wrap_report("decodes")?;
        doc.transact_mut().apply_update(decoded).wrap_report("applies")?;
    }
    let props = doc.get_or_insert_map("props");
    let txn = doc.transact();
    let Some(Out::YMap(property)) = props.get(&txn, prop) else {
        return Err(erris::report!("database {id} holds no property {prop:?}"));
    };
    let held = match property.get(&txn, key) {
        Some(Out::Any(yrs::Any::String(text))) => Some(text.to_string()),
        _ => None,
    };
    erris::Result::Ok(held)
}

/// A copy of a page holding two related databases (D-055): a relation to itself, or to the database copied along,
/// names the copies, in the property's `target` and in the rows' values; a relation to a database left out, and a row
/// in the trash, which no copy is made of, stay named as they were; the other side keeps the relation it reads.
///
/// Mutations: `target` or a value's rows copied as they stood (the copy reads the original's rows), every id
/// re-pointed though no copy is made of it (a row in the trash, a database outside), `mirror` taken for a page's id.
#[tokio::test]
#[ignore = "database"]
async fn a_copy_names_the_copies_of_the_related_pages_copied_with_it() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = Signed::new(pool, "db-relation-copy").await?;
    let folder = be::ok!(pages::create(pool, ann.user, None, None).await, "a page holding both")?.id;
    let tasks = ann.database(Some(folder)).await?;
    let projects = ann.database(Some(folder)).await?;
    let outside = ann.database(None).await?;
    let task_rows = ann.rows(tasks, 2).await?;
    let (Some(&first), Some(&second)) = (task_rows.first(), task_rows.get(1)) else {
        return Err(erris::report!("two rows of tasks"));
    };
    let trashed = be::some!(ann.rows(tasks, 1).await?.first().copied(), "a row to trash")?;
    let project = be::some!(ann.rows(projects, 1).await?.first().copied(), "a project")?;
    let far = be::some!(ann.rows(outside, 1).await?.first().copied(), "a row outside")?;

    // The relations, as the client writes them into the database's document.
    let doc = Doc::new();
    let props = doc.get_or_insert_map("props");
    {
        let mut txn = doc.transact_mut();
        let relations =
            [("self", tasks, None), ("proj", projects, None), ("far", outside, None), ("back", projects, Some("m1"))];
        for (id, target, mirror) in relations {
            let property = props.insert(&mut txn, id, yrs::MapPrelim::default());
            property.insert(&mut txn, "name", id);
            property.insert(&mut txn, "type", "relation");
            property.insert(&mut txn, "pos", "a0");
            property.insert(&mut txn, "target", target.0.to_string());
            if let Some(mirror) = mirror {
                property.insert(&mut txn, "mirror", mirror);
            }
        }
    }
    let update = doc.transact().encode_state_as_update_v1(&StateVector::default());
    ann.state.rooms.journal().append(tasks, ann.user, &update, EditMeta::default()).await?;
    let values = json!([
        { "property_id": "self", "rows": [second.0, trashed.0] },
        { "property_id": "proj", "rows": [project.0] },
        { "property_id": "far", "rows": [far.0] },
    ]);
    ann.ok(SET_VALUES, json!({ "id": first.0, "values": values })).await?;
    be::ok!(pages::trash(pool, trashed, ann.user).await, "a related row goes to the trash")?;

    let copy = ann.ok("/v1/api/pages/page/copy/create", json!({ "id": folder.0 })).await?;
    let copy = PageId(be::some!(copy.get("id").and_then(Value::as_str).and_then(|id| id.parse().ok()), "its id")?);
    let originals = ids_under(pool, folder).await?;
    let copies = ids_under(pool, copy).await?;
    let copy_of =
        |original: PageId| originals.iter().position(|id| *id == original).and_then(|at| copies.get(at)).copied();
    let tasks_copy = be::some!(copy_of(tasks), "tasks copied")?;
    let projects_copy = be::some!(copy_of(projects), "projects copied")?;
    let target = |prop: &'static str| property_key(&ann, tasks_copy, prop, "target");
    be::eq!(target("self").await?, Some(tasks_copy.0.to_string()), "a relation to itself names the copy")?;
    be::eq!(target("proj").await?, Some(projects_copy.0.to_string()), "one to a database copied along, its copy")?;
    be::eq!(target("far").await?, Some(outside.0.to_string()), "one to a database left out, that database")?;
    be::eq!(target("back").await?, Some(projects_copy.0.to_string()), "the other side reads the copy's")?;
    let mirror = property_key(&ann, tasks_copy, "back", "mirror").await?;
    be::eq!(mirror, Some("m1".to_owned()), "and keeps the relation it reads")?;

    let rows = ann.ok(ROWS, json!({ "database_id": tasks_copy.0 })).await?;
    let rows = be::some!(rows.as_array(), "the copy's rows")?;
    be::eq!(rows.len(), 2, "the row in the trash is not copied")?;
    let second_copy = be::some!(rows.get(1).and_then(|row| row.get("id")).cloned(), "the second row's copy")?;
    let project_rows = ann.ok(ROWS, json!({ "database_id": projects_copy.0 })).await?;
    let project_copy = be::some!(project_rows.get(0).and_then(|row| row.get("id")).cloned(), "the project's copy")?;
    let want = json!([
        { "property_id": "far", "rows": [far.0] },
        { "property_id": "proj", "rows": [project_copy] },
        { "property_id": "self", "rows": [second_copy, trashed.0] },
    ]);
    let first_copy = be::some!(rows.first(), "the first row's copy")?;
    be::eq!(first_copy.get("values"), Some(&want), "its values name the copies of what was copied: {first_copy}")?;
    Ok(())
}

const ROW_TEMPLATES: &str = "/v1/api/databases/row-templates";
const CREATE_ROW_TEMPLATE: &str = "/v1/api/databases/row-template/create";
const ROW_FROM_TEMPLATE: &str = "/v1/api/databases/row-template/row/create";

/// The id a page answers with.
fn id_in(page: &Value) -> erris::Result<PageId> {
    let id = page.get("id").and_then(Value::as_str).and_then(|id| id.parse::<uuid::Uuid>().ok());
    erris::Result::Ok(PageId(be::some!(id, "an id in {page}")?))
}

/// The ids `rowTemplates` answers for `database`, in its order.
async fn template_ids(ann: &Signed, database: PageId) -> erris::Result<Vec<PageId>> {
    let listed = ann.ok(ROW_TEMPLATES, json!({ "database_id": database.0 })).await?;
    let listed = be::some!(listed.as_array(), "a list: {listed}")?;
    listed.iter().map(id_in).collect()
}

/// The copy of the values the page's document holds, as the journal filed it; `null` when none.
async fn values_copy(pool: &PgPool, page: PageId) -> erris::Result<Value> {
    let held: Option<String> = sqlx::query_scalar("SELECT \"values\"::text FROM row_values WHERE page_id = $1")
        .bind(page.0)
        .fetch_optional(pool)
        .await?;
    let Some(text) = held else {
        return erris::Result::Ok(Value::Null);
    };
    serde_json::from_str(&text).wrap_report("the copy is JSON")
}

/// Writes `key: value` into the page-wide map of `page`'s document, as the editor does, as one edit by `ann`.
async fn set_page_field(ann: &Signed, page: PageId, key: &str, value: yrs::Any) -> erris::Result<()> {
    let doc = Doc::new();
    let map = doc.get_or_insert_map("page");
    map.insert(&mut doc.transact_mut(), key, value);
    let update = doc.transact().encode_state_as_update_v1(&StateVector::default());
    ann.state.rooms.journal().append(page, ann.user, &update, EditMeta::default()).await?;
    erris::Result::Ok(())
}

/// The string `page`'s document holds under `key` of its page-wide map.
async fn page_field(ann: &Signed, page: PageId, key: &str) -> erris::Result<Option<String>> {
    let updates = ann.state.rooms.journal().load(page).await?;
    let state = collab::state_at(page, &updates)?;
    let doc = Doc::new();
    {
        let decoded = <yrs::Update as yrs::updates::decoder::Decode>::decode_v1(&state).wrap_report("decodes")?;
        doc.transact_mut().apply_update(decoded).wrap_report("applies")?;
    }
    let map = doc.get_or_insert_map("page");
    let txn = doc.transact();
    let held = match map.get(&txn, key) {
        Some(Out::Any(yrs::Any::String(text))) => Some(text.to_string()),
        _ => None,
    };
    erris::Result::Ok(held)
}

/// A row of `database` titled `title` holding `values`, with one page under it.
async fn full_row(ann: &Signed, database: PageId, title: &str, values: &Value) -> erris::Result<(PageId, PageId)> {
    let row = PageId::generate();
    let body = json!({
        "database_id": database.0,
        "rows": [{ "id": row.0, "title": title, "icon": "🐞", "values": values }],
    });
    ann.ok(CREATE_ROWS, body).await?;
    let under = be::ok!(pages::create(&ann.state.pool, ann.user, Some(row), None).await, "a page under the row")?;
    erris::Result::Ok((row, under.id))
}

/// A row template is made empty or from a row, once however often it is asked for, names its database and stands
/// outside it: no number, no row of it, not in the tree nor among the page templates; `rowTemplates` lists those that
/// stand, in the order made, and none while the database is in the trash. A locked database takes none, and a `from`
/// that is no row of the database is refused.
///
/// Mutations: `template_of` not written (the template names no database), the template placed under its database (a
/// row with a number), a request sent twice making two templates, the copy from a row titled anew or losing its values
/// or the pages under it, `templates` or `tree` answering a row template, `rowTemplates` answering a trashed template,
/// another database's or answering them while the database is in the trash, the lock of the database not read, a page
/// of another database taken as a row to copy.
#[tokio::test]
#[ignore = "database"]
async fn a_row_template_is_made_empty_or_from_a_row_and_stands_outside_its_database() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = Signed::new(pool, "row-template-made").await?;
    let tasks = ann.database(None).await?;
    let other = ann.database(None).await?;

    let empty = PageId::generate();
    let body = json!({ "id": empty.0, "database_id": tasks.0, "title": "Bug" });
    let made = ann.ok(CREATE_ROW_TEMPLATE, body.clone()).await?;
    be::eq!(made.get("template"), Some(&json!(true)), "a template: {made}")?;
    be::eq!(made.get("template_of"), Some(&json!(tasks.0)), "naming its database")?;
    be::eq!(made.get("parent_id"), None, "at no parent")?;
    be::eq!(made.get("title"), Some(&json!("Bug")), "titled as asked")?;
    ann.ok(CREATE_ROW_TEMPLATE, body).await?;
    be::eq!(edit_count(pool, empty).await?, 1, "sent again, made once")?;

    let values = json!([{ "property_id": "n", "number": 3.0 }]);
    let (row, _) = full_row(&ann, tasks, "Fix", &values).await?;
    let copied = PageId::generate();
    let made = ann.ok(CREATE_ROW_TEMPLATE, json!({ "id": copied.0, "database_id": tasks.0, "from": row.0 })).await?;
    be::eq!(made.get("title"), Some(&json!("Fix")), "titled as the row")?;
    be::eq!(made.get("icon"), Some(&json!("🐞")), "with its icon")?;
    let held = values_copy(pool, copied).await?;
    be::eq!(held, json!({ "n": { "number": 3.0 } }), "and its values: {held}")?;
    be::eq!(children(pool, copied).await?, 1, "and the page under it")?;
    let numbered: Option<i64> = sqlx::query_scalar("SELECT number FROM row_numbers WHERE page_id = $1")
        .bind(copied.0)
        .fetch_optional(pool)
        .await?;
    be::eq!(numbered, None, "a template has no number")?;

    let in_other = PageId::generate();
    ann.ok(CREATE_ROW_TEMPLATE, json!({ "id": in_other.0, "database_id": other.0 })).await?;
    be::eq!(template_ids(&ann, tasks).await?, vec![empty, copied], "its templates, in the order made")?;
    let rows = ann.ok(ROWS, json!({ "database_id": tasks.0 })).await?;
    be::eq!(rows.as_array().map(Vec::len), Some(1), "no template among the rows: {rows}")?;
    let tree = be::ok!(pages::tree(pool).await, "the tree")?;
    be::sure!(tree.iter().all(|page| page.template_of.is_none()), "nor in the tree")?;
    let page_templates = be::ok!(pages::templates(pool).await, "the page templates")?;
    be::sure!(page_templates.is_empty(), "nor among the page templates: {page_templates:?}")?;

    be::ok!(pages::trash(pool, empty, ann.user).await, "a template trashed")?;
    be::eq!(template_ids(&ann, tasks).await?, vec![copied], "is not listed")?;
    be::ok!(pages::trash(pool, tasks, ann.user).await, "the database trashed")?;
    be::eq!(template_ids(&ann, tasks).await?, vec![], "lists none")?;
    be::ok!(pages::restore(pool, tasks).await, "and restored")?;
    be::ok!(pages::restore(pool, empty).await, "the template restored")?;
    let back = be::ok!(pages::get(pool, empty).await, "the template")?;
    be::eq!((back.template, back.template_of), (true, Some(tasks)), "comes back a template of its database")?;

    let from_other = json!({ "id": PageId::generate().0, "database_id": other.0, "from": row.0 });
    be::eq!(ann.refused(CREATE_ROW_TEMPLATE, from_other).await?, "not_found", "a row of another database")?;
    set_page_field(&ann, tasks, "locked", yrs::Any::Bool(true)).await?;
    let locked = json!({ "id": PageId::generate().0, "database_id": tasks.0 });
    be::eq!(ann.refused(CREATE_ROW_TEMPLATE, locked).await?, "page_locked", "a locked database")?;
    Ok(())
}

/// A row made from a template is a copy of it placed as a row: numbered, untitled, with its icon, its values under the
/// values given and the pages under it; sent again it is one row. A template of another database, one in the trash and
/// a database past its rows are refused, and a refusal makes nothing.
///
/// Mutations: the template's title carried, the values given written under the template's or dropped, the row left
/// unnumbered or numbered as the template, the pages under the template left behind, a call sent again making a
/// second row, any template taken for any database's, a trashed template used, the room of the database not counted.
#[tokio::test]
#[ignore = "database"]
async fn a_row_made_from_a_template_starts_from_it_once() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = Signed::new(pool, "row-from-template").await?;
    let tasks = ann.database(None).await?;
    let other = ann.database(None).await?;
    let values = json!([{ "property_id": "n", "number": 3.0 }, { "property_id": "st", "options": ["s1"] }]);
    let (row, _) = full_row(&ann, tasks, "Fix", &values).await?;
    let template = PageId::generate();
    ann.ok(CREATE_ROW_TEMPLATE, json!({ "id": template.0, "database_id": tasks.0, "from": row.0 })).await?;

    let made = PageId::generate();
    let body = json!({
        "id": made.0, "database_id": tasks.0, "template_id": template.0, "after_id": row.0,
        "values": [{ "property_id": "n", "number": 5.0 }, { "property_id": "t", "text": "given" }],
    });
    let answered = ann.ok(ROW_FROM_TEMPLATE, body.clone()).await?;
    be::eq!(answered.get("title"), Some(&json!("")), "untitled: {answered}")?;
    be::eq!(answered.get("icon"), Some(&json!("🐞")), "with the template's icon")?;
    be::eq!(answered.get("number"), Some(&json!(2)), "numbered as the next row")?;
    let want = json!([
        { "property_id": "n", "number": 5.0 },
        { "property_id": "st", "options": ["s1"] },
        { "property_id": "t", "text": "given" },
    ]);
    be::eq!(answered.get("values"), Some(&want), "the values given over the template's")?;
    be::eq!(children(pool, made).await?, 1, "the page under the template copied under it")?;
    be::eq!(ids_under(pool, tasks).await?, vec![row, made], "standing after the row named")?;
    let again = ann.ok(ROW_FROM_TEMPLATE, body).await?;
    be::eq!(again.get("id"), answered.get("id"), "sent again, the same row")?;
    be::eq!(ids_under(pool, tasks).await?.len(), 2, "made once")?;

    let foreign = json!({ "id": PageId::generate().0, "database_id": other.0, "template_id": template.0 });
    be::eq!(ann.refused(ROW_FROM_TEMPLATE, foreign).await?, "not_found", "a template of another database")?;
    let not_one = json!({ "id": PageId::generate().0, "database_id": tasks.0, "template_id": row.0 });
    be::eq!(ann.refused(ROW_FROM_TEMPLATE, not_one).await?, "not_found", "a row that is no template")?;

    let limits = crate::page_copy::CopyLimits { pages: 200, bytes: 67_108_864, rows: 2 };
    let journal = ann.state.rooms.journal();
    let carry = crate::page_copy::Carry { title: None, keep_lock: false, row: Some(&[]) };
    let copy = crate::page_copy::CopyAs { top: pages::copy::TopAt::Row { database: tasks, after: None }, carry };
    let refused = crate::page_copy::copy_page_within(
        pool,
        journal.as_ref(),
        ann.user,
        template,
        PageId::generate(),
        copy,
        limits,
    )
    .await
    .into_std();
    let report = be::some!(refused.err(), "a database at its room takes no row from a template")?;
    let full = matches!(report.unwrap_ref::<pages::Error>(), Some(pages::Error::Full(id)) if *id == tasks);
    be::sure!(full, "as full: {report}")?;
    be::eq!(ids_under(pool, tasks).await?.len(), 2, "and nothing is made")?;

    be::ok!(pages::trash(pool, template, ann.user).await, "the template trashed")?;
    let trashed = json!({ "id": PageId::generate().0, "database_id": tasks.0, "template_id": template.0 });
    be::eq!(ann.refused(ROW_FROM_TEMPLATE, trashed).await?, "page_trashed", "a template in the trash")?;
    be::eq!(ids_under(pool, tasks).await?.len(), 2, "makes nothing")?;
    Ok(())
}

/// A row template fills an empty row of its database with its text and the values the row has not, never its title;
/// it fills no other page, and neither *Page templates* nor a page made from a template takes it.
///
/// Mutations: the template's title written into the row, a value the row holds written over, the template's values
/// left out of the fill, a row template written into a page of another database, `createFromTemplate` taking a row
/// template.
#[tokio::test]
#[ignore = "database"]
async fn a_row_template_fills_an_empty_row_of_its_database_only() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = Signed::new(pool, "row-template-fill").await?;
    let tasks = ann.database(None).await?;
    let values = json!([{ "property_id": "n", "number": 3.0 }, { "property_id": "st", "options": ["s1"] }]);
    let (row, _) = full_row(&ann, tasks, "Fix", &values).await?;
    let template = PageId::generate();
    ann.ok(CREATE_ROW_TEMPLATE, json!({ "id": template.0, "database_id": tasks.0, "from": row.0 })).await?;

    let empty = PageId::generate();
    let own = json!([{ "property_id": "n", "number": 9.0 }]);
    let body = json!({ "database_id": tasks.0, "rows": [{ "id": empty.0, "title": "Mine", "values": own }] });
    ann.ok(CREATE_ROWS, body).await?;
    let fill = "/v1/api/pages/page/content/create";
    let filled = ann.ok(fill, json!({ "id": empty.0, "template_id": template.0 })).await?;
    be::eq!(filled.get("title"), Some(&json!("Mine")), "the row keeps its title")?;
    let want = json!({ "n": { "number": 9.0 }, "st": { "options": ["s1"] } });
    let held = values_copy(pool, empty).await?;
    be::eq!(held, want, "and its values; the template's fill the rest: {held}")?;

    let elsewhere = be::ok!(pages::create(pool, ann.user, None, None).await, "a page of the tree")?;
    let refused = ann.refused(fill, json!({ "id": elsewhere.id.0, "template_id": template.0 })).await?;
    be::eq!(refused, "not_found", "no page but a row of its database takes it")?;
    let from = json!({ "id": template.0 });
    let refused = ann.refused("/v1/api/pages/template/page/create", from).await?;
    be::eq!(refused, "not_found", "no page is made from it as from a page template")?;
    let listed = ann.ok("/v1/api/pages/templates", json!({})).await?;
    be::eq!(listed, json!([]), "*Page templates* leaves it out")?;
    Ok(())
}

/// A copied database takes its row templates that stand, each naming the copy, its default naming its own copy and a
/// relation to a row of the database naming that row's copy; moved under a page a template is an ordinary page, moved
/// under its database a numbered row; the database purged takes its templates with it.
///
/// Mutations: templates left behind by a copy, a trashed one copied, a copied template naming the original database or
/// numbered as a row, the default copied as it stood, a template's relation left naming the original's row,
/// `template_of` kept by a move under a page, a template moved into its database left unnumbered, the column's
/// `ON DELETE CASCADE` dropped.
#[tokio::test]
#[ignore = "database"]
async fn a_database_copied_moved_or_purged_takes_its_row_templates_along() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = Signed::new(pool, "row-template-copy").await?;
    let tasks = ann.database(None).await?;
    let (target, _) = full_row(&ann, tasks, "Target", &json!([])).await?;
    let (row, _) = full_row(&ann, tasks, "Fix", &json!([{ "property_id": "rel", "rows": [target.0] }])).await?;
    let template = PageId::generate();
    ann.ok(CREATE_ROW_TEMPLATE, json!({ "id": template.0, "database_id": tasks.0, "from": row.0 })).await?;
    let trashed = PageId::generate();
    ann.ok(CREATE_ROW_TEMPLATE, json!({ "id": trashed.0, "database_id": tasks.0 })).await?;
    be::ok!(pages::trash(pool, trashed, ann.user).await, "one template in the trash")?;
    set_page_field(&ann, tasks, "row_template", yrs::Any::from(template.0.to_string())).await?;

    let copy = id_in(&ann.ok("/v1/api/pages/page/copy/create", json!({ "id": tasks.0 })).await?)?;
    let copied = template_ids(&ann, copy).await?;
    be::eq!(copied.len(), 1, "the standing template copied with it: {copied:?}")?;
    let template_copy = be::some!(copied.first().copied(), "the template's copy")?;
    let rows = ann.ok(ROWS, json!({ "database_id": copy.0 })).await?;
    be::eq!(rows.as_array().map(Vec::len), Some(2), "the copy's rows, the template not among them")?;
    let default = page_field(&ann, copy, "row_template").await?;
    be::eq!(default, Some(template_copy.0.to_string()), "its default names its own template")?;
    let target_copy =
        rows.as_array().and_then(|rows| rows.iter().find(|row| row.get("title") == Some(&json!("Target"))));
    let target_copy = be::some!(target_copy.and_then(|row| row.get("id")).cloned(), "the target's copy")?;
    let held = values_copy(pool, template_copy).await?;
    be::eq!(held, json!({ "rel": { "rows": [target_copy] } }), "a relation in it names the row's copy: {held}")?;
    be::eq!(template_ids(&ann, tasks).await?, vec![template], "the original keeps its own")?;

    let folder = be::ok!(pages::create(pool, ann.user, None, None).await, "a page")?.id;
    be::ok!(pages::move_to(pool, template_copy, Some(folder), None).await, "a template moved under a page")?;
    let moved = be::ok!(pages::get(pool, template_copy).await, "the moved template")?;
    be::eq!((moved.template, moved.template_of), (false, None), "is an ordinary page there")?;
    be::ok!(pages::move_to(pool, template, Some(tasks), Some(row)).await, "a template moved into its database")?;
    let rows = ann.ok(ROWS, json!({ "database_id": tasks.0 })).await?;
    let ids: Vec<Option<&Value>> =
        rows.as_array().map(|rows| rows.iter().map(|row| row.get("id")).collect()).unwrap_or_default();
    be::eq!(
        ids,
        vec![Some(&json!(row.0)), Some(&json!(template.0)), Some(&json!(target.0))],
        "a row of it, where asked"
    )?;
    let moved = rows.get(1).and_then(|moved| moved.get("number"));
    be::eq!(moved, Some(&json!(3)), "numbered as the next row")?;

    let bare = ann.database(None).await?;
    let gone = PageId::generate();
    ann.ok(CREATE_ROW_TEMPLATE, json!({ "id": gone.0, "database_id": bare.0 })).await?;
    sqlx::query("DELETE FROM pages WHERE id = $1").bind(bare.0).execute(pool).await?;
    be::eq!(exists(pool, gone).await?, false, "a database purged takes its templates")?;
    Ok(())
}

const PREVIEWS: &str = "/v1/api/databases/rows/previews";
const ASSET: &str = "asset:00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

/// Writes into `page`'s document what `write` puts there, as one edit by `ann`.
async fn write_doc(ann: &Signed, page: PageId, write: impl FnOnce(&Doc)) -> erris::Result<()> {
    let doc = Doc::new();
    write(&doc);
    let update = doc.transact().encode_state_as_update_v1(&StateVector::default());
    ann.state.rooms.journal().append(page, ann.user, &update, EditMeta::default()).await?;
    erris::Result::Ok(())
}

/// A block of `type` at `pos` holding `html`, and `src` when given.
fn put_block(doc: &Doc, id: &str, pos: &str, kind: &str, html: &str, src: Option<&str>) {
    let blocks = doc.get_or_insert_map("blocks");
    let mut txn = doc.transact_mut();
    let block = blocks.insert(&mut txn, id, yrs::MapPrelim::default());
    block.insert(&mut txn, "pos", pos);
    block.insert(&mut txn, "type", kind);
    block.insert(&mut txn, "html", yrs::TextPrelim::new(html));
    if let Some(src) = src {
        block.insert(&mut txn, "src", src);
    }
}

/// The ids a previews answer names, in order.
fn preview_ids(read: &Value) -> Vec<Value> {
    read.as_array().map(|rows| rows.iter().filter_map(|row| row.get("id").cloned()).collect()).unwrap_or_default()
}

/// A gallery's previews (D-062): a row's cover with its position, its first picture, its first texts in order and cut,
/// a blank row's empty text; a foreign id, a row in the trash and an id no page has left out; the order asked; a
/// `data:` picture left out; 0 and 101 ids refused; a page that is no database `not_found`; a database in the trash
/// still answering its rows.
///
/// Mutations: the standing rows not read (a foreign or trashed row answered), the answer out of the order asked, the
/// cover or its position not read, the first picture not the first by order, a `data:` source answered, the texts not
/// joined or not cut, the limit of 100 off by one, a database in the trash refused.
#[tokio::test]
#[ignore = "database"]
async fn a_gallerys_previews_are_read_from_the_rows_documents() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = Signed::new(pool, "db-previews").await?;
    let base = ann.database(None).await?;
    let rows = ann.rows(base, 4).await?;
    let (full, blank) = (be::some!(rows.first().copied(), "a row")?, be::some!(rows.get(1).copied(), "a blank one")?);
    let (pasted, binned) = (be::some!(rows.get(2).copied(), "a third")?, be::some!(rows.get(3).copied(), "a fourth")?);
    let other = ann.database(None).await?;
    let foreign = be::some!(ann.rows(other, 1).await?.first().copied(), "another database's row")?;

    write_doc(&ann, full, |doc| {
        let page = doc.get_or_insert_map("page");
        page.insert(&mut doc.transact_mut(), "cover", ASSET);
        page.insert(&mut doc.transact_mut(), "coverPos", 30);
        put_block(doc, "b2", "a2", "image", "", Some("https://example.com/second.png"));
        put_block(doc, "b1", "a1", "image", "caption", Some(ASSET));
        put_block(doc, "b0", "a0", "h1", "Heading", None);
        put_block(doc, "b3", "a3", "p", "one", None);
        put_block(doc, "b4", "a4", "p", "two", None);
        put_block(doc, "b5", "a5", "p", "three", None);
    })
    .await?;
    let long = "x".repeat(400);
    write_doc(&ann, pasted, |doc| {
        put_block(doc, "b0", "a0", "image", "", Some("data:image/png;base64,AAAA"));
        put_block(doc, "b1", "a1", "p", &long, None);
    })
    .await?;
    ann.ok("/v1/api/pages/page/delete", json!({ "id": binned.0 })).await?;

    let asked = [pasted, foreign, full, binned, PageId::generate(), blank, full];
    let ids: Vec<Value> = asked.iter().map(|id| json!(id.0)).collect();
    let read = ann.ok(PREVIEWS, json!({ "database_id": base.0, "ids": ids })).await?;
    let want = vec![json!(pasted.0), json!(full.0), json!(blank.0)];
    be::eq!(preview_ids(&read), want, "the standing rows of the database, once each, in the order asked: {read}")?;
    be::eq!(
        read.get(1),
        Some(&json!({
            "id": full.0, "cover": ASSET, "cover_pos": 30.0, "image": ASSET,
            "text": "Heading\ncaption\none\ntwo",
        })),
        "the cover, its position, the first picture and the first four texts: {read}"
    )?;
    be::eq!(read.get(0), Some(&json!({ "id": pasted.0, "text": "x".repeat(300) })), "no data: picture, cut: {read}")?;
    be::eq!(read.get(2), Some(&json!({ "id": blank.0, "text": "" })), "a blank row shows nothing: {read}")?;

    let none: Vec<Value> = Vec::new();
    let body = json!({ "database_id": base.0, "ids": none });
    be::eq!(ann.refused(PREVIEWS, body).await?, "limit_out_of_range", "no id is refused")?;
    let many: Vec<Value> = (0..101).map(|_| json!(PageId::generate().0)).collect();
    let body = json!({ "database_id": base.0, "ids": many });
    be::eq!(ann.refused(PREVIEWS, body).await?, "limit_out_of_range", "101 ids are refused")?;
    let hundred: Vec<Value> = (0..100).map(|_| json!(blank.0)).collect();
    let body = json!({ "database_id": base.0, "ids": hundred });
    be::eq!(preview_ids(&ann.ok(PREVIEWS, body).await?), vec![json!(blank.0)], "100 ids are read")?;
    let body = json!({ "database_id": full.0, "ids": [full.0] });
    be::eq!(ann.refused(PREVIEWS, body).await?, "not_found", "a page that is no database")?;

    ann.ok("/v1/api/pages/page/delete", json!({ "id": base.0 })).await?;
    let read = ann.ok(PREVIEWS, json!({ "database_id": base.0, "ids": [blank.0] })).await?;
    be::eq!(preview_ids(&read), vec![json!(blank.0)], "a database in the trash answers its rows")?;
    Ok(())
}
