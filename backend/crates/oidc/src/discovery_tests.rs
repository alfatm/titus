//! Unit tests for [`crate::discovery`].

use crate::discovery::*;
use erris::prelude::*;
use serde_json::{Map, Value};

const ISSUER: &str = "https://idp.example.com";

/// A well-formed document, with the ignored `userinfo_endpoint` present in every case.
fn base() -> Map<String, Value> {
    let mut m = Map::new();
    m.insert("issuer".into(), Value::from(ISSUER));
    m.insert("authorization_endpoint".into(), Value::from(format!("{ISSUER}/realms/titus/authorize")));
    m.insert("token_endpoint".into(), Value::from(format!("{ISSUER}/realms/titus/protocol/openid-connect/token")));
    m.insert("jwks_uri".into(), Value::from(format!("{ISSUER}/realms/titus/protocol/openid-connect/certs")));
    m.insert(
        "userinfo_endpoint".into(),
        Value::from(format!("{ISSUER}/realms/titus/protocol/openid-connect/userinfo")),
    );
    m
}

fn render(m: Map<String, Value>) -> String {
    Value::Object(m).to_string()
}

/// The refusal a document drew, read back from the report; `None` when it parsed or failed some other way.
fn refusal(json: &str) -> Option<DiscoveryError> {
    Discovery::from_json(json, ISSUER, true).err()?.unwrap_ref::<DiscoveryError>().cloned()
}

#[test]
fn a_valid_document_parses_and_ignores_userinfo_endpoint() -> erris::Result<()> {
    let doc = Discovery::from_json(&render(base()), ISSUER, true)?;
    assert_eq!(doc.issuer, ISSUER);
    assert_eq!(doc.authorization_endpoint, format!("{ISSUER}/realms/titus/authorize"));
    assert!(doc.authorization_endpoint.starts_with("https://"));
    assert!(doc.token_endpoint.starts_with("https://"));
    assert!(doc.jwks_uri.starts_with("https://"));
    Ok(())
}

#[test]
fn the_issuer_must_match_the_configured_one_exactly() {
    for (name, issuer) in [
        ("superset", "https://idp.example.com.evil"),
        ("prefix", "https://idp.example.co"),
        ("another provider", "https://other.example"),
    ] {
        let mut m = base();
        m.insert("issuer".into(), Value::from(issuer));
        assert!(matches!(refusal(&render(m)), Some(DiscoveryError::IssuerMismatch { .. })), "`{name}` must be refused");
    }
    // The error carries both sides, for the log.
    let mut m = base();
    m.insert("issuer".into(), Value::from("https://other.example"));
    assert!(matches!(
        refusal(&render(m)),
        Some(DiscoveryError::IssuerMismatch { expected, found })
            if expected == ISSUER && found == "https://other.example"
    ));
}

/// A trailing slash is not the same issuer: the ID token later carries the configured string verbatim, and a
/// document let through on a slash-insensitive comparison would break that link (discovery §4.3). Mutation: a
/// comparison that trims trailing slashes from either side.
#[test]
fn a_trailing_slash_on_the_issuer_is_still_a_mismatch() {
    let mut m = base();
    m.insert("issuer".into(), Value::from(format!("{ISSUER}/")));
    assert!(
        matches!(refusal(&render(m)), Some(DiscoveryError::IssuerMismatch { .. })),
        "the document's issuer with a trailing slash must be refused"
    );
    // The other direction: a configured issuer with the slash does not forgive a document without it.
    let mut m = base();
    m.insert("issuer".into(), Value::from(ISSUER));
    let refused = Discovery::from_json(&render(m), &format!("{ISSUER}/"), true).err();
    assert!(
        refused
            .as_ref()
            .and_then(|report| report.unwrap_ref::<DiscoveryError>())
            .is_some_and(|err| matches!(err, DiscoveryError::IssuerMismatch { .. })),
        "a document without the slash must be refused against a slashed issuer"
    );
}

#[test]
fn a_missing_issuer_is_not_an_issuer_mismatch() {
    let mut m = base();
    m.insert("issuer".into(), Value::Null);
    assert!(matches!(refusal(&render(m)), Some(DiscoveryError::Missing("issuer"))));
}

