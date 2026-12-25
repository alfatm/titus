//! `LinksService.preview` over a real PostgreSQL and an in-memory [`MemStore`], reading a page from a server the
//! test starts on `127.0.0.1`: the picture kept as an asset, bytes that are no picture dropped, and each refusal
//! under its code. They carry `#[ignore = "database"]` and run under `just test-db`.

use crate::asset_store_db_tests::MemStore;
use crate::caller_tests::{closed_assets, closed_rooms};
use crate::links::Links;
use crate::{Cookies, State, asset_store};
use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use axum::response::IntoResponse;
use axum::routing::get;
use erris::be;
use erris::prelude::*;
use generated_api::generated::links_service_router;
use oidc::Profile;
use sqlx::PgPool;
use std::sync::Arc;
use testkit::Database;
use tokio::sync::watch;
use tokio_util::task::TaskTracker;
use tower::ServiceExt;

/// A PNG's first sixteen bytes: a picture by its bytes.
const PNG: &[u8] = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR";

/// The router state riding a real test database, as `assets_db_tests` builds it.
fn state_on(pool: &PgPool) -> erris::Result<State> {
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
        rooms: closed_rooms(pool)?,
        assets: closed_assets()?,
        links: None,
        sockets: crate::SocketTimings::default(),
        stopping: watch::channel(false).1,
        sockets_live: TaskTracker::new(),
    })
}

/// A signed-in member's session token.
async fn session(pool: &PgPool, subject: &str) -> erris::Result<String> {
    let profile = Profile {
        subject: subject.to_string(),
        email: Some(format!("{subject}@example")),
        email_verified: None,
        name: Some(format!("Member {subject}")),
        picture: None,
    };
    let user = auth::sign_in::sign_in(pool, "http://issuer.test", &profile).await?;
    let token = auth::session::issue(pool, user, 1).await?;
    Ok(token.as_str().to_owned())
}

/// The site: a page whose picture is a PNG and whose icon claims to be one but is text.
async fn site() -> erris::Result<String> {
    let page = concat!(
        r#"<meta property="og:title" content="A page"><meta property="og:image" content="/thumb.png">"#,
        r#"<link rel=icon href="/icon.png">"#
    );
    let app = axum::Router::new()
        .route("/", get(move || async move { ([(header::CONTENT_TYPE, "text/html")], page).into_response() }))
        .route("/thumb.png", get(|| async { ([(header::CONTENT_TYPE, "image/png")], PNG).into_response() }))
        .route(
            "/icon.png",
            get(|| async { ([(header::CONTENT_TYPE, "image/png")], "<html>no picture").into_response() }),
        );
    let listener = be::ok!(tokio::net::TcpListener::bind("127.0.0.1:0").await)?;
    let at = be::ok!(listener.local_addr())?;
    tokio::spawn(async move { axum::serve(listener, app).await });
    Ok(format!("http://{at}/"))
}

/// The links router over `reader`, under the same state layer [`crate::router`] mounts.
fn links_router<S: journal::ObjectStore>(
    pool: &PgPool,
    store: Arc<S>,
    reader: Option<Arc<linkpreview::Reader>>,
) -> erris::Result<axum::Router> {
    links_router_within(pool, store, reader, 1024)
}

/// [`links_router`] where an upload holds at most `max_bytes`.
fn links_router_within<S: journal::ObjectStore>(
    pool: &PgPool,
    store: Arc<S>,
    reader: Option<Arc<linkpreview::Reader>>,
    max_bytes: u64,
) -> erris::Result<axum::Router> {
    let state = state_on(pool)?;
    Ok(axum::Router::new()
        .merge(links_service_router(Links::new(pool.clone(), store, reader, max_bytes)))
        .layer(axum::middleware::from_fn_with_state(state, crate::inject_state)))
}

/// `POST` the preview of `url` with the session.
async fn post_preview(router: axum::Router, token: &str, url: &str) -> erris::Result<serde_json::Value> {
    let body = serde_json::json!({ "url": url }).to_string();
    let request = Request::builder()
        .method("POST")
        .uri("/v1/api/links/preview")
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::COOKIE, format!("titus_session={token}"))
        .body(Body::from(body));
    let request = be::ok!(request, "the request builds")?;
    let answer = be::some!(router.oneshot(request).await.ok(), "the router answers")?;
    be::eq!(answer.status(), StatusCode::OK, "answers and refusals ride 200")?;
    let bytes = be::ok!(axum::body::to_bytes(answer.into_body(), usize::MAX).await, "the body arrives")?;
    Ok(be::ok!(serde_json::from_slice(&bytes), "the body is JSON")?)
}

/// The code of the refusal an answer carries.
fn code(body: &serde_json::Value) -> Option<String> {
    let errors = body.get("errors")?.as_array()?;
    Some(errors.first()?.get("code")?.as_str()?.to_owned())
}

