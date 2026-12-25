//! The sign-in routes over a real PostgreSQL: `sign-out` ending a session, and the callback's success path
//! end to end against an in-process provider that signs a real ES256 ID token at test time. They carry
//! `#[ignore = "database"]` and run under `just test-db`.

use crate::{Cookies, State};
use aws_lc_rs::rand::SystemRandom;
use aws_lc_rs::signature::{ECDSA_P256_SHA256_FIXED_SIGNING, EcdsaKeyPair, KeyPair as _, Signature};
use axum::body::Body;
use axum::extract::{Form, Request};
use axum::http::StatusCode;
use axum::http::header::{self, COOKIE, LOCATION};
use axum::response::IntoResponse;
use axum::routing::{get, post};
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use erris::be;
use erris::prelude::*;
use oidc::FlowState;
use sqlx::PgPool;
use std::collections::HashMap;
use testkit::Database;
use tokio::sync::watch;
use tokio_util::task::TaskTracker;
use tower::ServiceExt;

/// The state riding a real database, at the given public origin.
fn state_on(pool: &PgPool, base: &str) -> erris::Result<State> {
    let provider = oidc::Provider::configure(oidc::OidcConfig {
        issuer: base.to_string(),
        client_id: "titus".to_string(),
        client_secret: None,
        redirect_url: format!("{base}/v1/auth/callback"),
        token_endpoint_auth_method: None,
    })?;
    Ok(State {
        pool: pool.clone(),
        provider,
        cookies: Cookies::for_public_url(base),
        session_hours: 2,
        public_url: base.to_string(),
        rooms: crate::caller_tests::closed_rooms(pool)?,
        assets: crate::caller_tests::closed_assets()?,
        links: None,
        sockets: crate::SocketTimings::default(),
        stopping: watch::channel(false).1,
        sockets_live: TaskTracker::new(),
    })
}

struct Answer {
    status: StatusCode,
    headers: axum::http::HeaderMap,
    location: Option<String>,
    cookies: Vec<String>,
    body: String,
}

impl Answer {
    fn header(&self, name: axum::http::HeaderName) -> Option<&str> {
        self.headers.get(name).and_then(|value| value.to_str().ok())
    }
}

async fn send(state: State, request: Request) -> erris::Result<Answer> {
    let answer = crate::router(state).oneshot(request).await;
    let response = be::some!(answer.ok(), "the router answers")?;
    let status = response.status();
    let headers = response.headers().clone();
    let location = response.headers().get(LOCATION).and_then(|value| value.to_str().ok()).map(str::to_string);
    let cookies = response
        .headers()
        .get_all(header::SET_COOKIE)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .map(str::to_string)
        .collect();
    let bytes = be::ok!(axum::body::to_bytes(response.into_body(), usize::MAX).await, "the body arrives")?;
    Ok(Answer { status, headers, location, cookies, body: String::from_utf8_lossy(&bytes).into_owned() })
}

/// A live session, signed out: the row is gone at once — the sign-out is what ends a session, not its
/// expiry — and the cookie is cleared with the install's exact flags.
///
/// Mutation this catches: `sign-out` only clearing the cookie — the token would stand live in the database
/// for anyone who copied it; or the clear omitting the flags, clearing nothing on an https install.
#[tokio::test]
#[ignore = "database"]
async fn sign_out_deletes_the_session_and_clears_the_cookie() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let profile = oidc::Profile {
        subject: "out-a".to_string(),
        email: None,
        email_verified: None,
        name: Some("Out A".to_string()),
        picture: None,
    };
    let user = be::ok!(auth::sign_in::sign_in(pool, "http://127.0.0.1:5173", &profile).await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, user, 2).await, "a live session")?;

    let state = be::ok!(state_on(pool, "http://127.0.0.1:5173"), "the state rides the test database")?;
    let request = Request::builder()
        .method("POST")
        .uri("/v1/auth/sign-out")
        .header(COOKIE, format!("titus_session={}", token.as_str()))
        .body(Body::empty());
    let answer = be::ok!(send(state, be::ok!(request, "the request builds")?).await, "sign-out answers")?;
    be::eq!(answer.status, StatusCode::NO_CONTENT)?;
    be::eq!(
        &answer.cookies,
        &vec!["titus_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0".to_string()],
        "the cookie is cleared with the http install's flags"
    )?;
    let left: i64 = sqlx::query_scalar("SELECT count(*) FROM sessions").fetch_one(pool).await?;
    be::eq!(left, 0, "the session row is gone, not merely expired")?;
    let gone = be::ok!(auth::session::resolve(pool, token.as_str()).await, "the resolve after sign-out")?;
    be::none!(gone, "the token resolves to nobody")?;
    Ok(())
}

