//! The sign-in routes as a browser sees them: the destination gate, the cookie builders and their parsing,
//! the callback's refusals and the `start` bounce page. No database is reachable and none is needed — every
//! path here closes before the first query or is answered by a store that cannot be reached; the provider is
//! the closed port until a test raises a stand-in for it.

use crate::auth_routes::{bounce_html, provider_error_for_log, safe_return_to};
use crate::caller_tests::closed_state;
use crate::{Cookies, State};
use axum::body::Body;
use axum::extract::Request;
use axum::http::header::{self, COOKIE, LOCATION};
use axum::http::{HeaderMap, HeaderName, HeaderValue, StatusCode};
use axum::response::IntoResponse;
use axum::routing::get as route_get;
use erris::be;
use erris::prelude::*;
use oidc::FlowState;
use tokio::sync::watch;
use tokio_util::task::TaskTracker;
use tower::ServiceExt;

/// The public origin these tests run the router at.
const PUBLIC: &str = "http://127.0.0.1:5173";

/// A flow cookie minted for exactly these values — a browser hands back what `start` set, and the callback
/// tests need to know what it holds.
fn flow_cookie(state: &str, nonce: &str, verifier: &str, return_to: &str) -> erris::Result<String> {
    let flow = FlowState {
        state: state.to_string(),
        nonce: nonce.to_string(),
        verifier: verifier.to_string(),
        return_to: return_to.to_string(),
    };
    Ok(flow.encode().into_std()?)
}

/// The `GET` of a path with an optional raw `Cookie` header.
fn get(uri: &str, cookie: Option<&str>) -> erris::Result<Request> {
    let mut build = Request::builder().uri(uri);
    if let Some(cookie) = cookie {
        build = build.header(COOKIE, cookie);
    }
    Ok(build.body(Body::empty())?)
}

/// What an answer looks like from the outside: status, headers, the `Set-Cookie` values and the body.
struct Answer {
    status: StatusCode,
    headers: HeaderMap,
    cookies: Vec<String>,
    body: String,
}

impl Answer {
    fn header(&self, name: HeaderName) -> Option<&str> {
        self.headers.get(name).and_then(|value| value.to_str().ok())
    }

    fn location(&self) -> Option<&str> {
        self.header(LOCATION)
    }
}

async fn send(state: State, request: Request) -> erris::Result<Answer> {
    let answer = crate::router(state).oneshot(request).await;
    let response = be::some!(answer.ok(), "the router answers")?;
    let status = response.status();
    let headers = response.headers().clone();
    let cookies = response
        .headers()
        .get_all(header::SET_COOKIE)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .map(str::to_string)
        .collect();
    let bytes = be::ok!(axum::body::to_bytes(response.into_body(), usize::MAX).await, "the body arrives")?;
    Ok(Answer { status, headers, cookies, body: String::from_utf8_lossy(&bytes).into_owned() })
}

/// The destination gate is an allow-list of same-origin paths: exactly one leading `/`, no backslash, no
/// control characters, no length over 2048; everything else lands on `/`.
///
/// Mutation this catches: dropping the `//` rule — `//evil.example` is protocol-relative and leaves the
/// origin; dropping the backslash rule — `/\evil.example` re-parses the same way in a browser.
#[test]
fn return_to_survives_only_as_a_path_on_this_origin() -> erris::Result<()> {
    let long_ok = format!("/{}", "a".repeat(2047));
    let long_over = format!("/{}", "a".repeat(2048));
    for (raw, want) in [
        ("", "/"),
        ("/", "/"),
        ("/docs/1", "/docs/1"),
        ("/a?b=1&c=2", "/a?b=1&c=2"),
        (&long_ok, long_ok.as_str()),
        (&long_over, "/"),
        ("//evil.example", "/"),
        ("/\\evil.example", "/"),
        ("http://evil.example", "/"),
        ("https://evil.example/x", "/"),
        (" /docs/1", "/"),
        ("/tab\tdoc", "/"),
        ("/bell\u{7}doc", "/"),
        ("/del\u{7f}doc", "/"),
    ] {
        be::eq!(safe_return_to(raw), want, "`{raw:?}` must reduce to {want:?}")?;
    }
    Ok(())
}

