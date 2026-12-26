//! `PagesService` over a real PostgreSQL, through the same router a browser hits: the session guard, the
//! JSON envelope, the declared codes. They carry `#[ignore = "database"]` and run under `just test-db`.

use crate::{Cookies, State};
use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use erris::be;
use erris::prelude::*;
use model::id::{PageId, UserId};
use model::journal::Journal;
use oidc::Profile;
use serde_json::{Value, json};
use sqlx::PgPool;
use testkit::Database;
use tokio::sync::watch;
use tokio_util::task::TaskTracker;
use tower::ServiceExt;
use yrs::updates::decoder::Decode;
use yrs::{Any, Doc, GetString, Map, Number, Out, ReadTxn, Transact, Update};

/// The router state riding a real test database; the provider is configured but never asked.
pub(crate) fn state_on(pool: &PgPool) -> erris::Result<State> {
    let provider = oidc::Provider::configure(oidc::OidcConfig {
        issuer: "http://127.0.0.1:1/oidc".to_string(),
        client_id: "titus".to_string(),
        client_secret: None,
        redirect_url: "http://127.0.0.1:5173/v1/auth/callback".to_string(),
        token_endpoint_auth_method: None,
    })?;
    Ok(State {
        pool: pool.clone(),
        provider,
        cookies: Cookies::for_public_url("http://127.0.0.1:5173"),
        session_hours: 1,
        public_url: "http://127.0.0.1:5173".to_string(),
        rooms: crate::caller_tests::closed_rooms(pool)?,
        assets: crate::caller_tests::closed_assets()?,
        links: None,
        sockets: crate::SocketTimings::default(),
        stopping: watch::channel(false).1,
        sockets_live: TaskTracker::new(),
    })
}

/// The issuer the test accounts are signed in under.
const ISSUER: &str = "http://issuer.test";

/// A signed-in account with a known name.
pub(crate) async fn member(pool: &PgPool, subject: &str) -> erris::Result<UserId> {
    let profile = Profile {
        subject: subject.to_string(),
        email: Some(format!("{subject}@example")),
        email_verified: None,
        name: Some(format!("Member {subject}")),
        picture: None,
    };
    Ok(auth::sign_in::sign_in(pool, ISSUER, &profile).await?)
}

/// One call to the API: `POST` the body to `path`, as `token`'s member or as an anonymous browser, and read
/// the answer back as status plus parsed envelope.
pub(crate) async fn call(
    state: &State,
    path: &str,
    token: Option<&str>,
    body: Value,
) -> erris::Result<(StatusCode, Value)> {
    let mut builder = Request::builder().method("POST").uri(path).header(header::CONTENT_TYPE, "application/json");
    if let Some(token) = token {
        builder = builder.header(header::COOKIE, format!("titus_session={token}"));
    }
    let request = be::ok!(builder.body(Body::from(body.to_string())), "the request builds")?;
    let answer = crate::router(state.clone()).oneshot(request).await;
    let response = be::some!(answer.ok(), "the router answers")?;
    let status = response.status();
    let bytes = be::ok!(axum::body::to_bytes(response.into_body(), usize::MAX).await, "the body arrives")?;
    let envelope: Value = be::ok!(serde_json::from_slice(&bytes), "the body is the JSON envelope")?;
    Ok((status, envelope))
}

/// The `data` of a success envelope, or a refusal naming what the envelope actually carried.
pub(crate) fn data_of(envelope: &Value) -> erris::Result<Value> {
    let data = envelope.get("data");
    be::some!(data.cloned(), "a success envelope carries `data`, and only one: {envelope}")
}

/// The id of a page the wire just answered, as the text the next request feeds back.
fn id_of(page: &Value) -> erris::Result<String> {
    let id = page.get("id").and_then(Value::as_str);
    be::some!(id.map(str::to_owned), "the page answers with an id: {page}")
}

/// A text field, or empty where the field is absent — for fields a comparison proves present or absent
/// anyway.
fn text(page: &Value, field: &str) -> String {
    page.get(field).and_then(Value::as_str).unwrap_or_default().to_owned()
}

/// The code of a failure envelope's first error.
pub(crate) fn code_of(envelope: &Value) -> erris::Result<String> {
    let code = envelope
        .get("errors")
        .and_then(Value::as_array)
        .and_then(|errors| errors.first())
        .and_then(|first| first.get("code"))
        .and_then(Value::as_str);
    be::some!(code.map(str::to_owned), "a failure envelope carries a code: {envelope}")
}

/// The ids of a tree answer, in the order it answered them. The pages these tests make are all untitled —
/// a title is typed in the page's document, not on the wire (D-014) — so a row is named by its id.
fn ids_of(envelope: &Value) -> Vec<String> {
    envelope
        .get("data")
        .and_then(Value::as_array)
        .map(|rows| rows.iter().map(|row| text(row, "id")).collect())
        .unwrap_or_default()
}

/// Every operation on the pages API answers an anonymous browser with the guard's refusal — `401` and the
/// `unauthorized` code — before any of them reads the body.
///
/// Mutation this catches: the guard mounted on some operations only, or the guard answering 200 with an
/// empty success — either lets a signed-out browser read or write the tree.
#[tokio::test]
#[ignore = "database"]
async fn every_operation_refuses_a_browser_without_a_session() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let no_page = PageId::generate().0.to_string();
    for (path, body) in [
        ("/v1/api/pages/tree", json!({})),
        ("/v1/api/pages/page/get", json!({"id": no_page})),
        ("/v1/api/pages/page/create", json!({})),
        ("/v1/api/pages/page/place/set", json!({"id": no_page})),
        ("/v1/api/pages/page/delete", json!({"id": no_page})),
        ("/v1/api/pages/page/restore", json!({"id": no_page})),
        ("/v1/api/pages/page/blocks/create", json!({"id": no_page, "blocks": []})),
        ("/v1/api/pages/trash", json!({})),
        ("/v1/api/pages/search", json!({"query": "x"})),
        ("/v1/api/pages/tags", json!({})),
        ("/v1/api/pages/page/backlinks", json!({"id": no_page})),
        ("/v1/api/pages/blocks", json!({"refs": []})),
    ] {
        let (status, envelope) = be::ok!(call(&state, path, None, body).await, "the guard answers")?;
        be::eq!(status, StatusCode::UNAUTHORIZED, "`{path}` refuses the anonymous")?;
        be::eq!(code_of(&envelope)?.as_str(), "unauthorized", "and names the guard's code")?;
    }
    Ok(())
}

/// A signed-in member creates, sees and reorders through the wire: the creator is read off the session, the
/// fresh page answers untitled, the tree answers in position order, and `created_at` arrives ISO-8601 with a
/// millisecond field.
///
/// Mutation this catches: `create` trusting a creator from the body (it takes none — a planted id would
/// forge authorship), `create` answering a title of its own inventing (a page nobody named), `tree` ordering
/// by id instead of position, or the timestamp losing its `Z`.
#[tokio::test]
#[ignore = "database"]
async fn create_tree_and_move_walk_the_wire() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let user = be::ok!(member(pool, "pages-wire").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, user, 1).await, "a live session")?;
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let sign_in = Some(token.as_str());

    let (status, created) =
        be::ok!(call(&state, "/v1/api/pages/page/create", sign_in, json!({})).await, "create answers")?;
    be::eq!(status, StatusCode::OK, "a fresh page answers 200")?;
    let alpha = be::ok!(data_of(&created), "create answers its page")?;
    be::eq!(text(&alpha, "title").as_str(), "", "a page is created untitled: its title is typed in the page")?;
    let author = be::some!(alpha.get("created_by"), "the author object stands beside the page")?;
    be::eq!(text(author, "id").as_str(), user.0.to_string().as_str(), "the creator is the caller, by id")?;
    be::eq!(text(author, "name").as_str(), "Member pages-wire", "and named, from the member row")?;
    let created_at = text(&alpha, "created_at");
    be::sure!(
        created_at.contains('T') && created_at.ends_with('Z') && created_at.contains('.'),
        "`{created_at}` is ISO-8601 UTC to the millisecond"
    )?;
    let alpha_id = be::ok!(id_of(&alpha), "the first page's id")?;

    let (_, beta) = be::ok!(
        call(&state, "/v1/api/pages/page/create", sign_in, json!({"after_id": alpha_id})).await,
        "the second create answers",
    )?;
    let beta = be::ok!(data_of(&beta), "and its page")?;
    let beta_id = be::ok!(id_of(&beta), "the second page's id")?;
    be::sure!(
        text(&beta, "position") > text(&alpha, "position"),
        "the second stands after the first, by position key"
    )?;

    let (_, tree) = be::ok!(call(&state, "/v1/api/pages/tree", sign_in, json!({})).await, "tree answers")?;
    be::eq!(ids_of(&tree).as_slice(), [alpha_id.as_str(), beta_id.as_str()], "the tree answers in position order")?;

    be::ok!(
        call(
            &state,
            "/v1/api/pages/page/place/set",
            sign_in,
            json!({"id": beta_id, "parent_id": Value::Null, "after_id": Value::Null})
        )
        .await
        .map(|_| ()),
        "move answers",
    )?;
    let (_, tree) = be::ok!(call(&state, "/v1/api/pages/tree", sign_in, json!({})).await, "tree answers again")?;
    be::eq!(ids_of(&tree).as_slice(), [beta_id.as_str(), alpha_id.as_str()], "the moved page now leads the row")?;
    Ok(())
}

