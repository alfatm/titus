//! Unit tests for [`crate::provider`].

use crate::provider::*;
use base64::Engine;
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use erris::prelude::*;

/// Whether the token endpoint's `body` was refused, and the refusal `check` approves of.
fn body_refused_with(body: &str, check: impl FnOnce(&ExchangeError) -> bool) -> bool {
    let report = parse_token_response(body).err();
    report.as_ref().and_then(|report| report.unwrap_ref::<ExchangeError>()).is_some_and(check)
}

/// The tokens the token endpoint's `body` carries, or a report saying what it answered instead.
fn tokens(body: &str) -> erris::Result<TokenExchange> {
    let exchanged = parse_token_response(body)?;
    match exchanged {
        Exchanged::Tokens(tokens) => Ok(tokens),
        Exchanged::Refused(refused) => std::result::Result::Err(refused).wrap_report("tokens, not a refusal"),
    }
}

/// The refusal the token endpoint's `body` carries, `None` when it carries none.
fn refused(body: &str) -> erris::Result<Option<ProviderRefusal>> {
    let exchanged = parse_token_response(body)?;
    let refusal = match exchanged {
        Exchanged::Refused(refused) => Some(refused),
        Exchanged::Tokens(_) => None,
    };
    Ok(refusal)
}

#[test]
fn a_successful_answer_yields_both_tokens() -> erris::Result<()> {
    let exchange = tokens(
        r#"{"id_token":"id-1","access_token":"at-1","token_type":"Bearer","expires_in":3599,"scope":"openid"}"#,
    )?;
    assert_eq!(exchange.id_token, "id-1");
    assert_eq!(exchange.access_token.as_deref(), Some("at-1"));
    Ok(())
}

