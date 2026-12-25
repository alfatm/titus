//! Templates over a real PostgreSQL, through the same router a browser hits: a template made from a page, a page made
//! from a template, a template written into an empty page and refused by one with text, and the trash. They carry
//! `#[ignore = "database"]` and run under `just test-db -p svc page_template`.

use crate::State;
use crate::pages_db_tests::{call, code_of, data_of, member, state_on};
use axum::http::StatusCode;
use erris::be;
use erris::prelude::*;
use model::id::PageId;
use model::journal::Journal;
use serde_json::{Value, json};
use sqlx::PgPool;
use testkit::Database;
use yrs::updates::decoder::Decode;
use yrs::{Any, Doc, GetString, Map, Out, ReadTxn, Transact, Update};

/// A page as a list answers it: `(id, parent, title, template)`.
type Row = (String, String, String, bool);

/// A live block as these tests read it: `(type, html, page)`.
type Block = (String, String, Option<String>);

fn text(page: &Value, field: &str) -> String {
    page.get(field).and_then(Value::as_str).unwrap_or_default().to_owned()
}

fn page_id(text: &str) -> erris::Result<PageId> {
    let parsed = be::ok!(uuid::Uuid::parse_str(text), "an id the wire answered: {text}")?;
    Ok(PageId(parsed))
}

async fn signed_in(pool: &PgPool, subject: &str) -> erris::Result<String> {
    let user = member(pool, subject).await?;
    let token = be::ok!(auth::session::issue(pool, user, 1).await, "a live session")?;
    Ok(token.as_str().to_owned())
}

/// Calls `path` with `body` and answers the page it returns; anything but a success fails the test.
async fn page(state: &State, token: &str, path: &str, body: Value) -> erris::Result<Value> {
    let (status, answer) = call(state, path, Some(token), body).await?;
    be::eq!(status, StatusCode::OK, "{path} answers: {answer}")?;
    let code = answer.get("errors").map(ToString::to_string);
    be::eq!(code, None, "{path} succeeds: {answer}")?;
    data_of(&answer)
}

/// The id of a page answer.
fn id_of(page: &Value) -> String {
    text(page, "id")
}

async fn create(state: &State, token: &str, parent: Option<&str>) -> erris::Result<String> {
    let made = page(state, token, "/v1/api/pages/page/create", json!({"parent_id": parent})).await?;
    Ok(id_of(&made))
}

async fn write(state: &State, token: &str, id: &str, title: &str, blocks: Value) -> erris::Result<()> {
    let body = json!({"id": id, "title": title, "blocks": blocks});
    let (status, answer) = call(state, "/v1/api/pages/page/blocks/create", Some(token), body).await?;
    be::eq!(status, StatusCode::OK, "the blocks are written: {answer}")?;
    be::eq!(answer.get("errors"), None, "the blocks are written: {answer}")?;
    Ok(())
}

/// The pages a list answers, as `(id, parent, title, template)`, in its order.
async fn list(state: &State, token: &str, path: &str) -> erris::Result<Vec<Row>> {
    let rows = page(state, token, path, json!({})).await?;
    let rows = be::some!(rows.as_array().cloned(), "a list: {rows}")?;
    let read = |row: &Value| {
        let template = row.get("template").and_then(Value::as_bool).unwrap_or_default();
        (text(row, "id"), text(row, "parent_id"), text(row, "title"), template)
    };
    Ok(rows.iter().map(read).collect())
}

/// The ids of `rows` standing under `parent` (`""`: the top level).
fn under(rows: &[Row], parent: &str) -> Vec<String> {
    rows.iter().filter(|row| row.1 == parent).map(|row| row.0.clone()).collect()
}

/// The page `id` as its journal holds it: its title, and its live blocks in page order as `(type, html, page)`.
async fn document(state: &State, id: &str) -> erris::Result<(String, Vec<Block>)> {
    let id = page_id(id)?;
    let updates = state.rooms.journal().load(id).await?;
    let replayed = collab::state_at(id, &updates)?;
    let doc = Doc::new();
    let decoded = be::ok!(Update::decode_v1(&replayed), "the state decodes")?;
    be::ok!(doc.transact_mut().apply_update(decoded), "the state applies")?;
    let txn = doc.transact();
    let title = txn.get_text("title").map(|text| text.get_string(&txn)).unwrap_or_default();
    let mut read: Vec<(String, Block)> = Vec::new();
    if let Some(map) = txn.get_map("blocks") {
        for (_key, value) in map.iter(&txn) {
            let Out::YMap(held) = value else { continue };
            let field = |name: &str| {
                match held.get(&txn, name) {
                    Some(Out::Any(Any::String(value))) => Some(value.to_string()),
                    _ => None,
                }
            };
            let deleted = matches!(held.get(&txn, "deleted"), Some(Out::Any(Any::Bool(true))));
            if deleted {
                continue;
            }
            let html = match held.get(&txn, "html") {
                Some(Out::YText(text)) => text.get_string(&txn),
                _ => String::new(),
            };
            read.push((field("pos").unwrap_or_default(), (field("type").unwrap_or_default(), html, field("page"))));
        }
    }
    read.sort_by(|one, other| one.0.cmp(&other.0));
    Ok((title, read.into_iter().map(|(_, block)| block).collect()))
}

