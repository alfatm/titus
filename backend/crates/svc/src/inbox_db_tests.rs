//! `InboxService` over a real PostgreSQL, through the same router a browser hits: the session guard, the JSON
//! envelope with its field names, and whose Inbox each operation reads and marks; a member picked in a page's text,
//! told and read; and the members a comment names, as `CommentsService` answers them. They carry
//! `#[ignore = "database"]` and run under `just test-db`.

use crate::pages_db_tests::{call, code_of, data_of, member, state_on};
use axum::http::StatusCode;
use erris::be;
use erris::prelude::*;
use serde_json::{Value, json};
use testkit::Database;

/// The paths the contract mounts the operations on.
const LIST: &str = "/v1/api/pages/inbox";
const SET_THREAD_READ: &str = "/v1/api/pages/thread/read/set";
const SET_READ: &str = "/v1/api/pages/inbox/read/set";
const COMMENTS: &str = "/v1/api/pages/page/comments";
const CREATE: &str = "/v1/api/pages/page/thread/create";
const REPLY: &str = "/v1/api/pages/thread/comment/create";

/// The text at `pointer` in `value`, or a refusal naming what was there instead.
fn text_at(value: &Value, pointer: &str) -> erris::Result<String> {
    let text = value.pointer(pointer).and_then(Value::as_str);
    be::some!(text.map(str::to_owned), "`{pointer}` is a text: {value}")
}

/// The number at `pointer` in `value`, or a refusal naming what was there instead.
fn number_at(value: &Value, pointer: &str) -> erris::Result<i64> {
    let number = value.pointer(pointer).and_then(Value::as_i64);
    be::some!(number, "`{pointer}` is a number: {value}")
}

/// The flag at `pointer` in `value`, or a refusal naming what was there instead.
fn flag_at(value: &Value, pointer: &str) -> erris::Result<bool> {
    let flag = value.pointer(pointer).and_then(Value::as_bool);
    be::some!(flag, "`{pointer}` is a flag: {value}")
}

/// How many items the array at `pointer` holds, or a refusal naming what was there instead.
fn len_at(value: &Value, pointer: &str) -> erris::Result<usize> {
    let items = value.pointer(pointer).and_then(Value::as_array);
    be::some!(items.map(Vec::len), "`{pointer}` is an array: {value}")
}

/// The `data` of a `200` answer to `path`.
async fn answered(state: &crate::State, path: &str, token: Option<&str>, body: Value) -> erris::Result<Value> {
    let (status, envelope) = be::ok!(call(state, path, token, body).await, "{path} answers")?;
    be::eq!(status, StatusCode::OK, "{path} answers 200: {envelope}")?;
    data_of(&envelope)
}