/// The cookie builders: plain names on http, `__Host-` names plus `Secure` on https; the session cookie
/// lives `hours` (seconds on the wire), the flow cookie 600, and each clearer says `Max-Age=0` with the
/// same flags — a clearer missing `Secure` clears nothing on an https install.
///
/// Mutation this catches: dropping `Secure` from the clearer, or the session `Max-Age` carrying hours
/// where the wire wants seconds.
#[test]
fn the_cookie_builders_differ_from_the_plain_ones_only_by_prefix_and_secure() -> erris::Result<()> {
    let http = Cookies::for_public_url(PUBLIC);
    be::eq!(http.session_name(), "titus_session")?;
    be::eq!(http.flow_name(), "titus_oidc_flow")?;
    be::eq!(http.session("tok3n", 2), "titus_session=tok3n; Path=/; HttpOnly; SameSite=Lax; Max-Age=7200")?;
    be::eq!(http.flow("v1"), "titus_oidc_flow=v1; Path=/; HttpOnly; SameSite=Lax; Max-Age=600")?;
    be::eq!(http.clear_session(), "titus_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0")?;
    be::eq!(http.clear_flow(), "titus_oidc_flow=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0")?;

    let https = Cookies::for_public_url("https://titus.example");
    be::eq!(https.session_name(), "__Host-titus_session")?;
    be::eq!(https.flow_name(), "__Host-titus_oidc_flow")?;
    be::eq!(
        https.session("tok3n", 1),
        "__Host-titus_session=tok3n; Path=/; HttpOnly; SameSite=Lax; Max-Age=3600; Secure"
    )?;
    be::eq!(https.clear_flow(), "__Host-titus_oidc_flow=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure")?;

    // The scheme is matched case-insensitively, and surrounding blanks do not hide it: what changes is
    // observable as the names and the flags, which is all anyone may ask of it.
    be::eq!(
        Cookies::for_public_url(" HTTPS://titus.example ").session_name(),
        "__Host-titus_session",
        "the scheme is read past blanks and case"
    )?;
    be::eq!(Cookies::for_public_url("http://titus.example").session_name(), "titus_session", "http is not secure")?;
    be::eq!(Cookies::for_public_url("htt").session_name(), "titus_session", "a short URL is simply not https")?;
    Ok(())
}

/// Every `Cookie` header is the jar, and a pair that is not valid UTF-8 skips itself instead of taking
/// its header down: the session cookie riding in a second `Cookie` header is found, and a non-ASCII pair
/// beside it — one `to_str` of the whole header would refuse that header — does not hide it.
///
/// Mutation this catches: reading `get` instead of `get_all` — a jar that splits its cookies over two
/// headers is signed out mid-flight; or converting a header to text whole — one foreign cookie with a
/// non-ASCII byte erases the session cookie sharing its header, and the person is anonymously bounced.
#[test]
fn every_cookie_header_is_the_jar_and_one_bad_pair_skips_itself() -> erris::Result<()> {
    let cookies = Cookies::for_public_url(PUBLIC);

    // The session cookie beside a pair whose value is not valid UTF-8: as text the header is unreadable.
    let mut together = HeaderMap::new();
    together.append(
        COOKIE,
        be::ok!(HeaderValue::from_bytes(b"junk=\xff\xfe; titus_session=tok3n"), "the first header builds")?,
    );
    be::eq!(cookies.session_value(&together).as_deref(), Some("tok3n"), "the bad pair skips itself, not the cookie")?;

    // The session cookie only in a second `Cookie` header; the first carries a corrupt pair alone.
    let mut split = HeaderMap::new();
    split.append(COOKIE, be::ok!(HeaderValue::from_bytes(b"junk=\xff\xfe"), "the corrupt header builds")?);
    split.append(COOKIE, HeaderValue::from_static("titus_oidc_flow=v1; titus_session=tok4n"));
    be::eq!(cookies.session_value(&split).as_deref(), Some("tok4n"), "the second header is the jar too")?;
    be::eq!(cookies.flow_value(&split).as_deref(), Some("v1"), "and the flow cookie is read from it as well")?;

    // An unknown pair that is not text never ends the search either: the cookie after it still answers.
    let mut after = HeaderMap::new();
    after
        .append(COOKIE, be::ok!(HeaderValue::from_bytes(b"other=\xc3\x28; titus_session=tok5n"), "the header builds")?);
    be::eq!(cookies.session_value(&after).as_deref(), Some("tok5n"), "a corrupt unknown pair hides nothing")?;
    Ok(())
}

