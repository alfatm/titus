//! `TasksService` over a real PostgreSQL, through the same router a browser hits: the session guard, the JSON envelope
//! with its field names, whose tasks *mine* reads, a tick written as one edit of the page by the caller and seen by the
//! next list at once, and each refusal by name. They carry `#[ignore = "database"]` and run under `just test-db`.

use crate::pages_db_tests::{call, code_of, data_of, member, state_on};
use axum::http::StatusCode;
use erris::prelude::*;
use erris::{WrapReport, be};
use model::id::{PageId, UserId};
use model::journal::{EditMeta, Journal};
use serde_json::{Value, json};
use sqlx::PgPool;
use testkit::Database;
use yrs::updates::decoder::Decode;
use yrs::{Any, Doc, Map, MapPrelim, Out, ReadTxn, StateVector, TextPrelim, Transact, Update};

/// The paths the contract mounts the operations on.
const LIST: &str = "/v1/api/tasks";
const SET_DONE: &str = "/v1/api/tasks/done/set";

/// One block of a test page: id (its position too), type, text.
type TestBlock<'a> = (&'a str, &'a str, &'a str);

/// Writes a page document of `blocks`, locked when asked, as one edit of `author`, and reads it into the index.
async fn write_page(
    state: &crate::State,
    page: PageId,
    author: UserId,
    blocks: &[TestBlock<'_>],
    locked: bool,
) -> erris::Result<()> {
    let doc = Doc::new();
    let root = doc.get_or_insert_map("blocks");
    let page_map = doc.get_or_insert_map("page");
    {
        let mut txn = doc.transact_mut();
        for (id, kind, html) in blocks {
            let entry = root.insert(&mut txn, *id, MapPrelim::default());
            entry.insert(&mut txn, "pos", *id);
            entry.insert(&mut txn, "type", *kind);
            entry.insert(&mut txn, "html", TextPrelim::new(*html));
        }
        if locked {
            page_map.insert(&mut txn, "locked", true);
        }
    }
    let update = doc.transact().encode_state_as_update_v1(&StateVector::default());
    let journal = state.rooms.journal();
    journal.append(page, author, &update, EditMeta::default()).await?;
    search::index::reindex(&state.pool, journal.as_ref(), page).await?;
    Ok(())
}

async fn edit_count(pool: &PgPool, page: PageId) -> erris::Result<i64> {
    let held = sqlx::query_scalar("SELECT count(*) FROM edits WHERE page_id = $1").bind(page.0).fetch_one(pool).await?;
    erris::Result::Ok(held)
}

async fn last_author(pool: &PgPool, page: PageId) -> erris::Result<uuid::Uuid> {
    let author = sqlx::query_scalar("SELECT author_id FROM edits WHERE page_id = $1 ORDER BY seq DESC LIMIT 1")
        .bind(page.0)
        .fetch_one(pool)
        .await?;
    erris::Result::Ok(author)
}

/// The block's `checked` as the page's stored history reads it.
async fn stored_checked(state: &crate::State, page: PageId, block: &str) -> erris::Result<Option<Out>> {
    let updates = state.rooms.journal().load(page).await?;
    let replayed = collab::state_at(page, &updates)?;
    let doc = Doc::new();
    let decoded = Update::decode_v1(&replayed).wrap_report(format_args!("the replayed state decodes"))?;
    doc.transact_mut().apply_update(decoded).wrap_report(format_args!("the replayed state applies"))?;
    let root = doc.get_or_insert_map("blocks");
    let txn = doc.transact();
    let Some(Out::YMap(map)) = root.get(&txn, block) else {
        return Err(erris::report!("the block {block} is no map"));
    };
    Ok(map.get(&txn, "checked"))
}

/// The `data` of a `200` answer to `path`.
async fn answered(state: &crate::State, path: &str, token: Option<&str>, body: Value) -> erris::Result<Value> {
    let (status, envelope) = be::ok!(call(state, path, token, body).await, "{path} answers")?;
    be::eq!(status, StatusCode::OK, "{path} answers 200: {envelope}")?;
    data_of(&envelope)
}

/// The code a refused call to `path` answers.
async fn refused(state: &crate::State, path: &str, token: Option<&str>, body: Value) -> erris::Result<String> {
    let (_, envelope) = be::ok!(call(state, path, token, body).await, "{path} answers")?;
    code_of(&envelope)
}

/// The block ids of a list's answer, in its order.
fn blocks_of(list: &Value) -> Vec<String> {
    let tasks = list.get("tasks").and_then(Value::as_array).cloned().unwrap_or_default();
    tasks.iter().filter_map(|task| task.get("block_id").and_then(Value::as_str).map(str::to_owned)).collect()
}

/// Ann's page holds a to-do naming her, dated, and one naming nobody. *Mine* answers Ann hers with every field by its
/// generated name, and Ben nothing. Ben ticks Ann's to-do: one edit, his, stands, the document holds the tick, and the
/// next list — before the indexer reads the page again — has it among the ticked and not among the open. The same
/// tick again answers and writes nothing; unticking writes one more edit. An anonymous browser is refused both
/// operations with the guard's `401`.
///
/// Mutation this catches: the service not mounted or not guarded; *mine* read from anyone but the session; the tick
/// written under another author or not into the document; the index not told (the next list would still show it
/// open); an edit stored for a tick already standing.
#[tokio::test]
#[ignore = "database"]
async fn tasks_walk_the_wire() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = be::ok!(member(pool, "Tasks-Ann").await, "Ann signs in")?;
    let ben = be::ok!(member(pool, "Tasks-Ben").await, "Ben signs in")?;
    let ann_token = be::ok!(auth::session::issue(pool, ann, 1).await, "Ann's session")?;
    let ben_token = be::ok!(auth::session::issue(pool, ben, 1).await, "Ben's session")?;
    let ann_token = Some(ann_token.as_str());
    let ben_token = Some(ben_token.as_str());
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let page = be::ok!(pages::create(pool, ann, None, None).await, "a page")?;
    let hers = format!(
        "Call <span data-person=\"{ann}\">@Ann</span> <span data-date=\"2026-12-26T15:00\">2026-12-26 15:00</span>"
    );
    write_page(&state, page.id, ann, &[("b1", "todo", hers.as_str()), ("b2", "todo", "Other")], false).await?;

    for (path, body) in [(LIST, json!({"done": false, "mine": false, "limit": 10})), (SET_DONE, json!({}))] {
        let (status, _) = be::ok!(call(&state, path, None, body).await, "the guard answers")?;
        be::eq!(status, StatusCode::UNAUTHORIZED, "{path} refuses an anonymous browser")?;
    }

    let mine = answered(&state, LIST, ann_token, json!({"done": false, "mine": true, "limit": 10})).await?;
    be::eq!(mine.get("total").and_then(Value::as_i64), Some(1), "Ann has one: {mine}")?;
    let task = be::some!(mine.pointer("/tasks/0").cloned(), "her task: {mine}")?;
    be::eq!(task.get("page_id").and_then(Value::as_str), Some(page.id.0.to_string().as_str()), "its page")?;
    be::eq!(task.get("block_id").and_then(Value::as_str), Some("b1"), "its block")?;
    be::eq!(task.get("text").and_then(Value::as_str), Some("Call @Ann 2026-12-26 15:00"), "its text")?;
    be::eq!(task.get("due").and_then(Value::as_str), Some("2026-12-26T15:00"), "its day")?;
    be::eq!(task.get("done").and_then(Value::as_bool), Some(false), "not ticked")?;
    be::eq!(task.pointer("/people/0/name").and_then(Value::as_str), Some("Member Tasks-Ann"), "whose: {task}")?;
    be::sure!(task.get("page_title").is_some(), "the page's title: {task}")?;
    let bens = answered(&state, LIST, ben_token, json!({"done": false, "mine": true, "limit": 10})).await?;
    be::eq!(blocks_of(&bens), Vec::<String>::new(), "Ben has none")?;

    let tick = json!({"page_id": page.id.0, "block_id": "b1", "done": true});
    let done = answered(&state, SET_DONE, ben_token, tick.clone()).await?;
    be::eq!(done.get("done").and_then(Value::as_bool), Some(true), "the answer says ticked: {done}")?;
    be::eq!(edit_count(pool, page.id).await?, 2, "one edit more")?;
    be::eq!(last_author(pool, page.id).await?, ben.0, "and it is Ben's")?;
    let checked = stored_checked(&state, page.id, "b1").await?;
    be::sure!(matches!(checked, Some(Out::Any(Any::Bool(true)))), "the document holds the tick")?;

    let open = answered(&state, LIST, ann_token, json!({"done": false, "mine": false, "limit": 10})).await?;
    be::eq!(blocks_of(&open), vec!["b2".to_owned()], "no longer open")?;
    let ticked = answered(&state, LIST, ann_token, json!({"done": true, "mine": false, "limit": 10})).await?;
    be::eq!(blocks_of(&ticked), vec!["b1".to_owned()], "among the ticked at once")?;

    answered(&state, SET_DONE, ben_token, tick).await?;
    be::eq!(edit_count(pool, page.id).await?, 2, "the same tick writes nothing")?;
    let untick = json!({"page_id": page.id.0, "block_id": "b1", "done": false});
    answered(&state, SET_DONE, ann_token, untick).await?;
    be::eq!(edit_count(pool, page.id).await?, 3, "unticking writes one edit")?;
    be::sure!(stored_checked(&state, page.id, "b1").await?.is_none(), "and takes the tick away")?;
    Ok(())
}

