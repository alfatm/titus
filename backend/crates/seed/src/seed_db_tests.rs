//! The seed against a real PostgreSQL: a full run on an empty database — offidia's tree standing in English
//! with its title copies, its icons, its trash and every page's content through the journal, and the counts
//! the run answers with; a second run that changes nothing; and a member who signed in before the seed keeps
//! their account. The journal runs over a store that takes a row's files and answers an error for anything else —
//! appending and loading touch only PostgreSQL, and a seed that wrote a segment would fail loudly. They carry
//! `#[ignore = "database"]` and run under `just test-db`.

use crate::{dataset, seed};
use erris::be;
use erris::prelude::*;
use journal::{ObjectStore, PgJournal, SealLimits};
use model::id::PageId;
use model::journal::Journal;
use sqlx::{AssertSqlSafe, PgPool};
use std::sync::Arc;
use testkit::Database;
use yrs::updates::decoder::Decode;
use yrs::{Any, Doc, GetString, Map, Out, Transact};

/// The issuer every test seeds under — the pair it keys accounts by, beside the members' subjects.
const ISSUER: &str = "http://issuer.test";

/// offidia's start page, translated: the marker a second run finds.
const MARKER: &str = "Getting started";

/// The store a seed reaches with a row's files alone: any other put, and every get, is an error.
struct FilesStore;

impl ObjectStore for FilesStore {
    async fn put(&self, key: &str, _bytes: Vec<u8>) -> erris::Result<()> {
        if key.starts_with("assets/") {
            return Ok(());
        }
        Err(erris::report!("the seed reached the object store at `{key}`: it writes no segment"))
    }

    async fn get(&self, key: &str) -> erris::Result<Option<Vec<u8>>> {
        Err(erris::report!("the seed reached the object store at `{key}`: it reads no segment"))
    }
}

/// The journal of a run: PostgreSQL only, as the contract says appending is.
fn journal(pool: &PgPool) -> PgJournal<FilesStore> {
    PgJournal::new(pool.clone(), Arc::new(FilesStore), SealLimits::default())
}

/// Every stored update of a page, applied to a fresh doc.
fn doc_of(updates: &[Vec<u8>]) -> erris::Result<Doc> {
    let doc = Doc::new();
    {
        let mut txn = doc.transact_mut();
        for update in updates {
            let decoded = be::ok!(Decode::decode_v1(update), "a stored update decodes as v1")?;
            let outcome = txn.apply_update(decoded);
            be::ok!(outcome, "a stored update applies to a fresh doc")?;
        }
    }
    Ok(doc)
}

/// How many rows a table holds. Both tables this asks are named by literals in this file.
async fn rows(pool: &PgPool, table: &str) -> erris::Result<i64> {
    let count: i64 = sqlx::query_scalar(AssertSqlSafe(format!("SELECT count(*) FROM {table}"))).fetch_one(pool).await?;
    Ok(count)
}

/// The titles of a parent's children, in the order the tree answers them.
fn row_titles(tree: &[pages::Page], parent: PageId) -> Vec<&str> {
    tree.iter().filter(|page| page.parent_id == Some(parent)).map(|page| page.title.as_str()).collect()
}

/// The page of the tree with this title.
fn standing<'a>(tree: &'a [pages::Page], title: &str) -> erris::Result<&'a pages::Page> {
    let page = tree.iter().find(|page| page.title == title);
    let page = be::some!(page, "the tree holds `{title}`")?;
    Ok(page)
}