/// Signing out with no cookie at all still answers `204` with the clear: the browser is signed out either
/// way.
///
/// Mutation this catches: refusing a sign-out with no cookie — the button would flash an error at a person
/// who is already gone.
#[tokio::test]
#[ignore = "database"]
async fn sign_out_without_a_cookie_is_done_too() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let state = be::ok!(state_on(database.pool(), "http://127.0.0.1:5173"), "the state rides the test database")?;
    let request = Request::builder().method("POST").uri("/v1/auth/sign-out").body(Body::empty());
    let answer = be::ok!(send(state, be::ok!(request, "the request builds")?).await, "sign-out answers")?;
    be::eq!(answer.status, StatusCode::NO_CONTENT)?;
    Ok(())
}

/// The callback's success, end to end: exchange, verification of a real ES256 ID token carrying the flow's
/// nonce, the member row, the session row, and the bounce page — `200`, `no-store`, the session cookie set
/// and the flow cookie cleared, the browser sent to `return_to`.
///
/// Mutation this catches: verifying with `nonce: None` — a token minted for another flow (another browser's
/// callback, captured whole) would sign this one in; or answering `302` — a TLS-terminating CDN strips
/// `Set-Cookie` from the redirect and the session would evaporate.
#[tokio::test]
#[ignore = "database"]
async fn the_callback_signs_in_against_a_provider_that_really_signs_tokens() -> erris::Result<()> {
    let database = Database::migrated().await?;

    // The provider's key and the token it will hand out, minted for exactly one nonce.
    let key = be::ok!(EcdsaKeyPair::generate(&ECDSA_P256_SHA256_FIXED_SIGNING), "the ES256 key mints")?;
    let public = key.public_key().as_ref().to_vec();
    let now = oidc::token::now_seconds();
    let state_value = "state-S";
    let nonce = "nonce-for-this-flow-only";
    let verifier = "verifier-V";

    let stand_in = be::ok!(
        stand_in_provider(&key, &public, nonce, &challenge_s256(verifier), now).await,
        "the stand-in provider is serving"
    )?;

    let state = be::ok!(state_on(database.pool(), &stand_in.base), "the state rides the test database")?;

    // What `start` would have left in the browser's jar.
    let flow = FlowState {
        state: state_value.to_string(),
        nonce: nonce.to_string(),
        verifier: verifier.to_string(),
        return_to: "/docs/3".to_string(),
    };
    let cookie = format!("titus_oidc_flow={}", flow.encode().into_std()?);

    let request = Request::builder()
        .uri(format!("/v1/auth/callback?state={state_value}&code=the-code&scope=openid"))
        .header(COOKIE, &cookie)
        .body(Body::empty());
    let answer = be::ok!(send(state, be::ok!(request, "the callback request builds")?).await, "the callback answers")?;

    be::eq!(answer.status, StatusCode::OK, "success answers the bounce page, not a redirect")?;
    be::eq!(answer.header(header::CACHE_CONTROL), Some("no-store"), "the page is not cacheable")?;
    be::eq!(
        answer.header(header::REFERRER_POLICY),
        Some("no-referrer"),
        "the callback URL carries the code and the state — the page sends no referrer onward"
    )?;
    be::contains!(&answer.body, "url=/docs/3", "the meta refresh heads for the destination")?;
    be::contains!(&answer.body, "href=\"/docs/3\"", "and so does the link the script reads")?;

    // Two Set-Cookies: the session minted, the flow cleared — and nothing about the flow left standing.
    be::eq!(answer.cookies.len(), 2, "the session cookie and the flow clear")?;
    let session_value = be::some!(
        answer.cookies.first().and_then(|c| c.strip_prefix("titus_session=")).and_then(|c| c.split(';').next()),
        "the first is the new session"
    )?
    .to_string();
    be::contains!(
        answer.cookies.first().map(String::as_str).unwrap_or_default(),
        "Max-Age=7200",
        "the session lives the configured two hours"
    )?;
    be::contains!(
        answer.cookies.get(1).map(String::as_str).unwrap_or_default(),
        "titus_oidc_flow=;",
        "and the flow cookie is cleared"
    )?;

    // The member row exists, keyed by the token's subject, with the profile's fields; the session row
    // resolves to exactly that member.
    let member = be::ok!(auth::session::resolve(database.pool(), &session_value).await, "the minted session resolves")?;
    let member = be::some!(member, "the cookie the page carries opens a session")?;
    be::eq!(&member.name, "Drea T", "the profile's name reached the account")?;
    be::eq!(member.email.as_deref(), Some("drea@example"), "and its email")?;
    be::eq!(member.picture_url.as_deref(), Some("https://pic.example/a.png"), "and its picture")?;
    let (issuer, subject): (String, String) =
        sqlx::query_as("SELECT oidc_issuer, oidc_subject FROM users WHERE id = $1")
            .bind(member.id.0)
            .fetch_one(database.pool())
            .await?;
    be::eq!(issuer.as_str(), stand_in.base.as_str(), "the account is keyed by the configured issuer")?;
    be::eq!(subject.as_str(), "subject-42", "and by the token's sub")?;
    Ok(())
}

