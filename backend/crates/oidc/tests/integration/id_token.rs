//! OIDC ID-token verification and the JWKS cache, driven by vectors signed outside Rust (openssl): they prove
//! interop, not self-consistency. The fixtures' times are fixed, so every check runs at an explicit `now`.

use erris::prelude::*;
use oidc::token::{Expected, IdTokenError, TokenVerdict, VerifiedClaims, verify_id_token_at};
use oidc::{JWKS_TTL_SECS, JwksSet, MIN_REFRESH_SECS, Profile, TtlCache, TtlCacheError, TtlCacheParts};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

const FIXTURES: &str = include_str!("../fixtures/oidc_fixtures.json");

const ISSUER: &str = "https://idp.example.com";
const CLIENT_ID: &str = "titus-client";
const NONCE: &str = "n-0S6_WzA2Mj";
/// Midway between the fixtures' `iat` (1789000000) and `exp` (1789003600).
const NOW: u64 = 1_789_001_800;

fn key_set(fx: &serde_json::Value) -> erris::Result<JwksSet> {
    JwksSet::from_json(&fx["jwks"].to_string()).track()
}

fn fixture_jws<'a>(fx: &'a serde_json::Value, name: &str) -> erris::Result<&'a str> {
    let entry = &fx[name];
    let jws = match entry {
        // The corrupted tokens are bare strings; the valid ones are objects with the JWS under `token`.
        serde_json::Value::String(token) => token.as_str(),
        _ => {
            entry
                .get("token")
                .and_then(serde_json::Value::as_str)
                .ok_or_report(format_args!("fixture `{name}` has no token"))?
        }
    };
    Ok(jws)
}

fn expected() -> Expected {
    Expected { issuer: ISSUER.into(), client_id: CLIENT_ID.into(), nonce: Some(NONCE.into()) }
}

/// The claims of a token the check accepted; a refusal fails the test with its reason.
fn accepted(verdict: TokenVerdict) -> erris::Result<VerifiedClaims> {
    match verdict {
        TokenVerdict::Valid(claims) => Ok(claims),
        TokenVerdict::Refused(why) => {
            std::result::Result::Err(why).wrap_report("the token must be accepted, it was refused")
        }
    }
}

#[test]
fn the_valid_rs256_token_is_accepted() -> erris::Result<()> {
    let fx: serde_json::Value = serde_json::from_str(FIXTURES)?;
    let set = key_set(&fx)?;
    let claims = accepted(verify_id_token_at(&set, &expected(), fixture_jws(&fx, "rs256")?, NOW))?;
    assert_eq!(claims.sub, "rsa-subject-1");
    let profile = Profile::from_claims(&claims.claims)?;
    assert_eq!(profile.email.as_deref(), Some("rsa@example.com"));
    Ok(())
}

#[test]
fn the_valid_es256_token_is_accepted() -> erris::Result<()> {
    let fx: serde_json::Value = serde_json::from_str(FIXTURES)?;
    let set = key_set(&fx)?;
    let claims = accepted(verify_id_token_at(&set, &expected(), fixture_jws(&fx, "es256")?, NOW))?;
    assert_eq!(claims.sub, "ec-subject-1");
    let profile = Profile::from_claims(&claims.claims)?;
    assert_eq!(profile.email.as_deref(), Some("ec@example.com"));
    Ok(())
}

#[test]
fn a_kid_absent_from_the_set_is_refused() -> erris::Result<()> {
    let fx: serde_json::Value = serde_json::from_str(FIXTURES)?;
    let set = key_set(&fx)?;
    assert_eq!(
        verify_id_token_at(&set, &expected(), fixture_jws(&fx, "rs256_unknown_kid")?, NOW),
        TokenVerdict::Refused(IdTokenError::UnknownKid)
    );
    Ok(())
}

#[test]
fn a_tampered_payload_is_refused() -> erris::Result<()> {
    let fx: serde_json::Value = serde_json::from_str(FIXTURES)?;
    let set = key_set(&fx)?;
    assert_eq!(
        verify_id_token_at(&set, &expected(), fixture_jws(&fx, "rs256_tampered")?, NOW),
        TokenVerdict::Refused(IdTokenError::BadSignature)
    );
    Ok(())
}

#[test]
fn an_expired_token_is_refused() -> erris::Result<()> {
    let fx: serde_json::Value = serde_json::from_str(FIXTURES)?;
    let set = key_set(&fx)?;
    // The fixture's `exp` is 1789000010; read past it by more than the leeway.
    assert_eq!(
        verify_id_token_at(&set, &expected(), fixture_jws(&fx, "rs256_expired")?, 1_789_000_070),
        TokenVerdict::Refused(IdTokenError::Expired)
    );
    Ok(())
}

