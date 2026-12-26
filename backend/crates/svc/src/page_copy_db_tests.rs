//! `createCopy` (D-030) over a real PostgreSQL, through the same router a browser hits. They carry
//! `#[ignore = "database"]` and run under `just test-db`.

use crate::State;
use crate::page_copy::{COPY_LIMITS, CopyAs, CopyLimits, CopyTooLarge, copy_page_within};
use crate::pages_db_tests::{call, code_of, data_of, member, state_on};
use axum::http::StatusCode;
use erris::be;
use erris::prelude::*;
use model::id::{PageId, UserId};
use model::journal::Journal;
use serde_json::{Value, json};
use sqlx::PgPool;
use testkit::Database;
use yrs::updates::decoder::Decode;
use yrs::{Any, Doc, GetString, Map, Out, ReadTxn, Transact, Update};

/// The path of the operation under test.
const COPY: &str = "/v1/api/pages/page/copy/create";

/// The id a page answer carries.
fn id_of(page: &Value) -> erris::Result<String> {
    let id = page.get("id").and_then(Value::as_str);
    be::some!(id.map(str::to_owned), "the page answers with an id: {page}")
}

/// A text field of an answer, empty where it is absent.
fn text(page: &Value, field: &str) -> String {
    page.get(field).and_then(Value::as_str).unwrap_or_default().to_owned()
}

/// A new page under `parent`, after `after`, made through the wire; answers its id.
async fn create(state: &State, token: &str, parent: Option<&str>, after: Option<&str>) -> erris::Result<String> {
    let body = json!({"parent_id": parent, "after_id": after});
    let (status, answer) = call(state, "/v1/api/pages/page/create", Some(token), body).await?;
    be::eq!(status, StatusCode::OK, "the page is made: {answer}")?;
    id_of(&data_of(&answer)?)
}

/// Writes `title` and `blocks` into the page `id` through the wire.
async fn write(state: &State, token: &str, id: &str, title: &str, blocks: Value) -> erris::Result<()> {
    let body = json!({"id": id, "title": title, "blocks": blocks});
    let (status, answer) = call(state, "/v1/api/pages/page/blocks/create", Some(token), body).await?;
    be::eq!(status, StatusCode::OK, "the blocks are written: {answer}")?;
    Ok(())
}

/// Sends the page `id` to the trash through the wire.
async fn trash(state: &State, token: &str, id: &str) -> erris::Result<()> {
    let (status, answer) = call(state, "/v1/api/pages/page/delete", Some(token), json!({"id": id})).await?;
    be::eq!(status, StatusCode::OK, "the page is trashed: {answer}")?;
    Ok(())
}

/// The standing pages of the tree, in its order, as `(id, parent, title)`.
async fn tree(state: &State, token: &str) -> erris::Result<Vec<(String, String, String)>> {
    let (status, answer) = call(state, "/v1/api/pages/tree", Some(token), json!({})).await?;
    be::eq!(status, StatusCode::OK, "the tree answers: {answer}")?;
    let rows = data_of(&answer)?;
    let rows = be::some!(rows.as_array().cloned(), "the tree is a list: {rows}")?;
    Ok(rows.iter().map(|row| (text(row, "id"), text(row, "parent_id"), text(row, "title"))).collect())
}

/// The ids of the pages standing under `parent` (`""` for the top level), in their order.
fn children(rows: &[(String, String, String)], parent: &str) -> Vec<String> {
    rows.iter().filter(|row| row.1 == parent).map(|row| row.0.clone()).collect()
}

/// The tree's title of the page `id`.
fn title_in(rows: &[(String, String, String)], id: &str) -> erris::Result<String> {
    let row = rows.iter().find(|row| row.0 == id);
    be::some!(row.map(|row| row.2.clone()), "the tree holds {id}")
}

/// One block of a stored document, as far as these tests read it.
struct ReadBlock {
    id: String,
    kind: String,
    html: String,
    page: Option<String>,
}