/// The same callback with the right state but a token carrying another flow's nonce: refused — the nonce is
/// the replay gate and it is checked.
///
/// Mutation this catches: passing `None` as the expected nonce to the verifier — the test's token names a
/// different nonce and the sign-in would sail through anyway.
#[tokio::test]
#[ignore = "database"]
async fn a_callback_whose_token_carries_another_nonce_is_refused() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let key = be::ok!(EcdsaKeyPair::generate(&ECDSA_P256_SHA256_FIXED_SIGNING), "the ES256 key mints")?;
    let public = key.public_key().as_ref().to_vec();
    let now = oidc::token::now_seconds();

    // The provider's token names a nonce the flow cookie does not carry; its verifier is the flow's.
    let stand_in = be::ok!(
        stand_in_provider(&key, &public, "nonce-of-another-browser", &challenge_s256("verifier-V"), now).await,
        "the stand-in serves"
    )?;
    let state = be::ok!(state_on(database.pool(), &stand_in.base), "the state rides")?;
    let flow = FlowState {
        state: "state-S".to_string(),
        nonce: "nonce-of-this-browser".to_string(),
        verifier: "verifier-V".to_string(),
        return_to: "/".to_string(),
    };
    let cookie = format!("titus_oidc_flow={}", flow.encode().into_std()?);
    let request = Request::builder()
        .uri("/v1/auth/callback?state=state-S&code=the-code")
        .header(COOKIE, &cookie)
        .body(Body::empty());
    let answer = be::ok!(send(state, be::ok!(request, "the request builds")?).await, "the callback answers")?;
    be::eq!(answer.status, StatusCode::FOUND)?;
    be::eq!(answer.location.as_deref(), Some("/sign-in?error=oidc"), "the refusal names nothing beyond oidc")?;
    let left: i64 = sqlx::query_scalar("SELECT count(*) FROM sessions").fetch_one(database.pool()).await?;
    be::eq!(left, 0, "no session was minted on the way out")?;
    Ok(())
}