/// The only way a page is made carries no title, and the route that used to rename one in PostgreSQL alone
/// is no route at all: even a signed-in member with a well-formed body is answered `404`, not the guard's
/// `401` and no envelope code (D-014).
///
/// Mutation this catches: a `setTitle` handler left mounted beside the document's title (two writers of one
/// title, drifting apart offline or between two tabs — the very failure D-014 retires); or the route removed
/// from the SDL while the guard, not the router, is what answers `404` (the operation would live on for
/// every signed-in member).
#[tokio::test]
#[ignore = "database"]
async fn the_rename_route_is_gone_and_a_page_is_created_untitled() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let user = be::ok!(member(pool, "pages-no-rename").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, user, 1).await, "a live session")?;
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let sign_in = Some(token.as_str());

    let (_, created) = be::ok!(call(&state, "/v1/api/pages/page/create", sign_in, json!({})).await, "create answers")?;
    let page = be::ok!(data_of(&created), "and its page")?;
    be::eq!(text(&page, "title").as_str(), "", "the page arrives untitled")?;

    // The old route, asked straight: signed-in and well-formed, so only the absence of the route can answer.
    let request = be::ok!(
        Request::builder()
            .method("POST")
            .uri("/v1/api/pages/page/title/set")
            .header(header::CONTENT_TYPE, "application/json")
            .header(header::COOKIE, format!("titus_session={}", token.as_str()))
            .body(Body::from(json!({"id": page.get("id"), "title": "Renamed"}).to_string())),
        "the old route's request builds"
    )?;
    let answer = crate::router(state.clone()).oneshot(request).await;
    let response = be::some!(answer.ok(), "the router answers")?;
    be::eq!(response.status(), StatusCode::NOT_FOUND, "`setTitle` is no route, guard included")?;
    Ok(())
}

/// The trash, end to end on the wire: one member trashes another's page, the trash names who and when,
/// `get` still answers the trashed page, `restore` brings it back, and trashing a second time is refused.
///
/// Mutation this catches: `delete` recording the page's creator instead of the caller as the marker,
/// `trash` listing standing pages, or a double trash silently re-marking (the first member's mark
/// would vanish).
#[tokio::test]
#[ignore = "database"]
async fn the_trash_round_trip_names_the_member_and_the_moment() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ana = be::ok!(member(pool, "pages-ana").await, "the creator")?;
    let boris = be::ok!(member(pool, "pages-boris").await, "the other member")?;
    let ana_token = be::ok!(auth::session::issue(pool, ana, 1).await, "Ana's session")?;
    let boris_token = be::ok!(auth::session::issue(pool, boris, 1).await, "Boris's session")?;
    let state = be::ok!(state_on(pool), "the state rides the test database")?;

    let (_, created) = be::ok!(
        call(&state, "/v1/api/pages/page/create", Some(ana_token.as_str()), json!({})).await,
        "Ana makes the page",
    )?;
    let page = be::ok!(data_of(&created), "and its data")?;
    let id = be::ok!(id_of(&page), "the new id")?;

    let (_, trashed) = be::ok!(
        call(&state, "/v1/api/pages/page/delete", Some(boris_token.as_str()), json!({"id": id})).await,
        "Boris sends it to the trash",
    )?;
    be::eq!(
        text(&be::ok!(data_of(&trashed), "trash answers the same page")?, "id").as_str(),
        id.as_str(),
        "answered by id"
    )?;

    let (_, marked) =
        be::ok!(call(&state, "/v1/api/pages/trash", Some(ana_token.as_str()), json!({})).await, "the trash answers")?;
    let entry = be::some!(
        marked.get("data").and_then(Value::as_array).and_then(|rows| rows.first()).cloned(),
        "the trash holds the page: {marked}"
    )?;
    let entry_page = be::some!(entry.get("page"), "the entry carries the page")?;
    be::eq!(text(entry_page, "id").as_str(), id.as_str(), "listed by id")?;
    let marker = be::some!(entry.get("trashed_by"), "the entry names the marker")?;
    be::eq!(text(marker, "id").as_str(), boris.0.to_string().as_str(), "marked by Boris, not by Ana")?;
    be::eq!(text(marker, "name").as_str(), "Member pages-boris", "and named")?;
    be::sure!(text(&entry, "trashed_at").ends_with('Z'), "with an ISO-8601 mark")?;

    let (_, tree) =
        be::ok!(call(&state, "/v1/api/pages/tree", Some(ana_token.as_str()), json!({})).await, "the tree answers")?;
    let standing = tree.get("data").and_then(Value::as_array).map(Vec::len).unwrap_or(1);
    be::eq!(standing, 0, "the standing tree hides the trashed page")?;

    let (_, second) = be::ok!(
        call(&state, "/v1/api/pages/page/delete", Some(boris_token.as_str()), json!({"id": id})).await,
        "trashing it again answers",
    )?;
    be::eq!(code_of(&second)?.as_str(), "page_trashed", "and says it is already in the trash")?;

    let (_, gotten) = be::ok!(
        call(&state, "/v1/api/pages/page/get", Some(ana_token.as_str()), json!({"id": id})).await,
        "get answers"
    )?;
    be::eq!(
        text(&be::ok!(data_of(&gotten), "get still answers the trashed page")?, "id").as_str(),
        id.as_str(),
        "and it is that page"
    )?;

    be::ok!(
        call(&state, "/v1/api/pages/page/restore", Some(boris_token.as_str()), json!({"id": id})).await.map(|_| ()),
        "restore answers",
    )?;
    let (_, tree) = be::ok!(
        call(&state, "/v1/api/pages/tree", Some(ana_token.as_str()), json!({})).await,
        "the tree answers again"
    )?;
    be::eq!(ids_of(&tree).as_slice(), [id.as_str()], "the page stands again")?;
    Ok(())
}

/// The refusals the SDL declares, each answered by name: an id that is no page, a move under one's own
/// descendant, and a body the input type refuses outright.
///
/// Mutation this catches: a refusal mapped to `internal_error` (the web cannot branch on it), or the input
/// type not refusing a missing field (the operation would invent an id).
#[tokio::test]
#[ignore = "database"]
async fn each_declared_refusal_answers_by_name() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let user = be::ok!(member(pool, "pages-refusals").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, user, 1).await, "a live session")?;
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let sign_in = Some(token.as_str());

    let no_page = PageId::generate().0.to_string();
    let checks: Vec<(&str, Value, &str)> = vec![
        ("/v1/api/pages/page/get", json!({"id": no_page}), "not_found"),
        ("/v1/api/pages/page/delete", json!({"id": no_page}), "not_found"),
        ("/v1/api/pages/page/restore", json!({"id": no_page}), "not_found"),
        ("/v1/api/pages/page/get", json!({}), "invalid_body"),
        ("/v1/api/pages/page/place/set", json!({"id": no_page, "parent_id": no_page}), "not_found"),
        ("/v1/api/pages/page/create", json!({"parent_id": no_page}), "not_found"),
        ("/v1/api/pages/page/create", json!({"after_id": no_page}), "not_found"),
    ];
    for (path, body, code) in checks {
        let (_, envelope) = be::ok!(call(&state, path, sign_in, body).await, "the operation answers")?;
        be::eq!(code_of(&envelope)?.as_str(), code, "`{path}` answers `{code}`")?;
    }

    let (_, made) = be::ok!(call(&state, "/v1/api/pages/page/create", sign_in, json!({})).await, "a parent")?;
    let parent_id = be::ok!(id_of(&be::ok!(data_of(&made), "its data")?), "with an id")?;
    let (_, child) =
        be::ok!(call(&state, "/v1/api/pages/page/create", sign_in, json!({"parent_id": parent_id})).await, "a child",)?;
    let child_id = be::ok!(id_of(&be::ok!(data_of(&child), "its data")?), "with an id")?;

    let (_, cycle) = be::ok!(
        call(&state, "/v1/api/pages/page/place/set", sign_in, json!({"id": parent_id, "parent_id": child_id})).await,
        "the cycle move answers",
    )?;
    be::eq!(code_of(&cycle)?.as_str(), "page_cycle", "a parent under its child is refused by name")?;
    Ok(())
}