/// The blocks of the page `id` as its journal holds them, in page order.
async fn blocks_of(state: &State, id: PageId) -> erris::Result<Vec<ReadBlock>> {
    let updates = state.rooms.journal().load(id).await?;
    let replayed = collab::state_at(id, &updates)?;
    let doc = Doc::new();
    let decoded = be::ok!(Update::decode_v1(&replayed), "the state decodes")?;
    let applied = doc.transact_mut().apply_update(decoded);
    be::ok!(applied, "the state applies")?;
    let txn = doc.transact();
    let mut read: Vec<(String, ReadBlock)> = Vec::new();
    let blocks = txn.get_map("blocks");
    if let Some(map) = blocks {
        for (key, value) in map.iter(&txn) {
            let held = match value {
                Out::YMap(block) => block,
                _ => continue,
            };
            let field = |name: &str| {
                match held.get(&txn, name) {
                    Some(Out::Any(Any::String(value))) => Some(value.to_string()),
                    _ => None,
                }
            };
            let html = match held.get(&txn, "html") {
                Some(Out::YText(text)) => text.get_string(&txn),
                _ => String::new(),
            };
            let block =
                ReadBlock { id: key.to_owned(), kind: field("type").unwrap_or_default(), html, page: field("page") };
            read.push((field("pos").unwrap_or_default(), block));
        }
    }
    read.sort_by(|one, other| one.0.cmp(&other.0));
    Ok(read.into_iter().map(|(_, block)| block).collect())
}

/// The rows of `pages` and of `page_heads`: what a refusal must leave as it found them.
async fn counts(pool: &PgPool) -> erris::Result<(i64, i64)> {
    let pages: i64 = sqlx::query_scalar("SELECT count(*) FROM pages").fetch_one(pool).await?;
    let heads: i64 = sqlx::query_scalar("SELECT count(*) FROM page_heads").fetch_one(pool).await?;
    Ok((pages, heads))
}

/// Parses an id the wire answered.
fn page_id(text: &str) -> erris::Result<PageId> {
    let parsed = be::ok!(uuid::Uuid::parse_str(text), "an id the wire answered: {text}")?;
    Ok(PageId(parsed))
}

/// A signed-in member and their session.
async fn signed_in(pool: &PgPool, subject: &str) -> erris::Result<(UserId, String)> {
    let user = member(pool, subject).await?;
    let token = be::ok!(auth::session::issue(pool, user, 1).await, "a live session")?;
    Ok((user, token.as_str().to_owned()))
}

