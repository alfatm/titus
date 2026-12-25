//! `CommentsService` over a real PostgreSQL, through the same router a browser hits: the session guard, the JSON
//! envelope with its field names, the declared codes, and the nullable answer of the last delete. They carry
//! `#[ignore = "database"]` and run under `just test-db`.

use crate::pages_db_tests::{call, code_of, data_of, member, state_on};
use axum::http::StatusCode;
use erris::be;
use erris::prelude::*;
use model::id::{PageId, UserId};
use model::journal::{EditMeta, Journal};
use serde_json::{Value, json};
use testkit::Database;
use yrs::updates::decoder::Decode;
use yrs::{Any, Doc, GetString, Map, MapPrelim, Out, ReadTxn, TextPrelim, Transact, Update};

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

/// Writes each block `(id, html, deleted)` of type `p` into `page`, as one edit of `author` through the page's journal,
/// the way the page's room stores one; `deleted` marks a block deleted in the same edit.
async fn seed_blocks(
    state: &crate::State,
    page: PageId,
    author: UserId,
    seeds: &[(&str, &str, bool)],
) -> erris::Result<()> {
    let doc = Doc::new();
    let blocks = doc.get_or_insert_map("blocks");
    let update = {
        let mut txn = doc.transact_mut();
        for (id, html, deleted) in seeds {
            let entry = blocks.insert(&mut txn, *id, MapPrelim::default());
            entry.insert(&mut txn, "pos", "a0");
            entry.insert(&mut txn, "type", "p");
            entry.insert(&mut txn, "indent", Any::from(0_i64));
            entry.insert(&mut txn, "html", TextPrelim::new(*html));
            if *deleted {
                entry.insert(&mut txn, "deleted", true);
            }
        }
        txn.encode_update_v1()
    };
    state.rooms.journal().append(page, author, &update, EditMeta::default()).await
}

/// The text of block `id` of `page` as its journal replays.
async fn html_of(state: &crate::State, page: PageId, id: &str) -> erris::Result<String> {
    let updates = be::ok!(state.rooms.journal().load(page).await, "the journal holds the edits")?;
    let replayed = collab::state_at(page, &updates)?;
    let doc = Doc::new();
    let mut txn = doc.transact_mut();
    let decoded = be::ok!(Update::decode_v1(&replayed), "the page decodes")?;
    be::ok!(txn.apply_update(decoded), "the page applies")?;
    let root = be::some!(txn.get_map("blocks"), "the page holds blocks")?;
    let Some(Out::YMap(entry)) = root.get(&txn, id) else {
        return Err(erris::report!(format!("the page holds no block {id}")));
    };
    let Some(Out::YText(text)) = entry.get(&txn, "html") else {
        return Err(erris::report!(format!("block {id} holds no text")));
    };
    Ok(text.get_string(&txn))
}

