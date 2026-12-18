//! `RecentService` over a real PostgreSQL, through the same router a browser hits: the session guard, the
//! JSON envelope, the declared codes. The opens are noted straight through `pages::recent::note_opened` —
//! the same call the co-editing handshake makes — so these tests read exactly the list a socket leaves
//! behind. They carry `#[ignore = "database"]` and run under `just test-db`.

use crate::pages_db_tests::{call, code_of, data_of, member, state_on};
use erris::be;
use erris::prelude::*;
use serde_json::{Value, json};
use testkit::Database;

/// The path the contract mounts the list on.
const LIST: &str = "/v1/api/pages/recent";

/// The `page.id` of every entry of one Recent answer, in the order it answered them.
fn ids_of(data: &Value) -> erris::Result<Vec<String>> {
    let rows = be::some!(data.as_array(), "the list answers an array: {data}")?;
    let mut ids = Vec::new();
    for row in rows {
        let page = be::some!(row.get("page"), "a Recent entry carries its page: {row}")?;
        let id = be::some!(page.get("id").and_then(Value::as_str), "and the page carries its id: {page}")?;
        ids.push(id.to_owned());
    }
    Ok(ids)
}

/// The `openedAt` of the first Recent entry, sure it is told as the contract tells a moment: ISO-8601 UTC
/// to the millisecond — a `.` with three digits, then `Z`.
fn opened_at_of(first: &Value) -> erris::Result<String> {
    let told =
        be::some!(first.get("opened_at").and_then(Value::as_str), "a Recent entry tells when it was opened: {first}")?;
    let tail = be::some!(told.strip_suffix('Z'), "`{told}` is UTC: it ends in `Z`")?;
    let (_clock, millis) = be::some!(tail.rsplit_once('.'), "`{told}` carries a millisecond point")?;
    let three = millis.len() == 3 && millis.bytes().all(|byte| byte.is_ascii_digit());
    be::sure!(three, "`{told}` tells milliseconds to three digits")?;
    Ok(told.to_owned())
}

/// Opening A, then B, answers `[B, A]` over the wire with the page in the tree's shape and its open time in
/// the contract's form; a `limit` of one keeps only the newest.
///
/// Mutation this catches: the service not mounted (the path answers `404`); the member taken from anywhere
/// but the session (a body of `{}` would read nobody's list, or the wrong one); the time told wrong.
#[tokio::test]
#[ignore = "database"]
async fn recent_walks_the_wire() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = be::ok!(member(pool, "Recent-Ann").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, ann, 1).await, "a live session")?;
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let a = be::ok!(pages::create(pool, ann, None, None).await, "a page")?;
    let b = be::ok!(pages::create(pool, ann, None, None).await, "another page")?;
    be::ok!(pages::recent::note_opened(pool, ann, a.id).await, "A is opened")?;
    be::ok!(pages::recent::note_opened(pool, ann, b.id).await, "B is opened")?;

    let (status, answer) = be::ok!(call(&state, LIST, Some(token.as_str()), json!({})).await, "the list answers")?;
    be::eq!(status, axum::http::StatusCode::OK, "a list the logic reached answers 200")?;
    let data = be::ok!(data_of(&answer), "and its entries")?;
    let ids = be::ok!(ids_of(&data), "in order")?;
    be::eq!(ids.as_slice(), [b.id.0.to_string(), a.id.0.to_string()], "the newest open leads")?;
    let rows = be::some!(data.as_array(), "the answer is an array")?;
    let first = be::some!(rows.first(), "the newest entry stands")?;
    be::ok!(opened_at_of(first), "and its moment is told as the contract tells one")?;

    let (_, answer) =
        be::ok!(call(&state, LIST, Some(token.as_str()), json!({"limit": 1})).await, "a limited list answers")?;
    let data = be::ok!(data_of(&answer), "and its entries")?;
    let ids = be::ok!(ids_of(&data), "in order")?;
    be::eq!(ids.as_slice(), [b.id.0.to_string()], "one page: the newest open")?;
    Ok(())
}

/// A limit outside one to fifty is refused by name — zero, fifty-one, the negative — and the bounds one
/// and fifty answer plain.
///
/// Mutation this catches: an off-by-one bound (a 50 refused or a 0 admitted); a refusal answered as
/// `internal_error` instead of its declared code.
#[tokio::test]
#[ignore = "database"]
async fn recent_refuses_a_limit_out_of_range() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = be::ok!(member(pool, "Limit-Ann").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, ann, 1).await, "a live session")?;
    let state = be::ok!(state_on(pool), "the state rides the test database")?;

    for limit in [0, 51, -1] {
        let (status, envelope) =
            be::ok!(call(&state, LIST, Some(token.as_str()), json!({"limit": limit})).await, "the refusal answers")?;
        be::eq!(status, axum::http::StatusCode::OK, "a refusal the logic reached answers 200")?;
        be::eq!(code_of(&envelope)?.as_str(), "limit_out_of_range", "and names its own code, not `internal_error`")?;
    }
    for limit in [1, 50] {
        let (_, answer) =
            be::ok!(call(&state, LIST, Some(token.as_str()), json!({"limit": limit})).await, "the bound answers")?;
        be::ok!(data_of(&answer), "and {limit} is inside one to fifty")?;
    }
    Ok(())
}

/// The list refuses a browser that came without a session — `401` and the guard's `unauthorized` — before
/// the handler reads the body.
///
/// Mutation this catches: the service mounted without the session guard — any stranger would read a
/// member's own list.
#[tokio::test]
#[ignore = "database"]
async fn recent_refuses_a_browser_without_a_session() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let (status, envelope) = be::ok!(call(&state, LIST, None, json!({})).await, "the guard answers")?;
    be::eq!(status, axum::http::StatusCode::UNAUTHORIZED, "the list refuses the anonymous")?;
    be::eq!(code_of(&envelope)?.as_str(), "unauthorized", "and names the guard's code")?;
    Ok(())
}