/// A copy stands right after the original with the pages under it that stand, each re-pointed at its copy,
/// and the original is not written to.
///
/// Mutation this catches: the copy placed elsewhere (first, last, or under another parent); a trashed child
/// copied; a sub-page block or a mention of the set not re-pointed; a link outside the set re-pointed (`C`,
/// `Z`); block ids kept; the original written to (its `last_seq` moved).
#[tokio::test]
#[ignore = "database"]
async fn a_copy_mirrors_the_standing_subtree_right_after_the_original() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let (_, ann) = signed_in(pool, "copy-ann").await?;
    let (bob_id, bob) = signed_in(pool, "copy-bob").await?;

    let a = create(&state, &ann, None, None).await?;
    let z = create(&state, &ann, None, Some(&a)).await?;
    let b = create(&state, &ann, Some(&a), None).await?;
    let c = create(&state, &ann, Some(&a), Some(&b)).await?;
    let d = create(&state, &ann, Some(&b), None).await?;
    let mention =
        format!("see <a href=\"#p/{d}\" data-page=\"{d}\">x</a> and <a href=\"#p/{z}\" data-page=\"{z}\">x</a>");
    let blocks = json!([
        {"type": "page", "indent": 0, "html": "", "page": b},
        {"type": "page", "indent": 0, "html": "", "page": c},
        {"type": "p", "indent": 0, "html": mention},
    ]);
    write(&state, &ann, &a, "Plan", blocks).await?;
    write(&state, &ann, &b, "Child", json!([{"type": "p", "indent": 0, "html": "kid"}])).await?;
    trash(&state, &ann, &c).await?;
    let a_page = page_id(&a)?;
    let head_before: i64 =
        sqlx::query_scalar("SELECT last_seq FROM page_heads WHERE page_id = $1").bind(a_page.0).fetch_one(pool).await?;

    let (status, answer) = call(&state, COPY, Some(&bob), json!({"id": a, "title": "Plan (copy)"})).await?;
    be::eq!(status, StatusCode::OK, "the copy answers: {answer}")?;
    let copy = data_of(&answer)?;
    let a2 = id_of(&copy)?;
    be::eq!(copy.get("parent_id").filter(|parent| !parent.is_null()), None, "the copy stands at the top level")?;
    be::eq!(text(&copy, "title").as_str(), "Plan (copy)", "under the title given")?;
    let creator = copy.get("created_by").and_then(|by| by.get("id")).and_then(Value::as_str);
    be::eq!(creator, Some(bob_id.0.to_string().as_str()), "made by the member who copied")?;

    let rows = tree(&state, &ann).await?;
    be::eq!(children(&rows, ""), vec![a.clone(), a2.clone(), z.clone()], "the copy stands right after A")?;
    let under_a2 = children(&rows, &a2);
    be::eq!(under_a2.len(), 1, "only B is copied under the copy, not the trashed C")?;
    let b2 = be::some!(under_a2.first().cloned(), "B's copy")?;
    be::ne!(b2.as_str(), b.as_str(), "B's copy is a new page")?;
    be::eq!(title_in(&rows, &b2)?.as_str(), "Child", "B's copy keeps B's title")?;
    let under_b2 = children(&rows, &b2);
    be::eq!(under_b2.len(), 1, "D is copied under B's copy")?;
    let d2 = be::some!(under_b2.first().cloned(), "D's copy")?;
    be::ne!(d2.as_str(), d.as_str(), "D's copy is a new page")?;
    be::eq!(title_in(&rows, &d2)?.as_str(), "", "D's copy is untitled as D is")?;
    let total: i64 = sqlx::query_scalar("SELECT count(*) FROM pages").fetch_one(pool).await?;
    be::eq!(total, 8, "three copies beside the five originals: nothing copies C")?;

    let copied = blocks_of(&state, page_id(&a2)?).await?;
    let original = blocks_of(&state, a_page).await?;
    be::eq!(copied.len(), 3, "the copy holds A's three blocks")?;
    let first = be::some!(copied.first(), "the first sub-page block")?;
    be::eq!(first.kind.as_str(), "page", "a sub-page block")?;
    be::eq!(first.page.as_deref(), Some(b2.as_str()), "naming B's copy")?;
    let second = be::some!(copied.get(1), "the second sub-page block")?;
    be::eq!(second.page.as_deref(), Some(c.as_str()), "still naming C, outside the set")?;
    let para = be::some!(copied.get(2), "the paragraph")?;
    let expected =
        format!("see <a href=\"#p/{d2}\" data-page=\"{d2}\">x</a> and <a href=\"#p/{z}\" data-page=\"{z}\">x</a>");
    be::eq!(para.html.as_str(), expected.as_str(), "D's mention names its copy, Z's stays")?;
    for block in &copied {
        let kept = original.iter().any(|old| old.id == block.id);
        be::eq!(kept, false, "block {} takes a new id", block.id)?;
    }
    let head_after: i64 =
        sqlx::query_scalar("SELECT last_seq FROM page_heads WHERE page_id = $1").bind(a_page.0).fetch_one(pool).await?;
    be::eq!(head_after, head_before, "the original is not written to")?;
    Ok(())
}

