//! `createFilled` over a real PostgreSQL, through the same router a browser hits. They carry `#[ignore = "database"]`
//! and run under `just test-db`.

use crate::State;
use crate::pages_db_tests::{call, code_of, data_of, member, state_on};
use axum::http::StatusCode;
use erris::be;
use erris::prelude::*;
use model::id::{PageId, UserId};
use model::journal::Journal;
use serde_json::{Value, json};
use sqlx::PgPool;
use testkit::Database;
use uuid::Uuid;
use yrs::updates::decoder::Decode;
use yrs::{Any, Doc, GetString, Map, Out, ReadTxn, Transact, Update};

/// The path of the operation under test.
const FILLED: &str = "/v1/api/pages/page/filled/create";

/// A signed-in member and their session.
async fn signed_in(pool: &PgPool, subject: &str) -> erris::Result<(UserId, String)> {
    let user = member(pool, subject).await?;
    let token = be::ok!(auth::session::issue(pool, user, 1).await, "a live session")?;
    Ok((user, token.as_str().to_owned()))
}

/// A text field of an answer, empty where it is absent.
fn text(page: &Value, field: &str) -> String {
    page.get(field).and_then(Value::as_str).unwrap_or_default().to_owned()
}

/// A new empty page under `parent`, after `after`, made through the wire; answers its id.
async fn create(state: &State, token: &str, parent: Option<&str>, after: Option<&str>) -> erris::Result<String> {
    let body = json!({"parent_id": parent, "after_id": after});
    let (status, answer) = call(state, "/v1/api/pages/page/create", Some(token), body).await?;
    be::eq!(status, StatusCode::OK, "the page is made: {answer}")?;
    Ok(text(&data_of(&answer)?, "id"))
}

/// Sends the page `id` to the trash through the wire.
async fn trash(state: &State, token: &str, id: &str) -> erris::Result<()> {
    let (status, answer) = call(state, "/v1/api/pages/page/delete", Some(token), json!({"id": id})).await?;
    be::eq!(status, StatusCode::OK, "the page is trashed: {answer}")?;
    Ok(())
}

/// `createFilled` as `token`'s member, answering its data on success; a refusal fails the test.
async fn fill(state: &State, token: &str, body: Value) -> erris::Result<Value> {
    let (status, answer) = call(state, FILLED, Some(token), body).await?;
    be::eq!(status, StatusCode::OK, "the call reaches the logic: {answer}")?;
    data_of(&answer)
}

/// `createFilled` as `token`'s member, answering the code it was refused with.
async fn refused(state: &State, token: &str, body: Value) -> erris::Result<String> {
    let (status, answer) = call(state, FILLED, Some(token), body).await?;
    be::eq!(status, StatusCode::OK, "a refusal reaches the logic: {answer}")?;
    code_of(&answer)
}

/// The standing pages of the tree in its order, as `(id, parent)`.
async fn tree(state: &State, token: &str) -> erris::Result<Vec<(String, String)>> {
    let (status, answer) = call(state, "/v1/api/pages/tree", Some(token), json!({})).await?;
    be::eq!(status, StatusCode::OK, "the tree answers: {answer}")?;
    let rows = data_of(&answer)?;
    let rows = be::some!(rows.as_array().cloned(), "the tree is a list: {rows}")?;
    Ok(rows.iter().map(|row| (text(row, "id"), text(row, "parent_id"))).collect())
}

/// The ids of the pages standing under `parent` (`""` for the top level), in their order.
fn children(rows: &[(String, String)], parent: &str) -> Vec<String> {
    rows.iter().filter(|row| row.1 == parent).map(|row| row.0.clone()).collect()
}

/// The rows of `pages` and of `page_heads`: what a refusal must leave as it found them.
async fn counts(pool: &PgPool) -> erris::Result<(i64, i64)> {
    let pages: i64 = sqlx::query_scalar("SELECT count(*) FROM pages").fetch_one(pool).await?;
    let heads: i64 = sqlx::query_scalar("SELECT count(*) FROM page_heads").fetch_one(pool).await?;
    Ok((pages, heads))
}

/// The number of the page's last stored edit; 0 when it has none.
async fn last_seq(pool: &PgPool, id: Uuid) -> erris::Result<i64> {
    let seq: Option<i64> =
        sqlx::query_scalar("SELECT last_seq FROM page_heads WHERE page_id = $1").bind(id).fetch_optional(pool).await?;
    Ok(seq.unwrap_or(0))
}

/// One block as these tests read it: its type, its html and its `checked`.
type ReadBlock = (String, String, Option<bool>);

/// A page's document as its journal holds it: the title, the page map's string entries by key, and each block's
/// type, html and `checked`, in page order.
struct ReadPage {
    title: String,
    fields: Vec<(String, String)>,
    blocks: Vec<ReadBlock>,
}

