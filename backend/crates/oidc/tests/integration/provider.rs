//! The [`Provider`] against a real socket: a local `axum` server serves the discovery document and the key set at
//! the `jwks_uri` the document names, and the fixture's `rs256` token (signed outside Rust) verifies at a fixed time.
//! Nothing of the flow is mocked; only `jwks_uri` points at the local listener, the issuer is the fixtures'.

// The stand-in provider runs in a background task with no subscriber; stderr is the test's own output.
#![expect(clippy::disallowed_macros)]

use crate::install_crypto_provider;
use axum::Router;
use axum::routing::get;
use erris::prelude::*;
use oidc::Profile;
use oidc::provider::{DISCOVERY_TTL_SECS, MAX_PROVIDER_BODY_BYTES, OidcConfig, Provider};
use oidc::token::TokenVerdict;
use std::sync::atomic::{AtomicBool, Ordering};

const FIXTURES: &str = include_str!("../fixtures/oidc_fixtures.json");

const ISSUER: &str = "https://idp.example.com";
const CLIENT_ID: &str = "titus-client";
const NONCE: &str = "n-0S6_WzA2Mj";
/// Midway between the fixtures' `iat` (1789000000) and `exp` (1789003600).
const NOW: u64 = 1_789_001_800;

fn entry_token(fx: &serde_json::Value, name: &str) -> erris::Result<String> {
    let token = fx
        .get(name)
        .and_then(|entry| entry.get("token"))
        .and_then(serde_json::Value::as_str)
        .ok_or_report(format_args!("fixture `{name}` has no token"))?;
    Ok(token.to_string())
}

/// Whether `report` says the discovery document could not be had, fresh or cached.
fn discovery_unavailable(report: Option<&Report>) -> bool {
    report.and_then(|report| report.unwrap_ref::<oidc::TtlCacheError>())
        == Some(&oidc::TtlCacheError::Unavailable("discovery"))
}

/// A document with the fixture issuer and a local `jwks_uri`; `userinfo_endpoint` is there for the parser to ignore.
fn discovery_doc(jwks_uri: &str) -> serde_json::Value {
    serde_json::json!({
        "issuer": ISSUER,
        "authorization_endpoint": format!("{ISSUER}/realms/titus/authorize"),
        "token_endpoint": format!("{ISSUER}/realms/titus/protocol/openid-connect/token"),
        "jwks_uri": jwks_uri,
        "userinfo_endpoint": format!("{ISSUER}/realms/titus/protocol/openid-connect/userinfo"),
    })
}

fn config_for(port: u16) -> OidcConfig {
    OidcConfig {
        issuer: ISSUER.into(),
        client_id: CLIENT_ID.into(),
        client_secret: None,
        redirect_url: format!("http://127.0.0.1:{port}/v1/api/auth/oidc/callback"),
        token_endpoint_auth_method: None,
    }
}

/// The base URL, and the discovery switch when `toggleable` was set.
type StartProviderResult = erris::Result<(String, Option<std::sync::Arc<AtomicBool>>)>;

/// Run a provider stub on a listener the caller bound, so the port in the document's `jwks_uri` is the one served.
/// When `toggleable` is set, the returned switch kills the discovery route mid-test.
fn start_provider(
    listener: tokio::net::TcpListener,
    doc: serde_json::Value,
    jwks: serde_json::Value,
    toggleable: bool,
) -> StartProviderResult {
    let port = listener.local_addr()?.port();

    let doc_body = doc.to_string();
    let jwks_body = jwks.to_string();
    let mut routes = Router::new().route(
        "/realms/titus/keys",
        get(move || {
            let body = jwks_body.clone();
            async move { body }
        }),
    );
    let alive = if toggleable {
        let alive = std::sync::Arc::new(AtomicBool::new(true));
        let switch = alive.clone();
        routes = routes.route(
            "/.well-known/openid-configuration",
            get(move || {
                let body = doc_body.clone();
                async move {
                    if switch.load(Ordering::SeqCst) {
                        (axum::http::StatusCode::OK, body)
                    } else {
                        (axum::http::StatusCode::INTERNAL_SERVER_ERROR, "provider down".to_string())
                    }
                }
            }),
        );
        Some(alive)
    } else {
        routes = routes.route(
            "/.well-known/openid-configuration",
            get(move || {
                let body = doc_body.clone();
                async move { body }
            }),
        );
        None
    };

    tokio::spawn(async move {
        let served = axum::serve(listener, routes).await;
        if let std::result::Result::Err(err) = served {
            eprintln!("oidc: test provider stopped: {err}");
        }
    });

    Ok((format!("http://127.0.0.1:{port}"), alive))
}