/// A link in one copy to a block of another copy of the set names that block's copy, under the id the copy holds.
///
/// Mutation this catches: the service drawing each page's block ids as it builds it (A′'s links, built before
/// B′, would name an id B′ does not hold).
#[tokio::test]
#[ignore = "database"]
async fn a_block_link_inside_the_copy_names_the_blocks_copy() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let (_, ann) = signed_in(pool, "block-link-ann").await?;

    let a = create(&state, &ann, None, None).await?;
    let b = create(&state, &ann, Some(&a), None).await?;
    write(&state, &ann, &b, "Child", json!([{"type": "p", "indent": 0, "html": "target"}])).await?;
    let b_blocks = blocks_of(&state, page_id(&b)?).await?;
    let bid = be::some!(b_blocks.first().map(|block| block.id.clone()), "B's block")?;
    let links = format!(
        "<a href=\"#p/{b}/b/{bid}\" data-page=\"{b}\" data-block=\"{bid}\">t</a> <a href=\"/p/{b}#{bid}\">u</a>"
    );
    write(&state, &ann, &a, "Plan", json!([{"type": "p", "indent": 0, "html": links}])).await?;
    let a_blocks = blocks_of(&state, page_id(&a)?).await?;
    let held = be::some!(a_blocks.first().map(|block| block.html.clone()), "A's paragraph")?;
    be::eq!(held.as_str(), links.as_str(), "A holds both links as written")?;

    let (status, answer) = call(&state, COPY, Some(&ann), json!({"id": a})).await?;
    be::eq!(status, StatusCode::OK, "the copy answers: {answer}")?;
    let a2 = id_of(&data_of(&answer)?)?;
    let rows = tree(&state, &ann).await?;
    let under_a2 = children(&rows, &a2);
    let b2 = be::some!(under_a2.first().cloned(), "B's copy under A's copy")?;
    let b2_blocks = blocks_of(&state, page_id(&b2)?).await?;
    let bid2 = be::some!(b2_blocks.first().map(|block| block.id.clone()), "B′'s block")?;
    be::ne!(bid2.as_str(), bid.as_str(), "B′'s block takes a new id")?;

    let a2_blocks = blocks_of(&state, page_id(&a2)?).await?;
    let para = be::some!(a2_blocks.first().map(|block| block.html.clone()), "A′'s paragraph")?;
    let want = format!(
        "<a href=\"#p/{b2}/b/{bid2}\" data-page=\"{b2}\" data-block=\"{bid2}\">t</a> <a href=\"/p/{b2}#{bid2}\">u</a>"
    );
    be::eq!(para.as_str(), want.as_str(), "both links name B′ and the id its block holds")?;
    Ok(())
}

/// A copy's history is its own: one version, one edit, by the member who copied.
///
/// Mutation this catches: the original's history carried over (two edits by Ann); the edit filed under the
/// original's author.
#[tokio::test]
#[ignore = "database"]
async fn a_copy_starts_a_history_of_its_own() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let (_, ann) = signed_in(pool, "history-ann").await?;
    let (bob_id, bob) = signed_in(pool, "history-bob").await?;
    let a = create(&state, &ann, None, None).await?;
    write(&state, &ann, &a, "Plan", json!([{"type": "p", "indent": 0, "html": "one"}])).await?;
    write(&state, &ann, &a, "Plan", json!([{"type": "p", "indent": 0, "html": "two"}])).await?;

    let (status, answer) = call(&state, COPY, Some(&bob), json!({"id": a})).await?;
    be::eq!(status, StatusCode::OK, "the copy answers: {answer}")?;
    let a2 = page_id(&id_of(&data_of(&answer)?)?)?;
    be::eq!(text(&data_of(&answer)?, "title").as_str(), "Plan", "no title given keeps the original's")?;
    let versions = state.rooms.journal().versions(a2, None, 10).await?;
    be::eq!(versions.len(), 1, "one version")?;
    let version = be::some!(versions.first(), "the copy's version")?;
    be::eq!((version.first_seq, version.last_seq), (1, 1), "of one edit, the first")?;
    let authors: Vec<UserId> = version.authors.iter().map(|author| author.id).collect();
    be::eq!(authors, vec![bob_id], "by the member who copied alone")?;
    Ok(())
}

