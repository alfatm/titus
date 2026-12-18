//! `FavoritesService` over a real PostgreSQL, through the same router a browser hits: the session guard, the
//! JSON envelope, the declared codes. The marks are set straight through the wire operations themselves.
//! They carry `#[ignore = "database"]` and run under `just test-db`.

use crate::pages_db_tests::{call, code_of, data_of, member, state_on};
use erris::be;
use erris::prelude::*;
use serde_json::{Value, json};
use testkit::Database;

/// The paths the contract mounts the operations on.
const LIST: &str = "/v1/api/pages/favorites";
const SET: &str = "/v1/api/pages/page/favorite/set";
const SET_PLACE: &str = "/v1/api/pages/favorite/place/set";

/// The `id` of every page of one Favorites answer, in the order it answered them.
fn ids_of(data: &Value) -> erris::Result<Vec<String>> {
    let rows = be::some!(data.as_array(), "the list answers an array: {data}")?;
    let mut ids = Vec::new();
    for row in rows {
        let id = be::some!(row.get("id").and_then(Value::as_str), "a page carries its id: {row}")?;
        ids.push(id.to_owned());
    }
    Ok(ids)
}

/// Marking two pages over the wire answers the list in order, `setPlace` answers the new order, a mark of a
/// page the trash holds answers `page_trashed`, and the service refuses a browser without a session with the
/// guard's `401`.
///
/// Mutation this catches: a service not mounted (the paths answer `404`); the member taken from anywhere but
/// the session (a body naming another member's page would pass); a write answering the list before the
/// change; the service mounted without the session guard (a stranger would read a member's own list).
#[tokio::test]
#[ignore = "database"]
async fn favorites_walk_the_wire() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = be::ok!(member(pool, "Favorites-Ann").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, ann, 1).await, "a live session")?;
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let a = be::ok!(pages::create(pool, ann, None, None).await, "a page")?;
    let b = be::ok!(pages::create(pool, ann, None, None).await, "another page")?;

    let (status, answer) = be::ok!(
        call(&state, SET, Some(token.as_str()), json!({"page_id": a.id.0, "favorite": true})).await,
        "the mark answers"
    )?;
    be::eq!(status, axum::http::StatusCode::OK, "a mark the logic reached answers 200")?;
    let ids = be::ok!(ids_of(&be::ok!(data_of(&answer), "and its list")?), "in order")?;
    be::eq!(ids.as_slice(), [a.id.0.to_string()], "A is the only favourite")?;

    be::ok!(
        call(&state, SET, Some(token.as_str()), json!({"page_id": b.id.0, "favorite": true})).await,
        "the second mark answers"
    )?;
    let (_, answer) = be::ok!(call(&state, LIST, Some(token.as_str()), json!({})).await, "the list answers")?;
    let ids = be::ok!(ids_of(&be::ok!(data_of(&answer), "and its entries")?), "in order")?;
    be::eq!(ids.as_slice(), [a.id.0.to_string(), b.id.0.to_string()], "the marks stand in their order")?;

    let (_, answer) =
        be::ok!(call(&state, SET_PLACE, Some(token.as_str()), json!({"page_id": b.id.0})).await, "the move answers")?;
    let ids = be::ok!(ids_of(&be::ok!(data_of(&answer), "and its entries")?), "in order")?;
    be::eq!(ids.as_slice(), [b.id.0.to_string(), a.id.0.to_string()], "B stands first after the move")?;

    let trashed = be::ok!(pages::create(pool, ann, None, None).await, "a page to trash")?;
    be::ok!(pages::trash(pool, trashed.id, ann).await, "it goes to the trash")?;
    let (status, envelope) = be::ok!(
        call(&state, SET, Some(token.as_str()), json!({"page_id": trashed.id.0, "favorite": true})).await,
        "the refusal answers"
    )?;
    be::eq!(status, axum::http::StatusCode::OK, "a refusal the logic reached answers 200")?;
    be::eq!(code_of(&envelope)?.as_str(), "page_trashed", "naming the trash's code")?;

    let (status, envelope) = be::ok!(call(&state, LIST, None, json!({})).await, "the guard answers")?;
    be::eq!(status, axum::http::StatusCode::UNAUTHORIZED, "the list refuses the anonymous")?;
    be::eq!(code_of(&envelope)?.as_str(), "unauthorized", "and names the guard's code")?;
    Ok(())
}