/// Ann starts a thread, Ben replies naming her: Ann's Inbox answers the entry with every field by its generated name
/// and `unread` 1, Ben's answers nothing. Ben reading Ann's thread, and naming her entry in his own *Mark all as
/// read*, changes nothing of hers; her own `setThreadRead` and `setRead` answer her Inbox as it stands after them. An
/// anonymous browser is refused all three with the guard's `401`.
///
/// Mutation this catches: the service not mounted (`404`) or not guarded (a stranger reads); the member taken from
/// the input or from anyone but the session (Ben's reads would mark Ann's entries, or answer her Inbox); a field of
/// the wrong name.
#[tokio::test]
#[ignore = "database"]
async fn the_inbox_walks_the_wire() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = be::ok!(member(pool, "Inbox-Ann").await, "Ann signs in")?;
    let ben = be::ok!(member(pool, "Inbox-Ben").await, "Ben signs in")?;
    let ann_token = be::ok!(auth::session::issue(pool, ann, 1).await, "Ann's session")?;
    let ben_token = be::ok!(auth::session::issue(pool, ben, 1).await, "Ben's session")?;
    let ann_token = Some(ann_token.as_str());
    let ben_token = Some(ben_token.as_str());
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let page = be::ok!(pages::create(pool, ann, None, None).await, "a page")?;

    let anonymous = [
        (LIST, json!({})),
        (SET_THREAD_READ, json!({"thread_id": page.id.0})),
        (SET_READ, json!({"through": page.id.0})),
    ];
    for (path, body) in anonymous {
        let (status, envelope) = be::ok!(call(&state, path, None, body).await, "the guard answers")?;
        be::eq!(status, StatusCode::UNAUTHORIZED, "{path} refuses the anonymous")?;
        be::eq!(code_of(&envelope)?.as_str(), "unauthorized", "with the guard's code")?;
    }

    let body = json!({"page_id": page.id.0, "block_id": "blk-1", "body": "Ann asks"});
    let thread = answered(&state, CREATE, ann_token, body).await?;
    let thread_id = text_at(&thread, "/id")?;
    let body = json!({"thread_id": thread_id, "body": format!("@[{}] look", ann.0)});
    let thread = answered(&state, REPLY, ben_token, body).await?;
    let reply_id = text_at(&thread, "/comments/1/id")?;

    let inbox = answered(&state, LIST, ann_token, json!({})).await?;
    be::eq!(number_at(&inbox, "/unread")?, 1, "Ann has one unread entry: {inbox}")?;
    be::eq!(len_at(&inbox, "/entries")?, 1, "and one shown")?;
    let entry_id = text_at(&inbox, "/entries/0/id")?;
    be::eq!(text_at(&inbox, "/entries/0/comment_id")?, reply_id, "about Ben's reply")?;
    be::eq!(text_at(&inbox, "/entries/0/thread_id")?, thread_id, "in her thread")?;
    be::eq!(text_at(&inbox, "/entries/0/page_id")?, page.id.0.to_string(), "on the page")?;
    be::sure!(inbox.pointer("/entries/0/page_title").and_then(Value::as_str).is_some(), "titled: {inbox}")?;
    be::sure!(inbox.pointer("/entries/0/page_icon").is_none(), "with no icon: {inbox}")?;
    be::eq!(text_at(&inbox, "/entries/0/block_id")?.as_str(), "blk-1", "on its block")?;
    be::sure!(inbox.pointer("/entries/0/quote").is_none(), "with no quote: {inbox}")?;
    be::eq!(text_at(&inbox, "/entries/0/author/id")?, ben.0.to_string(), "written by Ben")?;
    be::eq!(text_at(&inbox, "/entries/0/author/name")?.as_str(), "Member Inbox-Ben", "named")?;
    be::eq!(text_at(&inbox, "/entries/0/excerpt")?, format!("@[{}] look", ann.0), "the text as it reads")?;
    be::eq!(text_at(&inbox, "/entries/0/mentions/0/id")?, ann.0.to_string(), "naming Ann")?;
    be::eq!(flag_at(&inbox, "/entries/0/mention")?, true, "a mention")?;
    be::sure!(text_at(&inbox, "/entries/0/told_at")?.ends_with('Z'), "told when, in UTC: {inbox}")?;
    be::eq!(flag_at(&inbox, "/entries/0/read")?, false, "unread")?;

    let theirs = answered(&state, LIST, ben_token, json!({})).await?;
    be::eq!(number_at(&theirs, "/unread")?, 0, "Ben is told of nothing he did: {theirs}")?;
    be::eq!(len_at(&theirs, "/entries")?, 0, "and shown nothing")?;

    let theirs = answered(&state, SET_THREAD_READ, ben_token, json!({"thread_id": thread_id})).await?;
    be::eq!(len_at(&theirs, "/entries")?, 0, "Ben's read answers his own Inbox: {theirs}")?;
    let theirs = answered(&state, SET_READ, ben_token, json!({"through": entry_id})).await?;
    be::eq!(len_at(&theirs, "/entries")?, 0, "and so does his Mark all as read: {theirs}")?;
    let inbox = answered(&state, LIST, ann_token, json!({})).await?;
    be::eq!(number_at(&inbox, "/unread")?, 1, "neither read anything of Ann's: {inbox}")?;

    let inbox = answered(&state, SET_THREAD_READ, ann_token, json!({"thread_id": thread_id})).await?;
    be::eq!(number_at(&inbox, "/unread")?, 0, "Ann's read of the thread answers her Inbox after it: {inbox}")?;
    be::eq!(flag_at(&inbox, "/entries/0/read")?, true, "the entry read")?;

    let body = json!({"thread_id": thread_id, "body": "Ben again"});
    answered(&state, REPLY, ben_token, body).await?;
    let inbox = answered(&state, LIST, ann_token, json!({})).await?;
    be::eq!(number_at(&inbox, "/unread")?, 1, "a second reply is a new entry: {inbox}")?;
    be::eq!(flag_at(&inbox, "/entries/0/mention")?, false, "a reply in her thread, no mention")?;
    let newest = text_at(&inbox, "/entries/0/id")?;
    let inbox = answered(&state, SET_READ, ann_token, json!({"through": newest})).await?;
    be::eq!(number_at(&inbox, "/unread")?, 0, "her Mark all as read answers her Inbox after it: {inbox}")?;
    be::eq!(len_at(&inbox, "/entries")?, 2, "both entries still shown")?;
    be::eq!(flag_at(&inbox, "/entries/0/read")?, true, "the newest read")?;
    Ok(())
}