/// Each refusal answers by name and writes nothing; the page limit is 200, inclusive.
///
/// Mutation this catches: the limit off by one either way; a refusal answered as `internal_error`; anything
/// written before a refusal (a row or a head left behind).
#[tokio::test]
#[ignore = "database"]
async fn refusals_answer_by_name_and_write_nothing() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let (ann_id, ann) = signed_in(pool, "refuse-ann").await?;

    let before = counts(pool).await?;
    let unknown = PageId::generate().0.to_string();
    let (_, answer) = call(&state, COPY, Some(&ann), json!({"id": unknown})).await?;
    be::eq!(code_of(&answer)?.as_str(), "not_found", "an unknown page")?;
    be::eq!(counts(pool).await?, before, "nothing written for an unknown page")?;

    let trashed = create(&state, &ann, None, None).await?;
    trash(&state, &ann, &trashed).await?;
    let before = counts(pool).await?;
    let (_, answer) = call(&state, COPY, Some(&ann), json!({"id": trashed})).await?;
    be::eq!(code_of(&answer)?.as_str(), "page_trashed", "a page in the trash")?;
    be::eq!(counts(pool).await?, before, "nothing written for a trashed page")?;

    let a = create(&state, &ann, None, None).await?;
    let a_page = page_id(&a)?;
    for _ in 0..199 {
        pages::create(pool, ann_id, Some(a_page), None).await?;
    }
    let (status, answer) = call(&state, COPY, Some(&ann), json!({"id": a})).await?;
    be::eq!(status, StatusCode::OK, "200 pages copy: {answer}")?;
    be::ok!(id_of(&data_of(&answer)?), "the answer is a page")?;

    pages::create(pool, ann_id, Some(a_page), None).await?;
    let before = counts(pool).await?;
    let (_, answer) = call(&state, COPY, Some(&ann), json!({"id": a})).await?;
    be::eq!(code_of(&answer)?.as_str(), "copy_too_large", "201 pages are too many")?;
    be::eq!(counts(pool).await?, before, "nothing written past the limit")?;
    Ok(())
}

/// A page under the copied one whose history cannot be read refuses the whole copy: no copy stands, not even
/// the ones read before it.
///
/// Mutation this catches: copies written page by page (a half copy left standing); the broken page skipped (a
/// copy that silently misses it).
#[tokio::test]
#[ignore = "database"]
async fn a_page_whose_history_cannot_be_read_leaves_no_copy() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let (ann_id, ann) = signed_in(pool, "broken-ann").await?;
    let a = create(&state, &ann, None, None).await?;
    let b = create(&state, &ann, Some(&a), None).await?;
    write(&state, &ann, &a, "Plan", json!([{"type": "p", "indent": 0, "html": "one"}])).await?;
    let b_page = page_id(&b)?;
    sqlx::query("INSERT INTO page_heads (page_id, last_seq) VALUES ($1, 1)").bind(b_page.0).execute(pool).await?;
    sqlx::query("INSERT INTO edits (page_id, seq, author_id, at, payload) VALUES ($1, 1, $2, now(), '\\xff00')")
        .bind(b_page.0)
        .bind(ann_id.0)
        .execute(pool)
        .await?;

    let before = counts(pool).await?;
    let (_, answer) = call(&state, COPY, Some(&ann), json!({"id": a})).await?;
    be::eq!(code_of(&answer)?.as_str(), "internal_error", "a history that cannot be read")?;
    be::eq!(counts(pool).await?, before, "no copy stands, not even A's")?;
    Ok(())
}