/// The cookie-name guard in its https direction: an install at an https public URL reads only the
/// `__Host-` names — a plain `titus_session` cookie, which a sibling domain can plant, names no session
/// there; the prefixed one does.
///
/// Mutation this catches: reading either name on either install — the sibling-domain cookie planted as
/// `titus_session` would open the API on an install that promised to read only its prefixed name.
#[test]
fn the_https_install_reads_only_the_prefixed_cookie_names() -> erris::Result<()> {
    let https = Cookies::for_public_url("https://titus.example");
    let mut plain = HeaderMap::new();
    plain.append(COOKIE, HeaderValue::from_static("titus_session=tok3n; titus_oidc_flow=v1"));
    be::none!(https.session_value(&plain).as_deref(), "the plain session name is not the https install's")?;
    be::none!(https.flow_value(&plain).as_deref(), "nor is the plain flow name")?;

    let mut prefixed = HeaderMap::new();
    prefixed.append(COOKIE, HeaderValue::from_static("__Host-titus_session=tok3n; __Host-titus_oidc_flow=v1"));
    be::eq!(https.session_value(&prefixed).as_deref(), Some("tok3n"), "the prefixed session name is")?;
    be::eq!(https.flow_value(&prefixed).as_deref(), Some("v1"), "and so is the prefixed flow name")?;
    Ok(())
}

/// Every callback refusal — no flow cookie, a state that does not match it, the provider's own error, and a
/// passed login carrying no code — answers `302 /sign-in?error=oidc` with the flow cookie cleared: one
/// destination for all, so the answer names no check, and no flow state survives the attempt.
///
/// Mutation this catches: comparing the state without checking emptiness — a callback with no `state` at
/// all would pass against a crafted cookie whose field is empty; or a refusal forgetting the clear, which
/// lets a stale flow cookie replay against the next attempt. The closed provider answers the same shape,
/// so the same cases also run against a stand-in that really would sign in — see `auth_routes_db_tests`.
#[tokio::test]
async fn every_callback_refusal_lands_on_sign_in_with_the_flow_cleared() -> erris::Result<()> {
    let encoded = be::ok!(flow_cookie("state-A", "nonce-N", "verifier-V", "/docs/9"), "the flow encodes")?;
    let error_uri = "/v1/auth/callback?state=state-A&error=access_denied&code=c";
    let cases: [(&str, Option<&str>); 4] = [
        ("/v1/auth/callback?state=state-A&code=c", None),
        ("/v1/auth/callback?state=state-B&code=c", Some(&encoded)),
        (error_uri, Some(&encoded)),
        ("/v1/auth/callback?state=state-A", Some(&encoded)),
    ];
    for (uri, cookie) in cases {
        let state = be::ok!(closed_state(PUBLIC), "the closed state builds")?;
        let request = be::ok!(get(uri, cookie), "the callback request builds")?;
        let answer = be::ok!(send(state, request).await, "the router answers")?;
        be::eq!(answer.status, StatusCode::FOUND, "`{uri}` with cookie {cookie:?} must redirect")?;
        be::eq!(answer.location(), Some("/sign-in?error=oidc"), "one destination for every refusal")?;
        be::eq!(
            &answer.cookies,
            &vec!["titus_oidc_flow=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0".to_string()],
            "the flow cookie is cleared and nothing else is touched"
        )?;
    }
    Ok(())
}

