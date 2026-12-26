//! offidia's databases read for Titus on small documents: each property type and setting under Titus's name, a view's
//! settings, a row's values each of its kind, and what is left out counted. What the whole demo comes to in PostgreSQL
//! is `seed_db_tests`' to tell.

use crate::database::{self, Book, DatabaseOut, Entry, any_of};
use crate::dataset::{Demo, English, parse};
use crate::doc::Reading;
use erris::be;
use erris::prelude::*;
use model::id::PageId;
use serde_json::{Value as Json, json};
use std::collections::{BTreeMap, HashMap};
use yrs::Any;

/// Tasks and people paired by a relation, the tasks related to each other too, and a page showing the tasks with a view
/// of its own.
fn workspace() -> erris::Result<Demo> {
    let tasks = json!({
        "props": [
            { "id": "title", "name": "작업", "type": "title" },
            { "id": "st", "name": "상태", "type": "status",
              "options": [{ "id": "o1", "name": "완료", "color": "green", "group": "done" },
                          { "id": "o2", "name": "x", "color": "default", "group": "todo" }] },
            { "id": "tags", "name": "tags", "type": "multi_select", "options": [{ "id": "t1", "name": "a" }] },
            { "id": "when", "name": "when", "type": "date" },
            { "id": "cost", "name": "예산", "type": "number", "format": "won" },
            { "id": "ok", "name": "ok", "type": "checkbox" },
            { "id": "link", "name": "link", "type": "url" },
            { "id": "file", "name": "file", "type": "files" },
            { "id": "fx", "name": "fx", "type": "formula", "expr": "prop(\"예산\") * 2" },
            { "id": "who", "name": "who", "type": "relation", "db": "people", "pair": "does" },
            { "id": "up", "name": "up", "type": "relation", "db": "tasks", "pair": "down" },
            { "id": "down", "name": "down", "type": "relation", "db": "tasks", "pair": "up" },
            { "id": "btn", "name": "btn", "type": "button" },
            { "id": "no", "name": "no", "type": "unique_id", "prefix": "WEB" }
        ],
        "views": [
            { "id": "v1", "name": "표", "type": "table", "hidden": ["btn", "link"], "widths": { "title": 240 },
              "calc": { "cost": "sum" }, "group": "st", "groupCfg": { "hideEmpty": true },
              "sorts": [{ "prop": "when", "desc": false }, { "prop": "cost", "desc": true }],
              "filters": [{ "prop": "st", "op": "is_not", "value": "o1" },
                          { "group": "or", "items": [{ "prop": "tags", "op": "has", "value": "t1" }] }] },
            { "id": "v2", "name": "", "type": "timeline" },
            { "id": "v4", "name": "", "type": "form",
              "form": { "title": "요청", "desc": "",
                        "fields": [{ "prop": "title", "required": true, "label": "무엇?" },
                                   { "prop": "btn" }, { "prop": "when", "desc": "언제" }] } },
            { "id": "v5", "name": "", "type": "feed", "feed": { "body": false } }
        ],
        "automations": [{}],
        "subitems": { "parent": "up" }
    });
    let people = json!({
        "props": [
            { "id": "title", "name": "이름", "type": "title" },
            { "id": "does", "name": "does", "type": "relation", "db": "tasks", "pair": "who" },
            { "id": "count", "name": "count", "type": "rollup", "rel": "does", "target": "title", "calc": "count" }
        ],
        "views": []
    });
    let shown = json!([
        { "id": "own", "type": "database", "db": "tasks" },
        { "id": "place", "type": "database", "db": "tasks",
          "views": [{ "id": "v3", "name": "mine", "type": "board", "group": "st" }] }
    ]);
    let document = json!({
        "pages": [
            { "id": "top", "title": "top", "blocks": shown },
            { "id": "tasks", "title": "tasks", "parent": "top", "db": tasks },
            { "id": "t1", "title": "one", "parent": "tasks", "props": {
                "st": "o1", "tags": ["t1"], "when": "2026-12-01/2026-12-09", "cost": 0, "ok": true, "link": "",
                "file": [{ "name": "하늘.svg", "src": "asset:pic", "type": "image/svg+xml", "size": 1 },
                         { "name": "far", "src": "https://example.com/a", "type": "text/csv", "size": 1 }],
                "who": ["p1"], "down": ["t2"], "no": 1 } },
            { "id": "t2", "title": "two", "parent": "tasks", "props": {
                "up": ["t1"], "when": "2026-12-10", "ok": false } },
            { "id": "people", "title": "people", "parent": "top", "db": people },
            { "id": "p1", "title": "p1", "parent": "people", "props": { "does": ["t1"] } }
        ]
    });
    parse(&document.to_string())
}