/// A set whose texts pass the byte limit in a table's cells is refused as it is read, before a page read after it:
/// here the page under it cannot be read at all, so a refusal that waited for every original would answer that fault.
///
/// Mutation this catches: a table's cells left out of the running count (the refusal comes only after every original
/// is read, and the broken page answers first); the count checked after the loop instead of inside it.
#[tokio::test]
#[ignore = "database"]
async fn a_copy_past_the_limit_in_table_cells_is_refused_before_the_rest_is_read() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let (ann_id, ann) = signed_in(pool, "early-ann").await?;
    let a = create(&state, &ann, None, None).await?;
    let b = create(&state, &ann, Some(&a), None).await?;
    let long = "x".repeat(300);
    let cells = json!([{"html": long}, {"html": long}]);
    let table = json!({
        "type": "table",
        "indent": 0,
        "html": "",
        "table": {"cols": [{}, {}], "rows": [{"cells": cells}, {"cells": cells}]},
    });
    write(&state, &ann, &a, "", json!([table])).await?;
    let b_page = page_id(&b)?;
    sqlx::query("INSERT INTO page_heads (page_id, last_seq) VALUES ($1, 1)").bind(b_page.0).execute(pool).await?;
    sqlx::query("INSERT INTO edits (page_id, seq, author_id, at, payload) VALUES ($1, 1, $2, now(), '\\xff00')")
        .bind(b_page.0)
        .bind(ann_id.0)
        .execute(pool)
        .await?;

    let before = counts(pool).await?;
    let limits = CopyLimits { pages: 200, bytes: 1000, rows: pages::databases::ROWS_MAX };
    let journal = state.rooms.journal();
    let (original, top) = (page_id(&a)?, PageId::generate());
    let copied = copy_page_within(pool, journal.as_ref(), ann_id, original, top, CopyAs::duplicate(None), limits).await;
    let report = be::err!(copied, "four cells of 300 bytes pass a limit of 1000")?;
    be::sure!(report.unwrap_ref::<CopyTooLarge>().is_some(), "refused by size, before the broken page: {report:?}")?;
    be::eq!(counts(pool).await?, before, "nothing written")?;
    Ok(())
}

/// A failure inside the write transaction, after the copies' rows are placed and the first copy's edit is
/// appended, leaves no copy: no row, no head, no edit.
///
/// Mutation this catches: a commit right after `place_copies`; a copy's edit appended outside the transaction
/// (in a transaction of its own).
#[tokio::test]
#[ignore = "database"]
async fn a_failure_inside_the_write_leaves_no_copy() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let (_, ann) = signed_in(pool, "atomic-ann").await?;
    let (bob_id, bob) = signed_in(pool, "atomic-bob").await?;
    let a = create(&state, &ann, None, None).await?;
    let b = create(&state, &ann, Some(&a), None).await?;
    write(&state, &ann, &a, "Plan", json!([{"type": "p", "indent": 0, "html": "one"}])).await?;
    write(&state, &ann, &b, "Child", json!([{"type": "p", "indent": 0, "html": "kid"}])).await?;
    sqlx::query(
        "CREATE FUNCTION refuse_second_edit() RETURNS trigger AS $$ BEGIN
           IF (SELECT count(*) FROM edits WHERE author_id = NEW.author_id) >= 1 THEN
             RAISE EXCEPTION 'refused by the test';
           END IF;
           RETURN NEW;
         END $$ LANGUAGE plpgsql",
    )
    .execute(pool)
    .await?;
    sqlx::query(
        "CREATE TRIGGER refuse_second_edit BEFORE INSERT ON edits FOR EACH ROW EXECUTE FUNCTION refuse_second_edit()",
    )
    .execute(pool)
    .await?;

    let before = counts(pool).await?;
    let rows_before = tree(&state, &ann).await?;
    let (_, answer) = call(&state, COPY, Some(&bob), json!({"id": a})).await?;
    be::eq!(code_of(&answer)?.as_str(), "internal_error", "the second copy's edit is refused")?;
    be::eq!(counts(pool).await?, before, "no copy's row or head stands")?;
    be::eq!(tree(&state, &ann).await?, rows_before, "the tree is as it was")?;
    let made: i64 =
        sqlx::query_scalar("SELECT count(*) FROM pages WHERE created_by = $1").bind(bob_id.0).fetch_one(pool).await?;
    be::eq!(made, 0, "no page made by the member who copied")?;
    let edits: i64 =
        sqlx::query_scalar("SELECT count(*) FROM edits WHERE author_id = $1").bind(bob_id.0).fetch_one(pool).await?;
    be::eq!(edits, 0, "not even the first copy's edit stands")?;

    sqlx::query("DROP TRIGGER refuse_second_edit ON edits").execute(pool).await?;
    sqlx::query("DROP FUNCTION refuse_second_edit()").execute(pool).await?;
    Ok(())
}