/// `start` answers the callback's kind of page — `200`, `no-store`, `no-referrer`, no `Location` — with
/// the flow cookie set and the page carrying the browser to the provider's authorization endpoint: the
/// `state` in the address is the one in the cookie, PKCE goes out as `S256`, and `return_to` rides inside
/// the cookie, never the address and never the page. The address sits escaped in the page's attributes.
///
/// Mutation this catches: answering `302` — proxies and CDNs that strip `Set-Cookie` from a redirect would
/// drop the flow cookie and every sign-in would die at the callback as `no usable flow cookie`; or putting
/// `return_to` in the authorization URL — provider logs and browser history would learn where people were
/// going; or embedding the address unescaped — one raw `&` or quote and the page's attribute breaks.
#[tokio::test]
async fn start_answers_a_bounce_page_that_carries_the_browser_to_the_provider() -> erris::Result<()> {
    let stand_in = be::ok!(stand_in_discovery().await, "the stand-in provider is serving")?;

    let pool = db::connect_lazy(&db::DatabaseConfig {
        url: "postgres://titus:titus_dev_password@127.0.0.1:1/titus".to_string(),
        max_connections: 1,
    })?;
    let provider = oidc::Provider::configure(oidc::OidcConfig {
        issuer: stand_in.base.clone(),
        client_id: "titus".to_string(),
        client_secret: None,
        redirect_url: format!("{}/v1/auth/callback", stand_in.base),
        token_endpoint_auth_method: None,
    })
    .into_std()?;
    let state = State {
        rooms: crate::caller_tests::closed_rooms(&pool)?,
        assets: crate::caller_tests::closed_assets()?,
        links: None,
        pool,
        provider,
        cookies: Cookies::for_public_url(PUBLIC),
        session_hours: 1,
        public_url: PUBLIC.to_string(),
        sockets: crate::SocketTimings::default(),
        stopping: watch::channel(false).1,
        sockets_live: TaskTracker::new(),
    };

    let request = be::ok!(get("/v1/auth/start?return_to=/docs/7", None), "the start request builds")?;
    let answer = be::ok!(send(state, request).await, "start answers")?;
    be::eq!(answer.status, StatusCode::OK, "a page, not a redirect")?;
    be::none!(answer.location(), "no Location rides the page")?;
    be::eq!(answer.header(header::CACHE_CONTROL), Some("no-store"), "the page never enters a cache")?;
    be::eq!(answer.header(header::REFERRER_POLICY), Some("no-referrer"), "and its addresses go no further")?;

    be::contains!(
        &answer.body,
        &format!("{}/authorize?", stand_in.base),
        "the page heads for the provider's endpoint"
    )?;
    be::contains!(&answer.body, "&amp;client_id=titus", "the address is escaped into the HTML attribute")?;
    be::contains!(&answer.body, "redirect_uri=http%3A%2F%2F")?;
    be::contains!(&answer.body, "code_challenge_method=S256")?;
    be::contains!(&answer.body, "nonce=")?;
    be::sure!(
        !answer.body.contains("return_to") && !answer.body.contains("/docs/7"),
        "the destination never goes to the provider or into the page"
    )?;
    be::sure!(
        answer.body.chars().all(|c| !c.is_control() || c == '\n'),
        "no control character escaped into the page beyond its own newlines"
    )?;

    be::eq!(answer.cookies.len(), 1, "one Set-Cookie: the flow")?;
    let flow_value = be::some!(
        answer.cookies.first().and_then(|c| c.strip_prefix("titus_oidc_flow=")).and_then(|c| c.split(';').next()),
        "it is the flow cookie, with the 600-second Max-Age"
    )?
    .to_string();
    be::contains!(answer.cookies.first().map(String::as_str).unwrap_or_default(), "Max-Age=600")?;
    let flow = be::some!(FlowState::decode(&flow_value), "and it decodes as a flow state")?;
    be::eq!(&flow.return_to, "/docs/7", "the destination rides in the cookie")?;
    be::contains!(&answer.body, &flow.state, "the page carries the cookie's own state")?;
    be::contains!(&answer.body, &format!("nonce={}", flow.nonce), "and the cookie's nonce")?;
    Ok(())
}

/// A provider that cannot be reached at all sends `start` to `error=provider` — the sign-in screen's other
/// error word, because a dead IdP is the operator's problem, not a refused login. Refusals keep the plain
/// `302`: they carry no cookie that must survive the hop.
///
/// Mutation this catches: letting the discovery failure surface as a `500` on a browser navigation, or
/// refusing it with `error=oidc` — the screen would blame the person's login for an IdP outage.
#[tokio::test]
async fn a_provider_that_cannot_be_reached_sends_the_browser_to_error_provider() -> erris::Result<()> {
    let state = be::ok!(closed_state(PUBLIC), "the closed state builds")?;
    let request = be::ok!(get("/v1/auth/start", None), "the start request builds")?;
    let answer = be::ok!(send(state, request).await, "the router answers")?;
    be::eq!(answer.status, StatusCode::FOUND)?;
    be::eq!(answer.location(), Some("/sign-in?error=provider"))?;
    be::empty!(&answer.cookies, "no flow cookie survives a provider that never answered")?;
    Ok(())
}