/// Reads the document of the page `id` back from its journal.
async fn read_page(state: &State, id: Uuid) -> erris::Result<ReadPage> {
    let page = PageId(id);
    let updates = state.rooms.journal().load(page).await?;
    let replayed = collab::state_at(page, &updates)?;
    let doc = Doc::new();
    let decoded = be::ok!(Update::decode_v1(&replayed), "the state decodes")?;
    let applied = doc.transact_mut().apply_update(decoded);
    be::ok!(applied, "the state applies")?;
    let txn = doc.transact();
    let title = txn.get_text("title").map(|title| title.get_string(&txn)).unwrap_or_default();
    let mut fields: Vec<(String, String)> = Vec::new();
    if let Some(map) = txn.get_map("page") {
        for (key, value) in map.iter(&txn) {
            if let Out::Any(Any::String(held)) = value {
                fields.push((key.to_owned(), held.to_string()));
            }
        }
    }
    fields.sort();
    let mut read: Vec<(String, ReadBlock)> = Vec::new();
    if let Some(map) = txn.get_map("blocks") {
        for (_key, value) in map.iter(&txn) {
            let Out::YMap(block) = value else { continue };
            let string = |name: &str| {
                match block.get(&txn, name) {
                    Some(Out::Any(Any::String(held))) => held.to_string(),
                    _ => String::new(),
                }
            };
            let html = match block.get(&txn, "html") {
                Some(Out::YText(text)) => text.get_string(&txn),
                _ => String::new(),
            };
            let checked = match block.get(&txn, "checked") {
                Some(Out::Any(Any::Bool(flag))) => Some(flag),
                _ => None,
            };
            read.push((string("pos"), (string("type"), html, checked)));
        }
    }
    read.sort_by(|one, other| one.0.cmp(&other.0));
    Ok(ReadPage { title, fields, blocks: read.into_iter().map(|(_, block)| block).collect() })
}

/// The page stands with what was sent: the title as one line, the icon, the tags cleaned with the first of a key
/// standing, the blocks in order; the tree holds the title and the icon at once; its history is one edit by the
/// caller; a member named in the text is told nothing.
///
/// Mutation this catches: the title or the icon not written into the document, or not copied into the tree; the
/// title's line break kept; a tag stored under its name rather than `tag:<key>`, a second of one key overwriting the
/// first, or a blank one stored; blocks out of order or a field dropped; the page's creator or the edit's author not
/// the caller; the content written as two edits; the chip telling its member.
#[tokio::test]
#[ignore = "database"]
async fn a_filled_page_reads_back_what_was_sent() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let (ann_id, ann) = signed_in(pool, "fill-ann").await?;
    let (bob_id, _) = signed_in(pool, "fill-bob").await?;
    let id = Uuid::new_v4();
    let chip = format!("ask <span data-person=\"{bob_id}\">@Bob</span>");
    let body = json!({
        "id": id,
        "title": "Plan\nfor May",
        "icon": "🚀",
        "tags": ["#Work", "work", "  ", "Projects / Titus"],
        "blocks": [
            {"type": "h1", "indent": 0, "html": "Goals"},
            {"type": "todo", "indent": 1, "html": "ship", "checked": true},
            {"type": "p", "indent": 0, "html": chip},
        ],
    });
    let page = fill(&state, &ann, body).await?;
    be::eq!(text(&page, "id"), id.to_string(), "the page stands under the id drawn")?;
    be::eq!(text(&page, "title").as_str(), "Plan for May", "the tree holds the title as one line")?;
    be::eq!(text(&page, "icon").as_str(), "🚀", "the tree holds the icon")?;
    let creator = page.get("created_by").and_then(|by| by.get("id")).and_then(Value::as_str);
    be::eq!(creator, Some(ann_id.0.to_string().as_str()), "made by the caller")?;

    let read = read_page(&state, id).await?;
    be::eq!(read.title.as_str(), "Plan for May", "the document holds the title")?;
    let fields = vec![
        ("icon".to_owned(), "🚀".to_owned()),
        ("tag:projects/titus".to_owned(), "Projects/Titus".to_owned()),
        ("tag:work".to_owned(), "Work".to_owned()),
    ];
    be::eq!(read.fields, fields, "the icon and the tags, cleaned, the first of a key standing")?;
    let blocks = vec![
        ("h1".to_owned(), "Goals".to_owned(), None),
        ("todo".to_owned(), "ship".to_owned(), Some(true)),
        ("p".to_owned(), chip.clone(), None),
    ];
    be::eq!(read.blocks, blocks, "the blocks in order, with their fields")?;

    let versions = state.rooms.journal().versions(PageId(id), None, 10).await?;
    be::eq!(versions.len(), 1, "one version")?;
    let version = be::some!(versions.first(), "the page's version")?;
    be::eq!((version.first_seq, version.last_seq), (1, 1), "of one edit")?;
    let authors: Vec<UserId> = version.authors.iter().map(|author| author.id).collect();
    be::eq!(authors, vec![ann_id], "by the caller")?;
    let told: i64 =
        sqlx::query_scalar("SELECT count(*) FROM inbox WHERE user_id = $1").bind(bob_id.0).fetch_one(pool).await?;
    be::eq!(told, 0, "a member named in the text is told nothing")?;
    Ok(())
}