/// The trash keeps the subtree: trashing the middle of a branch hides all three from the tree, restoring it
/// brings the whole branch back, and creating or moving into a trashed parent is refused as `page_trashed`.
/// A restore whose parent is itself trashed brings the page to the top level rather than leaving it
/// invisible.
///
/// Mutation this catches: `tree` walking through a trashed ancestor (half a branch would show), `create`
/// or `move` accepting a trashed parent (a page would hang where no tree shows it), or `restore` keeping
/// the dead parent link (the page would answer to `get` but never show).
#[tokio::test]
#[ignore = "database"]
async fn a_trashed_parent_hides_the_branch_and_refuses_new_children() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let user = be::ok!(member(pool, "pages-branch").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, user, 1).await, "a live session")?;
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let sign_in = Some(token.as_str());

    let (_, top) = be::ok!(call(&state, "/v1/api/pages/page/create", sign_in, json!({})).await, "the top")?;
    let top_id = be::ok!(id_of(&be::ok!(data_of(&top), "its data")?), "its id")?;
    let (_, mid) =
        be::ok!(call(&state, "/v1/api/pages/page/create", sign_in, json!({"parent_id": top_id})).await, "the middle",)?;
    let mid_id = be::ok!(id_of(&be::ok!(data_of(&mid), "its data")?), "its id")?;
    let (_, leaf) =
        be::ok!(call(&state, "/v1/api/pages/page/create", sign_in, json!({"parent_id": mid_id})).await, "the leaf",)?;
    let leaf_id = be::ok!(id_of(&be::ok!(data_of(&leaf), "its data")?), "its id")?;

    be::ok!(
        call(&state, "/v1/api/pages/page/delete", sign_in, json!({"id": mid_id})).await.map(|_| ()),
        "the middle goes to the trash"
    )?;
    let (_, tree) = be::ok!(call(&state, "/v1/api/pages/tree", sign_in, json!({})).await, "the tree answers")?;
    be::eq!(ids_of(&tree).as_slice(), [top_id.as_str()], "only the top still stands in the tree")?;

    let (_, hidden) = be::ok!(
        call(&state, "/v1/api/pages/page/get", sign_in, json!({"id": leaf_id})).await,
        "get answers the hidden leaf"
    )?;
    be::eq!(
        text(&be::ok!(data_of(&hidden), "and its data")?, "id").as_str(),
        leaf_id.as_str(),
        "the leaf is still there, in the trash"
    )?;

    let (_, under_trashed) = be::ok!(
        call(&state, "/v1/api/pages/page/create", sign_in, json!({"parent_id": mid_id})).await,
        "a child under the trashed parent answers",
    )?;
    be::eq!(code_of(&under_trashed)?.as_str(), "page_trashed", "and is refused as trashed")?;

    let (_, move_in) = be::ok!(
        call(&state, "/v1/api/pages/page/place/set", sign_in, json!({"id": leaf_id, "parent_id": mid_id})).await,
        "a move under the trashed parent answers",
    )?;
    be::eq!(code_of(&move_in)?.as_str(), "page_trashed", "and is refused the same")?;

    be::ok!(
        call(&state, "/v1/api/pages/page/delete", sign_in, json!({"id": leaf_id})).await.map(|_| ()),
        "the leaf is marked too"
    )?;
    be::ok!(
        call(&state, "/v1/api/pages/page/restore", sign_in, json!({"id": leaf_id})).await.map(|_| ()),
        "restoring the marked leaf answers"
    )?;
    let (_, risen) =
        be::ok!(call(&state, "/v1/api/pages/page/get", sign_in, json!({"id": leaf_id})).await, "get answers the leaf")?;
    let risen = be::ok!(data_of(&risen), "and its data")?;
    be::sure!(
        risen.get("parent_id").is_none(),
        "its parent was still trashed, so it stands at the top level, not invisible under it"
    )?;

    be::ok!(
        call(&state, "/v1/api/pages/page/restore", sign_in, json!({"id": mid_id})).await.map(|_| ()),
        "and restoring the middle answers"
    )?;
    let (_, tree) = be::ok!(call(&state, "/v1/api/pages/tree", sign_in, json!({})).await, "the tree answers again")?;
    be::eq!(
        ids_of(&tree).as_slice(),
        [leaf_id.as_str(), top_id.as_str(), mid_id.as_str()],
        "all three stand: the leaf leads the top row, the middle under the top"
    )?;
    Ok(())
}

/// The tree's copy of the icon answers the wire: nothing sets it through the API any more (D-021), so a
/// fresh page answers no icon; a copy written to the row — what the journal's append does — reads back on
/// `page/get`, and clearing it takes the field out of the envelope.
///
/// Mutation this catches: the wire mapping of `icon` dropped (the sidebar could never show a page's mark)
/// or answering an empty string where the row holds none (the web would draw an empty chip forever).
#[tokio::test]
#[ignore = "database"]
async fn the_page_answers_the_trees_icon_copy() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let user = be::ok!(member(pool, "pages-icon").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, user, 1).await, "a live session")?;
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let sign_in = Some(token.as_str());

    let (_, made) = be::ok!(call(&state, "/v1/api/pages/page/create", sign_in, json!({})).await, "a page")?;
    let fresh = be::ok!(data_of(&made), "its data")?;
    be::sure!(fresh.get("icon").is_none(), "a fresh page answers no icon")?;
    let id = be::ok!(id_of(&fresh), "its id")?;
    let id = be::ok!(uuid::Uuid::parse_str(&id), "and the id is a uuid")?;

    sqlx::query("UPDATE pages SET icon = '🌿' WHERE id = $1").bind(id).execute(pool).await?;
    let (_, gotten) = be::ok!(call(&state, "/v1/api/pages/page/get", sign_in, json!({"id": id})).await, "get answers")?;
    let gotten = be::ok!(data_of(&gotten), "and its page")?;
    be::eq!(
        be::some!(gotten.get("icon").and_then(Value::as_str), "the copy reads back")?,
        "🌿",
        "the tree's copy stands on the wire"
    )?;

    sqlx::query("UPDATE pages SET icon = NULL WHERE id = $1").bind(id).execute(pool).await?;
    let (_, cleared) =
        be::ok!(call(&state, "/v1/api/pages/page/get", sign_in, json!({"id": id})).await, "get answers again")?;
    let cleared = be::ok!(data_of(&cleared), "and its page")?;
    be::sure!(cleared.get("icon").is_none(), "and the field leaves the envelope")?;
    Ok(())
}

/// The search, end to end on the wire: a page made through the API, titled on its row and indexed by SQL,
/// answers by id with its title in marked parts, its block with a marked snippet, and a comment on the block with its
/// thread.
///
/// Mutation this catches: a wire name wrong (the dialog could read neither the parts nor the block id, nor a
/// comment's thread); a thread id told for a block;
/// blocks or title marks dropped from the answer; `editedAt` missing on the wire, or told from a moment
/// other than the one the search reads.
#[tokio::test]
#[ignore = "database"]
async fn search_walks_the_wire() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let user = be::ok!(member(pool, "pages-search").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, user, 1).await, "a live session")?;
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let sign_in = Some(token.as_str());

    let (_, made) = be::ok!(call(&state, "/v1/api/pages/page/create", sign_in, json!({})).await, "a page")?;
    let fresh = be::ok!(data_of(&made), "its data")?;
    let id_text = be::ok!(id_of(&fresh), "its id")?;
    let id = be::ok!(uuid::Uuid::parse_str(&id_text), "and the id is a uuid")?;
    sqlx::query("UPDATE pages SET title = 'Needle page' WHERE id = $1").bind(id).execute(pool).await?;
    sqlx::query("INSERT INTO search_pages (page_id, indexed_seq, edited_at) VALUES ($1, 1, NULL)")
        .bind(id)
        .execute(pool)
        .await?;
    sqlx::query("INSERT INTO search_blocks (page_id, block_id, pos, body) VALUES ($1, 'b-1', 'p1', 'a needle here')")
        .bind(id)
        .execute(pool)
        .await?;
    let thread = uuid::Uuid::new_v4();
    sqlx::query("INSERT INTO comment_threads (id, page_id, block_id, created_at) VALUES ($1, $2, 'b-1', now())")
        .bind(thread)
        .bind(id)
        .execute(pool)
        .await?;
    sqlx::query(
        "INSERT INTO comments (id, thread_id, author, body, created_at) VALUES (gen_random_uuid(), $1, $2, $3, now())",
    )
    .bind(thread)
    .bind(user.0)
    .bind("a needle talked of")
    .execute(pool)
    .await?;

    let (status, found) = be::ok!(
        call(&state, "/v1/api/pages/search", sign_in, json!({"query": "needle"})).await,
        "the search answers",
    )?;
    be::eq!(status, StatusCode::OK, "a plain search answers 200")?;
    let data = be::ok!(data_of(&found), "its data")?;
    be::eq!(data.get("total"), Some(&json!(1)), "one page matched in all")?;
    let hit = be::some!(
        data.get("pages").and_then(Value::as_array).and_then(|rows| rows.first()).cloned(),
        "the page answers: {data}"
    )?;
    let page = be::some!(hit.get("page"), "the hit carries the page")?;
    be::eq!(text(page, "id").as_str(), id_text.as_str(), "the page found is the one made")?;
    be::eq!(text(page, "title").as_str(), "Needle page", "with the title it now carries")?;
    be::eq!(
        hit.get("title_parts"),
        Some(&json!([{"text": "Needle", "hit": true}, {"text": " page", "hit": false}])),
        "the title answers whole, in marked parts"
    )?;
    let block = be::some!(
        hit.get("blocks").and_then(Value::as_array).and_then(|rows| rows.first()).cloned(),
        "a block answers: {hit}"
    )?;
    be::eq!(text(&block, "block_id").as_str(), "b-1", "the block to jump to, by its id in the document")?;
    be::sure!(block.get("thread_id").is_none(), "a block names no thread: {block}")?;
    let comment = be::some!(
        hit.get("blocks").and_then(Value::as_array).and_then(|rows| rows.get(1)).cloned(),
        "the comment answers after the block: {hit}"
    )?;
    be::eq!(text(&comment, "thread_id"), thread.to_string(), "the comment's thread to open")?;
    be::eq!(text(&comment, "block_id").as_str(), "b-1", "and the block it stands on")?;
    be::eq!(
        block.get("snippet"),
        Some(&json!([
            {"text": "a ", "hit": false},
            {"text": "needle", "hit": true},
            {"text": " here", "hit": false}
        ])),
        "with the word marked in its snippet"
    )?;
    // The index row carries no edit, so the edited moment the sort and window read is the page's creation.
    let edited_at = be::some!(hit.get("edited_at").and_then(Value::as_str), "the hit tells its edited moment: {hit}")?;
    be::sure!(edited_at.ends_with('Z'), "as a moment written to the millisecond: {edited_at}")?;
    be::eq!(
        edited_at,
        text(page, "created_at").as_str(),
        "with no edit in the index, the page's own creation answers"
    )?;
    Ok(())
}