#[test]
fn a_wrong_audience_is_refused() -> erris::Result<()> {
    let fx: serde_json::Value = serde_json::from_str(FIXTURES)?;
    let set = key_set(&fx)?;
    assert_eq!(
        verify_id_token_at(&set, &expected(), fixture_jws(&fx, "rs256_wrong_aud")?, NOW),
        TokenVerdict::Refused(IdTokenError::AudienceMismatch)
    );
    Ok(())
}

#[test]
fn a_wrong_issuer_is_refused() -> erris::Result<()> {
    let fx: serde_json::Value = serde_json::from_str(FIXTURES)?;
    let set = key_set(&fx)?;
    assert_eq!(
        verify_id_token_at(&set, &expected(), fixture_jws(&fx, "rs256_wrong_iss")?, NOW),
        TokenVerdict::Refused(IdTokenError::IssuerMismatch)
    );
    Ok(())
}

#[test]
fn the_alg_none_header_is_refused() -> erris::Result<()> {
    // The header contradicts the RSA key, which is a refusal; the header never selects the algorithm.
    let fx: serde_json::Value = serde_json::from_str(FIXTURES)?;
    let set = key_set(&fx)?;
    assert_eq!(
        verify_id_token_at(&set, &expected(), fixture_jws(&fx, "alg_none")?, NOW),
        TokenVerdict::Refused(IdTokenError::AlgorithmMismatch)
    );
    Ok(())
}

#[test]
fn the_hs256_confusion_attack_is_refused() -> erris::Result<()> {
    // HMAC-"signed" with the provider's public RSA key as the secret; there is no symmetric branch to fall into.
    let fx: serde_json::Value = serde_json::from_str(FIXTURES)?;
    let set = key_set(&fx)?;
    assert_eq!(
        verify_id_token_at(&set, &expected(), fixture_jws(&fx, "hs256_confusion")?, NOW),
        TokenVerdict::Refused(IdTokenError::AlgorithmMismatch)
    );
    Ok(())
}

#[test]
fn a_nonce_mismatch_is_refused_and_an_open_nonce_is_not() -> erris::Result<()> {
    let fx: serde_json::Value = serde_json::from_str(FIXTURES)?;
    let set = key_set(&fx)?;
    let tok = fixture_jws(&fx, "rs256")?;

    let wrong = Expected { issuer: ISSUER.into(), client_id: CLIENT_ID.into(), nonce: Some("n-other".into()) };
    assert_eq!(verify_id_token_at(&set, &wrong, tok, NOW), TokenVerdict::Refused(IdTokenError::NonceMismatch));

    let open = Expected { issuer: ISSUER.into(), client_id: CLIENT_ID.into(), nonce: None };
    let claims = accepted(verify_id_token_at(&set, &open, tok, NOW))?;
    assert_eq!(claims.sub, "rsa-subject-1");
    Ok(())
}

#[test]
fn a_set_with_unusable_keys_parses_the_usable_ones() -> erris::Result<()> {
    let fx: serde_json::Value = serde_json::from_str(FIXTURES)?;
    let rsa_key = fx
        .get("jwks")
        .and_then(|jwks| jwks.get("keys"))
        .and_then(|keys| keys.get(0))
        .cloned()
        .ok_or_report("the fixture JWKS must hold the RSA key")?;
    let doc = serde_json::json!({
        "keys": [
            rsa_key,
            { "kty": "OKP", "crv": "Ed25519", "kid": "okp-1", "use": "sig" },
            { "kty": "EC", "crv": "P-384", "kid": "p384-1", "use": "sig" },
            { "kty": "RSA", "kid": "enc-1", "use": "enc", "n": "AQAB", "e": "AQAB" }
        ]
    });
    let set = JwksSet::from_json(&doc.to_string())?;
    assert_eq!(set.usable_keys(), 1);
    assert!(set.by_kid("rsa-key-1").is_some(), "the RSA key survives");
    assert!(set.by_kid("okp-1").is_none(), "an unknown key type is skipped, not fatal");
    assert!(set.by_kid("p384-1").is_none(), "an unsupported curve is skipped, not fatal");
    assert!(set.by_kid("enc-1").is_none(), "an encryption-only key is skipped, not fatal");
    Ok(())
}