/// Ann wrote `abcd`; Ben comments on `bc` through the wire: the answer is the thread with its quote and Ben's comment,
/// the page's journal replays `bc` marked with the thread's id, the page's history stays one version of Ann's alone,
/// and `list` answers the thread.
///
/// Mutation this catches: a field of the range named otherwise (the range ignored, a thread with no quote); the edit
/// filed as an ordinary one (Ben listed in the version, or a second version opened).
#[tokio::test]
#[ignore = "database"]
async fn a_comment_on_text_walks_the_wire() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = be::ok!(member(pool, "Text-Ann").await, "Ann signs in")?;
    let ben = be::ok!(member(pool, "Text-Ben").await, "Ben signs in")?;
    let ben_token = be::ok!(auth::session::issue(pool, ben, 1).await, "Ben's session")?;
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let page = be::ok!(pages::create(pool, ann, None, None).await, "Ann's page")?;
    seed_blocks(&state, page.id, ann, &[("b1", "abcd", false)]).await?;

    let body = json!({
        "page_id": page.id.0,
        "block_id": "b1",
        "body": "Why these two?",
        "range": {"start": 1, "end": 3, "text": "bc"},
    });
    let (status, answer) = be::ok!(call(&state, CREATE, Some(ben_token.as_str()), body).await, "Ben's create answers")?;
    be::eq!(status, StatusCode::OK, "with 200")?;
    let thread = be::ok!(data_of(&answer), "and the thread: {answer}")?;
    let thread_id = text_at(&thread, "/id")?;
    be::eq!(text_at(&thread, "/block_id")?.as_str(), "b1", "on its block")?;
    be::eq!(text_at(&thread, "/quote")?.as_str(), "bc", "quoting the text")?;
    be::eq!(text_at(&thread, "/comments/0/body")?.as_str(), "Why these two?", "with Ben's comment")?;
    be::eq!(text_at(&thread, "/comments/0/author/id")?, ben.0.to_string(), "by Ben")?;

    let html = html_of(&state, page.id, "b1").await?;
    be::eq!(html, format!("a<span data-comment=\"{thread_id}\">bc</span>d"), "the page reads the mark")?;
    let authors: Vec<Vec<uuid::Uuid>> =
        sqlx::query_scalar("SELECT authors FROM versions WHERE page_id = $1 ORDER BY first_seq")
            .bind(page.id.0)
            .fetch_all(pool)
            .await?;
    be::eq!(authors, vec![vec![ann.0]], "one version, Ann's alone")?;

    let (_, answer) =
        be::ok!(call(&state, LIST, Some(ben_token.as_str()), json!({"id": page.id.0})).await, "the list answers")?;
    let listed = be::ok!(data_of(&answer), "with the threads")?;
    be::eq!(text_at(&listed, "/0/id")?, thread_id, "the thread")?;
    be::eq!(text_at(&listed, "/0/quote")?.as_str(), "bc", "with its quote")?;
    Ok(())
}

/// Ben comments on Ann's words naming her, and the thread cannot be read back once the room stored it (a trigger of the
/// test's own deletes the comment as it is inserted): the answer is a failure, yet Ann's session on another page hears
/// that her Inbox changed, since her entry stands.
///
/// Mutation this catches: the Inbox told only after the thread is read back (a stored entry nobody is told of).
#[tokio::test]
#[ignore = "database"]
async fn a_comment_on_text_not_read_back_still_tells_whom_it_names() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = be::ok!(member(pool, "Unread-Ann").await, "Ann signs in")?;
    let ben = be::ok!(member(pool, "Unread-Ben").await, "Ben signs in")?;
    let ben_token = be::ok!(auth::session::issue(pool, ben, 1).await, "Ben's session")?;
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let page = be::ok!(pages::create(pool, ann, None, None).await, "Ann's page")?;
    let elsewhere = be::ok!(pages::create(pool, ann, None, None).await, "where Ann is")?;
    seed_blocks(&state, page.id, ann, &[("b1", "abcd", false)]).await?;
    let mut session = be::ok!(state.rooms.join(elsewhere.id, ann).await, "Ann's session")?;
    sqlx::query(
        "CREATE FUNCTION hide_new_comment() RETURNS trigger AS $$ BEGIN
           UPDATE comments SET deleted_at = clock_timestamp() WHERE id = NEW.id;
           RETURN NULL;
         END $$ LANGUAGE plpgsql",
    )
    .execute(pool)
    .await?;
    sqlx::query(
        "CREATE TRIGGER hide_new_comment AFTER INSERT ON comments FOR EACH ROW EXECUTE FUNCTION hide_new_comment()",
    )
    .execute(pool)
    .await?;

    let body = json!({
        "page_id": page.id.0,
        "block_id": "b1",
        "body": format!("@[{}] why these two?", ann.0),
        "range": {"start": 1, "end": 3, "text": "bc"},
    });
    let (_, answer) = be::ok!(call(&state, CREATE, Some(ben_token.as_str()), body).await, "Ben's create answers")?;
    be::eq!(code_of(&answer)?.as_str(), "not_found", "the thread cannot be read back: {answer}")?;
    let told: i64 =
        sqlx::query_scalar("SELECT count(*) FROM inbox WHERE user_id = $1").bind(ann.0).fetch_one(pool).await?;
    be::eq!(told, 1, "Ann's entry stands")?;
    let next = tokio::time::timeout(std::time::Duration::from_secs(5), session.next()).await;
    let event = be::some!(be::ok!(next, "an event within 5 s")?, "the session still stands")?;
    be::sure!(matches!(event, collab::Event::Inbox), "Ann's session hears her Inbox changed: {event:?}")?;
    Ok(())
}