/// The same request sent twice makes one page and one edit, and the second answers the page as it stands; one that
/// differs but for the id answers the page as it stands too, unchanged.
///
/// Mutation this catches: the second request inserting (a duplicate key failure answered as `internal_error`) or
/// appending a second edit; the standing page answered refused; the second request's content written over the first.
#[tokio::test]
#[ignore = "database"]
async fn the_same_request_twice_makes_one_page_and_one_edit() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let (_, ann) = signed_in(pool, "twice-ann").await?;
    let id = Uuid::new_v4();
    let body = json!({"id": id, "title": "Once", "blocks": [{"type": "p", "indent": 0, "html": "one"}]});
    let first = fill(&state, &ann, body.clone()).await?;
    let second = fill(&state, &ann, body).await?;
    be::eq!(second, first, "the second answers the page the first made")?;
    let other = json!({"id": id, "title": "Other", "blocks": [{"type": "p", "indent": 0, "html": "two"}]});
    let third = fill(&state, &ann, other).await?;
    be::eq!(text(&third, "title").as_str(), "Once", "a page standing under the id is answered as it is")?;
    be::eq!(counts(pool).await?, (1, 1), "one page, one head")?;
    be::eq!(last_seq(pool, id).await?, 1, "one edit")?;
    let read = read_page(&state, id).await?;
    be::eq!(read.blocks, vec![("p".to_owned(), "one".to_owned(), None)], "the first request's content alone")?;
    Ok(())
}

/// An id another member's page holds is refused as `page_exists`, in the trash or not; one of the caller's own pages
/// in the trash, or under a page there, as `page_trashed`. Nothing is written to the page.
///
/// Mutation this catches: the maker not compared (Bob answered Ann's page as his own); a trashed page of the caller's
/// answered as standing; another member's trashed page answered `page_trashed`, telling of a page not theirs.
#[tokio::test]
#[ignore = "database"]
async fn an_id_another_member_holds_or_one_in_the_trash_is_refused() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let (_, ann) = signed_in(pool, "held-ann").await?;
    let (_, bob) = signed_in(pool, "held-bob").await?;
    let id = Uuid::new_v4();
    let body = json!({"id": id, "title": "Ann's", "blocks": []});
    fill(&state, &ann, body.clone()).await?;
    let made = create(&state, &ann, None, None).await?;
    let made = be::ok!(Uuid::parse_str(&made), "an id the wire answered")?;

    be::eq!(refused(&state, &bob, body.clone()).await?.as_str(), "page_exists", "Ann's page is not Bob's")?;
    let plain = json!({"id": made, "title": "", "blocks": []});
    be::eq!(refused(&state, &bob, plain).await?.as_str(), "page_exists", "a page made by `create` holds its id")?;
    be::eq!(last_seq(pool, id).await?, 1, "Ann's page is not written to")?;

    let child = Uuid::new_v4();
    fill(&state, &ann, json!({"id": child, "parent_id": id, "title": "Under", "blocks": []})).await?;
    trash(&state, &ann, &id.to_string()).await?;
    be::eq!(refused(&state, &ann, body.clone()).await?.as_str(), "page_trashed", "the caller's page in the trash")?;
    let under = json!({"id": child, "parent_id": id, "title": "Under", "blocks": []});
    be::eq!(refused(&state, &ann, under).await?.as_str(), "page_trashed", "the caller's page under one there")?;
    be::eq!(refused(&state, &bob, body).await?.as_str(), "page_exists", "another member's, in the trash or not")?;
    Ok(())
}

