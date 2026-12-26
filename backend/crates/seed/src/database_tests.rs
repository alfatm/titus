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
            { "id": "until", "name": "until", "type": "date" },
            { "id": "cost", "name": "예산", "type": "number", "format": "won" },
            { "id": "ok", "name": "ok", "type": "checkbox" },
            { "id": "link", "name": "link", "type": "url" },
            { "id": "file", "name": "file", "type": "files" },
            { "id": "fx", "name": "fx", "type": "formula", "expr": "prop(\"예산\") * 2" },
            { "id": "who", "name": "who", "type": "relation", "db": "people", "pair": "does" },
            { "id": "up", "name": "up", "type": "relation", "db": "tasks", "pair": "down" },
            { "id": "down", "name": "down", "type": "relation", "db": "tasks", "pair": "up" },
            { "id": "btn", "name": "btn", "type": "button", "label": "끝", "color": "blue", "action": { "steps": [
                { "id": "s1", "type": "edit", "target": "this", "sets": [
                    { "prop": "st", "value": "o1" }, { "prop": "ok", "value": "toggle" },
                    { "prop": "cost", "value": "+5" }, { "prop": "when", "src": "now" },
                    { "prop": "link", "value": "https://x.test/{{작업}}" },
                    { "prop": "tags", "mode": "add", "value": ["t1"] }] },
                { "id": "s2", "type": "add", "db": "people", "sets": [{ "prop": "title", "value": "for {{작업}}" }] },
                { "id": "s3", "type": "confirm", "text": "정말?", "ok": "네", "cancel": "" },
                { "id": "s4", "type": "open", "target": "made", "from": "s2", "how": "full" },
                { "id": "s5", "type": "icon", "target": "rel", "rel": "up", "icon": "✅" },
                { "id": "s6", "type": "edit", "target": "db", "db": "tasks",
                  "where": [{ "prop": "ok", "op": "checked", "value": "" }], "sets": [] },
                { "id": "s7", "type": "edit", "target": "this", "sets": [{ "prop": "gone", "value": "x" }] },
                { "id": "s8", "type": "edit", "target": "this", "sets": [{ "prop": "fx", "value": "1" }] }] } },
            { "id": "no", "name": "no", "type": "unique_id", "prefix": "WEB" }
        ],
        "views": [
            { "id": "v1", "name": "표", "type": "table", "hidden": ["btn", "link"], "widths": { "title": 240 },
              "calc": { "cost": "sum" }, "group": "st", "groupCfg": { "hideEmpty": true },
              "sorts": [{ "prop": "when", "desc": false }, { "prop": "cost", "desc": true }],
              "filters": [{ "prop": "st", "op": "is_not", "value": "o1" },
                          { "group": "or", "items": [{ "prop": "tags", "op": "has", "value": "t1" }] }] },
            { "id": "v2", "name": "", "type": "timeline", "date": "when",
              "timeline": { "unit": "quarter", "end": "until", "table": false, "cols": ["cost", "btn", "title"] } },
            { "id": "v4", "name": "", "type": "timeline", "date": "when",
              "timeline": { "unit": "month", "end": "when" } },
            { "id": "v5", "name": "", "type": "chart" },
            { "id": "v6", "name": "", "type": "chart",
              "chart": { "kind": "donut", "x": "st", "xUnit": "month", "byGroup": true, "y": "cost", "agg": "avg",
                         "group": "tags", "sort": "value_desc", "omitEmpty": true, "legend": false, "values": true,
                         "grid": false, "palette": "chart", "height": "large" } },
            { "id": "v7", "name": "", "type": "chart",
              "chart": { "kind": "bar", "x": "when", "xUnit": "week", "y": "count", "agg": "sum", "group": "when",
                         "sort": "default", "palette": "auto", "height": "medium", "legend": true } },
            { "id": "v8", "name": "", "type": "chart",
              "chart": { "kind": "pie", "x": "btn", "y": "gone", "group": "tags" } },
            { "id": "v9", "name": "", "type": "form",
              "form": { "title": "요청", "desc": "",
                        "fields": [{ "prop": "title", "required": true, "label": "무엇?" },
                                   { "prop": "btn" }, { "prop": "when", "desc": "언제" }] } },
            { "id": "v10", "name": "", "type": "feed", "feed": { "body": false } }
        ],
        "automations": [{}],
        "subitems": { "parent": "up" }
    });
    let people = json!({
        "props": [
            { "id": "title", "name": "이름", "type": "title" },
            { "id": "does", "name": "does", "type": "relation", "db": "tasks", "pair": "who" },
            { "id": "count", "name": "count", "type": "rollup", "rel": "does", "target": "title", "calc": "count" },
            { "id": "fee", "name": "fee", "type": "number", "format": "dollar" }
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
        ("v9::요청", "Request"),
        ("무엇?", "What?"),
        ("언제", "When"),
        ("끝나면", "When done"),
        ("자세히", "Details"),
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

/// Every property under Titus's type and names: the title's column a name alone, a currency its code, a formula
/// naming properties by id, the pair's first side the relation and the second read backwards, in one database as across
/// two, a rollup's `count` the related rows counted; a type Titus has none for not written.
///
/// Mutations this catches: the title's entry given a type; `won` kept or written as a grouping, `dollar` likewise; a
/// formula left naming `Budget`, which a rename breaks; both sides of a pair written as relations, or the first as the
/// mirror; `count` kept, which reads as *show*.
#[test]
fn every_property_is_written_under_titus_names() -> erris::Result<()> {
    let demo = workspace()?;
    let ids = made(&demo);
    let id_of = |page: &str| ids.get(page).map(ToString::to_string).unwrap_or_default();
    let tasks = database(&demo, "tasks", &ids)?;
    for (id, want) in [
        ("title", vec![("name", json!("Task"))]),
        ("st", vec![("name", json!("Status")), ("type", json!("status"))]),
        ("cost", vec![("name", json!("Budget")), ("type", json!("number")), ("format", json!("krw"))]),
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
    let fee = [("name", json!("fee")), ("type", json!("number")), ("format", json!("usd"))];
    be::eq!(fields(&people.props, "fee")?, wanted(&fee), "dollars by their code")?;
    Ok(())
}

/// A view's settings as the web client reads them, its columns with what is set on them; a view kept by a page's block
/// after the database's own, under its place; a timeline with its scale, its end, its table at the left and the columns
/// there; a chart with its map of settings; a kind Titus does not draw not written, and counted with the rest.
///
/// Mutations this catches: a condition's operator left under `op`; a group read as `and`; an ascending sort written
/// with `desc`; a column of a property not written; a placed view without its `set`; a timeline left out, its month
/// written as a key, its end kept when it is its date or no date property, its table at the left kept when dropped, a
/// column put there for the title or a property Titus has none for; a chart left out; a kind left out uncounted.
#[test]
fn a_view_is_written_as_the_client_reads_it() -> erris::Result<()> {
    let demo = workspace()?;
    let tasks = database(&demo, "tasks", &made(&demo))?;
    let views: Vec<&str> = tasks.views.iter().map(|view| view.id.as_str()).collect();
    let kept = ["v1", "v2", "v4", "v5", "v6", "v7", "v8", "v9", "v10", "v3"];
    be::eq!(views.as_slice(), kept, "the timelines and charts, the form, the feed, the block's board")?;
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
    be::eq!(set.as_slice(), ["title", "cost", "link", "btn"], "those with a setting")?;
    be::eq!(fields(cols, "title")?, wanted(&[("width", json!(240))]), "a width")?;
    be::eq!(fields(cols, "cost")?, wanted(&[("calc", json!("sum"))]), "a calculation")?;
    be::eq!(fields(cols, "link")?, wanted(&[("hidden", json!(true))]), "a hidden one")?;
    let board = [("name", json!("mine")), ("kind", json!("board")), ("set", json!("place")), ("group", json!("st"))];
    be::eq!(fields(&tasks.views, "v3")?, wanted(&board), "the block's own")?;
    let timeline = [
        ("name", json!("")),
        ("kind", json!("timeline")),
        ("date", json!("when")),
        ("scale", json!("quarter")),
        ("dateEnd", json!("until")),
        ("noSide", json!(true)),
    ];
    be::eq!(fields(&tasks.views, "v2")?, wanted(&timeline), "a timeline's settings")?;
    let second = be::some!(tasks.views.iter().find(|view| view.id == "v2"), "the timeline stands")?;
    let (_key, cols) = be::some!(second.under.first(), "with its columns")?;
    let side: Vec<&str> = cols.iter().map(|col| col.id.as_str()).collect();
    be::eq!(side.as_slice(), ["cost", "btn"], "the table at the left beside the title")?;
    be::eq!(fields(cols, "cost")?, wanted(&[("side", json!(true))]), "a column there")?;
    let plain = [("name", json!("")), ("kind", json!("timeline")), ("date", json!("when"))];
    be::eq!(fields(&tasks.views, "v4")?, wanted(&plain), "a month, an end that is its date: none written")?;

    let left = database::left_out(page(&demo, "tasks")?, &Book::read(&demo)?);
    let left: Vec<(&str, usize)> = left.iter().map(|(what, many)| (what.as_str(), *many)).collect();
    let counted = [("automation", 1), ("button step", 3), ("sub-items", 1)];
    be::eq!(left.as_slice(), counted, "what is left out is counted")?;
    Ok(())
}

/// A chart's settings in a map of their own, as the web client makes it with the view: offidia's words under ours, each
/// only when it is not the default, a property only when it stands, the series neither the axis nor on a donut.
///
/// Mutations this catches: the settings written as the view's own fields or as one JSON value (the client reads a map,
/// and two members' settings would not merge); no map for a chart without settings; a default written
/// (`month`, `count`, `sum`, `default`, `auto`, `medium`, a shown legend); `legend: false` not turned into
/// `noLegend`; `group` not written as `series`, or kept on a donut or when it is the axis; a kind no chart draws, a
/// button or a property gone written.
#[test]
fn a_chart_is_written_with_its_settings() -> erris::Result<()> {
    let demo = workspace()?;
    let tasks = database(&demo, "tasks", &made(&demo))?;
    let chart = |id: &str| -> erris::Result<BTreeMap<&'static str, Any>> {
        let view = be::some!(tasks.views.iter().find(|view| view.id == id), "the chart `{id}` stands")?;
        be::eq!(view.under.len(), 0, "no columns")?;
        be::eq!(view.maps.len(), 1, "one map of settings")?;
        let settings = be::some!(view.maps.first(), "the settings")?;
        be::eq!(settings.id.as_str(), "chart", "under `chart`")?;
        Ok(settings.fields.iter().map(|(key, value)| (*key, value.clone())).collect())
    };
    be::eq!(fields(&tasks.views, "v5")?, wanted(&[("name", json!("")), ("kind", json!("chart"))]), "a chart")?;
    be::eq!(chart("v5")?, wanted(&[]), "with an empty map")?;
    let donut = [
        ("kind", json!("donut")),
        ("x", json!("st")),
        ("byGroup", json!(true)),
        ("y", json!("cost")),
        ("agg", json!("avg")),
        ("sort", json!("value_desc")),
        ("omitEmpty", json!(true)),
        ("noLegend", json!(true)),
        ("noGrid", json!(true)),
        ("palette", json!("chart")),
        ("height", json!("large")),
    ];
    be::eq!(chart("v6")?, wanted(&donut), "a donut's settings, split by nothing")?;
    be::eq!(chart("v7")?, wanted(&[("x", json!("when")), ("unit", json!("week"))]), "defaults left out")?;
    be::eq!(chart("v8")?, wanted(&[("series", json!("tags"))]), "a kind, a button and a property gone left out")?;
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
    let form = be::some!(tasks.views.iter().find(|view| view.id == "v9"), "the form is written")?;
    be::eq!(fields(&tasks.views, "v9")?, wanted(&[("name", json!("")), ("kind", json!("form"))]), "a form")?;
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
    be::eq!(fields(&tasks.views, "v10")?, wanted(&feed), "a feed with its text hidden")?;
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

/// A button's label and colour, and its steps in Titus's words, each in its order with its sets in a map by property:
/// an option, a checkbox flipped, a number moved, *Now*, a text naming the pressed row's title by id, a list added to;
/// a row added in another database, written by its Titus page; a question; the row a step made opened as a page; an
/// icon set on related rows. A step chosen by offidia's conditions, naming a property gone, or setting a formula is
/// left out (and counted, as `a_view_is_written_as_the_client_reads_it` shows).
///
/// Mutations this catches: no map of steps (the client could add none); a step's sets written as one value (two
/// members' sets would not merge) or under offidia's words (`value`, `toggle`, `+5`, `src`); `{{작업}}` kept by name,
/// which a rename breaks; another database written by offidia's id; `confirm` kept; `full` not written as a page; a
/// step Titus cannot carry written.
#[test]
fn a_button_is_written_with_its_steps() -> erris::Result<()> {
    let demo = workspace()?;
    let ids = made(&demo);
    let people = ids.get("people").map(ToString::to_string).unwrap_or_default();
    let tasks = database(&demo, "tasks", &ids)?;
    let button = [("name", json!("btn")), ("type", json!("button")), ("label", json!("끝")), ("color", json!("blue"))];
    be::eq!(fields(&tasks.props, "btn")?, wanted(&button), "the button")?;
    let entry = be::some!(tasks.props.iter().find(|entry| entry.id == "btn"), "the button stands")?;
    let (key, steps) = be::some!(entry.under.first(), "with its steps")?;
    be::eq!(*key, "steps", "under `steps`")?;
    let order: Vec<&str> = steps.iter().map(|step| step.id.as_str()).collect();
    be::eq!(order.as_slice(), ["s1", "s2", "s3", "s4", "s5"], "the steps Titus carries, in their order")?;
    let sets = |id: &str| -> erris::Result<BTreeMap<String, Any>> {
        let step = be::some!(steps.iter().find(|step| step.id == id), "the step `{id}`")?;
        let sets = be::some!(step.sets.as_ref(), "with its sets")?;
        Ok(sets.iter().map(|(prop, to)| (prop.clone(), to.clone())).collect())
    };
    let wanted_sets = |sets: &[(&str, Json)]| -> BTreeMap<String, Any> {
        sets.iter().map(|(prop, to)| ((*prop).to_string(), any_of(to))).collect()
    };
    be::eq!(fields(steps, "s1")?, wanted(&[("kind", json!("edit")), ("target", json!("this"))]), "an edit")?;
    let first = [
        ("st", json!({ "value": { "options": ["o1"] } })),
        ("ok", json!({ "flip": true })),
        ("cost", json!({ "plus": 5.0 })),
        ("when", json!({ "now": true })),
        ("link", json!({ "value": { "text": "https://x.test/{{#title}}" } })),
        ("tags", json!({ "value": { "options": ["t1"] }, "mode": "add" })),
    ];
    be::eq!(sets("s1")?, wanted_sets(&first), "its sets")?;
    be::eq!(fields(steps, "s2")?, wanted(&[("kind", json!("add")), ("db", json!(people))]), "a row added there")?;
    be::eq!(sets("s2")?, wanted_sets(&[("title", json!({ "value": { "text": "for {{#title}}" } }))]), "its title")?;
    let ask = [("kind", json!("ask")), ("text", json!("정말?")), ("ok", json!("네"))];
    be::eq!(fields(steps, "s3")?, wanted(&ask), "a question")?;
    let open = [("kind", json!("open")), ("target", json!("made")), ("from", json!("s2")), ("how", json!("page"))];
    be::eq!(fields(steps, "s4")?, wanted(&open), "the row made, opened as a page")?;
    let icon = [("kind", json!("icon")), ("target", json!("rel")), ("rel", json!("up")), ("icon", json!("✅"))];
    be::eq!(fields(steps, "s5")?, wanted(&icon), "an icon on related rows")?;
    let plain: Vec<bool> = steps
        .iter()
        .filter(|step| ["s3", "s4", "s5"].contains(&step.id.as_str()))
        .map(|step| step.sets.is_none())
        .collect();
    be::eq!(plain.as_slice(), [true, true, true], "no sets beside a question, an open or an icon")?;
    Ok(())
}

/// A plan whose rows nest and wait for one another, the relation saying a row's parent standing after its other side;
/// its automations, the layout of its rows' pages and views grouped in two levels; and a second database whose
/// dependencies name the relations its sub-items stand over.
fn plan() -> erris::Result<Demo> {
    let plan = json!({
        "props": [
            { "id": "title", "name": "title", "type": "title" },
            { "id": "st", "name": "st", "type": "status",
              "options": [{ "id": "todo", "name": "todo", "group": "todo" },
                          { "id": "done", "name": "done", "group": "done" }] },
            { "id": "pri", "name": "pri", "type": "select", "options": [{ "id": "hi", "name": "hi" }] },
            { "id": "tags", "name": "tags", "type": "multi_select", "options": [{ "id": "t1", "name": "t1" }] },
            { "id": "when", "name": "when", "type": "date" },
            { "id": "num", "name": "num", "type": "number" },
            { "id": "ok", "name": "ok", "type": "checkbox" },
            { "id": "note", "name": "note", "type": "text" },
            { "id": "fx", "name": "fx", "type": "formula", "expr": "1" },
            { "id": "odd", "name": "odd", "type": "sparkle" },
            { "id": "down", "name": "down", "type": "relation", "db": "plan", "pair": "up" },
            { "id": "up", "name": "up", "type": "relation", "db": "plan", "pair": "down" },
            { "id": "before", "name": "before", "type": "relation", "db": "plan", "pair": "after" },
            { "id": "after", "name": "after", "type": "relation", "db": "plan", "pair": "before" }
        ],
        "views": [
            { "id": "v1", "name": "", "type": "table", "sub": "flat", "subOpen": ["r1", "r2"], "group": "when",
              "subGroup": "st",
              "subGroupCfg": { "by": "group", "sort": "desc", "hidden": ["g:done"], "collapsed": ["g:todo"],
                               "hideEmpty": true } },
            { "id": "v2", "name": "", "type": "board", "group": "num",
              "groupCfg": { "step": 10, "sort": "asc", "hidden": ["", "20"], "collapsed": ["10"] } },
            { "id": "v3", "name": "", "type": "board", "group": "when", "groupCfg": { "by": "month" } },
            { "id": "v4", "name": "", "type": "board", "group": "num", "groupCfg": { "step": 5 }, "subGroup": "num" },
            { "id": "v5", "name": "", "type": "timeline", "date": "when", "timeline": { "deps": false } },
            { "id": "v6", "name": "", "type": "list", "group": "note", "groupCfg": { "by": "alpha" }, "sub": "nested" }
        ],
        "subitems": { "parent": "up", "children": "down" },
        "deps": { "blockedBy": "before", "blocking": "after", "shift": "gap", "weekends": true, "date": "when" },
        "automations": [
            { "id": "a1", "name": "끝나면", "trigger": { "type": "edit", "prop": "st", "to": "done" },
              "actions": [{ "prop": "num", "value": 100 }, { "prop": "ok", "value": true },
                          { "prop": "fx", "value": 1 },
                          { "prop": "gone", "value": 1 }, { "prop": "pri", "value": "nope" }] },
            { "id": "a2", "name": "", "off": true, "trigger": { "type": "add" },
              "actions": [{ "prop": "pri", "value": "hi" }, { "prop": "tags", "value": ["t1"] },
                          { "prop": "when", "now": true }, { "prop": "note", "value": "새" },
                          { "prop": "ok", "value": false }, { "prop": "num", "clear": true }] },
            { "id": "a3", "name": "", "trigger": { "type": "edit", "prop": "ok", "to": false }, "actions": [] },
            { "id": "a4", "name": "", "trigger": { "type": "edit", "prop": "note", "to": "x" }, "actions": [] },
            { "id": "a5", "name": "", "trigger": { "type": "edit", "prop": "down" }, "actions": [] },
            { "id": "a6", "name": "", "trigger": { "type": "edit", "prop": "fx" }, "actions": [] }
        ],
        "layout": {
            "pin": ["st", "when", "odd"], "pinLabels": false,
            "hide": { "note": "empty", "num": "always", "ok": "sometimes", "odd": "always" },
            "main": ["num", "note", "st"],
            "sections": [{ "id": "g1", "name": "자세히", "props": ["ok", "tags"] },
                         { "id": "bad~", "name": "", "props": ["when", "pri"] }],
            "panel": true, "icons": false, "fullWidth": true
        }
    });
    let loose = json!({
        "props": [
            { "id": "title", "name": "title", "type": "title" },
            { "id": "a", "name": "a", "type": "relation", "db": "loose", "pair": "b" },
            { "id": "b", "name": "b", "type": "relation", "db": "loose", "pair": "a" }
        ],
        "views": [{ "id": "w1", "name": "", "type": "timeline", "timeline": { "deps": false } }],
        "subitems": { "parent": "a", "children": "b" },
        "deps": { "blockedBy": "b", "blocking": "a" }
    });
    let document = json!({
        "pages": [
            { "id": "top", "title": "top" },
            { "id": "plan", "title": "plan", "parent": "top", "db": plan },
            { "id": "r1", "title": "one", "parent": "plan",
              "props": { "up": ["r2"], "down": ["r3"], "before": ["r2"], "after": ["r3"] } },
            { "id": "r2", "title": "two", "parent": "plan" },
            { "id": "r3", "title": "three", "parent": "plan" },
            { "id": "loose", "title": "loose", "parent": "top", "db": loose }
        ]
    });
    parse(&document.to_string())
}

/// The order keys of one list, as the seed draws them: the first `n`.
fn keys(n: usize) -> erris::Result<Vec<String>> {
    let mut drawn: Vec<String> = Vec::with_capacity(n);
    for _ in 0..n {
        drawn.push(model::position::key_between(drawn.last().map(String::as_str), None)?);
    }
    Ok(drawn)
}

/// The relation saying a row's parent carries the role and holds the values though it stands second in its pair; the
/// relation saying what a row waits for carries `blocked_by` with offidia's settings in Titus's words; a view shows its
/// sub-items as offidia's does and a timeline hides its arrows; dependencies over the pair the sub-items stand over are
/// left out and counted, their view's arrows with them.
///
/// Mutations this catches: the first side of the pair kept as ever, so the role lands on the side read backwards (the
/// client never reads it as acting) and a row's parent is not written; the role left out or put on the other side;
/// `gap` written as `overlap`, weekends or the date dropped; `sub` dropped or `nested` written; `noDeps` dropped or
/// written where no dependencies stand; one relation given both roles.
#[test]
fn sub_items_and_dependencies_carry_their_roles() -> erris::Result<()> {
    let demo = plan()?;
    let ids = made(&demo);
    let id_of = |page: &str| ids.get(page).map(ToString::to_string).unwrap_or_default();
    let tasks = database(&demo, "plan", &ids)?;
    let relation = |extra: &[(&'static str, Json)]| {
        let mut fields = vec![("type", json!("relation")), ("target", json!(id_of("plan")))];
        fields.extend(extra.iter().cloned());
        fields
    };
    for (id, want) in [
        ("up", relation(&[("name", json!("up")), ("role", json!("parent"))])),
        ("down", relation(&[("name", json!("down")), ("mirror", json!("up"))])),
        (
            "before",
            relation(&[
                ("name", json!("before")),
                ("role", json!("blocked_by")),
                ("shift", json!("gap")),
                ("weekends", json!(true)),
                ("dates", json!("when")),
            ]),
        ),
        ("after", relation(&[("name", json!("after")), ("mirror", json!("before"))])),
    ] {
        be::eq!(fields(&tasks.props, id)?, wanted(&want), "the relation `{id}`")?;
    }
    let sub = fields(&tasks.views, "v1")?;
    be::eq!(sub.get("sub"), Some(&Any::from("flat")), "a view showing every row flat")?;
    be::eq!(fields(&tasks.views, "v6")?.get("sub"), None, "nested, the default, written as none")?;
    be::eq!(fields(&tasks.views, "v5")?.get("noDeps"), Some(&Any::from(true)), "a timeline's arrows hidden")?;

    let (book, english) = (Book::read(&demo)?, english());
    let reading = Reading { english: &english, assets: &demo.assets, pages: &ids };
    let row = page(&demo, "r1")?;
    let over = be::some!(book.over(row), "the row stands in the plan")?;
    let values = database::values_of(row, over, &book, &reading, &HashMap::new())?;
    let written: Vec<&str> = values.iter().map(|(prop, _value)| prop.as_str()).collect();
    be::eq!(written.as_slice(), ["up", "before"], "the sides carrying a role hold the values")?;

    let loose = database(&demo, "loose", &ids)?;
    let a = fields(&loose.props, "a")?;
    be::eq!(a.get("role"), Some(&Any::from("parent")), "the sub-items stand")?;
    let b = fields(&loose.props, "b")?;
    be::eq!((b.get("role"), b.get("mirror")), (None, Some(&Any::from("a"))), "the same pair waits for nothing")?;
    be::eq!(fields(&loose.views, "w1")?.get("noDeps"), None, "no arrows to hide")?;
    let left = database::left_out(page(&demo, "loose")?, &book);
    let left: Vec<(&str, usize)> = left.iter().map(|(what, many)| (what.as_str(), *many)).collect();
    be::eq!(left.as_slice(), [("dependencies", 1)], "dependencies over the parent's pair counted")?;
    Ok(())
}

/// Automations in the database's own map, each with its *when* and its sets by property in Titus's words, those Titus
/// cannot carry left out and counted, as are the sets it cannot write.
///
/// Mutations this catches: the map not written, or the automations put elsewhere; the name left in Korean; a change
/// written as a row added or the value changed to dropped; a tick changed to written as a string; *off* dropped; a
/// set written in offidia's words (a bare option id, `now`, `false` for a box) or as a Yjs map; a set into a formula,
/// a property gone or an option gone written; a *when* naming a text's value, the other side of a relation or a
/// worked-out property written, which would sit at fault; what is left out not counted.
#[test]
fn automations_are_written_in_titus_words() -> erris::Result<()> {
    let demo = plan()?;
    let tasks = database(&demo, "plan", &made(&demo))?;
    let order: Vec<&str> = tasks.automations.iter().map(|entry| entry.id.as_str()).collect();
    be::eq!(order.as_slice(), ["a1", "a2", "a3"], "those Titus carries, in order")?;
    let first = [("name", json!("When done")), ("on", json!("edit")), ("prop", json!("st")), ("to", json!("done"))];
    be::eq!(fields(&tasks.automations, "a1")?, wanted(&first), "a change to a status's option")?;
    be::eq!(fields(&tasks.automations, "a2")?, wanted(&[("name", json!("")), ("off", json!(true))]), "a row added")?;
    let third = [("name", json!("")), ("on", json!("edit")), ("prop", json!("ok")), ("to", json!(false))];
    be::eq!(fields(&tasks.automations, "a3")?, wanted(&third), "a box unticked")?;
    let sets = |id: &str| -> erris::Result<BTreeMap<String, Any>> {
        let entry = be::some!(tasks.automations.iter().find(|entry| entry.id == id), "the automation `{id}`")?;
        let sets = be::some!(entry.sets.as_ref(), "with its map of sets")?;
        Ok(sets.iter().map(|(prop, to)| (prop.clone(), to.clone())).collect())
    };
    let wanted_sets = |sets: &[(&str, Json)]| -> BTreeMap<String, Any> {
        sets.iter().map(|(prop, to)| ((*prop).to_string(), any_of(to))).collect()
    };
    let done = [("num", json!({ "value": { "number": 100 } })), ("ok", json!({ "value": { "check": true } }))];
    be::eq!(sets("a1")?, wanted_sets(&done), "what Titus can write of it")?;
    let added = [
        ("pri", json!({ "value": { "options": ["hi"] } })),
        ("tags", json!({ "value": { "options": ["t1"] } })),
        ("when", json!({ "today": true })),
        ("note", json!({ "value": { "text": "새" } })),
        ("ok", json!({ "clear": true })),
        ("num", json!({ "clear": true })),
    ];
    be::eq!(sets("a2")?, wanted_sets(&added), "each kind of set")?;
    be::eq!(sets("a3")?, wanted_sets(&[]), "an empty map stands")?;
    Ok(())
}

/// The layout of rows' pages on each property's own entry: the pinned, a section's and the first group's in offidia's
/// order, a property named twice keeping its first place, how each hides; the sections in their own map, an id in no
/// shape drawn anew; the switches in the map `page`, each only when not the default.
///
/// Mutations this catches: the places not written, or kept as one value; the order lost (every `rowPos` the same, or
/// drawn across groups); the first group given a `place`; a property placed twice, or the main order taken before a
/// section's; a property Titus does not write placed; an unknown hide written; a section's id kept with its `~`; a
/// switch written as its default, or under offidia's name.
#[test]
fn a_rows_page_layout_is_written_on_each_property() -> erris::Result<()> {
    let demo = plan()?;
    let tasks = database(&demo, "plan", &made(&demo))?;
    let at = keys(2)?;
    let (first, second) = (json!(at.first()), json!(at.get(1)));
    let placed = |id: &str| -> erris::Result<BTreeMap<&'static str, Any>> {
        let all = fields(&tasks.props, id)?;
        Ok(all.into_iter().filter(|(key, _value)| ["place", "rowPos", "hide"].contains(key)).collect())
    };
    for (id, want) in [
        ("st", vec![("place", json!("pin")), ("rowPos", first.clone())]),
        ("when", vec![("place", json!("pin")), ("rowPos", second.clone())]),
        ("ok", vec![("place", json!("g1")), ("rowPos", first.clone())]),
        ("tags", vec![("place", json!("g1")), ("rowPos", second.clone())]),
        ("pri", vec![("place", json!("section-2")), ("rowPos", first.clone())]),
        ("num", vec![("rowPos", first.clone()), ("hide", json!("always"))]),
        ("note", vec![("rowPos", second.clone()), ("hide", json!("empty"))]),
        ("fx", vec![]),
    ] {
        be::eq!(placed(id)?, wanted(&want), "the place of `{id}`")?;
    }
    let sections: Vec<&str> = tasks.sections.iter().map(|entry| entry.id.as_str()).collect();
    be::eq!(sections.as_slice(), ["g1", "section-2"], "the sections in order")?;
    be::eq!(fields(&tasks.sections, "g1")?, wanted(&[("name", json!("Details"))]), "named in English")?;
    be::eq!(fields(&tasks.sections, "section-2")?, wanted(&[("name", json!(""))]), "an unnamed one")?;
    let page: BTreeMap<&'static str, Any> = tasks.page.iter().cloned().collect();
    let switches = [
        ("pin_names", json!(false)),
        ("row_icons", json!(false)),
        ("row_side", json!(true)),
        ("row_wide", json!(true)),
    ];
    be::eq!(page, wanted(&switches), "the four switches")?;
    Ok(())
}

/// A view's grouping, each setting under its own key beside its property and every hidden group a key of its own: a
/// date with no unit said grouped *relative*, as offidia groups it, month written as none; a second level beside the
/// first, never by its property; what each member keeps in their browser, a step of a range Titus does not offer and a
/// second level's own *hide empty* counted.
///
/// Mutations this catches: the settings written as one value; offidia's names kept (`groupCfg`, `subGroup`); a date
/// left as none, which Titus reads as month; `month` written; a hidden group dropped or written without its prefix; a
/// step Titus does not offer written; a second level by the first's property; the parents opened and the groups folded
/// not counted.
#[test]
fn a_views_grouping_is_written_each_setting_its_own() -> erris::Result<()> {
    let demo = plan()?;
    let tasks = database(&demo, "plan", &made(&demo))?;
    let grouping = |id: &str| -> erris::Result<BTreeMap<String, Any>> {
        let view = be::some!(tasks.views.iter().find(|view| view.id == id), "the view `{id}`")?;
        let own = view
            .fields
            .iter()
            .filter(|(key, _value)| key.contains("group"))
            .map(|(k, v)| ((*k).to_string(), v.clone()));
        Ok(own.chain(view.keyed.iter().cloned()).collect())
    };
    let named = |pairs: &[(&str, Json)]| -> BTreeMap<String, Any> {
        pairs.iter().map(|(key, value)| ((*key).to_string(), any_of(value))).collect()
    };
    let two = [
        ("group", json!("when")),
        ("groupBy", json!("relative")),
        ("subgroup", json!("st")),
        ("subgroupBy", json!("group")),
        ("subgroupSort", json!("desc")),
        ("subgroupHide:g:done", json!(true)),
    ];
    be::eq!(grouping("v1")?, named(&two), "two levels")?;
    let ranges = [
        ("group", json!("num")),
        ("groupStep", json!(10)),
        ("groupSort", json!("asc")),
        ("groupHide:", json!(true)),
        ("groupHide:20", json!(true)),
    ];
    be::eq!(grouping("v2")?, named(&ranges), "ranges, two of them hidden")?;
    be::eq!(grouping("v3")?, named(&[("group", json!("when"))]), "a month")?;
    be::eq!(grouping("v4")?, named(&[("group", json!("num"))]), "a step Titus does not offer, a level twice")?;
    be::eq!(grouping("v6")?, named(&[("group", json!("note")), ("groupBy", json!("alpha"))]), "first letters")?;
    let left = database::left_out(page(&demo, "plan")?, &Book::read(&demo)?);
    let left: Vec<(&str, usize)> = left.iter().map(|(what, many)| (what.as_str(), *many)).collect();
    let counted = [
        ("automation", 3),
        ("automation set", 3),
        ("folded group", 2),
        ("group setting", 2),
        ("open parent", 2),
        ("sparkle property", 1),
    ];
    be::eq!(left.as_slice(), counted, "what is left out is counted")?;
    Ok(())
}

/// The plan's database as the seed writes it, read by the client's own readers too: offidia's page ids to the Titus ids
/// it was written under, and its document as one Yjs update in base64.
const PLAN_CASE: &str = include_str!("../../../../frontend/src/lib/database/seed-plan-case.json");

/// What the case says of itself.
const ABOUT: &str = "The plan's database as the seed writes it: its document as one Yjs update in base64, under the \
                     Titus ids of offidia's pages. The seed's test holds it to what the seed writes; the client's \
                     readers read it in seed-plan.test.ts.";

/// The roots of a database's document the third wave writes, read whole as JSON.
fn roots(update: &[u8]) -> erris::Result<Json> {
    use yrs::types::ToJson;
    use yrs::updates::decoder::Decode;
    use yrs::{Doc, Transact};
    let doc = Doc::new();
    let names = ["props", "views", "automations", "sections", "page"];
    let maps: Vec<yrs::MapRef> = names.iter().map(|name| doc.get_or_insert_map(*name)).collect();
    let mut txn = doc.transact_mut();
    let decoded = yrs::Update::decode_v1(update).wrap_report("the update decodes")?;
    txn.apply_update(decoded).wrap_report("the update applies")?;
    let read =
        names.iter().zip(&maps).map(|(name, map)| Ok(((*name).to_string(), serde_json::to_value(map.to_json(&txn))?)));
    let read: erris::Result<serde_json::Map<String, Json>> = read.collect();
    Ok(Json::Object(read?))
}

/// The case the client's readers try (`seed-plan.test.ts`) is what the seed writes of the plan today: the same
/// properties, views, automations, sections and switches, the page ids aside. When the seed changes on purpose, the
/// refusal carries the case to put in its place.
///
/// Mutations this catches: any change to what the seed writes of a role, an automation, the layout or a view's
/// grouping that the client's readers were not tried on.
#[test]
fn the_case_the_client_reads_is_what_the_seed_writes() -> erris::Result<()> {
    use base64::Engine as _;
    let demo = plan()?;
    let ids = made(&demo);
    let tasks = database(&demo, "plan", &ids)?;
    let records = crate::doc::Records { database: Some(tasks), values: Vec::new() };
    let update = crate::doc::page_update("plan", None, &[], &[], &records)?;
    let case: Json = serde_json::from_str(PLAN_CASE).wrap_report("the case is JSON")?;
    let held = case.get("update").and_then(Json::as_str).unwrap_or_default();
    let held = base64::engine::general_purpose::STANDARD.decode(held).unwrap_or_default();
    // the ids this run drew, in the case's place
    let mut fresh = serde_json::to_string(&roots(&update)?)?;
    for (page, id) in &ids {
        let theirs = case.pointer(&format!("/pages/{page}")).and_then(Json::as_str).unwrap_or_default();
        fresh = fresh.replace(&id.to_string(), theirs);
    }
    let fresh: Json = serde_json::from_str(&fresh)?;
    let stands = roots(&held).is_ok_and(|held| held == fresh);
    let pages: BTreeMap<&str, String> = ids.iter().map(|(page, id)| (page.as_str(), id.to_string())).collect();
    let wanted = json!({
        "about": ABOUT,
        "pages": pages,
        "update": base64::engine::general_purpose::STANDARD.encode(&update),
    });
    be::sure!(stands, "the case is not what the seed writes; put this in its place:\n{wanted:#}")?;
    Ok(())
}