#[test]
fn every_required_endpoint_must_be_present() {
    for field in ["authorization_endpoint", "token_endpoint", "jwks_uri"] {
        let mut m = base();
        m.insert(field.into(), Value::Null);
        assert!(
            matches!(
                refusal(&render(m)),
                Some(DiscoveryError::Missing(missing)) if missing == field
            ),
            "`{field}` must be required"
        );
    }
}

#[test]
fn an_empty_endpoint_is_the_same_as_a_missing_one() {
    let mut m = base();
    m.insert("jwks_uri".into(), Value::from("   "));
    assert!(matches!(refusal(&render(m)), Some(DiscoveryError::Missing("jwks_uri"))));
}

#[test]
fn endpoints_must_be_absolute_http_or_https() {
    for value in ["idp.example.com/keys", "ftp://idp.example.com/keys", "urn:ietf:wg:url"] {
        let mut m = base();
        m.insert("token_endpoint".into(), Value::from(value));
        assert!(
            matches!(refusal(&render(m)), Some(DiscoveryError::NotAUrl("token_endpoint"))),
            "`{value}` must be refused"
        );
    }
}

/// A document fetched over https names https endpoints only; one fetched over plain http (a local provider in
/// development) may name plain http ones. Mutation: dropping the scheme check lets a document that came over TLS
/// send the code and the secret in the clear.
#[test]
fn a_document_fetched_over_https_refuses_plain_http_endpoints() -> erris::Result<()> {
    for field in ["authorization_endpoint", "token_endpoint", "jwks_uri"] {
        let mut m = base();
        m.insert(field.into(), Value::from("http://idp.example.com/plain"));
        let refused = refusal(&render(m));
        assert!(
            matches!(refused, Some(DiscoveryError::InsecureEndpoint(name)) if name == field),
            "`{field}` over http: {refused:?}"
        );
    }

    let local = "http://127.0.0.1:5556/dex";
    let mut m = base();
    m.insert("issuer".into(), Value::from(local));
    m.insert("jwks_uri".into(), Value::from(format!("{local}/keys")));
    m.insert("token_endpoint".into(), Value::from(format!("{local}/token")));
    m.insert("authorization_endpoint".into(), Value::from(format!("{local}/auth")));
    Discovery::from_json(&render(m), local, false)?;
    Ok(())
}

#[test]
fn a_non_json_body_is_refused() {
    assert!(matches!(refusal("<html>nope</html>"), Some(DiscoveryError::NotJson)));
}

#[test]
fn a_non_object_json_body_is_refused() {
    assert!(matches!(refusal("[1, 2, 3]"), Some(DiscoveryError::NotJson)));
}

#[test]
fn the_extra_fields_are_ignored() {
    let mut m = base();
    m.insert("introspection_endpoint".into(), Value::from("https://idp.example.com/introspect"));
    m.insert("scopes_supported".into(), Value::from(vec![Value::from("openid")]));
    assert!(Discovery::from_json(&render(m), ISSUER, true).is_ok(), "extra fields must be ignored");
}

#[test]
fn the_token_endpoint_auth_methods_are_read_as_listed_and_absent_is_none() -> erris::Result<()> {
    let doc = Discovery::from_json(&render(base()), ISSUER, true)?;
    assert_eq!(doc.token_endpoint_auth_methods, None, "an absent list is not the spec's implied Basic");

    let mut m = base();
    m.insert(
        "token_endpoint_auth_methods_supported".into(),
        Value::from(vec!["client_secret_post", "private_key_jwt"]),
    );
    let doc = Discovery::from_json(&render(m), ISSUER, true)?;
    assert_eq!(
        doc.token_endpoint_auth_methods,
        Some(vec!["client_secret_post".to_string(), "private_key_jwt".to_string()])
    );
    Ok(())
}

#[test]
fn a_token_endpoint_auth_methods_field_that_is_not_a_list_of_strings_reads_as_absent() -> erris::Result<()> {
    for bad in [Value::from("client_secret_post"), serde_json::json!(["client_secret_post", 7])] {
        let mut m = base();
        m.insert("token_endpoint_auth_methods_supported".into(), bad.clone());
        let doc = Discovery::from_json(&render(m), ISSUER, true)?;
        assert_eq!(doc.token_endpoint_auth_methods, None, "`{bad}` must not refuse the document");
    }
    Ok(())
}