/// A full run on an empty database: offidia's ten standing pages in English, hanging as offidia hangs them
/// and in offidia's order, with their emoji marks and one document read back whole; the trash holding offidia's
/// one deleted page; and the counts the run answers with.
///
/// Mutation this catches: the title copy not passed with the append — the tree stands untitled; the icon
/// kept out of the document — the page has no mark of its own; the icon copy not passed with the append —
/// the tree checks below fail, the copy never written; the sibling
/// order lost — a row answers shuffled, or every page at the head; a parent unresolved — a page lands at the
/// top level; content missing — a page's journal holds no edit, or not the one carrying its blocks; a page
/// left out of the count or counted twice — the report the person reads is a lie.
#[tokio::test]
#[ignore = "database"]
async fn a_full_run_fills_an_empty_database_with_offidias_demo() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let (demo, english) = dataset::demo()?;
    let journal = journal(pool);
    let outcome = be::ok!(
        seed::run(pool, &journal, &FilesStore, ISSUER, &demo, &english).await,
        "the seed runs on the empty database"
    )?;

    let keys: Vec<&str> = outcome.members.iter().map(|(key, _id)| key.as_str()).collect();
    be::eq!(keys.as_slice(), ["dev", "dev2"], "both development members, in the seed's order")?;
    be::eq!(outcome.already, None, "nothing stood before the run")?;
    be::eq!(outcome.created, 31, "offidia's thirty standing pages and one trashed")?;
    be::eq!(outcome.trashed, 1, "one of them marked in the trash")?;
    let kinds = (outcome.databases, outcome.rows, outcome.row_templates);
    be::eq!(kinds, (3, 16, 1), "the databases, their rows and the one row template among them")?;
    be::eq!(outcome.files, 6, "the files their rows hold, uploaded")?;
    let left: Vec<(&str, usize)> = outcome.left.iter().map(|(what, held)| (what.as_str(), *held)).collect();
    be::eq!(
        left.as_slice(),
        [("open parent", 2)],
        "and what the databases hold that Titus has no place for: the parents a view keeps open, each member's own"
    )?;
    be::eq!(outcome.subpages, 0, "every sub-page block named a page that was written")?;
    be::eq!(outcome.icons, 1, "one page is marked with an `asset:` picture")?;
    let skipped: usize = outcome.blocks.values().sum();
    be::eq!(skipped, 9, "blocks of types Titus has none for")?;
    for kind in ["database", "equation", "video", "audio", "pdf", "bookmark", "embed"] {
        be::eq!(outcome.blocks.get(kind), None, "{kind} blocks are written now")?;
    }
    be::eq!(outcome.blocks.get("table"), None, "tables are written now")?;
    be::eq!(outcome.blocks.get("toc"), None, "tables of contents are written now")?;
    be::eq!(outcome.blocks.get("breadcrumb"), None, "the breadcrumb is written now")?;
    for kind in ["columns", "column"] {
        be::eq!(outcome.blocks.get(kind), None, "{kind} blocks are read into the blocks they hold")?;
    }
    be::eq!(outcome.blocks.get("synced"), Some(&3), "offidia's synced blocks among them")?;
    be::eq!(outcome.blocks.get("p"), None, "a type Titus has loses no block")?;

    let accounts: Vec<(String, String)> =
        sqlx::query_as("SELECT oidc_issuer, oidc_subject FROM users ORDER BY oidc_subject").fetch_all(pool).await?;
    let mut wanted: Vec<(String, String)> =
        seed::members().map(|member| (ISSUER.to_string(), member.subject.to_string())).collect();
    wanted.sort();
    be::eq!(accounts.as_slice(), wanted.as_slice(), "two users, the dex's subjects, under the given issuer")?;

    let tree = be::ok!(pages::tree(pool).await, "the tree answers")?;
    be::eq!(tree.len(), 13, "ten pages and three databases stand — no row, nor the trashed page")?;
    let top: Vec<&str> = tree.iter().filter(|page| page.parent_id.is_none()).map(|page| page.title.as_str()).collect();
    be::eq!(top.as_slice(), [MARKER], "offidia's start page is the only one at the top")?;
    let marker = standing(&tree, MARKER)?;
    be::eq!(marker.icon.as_deref(), Some("👋"), "and it keeps offidia's mark")?;
    for (parent, row) in [
        (
            MARKER,
            [
                "Block tour",
                "Demo: Website redesign",
                "Page features",
                "Databases",
                "Keyboard shortcuts and input rules",
            ]
            .as_slice(),
        ),
        ("Demo: Website redesign", ["Kickoff meeting notes", "Tasks", "Team members"].as_slice()),
        ("Databases", ["Example: This week’s to-dos"].as_slice()),
        ("Page features", ["Letter — serif font", "Full width · mono · small text", "Locked page"].as_slice()),
    ] {
        let row_parent = standing(&tree, parent)?;
        let read = row_titles(&tree, row_parent.id);
        be::eq!(read.as_slice(), row, "the children of `{parent}` stand in offidia's order")?;
    }
    let mono = standing(&tree, "Full width · mono · small text")?;
    be::eq!(mono.icon.as_deref(), None, "the page marked with a picture keeps no mark")?;

    let list = be::ok!(pages::trashed(pool).await, "the trash answers")?;
    be::eq!(list.len(), 1, "the trash holds one page")?;
    let marked = be::some!(list.first(), "the trash entry")?;
    be::eq!(marked.page.title.as_str(), "Old idea notes", "offidia's deleted page sits there")?;
    // Mutation this catches: the trash pass appending without the icon's copy — the deleted page loses its mark.
    be::eq!(marked.page.icon.as_deref(), Some("💭"), "with offidia's mark")?;

    let start = be::ok!(pages::get(pool, marker.id).await, "the marker page reads by id")?;
    let updates = be::ok!(journal.load(start.id).await, "its journal answers")?;
    be::eq!(updates.len(), 1, "the page carries exactly the one edit the seed appended")?;
    let doc = doc_of(&updates)?;
    let title_root = doc.get_or_insert_text("title");
    let page_root = doc.get_or_insert_map("page");
    let blocks = doc.get_or_insert_map("blocks");
    let txn = doc.transact();
    be::eq!(title_root.get_string(&txn).as_str(), MARKER, "the document holds the English title")?;
    let icon = match page_root.get(&txn, "icon") {
        Some(Out::Any(Any::String(mark))) => Some(mark.to_string()),
        _other => None,
    };
    be::eq!(icon.as_deref(), Some("👋"), "and the mark, under the root `page`'s key `icon`")?;
    let maps = usize::try_from(blocks.len(&txn)).wrap_report("the block count does not fit in a usize")?;
    be::eq!(maps, 27, "and one entry per convertible block of `{MARKER}`")?;
    let tour = standing(&tree, "Block tour")?;
    let mut subpage: Option<String> = None;
    for (_key, out) in blocks.iter(&txn) {
        let Out::YMap(map) = out else {
            continue;
        };
        let field = map.get(&txn, "page");
        if let Some(Out::Any(Any::String(page))) = field {
            subpage = Some(page.to_string());
            // Every sub-page block of the start page names a seeded page; one of them is Block tour.
        }
    }
    let page_field = be::some!(subpage, "a sub-page block carries a `page` field")?;
    let wanted: Vec<String> = tree.iter().map(|page| page.id.to_string()).collect();
    be::sure!(wanted.contains(&page_field), "the field answers with a Titus page id: {page_field}")?;
    be::eq!(tour.title.as_str(), "Block tour", "offidia's second page stands under its English title")?;
    Ok(())
}