/// The words of `workspace`.
fn english() -> English {
    let words = [
        ("title::작업", "Task"),
        ("상태", "Status"),
        ("완료", "Done"),
        ("예산", "Budget"),
        ("표", "Table"),
        ("v4::요청", "Request"),
        ("무엇?", "What?"),
        ("언제", "When"),
        ("하늘.svg", "haneul.svg"),
        ("prop(\"예산\") * 2", "prop(\"Budget\") * 2"),
    ];
    let t = words.into_iter().map(|(key, word)| (key.to_string(), Some(word.to_string()))).collect();
    English { t, assets: HashMap::new() }
}

/// A Titus id for every page of `demo`.
fn made(demo: &Demo) -> BTreeMap<String, PageId> {
    demo.pages.iter().map(|page| (page.id.clone(), PageId::generate())).collect()
}

/// The page `id` of `demo`.
fn page<'a>(demo: &'a Demo, id: &str) -> erris::Result<&'a crate::dataset::OffidiaPage> {
    let page = demo.pages.iter().find(|page| page.id == id);
    Ok(be::some!(page, "the document carries `{id}`")?)
}

/// The database of the page `id`, read whole.
fn database(demo: &Demo, id: &str, ids: &BTreeMap<String, PageId>) -> erris::Result<DatabaseOut> {
    let (book, english) = (Book::read(demo)?, english());
    let reading = Reading { english: &english, assets: &demo.assets, pages: ids };
    let read = database::database_of(page(demo, id)?, &book, &reading)?;
    Ok(be::some!(read, "`{id}` is a database")?)
}

/// The plain fields of the entry `id`, its order key left out.
fn fields(entries: &[Entry], id: &str) -> erris::Result<BTreeMap<&'static str, Any>> {
    let entry = be::some!(entries.iter().find(|entry| entry.id == id), "an entry stands under `{id}`")?;
    Ok(entry.fields.iter().filter(|(key, _)| *key != "pos").map(|(key, value)| (*key, value.clone())).collect())
}