/// A fetch closure that counts its calls; `AsyncFnOnce`, so every cache call needs a fresh one.
fn fetch_ok(json: &str, calls: &Arc<AtomicUsize>) -> impl AsyncFnOnce() -> erris::Result<String> + Send {
    async move || {
        calls.fetch_add(1, Ordering::SeqCst);
        Ok(json.to_string())
    }
}

fn cache() -> TtlCache<JwksSet> {
    TtlCache::from(TtlCacheParts { name: "JWKS", ttl_secs: JWKS_TTL_SECS })
}

#[tokio::test]
async fn the_cache_refetches_when_the_ttl_expires() -> erris::Result<()> {
    let fx: serde_json::Value = serde_json::from_str(FIXTURES)?;
    let json = fx.get("jwks").ok_or_report("the fixtures carry no JWKS")?.to_string();
    let calls = Arc::new(AtomicUsize::new(0));
    let c = cache();

    c.get(0, fetch_ok(&json, &calls), JwksSet::from_json).await?;
    assert_eq!(calls.load(Ordering::SeqCst), 1, "the first call fetches");

    c.get(JWKS_TTL_SECS - 1, fetch_ok(&json, &calls), JwksSet::from_json).await?;
    assert_eq!(calls.load(Ordering::SeqCst), 1, "within the TTL the cached set is served");

    c.get(JWKS_TTL_SECS, fetch_ok(&json, &calls), JwksSet::from_json).await?;
    assert_eq!(calls.load(Ordering::SeqCst), 2, "at the TTL the set is refetched");
    Ok(())
}

#[tokio::test]
async fn an_unknown_kid_refetches_once_not_per_token() -> erris::Result<()> {
    let fx: serde_json::Value = serde_json::from_str(FIXTURES)?;
    let json = fx.get("jwks").ok_or_report("the fixtures carry no JWKS")?.to_string();
    let calls = Arc::new(AtomicUsize::new(0));
    let c = cache();

    c.get(0, fetch_ok(&json, &calls), JwksSet::from_json).await?;
    assert_eq!(calls.load(Ordering::SeqCst), 1);

    // The first fetch arms the interval: a stale token ten seconds in does not hammer the provider.
    c.refresh(10, fetch_ok(&json, &calls), JwksSet::from_json).await?;
    assert_eq!(calls.load(Ordering::SeqCst), 1, "inside the interval no refetch");

    c.refresh(MIN_REFRESH_SECS, fetch_ok(&json, &calls), JwksSet::from_json).await?;
    assert_eq!(calls.load(Ordering::SeqCst), 2, "past the interval the set is refetched");

    c.refresh(MIN_REFRESH_SECS + 10, fetch_ok(&json, &calls), JwksSet::from_json).await?;
    assert_eq!(calls.load(Ordering::SeqCst), 2, "the interval re-arms after each fetch");

    c.refresh(2 * MIN_REFRESH_SECS, fetch_ok(&json, &calls), JwksSet::from_json).await?;
    assert_eq!(calls.load(Ordering::SeqCst), 3);
    Ok(())
}

#[tokio::test]
async fn the_cache_serves_a_stale_set_when_the_refetch_fails() -> erris::Result<()> {
    let fx: serde_json::Value = serde_json::from_str(FIXTURES)?;
    let json = fx.get("jwks").ok_or_report("the fixtures carry no JWKS")?.to_string();
    let calls = Arc::new(AtomicUsize::new(0));
    let c = cache();

    c.get(0, fetch_ok(&json, &calls), JwksSet::from_json).await?;
    let failing_calls = Arc::clone(&calls);
    let failing = async move || {
        let call = failing_calls.fetch_add(1, Ordering::SeqCst) + 1;
        if call > 1 { Err(erris::report!("provider down")) } else { Ok(json.to_string()) }
    };
    let stale = c.get(JWKS_TTL_SECS, failing, JwksSet::from_json).await?;
    assert_eq!(stale.usable_keys(), 2, "the old set is served, not an error");
    assert_eq!(calls.load(Ordering::SeqCst), 2);
    Ok(())
}

#[tokio::test]
async fn the_cache_errors_only_when_no_set_was_ever_fetched() -> erris::Result<()> {
    let c = cache();
    let failing = async move || Err::<String, _>(erris::report!("provider down"));
    let report = c.get(0, failing, JwksSet::from_json).await.err();
    assert_eq!(
        report.as_ref().and_then(|report| report.unwrap_ref::<TtlCacheError>()),
        Some(&TtlCacheError::Unavailable("JWKS")),
        "an empty cache whose only fetch failed must not hand out a set"
    );
    let logged = format!("{report:?}");
    assert!(logged.contains("provider down"), "the fetch's own failure stays in the report: {logged}");
    Ok(())
}