/// The demo's task database as the app reads it: its rows in offidia's order with offidia's numbers, a row's values
/// through the copy PostgreSQL holds — its options, its date and end, the related row a person of the other
/// database, its file an upload that stands — the row template beside the rows and not among them, and the page of
/// offidia's that shows the database with views of its own: its block naming the database and its place, the views
/// in the database's document; its button with its step, the status it sets in Titus's words.
///
/// Mutations this catches: the template created as a row — ten rows, or a number skipped; the values' copy not passed
/// with the append — a row answers without values; the mirrored side's values written too; a file's asset left as
/// offidia's; the placed views left without their `set`, or out of the database's document; the button left out, or
/// its step's set written in offidia's words; the roles of parent and `blocked_by` left out or on the sides read
/// backwards, so no sub-item names its parent; the automations left out of the database's document, or their *when* or
/// sets in offidia's words.
#[tokio::test]
#[ignore = "database"]
async fn the_demos_tasks_stand_as_a_database() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let (demo, english) = dataset::demo()?;
    let journal = journal(pool);
    be::ok!(seed::run(pool, &journal, &FilesStore, ISSUER, &demo, &english).await, "the seed runs")?;
    let tree = be::ok!(pages::tree(pool).await, "the tree answers")?;
    let tasks = standing(&tree, "Tasks")?;
    let team = standing(&tree, "Team members")?;
    be::sure!(tasks.database && team.database, "both are databases")?;

    let rows = be::ok!(pages::databases::rows(pool, tasks.id, None).await, "the tasks answer")?;
    let numbers: Vec<i64> = rows.iter().map(|row| row.number).collect();
    be::eq!(numbers.as_slice(), [1, 2, 3, 4, 5, 6, 7, 8, 9], "nine rows, numbered as offidia numbers them")?;
    let people = be::ok!(pages::databases::rows(pool, team.id, None).await, "the people answer")?;
    let haneul = be::some!(people.iter().find(|row| row.title == "Haneul Kim"), "the designer is a row")?;
    let first = be::some!(rows.first(), "the first task")?;
    let copy = be::some!(first.values.as_deref(), "it holds values")?;
    let copy: serde_json::Value = serde_json::from_str(copy).wrap_report("the copy is JSON")?;
    for (property, wanted) in [
        ("c-dm-st", serde_json::json!({ "options": ["o-dm-done"] })),
        ("c-dm-date", serde_json::json!({ "date": "2026-12-01", "end": "2026-12-09" })),
        ("c-dm-who", serde_json::json!({ "rows": [haneul.id.to_string()] })),
        ("c-dm-ok", serde_json::json!({ "check": true })),
    ] {
        be::eq!(copy.get(property), Some(&wanted), "the value of `{property}`")?;
    }
    be::eq!(copy.get("c-dm-children"), None, "the side read backwards holds nothing")?;
    let src = copy.pointer("/c-dm-file/files/0/src").and_then(serde_json::Value::as_str);
    let asset = be::some!(src.and_then(model::values::asset_of), "its file is an upload: {src:?}")?;
    be::some!(pages::assets::find(pool, asset).await?, "and the upload stands")?;

    let templates = be::ok!(pages::databases::row_templates(pool, tasks.id).await, "the templates answer")?;
    let titles: Vec<&str> = templates.iter().map(|page| page.title.as_str()).collect();
    be::eq!(titles.as_slice(), ["Bug report"], "the one row template stands beside the rows")?;

    let doc = doc_of(&be::ok!(journal.load(tasks.id).await, "the database's journal answers")?)?;
    let views = doc.get_or_insert_map("views");
    let props = doc.get_or_insert_map("props");
    let automations = doc.get_or_insert_map("automations");
    let txn = doc.transact();
    let set_of = |view: &str| {
        match views.get(&txn, view) {
            Some(Out::YMap(view)) => view.get(&txn, "set").map(|set| set.to_string(&txn)),
            _other => None,
        }
    };
    be::eq!(set_of("v-dm-lk-board").as_deref(), Some("b-dm-p13"), "a view kept by a page's block belongs to it")?;
    be::eq!(set_of("v-dm-board"), None, "and the database's own to no place")?;
    let map = |out: Option<Out>| {
        match out {
            Some(Out::YMap(map)) => Some(map),
            _other => None,
        }
    };
    let button = be::some!(map(props.get(&txn, "c-dm-btn")), "the button stands")?;
    be::eq!(button.get(&txn, "type").map(|kind| kind.to_string(&txn)).as_deref(), Some("button"), "as a button")?;
    let step = map(map(button.get(&txn, "steps")).and_then(|steps| steps.get(&txn, "s1")));
    let step = be::some!(step, "with its step")?;
    be::eq!(step.get(&txn, "kind").map(|kind| kind.to_string(&txn)).as_deref(), Some("edit"), "an edit")?;
    let set = match map(step.get(&txn, "sets")).and_then(|sets| sets.get(&txn, "c-dm-st")) {
        Some(Out::Any(set)) => Some(set),
        _other => None,
    };
    let set = be::some!(set, "setting the status, as one plain value")?;
    let wanted = crate::database::any_of(&serde_json::json!({ "value": { "options": ["o-dm-done"] } }));
    be::eq!(set, wanted, "to done, in Titus's words")?;
    let text = |map: &yrs::MapRef, key: &str| map.get(&txn, key).map(|value| value.to_string(&txn));
    let parent = be::some!(map(props.get(&txn, "c-dm-parent")), "the parent's relation stands")?;
    be::eq!(text(&parent, "role").as_deref(), Some("parent"), "carrying the role of parent")?;
    let blocked = be::some!(map(props.get(&txn, "c-dm-blockedby")), "what a row waits for stands")?;
    be::eq!(text(&blocked, "role").as_deref(), Some("blocked_by"), "carrying the role `blocked_by`")?;
    be::eq!((text(&blocked, "shift"), text(&blocked, "weekends")), (None, None), "moving on overlap, weekdays alike")?;
    let done = be::some!(map(automations.get(&txn, "au-dm-done")), "the automation on done stands")?;
    let when = (text(&done, "on"), text(&done, "prop"), text(&done, "to"));
    let wanted = (Some("edit".to_string()), Some("c-dm-st".to_string()), Some("o-dm-done".to_string()));
    be::eq!(when, wanted, "acting on the status changed to done")?;
    let progress = match map(done.get(&txn, "sets")).and_then(|sets| sets.get(&txn, "c-dm-prog")) {
        Some(Out::Any(set)) => Some(set),
        _other => None,
    };
    let progress = be::some!(progress, "setting the progress, as one plain value")?;
    be::eq!(progress, crate::database::any_of(&serde_json::json!({ "value": { "number": 100 } })), "to 100")?;
    let added = be::some!(map(automations.get(&txn, "au-dm-add")), "the automation on a row added stands")?;
    be::eq!(text(&added, "on"), None, "acting on a row added")?;
    let second = be::some!(rows.get(1), "the second task")?;
    let copy = be::some!(second.values.as_deref(), "it holds values")?;
    let copy: serde_json::Value = serde_json::from_str(copy).wrap_report("the copy is JSON")?;
    let under = serde_json::json!({ "rows": [first.id.to_string()] });
    be::eq!(copy.get("c-dm-parent"), Some(&under), "a sub-item names its parent")?;
    let project = standing(&tree, "Demo: Website redesign")?;
    let doc = doc_of(&be::ok!(journal.load(project.id).await, "the page's journal answers")?)?;
    let blocks = doc.get_or_insert_map("blocks");
    let txn = doc.transact();
    let block = match blocks.get(&txn, "b-dm-p13") {
        Some(Out::YMap(block)) => Some(block),
        _other => None,
    };
    let block = be::some!(block, "the page shows the database a second time")?;
    let named = |key: &str| block.get(&txn, key).map(|value| value.to_string(&txn));
    be::eq!(named("page"), Some(tasks.id.to_string()), "by its page")?;
    be::eq!(named("set").as_deref(), Some("b-dm-p13"), "under its own place")?;
    Ok(())
}