#[test]
fn an_answer_without_access_token_is_legal() -> erris::Result<()> {
    let exchange = tokens(r#"{"id_token":"id-1"}"#)?;
    assert_eq!(exchange.id_token, "id-1");
    assert_eq!(exchange.access_token.as_ref(), None);
    Ok(())
}

#[test]
fn a_missing_id_token_is_a_refusal() {
    assert!(body_refused_with(r#"{"access_token":"at-1"}"#, |err| matches!(err, ExchangeError::MissingIdToken)));
    assert!(body_refused_with(r#"{"id_token":""}"#, |err| matches!(err, ExchangeError::MissingIdToken)));
}

/// The provider's error object is a value, its words verbatim, and `invalid_grant` alone is the stale code. Mutation:
/// the error object answered as a failure, its words not kept, or `is_invalid_grant` true for another error.
#[test]
fn the_provider_error_object_is_surfaced_verbatim() -> erris::Result<()> {
    let expired = refused(r#"{"error":"invalid_grant","error_description":"authorization code expired"}"#)?;
    let want = ProviderRefusal {
        error: "invalid_grant".to_owned(),
        error_description: Some("authorization code expired".to_owned()),
    };
    assert_eq!(expired.as_ref(), Some(&want), "an error body must be surfaced verbatim");
    assert!(want.is_invalid_grant());
    let bare = refused(r#"{"error":"invalid_request"}"#)?;
    let want = ProviderRefusal { error: "invalid_request".to_owned(), error_description: None };
    assert_eq!(bare.as_ref(), Some(&want));
    assert!(!want.is_invalid_grant());
    assert_eq!(refused(r#"{"id_token":"id-1"}"#)?, None, "tokens are no refusal");
    Ok(())
}

#[test]
fn a_non_json_answer_is_a_refusal() {
    assert!(body_refused_with("not json at all", |err| matches!(err, ExchangeError::NotJson)));
    assert!(body_refused_with("", |err| matches!(err, ExchangeError::NotJson)));
}

#[test]
fn a_non_object_json_answer_is_a_refusal() {
    for body in [r#"[{"id_token":"x"}]"#, r#""id-1""#, "null", "42"] {
        assert!(
            body_refused_with(body, |err| matches!(err, ExchangeError::NotJson)),
            "`{body}` must be refused as a non-object"
        );
    }
}

#[test]
fn basic_credentials_percent_encode_both_halves_before_the_base64() -> erris::Result<()> {
    // Spaces become `+`: application/x-www-form-urlencoded, not RFC 3986.
    let header = basic_credentials("cli+d ent", "p@ss w0rd+/=");
    let encoded = header.strip_prefix("Basic ").ok_or_report("missing the Basic prefix")?;
    let decoded = BASE64_STANDARD.decode(encoded)?;
    let raw = String::from_utf8(decoded)?;
    assert_eq!(raw, "cli%2Bd+ent:p%40ss+w0rd%2B%2F%3D");
    Ok(())
}

#[test]
fn a_failed_exchange_and_its_debug_carry_no_secret_or_token() {
    let secret = "p@ss w0rd+/=";
    let id_token = "eyJhbGciOiJSUzI1NiJ9.id.payload";

    let refused = ProviderRefusal {
        error: "invalid_client".into(),
        error_description: Some("client authentication failed".into()),
    };
    let said = |err: &dyn std::fmt::Display, debug: String| (err.to_string(), debug);
    let failed = [
        ExchangeError::NotJson,
        ExchangeError::MissingIdToken,
        ExchangeError::NoCommonClientAuth(vec!["private_key_jwt".into()]),
    ];
    let mut words: Vec<(String, String)> = failed.iter().map(|err| said(err, format!("{err:?}"))).collect();
    words.push(said(&refused, format!("{refused:?}")));
    for (display, debug) in words {
        assert!(!display.contains(secret), "Display leaked the secret: {display}");
        assert!(!debug.contains(secret), "Debug leaked the secret: {debug}");
        assert!(!display.contains(id_token), "Display leaked the id_token: {display}");
        assert!(!debug.contains(id_token), "Debug leaked the id_token: {debug}");
    }

    let exchange = TokenExchange { id_token: id_token.into(), access_token: Some("at-live-1".into()) };
    let debug = format!("{exchange:?}");
    assert!(!debug.contains(id_token), "Debug leaked the id_token: {debug}");
    assert!(!debug.contains("at-live-1"), "Debug leaked the access token: {debug}");
}

/// The words the `#[error]` gets from `ProviderRefusal::words`, each shape as the hand-written `Display` said it.
/// Mutation this catches: the helper dropping the parentheses around a sent `error_description`, pasting it without
/// the code, or saying the code twice.
#[test]
fn a_provider_refusal_says_its_code_then_its_description_in_parentheses() {
    let with = ProviderRefusal { error: "invalid_grant".into(), error_description: Some("code is dead".into()) };
    assert_eq!(with.to_string(), "token exchange refused: invalid_grant (code is dead)");
    let without = ProviderRefusal { error: "invalid_grant".into(), error_description: None };
    assert_eq!(without.to_string(), "token exchange refused: invalid_grant");
}

#[test]
fn a_client_auth_method_parses_from_its_registry_spelling_only() {
    for method in ClientAuth::ALL {
        assert_eq!(ClientAuth::parse(method.as_str()), Some(method));
        assert_eq!(ClientAuth::parse(&format!(" {} ", method.as_str())), Some(method));
    }
    assert_eq!(ClientAuth::Basic.as_str(), "client_secret_basic");
    assert_eq!(ClientAuth::Post.as_str(), "client_secret_post");
    for other in ["", "basic", "post", "Client_Secret_Basic", "private_key_jwt", "none"] {
        assert_eq!(ClientAuth::parse(other), None, "`{other}` is not a method this client speaks");
    }
}

/// Installs the aws-lc-rs rustls provider once per test process. The HTTP client is built with reqwest's
/// `rustls-no-provider` backend, which refuses to build a `Client` before a process-wide default exists; production
/// installs it at boot, a test process installs it here.
fn install_crypto_provider() {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| {
        // An `Err` means a provider is already installed, which serves as well.
        let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
    });
}

/// The provider's HTTP client follows no redirect: a token endpoint answering 302 is refused where it stands, not
/// followed, so the code, the verifier and the client credentials never leave the configured token endpoint. The
/// stand-in redirects `/token` to `/not-the-token-endpoint`, which would hand out a token worth reaching and
/// reports being reached at all.
/// Mutation: dropping `redirect(Policy::none())` from `build_client` — the client would follow to the answer,
/// parse it, and the exchange would succeed.
#[tokio::test]
async fn a_token_endpoint_that_redirects_is_refused_not_followed() -> erris::Result<()> {
    use std::sync::Arc;

    install_crypto_provider();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let base = format!("http://{}", listener.local_addr()?);
    let followed = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let app = stand_in(&base, Arc::clone(&followed));
    tokio::spawn(async move {
        axum::serve(listener, app).await.ok();
    });

    let config = OidcConfig {
        issuer: base,
        client_id: "titus-client".into(),
        client_secret: Some("s3cret".into()),
        redirect_url: "https://app.example.com/oidc/callback".into(),
        token_endpoint_auth_method: Some(ClientAuth::Basic),
    };
    let provider = Provider::configure(config)?;
    let refused = erris::be::err!(
        provider.exchange_code("code-1", "verifier-1").await,
        "a 302 from the token endpoint must not answer tokens"
    )?;
    assert!(
        refused.unwrap_ref::<ExchangeError>().is_some_and(|err| matches!(err, ExchangeError::NotJson)),
        "the exchange must end at the redirect, on its unreadable body: {refused:?}"
    );
    assert!(!followed.load(std::sync::atomic::Ordering::SeqCst), "the client followed the redirect to the answer");
    Ok(())
}

/// The stand-in the test above runs on: a discovery document naming itself, an empty key set, a `/token` that only
/// redirects, and the address it redirects to — which records that it was reached.
fn stand_in(base: &str, followed: std::sync::Arc<std::sync::atomic::AtomicBool>) -> axum::Router {
    use axum::body::Body;
    use axum::extract::State;
    use axum::http::header::{CONTENT_TYPE, LOCATION};
    use axum::http::{HeaderValue, StatusCode};
    use axum::response::{IntoResponse, Response};
    use axum::routing::{get, post};
    use std::sync::atomic::Ordering;

    #[derive(Clone)]
    struct StandIn {
        document: String,
        followed: std::sync::Arc<std::sync::atomic::AtomicBool>,
    }

    async fn discovery(State(stand): State<StandIn>) -> impl IntoResponse {
        ([(CONTENT_TYPE, "application/json")], stand.document)
    }
    async fn certs() -> impl IntoResponse {
        ([(CONTENT_TYPE, "application/json")], r#"{"keys": []}"#)
    }
    async fn token() -> Response {
        let mut response = Response::new(Body::empty());
        *response.status_mut() = StatusCode::FOUND;
        response.headers_mut().insert(LOCATION, HeaderValue::from_static("/not-the-token-endpoint"));
        response
    }
    async fn answer(State(stand): State<StandIn>) -> impl IntoResponse {
        stand.followed.store(true, Ordering::SeqCst);
        ([(CONTENT_TYPE, "application/json")], r#"{"id_token":"eyJhbGciOiJub25lIn0.stolen.stolen"}"#)
    }

    let document = serde_json::json!({
        "issuer": base,
        "authorization_endpoint": format!("{base}/authorize"),
        "token_endpoint": format!("{base}/token"),
        "jwks_uri": format!("{base}/certs"),
    })
    .to_string();
    axum::Router::new()
        .route("/.well-known/openid-configuration", get(discovery))
        .route("/certs", get(certs))
        .route("/token", post(token))
        .route("/not-the-token-endpoint", get(answer))
        .with_state(StandIn { document, followed })
}