/// A comment answers the members its text names, each once, in the answers of `create`, `reply` and `list`; an id
/// no member has is left out, and a text naming nobody answers an empty list.
///
/// Mutation this catches: `mentions` left empty in one of the answers; an id no member has answered as a member.
#[tokio::test]
#[ignore = "database"]
async fn a_comment_answers_whom_it_names() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = be::ok!(member(pool, "Named-Ann").await, "Ann signs in")?;
    let ben = be::ok!(member(pool, "Named-Ben").await, "Ben signs in")?;
    let ann_token = be::ok!(auth::session::issue(pool, ann, 1).await, "Ann's session")?;
    let ann_token = Some(ann_token.as_str());
    let ben_token = be::ok!(auth::session::issue(pool, ben, 1).await, "Ben's session")?;
    let ben_token = Some(ben_token.as_str());
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let page = be::ok!(pages::create(pool, ann, None, None).await, "a page")?;
    let nobody = uuid::Uuid::new_v4();

    let body = json!({"page_id": page.id.0, "body": format!("@[{}] and @[{}] again", ben.0, ben.0)});
    let thread = answered(&state, CREATE, ann_token, body).await?;
    be::eq!(len_at(&thread, "/comments/0/mentions")?, 1, "create answers Ben once: {thread}")?;
    be::eq!(text_at(&thread, "/comments/0/mentions/0/id")?, ben.0.to_string(), "by id")?;
    be::eq!(text_at(&thread, "/comments/0/mentions/0/name")?.as_str(), "Member Named-Ben", "and by name")?;
    let thread_id = text_at(&thread, "/id")?;

    let body = json!({"thread_id": thread_id, "body": format!("@[{nobody}] and @[{}]", ann.0)});
    let thread = answered(&state, REPLY, ben_token, body).await?;
    be::eq!(len_at(&thread, "/comments/1/mentions")?, 1, "reply answers Ann alone: {thread}")?;
    be::eq!(text_at(&thread, "/comments/1/mentions/0/id")?, ann.0.to_string(), "an id no member has is left out")?;

    let body = json!({"thread_id": thread_id, "body": "nobody named"});
    answered(&state, REPLY, ann_token, body).await?;
    let listed = answered(&state, COMMENTS, ann_token, json!({"id": page.id.0})).await?;
    be::eq!(text_at(&listed, "/0/comments/0/mentions/0/id")?, ben.0.to_string(), "list answers Ben: {listed}")?;
    be::eq!(text_at(&listed, "/0/comments/1/mentions/0/id")?, ann.0.to_string(), "and Ann")?;
    be::eq!(len_at(&listed, "/0/comments/2/mentions")?, 0, "and nobody for a text naming nobody")?;
    Ok(())
}

/// The paths of a name picked in a page's text.
const TELL: &str = "/v1/api/pages/block/mention/create";
const SET_BLOCK_READ: &str = "/v1/api/pages/block/read/set";

/// The next event `session` hears, within 5 s: the signal is sent as the write answers.
async fn heard<J: model::journal::Journal>(session: &mut collab::Session<J>) -> erris::Result<collab::Event> {
    let next = tokio::time::timeout(std::time::Duration::from_secs(5), session.next()).await;
    let next = be::ok!(next, "an event within 5 s")?;
    be::some!(next, "the session still stands")
}

/// The index's reading of `block` of `page` as the search indexer leaves it: `body`, naming `member`.
async fn indexed(
    pool: &sqlx::PgPool,
    page: uuid::Uuid,
    block: &str,
    body: &str,
    member: uuid::Uuid,
) -> erris::Result<()> {
    sqlx::query("INSERT INTO search_pages (page_id, indexed_seq) VALUES ($1, 0) ON CONFLICT (page_id) DO NOTHING")
        .bind(page)
        .execute(pool)
        .await?;
    sqlx::query("INSERT INTO search_blocks (page_id, block_id, pos, body) VALUES ($1, $2, $2, $3)")
        .bind(page)
        .bind(block)
        .bind(body)
        .execute(pool)
        .await?;
    sqlx::query("INSERT INTO block_people (page_id, block_id, member_id) VALUES ($1, $2, $3)")
        .bind(page)
        .bind(block)
        .bind(member)
        .execute(pool)
        .await?;
    Ok(())
}