/// A second run answers the marker and changes nothing: no page made, the tree standing as it stood, the
/// edits and the users rows none the wiser.
///
/// Mutation this catches: a seed that duplicates — the marker check dropped, and the second run plants a
/// second copy of every page and doubles the journal.
#[tokio::test]
#[ignore = "database"]
async fn a_second_run_finds_the_demo_and_changes_nothing() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let (demo, english) = dataset::demo()?;
    let journal = journal(pool);
    be::ok!(seed::run(pool, &journal, &FilesStore, ISSUER, &demo, &english).await, "the first run fills the database")?;
    let before = be::ok!(pages::tree(pool).await, "the tree answers")?;
    let marker = standing(&before, MARKER)?;
    let edits_before = rows(pool, "edits").await?;
    let users_before = rows(pool, "users").await?;

    let second =
        be::ok!(seed::run(pool, &journal, &FilesStore, ISSUER, &demo, &english).await, "the second run answers")?;
    be::eq!(second.already, Some(marker.id), "the marker is offidia's start page")?;
    be::eq!(second.created, 0, "no page was made")?;
    be::eq!(second.trashed, 0, "nothing went to the trash")?;
    be::eq!(second.members.len(), 2, "the members were still upserted")?;

    let after = be::ok!(pages::tree(pool).await, "the tree answers again")?;
    be::eq!(after.as_slice(), before.as_slice(), "the tree stands exactly as it stood")?;
    be::eq!(rows(pool, "edits").await?, edits_before, "the journal holds the same edits")?;
    be::eq!(rows(pool, "users").await?, users_before, "and the same users")?;
    Ok(())
}