/// The tree names who edited a page last, as `edited_by` beside `created_by`: the creator while the index
/// has read no edit, the edit's author once it has.
///
/// Mutation this catches: the wire field missing or misnamed; `to_wire` filling it from the creator.
#[tokio::test]
#[ignore = "database"]
async fn the_tree_tells_who_edited_a_page_last_on_the_wire() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let user = be::ok!(member(pool, "edited-by-maker").await, "a signed-in member")?;
    let editor = be::ok!(member(pool, "edited-by-editor").await, "a second member")?;
    let token = be::ok!(auth::session::issue(pool, user, 1).await, "a live session")?;
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let sign_in = Some(token.as_str());

    let (_, made) = be::ok!(call(&state, "/v1/api/pages/page/create", sign_in, json!({})).await, "a page")?;
    let made = be::ok!(data_of(&made), "its data")?;
    let id_text = be::ok!(id_of(&made), "its id")?;
    let id = be::ok!(uuid::Uuid::parse_str(&id_text), "and the id is a uuid")?;

    let (_, tree) = be::ok!(call(&state, "/v1/api/pages/tree", sign_in, json!({})).await, "tree answers")?;
    let rows = be::ok!(data_of(&tree), "its data")?;
    let page = be::some!(rows.as_array().and_then(|rows| rows.first()).cloned(), "the page answers: {rows}")?;
    be::eq!(
        page.get("edited_by"),
        Some(&json!({"id": user.0.to_string(), "name": "Member edited-by-maker"})),
        "a page the index has not read names its creator"
    )?;

    sqlx::query("INSERT INTO search_pages (page_id, indexed_seq, edited_at, edited_by) VALUES ($1, 1, now(), $2)")
        .bind(id)
        .bind(editor.0)
        .execute(pool)
        .await?;
    let (_, tree) = be::ok!(call(&state, "/v1/api/pages/tree", sign_in, json!({})).await, "tree answers again")?;
    let rows = be::ok!(data_of(&tree), "its data")?;
    let page = be::some!(rows.as_array().and_then(|rows| rows.first()).cloned(), "the page answers: {rows}")?;
    be::eq!(
        page.get("edited_by"),
        Some(&json!({"id": editor.0.to_string(), "name": "Member edited-by-editor"})),
        "the tree names the member whose edit the index read"
    )?;
    be::eq!(
        page.get("created_by").and_then(|author| author.get("id")).and_then(Value::as_str),
        Some(user.0.to_string().as_str()),
        "while the creator stays the creator"
    )?;
    Ok(())
}

/// The filters and the sorts cross the wire whole: a creation window of `date_field` and `until`, a
/// `sort` of `title`, a `created_by` naming the member, and a moment written wrong refused by name.
///
/// Mutation this catches: a wire name or an enum value wrong (`created_by`, `date_field`, `"created"`,
/// `"title"` — the field would read as absent); the `InvalidDate` arm of `classify` missing (the refusal
/// would answer `internal_error`).
#[tokio::test]
#[ignore = "database"]
async fn search_filters_cross_the_wire() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let user = be::ok!(member(pool, "pages-search-filters").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, user, 1).await, "a live session")?;
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let sign_in = Some(token.as_str());

    let mut made = Vec::new();
    for _ in 0..2 {
        let (_, page) = be::ok!(call(&state, "/v1/api/pages/page/create", sign_in, json!({})).await, "a page")?;
        let fresh = be::ok!(data_of(&page), "its data")?;
        let id_text = be::ok!(id_of(&fresh), "its id")?;
        made.push(be::ok!(uuid::Uuid::parse_str(&id_text), "and the id is a uuid")?);
    }
    let first_made = made.first().copied();
    let second_made = made.get(1).copied();
    let first = be::some!(first_made, "the first page was made")?;
    let second = be::some!(second_made, "the second page was made")?;
    sqlx::query("UPDATE pages SET title = 'Alpha one', created_at = '2026-01-01T00:00:00Z' WHERE id = $1")
        .bind(first)
        .execute(pool)
        .await?;
    sqlx::query("UPDATE pages SET title = 'Alpha two' WHERE id = $1").bind(second).execute(pool).await?;

    let (_, windowed) = be::ok!(
        call(
            &state,
            "/v1/api/pages/search",
            sign_in,
            json!({"query": "alpha", "date_field": "created", "until": "2026-06-01T00:00:00.000Z"}),
        )
        .await,
        "the creation window answers",
    )?;
    let data = be::ok!(data_of(&windowed), "its data")?;
    be::eq!(data.get("total"), Some(&json!(1)), "only the January page stands under the bound")?;
    let hit = be::some!(
        data.get("pages").and_then(Value::as_array).and_then(|rows| rows.first()),
        "one page answers: {data}"
    )?;
    let page = be::some!(hit.get("page"), "the hit carries the page")?;
    be::eq!(text(page, "id").as_str(), first.to_string().as_str(), "and it is the January page")?;

    let (_, titled) = be::ok!(
        call(&state, "/v1/api/pages/search", sign_in, json!({"query": "alpha", "sort": "title"})).await,
        "the title sort answers",
    )?;
    let data = be::ok!(data_of(&titled), "its data")?;
    let ids: Vec<String> = data
        .get("pages")
        .and_then(Value::as_array)
        .map(|rows| rows.iter().filter_map(|row| row.get("page")).map(|page| text(page, "id")).collect())
        .unwrap_or_default();
    be::eq!(ids.as_slice(), [first.to_string().as_str(), second.to_string().as_str()], "A to Z: one before two")?;

    let (_, authored) = be::ok!(
        call(&state, "/v1/api/pages/search", sign_in, json!({"query": "alpha", "created_by": [user.to_string()]}))
            .await,
        "the author filter answers",
    )?;
    let data = be::ok!(data_of(&authored), "its data")?;
    be::eq!(data.get("total"), Some(&json!(2)), "the member made both pages")?;

    let (_, envelope) = be::ok!(
        call(&state, "/v1/api/pages/search", sign_in, json!({"query": "alpha", "since": "2026-02-30T00:00:00.000Z"}))
            .await,
        "the impossible day answers",
    )?;
    be::eq!(code_of(&envelope)?.as_str(), "invalid_date", "a February 30th is refused by name")?;

    let (_, envelope) = be::ok!(
        call(&state, "/v1/api/pages/search", sign_in, json!({"query": "alpha", "until": "2026-06-01"})).await,
        "the bare date answers",
    )?;
    be::eq!(code_of(&envelope)?.as_str(), "invalid_date", "and so is a moment not written to the millisecond")?;
    Ok(())
}

/// Tags on the wire (D-047): `tags` and `without_tags` narrow a search, a hit carries its page's tags, the workspace's
/// list answers each tag's name and count, and more than ten tags are refused by name.
///
/// Mutation this catches: a wire name wrong (`without_tags` read as absent); the filters not handed to the search; a
/// hit's tags left out; the list answering keys in place of names; the `TooManyTags` arm of `classify` missing (the
/// refusal would answer `internal_error`).
#[tokio::test]
#[ignore = "database"]
async fn tags_cross_the_wire() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let user = be::ok!(member(pool, "pages-search-tags").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, user, 1).await, "a live session")?;
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let sign_in = Some(token.as_str());

    let mut made = Vec::new();
    for tag in ["Work/Titus", "Home"] {
        let (_, page) = be::ok!(call(&state, "/v1/api/pages/page/create", sign_in, json!({})).await, "a page")?;
        let fresh = be::ok!(data_of(&page), "its data")?;
        let id_text = be::ok!(id_of(&fresh), "its id")?;
        let id = be::ok!(uuid::Uuid::parse_str(&id_text), "and the id is a uuid")?;
        sqlx::query("INSERT INTO search_pages (page_id, indexed_seq) VALUES ($1, 1)").bind(id).execute(pool).await?;
        sqlx::query("INSERT INTO page_tags (page_id, tag, name) VALUES ($1, lower($2), $2)")
            .bind(id)
            .bind(tag)
            .execute(pool)
            .await?;
        made.push(id_text);
    }

    let (_, worn) = be::ok!(
        call(&state, "/v1/api/pages/search", sign_in, json!({"query": "", "tags": ["work"]})).await,
        "the tag filter answers",
    )?;
    let data = be::ok!(data_of(&worn), "its data")?;
    let hit = be::some!(
        data.get("pages").and_then(Value::as_array).and_then(|rows| rows.first()),
        "one page answers: {data}"
    )?;
    be::eq!(data.get("total"), Some(&json!(1)), "the page wearing a tag within `work` alone")?;
    let page = be::some!(hit.get("page"), "the hit carries the page")?;
    be::eq!(Some(text(page, "id")), made.first().cloned(), "and it is the work page")?;
    be::eq!(hit.get("tags"), Some(&json!(["Work/Titus"])), "with its tags")?;

    let (_, without) = be::ok!(
        call(&state, "/v1/api/pages/search", sign_in, json!({"query": "", "without_tags": ["Work"]})).await,
        "the other filter answers",
    )?;
    let data = be::ok!(data_of(&without), "its data")?;
    let ids: Vec<String> = data
        .get("pages")
        .and_then(Value::as_array)
        .map(|rows| rows.iter().filter_map(|row| row.get("page")).map(|page| text(page, "id")).collect())
        .unwrap_or_default();
    be::sure!(!ids.iter().any(|id| Some(id) == made.first()), "the work page is left out: {ids:?}")?;
    be::sure!(ids.iter().any(|id| Some(id) == made.get(1)), "the home page stands: {ids:?}")?;

    let (status, listed) = be::ok!(call(&state, "/v1/api/pages/tags", sign_in, json!({})).await, "the list answers")?;
    be::eq!(status, StatusCode::OK, "the list answers 200")?;
    let data = be::ok!(data_of(&listed), "its data")?;
    let expected = json!([{"name": "Home", "count": 1}, {"name": "Work/Titus", "count": 1}]);
    be::eq!(data, expected, "each tag its name and count, by key")?;

    let eleven: Vec<String> = (0..11).map(|n| format!("t{n}")).collect();
    let (_, envelope) = be::ok!(
        call(&state, "/v1/api/pages/search", sign_in, json!({"query": "", "tags": eleven})).await,
        "eleven tags answer",
    )?;
    be::eq!(code_of(&envelope)?.as_str(), "too_many_tags", "and are refused by name")?;
    Ok(())
}