/// How many times each step of the byte-limit test copies: a copy's size varies by a few bytes with the length
/// of its random client id (a shorter one about once in 16 copies), so one copy cannot pin the boundary.
const TRIES: usize = 4;

/// The bytes of the one edit the copy `id` holds.
async fn stored_size(pool: &PgPool, id: PageId) -> erris::Result<usize> {
    let size: i32 = sqlx::query_scalar("SELECT octet_length(payload) FROM edits WHERE page_id = $1")
        .bind(id.0)
        .fetch_one(pool)
        .await?;
    be::ok!(usize::try_from(size), "a stored size is not negative")
}

/// Copies `original` as `by`, held to 200 pages and `bytes`: the stored size of the copy, or `None` when it is
/// refused as too large, having written nothing.
async fn copy_within(
    state: &State,
    pool: &PgPool,
    by: UserId,
    original: PageId,
    bytes: usize,
) -> erris::Result<Option<usize>> {
    let before = counts(pool).await?;
    let limits = CopyLimits { pages: 200, bytes, rows: pages::databases::ROWS_MAX };
    let journal = state.rooms.journal();
    let top = PageId::generate();
    let copied = copy_page_within(pool, journal.as_ref(), by, original, top, CopyAs::duplicate(None), limits).await;
    match copied {
        Ok(_) => Ok(Some(stored_size(pool, top).await?)),
        Err(report) => {
            be::sure!(report.unwrap_ref::<CopyTooLarge>().is_some(), "refused as too large: {report:?}")?;
            be::eq!(counts(pool).await?, before, "nothing written past the byte limit")?;
            Ok(None)
        }
    }
}

/// A copy one byte past the byte limit is refused whole, and one of exactly the limit stands.
///
/// Mutation this catches: the byte check deleted; `>` turned into `>=`; the check moved after the commit (a
/// refusal that leaves rows behind).
#[tokio::test]
#[ignore = "database"]
async fn a_copy_past_the_byte_limit_is_refused_whole() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let (ann_id, ann) = signed_in(pool, "bytes-ann").await?;
    let a = create(&state, &ann, None, None).await?;
    let blocks = json!([
        {"type": "p", "indent": 0, "html": "one"},
        {"type": "p", "indent": 0, "html": "two"},
        {"type": "p", "indent": 0, "html": "three"},
    ]);
    write(&state, &ann, &a, "Plan", blocks).await?;
    let a_page = page_id(&a)?;

    // `n`: the size of a copy whose client id takes its full length, the largest of a few copies.
    let mut n = 0;
    for _ in 0..TRIES {
        let size = copy_within(&state, pool, ann_id, a_page, COPY_LIMITS.bytes).await?;
        n = n.max(be::some!(size, "D-030's limits copy a few blocks")?);
    }

    let mut refused = 0;
    for _ in 0..TRIES {
        let outcome = copy_within(&state, pool, ann_id, a_page, n - 1).await?;
        match outcome {
            None => refused += 1,
            Some(size) => be::lt!(size, n, "a copy that stands past the limit")?,
        }
    }
    be::ne!(refused, 0, "a copy one byte past the limit is refused")?;

    let mut exact = 0;
    for _ in 0..TRIES {
        let size = copy_within(&state, pool, ann_id, a_page, n).await?;
        let size = be::some!(size, "a copy within the limit stands")?;
        be::le!(size, n, "a copy no larger than the largest measured")?;
        if size == n {
            exact += 1;
        }
    }
    be::ne!(exact, 0, "a copy of exactly the limit stands")?;
    Ok(())
}