/// The sign-out's CSRF gate: a `POST` whose `Sec-Fetch-Site` says `cross-site` is refused `403` before
/// the session is touched, and a `POST` whose `Origin` is not the install's public origin is refused the
/// same way; the install's own same-origin `POST` signs out exactly as before — `204` with the cookie
/// cleared (the closed pool cannot delete the row, and the answer is still done). A `POST` that states
/// nothing — `sign_out_without_a_cookie_is_done_too` on the database, curl, any headerless tool — passes.
///
/// Mutation this catches: dropping the gate — any page on the net ends every session this browser holds
/// with one form post; or refusing on absent headers — the honest sign-out of a tool that states no
/// origin would flash an error at a person who is already gone.
#[tokio::test]
async fn sign_out_refuses_cross_site_posts_and_serves_the_same_origin_one() -> erris::Result<()> {
    let cross_fetch = Request::builder()
        .method("POST")
        .uri("/v1/auth/sign-out")
        .header("sec-fetch-site", "cross-site")
        .body(Body::empty());
    let state = be::ok!(closed_state(PUBLIC), "the closed state builds")?;
    let answer = be::ok!(send(state, be::ok!(cross_fetch, "the request builds")?).await, "sign-out answers")?;
    be::eq!(answer.status, StatusCode::FORBIDDEN, "a cross-site sign-out is refused")?;
    be::empty!(&answer.cookies, "a refusal clears nothing — it signs nobody out or in")?;

    let foreign_origin = Request::builder()
        .method("POST")
        .uri("/v1/auth/sign-out")
        .header(header::ORIGIN, "http://evil.example")
        .body(Body::empty());
    let state = be::ok!(closed_state(PUBLIC), "the closed state builds")?;
    let answer = be::ok!(send(state, be::ok!(foreign_origin, "the request builds")?).await, "sign-out answers")?;
    be::eq!(answer.status, StatusCode::FORBIDDEN, "another origin is refused whatever else it claims")?;

    let same_origin = Request::builder()
        .method("POST")
        .uri("/v1/auth/sign-out")
        .header(header::ORIGIN, PUBLIC)
        .header("sec-fetch-site", "same-origin")
        .body(Body::empty());
    let state = be::ok!(closed_state(PUBLIC), "the closed state builds")?;
    let answer = be::ok!(send(state, be::ok!(same_origin, "the request builds")?).await, "sign-out answers")?;
    be::eq!(answer.status, StatusCode::NO_CONTENT, "the install's own page signs out as always")?;
    be::eq!(
        &answer.cookies,
        &vec!["titus_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0".to_string()],
        "the cookie is cleared whatever the store could not delete"
    )?;
    Ok(())
}

/// The log-forging guard: what the provider's `error` keeps for the log is 200 characters, counted in
/// characters, and the caller logs it with Debug so newlines and quotes stay visible as escapes.
///
/// Mutation this catches: dropping the cap — an attacker-sized `error` carrying a newline writes forged
/// lines under the callback's own; or capping by bytes — a multi-byte value would lose half its length,
/// or split a character and print a replacement glyph.
#[test]
fn the_provider_error_kept_for_the_log_is_capped_at_two_hundred_characters() -> erris::Result<()> {
    let forged = "access_denied\nINFO forged a second line".repeat(20);
    be::eq!(provider_error_for_log(&forged).chars().count(), 200, "the cap is 200 characters")?;
    let multibyte = "é".repeat(250);
    be::eq!(provider_error_for_log(&multibyte).chars().count(), 200, "and it counts characters, not bytes")?;
    be::eq!(provider_error_for_log("access_denied"), "access_denied", "a real code rides whole")?;
    be::eq!(provider_error_for_log(""), "", "and an empty value stays empty")?;
    Ok(())
}

/// The bounce page carries its target twice — the meta refresh and the anchor the script reads — and both
/// escaped: a target with a quote or an angle bracket must not close out of its attribute.
///
/// Mutation this catches: embedding the target raw anywhere — `return_to` is client state again by the
/// callback, and one unescaped copy is an XSS on the install's own origin.
#[test]
fn the_bounce_page_escapes_its_target_into_the_dom() -> erris::Result<()> {
    let page = bounce_html(r#"/x"><script>alert(1)</script>"#);
    be::sure!(!page.contains(r#"href="/x""#), "the raw target must not open the attribute")?;
    be::contains!(&page, "&lt;script&gt;alert(1)&lt;/script&gt;", "the target stands escaped")?;
    be::contains!(&page, "location.replace", "the script is there for browsers with scripts")?;
    be::contains!(&page, "http-equiv=\"refresh\"", "the meta refresh is there without them")?;
    be::contains!(&page, "&quot;", "the quote is escaped too")?;
    Ok(())
}

/// The in-process stand-in: a discovery document naming itself.
struct StandIn {
    base: String,
    _server: tokio::task::JoinHandle<()>,
}

async fn stand_in_discovery() -> erris::Result<StandIn> {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let base = format!("http://{}", listener.local_addr()?);
    let document = serde_json::json!({
        "issuer": base,
        "authorization_endpoint": format!("{base}/authorize"),
        "token_endpoint": format!("{base}/token"),
        "jwks_uri": format!("{base}/certs"),
    })
    .to_string();
    let app = axum::Router::new().route(
        "/.well-known/openid-configuration",
        route_get(move || {
            let document = document.clone();
            async move { ([(header::CONTENT_TYPE, "application/json")], document).into_response() }
        }),
    );
    let server = tokio::spawn(async move {
        axum::serve(listener, app).await.ok();
    });
    Ok(StandIn { base, _server: server })
}