/// JSON's fields as an entry holds them.
fn wanted(fields: &[(&'static str, Json)]) -> BTreeMap<&'static str, Any> {
    fields.iter().map(|(key, value)| (*key, any_of(value))).collect()
}

/// Every property under Titus's type and names: the title's column a name alone, a currency its grouping, a formula
/// naming properties by id, the pair's first side the relation and the second read backwards, in one database as across
/// two, a rollup's `count` the related rows counted; a type Titus has none for not written.
///
/// Mutations this catches: the title's entry given a type; `won` kept; a formula left naming `Budget`, which a rename
/// breaks; both sides of a pair written as relations, or the first as the mirror; `count` kept, which reads as *show*;
/// the button written.
#[test]
fn every_property_is_written_under_titus_names() -> erris::Result<()> {
    let demo = workspace()?;
    let ids = made(&demo);
    let id_of = |page: &str| ids.get(page).map(ToString::to_string).unwrap_or_default();
    let tasks = database(&demo, "tasks", &ids)?;
    for (id, want) in [
        ("title", vec![("name", json!("Task"))]),
        ("st", vec![("name", json!("Status")), ("type", json!("status"))]),
        ("cost", vec![("name", json!("Budget")), ("type", json!("number")), ("format", json!("comma"))]),
        ("fx", vec![("name", json!("fx")), ("type", json!("formula")), ("expr", json!("prop(\"#cost\") * 2"))]),
        ("who", vec![("name", json!("who")), ("type", json!("relation")), ("target", json!(id_of("people")))]),
        ("up", vec![("name", json!("up")), ("type", json!("relation")), ("target", json!(id_of("tasks")))]),
        (
            "down",
            vec![
                ("name", json!("down")),
                ("type", json!("relation")),
                ("target", json!(id_of("tasks"))),
                ("mirror", json!("up")),
            ],
        ),
        ("no", vec![("name", json!("no")), ("type", json!("row_number")), ("prefix", json!("WEB"))]),
    ] {
        be::eq!(fields(&tasks.props, id)?, wanted(&want), "the property `{id}`")?;
    }
    be::sure!(!tasks.props.iter().any(|entry| entry.id == "btn"), "a button is no property of Titus's")?;
    let status = be::some!(tasks.props.iter().find(|entry| entry.id == "st"), "the status stands")?;
    let (key, options) = be::some!(status.under.first(), "with its options")?;
    be::eq!(*key, "options", "under `options`")?;
    let done = [("name", json!("Done")), ("color", json!("green")), ("group", json!("done"))];
    be::eq!(fields(options, "o1")?, wanted(&done), "a coloured one")?;
    be::eq!(fields(options, "o2")?, wanted(&[("name", json!("x")), ("group", json!("todo"))]), "a plain one")?;

    let people = database(&demo, "people", &ids)?;
    let does = [
        ("name", json!("does")),
        ("type", json!("relation")),
        ("target", json!(id_of("tasks"))),
        ("mirror", json!("who")),
    ];
    be::eq!(fields(&people.props, "does")?, wanted(&does), "the second side, in the other database")?;
    let count = [
        ("name", json!("count")),
        ("type", json!("rollup")),
        ("relation", json!("does")),
        ("of", json!("title")),
        ("calc", json!("count_all")),
    ];
    be::eq!(fields(&people.props, "count")?, wanted(&count), "the rollup")?;
    Ok(())
}

/// A view's settings as the web client reads them, its columns with what is set on them; a view kept by a page's block
/// after the database's own, under its place; a kind Titus does not draw not written, and counted with the rest.
///
/// Mutations this catches: a condition's operator left under `op`; a group read as `and`; an ascending sort written
/// with `desc`; a column of a property not written; a placed view without its `set`; the timeline written, which would
/// read as a table; a kind left out uncounted.
#[test]
fn a_view_is_written_as_the_client_reads_it() -> erris::Result<()> {
    let demo = workspace()?;
    let tasks = database(&demo, "tasks", &made(&demo))?;
    let views: Vec<&str> = tasks.views.iter().map(|view| view.id.as_str()).collect();
    be::eq!(views.as_slice(), ["v1", "v4", "v5", "v3"], "the table, the form, the feed, and the block's board")?;
    let filter = json!({ "op": "and", "items": [
        { "prop": "st", "is": "is_not", "value": "o1" },
        { "op": "or", "items": [{ "prop": "tags", "is": "has", "value": "t1" }] }
    ] });
    let table = [
        ("name", json!("Table")),
        ("kind", json!("table")),
        ("group", json!("st")),
        ("hideEmpty", json!(true)),
        ("filter", filter),
        ("sorts", json!([{ "prop": "when" }, { "prop": "cost", "desc": true }])),
    ];
    be::eq!(fields(&tasks.views, "v1")?, wanted(&table), "the table")?;
    let first = be::some!(tasks.views.first(), "the table stands first")?;
    let (key, cols) = be::some!(first.under.first(), "with its columns")?;
    be::eq!(*key, "cols", "under `cols`")?;
    let set: Vec<&str> = cols.iter().map(|col| col.id.as_str()).collect();
    be::eq!(set.as_slice(), ["title", "cost", "link"], "those with a setting, the button's gone")?;
    be::eq!(fields(cols, "title")?, wanted(&[("width", json!(240))]), "a width")?;
    be::eq!(fields(cols, "cost")?, wanted(&[("calc", json!("sum"))]), "a calculation")?;
    be::eq!(fields(cols, "link")?, wanted(&[("hidden", json!(true))]), "a hidden one")?;
    let board = [("name", json!("mine")), ("kind", json!("board")), ("set", json!("place")), ("group", json!("st"))];
    be::eq!(fields(&tasks.views, "v3")?, wanted(&board), "the block's own")?;

    let left = database::left_out(page(&demo, "tasks")?, &Book::read(&demo)?);
    let left: Vec<(&str, usize)> = left.iter().map(|(what, many)| (what.as_str(), *many)).collect();
    let counted = [("automation", 1), ("button property", 1), ("sub-items", 1), ("timeline view", 1)];
    be::eq!(left.as_slice(), counted, "what is left out is counted")?;
    Ok(())
}

/// A form's words in English and its questions in offidia's order, each its own map under the property it asks, the
/// button's question left out; a feed's hidden text as `noBody`.
///
/// Mutations this catches: the form left out (it would ask its defaults); the questions out of order or kept in one
/// blob; a label or note left in Korean; `required` lost; a question of a property Titus does not write kept; an empty
/// description written; the feed's `body: false` dropped, which shows the pages' text.
#[test]
fn a_form_and_a_feed_are_written_as_the_client_reads_them() -> erris::Result<()> {
    let demo = workspace()?;
    let tasks = database(&demo, "tasks", &made(&demo))?;
    let form = be::some!(tasks.views.iter().find(|view| view.id == "v4"), "the form is written")?;
    be::eq!(fields(&tasks.views, "v4")?, wanted(&[("name", json!("")), ("kind", json!("form"))]), "a form")?;
    let stored = be::some!(form.maps.first(), "with its `form`")?;
    be::eq!(stored.id.as_str(), "form", "under `form`")?;
    be::eq!(
        fields(&form.maps, "form")?,
        wanted(&[("title", json!("Request"))]),
        "its title in English, no empty desc"
    )?;
    let (key, qs) = be::some!(stored.under.first(), "with its questions")?;
    be::eq!(*key, "qs", "under `qs`")?;
    let order: Vec<&str> = qs.iter().map(|question| question.id.as_str()).collect();
    be::eq!(order.as_slice(), ["title", "when"], "in offidia's order, the button's gone")?;
    let first = be::some!(qs.first().and_then(|q| q.fields.first()), "an order key")?;
    let second = be::some!(qs.get(1).and_then(|q| q.fields.first()), "an order key")?;
    let ordered = matches!((&first.1, &second.1), (Any::String(a), Any::String(b)) if a < b);
    be::eq!(ordered, true, "the keys in that order")?;
    be::eq!(fields(qs, "title")?, wanted(&[("label", json!("What?")), ("required", json!(true))]), "the title's")?;
    be::eq!(fields(qs, "when")?, wanted(&[("desc", json!("When"))]), "a note")?;
    let feed = [("name", json!("")), ("kind", json!("feed")), ("noBody", json!(true))];
    be::eq!(fields(&tasks.views, "v5")?, wanted(&feed), "a feed with its text hidden")?;
    Ok(())
}

/// A row's values, each its kind's object: a zero is a number, an unticked box and an empty text no value, a date with
/// its end, a file the upload the run made of it and a link a link without type or size, the second side of a pair and
/// a number the server gives nothing. A row related to a page that was not made, and a file not uploaded, are refused.
///
/// Mutations this catches: zero read as empty; `check: false` written; a range kept as one text; offidia's asset kept
/// as a file's source; a link's type kept, which the server's copy drops with the whole value; the mirrored side
/// written; an unknown related page passed over in silence.
#[test]
fn a_rows_values_are_written_each_of_its_kind() -> erris::Result<()> {
    let demo = workspace()?;
    let mut ids = made(&demo);
    let (book, english) = (Book::read(&demo)?, english());
    let person = be::some!(ids.get("p1"), "the person has an id")?.to_string();
    let asset = "a".repeat(64);
    let row = pages::assets::AssetRow { id: asset.clone(), size: 473, media_type: "image/svg+xml".to_string() };
    let files = HashMap::from([("pic".to_string(), row)]);
    let values = |ids: &BTreeMap<String, PageId>, id: &str, files: &HashMap<String, pages::assets::AssetRow>| {
        let reading = Reading { english: &english, assets: &demo.assets, pages: ids };
        let page = page(&demo, id)?;
        let over = be::some!(book.over(page), "`{id}` is a row")?;
        database::values_of(page, over, &book, &reading, files)
    };
    let first = values(&ids, "t1", &files)?;
    let want = [
        ("st", json!({ "options": ["o1"] })),
        ("tags", json!({ "options": ["t1"] })),
        ("when", json!({ "date": "2026-12-01", "end": "2026-12-09" })),
        ("cost", json!({ "number": 0 })),
        ("ok", json!({ "check": true })),
        (
            "file",
            json!({ "files": [
                { "src": format!("asset:{asset}"), "name": "haneul.svg", "type": "image/svg+xml", "size": 473 },
                { "src": "https://example.com/a", "name": "far" }
            ] }),
        ),
        ("who", json!({ "rows": [person] })),
    ];
    let first: Vec<(&str, Json)> = first.iter().map(|(property, value)| (property.as_str(), value.clone())).collect();
    be::eq!(first.as_slice(), want, "the first row")?;
    let second = values(&ids, "t2", &files)?;
    let second: Vec<&str> = second.iter().map(|(property, _)| property.as_str()).collect();
    be::eq!(second.as_slice(), ["when", "up"], "the second row: a day, and the side that holds the pair")?;
    be::eq!(values(&ids, "p1", &files)?.len(), 0, "the side read backwards holds nothing")?;

    let missing = be::err!(values(&ids, "t1", &HashMap::new()).into_std(), "a file not uploaded is refused")?;
    be::sure!(missing.to_string().contains("did not upload"), "and said: {missing}")?;
    ids.remove("p1");
    let unknown = be::err!(values(&ids, "t1", &files).into_std(), "a related page not made is refused")?;
    be::sure!(unknown.to_string().contains("did not make"), "and said: {unknown}")?;
    Ok(())
}