/// A page "Plan" whose first block opens its sub-page "Child" and whose second mentions it; answers both ids.
async fn plan(state: &State, token: &str) -> erris::Result<(String, String)> {
    let a = create(state, token, None).await?;
    let b = create(state, token, Some(&a)).await?;
    write(state, token, &b, "Child", json!([{"type": "p", "indent": 0, "html": "kid"}])).await?;
    let mention = format!("see <a href=\"#p/{b}\" data-page=\"{b}\">Child</a>");
    let blocks = json!([
        {"type": "page", "indent": 0, "html": "", "page": b},
        {"type": "p", "indent": 0, "html": mention},
    ]);
    write(state, token, &a, "Plan", blocks).await?;
    Ok((a, b))
}

/// The one page standing under `parent` in `rows`.
fn only_child(rows: &[Row], parent: &str) -> erris::Result<String> {
    let children = under(rows, parent);
    be::eq!(children.len(), 1, "one page under {parent}: {rows:?}")?;
    be::some!(children.first().cloned(), "the page under {parent}")
}

/// What `id`'s blocks name: the sub-page block's page, and the page the paragraph's mention names.
fn named(blocks: &[Block], child: &str) -> erris::Result<(Option<String>, String)> {
    let sub = be::some!(blocks.first(), "the sub-page block")?;
    let para = be::some!(blocks.get(1), "the paragraph")?;
    be::eq!(sub.0.as_str(), "page", "a sub-page block first")?;
    let mention = format!("see <a href=\"#p/{child}\" data-page=\"{child}\">Child</a>");
    Ok((sub.2.clone(), if para.1 == mention { child.to_owned() } else { para.1.clone() }))
}

// Mutation caught: a template made as an ordinary page (in the tree, unmarked, beside the original); the copy's
// sub-page block or mention left naming the original's sub-page; a page made under a template's page shown in the tree.
#[tokio::test]
#[ignore = "database"]
async fn a_page_copied_in_is_a_template_outside_the_tree() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let ann = signed_in(pool, "template-in").await?;
    let (a, b) = plan(&state, &ann).await?;

    let made = page(&state, &ann, "/v1/api/pages/template/create", json!({"from": a})).await?;
    let t = id_of(&made);
    be::eq!(made.get("template"), Some(&Value::Bool(true)), "it is a template")?;
    be::eq!(made.get("parent_id").filter(|parent| !parent.is_null()), None, "at no parent")?;
    be::eq!(text(&made, "title").as_str(), "Plan", "keeping the page's title")?;
    let tree = list(&state, &ann, "/v1/api/pages/tree").await?;
    be::eq!(under(&tree, ""), vec![a.clone()], "the tree holds the original alone at its top")?;
    let kept = list(&state, &ann, "/v1/api/pages/templates").await?;
    let t_child = only_child(&kept, &t)?;
    be::ne!(t_child.as_str(), b.as_str(), "the sub-page is copied")?;
    let (_, blocks) = document(&state, &t).await?;
    be::eq!(
        named(&blocks, &t_child)?,
        (Some(t_child.clone()), t_child.clone()),
        "both links name the copied sub-page"
    )?;

    let extra = create(&state, &ann, Some(&t)).await?;
    let tree = list(&state, &ann, "/v1/api/pages/tree").await?;
    be::sure!(tree.iter().all(|row| row.0 != extra), "a page made under a template stands outside the tree")?;
    let kept = list(&state, &ann, "/v1/api/pages/templates").await?;
    be::sure!(kept.iter().any(|row| row.0 == extra), "and in the templates' list")?;

    let named_one = page(&state, &ann, "/v1/api/pages/template/create", json!({"title": "Blank"})).await?;
    be::eq!(named_one.get("template"), Some(&Value::Bool(true)), "an empty template")?;
    be::eq!(text(&named_one, "title").as_str(), "Blank", "titled as asked")?;
    Ok(())
}