/// Each refusal of a comment on text answers its code: text that reads otherwise `comment_text_changed`, a deleted
/// block `not_found`, a range without a block, a row without a column, an end not past the start and a blank text
/// `comment_invalid`, a page in the trash `page_trashed`. After them all, no thread and no comment stand, and the
/// page holds its one edit.
///
/// Mutation this catches: a check made after the write (a thread or an edit left behind by a refusal); a refusal
/// answered under another code.
#[tokio::test]
#[ignore = "database"]
async fn a_comment_on_changed_text_is_refused_by_name() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = be::ok!(member(pool, "Refused-Ann").await, "Ann signs in")?;
    let token = be::ok!(auth::session::issue(pool, ann, 1).await, "Ann's session")?;
    let token = Some(token.as_str());
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let page = be::ok!(pages::create(pool, ann, None, None).await, "Ann's page")?;
    seed_blocks(&state, page.id, ann, &[("b1", "abcd", false), ("gone", "abcd", true)]).await?;

    let on = |block: Option<&str>, range: Value| {
        let mut body = json!({"page_id": page.id.0, "body": "Why?", "range": range});
        if let (Some(block), Some(fields)) = (block, body.as_object_mut()) {
            fields.insert("block_id".to_owned(), json!(block));
        }
        body
    };
    let refusals = [
        (on(Some("b1"), json!({"start": 1, "end": 3, "text": "zz"})), "comment_text_changed"),
        (on(Some("gone"), json!({"start": 1, "end": 3, "text": "bc"})), "not_found"),
        (on(None, json!({"start": 1, "end": 3, "text": "bc"})), "comment_invalid"),
        (on(Some("b1"), json!({"row": "r1", "start": 1, "end": 3, "text": "bc"})), "comment_invalid"),
        (on(Some("b1"), json!({"start": 3, "end": 3, "text": "bc"})), "comment_invalid"),
        (on(Some("b1"), json!({"start": 1, "end": 3, "text": " \n"})), "comment_invalid"),
    ];
    for (body, code) in refusals {
        let (status, envelope) = be::ok!(call(&state, CREATE, token, body.clone()).await, "the refusal answers")?;
        be::eq!(status, StatusCode::OK, "a refusal the logic reached answers 200")?;
        be::eq!(code_of(&envelope)?.as_str(), code, "{body} names its code")?;
    }
    be::ok!(pages::trash(pool, page.id, ann).await, "Ann trashes the page")?;
    let body = on(Some("b1"), json!({"start": 1, "end": 3, "text": "bc"}));
    let (_, envelope) = be::ok!(call(&state, CREATE, token, body).await, "the refusal answers")?;
    be::eq!(code_of(&envelope)?.as_str(), "page_trashed", "a page in the trash takes no comment")?;

    let threads: i64 = sqlx::query_scalar("SELECT count(*) FROM comment_threads").fetch_one(pool).await?;
    let comments: i64 = sqlx::query_scalar("SELECT count(*) FROM comments").fetch_one(pool).await?;
    let edits: i64 =
        sqlx::query_scalar("SELECT count(*) FROM edits WHERE page_id = $1").bind(page.id.0).fetch_one(pool).await?;
    be::eq!((threads, comments), (0, 0), "no thread and no comment stand")?;
    be::eq!(edits, 1, "the page holds its one edit and nothing more")?;
    Ok(())
}

