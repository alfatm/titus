//! `CommentsService` over a real PostgreSQL, through the same router a browser hits: the session guard, the JSON
//! envelope with its field names, the declared codes, and the nullable answer of the last delete. They carry
//! `#[ignore = "database"]` and run under `just test-db`.

use crate::pages_db_tests::{call, code_of, data_of, member, state_on};
use axum::http::StatusCode;
use erris::be;
use erris::prelude::*;
use serde_json::{Value, json};
use testkit::Database;

/// The paths the contract mounts the operations on.
const LIST: &str = "/v1/api/pages/page/comments";
const CREATE: &str = "/v1/api/pages/page/thread/create";
const REPLY: &str = "/v1/api/pages/thread/comment/create";
const SET_BODY: &str = "/v1/api/pages/comment/body/set";
const DELETE: &str = "/v1/api/pages/comment/delete";
const SET_RESOLVED: &str = "/v1/api/pages/thread/resolved/set";

/// The text at `pointer` in `value`, or a refusal naming what was there instead.
fn text_at(value: &Value, pointer: &str) -> erris::Result<String> {
    let text = value.pointer(pointer).and_then(Value::as_str);
    be::some!(text.map(str::to_owned), "`{pointer}` is a text: {value}")
}

/// Ann starts a thread on a block, Ben replies, Ann changes her text, Ben resolves, and the list answers every field
/// by its generated name; a block id that is none and an empty body are `comment_invalid`; Ben's delete of Ann's
/// comment is `comment_not_yours`; once both are deleted the last delete answers `200` with `data` present and
/// `null`. An anonymous browser is refused `list` and `create` with the guard's `401`.
///
/// Mutation this catches: the service not mounted (`404`) or not guarded (a stranger reads or writes); the author
/// taken from anywhere but the session (Ben's reply would not be his); a code of the wrong name.
#[tokio::test]
#[ignore = "database"]
async fn comments_walk_the_wire() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = be::ok!(member(pool, "Comments-Ann").await, "Ann signs in")?;
    let ben = be::ok!(member(pool, "Comments-Ben").await, "Ben signs in")?;
    let ann_token = be::ok!(auth::session::issue(pool, ann, 1).await, "Ann's session")?;
    let ben_token = be::ok!(auth::session::issue(pool, ben, 1).await, "Ben's session")?;
    let ann_token = Some(ann_token.as_str());
    let ben_token = Some(ben_token.as_str());
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let page = be::ok!(pages::create(pool, ann, None, None).await, "a page")?;

    for (path, body) in [(LIST, json!({"id": page.id.0})), (CREATE, json!({"page_id": page.id.0, "body": "x"}))] {
        let (status, envelope) = be::ok!(call(&state, path, None, body).await, "the guard answers")?;
        be::eq!(status, StatusCode::UNAUTHORIZED, "{path} refuses the anonymous")?;
        be::eq!(code_of(&envelope)?.as_str(), "unauthorized", "with the guard's code")?;
    }

    let body = json!({"page_id": page.id.0, "block_id": "blk-1", "body": "Ann asks"});
    let (status, answer) = be::ok!(call(&state, CREATE, ann_token, body).await, "Ann's create answers")?;
    be::eq!(status, StatusCode::OK, "with 200")?;
    let thread = be::ok!(data_of(&answer), "and the thread")?;
    let thread_id = text_at(&thread, "/id")?;
    let hers = text_at(&thread, "/comments/0/id")?;
    be::eq!(text_at(&thread, "/comments/0/author/id")?, ann.0.to_string(), "the author is the session's member")?;

    let body = json!({"thread_id": thread_id, "body": "Ben answers"});
    let (_, answer) = be::ok!(call(&state, REPLY, ben_token, body).await, "Ben's reply answers")?;
    let thread = be::ok!(data_of(&answer), "and the thread")?;
    be::eq!(text_at(&thread, "/comments/1/author/id")?, ben.0.to_string(), "the reply is Ben's")?;
    let his = text_at(&thread, "/comments/1/id")?;

    let body = json!({"comment_id": hers, "body": "Ann asks again"});
    let (_, answer) = be::ok!(call(&state, SET_BODY, ann_token, body).await, "Ann's edit answers")?;
    be::ok!(data_of(&answer), "with the thread")?;
    let body = json!({"thread_id": thread_id, "resolved": true});
    let (_, answer) = be::ok!(call(&state, SET_RESOLVED, ben_token, body).await, "Ben's resolve answers")?;
    be::ok!(data_of(&answer), "with the thread")?;

    let (_, answer) = be::ok!(call(&state, LIST, ann_token, json!({"id": page.id.0})).await, "the list answers")?;
    let listed = be::ok!(data_of(&answer), "with the threads")?;
    be::eq!(text_at(&listed, "/0/id")?, thread_id, "the thread")?;
    be::eq!(text_at(&listed, "/0/block_id")?.as_str(), "blk-1", "on its block")?;
    be::sure!(listed.pointer("/0/quote").is_none(), "with no quote: {listed}")?;
    be::sure!(listed.pointer("/0/resolved_at").and_then(Value::as_str).is_some(), "resolved: {listed}")?;
    be::eq!(text_at(&listed, "/0/resolved_by/name")?.as_str(), "Member Comments-Ben", "by Ben, named")?;
    be::eq!(text_at(&listed, "/0/comments/0/body")?.as_str(), "Ann asks again", "Ann's new text")?;
    be::eq!(text_at(&listed, "/0/comments/0/author/name")?.as_str(), "Member Comments-Ann", "named")?;
    be::sure!(listed.pointer("/0/comments/0/created_at").and_then(Value::as_str).is_some(), "written when")?;
    be::sure!(listed.pointer("/0/comments/0/edited_at").and_then(Value::as_str).is_some(), "edited when")?;
    be::sure!(listed.pointer("/0/comments/1/edited_at").is_none(), "Ben's never edited: {listed}")?;

    let refusals = [
        (CREATE, ann_token, json!({"page_id": page.id.0, "block_id": "a b", "body": "x"}), "comment_invalid"),
        (CREATE, ann_token, json!({"page_id": page.id.0, "body": ""}), "comment_invalid"),
        (DELETE, ben_token, json!({"comment_id": hers}), "comment_not_yours"),
    ];
    for (path, token, body, code) in refusals {
        let (status, envelope) = be::ok!(call(&state, path, token, body).await, "the refusal answers")?;
        be::eq!(status, StatusCode::OK, "a refusal the logic reached answers 200")?;
        be::eq!(code_of(&envelope)?.as_str(), code, "{path} names its code")?;
    }

    let (_, answer) = be::ok!(call(&state, DELETE, ann_token, json!({"comment_id": hers})).await, "Ann deletes")?;
    be::ok!(data_of(&answer), "the thread is left with Ben's reply")?;
    let (status, answer) =
        be::ok!(call(&state, DELETE, ben_token, json!({"comment_id": his})).await, "Ben deletes his")?;
    be::eq!(status, StatusCode::OK, "the last delete answers 200")?;
    let data = be::ok!(data_of(&answer), "with `data` present")?;
    be::eq!(data, Value::Null, "and null: no thread is left")?;
    Ok(())
}
