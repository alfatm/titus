//! `Provider::exchange_code` against a real socket: a local `axum` server stands in for the provider and captures
//! each token-endpoint request server-side, so the tests check what went over the wire, not what the client meant.

// The stand-in provider runs in a background task with no subscriber; stderr is the test's own output.
#![expect(clippy::disallowed_macros)]

use crate::install_crypto_provider;
use axum::Router;
use axum::body::Bytes;
use axum::http::header::AUTHORIZATION;
use axum::http::{HeaderMap, StatusCode};
use axum::routing::{get, post};
use base64::Engine as _;
use erris::prelude::*;
use oidc::provider::{ClientAuth, ExchangeError, Exchanged, OidcConfig, Provider, ProviderRefusal, TokenExchange};
use parking_lot::Mutex;
use std::collections::HashMap;
use std::sync::Arc;
use tokio::net::TcpListener;

const ISSUER: &str = "https://idp.example.com";
const CLIENT_ID: &str = "titus-client";
const CODE: &str = "auth-code-123";
const VERIFIER: &str = "pkce-verifier-456";

/// One token-endpoint request as the server saw it.
#[derive(Debug)]
struct SeenRequest {
    authorization: Option<String>,
    form: HashMap<String, String>,
}

type Seen = Arc<Mutex<Vec<SeenRequest>>>;

/// Whether the exchange failed with the answer `check` approves of.
fn exchange_refused_with(exchange: Option<&Report>, check: impl FnOnce(&ExchangeError) -> bool) -> bool {
    exchange.and_then(|report| report.unwrap_ref::<ExchangeError>()).is_some_and(check)
}

/// The tokens an exchange answered, or a report naming what it answered instead.
fn tokens(exchanged: Exchanged) -> erris::Result<TokenExchange> {
    match exchanged {
        Exchanged::Tokens(tokens) => Ok(tokens),
        Exchanged::Refused(refused) => std::result::Result::Err(refused).wrap_report("tokens, not a refusal"),
    }
}

/// The provider's refusal an exchange answered, or a report naming what it answered instead.
fn provider_refusal(exchanged: Exchanged) -> erris::Result<ProviderRefusal> {
    match exchanged {
        Exchanged::Refused(refused) => Ok(refused),
        Exchanged::Tokens(_) => Err(erris::report!("a refusal, not tokens")),
    }
}

fn parse_form(body: &Bytes) -> HashMap<String, String> {
    form_urlencoded::parse(body.as_ref()).map(|(key, value)| (key.into_owned(), value.into_owned())).collect()
}

/// The `Authorization` value RFC 6749 §2.3.1 requires (both halves form-urlencoded before the base64), computed
/// independently so the wire value is checked against the spec, not the implementation.
fn spec_basic(client_id: &str, client_secret: &str) -> String {
    let user = form_urlencoded::byte_serialize(client_id.as_bytes()).collect::<Vec<_>>().concat();
    let pass = form_urlencoded::byte_serialize(client_secret.as_bytes()).collect::<Vec<_>>().concat();
    format!("Basic {}", base64::engine::general_purpose::STANDARD.encode(format!("{user}:{pass}")))
}

/// Serve `app` from a detached task and point a provider at its discovery document.
fn make_provider(listener: TcpListener, base: &str, config: OidcConfig, app: Router) -> erris::Result<Provider> {
    let _server = tokio::spawn(async move {
        let served = axum::serve(listener, app).await;
        if let std::result::Result::Err(err) = served {
            eprintln!("oidc: test token endpoint stopped: {err}");
        }
    });
    let provider = Provider::with_discovery_url(config, format!("{base}/.well-known/openid-configuration"))?;
    Ok(provider)
}

/// Serve the discovery document; `token_route` is the caller's handler. It names no client authentication method.
fn discovery_and_token_route(base: &str, token_route: axum::routing::MethodRouter) -> Router {
    discovery_with_methods_and_token_route(base, None, token_route)
}

/// Serve a discovery document whose `token_endpoint_auth_methods_supported` is `methods` (absent when `None`).
fn discovery_with_methods_and_token_route(
    base: &str,
    methods: Option<&[&str]>,
    token_route: axum::routing::MethodRouter,
) -> Router {
    discovery_naming(base, &format!("{base}/realms/titus/token"), methods).route("/realms/titus/token", token_route)
}