/// The refusals the search declares, each answered by name on the wire, and the empty query answered as
/// a success that lists every page that stands.
///
/// Mutation this catches: a refusal answered as `internal_error` (the `classify` arm missing — the web
/// cannot branch on it); an empty query refused instead of listing the tree.
#[tokio::test]
#[ignore = "database"]
async fn search_refusals_answer_by_name() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let user = be::ok!(member(pool, "pages-search-refusals").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, user, 1).await, "a live session")?;
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let sign_in = Some(token.as_str());

    let long = "a".repeat(201);
    let (_, envelope) =
        be::ok!(call(&state, "/v1/api/pages/search", sign_in, json!({"query": long})).await, "the long query answers")?;
    be::eq!(code_of(&envelope)?.as_str(), "query_too_long", "201 characters are refused by name")?;

    let (_, envelope) = be::ok!(
        call(&state, "/v1/api/pages/search", sign_in, json!({"query": "notes", "limit": 0})).await,
        "the bad limit answers",
    )?;
    be::eq!(code_of(&envelope)?.as_str(), "limit_out_of_range", "and so is a limit outside 1 to 50")?;

    let no_page = PageId::generate().0.to_string();
    let (_, envelope) = be::ok!(
        call(&state, "/v1/api/pages/search", sign_in, json!({"query": "notes", "under_id": no_page})).await,
        "the unknown place answers",
    )?;
    be::eq!(code_of(&envelope)?.as_str(), "not_found", "an id that is no page is `not_found`")?;

    let standing: i64 =
        sqlx::query_scalar("SELECT count(*) FROM pages WHERE trashed_at IS NULL").fetch_one(pool).await?;
    let (status, empty) = be::ok!(
        call(&state, "/v1/api/pages/search", sign_in, json!({"query": "  "})).await,
        "the blank query answers",
    )?;
    be::eq!(status, StatusCode::OK, "a query with no word is no refusal")?;
    let data = be::ok!(data_of(&empty), "its data")?;
    be::eq!(data.get("total"), Some(&json!(standing)), "and its total is every page that stands")?;
    let pages = data.get("pages").and_then(Value::as_array);
    be::eq!(pages.map(Vec::len), Some(standing as usize), "and they all answer")?;
    Ok(())
}

/// Plants a block the index has read: the page's mark and one block row.
async fn plant_block(pool: &PgPool, page: uuid::Uuid, block: &str, body: &str) -> erris::Result<()> {
    sqlx::query(
        "INSERT INTO search_pages (page_id, indexed_seq, edited_at) VALUES ($1, 1, NULL) \
         ON CONFLICT (page_id) DO NOTHING",
    )
    .bind(page)
    .execute(pool)
    .await?;
    sqlx::query("INSERT INTO search_blocks (page_id, block_id, pos, body) VALUES ($1, $2, 'p1', $3)")
        .bind(page)
        .bind(block)
        .bind(body)
        .execute(pool)
        .await?;
    Ok(())
}

/// A page made through the wire, as its id.
async fn made_page(state: &crate::State, sign_in: Option<&str>) -> erris::Result<(String, uuid::Uuid)> {
    let (_, made) = be::ok!(call(state, "/v1/api/pages/page/create", sign_in, json!({})).await, "a page")?;
    let fresh = be::ok!(data_of(&made), "its data")?;
    let id_text = be::ok!(id_of(&fresh), "its id")?;
    let id = be::ok!(uuid::Uuid::parse_str(&id_text), "and the id is a uuid")?;
    Ok((id_text, id))
}

/// Mutation this catches: a wire name wrong (`block_id`, `target_block_id`, `total`, `pages`); the source page not
/// run through `to_wire`; an unknown id answering an empty list instead of `not_found`.
#[tokio::test]
#[ignore = "database"]
async fn backlinks_walk_the_wire() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let user = be::ok!(member(pool, "pages-backlinks").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, user, 1).await, "a live session")?;
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let sign_in = Some(token.as_str());

    let (target_text, target) = made_page(&state, sign_in).await?;
    let (source_text, source) = made_page(&state, sign_in).await?;
    plant_block(pool, source, "b-1", "see the target").await?;
    sqlx::query(
        "INSERT INTO links (source_page, source_block, kind, target_page, target_block) \
         VALUES ($1, 'b-1', 'block_mention', $2, 'tb')",
    )
    .bind(source)
    .bind(target)
    .execute(pool)
    .await?;

    let (status, answer) = be::ok!(
        call(&state, "/v1/api/pages/page/backlinks", sign_in, json!({"id": target_text})).await,
        "the backlinks answer",
    )?;
    be::eq!(status, StatusCode::OK, "backlinks answer 200")?;
    let data = be::ok!(data_of(&answer), "its data")?;
    be::eq!(data.get("total"), Some(&json!(1)), "one entry in all")?;
    be::eq!(data.get("pages"), Some(&json!(1)), "standing in one page")?;
    let link = be::some!(
        data.get("links").and_then(Value::as_array).and_then(|rows| rows.first()).cloned(),
        "an entry answers: {data}"
    )?;
    let page = be::some!(link.get("page"), "the entry carries its page")?;
    be::eq!(text(page, "id").as_str(), source_text.as_str(), "the page the link stands in")?;
    be::sure!(text(page, "created_at").ends_with('Z'), "told as the tree tells a page: {page}")?;
    be::eq!(text(&link, "block_id").as_str(), "b-1", "the block to jump to")?;
    be::eq!(text(&link, "text").as_str(), "see the target", "its text")?;
    be::eq!(text(&link, "target_block_id").as_str(), "tb", "and the block of the target it names")?;

    let no_page = PageId::generate().0.to_string();
    let (_, envelope) = be::ok!(
        call(&state, "/v1/api/pages/page/backlinks", sign_in, json!({"id": no_page})).await,
        "the unknown page answers",
    )?;
    be::eq!(code_of(&envelope)?.as_str(), "not_found", "an id that is no page is `not_found`")?;
    Ok(())
}

/// Mutation this catches: the state written in another case than the SDL's; the refusal of too many references
/// answered `internal_error` instead of `limit_out_of_range`.
#[tokio::test]
#[ignore = "database"]
async fn blocks_resolve_walks_the_wire() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let user = be::ok!(member(pool, "pages-blocks").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, user, 1).await, "a live session")?;
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let sign_in = Some(token.as_str());

    let (page_text, page) = made_page(&state, sign_in).await?;
    plant_block(pool, page, "b-1", "a planted block").await?;
    let refs = json!({"refs": [
        {"page_id": page_text, "block_id": "b-1"},
        {"page_id": page_text, "block_id": "b-none"},
    ]});
    let (status, answer) = be::ok!(call(&state, "/v1/api/pages/blocks", sign_in, refs).await, "the references answer")?;
    be::eq!(status, StatusCode::OK, "a resolve answers 200")?;
    let data = be::ok!(data_of(&answer), "its data")?;
    be::eq!(
        data,
        json!([
            {"page_id": page_text, "block_id": "b-1", "current_page_id": page_text, "current_block_id": "b-1",
             "state": "live", "text": "a planted block"},
            {"page_id": page_text, "block_id": "b-none", "current_page_id": page_text, "current_block_id": "b-none",
             "state": "gone", "text": ""},
        ]),
        "each reference answers in the order asked, its state in the SDL's words"
    )?;

    let many: Vec<Value> = (0..101).map(|_| json!({"page_id": page_text, "block_id": "b-1"})).collect();
    let (_, envelope) =
        be::ok!(call(&state, "/v1/api/pages/blocks", sign_in, json!({"refs": many})).await, "the long read answers",)?;
    be::eq!(code_of(&envelope)?.as_str(), "limit_out_of_range", "101 references are refused by name")?;
    Ok(())
}

/// Mutation this catches: the enum value `moved` or the fields `current_page_id` / `current_block_id` named otherwise
/// on the wire; `current` answered as the reference asked for a moved block.
#[tokio::test]
#[ignore = "database"]
async fn a_moved_block_resolves_where_it_went_on_the_wire() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let user = be::ok!(member(pool, "pages-moved").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, user, 1).await, "a live session")?;
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let sign_in = Some(token.as_str());

    let (from_text, from) = made_page(&state, sign_in).await?;
    let (to_text, to) = made_page(&state, sign_in).await?;
    plant_block(pool, to, "b-2", "where it went").await?;
    sqlx::query("INSERT INTO block_forwards (from_page, from_block, to_page, to_block) VALUES ($1, 'b-1', $2, 'b-2')")
        .bind(from)
        .bind(to)
        .execute(pool)
        .await?;
    let refs = json!({"refs": [{"page_id": from_text, "block_id": "b-1"}]});
    let (status, answer) = be::ok!(call(&state, "/v1/api/pages/blocks", sign_in, refs).await, "the reference answers")?;
    be::eq!(status, StatusCode::OK, "a resolve answers 200")?;
    let data = be::ok!(data_of(&answer), "its data")?;
    be::eq!(
        data,
        json!([
            {"page_id": from_text, "block_id": "b-1", "current_page_id": to_text, "current_block_id": "b-2",
             "state": "moved", "text": "where it went"},
        ]),
        "a moved block answers where it stands now, in the SDL's words"
    )?;
    Ok(())
}

/// One block of a replayed page state, as far as the tests read it.
struct ReadBlock {
    /// Its key in the page's `blocks` map.
    id: String,
    kind: String,
    indent: Option<i64>,
    html: String,
    color: Option<String>,
}