/// Ben picks Ann in a block of page P while Ann's session sits on page Q: the answer names Ann, and her session hears
/// that her Inbox changed. Once the index holds her name there, her Inbox answers the entry with no comment and no
/// thread; her `setBlockRead` reads it, answers her Inbox after it and tells her session again. A pick on a page in the
/// trash answers `page_trashed`; an anonymous browser is refused both paths with `401`.
///
/// Mutation this catches: the service's new operations not mounted or not guarded; the signal sent to the caller
/// instead of the member picked (Ann's session would hear nothing), or not at all; the read not answering the Inbox
/// after it; a page's entry answered with a comment's ids; the trash's refusal swallowed or answered as another code.
#[tokio::test]
#[ignore = "database"]
async fn a_name_in_a_page_walks_the_wire() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = be::ok!(member(pool, "Pick-Ann").await, "Ann signs in")?;
    let ben = be::ok!(member(pool, "Pick-Ben").await, "Ben signs in")?;
    let ann_token = be::ok!(auth::session::issue(pool, ann, 1).await, "Ann's session")?;
    let ben_token = be::ok!(auth::session::issue(pool, ben, 1).await, "Ben's session")?;
    let ann_token = Some(ann_token.as_str());
    let ben_token = Some(ben_token.as_str());
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let picked = be::ok!(pages::create(pool, ben, None, None).await, "P, where Ann is picked")?;
    let elsewhere = be::ok!(pages::create(pool, ann, None, None).await, "Q, where Ann is")?;
    let mut session = be::ok!(state.rooms.join(elsewhere.id, ann).await, "Ann's session on Q")?;

    for (path, body) in [(TELL, json!({})), (SET_BLOCK_READ, json!({}))] {
        let (status, envelope) = be::ok!(call(&state, path, None, body).await, "the guard answers")?;
        be::eq!(status, StatusCode::UNAUTHORIZED, "{path} refuses the anonymous: {envelope}")?;
    }

    let body = json!({"page_id": picked.id.0, "block_id": "blk-1", "member_id": ann.0});
    let told = answered(&state, TELL, ben_token, body).await?;
    be::eq!(text_at(&told, "/member_id")?, ann.0.to_string(), "the answer names Ann: {told}")?;
    let event = heard(&mut session).await?;
    be::sure!(matches!(event, collab::Event::Inbox), "Ann's session on Q hears her Inbox changed: {event:?}")?;

    indexed(pool, picked.id.0, "blk-1", "ask Ann", ann.0).await?;
    let inbox = answered(&state, LIST, ann_token, json!({})).await?;
    be::eq!(number_at(&inbox, "/unread")?, 1, "Ann has one unread entry: {inbox}")?;
    be::sure!(inbox.pointer("/entries/0/comment_id").and_then(Value::as_str).is_none(), "no comment: {inbox}")?;
    be::sure!(inbox.pointer("/entries/0/thread_id").and_then(Value::as_str).is_none(), "no thread: {inbox}")?;
    be::eq!(text_at(&inbox, "/entries/0/page_id")?, picked.id.0.to_string(), "on P")?;
    be::eq!(text_at(&inbox, "/entries/0/block_id")?.as_str(), "blk-1", "on its block")?;
    be::eq!(text_at(&inbox, "/entries/0/author/id")?, ben.0.to_string(), "by Ben")?;
    be::eq!(text_at(&inbox, "/entries/0/excerpt")?.as_str(), "ask Ann", "the block's text")?;
    be::eq!(len_at(&inbox, "/entries/0/mentions")?, 0, "naming none")?;
    be::eq!(flag_at(&inbox, "/entries/0/mention")?, true, "a mention")?;

    let body = json!({"page_id": picked.id.0, "block_id": "blk-1"});
    let inbox = answered(&state, SET_BLOCK_READ, ann_token, body).await?;
    be::eq!(number_at(&inbox, "/unread")?, 0, "her read answers her Inbox after it: {inbox}")?;
    be::eq!(flag_at(&inbox, "/entries/0/read")?, true, "the entry read")?;
    let event = heard(&mut session).await?;
    be::sure!(matches!(event, collab::Event::Inbox), "and her session hears it: {event:?}")?;

    be::ok!(pages::trash(pool, picked.id, ben).await, "P goes to the trash")?;
    let body = json!({"page_id": picked.id.0, "block_id": "blk-1", "member_id": ann.0});
    let (status, envelope) = be::ok!(call(&state, TELL, ben_token, body).await, "the pick answers")?;
    be::eq!(status, StatusCode::OK, "a refusal answers 200: {envelope}")?;
    be::eq!(code_of(&envelope)?.as_str(), "page_trashed", "a page in the trash")?;
    Ok(())
}

/// The path `upcoming` is mounted on.
const UPCOMING: &str = "/v1/api/pages/inbox/upcoming";