/// Serve only a discovery document, naming `token_endpoint` wherever it is.
fn discovery_naming(base: &str, token_endpoint: &str, methods: Option<&[&str]>) -> Router {
    let mut doc = serde_json::Map::new();
    doc.insert("issuer".into(), ISSUER.into());
    doc.insert("authorization_endpoint".into(), format!("{base}/realms/titus/authorize").into());
    doc.insert("token_endpoint".into(), token_endpoint.into());
    doc.insert("jwks_uri".into(), format!("{base}/realms/titus/keys").into());
    if let Some(methods) = methods {
        doc.insert("token_endpoint_auth_methods_supported".into(), serde_json::json!(methods));
    }
    let doc_body = serde_json::Value::Object(doc).to_string();
    Router::new().route(
        "/.well-known/openid-configuration",
        get(move || {
            let body = doc_body.clone();
            async move { body }
        }),
    )
}

fn oidc_config(secret: Option<String>, redirect_url: String) -> OidcConfig {
    OidcConfig {
        issuer: ISSUER.into(),
        client_id: CLIENT_ID.into(),
        client_secret: secret,
        redirect_url,
        token_endpoint_auth_method: None,
    }
}

async fn bind_base() -> erris::Result<(TcpListener, String)> {
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let base = format!("http://127.0.0.1:{}", listener.local_addr()?.port());
    Ok((listener, base))
}

fn record(seen: &Seen, headers: &HeaderMap, body: &Bytes) -> (Option<String>, HashMap<String, String>) {
    let form = parse_form(body);
    let authorization = headers.get(AUTHORIZATION).and_then(|value| value.to_str().ok()).map(ToString::to_string);
    seen.lock().push(SeenRequest { authorization: authorization.clone(), form: form.clone() });
    (authorization, form)
}

#[tokio::test]
async fn a_confidential_client_exchanges_over_basic() -> erris::Result<()> {
    install_crypto_provider();
    let secret = "p@ss w0rd+/="; // `+`, `/`, `=`, a space: what Basic must percent-encode
    let redirect_uri = format!("{ISSUER}/realms/titus/callback");

    let seen: Seen = Arc::new(Mutex::new(Vec::new()));
    let (listener, base) = bind_base().await?;
    let seen_in_handler = seen.clone();
    let redirect_for_handler = redirect_uri.clone();

    let token_route = post(move |headers: HeaderMap, body: Bytes| {
        let seen = seen_in_handler.clone();
        async move {
            let (authorization, form) = record(&seen, &headers, &body);
            let ok = authorization.as_deref() == Some(spec_basic(CLIENT_ID, secret).as_str())
                && form.get("grant_type").map(String::as_str) == Some("authorization_code")
                && form.get("code").map(String::as_str) == Some(CODE)
                && form.get("redirect_uri").map(String::as_str) == Some(redirect_for_handler.as_str())
                && form.get("code_verifier").map(String::as_str) == Some(VERIFIER)
                && !form.contains_key("client_id")
                && !form.contains_key("client_secret");
            if ok {
                (
                    StatusCode::OK,
                    r#"{"id_token":"id-live-1","access_token":"at-live-1","token_type":"Bearer","expires_in":3599}"#
                        .to_string(),
                )
            } else {
                (
                    StatusCode::UNAUTHORIZED,
                    r#"{"error":"invalid_client","error_description":"wire contract violated"}"#.to_string(),
                )
            }
        }
    });

    let app = discovery_and_token_route(&base, token_route);
    let provider = make_provider(listener, &base, oidc_config(Some(secret.into()), redirect_uri.clone()), app)?;

    let exchange = tokens(provider.exchange_code(CODE, VERIFIER).await?)?;
    assert_eq!(exchange.id_token, "id-live-1");
    assert_eq!(exchange.access_token.as_deref(), Some("at-live-1"));

    let guard = seen.lock();
    assert_eq!(guard.len(), 1, "Basic worked, so there must be exactly one request");
    let [request] = guard.as_slice() else {
        return Err(erris::report!("the assert above already failed on a different count"));
    };
    assert_eq!(
        request.authorization.as_deref(),
        Some(spec_basic(CLIENT_ID, secret).as_str()),
        "the Basic halves must be percent-encoded before the base64"
    );
    assert_eq!(request.form.get("grant_type").map(String::as_str), Some("authorization_code"));
    assert_eq!(request.form.get("code").map(String::as_str), Some(CODE));
    assert_eq!(request.form.get("redirect_uri").map(String::as_str), Some(redirect_uri.as_str()));
    assert_eq!(request.form.get("code_verifier").map(String::as_str), Some(VERIFIER));
    assert!(
        !request.form.contains_key("client_id") && !request.form.contains_key("client_secret"),
        "Basic must not be duplicated in the form"
    );
    Ok(())
}