/// Every callback refusal — no flow cookie, a state that does not match it, an empty state, the
/// provider's `error`, an empty code — run against the stand-in that really would sign the caller in.
/// Against a provider that never answers, a dropped check still lands on the refusal through the failed
/// exchange, so only a provider that says yes pins the checks themselves: a dropped check reaches the
/// sign-in here, and the empty `sessions` and `users` tables are what say none happened.
///
/// Mutation this catches: dropping or weakening a callback check — the state no longer compared to the
/// cookie, an empty `state` passing against a cookie with an empty one, an `error` answer still exchanging
/// its code — each would sign `subject-42` in and mint a session row. The empty-code check is not pinned:
/// the stand-in, like any provider, refuses to exchange an empty code, so dropping it changes nothing here.
#[tokio::test]
#[ignore = "database"]
async fn every_callback_refusal_holds_against_a_provider_that_would_sign_in() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let key = be::ok!(EcdsaKeyPair::generate(&ECDSA_P256_SHA256_FIXED_SIGNING), "the ES256 key mints")?;
    let public = key.public_key().as_ref().to_vec();
    let now = oidc::token::now_seconds();
    let stand_in = be::ok!(
        stand_in_provider(&key, &public, "nonce-for-this-flow-only", &challenge_s256("verifier-V"), now).await,
        "the stand-in provider is serving"
    )?;
    let state = be::ok!(state_on(pool, &stand_in.base), "the state rides the test database")?;
    let encoded = FlowState {
        state: "state-S".to_string(),
        nonce: "nonce-for-this-flow-only".to_string(),
        verifier: "verifier-V".to_string(),
        return_to: "/docs/9".to_string(),
    }
    .encode()
    .into_std()?;
    // A cookie whose own state is empty: only the emptiness check stands between it and a request that
    // sends no state, or an empty one — the two would otherwise compare equal.
    let stateless = FlowState {
        state: String::new(),
        nonce: "nonce-for-this-flow-only".to_string(),
        verifier: "verifier-V".to_string(),
        return_to: "/docs/9".to_string(),
    }
    .encode()
    .into_std()?;

    let cases: [(&str, Option<&str>); 7] = [
        // Every case carries exactly what the stand-in would answer with a token, given the chance.
        ("/v1/auth/callback?state=state-S&code=the-code", None),
        ("/v1/auth/callback?state=state-something-else&code=the-code", Some(&encoded)),
        ("/v1/auth/callback?state=&code=the-code", Some(&encoded)),
        ("/v1/auth/callback?state=state-S&error=access_denied&code=the-code", Some(&encoded)),
        ("/v1/auth/callback?state=state-S", Some(&encoded)),
        ("/v1/auth/callback?state=&code=the-code", Some(&stateless)),
        ("/v1/auth/callback?code=the-code", Some(&stateless)),
    ];
    for (uri, cookie) in cases {
        let mut build = Request::builder().uri(uri);
        if let Some(cookie) = cookie {
            build = build.header(COOKIE, format!("titus_oidc_flow={cookie}"));
        }
        let request = be::ok!(build.body(Body::empty()), "the callback request builds")?;
        let answer = be::ok!(send(state.clone(), request).await, "the callback answers")?;
        be::eq!(answer.status, StatusCode::FOUND, "`{uri}` with cookie {cookie:?} must be refused")?;
        be::eq!(answer.location.as_deref(), Some("/sign-in?error=oidc"), "one destination for every refusal")?;
        let sessions: i64 = sqlx::query_scalar("SELECT count(*) FROM sessions").fetch_one(pool).await?;
        be::eq!(sessions, 0, "`{uri}` minted no session")?;
    }
    let users: i64 = sqlx::query_scalar("SELECT count(*) FROM users").fetch_one(pool).await?;
    be::eq!(users, 0, "not one refusal signed anyone in")?;
    Ok(())
}

/// A flow cookie whose verifier is not the one whose challenge the provider holds: the exchange is
/// refused — the stand-in checks the S256 of the sent `code_verifier` against the challenge it "saw" at
/// `start` — and the callback refuses with it. No session, no account.
///
/// Mutation this catches: the callback sending anything but the flow cookie's verifier to the exchange
/// (a blank or a constant, say) — the challenge check fails and the sign-in must not happen; or the
/// exchange skipping the verifier, which no honest provider tolerates.
#[tokio::test]
#[ignore = "database"]
async fn a_flow_cookie_whose_verifier_is_not_the_one_the_provider_saw_is_refused() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let key = be::ok!(EcdsaKeyPair::generate(&ECDSA_P256_SHA256_FIXED_SIGNING), "the ES256 key mints")?;
    let public = key.public_key().as_ref().to_vec();
    let now = oidc::token::now_seconds();
    // The provider holds the challenge of the verifier `start` sent; the cookie below names another.
    let stand_in = be::ok!(
        stand_in_provider(&key, &public, "nonce-for-this-flow-only", &challenge_s256("verifier-V"), now).await,
        "the stand-in provider is serving"
    )?;
    let state = be::ok!(state_on(pool, &stand_in.base), "the state rides the test database")?;
    let flow = FlowState {
        state: "state-S".to_string(),
        nonce: "nonce-for-this-flow-only".to_string(),
        verifier: "another-verifier-entirely".to_string(),
        return_to: "/".to_string(),
    };
    let cookie = format!("titus_oidc_flow={}", flow.encode().into_std()?);
    let request = Request::builder()
        .uri("/v1/auth/callback?state=state-S&code=the-code")
        .header(COOKIE, &cookie)
        .body(Body::empty());
    let answer = be::ok!(send(state, be::ok!(request, "the request builds")?).await, "the callback answers")?;
    be::eq!(answer.status, StatusCode::FOUND, "the refused exchange ends in the refusal")?;
    be::eq!(answer.location.as_deref(), Some("/sign-in?error=oidc"), "and names nothing beyond oidc")?;
    let left: i64 = sqlx::query_scalar("SELECT count(*) FROM sessions").fetch_one(pool).await?;
    be::eq!(left, 0, "the mismatched verifier minted no session")?;
    Ok(())
}

