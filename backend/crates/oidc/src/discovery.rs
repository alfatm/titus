//! The provider's discovery document (OIDC Discovery §4).
//!
//! Only the fields the flow needs are read; `userinfo_endpoint` is not, since the e-mail comes from the ID token.
//! `token_endpoint_auth_methods_supported` is optional: absent, it is `None`, not the spec's implied
//! `client_secret_basic`, so the exchange can tell a provider that said nothing from one that named Basic. One that
//! is not an array of strings is read as absent, with a warning: an optional field does not take sign-in down.
//!
//! The document's `issuer` must equal the configured issuer verbatim (§4.3): it links the fetched document to the
//! issuer later checked inside the ID token.
//!
//! A refused document's report reads as a [`DiscoveryError`]; the parser's own failure, when there is one, is its
//! cause.

use erris::prelude::*;

/// The fields the OIDC flow takes from the discovery document.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Discovery {
    /// The issuer as declared by the document; equals the configured one.
    pub issuer: String,
    /// Where the browser is sent to log in.
    pub authorization_endpoint: String,
    /// Where the code is exchanged for tokens.
    pub(crate) token_endpoint: String,
    /// Where the provider's public key set lives.
    pub jwks_uri: String,
    /// `token_endpoint_auth_methods_supported` as listed; `None` when the document has no such field.
    pub(crate) token_endpoint_auth_methods: Option<Vec<String>>,
}

/// Why a discovery document was refused.
#[derive(Debug, Clone, thiserror::Error)]
pub enum DiscoveryError {
    /// The body is not a JSON object; why rides beneath it in the report.
    #[error("discovery: not a JSON object")]
    NotJson,
    /// A required field is absent or is not a non-empty string.
    #[error("discovery: `{0}` is missing or empty")]
    Missing(&'static str),
    /// A required endpoint field is not an `http(s)://` URL; only the scheme is checked, the parse is `reqwest`'s.
    #[error("discovery: `{0}` is not an absolute http(s) URL")]
    NotAUrl(&'static str),
    /// An endpoint is plain `http` in a document fetched over `https`: the code, the client secret and the key set
    /// would travel unencrypted on the word of a document that came over TLS.
    #[error("discovery: `{0}` is plain http in a document fetched over https")]
    InsecureEndpoint(&'static str),
    /// The document's `issuer` is not the configured issuer, exactly.
    #[error("discovery: issuer mismatch (configured `{expected}`, document `{found}`)")]
    IssuerMismatch {
        /// What we expect, from the configuration.
        expected: String,
        /// What the document declares.
        found: String,
    },
}

impl Discovery {
    /// Parses and validates a discovery document against the configured issuer; other fields are ignored.
    /// `fetched_over_tls`: the document came over `https` (in production its URL is the issuer's), so every endpoint
    /// it names must be `https` too.
    pub(crate) fn from_json(json: &str, expected_issuer: &str, fetched_over_tls: bool) -> erris::Result<Self> {
        let value: serde_json::Value = serde_json::from_str(json).ok_or_report_with(|| DiscoveryError::NotJson)?;
        let obj = value
            .as_object()
            .ok_or_report("the top-level value is not an object")
            .wrap_report_with(|| DiscoveryError::NotJson)?;

        let issuer = string_field(obj, "issuer")?;
        if issuer != expected_issuer {
            let mismatch = DiscoveryError::IssuerMismatch { expected: expected_issuer.to_string(), found: issuer };
            return Err(Report::from_error(mismatch));
        }
        Ok(Self {
            issuer,
            authorization_endpoint: url_field(obj, "authorization_endpoint", fetched_over_tls)?,
            token_endpoint: url_field(obj, "token_endpoint", fetched_over_tls)?,
            jwks_uri: url_field(obj, "jwks_uri", fetched_over_tls)?,
            token_endpoint_auth_methods: list_field(obj, "token_endpoint_auth_methods_supported"),
        })
    }
}

/// An optional list of strings; absent, or anything but an array of strings (logged), is `None`.
fn list_field(obj: &serde_json::Map<String, serde_json::Value>, name: &'static str) -> Option<Vec<String>> {
    let value = obj.get(name)?;
    let strings = value
        .as_array()
        .and_then(|items| items.iter().map(|item| item.as_str().map(String::from)).collect::<Option<Vec<_>>>());
    if strings.is_none() {
        tracing::warn!(field = name, "discovery: the field is not an array of strings; read as absent");
    }
    strings
}

/// A required field that must be present and a non-empty string.
fn string_field(obj: &serde_json::Map<String, serde_json::Value>, name: &'static str) -> erris::Result<String> {
    let value = obj.get(name).and_then(serde_json::Value::as_str).filter(|s| !s.trim().is_empty());
    let value = value.ok_or(DiscoveryError::Missing(name))?;
    Ok(value.to_string())
}

/// A required endpoint field starting with `https://`, or with `http://` only when the document itself came over
/// plain `http` (a local provider in development).
fn url_field(obj: &serde_json::Map<String, serde_json::Value>, name: &'static str, tls: bool) -> erris::Result<String> {
    let raw = string_field(obj, name)?;
    let plain = raw.starts_with("http://");
    if !(raw.starts_with("https://") || plain) {
        return Err(Report::from_error(DiscoveryError::NotAUrl(name)));
    }
    if tls && plain {
        return Err(Report::from_error(DiscoveryError::InsecureEndpoint(name)));
    }
    Ok(raw)
}