/// Ann comments on block `b1` of S and on its words `bc` over the wire; Ben moves the block, its marked text with it,
/// into T through `blocks/create` with `from`: S then lists nothing, and T lists both threads on the block's new id,
/// the text's with its quote. Ben's reply by the thread's id is taken, and T lists it.
///
/// Mutation this catches: `from` lost on the way to the journal (both threads stay on S); the text's mark not read
/// (its thread stays on S); a reply answering for the page the thread left.
#[tokio::test]
#[ignore = "database"]
async fn a_moved_blocks_thread_is_listed_and_answered_where_it_went() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = be::ok!(member(pool, "Moved-Ann").await, "Ann signs in")?;
    let ben = be::ok!(member(pool, "Moved-Ben").await, "Ben signs in")?;
    let ann_token = be::ok!(auth::session::issue(pool, ann, 1).await, "Ann's session")?;
    let ben_token = be::ok!(auth::session::issue(pool, ben, 1).await, "Ben's session")?;
    let ann_token = Some(ann_token.as_str());
    let ben_token = Some(ben_token.as_str());
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let source = be::ok!(pages::create(pool, ann, None, None).await, "S")?;
    let target = be::ok!(pages::create(pool, ann, None, None).await, "T")?;
    seed_blocks(&state, source.id, ann, &[("b1", "abcd", false)]).await?;

    let body = json!({"page_id": source.id.0, "block_id": "b1", "body": "On the block"});
    let (_, answer) = be::ok!(call(&state, CREATE, ann_token, body).await, "Ann's comment on the block answers")?;
    let on_block = text_at(&be::ok!(data_of(&answer), "with the thread: {answer}")?, "/id")?;
    let body = json!({
        "page_id": source.id.0,
        "block_id": "b1",
        "body": "On the words",
        "range": {"start": 1, "end": 3, "text": "bc"},
    });
    let (_, answer) = be::ok!(call(&state, CREATE, ann_token, body).await, "Ann's comment on the words answers")?;
    let on_text = text_at(&be::ok!(data_of(&answer), "with the thread: {answer}")?, "/id")?;
    let html = html_of(&state, source.id, "b1").await?;

    let blocks = json!([{"type": "p", "indent": 0, "html": html, "from": {"page_id": source.id.0, "block_id": "b1"}}]);
    let write = json!({"id": target.id.0, "blocks": blocks});
    let (_, answer) =
        be::ok!(call(&state, "/v1/api/pages/page/blocks/create", ben_token, write).await, "Ben's move answers")?;
    be::ok!(data_of(&answer), "the move is written: {answer}")?;
    let moved: String =
        sqlx::query_scalar("SELECT to_block FROM block_forwards WHERE from_page = $1 AND from_block = 'b1'")
            .bind(source.id.0)
            .fetch_one(pool)
            .await?;
    be::eq!(html_of(&state, target.id, &moved).await?, html, "the block stands in T, its mark with it")?;

    let (_, answer) = be::ok!(call(&state, LIST, ann_token, json!({"id": source.id.0})).await, "S's list answers")?;
    be::eq!(be::ok!(data_of(&answer), "with the threads")?, json!([]), "S lists nothing")?;
    let (_, answer) = be::ok!(call(&state, LIST, ann_token, json!({"id": target.id.0})).await, "T's list answers")?;
    let listed = be::ok!(data_of(&answer), "with the threads")?;
    be::eq!(text_at(&listed, "/0/id")?, on_block, "the block's thread, first")?;
    be::eq!(text_at(&listed, "/0/block_id")?, moved, "on the block's new id")?;
    be::eq!(text_at(&listed, "/1/id")?, on_text, "the words' thread")?;
    be::eq!(text_at(&listed, "/1/block_id")?, moved, "on the block's new id too")?;
    be::eq!(text_at(&listed, "/1/quote")?.as_str(), "bc", "with its quote")?;

    let body = json!({"thread_id": on_block, "body": "Ben answers in T"});
    let (_, answer) = be::ok!(call(&state, REPLY, ben_token, body).await, "Ben's reply answers")?;
    be::ok!(data_of(&answer), "with the thread: {answer}")?;
    let (_, answer) = be::ok!(call(&state, LIST, ann_token, json!({"id": target.id.0})).await, "T's list answers")?;
    let listed = be::ok!(data_of(&answer), "with the threads")?;
    be::eq!(text_at(&listed, "/0/comments/1/body")?.as_str(), "Ben answers in T", "T lists Ben's reply")?;
    Ok(())
}