/// A replayed page state read back: the root `title`, and every block under `blocks` in page order
/// (ascending `pos`).
fn read_back(state: &[u8]) -> erris::Result<(String, Vec<ReadBlock>)> {
    let doc = Doc::new();
    let decoded = be::ok!(Update::decode_v1(state), "the replayed state decodes")?;
    let applied = doc.transact_mut().apply_update(decoded);
    be::ok!(applied, "the replayed state applies")?;
    let txn = doc.transact();
    let title = match txn.get_text("title") {
        Some(text) => text.get_string(&txn),
        None => String::new(),
    };
    let mut read: Vec<(String, ReadBlock)> = Vec::new();
    let blocks = txn.get_map("blocks");
    if let Some(map) = blocks {
        for (id, value) in map.iter(&txn) {
            let held = match value {
                Out::YMap(block) => block,
                _ => continue,
            };
            let pos = match held.get(&txn, "pos") {
                Some(Out::Any(Any::String(pos))) => pos.to_string(),
                _ => String::new(),
            };
            let indent = match held.get(&txn, "indent") {
                Some(Out::Any(Any::Number(Number::Int(value)))) => Some(value),
                _ => None,
            };
            let html = match held.get(&txn, "html") {
                Some(Out::YText(text)) => text.get_string(&txn),
                _ => String::new(),
            };
            let kind = match held.get(&txn, "type") {
                Some(Out::Any(Any::String(kind))) => kind.to_string(),
                _ => String::new(),
            };
            let color = match held.get(&txn, "color") {
                Some(Out::Any(Any::String(color))) => Some(color.to_string()),
                _ => None,
            };
            read.push((pos, ReadBlock { id: id.to_string(), kind, indent, html, color }));
        }
    }
    read.sort_by(|one, other| one.0.cmp(&other.0));
    let ordered: Vec<ReadBlock> = read.into_iter().map(|(_, block)| block).collect();
    Ok((title, ordered))
}

/// The count of edits the page's journal holds — what a refusal or a no-write must leave standing.
async fn edit_count(pool: &PgPool, page: PageId) -> erris::Result<i64> {
    let held = sqlx::query_scalar("SELECT count(*) FROM edits WHERE page_id = $1").bind(page.0).fetch_one(pool).await?;
    erris::Result::Ok(held)
}

/// Bob writes two blocks into Ann's page as one edit: they land in order after the page's last block with
/// their fields, the untitled page takes the title "Moved", the edit's author is Bob — the caller's session,
/// never a field of the body — and the tree's title copy follows.
///
/// Mutation this catches: the author taken from anywhere but the session; the title copy not written.
#[tokio::test]
#[ignore = "database"]
async fn blocks_create_writes_one_edit_by_the_caller() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = be::ok!(member(pool, "Blocks-Ann").await, "the page's author")?;
    let bob = be::ok!(member(pool, "Blocks-Bob").await, "the member who writes")?;
    let bob_token = be::ok!(auth::session::issue(pool, bob, 1).await, "a live session")?;
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let page = be::ok!(pages::create(pool, ann, None, None).await, "Ann's page")?;

    let (_, answer) = be::ok!(
        call(
            &state,
            "/v1/api/pages/page/blocks/create",
            Some(bob_token.as_str()),
            json!({
                "id": page.id.0.to_string(),
                "title": "Moved",
                "blocks": [
                    {"type": "h2", "indent": 0, "html": "New", "color": "red"},
                    {"type": "p", "indent": 1, "html": "Kid"},
                ]
            }),
        )
        .await,
        "the write answers",
    )?;
    let data = be::ok!(data_of(&answer), "and what it did")?;
    be::eq!(data.get("count"), Some(&json!(2)), "two blocks answered as written")?;

    let updates = be::ok!(state.rooms.journal().load(page.id).await, "the journal holds the edits")?;
    let replayed = collab::state_at(page.id, &updates)?;
    let (title, blocks) = read_back(&replayed)?;
    be::eq!(title.as_str(), "Moved", "the untitled page took the title")?;
    be::eq!(blocks.len(), 2, "the page holds the two written blocks")?;
    let h2 = be::some!(blocks.first(), "the first written block")?;
    be::eq!(h2.kind.as_str(), "h2", "the heading lands first")?;
    be::eq!(h2.html.as_str(), "New", "with its text")?;
    be::eq!(h2.color.as_deref(), Some("red"), "and its colour")?;
    let kid = be::some!(blocks.get(1), "the second written block")?;
    be::eq!(kid.kind.as_str(), "p", "the paragraph lands after it")?;
    be::eq!(kid.indent, Some(1), "at its depth")?;
    be::eq!(kid.html.as_str(), "Kid", "with its text")?;

    let author: uuid::Uuid =
        sqlx::query_scalar("SELECT author_id FROM edits WHERE page_id = $1 ORDER BY seq DESC LIMIT 1")
            .bind(page.id.0)
            .fetch_one(pool)
            .await?;
    be::eq!(author, bob.0, "the edit is the caller's, not the page's author's")?;

    let titled = be::ok!(pages::get(pool, page.id).await, "the tree answers the page")?;
    be::eq!(titled.title.as_str(), "Moved", "the title copy followed the write")?;
    Ok(())
}

/// A page in the trash refuses the write — `page_trashed`, its journal untouched — and an id the tree
/// never knew is `not_found`.
///
/// Mutation this catches: the standing check dropped (a trashed page would take blocks the co-editing
/// route refuses; a missing page would open a room for a page no tree shows).
#[tokio::test]
#[ignore = "database"]
async fn blocks_create_refuses_a_trashed_or_missing_page() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = be::ok!(member(pool, "Blocks-Trashed-Ann").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, ann, 1).await, "a live session")?;
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let page = be::ok!(pages::create(pool, ann, None, None).await, "a page")?;
    let id = page.id.0.to_string();
    let blocks = json!([{"type": "p", "indent": 0, "html": "Kid"}]);

    be::ok!(pages::trash(pool, page.id, ann).await, "the page goes to the trash")?;
    let (_, envelope) = be::ok!(
        call(&state, "/v1/api/pages/page/blocks/create", Some(token.as_str()), json!({"id": id, "blocks": blocks}),)
            .await,
        "the trashed page answers",
    )?;
    be::eq!(code_of(&envelope)?.as_str(), "page_trashed", "a trashed page refuses the write")?;
    let held = edit_count(pool, page.id).await?;
    be::eq!(held, 0, "the refused write stored nothing")?;

    let nowhere = PageId::generate().0.to_string();
    let (_, envelope) = be::ok!(
        call(
            &state,
            "/v1/api/pages/page/blocks/create",
            Some(token.as_str()),
            json!({"id": nowhere, "blocks": blocks}),
        )
        .await,
        "the page the tree lacks answers",
    )?;
    be::eq!(code_of(&envelope)?.as_str(), "not_found", "a missing page names nothing")?;
    Ok(())
}

/// A block the editor could not show refuses the whole write — a type it does not know, a depth outside
/// 0 to 8, a colour it does not have — each answered `block_invalid`, and the journal stands unchanged
/// each time.
///
/// Mutation this catches: a check dropped (the editor would show a paragraph where a column was sent).
#[tokio::test]
#[ignore = "database"]
async fn blocks_create_refuses_a_block_the_editor_cannot_show() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = be::ok!(member(pool, "Blocks-Invalid-Ann").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, ann, 1).await, "a live session")?;
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let page = be::ok!(pages::create(pool, ann, None, None).await, "a page")?;
    let id = page.id.0.to_string();

    let refusals: Vec<Value> = vec![
        json!({"type": "column", "indent": 0, "html": "x"}),
        json!({"type": "p", "indent": 9, "html": "x"}),
        json!({"type": "p", "indent": 0, "html": "x", "color": "teal"}),
    ];
    for block in refusals {
        let (_, envelope) = be::ok!(
            call(
                &state,
                "/v1/api/pages/page/blocks/create",
                Some(token.as_str()),
                json!({"id": id, "blocks": [block]}),
            )
            .await,
            "the bad block answers",
        )?;
        be::eq!(code_of(&envelope)?.as_str(), "block_invalid", "a block the editor cannot show is refused by name")?;
        let held = edit_count(pool, page.id).await?;
        be::eq!(held, 0, "the refused write stored nothing")?;
    }
    Ok(())
}

/// A table's grid travels: a valid 2 × 2 table is written. A grid the editor could not hold refuses the whole
/// write — a `table` without its grid, a paragraph carrying one, 61 columns, a row of one cell under two
/// columns, a column 30 px wide, a cell colour the editor does not have — each answered `block_invalid`, and the
/// journal stands unchanged each time.
///
/// Mutation this catches: a check dropped (an over-limit or ragged grid lands in a page).
#[tokio::test]
#[ignore = "database"]
async fn blocks_create_writes_a_table_and_refuses_a_grid_the_editor_cannot_hold() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = be::ok!(member(pool, "Blocks-Table-Ann").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, ann, 1).await, "a live session")?;
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let page = be::ok!(pages::create(pool, ann, None, None).await, "a page")?;
    let id = page.id.0.to_string();

    let two = json!([{"html": "a"}, {"html": "b", "color": "red_bg"}]);
    let valid = json!({
        "type": "table",
        "indent": 0,
        "html": "",
        "table": {
            "hrow": true,
            "cols": [{"width": 200.0}, {"color": "blue"}],
            "rows": [{"cells": two}, {"color": "green", "cells": [{"html": "c"}, {"html": ""}]}],
        },
    });
    let (_, answer) = be::ok!(
        call(&state, "/v1/api/pages/page/blocks/create", Some(token.as_str()), json!({"id": id, "blocks": [valid]}))
            .await,
        "the table answers",
    )?;
    let data = be::ok!(data_of(&answer), "and what it did")?;
    be::eq!(data.get("count"), Some(&json!(1)), "the table is written")?;
    let stored = edit_count(pool, page.id).await?;

    let many: Vec<Value> = (0..61).map(|_| json!({})).collect();
    let refusals: Vec<Value> = vec![
        json!({"type": "table", "indent": 0, "html": ""}),
        json!({"type": "p", "indent": 0, "html": "x", "table": {"cols": [], "rows": []}}),
        json!({"type": "table", "indent": 0, "html": "", "table": {"cols": many, "rows": []}}),
        json!({"type": "table", "indent": 0, "html": "", "table": {
            "cols": [{}, {}],
            "rows": [{"cells": [{"html": "a"}]}],
        }}),
        json!({"type": "table", "indent": 0, "html": "", "table": {"cols": [{"width": 30.0}], "rows": []}}),
        json!({"type": "table", "indent": 0, "html": "", "table": {
            "cols": [{}],
            "rows": [{"cells": [{"html": "a", "color": "teal"}]}],
        }}),
    ];
    for block in refusals {
        let (_, envelope) = be::ok!(
            call(
                &state,
                "/v1/api/pages/page/blocks/create",
                Some(token.as_str()),
                json!({"id": id, "blocks": [block]}),
            )
            .await,
            "the bad grid answers",
        )?;
        be::eq!(code_of(&envelope)?.as_str(), "block_invalid", "a grid the editor cannot hold is refused by name")?;
        let held = edit_count(pool, page.id).await?;
        be::eq!(held, stored, "the refused write stored nothing")?;
    }
    Ok(())
}

