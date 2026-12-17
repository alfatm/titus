//! Unit tests for [`crate::flow`].

use super::provider::OidcConfig;
use crate::flow::*;
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use erris::prelude::*;

/// The RFC 7636 Appendix B vector, pinned to the RFC rather than our own output.
#[test]
fn rfc7636_s256_vector() {
    const VERIFIER: &str = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
    const EXPECTED: &str = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
    assert_eq!(challenge_s256(VERIFIER), EXPECTED);
}

#[test]
fn verifier_has_the_rfc7636_shape() -> erris::Result<()> {
    let v = random_token()?;
    assert_eq!(v.len(), 43, "32 bytes → 43 base64url chars: {v}");
    for c in v.chars() {
        assert!(
            c.is_ascii_alphanumeric() || matches!(c, '-' | '.' | '_' | '~'),
            "`{c}` is outside [A-Za-z0-9-._~]: {v}"
        );
    }
    Ok(())
}

#[test]
fn two_verifiers_are_different() -> erris::Result<()> {
    let a = random_token()?;
    let b = random_token()?;
    assert_ne!(a, b, "two consecutive draws must differ");
    Ok(())
}

fn config() -> OidcConfig {
    OidcConfig {
        issuer: "https://idp.example.com".into(),
        client_id: "titus-client".into(),
        client_secret: None,
        redirect_url: "https://app.example.com/oidc/callback".into(),
        token_endpoint_auth_method: None,
    }
}

#[test]
fn encode_decode_round_trips_the_whole_flow_state() -> erris::Result<()> {
    let flow = FlowState::returning_to("/files?view=stars")?;
    assert_eq!(flow.state.len(), 43, "state is 32 random bytes");
    assert_eq!(flow.nonce.len(), 43, "nonce is 32 random bytes");
    assert_eq!(flow.verifier.len(), 43, "verifier is 32 random bytes");
    assert_eq!(flow.return_to, "/files?view=stars");

    let encoded = flow.encode()?;
    // base64url: cookie-safe, no `;`/`,`/space/control character.
    assert!(
        encoded.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_')),
        "the cookie value must stay cookie-safe: {encoded}"
    );
    assert_eq!(FlowState::decode(&encoded).as_ref(), Some(&flow));
    Ok(())
}

#[test]
fn decode_refuses_garbage_without_panicking() {
    // Empty, and not base64 at all.
    assert_eq!(FlowState::decode(""), None);
    assert_eq!(FlowState::decode("%%%not-base64%%%"), None);
    // Base64 that decodes to non-JSON.
    let not_json = URL_SAFE_NO_PAD.encode(b"hello");
    assert_eq!(FlowState::decode(&not_json), None);
    // JSON that is an array, not an object.
    let array = URL_SAFE_NO_PAD.encode(br#"["s","n","v","r"]"#);
    assert_eq!(FlowState::decode(&array), None);
    // An object missing one of the fields.
    let missing = URL_SAFE_NO_PAD.encode(br#"{"state":"s","nonce":"n","verifier":"v"}"#);
    assert_eq!(FlowState::decode(&missing), None);
    // A field present but `null` is as good as missing.
    let null_field = URL_SAFE_NO_PAD.encode(br#"{"state":"s","nonce":null,"verifier":"v","return_to":"/x"}"#);
    assert_eq!(FlowState::decode(&null_field), None);
}

#[test]
fn authorization_url_carries_every_authorization_request_parameter() -> erris::Result<()> {
    let config = config();
    let flow = FlowState::returning_to("/files")?;
    let url = authorization_url("https://idp.example.com/realms/x/authorize", &config, &flow);

    for param in [
        "response_type=code",
        "client_id=titus-client",
        "redirect_uri=",
        "scope=openid+profile+email",
        "state=",
        "nonce=",
        "code_challenge=",
        "code_challenge_method=S256",
    ] {
        assert!(url.contains(param), "missing `{param}` in {url}");
    }

    // The `:` and `/` of the configured URL become %3A / %2F.
    assert!(
        url.contains("redirect_uri=https%3A%2F%2Fapp.example.com%2Foidc%2Fcallback"),
        "redirect_uri must be percent-encoded: {url}"
    );
    assert!(!url.contains("redirect_uri=https://"), "redirect_uri must not appear raw: {url}");

    assert!(!url.contains("scope=openid profile"), "scope must not carry raw spaces: {url}");

    let expected = format!("code_challenge={}", challenge_s256(&flow.verifier));
    assert!(url.contains(&expected), "{url}");
    Ok(())
}

#[test]
fn authorization_url_uses_a_single_question_mark() -> erris::Result<()> {
    let config = config();
    let flow = FlowState::returning_to("")?;

    // Endpoint with no query: the separator is `?`.
    let plain = authorization_url("https://idp.example.com/realms/x/authorize", &config, &flow);
    assert_eq!(plain.matches('?').count(), 1, "exactly one `?`: {plain}");
    assert!(plain.contains("authorize?response_type=code"), "the query follows the endpoint: {plain}");

    // Endpoint with its own query: the separator becomes `&`, still one `?`.
    let with_query = authorization_url("https://idp.example.com/realms/x/authorize?realm=titus", &config, &flow);
    assert_eq!(with_query.matches('?').count(), 1, "exactly one `?`: {with_query}");
    assert!(with_query.contains("authorize?realm=titus&response_type=code"), "the separator must be `&`: {with_query}");
    Ok(())
}

/// `{:?}` of the flow state and of the configuration never prints the verifier, the nonce or the client secret:
/// either lands in a log line sooner or later. Mutation: deriving `Debug` on either again.
#[test]
fn debug_hides_the_verifier_the_nonce_and_the_secret() -> erris::Result<()> {
    let flow = FlowState::returning_to("/p")?;
    let debug = format!("{flow:?}");
    assert!(!debug.contains(&flow.verifier), "Debug leaked the verifier: {debug}");
    assert!(!debug.contains(&flow.nonce), "Debug leaked the nonce: {debug}");

    let secret = "s3cret-client-value";
    let config = OidcConfig { client_secret: Some(secret.into()), ..config() };
    let debug = format!("{config:?}");
    assert!(!debug.contains(secret), "Debug leaked the client secret: {debug}");
    assert!(debug.contains("titus-client"), "the rest stays readable: {debug}");
    Ok(())
}