// Mutation caught: a page made from a template left a template, placed elsewhere, or untitled; its links left naming
// the template's sub-page; a page that is no template accepted as one.
#[tokio::test]
#[ignore = "database"]
async fn a_page_made_from_a_template_stands_where_asked() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let ann = signed_in(pool, "template-out").await?;
    let (a, _b) = plan(&state, &ann).await?;
    let t = id_of(&page(&state, &ann, "/v1/api/pages/template/create", json!({"from": a})).await?);
    let home = create(&state, &ann, None).await?;

    let body = json!({"id": t, "parent_id": home});
    let made = page(&state, &ann, "/v1/api/pages/template/page/create", body).await?;
    let p = id_of(&made);
    be::eq!(made.get("template"), Some(&Value::Bool(false)), "an ordinary page")?;
    be::eq!(text(&made, "parent_id").as_str(), home.as_str(), "under the page asked")?;
    be::eq!(text(&made, "title").as_str(), "Plan", "titled as the template")?;
    let tree = list(&state, &ann, "/v1/api/pages/tree").await?;
    let p_child = only_child(&tree, &p)?;
    let (_, blocks) = document(&state, &p).await?;
    be::eq!(named(&blocks, &p_child)?, (Some(p_child.clone()), p_child.clone()), "both links name its own sub-page")?;

    let (status, answer) = call(&state, "/v1/api/pages/template/page/create", Some(&ann), json!({"id": home})).await?;
    be::eq!(status, StatusCode::OK, "a refusal reached the logic: {answer}")?;
    be::eq!(code_of(&answer)?.as_str(), "not_found", "a page that is no template is none")?;
    Ok(())
}

// Mutation caught: the template not written into an empty page (blocks, title), its sub-page not copied under the page
// or the links not re-pointed at that copy; a page with text written into, or pages copied for it before the refusal.
#[tokio::test]
#[ignore = "database"]
async fn a_template_fills_an_empty_page_and_not_one_with_text() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let ann = signed_in(pool, "template-fill").await?;
    let (a, _b) = plan(&state, &ann).await?;
    let t = id_of(&page(&state, &ann, "/v1/api/pages/template/create", json!({"from": a})).await?);

    let empty = create(&state, &ann, None).await?;
    write(&state, &ann, &empty, "", json!([{"type": "p", "indent": 0, "html": ""}])).await?;
    let filled =
        page(&state, &ann, "/v1/api/pages/page/content/create", json!({"id": empty, "template_id": t})).await?;
    be::eq!(text(&filled, "title").as_str(), "Plan", "the page takes the template's title")?;
    let tree = list(&state, &ann, "/v1/api/pages/tree").await?;
    let copied = only_child(&tree, &empty)?;
    let (title, blocks) = document(&state, &empty).await?;
    be::eq!(title.as_str(), "Plan", "in its document")?;
    be::eq!(blocks.len(), 2, "the template's two blocks, the empty paragraph gone: {blocks:?}")?;
    be::eq!(named(&blocks, &copied)?, (Some(copied.clone()), copied.clone()), "both links name the copy under it")?;

    let typed = create(&state, &ann, None).await?;
    write(&state, &ann, &typed, "", json!([{"type": "p", "indent": 0, "html": "mine"}])).await?;
    let before: i64 = sqlx::query_scalar("SELECT count(*) FROM pages").fetch_one(pool).await?;
    let body = json!({"id": typed, "template_id": t});
    let (status, answer) = call(&state, "/v1/api/pages/page/content/create", Some(&ann), body).await?;
    be::eq!(status, StatusCode::OK, "a refusal reached the logic: {answer}")?;
    be::eq!(code_of(&answer)?.as_str(), "page_not_empty", "a page with text takes no template")?;
    let after: i64 = sqlx::query_scalar("SELECT count(*) FROM pages").fetch_one(pool).await?;
    be::eq!(after, before, "nothing copied for it")?;
    let (_, blocks) = document(&state, &typed).await?;
    be::eq!(blocks.len(), 1, "its text stands alone")?;
    Ok(())
}

// Mutation caught: the trash's answer losing the mark; a restore bringing a template back into the tree.
#[tokio::test]
#[ignore = "database"]
async fn a_template_in_the_trash_comes_back_a_template() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let ann = signed_in(pool, "template-trash").await?;
    let t = id_of(&page(&state, &ann, "/v1/api/pages/template/create", json!({"title": "Weekly"})).await?);
    page(&state, &ann, "/v1/api/pages/page/delete", json!({"id": t})).await?;
    let trash = page(&state, &ann, "/v1/api/pages/trash", json!({})).await?;
    let entry = trash.as_array().and_then(|rows| rows.first()).and_then(|row| row.get("page")).cloned();
    let entry = be::some!(entry, "the trash lists it: {trash}")?;
    be::eq!(entry.get("template"), Some(&Value::Bool(true)), "as a template")?;
    let back = page(&state, &ann, "/v1/api/pages/page/restore", json!({"id": t})).await?;
    be::eq!(back.get("template"), Some(&Value::Bool(true)), "restored as a template")?;
    let kept = list(&state, &ann, "/v1/api/pages/templates").await?;
    be::eq!(under(&kept, ""), vec![t.clone()], "in the templates' list again")?;
    be::empty!(list(&state, &ann, "/v1/api/pages/tree").await?, "and not in the tree")?;
    Ok(())
}