/// A loopback reader: the test's own site, any port.
fn loopback_reader() -> erris::Result<Arc<linkpreview::Reader>> {
    let rule = linkpreview::Rule { ip: |ip| ip.is_loopback(), port: |_port| true };
    Ok(Arc::new(linkpreview::Reader::new(rule)?))
}

/// The preview answers the page's title and its picture as `asset:<id>`, kept with its row; the icon, text
/// claiming to be a PNG, is dropped and nothing of it kept.
///
/// Mutation this catches: the site's claim trusted (the text kept and served as a picture); the picture answered
/// without being kept (no object, no row behind `asset:<id>`).
#[tokio::test]
#[ignore = "database"]
async fn a_preview_keeps_the_page_s_picture() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let token = session(pool, "links-a").await?;
    let store = Arc::new(MemStore::new());
    let url = site().await?;
    let router = links_router(pool, Arc::clone(&store), Some(loopback_reader()?))?;
    let body = post_preview(router, &token, &url).await?;
    let data = be::some!(body.get("data"), "the preview answers: {body}")?;
    be::eq!(data.get("url").and_then(|url| url.as_str()), Some(url.as_str()), "the address as given")?;
    be::eq!(data.get("title").and_then(|title| title.as_str()), Some("A page"))?;
    let id = asset_store::asset_id(PNG);
    be::eq!(data.get("thumb").and_then(|thumb| thumb.as_str()), Some(format!("asset:{id}").as_str()))?;
    be::eq!(data.get("icon"), None, "the text is no icon")?;
    be::eq!(store.len().await, 1, "only the picture is kept")?;
    let row = be::ok!(pages::assets::find(pool, &id).await)?;
    be::eq!(row.map(|row| row.media_type), Some("image/png".to_owned()), "its row stands")?;
    Ok(())
}

/// A store that answers nothing: the page's title is answered, without the picture.
///
/// Mutation this catches: a picture that could not be kept refusing the whole preview, its texts lost.
#[tokio::test]
#[ignore = "database"]
async fn a_picture_that_cannot_be_kept_leaves_the_texts() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let token = session(pool, "links-c").await?;
    let url = site().await?;
    let router = links_router(pool, closed_assets()?.store, Some(loopback_reader()?))?;
    let body = post_preview(router, &token, &url).await?;
    let data = be::some!(body.get("data"), "the preview answers: {body}")?;
    be::eq!(data.get("title").and_then(|title| title.as_str()), Some("A page"))?;
    be::eq!(data.get("thumb"), None)?;
    Ok(())
}

/// A picture of exactly the install's upload bound is kept, one a byte larger is not, its texts answered.
///
/// Mutation this catches: the install's bound unread (a picture larger than any upload may be kept).
#[tokio::test]
#[ignore = "database"]
async fn no_picture_past_the_upload_bound_is_kept() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let token = session(pool, "links-d").await?;
    let url = site().await?;
    let size = u64::try_from(PNG.len())?;
    for (bound, kept) in [(size, true), (size.saturating_sub(1), false)] {
        let store = Arc::new(MemStore::new());
        let router = links_router_within(pool, Arc::clone(&store), Some(loopback_reader()?), bound)?;
        let body = post_preview(router, &token, &url).await?;
        let data = be::some!(body.get("data"), "the preview answers: {body}")?;
        be::eq!(data.get("title").and_then(|title| title.as_str()), Some("A page"))?;
        be::eq!(data.get("thumb").is_some(), kept, "a bound of {bound}")?;
    }
    Ok(())
}

/// Previews turned off refuse `link_refused` and read nothing; under the install's rule a loopback address is
/// `link_refused`; a page with nothing in it is `link_unreadable`.
///
/// Mutation this catches: the switch ignored (the site read with previews off); the two refusals swapped.
#[tokio::test]
#[ignore = "database"]
async fn each_refusal_answers_its_code() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let token = session(pool, "links-b").await?;
    let store = Arc::new(MemStore::new());
    let url = site().await?;
    let off = post_preview(links_router(pool, Arc::clone(&store), None)?, &token, &url).await?;
    be::eq!(code(&off).as_deref(), Some("link_refused"), "previews off: {off}")?;
    be::eq!(store.len().await, 0, "nothing was read, nothing kept")?;
    let public = Arc::new(linkpreview::Reader::new(linkpreview::Rule::PUBLIC)?);
    let refused = post_preview(links_router(pool, Arc::clone(&store), Some(public))?, &token, &url).await?;
    be::eq!(code(&refused).as_deref(), Some("link_refused"), "a loopback address: {refused}")?;
    let empty = format!("{url}thumb.png");
    let unreadable =
        post_preview(links_router(pool, Arc::clone(&store), Some(loopback_reader()?))?, &token, &empty).await?;
    be::eq!(code(&unreadable).as_deref(), Some("link_unreadable"), "a picture is no page: {unreadable}")?;
    Ok(())
}