/// Blocks past the limit on one edit are refused whole: `blocks_too_large`, and the journal stands
/// unchanged.
///
/// Mutation this catches: the refusal answered as an internal error or a success.
#[tokio::test]
#[ignore = "database"]
async fn blocks_create_refuses_blocks_past_the_limit() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = be::ok!(member(pool, "Blocks-Huge-Ann").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, ann, 1).await, "a live session")?;
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let page = be::ok!(pages::create(pool, ann, None, None).await, "a page")?;
    let id = page.id.0.to_string();
    let huge = "a".repeat(1_100_000);

    let (_, envelope) = be::ok!(
        call(
            &state,
            "/v1/api/pages/page/blocks/create",
            Some(token.as_str()),
            json!({"id": id, "blocks": [{"type": "p", "indent": 0, "html": huge}]}),
        )
        .await,
        "the huge block answers",
    )?;
    be::eq!(code_of(&envelope)?.as_str(), "blocks_too_large", "a block past the limit is refused by name")?;
    let held = edit_count(pool, page.id).await?;
    be::eq!(held, 0, "the refused write stored nothing")?;
    Ok(())
}

/// Nothing to write writes nothing: an empty list of blocks and no title answers `{count: 0}`, and no
/// edit stands in the journal.
///
/// Mutation this catches: an empty edit stored.
#[tokio::test]
#[ignore = "database"]
async fn blocks_create_with_nothing_writes_nothing() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = be::ok!(member(pool, "Blocks-Empty-Ann").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, ann, 1).await, "a live session")?;
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let page = be::ok!(pages::create(pool, ann, None, None).await, "a page")?;

    let (_, answer) = be::ok!(
        call(
            &state,
            "/v1/api/pages/page/blocks/create",
            Some(token.as_str()),
            json!({"id": page.id.0.to_string(), "blocks": []}),
        )
        .await,
        "the empty write answers",
    )?;
    let data = be::ok!(data_of(&answer), "and what it did")?;
    be::eq!(data.get("count"), Some(&json!(0)), "nothing answered as written")?;
    let held = edit_count(pool, page.id).await?;
    be::eq!(held, 0, "and no edit was stored")?;
    Ok(())
}

/// The icon field of a page the wire answered: `None` when absent or null.
fn icon_of(page: &Value) -> Option<String> {
    page.get("icon").and_then(Value::as_str).map(str::to_owned)
}

/// The author of the page's latest edit.
async fn last_author(pool: &PgPool, page: PageId) -> erris::Result<uuid::Uuid> {
    let author = sqlx::query_scalar("SELECT author_id FROM edits WHERE page_id = $1 ORDER BY seq DESC LIMIT 1")
        .bind(page.0)
        .fetch_one(pool)
        .await?;
    erris::Result::Ok(author)
}

/// Bob sets the title `Plan\r\nB` and the icon `📄` of Ann's page: the answer already carries the copies — the
/// line break one space — and one edit, Bob's, stands. An empty icon then removes it and leaves the title, and the same
/// call again writes nothing.
///
/// Mutation this catches: the tree's copy answered from before the edit; a newline kept in the title; a write
/// stored for a header already standing; a line break of two control characters written as two spaces.
#[tokio::test]
#[ignore = "database"]
async fn header_set_writes_one_edit_and_answers_the_new_copies() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = be::ok!(member(pool, "Header-Ann").await, "the page's author")?;
    let bob = be::ok!(member(pool, "Header-Bob").await, "the member who renames")?;
    let bob_token = be::ok!(auth::session::issue(pool, bob, 1).await, "a live session")?;
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let page = be::ok!(pages::create(pool, ann, None, None).await, "Ann's page")?;
    let id = page.id.0.to_string();
    let path = "/v1/api/pages/page/header/set";
    let sign_in = Some(bob_token.as_str());

    let (_, answer) = be::ok!(
        call(&state, path, sign_in, json!({"id": id, "title": "Plan\r\nB", "icon": "📄"})).await,
        "the header answers",
    )?;
    let set = be::ok!(data_of(&answer), "and the page")?;
    be::eq!(text(&set, "title").as_str(), "Plan B", "the answer carries the new title, the newline a space")?;
    be::eq!(icon_of(&set).as_deref(), Some("📄"), "and the new icon")?;
    be::eq!(edit_count(pool, page.id).await?, 1, "one edit stands")?;
    be::eq!(last_author(pool, page.id).await?, bob.0, "and it is the caller's")?;
    // The document's own title, not only the tree's copy, which turns a newline into a space by itself.
    let updates = be::ok!(state.rooms.journal().load(page.id).await, "the journal holds the edit")?;
    let replayed = collab::state_at(page.id, &updates)?;
    let (held, _) = read_back(&replayed)?;
    be::eq!(held.as_str(), "Plan B", "the document holds the line break as one space")?;

    let (_, answer) =
        be::ok!(call(&state, path, sign_in, json!({"id": id, "icon": ""})).await, "the icon's removal answers")?;
    let cleared = be::ok!(data_of(&answer), "and the page")?;
    be::eq!(icon_of(&cleared), None, "the empty icon removed the icon")?;
    be::eq!(text(&cleared, "title").as_str(), "Plan B", "and left the title")?;
    be::eq!(edit_count(pool, page.id).await?, 2, "one more edit stands")?;

    let (_, answer) =
        be::ok!(call(&state, path, sign_in, json!({"id": id, "icon": ""})).await, "the same call answers")?;
    let again = be::ok!(data_of(&answer), "and the page")?;
    be::eq!(text(&again, "title").as_str(), "Plan B", "the page is as it was")?;
    be::eq!(edit_count(pool, page.id).await?, 2, "and nothing more was written")?;
    Ok(())
}

/// Each refusal by name, and none of them writes: an unknown page `not_found`, a trashed one `page_trashed`, a
/// 501-character title `title_too_long` while 500 stand, an icon of 65 bytes and one holding a bell
/// `icon_invalid`.
///
/// Mutation this catches: the limit off by one; a refusal answered `internal_error`; a refused call that wrote.
#[tokio::test]
#[ignore = "database"]
async fn header_set_refuses_by_name_and_writes_nothing() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = be::ok!(member(pool, "Header-Refused-Ann").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, ann, 1).await, "a live session")?;
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let page = be::ok!(pages::create(pool, ann, None, None).await, "a page")?;
    let id = page.id.0.to_string();
    let path = "/v1/api/pages/page/header/set";
    let sign_in = Some(token.as_str());

    let nowhere = PageId::generate().0.to_string();
    let (_, envelope) =
        be::ok!(call(&state, path, sign_in, json!({"id": nowhere, "title": "X"})).await, "a missing page answers")?;
    be::eq!(code_of(&envelope)?.as_str(), "not_found", "a missing page names nothing")?;

    let long = "a".repeat(501);
    let (_, envelope) =
        be::ok!(call(&state, path, sign_in, json!({"id": id, "title": long})).await, "the long title answers")?;
    be::eq!(code_of(&envelope)?.as_str(), "title_too_long", "501 characters are refused by name")?;
    be::eq!(edit_count(pool, page.id).await?, 0, "the refused title wrote nothing")?;

    let wide = "a".repeat(65);
    let bell = "a\u{7}b";
    for icon in [wide.as_str(), bell] {
        let (_, envelope) =
            be::ok!(call(&state, path, sign_in, json!({"id": id, "icon": icon})).await, "the bad icon answers")?;
        be::eq!(code_of(&envelope)?.as_str(), "icon_invalid", "an icon the editor would not store is refused")?;
        be::eq!(edit_count(pool, page.id).await?, 0, "the refused icon wrote nothing")?;
    }

    let full = "é".repeat(500);
    let (_, answer) =
        be::ok!(call(&state, path, sign_in, json!({"id": id, "title": full})).await, "500 characters answer")?;
    let set = be::ok!(data_of(&answer), "and the page")?;
    be::eq!(text(&set, "title"), full, "500 characters stand, counted as characters")?;
    be::eq!(edit_count(pool, page.id).await?, 1, "and wrote one edit")?;

    be::ok!(pages::trash(pool, page.id, ann).await, "the page goes to the trash")?;
    let (_, envelope) =
        be::ok!(call(&state, path, sign_in, json!({"id": id, "title": "Y"})).await, "the trashed page answers")?;
    be::eq!(code_of(&envelope)?.as_str(), "page_trashed", "a trashed page refuses the header")?;
    be::eq!(edit_count(pool, page.id).await?, 1, "the refused header wrote nothing")?;
    Ok(())
}

/// The `block_forwards` rows filed from `page`: (the block's id there, the page it went to, its id there).
async fn forwards_from(pool: &PgPool, page: uuid::Uuid) -> erris::Result<Vec<(String, uuid::Uuid, String)>> {
    let rows = sqlx::query_as(
        "SELECT from_block, to_page, to_block FROM block_forwards WHERE from_page = $1 ORDER BY from_block",
    )
    .bind(page)
    .fetch_all(pool)
    .await?;
    erris::Result::Ok(rows)
}