#[tokio::test]
async fn the_provider_walks_the_full_chain_over_a_real_socket() -> erris::Result<()> {
    install_crypto_provider();
    let fx: serde_json::Value = serde_json::from_str(FIXTURES)?;
    let jwks = fx.get("jwks").cloned().ok_or_report("the fixtures carry no JWKS")?;
    let raw_token = entry_token(&fx, "rs256")?;

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let port = listener.local_addr()?.port();
    let doc = discovery_doc(&format!("http://127.0.0.1:{port}/realms/titus/keys"));

    let (base, _) = start_provider(listener, doc, jwks, false)?;

    let provider = Provider::with_discovery_url(config_for(port), format!("{base}/.well-known/openid-configuration"))?;

    let warmed = provider.discovery().await?;
    assert_eq!(warmed.issuer, ISSUER);
    assert_eq!(warmed.jwks_uri, format!("http://127.0.0.1:{port}/realms/titus/keys"));
    assert_eq!(warmed.authorization_endpoint, format!("{ISSUER}/realms/titus/authorize"));

    // A second real round trip: the key set from the document's `jwks_uri`.
    let verdict = provider.verify_id_token_at(&raw_token, Some(NONCE.into()), NOW).await?;
    let TokenVerdict::Valid(claims) = verdict else {
        return Err(erris::report!("the token must be accepted: {verdict:?}"));
    };
    assert_eq!(claims.sub, "rsa-subject-1");
    let profile = Profile::from_claims(&claims.claims)?;
    assert_eq!(profile.email.as_deref(), Some("rsa@example.com"));
    assert_eq!(profile.email_verified, Some(true));
    assert_eq!(profile.name.as_deref(), Some("Rsa Subject"));
    assert_eq!(profile.picture.as_deref(), Some("https://idp.example.com/avatar/rsa-1"));
    Ok(())
}

#[tokio::test]
async fn a_dead_discovery_after_success_serves_the_stale_document() -> erris::Result<()> {
    install_crypto_provider();
    let fx: serde_json::Value = serde_json::from_str(FIXTURES)?;
    let jwks = fx.get("jwks").cloned().ok_or_report("the fixtures carry no JWKS")?;
    let raw_token = entry_token(&fx, "rs256")?;

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let port = listener.local_addr()?.port();
    let doc = discovery_doc(&format!("http://127.0.0.1:{port}/realms/titus/keys"));

    let (base, alive) = start_provider(listener, doc, jwks, true)?;
    let alive = alive.ok_or_report("the test provider must be toggleable")?;

    let provider = Provider::with_discovery_url(config_for(port), format!("{base}/.well-known/openid-configuration"))?;

    provider.discovery().await?;
    alive.store(false, Ordering::SeqCst);

    // Past both TTLs the discovery refetch fails and the cached document is served; the key set still refetches.
    let verdict = provider.verify_id_token_at(&raw_token, Some(NONCE.into()), NOW + DISCOVERY_TTL_SECS).await?;
    let TokenVerdict::Valid(claims) = verdict else {
        return Err(erris::report!("the token must be accepted: {verdict:?}"));
    };
    assert_eq!(claims.sub, "rsa-subject-1");
    Ok(())
}

#[tokio::test]
async fn a_first_discovery_failure_reaches_the_caller_and_the_next_attempt_retries() -> erris::Result<()> {
    install_crypto_provider();
    // Take a port and free it again: connections to it are refused.
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let port = listener.local_addr()?.port();
    drop(listener);

    // `Provider::configure` derives the discovery URL from the issuer, the production path.
    let config = OidcConfig {
        issuer: format!("http://127.0.0.1:{port}"),
        client_id: CLIENT_ID.into(),
        client_secret: None,
        redirect_url: format!("http://127.0.0.1:{port}/v1/api/auth/oidc/callback"),
        token_endpoint_auth_method: None,
    };
    let provider = Provider::configure(config)?;

    let err = provider.discovery().await.err();
    assert!(discovery_unavailable(err.as_ref()), "a failed fetch must reach the caller, not be swallowed: {err:?}");
    // The cache is still empty, so the next login retries: SSO was not switched off.
    let err = provider.discovery().await.err();
    assert!(
        discovery_unavailable(err.as_ref()),
        "an unreachable provider must keep refusing, but keep being reachable to retry: {err:?}"
    );
    Ok(())
}

/// The discovery read runs before anyone signed in, so an answer past the cap is refused as it streams in.
/// Mutation this catches: the cap dropped from `read_capped` — the body is read whole and refused as bad JSON.
#[tokio::test]
async fn an_oversized_discovery_answer_is_refused_at_the_cap() -> erris::Result<()> {
    install_crypto_provider();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let port = listener.local_addr()?.port();
    let oversized = "x".repeat(MAX_PROVIDER_BODY_BYTES + 1);
    let routes = Router::new().route(
        "/.well-known/openid-configuration",
        get(move || {
            let body = oversized.clone();
            async move { body }
        }),
    );
    tokio::spawn(async move {
        let served = axum::serve(listener, routes).await;
        if let std::result::Result::Err(err) = served {
            eprintln!("oidc: test provider stopped: {err}");
        }
    });
    let discovery = format!("http://127.0.0.1:{port}/.well-known/openid-configuration");
    let provider = Provider::with_discovery_url(config_for(port), discovery)?;

    let warmed = provider.discovery().await.err();
    if !discovery_unavailable(warmed.as_ref()) {
        match warmed {
            Some(report) => return Err(report).wrap_report("an oversized answer must be refused as unavailable"),
            None => {
                return Err(erris::report!(
                    "an oversized answer must be refused as unavailable, the discovery succeeded"
                ));
            }
        }
    }
    let cause = format!("{warmed:?}");
    assert!(cause.contains(&format!("larger than {MAX_PROVIDER_BODY_BYTES} bytes")), "{cause}");
    Ok(())
}