/// Each refusal by name, and none of them writes: a page that does not exist, a block that is none, a paragraph
/// `not_found`; a locked page `page_locked`; a page in the trash `page_trashed`; a list asked for 0 or 5 001 tasks
/// `limit_out_of_range`, and under a page that does not exist `not_found`.
///
/// Mutation this catches: a refusal answered `internal_error` or a wrong code; the lock not read; a refused tick that
/// wrote; the limit unchecked.
#[tokio::test]
#[ignore = "database"]
async fn tasks_refuse_by_name_and_write_nothing() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = be::ok!(member(pool, "Tasks-Refused-Ann").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, ann, 1).await, "a live session")?;
    let token = Some(token.as_str());
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let page = be::ok!(pages::create(pool, ann, None, None).await, "a page")?;
    write_page(&state, page.id, ann, &[("b1", "todo", "Call"), ("p1", "p", "Text")], false).await?;
    let locked = be::ok!(pages::create(pool, ann, None, None).await, "a locked page")?;
    write_page(&state, locked.id, ann, &[("b1", "todo", "Call")], true).await?;

    let nowhere = PageId::generate().0;
    let cases = [
        (nowhere, "b1", "not_found"),
        (page.id.0, "nope", "not_found"),
        (page.id.0, "p1", "not_found"),
        (locked.id.0, "b1", "page_locked"),
    ];
    for (id, block, code) in cases {
        let body = json!({"page_id": id, "block_id": block, "done": true});
        be::eq!(refused(&state, SET_DONE, token, body).await?.as_str(), code, "{block} on {id}")?;
    }
    be::eq!(edit_count(pool, page.id).await?, 1, "nothing written on the page")?;
    be::eq!(edit_count(pool, locked.id).await?, 1, "nothing written on the locked page")?;

    be::ok!(pages::trash(pool, page.id, ann).await, "the page goes to the trash")?;
    let body = json!({"page_id": page.id.0, "block_id": "b1", "done": true});
    be::eq!(refused(&state, SET_DONE, token, body).await?.as_str(), "page_trashed", "a page in the trash")?;
    be::eq!(edit_count(pool, page.id).await?, 1, "and nothing written")?;

    for limit in [0, 5_001] {
        let body = json!({"done": false, "mine": false, "limit": limit});
        be::eq!(refused(&state, LIST, token, body).await?.as_str(), "limit_out_of_range", "a limit of {limit}")?;
    }
    let body = json!({"done": false, "mine": false, "page_id": nowhere, "limit": 10});
    be::eq!(refused(&state, LIST, token, body).await?.as_str(), "not_found", "a page to list under that is none")?;
    Ok(())
}