/// A block written with `from` files where it went: S's `b-1` forwards to block "one"'s key in T, and the block
/// written fresh files nothing. A `from` whose id no address could name is ignored (the block is written, no row
/// filed); two blocks naming the same `from` are refused `block_invalid`, nothing written.
///
/// Mutation this catches: `from` ignored on the way to the room; the wire name wrong; a duplicate let through (it
/// would fail the whole edit in Postgres); a bad id refused instead of ignored, or forwarded.
#[tokio::test]
#[ignore = "database"]
async fn blocks_create_files_where_each_moved_block_came_from() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = be::ok!(member(pool, "Blocks-Forward-Ann").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, ann, 1).await, "a live session")?;
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let sign_in = Some(token.as_str());
    let (source_text, source) = made_page(&state, sign_in).await?;
    let (target_text, target) = made_page(&state, sign_in).await?;
    let write = |blocks: Value| json!({"id": target_text, "blocks": blocks});

    let blocks = json!([
        {"type": "p", "indent": 0, "html": "one", "from": {"page_id": source_text, "block_id": "b-1"}},
        {"type": "p", "indent": 0, "html": "two"},
    ]);
    let (_, answer) = be::ok!(
        call(&state, "/v1/api/pages/page/blocks/create", sign_in, write(blocks)).await,
        "the moved blocks are written",
    )?;
    be::ok!(data_of(&answer), "the write answers its data")?;
    let updates = be::ok!(state.rooms.journal().load(PageId(target)).await, "the journal holds the edit")?;
    let replayed = collab::state_at(PageId(target), &updates)?;
    let (_title, written) = read_back(&replayed)?;
    let one = be::some!(written.iter().find(|block| block.html == "one"), "block \"one\" is in T")?;
    let filed = forwards_from(pool, source).await?;
    be::eq!(&filed, &vec![("b-1".to_owned(), target, one.id.clone())], "S's b-1 forwards to block one in T, alone")?;

    let unnamed =
        json!([{"type": "p", "indent": 0, "html": "three", "from": {"page_id": source_text, "block_id": "a b"}}]);
    let (_, answer) = be::ok!(
        call(&state, "/v1/api/pages/page/blocks/create", sign_in, write(unnamed)).await,
        "a `from` no address could name answers",
    )?;
    be::ok!(data_of(&answer), "the block is written all the same")?;
    let held = edit_count(pool, PageId(target)).await?;
    be::eq!(held, 2, "the block was written as one more edit")?;
    let filed = forwards_from(pool, source).await?;
    be::len!(filed, 1, "and no forward was filed for it")?;

    let twice = json!([
        {"type": "p", "indent": 0, "html": "four", "from": {"page_id": source_text, "block_id": "b-2"}},
        {"type": "p", "indent": 0, "html": "five", "from": {"page_id": source_text, "block_id": "b-2"}},
    ]);
    let (_, envelope) = be::ok!(
        call(&state, "/v1/api/pages/page/blocks/create", sign_in, write(twice)).await,
        "two blocks from one place answer",
    )?;
    be::eq!(code_of(&envelope)?.as_str(), "block_invalid", "two blocks naming one `from` are refused by name")?;
    let held = edit_count(pool, PageId(target)).await?;
    be::eq!(held, 2, "the refused write stored nothing")?;
    let filed = forwards_from(pool, source).await?;
    be::len!(filed, 1, "and filed nothing")?;
    Ok(())
}

/// A database on the wire (D-052): the tree marks it and leaves its rows out, while search finds a row like any page;
/// `places` answers where the row stands, the database above it, and refuses more than 100 ids by name.
///
/// Mutation this catches: `database` missing or misnamed on the wire, or told from another column; the search taught to
/// stop at a database as the tree does (a row found nowhere); `places`' fields misnamed, its pages not run through
/// `to_wire`; 101 ids answered `internal_error` instead of `limit_out_of_range`.
#[tokio::test]
#[ignore = "database"]
async fn a_database_and_the_places_of_its_rows_walk_the_wire() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let user = be::ok!(member(pool, "pages-places").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, user, 1).await, "a live session")?;
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let sign_in = Some(token.as_str());

    let (base_text, base) = made_page(&state, sign_in).await?;
    sqlx::query("UPDATE pages SET database = true WHERE id = $1").bind(base).execute(pool).await?;
    let (_, made) = be::ok!(
        call(&state, "/v1/api/pages/page/create", sign_in, json!({"parent_id": base_text})).await,
        "a row under it"
    )?;
    let row = be::ok!(data_of(&made), "its data")?;
    let row_text = be::ok!(id_of(&row), "its id")?;
    let row_id = be::ok!(uuid::Uuid::parse_str(&row_text), "and the id is a uuid")?;

    let (_, tree) = be::ok!(call(&state, "/v1/api/pages/tree", sign_in, json!({})).await, "the tree answers")?;
    let tree = be::ok!(data_of(&tree), "its data")?;
    let listed: Vec<(String, Option<Value>)> = be::some!(tree.as_array(), "the tree is a list")?
        .iter()
        .map(|page| (text(page, "id"), page.get("database").cloned()))
        .collect();
    be::eq!(listed, vec![(base_text.clone(), Some(json!(true)))], "the database stands marked, its row left out")?;

    plant_block(pool, row_id, "b-1", "a needle in a row").await?;
    let (_, found) =
        be::ok!(call(&state, "/v1/api/pages/search", sign_in, json!({"query": "needle"})).await, "the search answers")?;
    let found = be::ok!(data_of(&found), "its data")?;
    let hit = be::some!(
        found.get("pages").and_then(Value::as_array).and_then(|pages| pages.first()).and_then(|hit| hit.get("page")),
        "the row is found: {found}"
    )?;
    be::eq!(text(hit, "id"), row_text.clone(), "search finds the row the tree leaves out")?;
    be::eq!(hit.get("database"), Some(&json!(false)), "and says it is no database")?;

    let (status, placed) =
        be::ok!(call(&state, "/v1/api/pages/places", sign_in, json!({"ids": [row_text]})).await, "the places answer")?;
    be::eq!(status, StatusCode::OK, "a read of places answers 200")?;
    let placed = be::ok!(data_of(&placed), "its data")?;
    let place = be::some!(placed.as_array().and_then(|places| places.first()), "one place: {placed}")?;
    let page = be::some!(place.get("page"), "the place carries its page")?;
    be::eq!(text(page, "id"), row_text.clone(), "the row asked")?;
    be::eq!(place.get("standing"), Some(&json!(true)), "standing")?;
    let above: Vec<String> = be::some!(place.get("above").and_then(Value::as_array), "and what stands above it")?
        .iter()
        .map(|page| text(page, "id"))
        .collect();
    be::eq!(above, vec![base_text], "its database")?;

    let many: Vec<Value> = (0..101).map(|_| json!(row_text)).collect();
    let (_, envelope) =
        be::ok!(call(&state, "/v1/api/pages/places", sign_in, json!({"ids": many})).await, "the long read answers")?;
    be::eq!(code_of(&envelope)?.as_str(), "limit_out_of_range", "101 ids are refused by name")?;
    Ok(())
}

/// `under` on the wire: a database's page with its row and the page under that row, the page above it, the total; a
/// page never made is `not_found` by name.
///
/// Mutation this catches: the operation unmounted or at another path; `pages`, `above` or `total` misnamed, or its
/// pages not run through `to_wire`; a page that never was answered `internal_error` instead of `not_found`.
#[tokio::test]
#[ignore = "database"]
async fn the_pages_under_a_database_walk_the_wire() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let user = be::ok!(member(pool, "pages-under").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, user, 1).await, "a live session")?;
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let sign_in = Some(token.as_str());

    let (top_text, _) = made_page(&state, sign_in).await?;
    let (_, made) = be::ok!(
        call(&state, "/v1/api/pages/page/create", sign_in, json!({"parent_id": top_text})).await,
        "a database under it"
    )?;
    let base_text = be::ok!(id_of(&be::ok!(data_of(&made), "its data")?), "its id")?;
    let base = be::ok!(uuid::Uuid::parse_str(&base_text), "and the id is a uuid")?;
    sqlx::query("UPDATE pages SET database = true WHERE id = $1").bind(base).execute(pool).await?;
    let (_, made) = be::ok!(
        call(&state, "/v1/api/pages/page/create", sign_in, json!({"parent_id": base_text})).await,
        "a row in it"
    )?;
    let row_text = be::ok!(id_of(&be::ok!(data_of(&made), "its data")?), "its id")?;
    let (_, made) = be::ok!(
        call(&state, "/v1/api/pages/page/create", sign_in, json!({"parent_id": row_text})).await,
        "a page under the row"
    )?;
    let inner_text = be::ok!(id_of(&be::ok!(data_of(&made), "its data")?), "its id")?;

    let (status, read) =
        be::ok!(call(&state, "/v1/api/pages/under", sign_in, json!({"id": base_text})).await, "the read answers")?;
    be::eq!(status, StatusCode::OK, "a read of the pages under answers 200")?;
    let read = be::ok!(data_of(&read), "its data")?;
    let page = be::some!(read.get("page"), "the page asked: {read}")?;
    be::eq!(text(page, "id"), base_text.clone(), "the database")?;
    be::eq!(page.get("database"), Some(&json!(true)), "marked as one")?;
    let ids_in = |key: &str| -> erris::Result<Vec<String>> {
        let listed = be::some!(read.get(key).and_then(Value::as_array), "a list of {key}: {read}")?;
        Ok(listed.iter().map(|page| text(page, "id")).collect())
    };
    be::eq!(ids_in("above")?, vec![top_text], "the page above it")?;
    be::eq!(ids_in("pages")?, vec![row_text, inner_text], "its row, then the page under the row")?;
    be::eq!(read.get("total"), Some(&json!(2)), "both counted")?;

    let never = uuid::Uuid::new_v4().to_string();
    let (_, envelope) =
        be::ok!(call(&state, "/v1/api/pages/under", sign_in, json!({"id": never})).await, "the read answers")?;
    be::eq!(code_of(&envelope)?.as_str(), "not_found", "a page never made is not found by name")?;
    Ok(())
}