/// The in-process stand-in provider: discovery, a JWKS naming the one ES256 key, and a token endpoint
/// that hands out an ID token signed at setup time with the right nonce — but only to an exchange that
/// presents the verifier whose S256 challenge the provider "saw" at `start`, the way a real one does.
struct StandIn {
    base: String,
    _server: tokio::task::JoinHandle<()>,
}

/// The S256 code challenge of `verifier` — the same computation a real provider makes with the challenge
/// `start` sent, and the same one `oidc` makes when it derives the challenge from the flow state.
fn challenge_s256(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(aws_lc_rs::digest::digest(&aws_lc_rs::digest::SHA256, verifier.as_bytes()).as_ref())
}

async fn stand_in_provider(
    key: &EcdsaKeyPair,
    public: &[u8],
    nonce: &str,
    expected_challenge: &str,
    now: u64,
) -> erris::Result<StandIn> {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let base = format!("http://{}", listener.local_addr()?);

    let jwks = jwks_document(public)?;
    let id_token = signed_id_token(key, &base, nonce, now)?;

    let document = serde_json::json!({
        "issuer": base,
        "authorization_endpoint": format!("{base}/authorize"),
        "token_endpoint": format!("{base}/token"),
        "jwks_uri": format!("{base}/certs"),
    })
    .to_string();

    let discovery_document = document.clone();
    let jwks_body = jwks.clone();
    let token_body = serde_json::json!({ "id_token": id_token, "token_type": "Bearer" }).to_string();
    let challenge = expected_challenge.to_string();

    let app = axum::Router::new()
        .route(
            "/.well-known/openid-configuration",
            get(move || {
                let body = discovery_document.clone();
                async move { ([(header::CONTENT_TYPE, "application/json")], body).into_response() }
            }),
        )
        .route(
            "/certs",
            get(move || {
                let body = jwks_body.clone();
                async move { ([(header::CONTENT_TYPE, "application/json")], body).into_response() }
            }),
        )
        .route(
            "/token",
            post(move |Form(form): Form<HashMap<String, String>>| {
                let body = token_body.clone();
                let want = challenge.clone();
                async move {
                    // PKCE: the challenge was set at `start`; an exchange whose verifier does not hash to
                    // it gets the refusal a real provider answers with, and no token.
                    let given = form.get("code_verifier").map(String::as_str).unwrap_or_default();
                    if challenge_s256(given) != want {
                        return (
                            StatusCode::BAD_REQUEST,
                            [(header::CONTENT_TYPE, "application/json")],
                            r#"{"error":"invalid_grant"}"#.to_string(),
                        )
                            .into_response();
                    }
                    ([(header::CONTENT_TYPE, "application/json")], body).into_response()
                }
            }),
        );

    let server = tokio::spawn(async move {
        axum::serve(listener, app).await.ok();
    });
    Ok(StandIn { base, _server: server })
}

/// The JWKS naming our one ES256 key: the uncompressed point split into its coordinates.
fn jwks_document(public: &[u8]) -> erris::Result<String> {
    let x = be::some!(public.get(1..33), "the public key is the 65-byte uncompressed point")?;
    let y = be::some!(public.get(33..65), "and it carries a y coordinate")?;
    Ok(serde_json::json!({
        "keys": [{
            "kty": "EC",
            "crv": "P-256",
            "kid": "test-key",
            "x": URL_SAFE_NO_PAD.encode(x),
            "y": URL_SAFE_NO_PAD.encode(y),
        }]
    })
    .to_string())
}

/// An ES256 ID token as the provider would sign it: `iss`, `aud`, `sub`, the flow's `nonce`, and the
/// profile the account is built from.
fn signed_id_token(key: &EcdsaKeyPair, issuer: &str, nonce: &str, now: u64) -> erris::Result<String> {
    let header =
        URL_SAFE_NO_PAD.encode(serde_json::json!({"alg": "ES256", "kid": "test-key", "typ": "JWT"}).to_string());
    let payload = URL_SAFE_NO_PAD.encode(
        serde_json::json!({
            "iss": issuer,
            "aud": "titus",
            "sub": "subject-42",
            "nonce": nonce,
            "iat": now,
            "exp": now + 600,
            "name": "Drea T",
            "email": "drea@example",
            "picture": "https://pic.example/a.png",
        })
        .to_string(),
    );
    let message = format!("{header}.{payload}");
    let signature: Signature =
        be::ok!(key.sign(&SystemRandom::new(), message.as_bytes()), "the ES256 signature mints")?;
    Ok(format!("{}.{}", message, URL_SAFE_NO_PAD.encode(signature.as_ref())))
}
