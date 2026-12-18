//! `PagesService` over a real PostgreSQL, through the same router a browser hits: the session guard, the
//! JSON envelope, the declared codes. They carry `#[ignore = "database"]` and run under `just test-db`.

use crate::{Cookies, State};
use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use erris::be;
use erris::prelude::*;
use model::id::{PageId, UserId};
use oidc::Profile;
use serde_json::{Value, json};
use sqlx::PgPool;
use testkit::Database;
use tokio::sync::watch;
use tokio_util::task::TaskTracker;
use tower::ServiceExt;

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
        ("/v1/api/pages/trash", json!({})),
        ("/v1/api/pages/search", json!({"query": "x"})),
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
/// answers by id with its title in marked parts and its block with a marked snippet.
///
/// Mutation this catches: a wire name wrong (the dialog could read neither the parts nor the block id);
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