/// Each refusal of what is sent answers by name and leaves no page row and no edit: a block the editor could not
/// show, a block naming `from`, a title past 500 characters, an icon the editor does not store, more than fifty tags
/// (fifty of distinct keys pass, a repeated key counts once), content past one edit, a parent missing or in the
/// trash, a sibling that is not the parent's child.
///
/// Mutation this catches: the row inserted before the blocks are checked (a row left behind); `from` passed on, or
/// ignored as `createBlocks` ignores an unnamed one; a limit off by one, or the tags counted before the repeats go;
/// the size limit not applied; a refusal answered as `internal_error`.
#[tokio::test]
#[ignore = "database"]
async fn a_refusal_leaves_no_page() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let (_, ann) = signed_in(pool, "refused-ann").await?;
    let parent = create(&state, &ann, None, None).await?;
    let gone = create(&state, &ann, None, Some(&parent)).await?;
    trash(&state, &ann, &gone).await?;
    let before = counts(pool).await?;

    let with = |field: &str, value: Value| {
        let mut body = json!({"id": Uuid::new_v4(), "title": "T", "blocks": [{"type": "p", "indent": 0, "html": "x"}]});
        if let Some(map) = body.as_object_mut() {
            map.insert(field.to_owned(), value);
        }
        body
    };
    let other = Uuid::new_v4().to_string();
    let tags: Vec<String> = (0..=model::tag::TAGS_PER_PAGE).map(|n| format!("tag {n}")).collect();
    let cases = [
        (with("blocks", json!([{"type": "nope", "indent": 0, "html": ""}])), "block_invalid", "an unknown type"),
        (
            with(
                "blocks",
                json!([{"type": "p", "indent": 0, "html": "", "from": {"page_id": other, "block_id": "b1"}}]),
            ),
            "block_invalid",
            "a block naming `from`",
        ),
        (
            with(
                "blocks",
                json!([{"type": "p", "indent": 0, "html": "", "from": {"page_id": other, "block_id": "?"}}]),
            ),
            "block_invalid",
            "a `from` no link could name",
        ),
        (with("title", json!("t".repeat(501))), "title_too_long", "a title of 501 characters"),
        (with("icon", json!("i".repeat(65))), "icon_invalid", "an icon of 65 bytes"),
        (with("tags", json!(tags)), "too_many_tags", "fifty-one tags"),
        (
            with("blocks", json!([{"type": "p", "indent": 0, "html": "x".repeat(1_048_577)}])),
            "blocks_too_large",
            "past one edit",
        ),
        (with("parent_id", json!(Uuid::new_v4())), "not_found", "a parent that does not exist"),
        (with("parent_id", json!(gone)), "page_trashed", "a parent in the trash"),
    ];
    for (body, code, what) in &cases {
        be::eq!(refused(&state, &ann, body.clone()).await?.as_str(), *code, "{what}")?;
        be::eq!(counts(pool).await?, before, "{what}: no page row, no edit")?;
    }
    let stray = json!({"id": Uuid::new_v4(), "parent_id": parent, "after_id": parent, "title": "", "blocks": []});
    be::eq!(refused(&state, &ann, stray).await?.as_str(), "not_found", "a sibling that is not the parent's child")?;
    be::eq!(counts(pool).await?, before, "a stray sibling: no page row")?;

    let fifty: Vec<String> =
        (0..model::tag::TAGS_PER_PAGE).map(|n| format!("tag {n}")).chain(["TAG 0".to_owned()]).collect();
    let id = Uuid::new_v4();
    fill(&state, &ann, json!({"id": id, "title": "", "tags": fifty, "blocks": []})).await?;
    let read = read_page(&state, id).await?;
    be::eq!(read.fields.len(), model::tag::TAGS_PER_PAGE, "fifty tags of distinct keys pass, the repeat counted once")?;
    Ok(())
}

/// The page stands where `create` would put it: after the sibling named, first with none, under the parent named;
/// with nothing to write it stands as `create` makes one, with no edit.
///
/// Mutation this catches: `after_id` ignored (the page first) or the parent dropped; an empty edit stored for a page
/// with nothing in it.
#[tokio::test]
#[ignore = "database"]
async fn a_filled_page_stands_after_the_sibling_named() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let (_, ann) = signed_in(pool, "place-ann").await?;
    let a = create(&state, &ann, None, None).await?;
    let z = create(&state, &ann, None, Some(&a)).await?;
    let b = Uuid::new_v4();
    fill(&state, &ann, json!({"id": b, "after_id": a, "title": "B", "blocks": []})).await?;
    let c = Uuid::new_v4();
    fill(&state, &ann, json!({"id": c, "parent_id": a, "title": "", "blocks": []})).await?;
    let d = Uuid::new_v4();
    fill(&state, &ann, json!({"id": d, "parent_id": a, "after_id": c, "title": "D", "blocks": []})).await?;
    let e = Uuid::new_v4();
    fill(&state, &ann, json!({"id": e, "parent_id": a, "title": "E", "blocks": []})).await?;

    let rows = tree(&state, &ann).await?;
    be::eq!(children(&rows, ""), vec![a.clone(), b.to_string(), z], "B right after A")?;
    let under = vec![e.to_string(), c.to_string(), d.to_string()];
    be::eq!(children(&rows, &a), under, "E first, D after C, all under A")?;
    be::eq!(last_seq(pool, c).await?, 0, "a page with nothing to write has no edit")?;
    be::eq!(last_seq(pool, b).await?, 1, "a titled page has its one edit")?;
    Ok(())
}