#[tokio::test]
async fn a_401_on_basic_retries_once_with_the_secret_in_the_form() -> erris::Result<()> {
    install_crypto_provider();
    let secret = "s3cr3t";
    let redirect_uri = format!("{ISSUER}/realms/titus/callback");

    let seen: Seen = Arc::new(Mutex::new(Vec::new()));
    let (listener, base) = bind_base().await?;
    let seen_in_handler = seen.clone();
    let secret_in_handler = secret.to_string();

    // A provider that only accepts client_secret_post.
    let token_route = post(move |headers: HeaderMap, body: Bytes| {
        let seen = seen_in_handler.clone();
        let secret = secret_in_handler.clone();
        async move {
            let (authorization, form) = record(&seen, &headers, &body);
            if authorization.is_some() {
                (
                    StatusCode::UNAUTHORIZED,
                    r#"{"error":"unauthorized_client","error_description":"client_secret_post required"}"#.to_string(),
                )
            } else if form.get("client_id").map(String::as_str) == Some(CLIENT_ID)
                && form.get("client_secret").map(String::as_str) == Some(secret.as_str())
            {
                (StatusCode::OK, r#"{"id_token":"id-live-2","access_token":"at-live-2"}"#.to_string())
            } else {
                (StatusCode::UNAUTHORIZED, r#"{"error":"invalid_client"}"#.to_string())
            }
        }
    });

    let app = discovery_and_token_route(&base, token_route);
    let provider = make_provider(listener, &base, oidc_config(Some(secret.into()), redirect_uri.clone()), app)?;

    let exchange = tokens(provider.exchange_code(CODE, VERIFIER).await?)?;
    assert_eq!(exchange.id_token, "id-live-2");

    let guard = seen.lock();
    assert_eq!(guard.len(), 2, "one Basic attempt plus exactly one form retry");
    let [basic, retry] = guard.as_slice() else {
        return Err(erris::report!("the assert above already failed on a different count"));
    };
    assert!(basic.authorization.is_some(), "the first attempt authenticates with Basic");
    assert!(
        !basic.form.contains_key("client_id") && !basic.form.contains_key("client_secret"),
        "the first attempt's form carries no credentials"
    );
    assert!(retry.authorization.is_none(), "the retry sends no Basic header");
    assert_eq!(retry.form.get("client_id").map(String::as_str), Some(CLIENT_ID));
    assert_eq!(retry.form.get("client_secret").map(String::as_str), Some(secret));
    for (key, value) in [
        ("grant_type", "authorization_code"),
        ("code", CODE),
        ("redirect_uri", redirect_uri.as_str()),
        ("code_verifier", VERIFIER),
    ] {
        assert_eq!(
            retry.form.get(key).map(String::as_str),
            Some(value),
            "the retry must re-send the grant fields: {key}"
        );
    }
    Ok(())
}

#[tokio::test]
async fn a_public_client_sends_client_id_in_the_form_without_basic() -> erris::Result<()> {
    install_crypto_provider();
    let redirect_uri = format!("{ISSUER}/realms/titus/callback");

    let seen: Seen = Arc::new(Mutex::new(Vec::new()));
    let (listener, base) = bind_base().await?;
    let seen_in_handler = seen.clone();

    // The answer omits access_token, which is legal.
    let token_route = post(move |headers: HeaderMap, body: Bytes| {
        let seen = seen_in_handler.clone();
        async move {
            let (authorization, form) = record(&seen, &headers, &body);
            if authorization.is_some() {
                (
                    StatusCode::UNAUTHORIZED,
                    r#"{"error":"unauthorized_client","error_description":"public client must not use basic"}"#
                        .to_string(),
                )
            } else if form.get("client_id").map(String::as_str) == Some(CLIENT_ID)
                && !form.contains_key("client_secret")
            {
                (StatusCode::OK, r#"{"id_token":"id-live-3","token_type":"Bearer"}"#.to_string())
            } else {
                (StatusCode::UNAUTHORIZED, r#"{"error":"invalid_client"}"#.to_string())
            }
        }
    });

    let app = discovery_and_token_route(&base, token_route);
    let provider = make_provider(listener, &base, oidc_config(None, redirect_uri.clone()), app)?;

    let exchange = tokens(provider.exchange_code(CODE, VERIFIER).await?)?;
    assert_eq!(exchange.id_token, "id-live-3");
    assert_eq!(exchange.access_token.as_ref(), None);

    let guard = seen.lock();
    assert_eq!(guard.len(), 1, "no retry for a public client");
    let [request] = guard.as_slice() else {
        return Err(erris::report!("the assert above already failed on a different count"));
    };
    assert!(request.authorization.is_none(), "no Basic header for a public client");
    assert_eq!(request.form.get("client_id").map(String::as_str), Some(CLIENT_ID));
    assert_eq!(request.form.get("grant_type").map(String::as_str), Some("authorization_code"));
    assert_eq!(request.form.get("code").map(String::as_str), Some(CODE));
    assert_eq!(request.form.get("redirect_uri").map(String::as_str), Some(redirect_uri.as_str()));
    assert_eq!(request.form.get("code_verifier").map(String::as_str), Some(VERIFIER));
    Ok(())
}

#[tokio::test]
async fn a_400_on_basic_retries_once_with_the_secret_in_the_form() -> erris::Result<()> {
    install_crypto_provider();
    let secret = "s3cr3t";
    let redirect_uri = format!("{ISSUER}/realms/titus/callback");

    let seen: Seen = Arc::new(Mutex::new(Vec::new()));
    let (listener, base) = bind_base().await?;
    let seen_in_handler = seen.clone();
    let secret_in_handler = secret.to_string();

    // A body-only provider that answers the Basic probe with `400 invalid_client`, not `401`: the error object, not
    // the status alone, earns the retry.
    let token_route = post(move |headers: HeaderMap, body: Bytes| {
        let seen = seen_in_handler.clone();
        let secret = secret_in_handler.clone();
        async move {
            let (authorization, form) = record(&seen, &headers, &body);
            if authorization.is_some() {
                (StatusCode::BAD_REQUEST, r#"{"error":"invalid_client"}"#.to_string())
            } else if form.get("client_id").map(String::as_str) == Some(CLIENT_ID)
                && form.get("client_secret").map(String::as_str) == Some(secret.as_str())
            {
                (StatusCode::OK, r#"{"id_token":"id-live-4","access_token":"at-live-4"}"#.to_string())
            } else {
                (StatusCode::BAD_REQUEST, r#"{"error":"invalid_client"}"#.to_string())
            }
        }
    });

    let app = discovery_and_token_route(&base, token_route);
    let provider = make_provider(listener, &base, oidc_config(Some(secret.into()), redirect_uri.clone()), app)?;

    let exchange = tokens(provider.exchange_code(CODE, VERIFIER).await?)?;
    assert_eq!(exchange.id_token, "id-live-4");
    assert_eq!(exchange.access_token.as_deref(), Some("at-live-4"));

    let guard = seen.lock();
    assert_eq!(guard.len(), 2, "a 400 under Basic must earn exactly one form retry");
    let [basic, retry] = guard.as_slice() else {
        return Err(erris::report!("the assert above already failed on a different count"));
    };
    assert!(basic.authorization.is_some(), "the first attempt authenticates with Basic");
    assert!(
        basic.form.keys().all(|key| key != "client_id" && key != "client_secret"),
        "the first attempt's form carries no credentials"
    );
    assert!(retry.authorization.is_none(), "the retry sends no Basic header");
    assert_eq!(retry.form.get("client_id").map(String::as_str), Some(CLIENT_ID));
    assert_eq!(retry.form.get("client_secret").map(String::as_str), Some(secret));
    Ok(())
}

#[tokio::test]
async fn a_second_exchange_goes_straight_to_the_remembered_style() -> erris::Result<()> {
    install_crypto_provider();
    let secret = "s3cr3t";
    let redirect_uri = format!("{ISSUER}/realms/titus/callback");

    let seen: Seen = Arc::new(Mutex::new(Vec::new()));
    let (listener, base) = bind_base().await?;
    let seen_in_handler = seen.clone();
    let secret_in_handler = secret.to_string();

    // Without the remembered style every login would start with a failed Basic attempt.
    let token_route = post(move |headers: HeaderMap, body: Bytes| {
        let seen = seen_in_handler.clone();
        let secret = secret_in_handler.clone();
        async move {
            let (authorization, form) = record(&seen, &headers, &body);
            if authorization.is_some() {
                (StatusCode::BAD_REQUEST, r#"{"error":"invalid_client"}"#.to_string())
            } else if form.get("client_id").map(String::as_str) == Some(CLIENT_ID)
                && form.get("client_secret").map(String::as_str) == Some(secret.as_str())
            {
                (StatusCode::OK, r#"{"id_token":"id-live-5"}"#.to_string())
            } else {
                (StatusCode::BAD_REQUEST, r#"{"error":"invalid_client"}"#.to_string())
            }
        }
    });

    let app = discovery_and_token_route(&base, token_route);
    let provider = make_provider(listener, &base, oidc_config(Some(secret.into()), redirect_uri.clone()), app)?;

    let first = tokens(provider.exchange_code(CODE, VERIFIER).await?)?;
    assert_eq!(first.id_token, "id-live-5");
    let second = tokens(provider.exchange_code(CODE, VERIFIER).await?)?;
    assert_eq!(second.id_token, "id-live-5");

    let guard = seen.lock();
    assert_eq!(guard.len(), 3, "first exchange: Basic probe plus form retry; second exchange: direct form");
    let [probe, probe_retry, direct] = guard.as_slice() else {
        return Err(erris::report!("the assert above already failed on a different count"));
    };
    assert!(probe.authorization.is_some(), "the probe starts with Basic");
    assert!(probe_retry.authorization.is_none(), "the probe's retry uses the form body");
    assert!(direct.authorization.is_none(), "the second exchange must not probe Basic again");
    assert_eq!(direct.form.get("client_id").map(String::as_str), Some(CLIENT_ID));
    assert_eq!(direct.form.get("client_secret").map(String::as_str), Some(secret));
    assert_eq!(direct.form.get("code").map(String::as_str), Some(CODE));
    Ok(())
}

/// A token endpoint that accepts only `client_secret_post`; every request is recorded.
fn post_only_token_route(seen: &Seen, secret: &str, id_token: &'static str) -> axum::routing::MethodRouter {
    let seen = seen.clone();
    let secret = secret.to_string();
    post(move |headers: HeaderMap, body: Bytes| {
        let seen = seen.clone();
        let secret = secret.clone();
        async move {
            let (authorization, form) = record(&seen, &headers, &body);
            if authorization.is_none()
                && form.get("client_id").map(String::as_str) == Some(CLIENT_ID)
                && form.get("client_secret").map(String::as_str) == Some(secret.as_str())
            {
                (StatusCode::OK, format!(r#"{{"id_token":"{id_token}"}}"#))
            } else {
                (StatusCode::UNAUTHORIZED, r#"{"error":"invalid_client"}"#.to_string())
            }
        }
    })
}

#[tokio::test]
async fn a_discovery_naming_only_client_secret_post_sends_the_form_first() -> erris::Result<()> {
    install_crypto_provider();
    let secret = "s3cr3t";
    let redirect_uri = format!("{ISSUER}/realms/titus/callback");

    let seen: Seen = Arc::new(Mutex::new(Vec::new()));
    let (listener, base) = bind_base().await?;
    let token_route = post_only_token_route(&seen, secret, "id-live-6");
    let app = discovery_with_methods_and_token_route(&base, Some(&["client_secret_post"]), token_route);
    let provider = make_provider(listener, &base, oidc_config(Some(secret.into()), redirect_uri), app)?;

    let exchange = tokens(provider.exchange_code(CODE, VERIFIER).await?)?;
    assert_eq!(exchange.id_token, "id-live-6");

    let guard = seen.lock();
    assert_eq!(guard.len(), 1, "the discovery names the style, so there is no Basic probe");
    let [request] = guard.as_slice() else {
        return Err(erris::report!("the assert above already failed on a different count"));
    };
    assert!(request.authorization.is_none(), "client_secret_post sends no Basic header");
    assert_eq!(request.form.get("client_secret").map(String::as_str), Some(secret));
    Ok(())
}

#[tokio::test]
async fn a_5xx_from_the_token_endpoint_is_not_retried_with_the_other_style() -> erris::Result<()> {
    install_crypto_provider();
    let redirect_uri = format!("{ISSUER}/realms/titus/callback");

    let seen: Seen = Arc::new(Mutex::new(Vec::new()));
    let (listener, base) = bind_base().await?;
    let seen_in_handler = seen.clone();
    let token_route = post(move |headers: HeaderMap, body: Bytes| {
        let seen = seen_in_handler.clone();
        async move {
            record(&seen, &headers, &body);
            (StatusCode::SERVICE_UNAVAILABLE, r#"{"error":"temporarily_unavailable"}"#.to_string())
        }
    });
    let app = discovery_and_token_route(&base, token_route);
    let provider = make_provider(listener, &base, oidc_config(Some("s3cr3t".into()), redirect_uri), app)?;

    let refused = provider_refusal(provider.exchange_code(CODE, VERIFIER).await?)?;
    assert_eq!(refused.error, "temporarily_unavailable", "a 503 is no token: {refused:?}");

    let guard = seen.lock();
    assert_eq!(guard.len(), 1, "a 5xx says nothing about the client's credentials, so the other style is not tried");
    Ok(())
}

#[tokio::test]
async fn the_configured_method_wins_over_the_discovery() -> erris::Result<()> {
    install_crypto_provider();
    let secret = "s3cr3t";
    let redirect_uri = format!("{ISSUER}/realms/titus/callback");

    let seen: Seen = Arc::new(Mutex::new(Vec::new()));
    let (listener, base) = bind_base().await?;
    let token_route = post_only_token_route(&seen, secret, "id-live-7");
    let app = discovery_with_methods_and_token_route(&base, Some(&["client_secret_basic"]), token_route);
    let mut config = oidc_config(Some(secret.into()), redirect_uri);
    config.token_endpoint_auth_method = Some(ClientAuth::Post);
    let provider = make_provider(listener, &base, config, app)?;

    let exchange = tokens(provider.exchange_code(CODE, VERIFIER).await?)?;
    assert_eq!(exchange.id_token, "id-live-7");

    let guard = seen.lock();
    assert_eq!(guard.len(), 1, "the configured method is sent alone");
    let [request] = guard.as_slice() else {
        return Err(erris::report!("the assert above already failed on a different count"));
    };
    assert!(request.authorization.is_none(), "the configured client_secret_post sends no Basic header");
    Ok(())
}

#[tokio::test]
async fn a_discovery_naming_both_methods_still_probes_for_the_clients_own() -> erris::Result<()> {
    install_crypto_provider();
    let secret = "s3cr3t";
    let redirect_uri = format!("{ISSUER}/realms/titus/callback");

    let seen: Seen = Arc::new(Mutex::new(Vec::new()));
    let (listener, base) = bind_base().await?;
    // The server supports both, this client is registered for the form: the list says nothing about the client.
    let token_route = post_only_token_route(&seen, secret, "id-live-8");
    let app = discovery_with_methods_and_token_route(
        &base,
        Some(&["client_secret_post", "client_secret_basic"]),
        token_route,
    );
    let provider = make_provider(listener, &base, oidc_config(Some(secret.into()), redirect_uri), app)?;

    let first = tokens(provider.exchange_code(CODE, VERIFIER).await?)?;
    assert_eq!(first.id_token, "id-live-8");
    let second = tokens(provider.exchange_code(CODE, VERIFIER).await?)?;
    assert_eq!(second.id_token, "id-live-8");

    let guard = seen.lock();
    assert_eq!(guard.len(), 3, "Basic, the form once on its invalid_client, then the remembered form alone");
    let [probe, retry, direct] = guard.as_slice() else {
        return Err(erris::report!("the assert above already failed on a different count"));
    };
    assert_eq!(probe.authorization.as_deref(), Some(spec_basic(CLIENT_ID, secret).as_str()), "Basic first");
    assert!(retry.authorization.is_none() && direct.authorization.is_none(), "then the form, remembered");
    Ok(())
}

#[tokio::test]
async fn a_discovery_naming_one_method_is_final_on_its_refusal() -> erris::Result<()> {
    install_crypto_provider();
    let secret = "s3cr3t";
    let redirect_uri = format!("{ISSUER}/realms/titus/callback");

    let seen: Seen = Arc::new(Mutex::new(Vec::new()));
    let (listener, base) = bind_base().await?;
    let token_route = post_only_token_route(&seen, secret, "id-live-10");
    let app = discovery_with_methods_and_token_route(&base, Some(&["client_secret_basic"]), token_route);
    let provider = make_provider(listener, &base, oidc_config(Some(secret.into()), redirect_uri), app)?;

    let refused = provider_refusal(provider.exchange_code(CODE, VERIFIER).await?)?;
    assert_eq!(refused.error, "invalid_client", "the 401 is the answer: {refused:?}");

    let guard = seen.lock();
    assert_eq!(guard.len(), 1, "a named method is not probed past");
    let [request] = guard.as_slice() else {
        return Err(erris::report!("the assert above already failed on a different count"));
    };
    assert_eq!(request.authorization.as_deref(), Some(spec_basic(CLIENT_ID, secret).as_str()));
    Ok(())
}

#[tokio::test]
async fn a_refused_grant_is_not_retried_and_is_the_error_reported() -> erris::Result<()> {
    install_crypto_provider();
    let redirect_uri = format!("{ISSUER}/realms/titus/callback");

    let seen: Seen = Arc::new(Mutex::new(Vec::new()));
    let (listener, base) = bind_base().await?;
    let seen_in_handler = seen.clone();
    // Basic was accepted; the code was not. A retry would send the secret again and answer `invalid_client`.
    let token_route = post(move |headers: HeaderMap, body: Bytes| {
        let seen = seen_in_handler.clone();
        async move {
            let (authorization, _) = record(&seen, &headers, &body);
            if authorization.is_some() {
                (StatusCode::BAD_REQUEST, r#"{"error":"invalid_grant","error_description":"code expired"}"#.to_string())
            } else {
                (StatusCode::UNAUTHORIZED, r#"{"error":"invalid_client"}"#.to_string())
            }
        }
    });
    let app = discovery_and_token_route(&base, token_route);
    let provider = make_provider(listener, &base, oidc_config(Some("s3cr3t".into()), redirect_uri), app)?;

    let refused = provider_refusal(provider.exchange_code(CODE, VERIFIER).await?)?;
    assert!(refused.is_invalid_grant(), "the grant's refusal is reported, not a retry's invalid_client: {refused:?}");
    let guard = seen.lock();
    assert_eq!(guard.len(), 1, "a refused grant says nothing about the method");
    Ok(())
}

#[tokio::test]
async fn a_discovery_naming_neither_method_sends_no_secret() -> erris::Result<()> {
    install_crypto_provider();
    let secret = "s3cr3t";
    let redirect_uri = format!("{ISSUER}/realms/titus/callback");

    let seen: Seen = Arc::new(Mutex::new(Vec::new()));
    let (listener, base) = bind_base().await?;
    let token_route = post_only_token_route(&seen, secret, "id-live-9");
    let app = discovery_with_methods_and_token_route(&base, Some(&["private_key_jwt"]), token_route);
    let provider = make_provider(listener, &base, oidc_config(Some(secret.into()), redirect_uri), app)?;

    let exchange = provider.exchange_code(CODE, VERIFIER).await.err();
    assert!(
        exchange_refused_with(
            exchange.as_ref(),
            |err| matches!(err, ExchangeError::NoCommonClientAuth(offered) if offered == &["private_key_jwt"])
        ),
        "a provider that names neither method is not probed: {exchange:?}"
    );
    let guard = seen.lock();
    assert!(guard.is_empty(), "the secret must not go out to a provider that refuses both methods");
    Ok(())
}

/// Fails the test when any `secret` shows in the report's chain or in its inner errors' Debug, as text or as the
/// byte list a `Vec<u8>` prints.
fn assert_no_secret_in(report: Option<&Report>, secrets: &[&str]) -> erris::Result<()> {
    let report = report.ok_or_report("the exchange must fail")?;
    for rendered in [format!("{report:?}"), format!("{report:#?}")] {
        for secret in secrets {
            let bytes = secret.bytes().map(|byte| byte.to_string()).collect::<Vec<_>>().join(", ");
            assert!(!rendered.contains(secret), "the report shows `{secret}`: {rendered}");
            assert!(!rendered.contains(&bytes), "the report shows `{secret}` as bytes: {rendered}");
        }
    }
    Ok(())
}

#[tokio::test]
async fn a_refused_exchange_over_basic_keeps_no_credential_in_its_report() -> erris::Result<()> {
    install_crypto_provider();
    let secret = "s3cr3t-basic-7f2c";
    let redirect_uri = format!("{ISSUER}/realms/titus/callback");
    let (listener, base) = bind_base().await?;
    let token_route = post(|| {
        async {
            (StatusCode::BAD_REQUEST, r#"{"error":"invalid_grant","error_description":"code expired"}"#.to_string())
        }
    });
    let app = discovery_with_methods_and_token_route(&base, Some(&["client_secret_basic"]), token_route);
    let provider = make_provider(listener, &base, oidc_config(Some(secret.into()), redirect_uri), app)?;

    let refused = provider_refusal(provider.exchange_code(CODE, VERIFIER).await?)?;
    assert!(refused.is_invalid_grant(), "{refused:?}");
    let report = erris::Report::from_error(refused);
    assert_no_secret_in(Some(&report), &[secret, &spec_basic(CLIENT_ID, secret), CODE, VERIFIER])
}

#[tokio::test]
async fn an_unreachable_token_endpoint_keeps_no_credential_in_its_report() -> erris::Result<()> {
    install_crypto_provider();
    let secret = "s3cr3t-basic-7f2c";
    let redirect_uri = format!("{ISSUER}/realms/titus/callback");
    // Take a port and free it again: the token endpoint there refuses the connection.
    let dead = TcpListener::bind("127.0.0.1:0").await?;
    let dead_endpoint = format!("http://127.0.0.1:{}/realms/titus/token", dead.local_addr()?.port());
    drop(dead);
    let (listener, base) = bind_base().await?;
    let app = discovery_naming(&base, &dead_endpoint, Some(&["client_secret_basic"]));
    let provider = make_provider(listener, &base, oidc_config(Some(secret.into()), redirect_uri), app)?;

    let exchange = provider.exchange_code(CODE, VERIFIER).await.err();
    let transport = exchange.as_ref().and_then(|report| report.unwrap_ref::<reqwest::Error>());
    assert!(transport.is_some_and(reqwest::Error::is_connect), "a refused connection is the cause: {exchange:?}");
    assert_no_secret_in(exchange.as_ref(), &[secret, &spec_basic(CLIENT_ID, secret), CODE, VERIFIER])
}

#[tokio::test]
async fn a_token_answer_that_is_not_utf8_keeps_no_token_in_its_report() -> erris::Result<()> {
    install_crypto_provider();
    let secret = "s3cr3t-basic-7f2c";
    let id_token = "id-live-utf8-91ab";
    let access_token = "at-live-utf8-37cd";
    let redirect_uri = format!("{ISSUER}/realms/titus/callback");
    let (listener, base) = bind_base().await?;
    let mut body = format!(r#"{{"id_token":"{id_token}","access_token":"{access_token}","x":""#).into_bytes();
    body.extend_from_slice(&[0xFF, b'"', b'}']);
    let token_route = post(move || {
        let body = body.clone();
        async move { (StatusCode::OK, body) }
    });
    let app = discovery_with_methods_and_token_route(&base, Some(&["client_secret_basic"]), token_route);
    let provider = make_provider(listener, &base, oidc_config(Some(secret.into()), redirect_uri), app)?;

    let exchange = provider.exchange_code(CODE, VERIFIER).await.err();
    let refused = exchange.as_ref().map(ToString::to_string);
    assert_eq!(refused.as_deref(), Some("the provider's answer is not UTF-8"), "{exchange:?}");
    assert_no_secret_in(exchange.as_ref(), &[id_token, access_token, secret, CODE, VERIFIER])
}