/// A member who signed in before the seed keeps their id: the same subject answers the account the seed writes
/// pages under, and no second account appears.
///
/// Mutation this catches: a seed that makes a second account for the dex user — it would sign in under another
/// key or insert beside the standing row, and the person would open an empty workspace.
#[tokio::test]
#[ignore = "database"]
async fn a_member_signed_in_before_the_seed_keeps_their_account() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let (demo, english) = dataset::demo()?;
    let dev = be::some!(seed::members().next(), "the seed's first member")?;
    let profile = oidc::Profile {
        subject: dev.subject.to_string(),
        email: None,
        email_verified: None,
        name: Some("signed in first".to_string()),
        picture: None,
    };
    let before =
        be::ok!(auth::sign_in::sign_in(pool, ISSUER, &profile).await, "the dev user signed in once before the seed")?;

    let journal = journal(pool);
    let outcome = be::ok!(seed::run(pool, &journal, &FilesStore, ISSUER, &demo, &english).await, "the seed runs")?;
    be::eq!(outcome.members.first().map(|(_key, id)| *id), Some(before), "the seed's upsert answered the standing id")?;

    let tree = be::ok!(pages::tree(pool).await, "the tree answers")?;
    let marker = standing(&tree, MARKER)?;
    be::eq!(marker.created_by, before, "the demo's pages were made by the account that stood before the seed")?;
    be::eq!(rows(pool, "users").await?, 2, "and still only the two accounts stand")?;
    Ok(())
}