/// A reminder of `member` in `block` of `page` at `at`, about `date`, as the search indexer leaves it.
async fn reminded(
    pool: &sqlx::PgPool,
    page: uuid::Uuid,
    block: &str,
    member: uuid::Uuid,
    at: &str,
    date: &str,
) -> erris::Result<()> {
    sqlx::query("INSERT INTO search_pages (page_id, indexed_seq) VALUES ($1, 0) ON CONFLICT (page_id) DO NOTHING")
        .bind(page)
        .execute(pool)
        .await?;
    sqlx::query(
        "INSERT INTO search_blocks (page_id, block_id, pos, body) VALUES ($1, $2, $2, 'call the printer')
         ON CONFLICT (page_id, block_id) DO NOTHING",
    )
    .bind(page)
    .bind(block)
    .execute(pool)
    .await?;
    sqlx::query(
        "INSERT INTO block_reminders (page_id, block_id, member_id, at, date, pending)
         VALUES ($1, $2, $3, $4::timestamptz, $5, true)",
    )
    .bind(page)
    .bind(block)
    .bind(member)
    .bind(at)
    .bind(date)
    .execute(pool)
    .await?;
    Ok(())
}

/// Ann's reminder told shows on the wire with no author and its date; her reminder still to come is answered by
/// `upcoming` with every field by its generated name and its moment in ISO-8601 UTC; Ben's `upcoming` answers none of
/// hers; an anonymous browser is refused.
///
/// Mutation this catches: `upcoming` not mounted or not guarded; the member taken from anyone but the session; the
/// author answered for a reminder, or the date left out; the moment not written as ISO-8601 UTC.
#[tokio::test]
#[ignore = "database"]
async fn a_reminder_walks_the_wire() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = be::ok!(member(pool, "Remind-Ann").await, "Ann signs in")?;
    let ben = be::ok!(member(pool, "Remind-Ben").await, "Ben signs in")?;
    let ann_token = be::ok!(auth::session::issue(pool, ann, 1).await, "Ann's session")?;
    let ben_token = be::ok!(auth::session::issue(pool, ben, 1).await, "Ben's session")?;
    let ann_token = Some(ann_token.as_str());
    let ben_token = Some(ben_token.as_str());
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let page = be::ok!(pages::create(pool, ann, None, None).await, "a page")?;

    let (status, envelope) = be::ok!(call(&state, UPCOMING, None, json!({})).await, "the guard answers")?;
    be::eq!(status, StatusCode::UNAUTHORIZED, "the anonymous refused: {envelope}")?;

    reminded(pool, page.id.0, "blk-1", ann.0, "2000-01-01 10:00+00", "2000-01-01T11:00").await?;
    reminded(pool, page.id.0, "blk-2", ann.0, "2199-01-01 10:00+00", "2199-01-01").await?;
    be::ok!(pages::inbox::remind_due(pool, 10).await, "the reminder whose moment came is told")?;
    let inbox = answered(&state, LIST, ann_token, json!({})).await?;
    be::eq!(number_at(&inbox, "/unread")?, 1, "one entry: {inbox}")?;
    be::sure!(inbox.pointer("/entries/0/author").is_none_or(Value::is_null), "sent by nobody: {inbox}")?;
    be::eq!(text_at(&inbox, "/entries/0/remind_date")?.as_str(), "2000-01-01T11:00", "about its date")?;
    be::eq!(flag_at(&inbox, "/entries/0/mention")?, false, "no mention")?;

    let upcoming = answered(&state, UPCOMING, ann_token, json!({})).await?;
    be::eq!(len_at(&upcoming, "")?, 1, "one still to come: {upcoming}")?;
    be::eq!(text_at(&upcoming, "/0/page_id")?, page.id.0.to_string(), "on the page")?;
    be::eq!(text_at(&upcoming, "/0/page_title")?, page.title, "by its title")?;
    be::eq!(text_at(&upcoming, "/0/block_id")?.as_str(), "blk-2", "on its block")?;
    be::eq!(text_at(&upcoming, "/0/date")?.as_str(), "2199-01-01", "about its date")?;
    be::eq!(text_at(&upcoming, "/0/remind_at")?.as_str(), "2199-01-01T10:00:00.000Z", "its moment")?;
    be::eq!(text_at(&upcoming, "/0/excerpt")?.as_str(), "call the printer", "the block's text")?;
    let upcoming = answered(&state, UPCOMING, ben_token, json!({})).await?;
    be::eq!(len_at(&upcoming, "")?, 0, "Ben has none: {upcoming}")?;
    Ok(())
}
