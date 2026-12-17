//! The start of the OIDC flow as pure logic: PKCE, the flow-state cookie value and the authorization address. The
//! route owns the HTTP response.
//!
//! PKCE (`S256`) is used even for a confidential client (RFC 9700): the `code` leaks via the address bar, history,
//! proxy logs and `Referer`, and PKCE makes a stolen one useless.
//!
//! `state`, `nonce`, the verifier and `return_to` share one lifetime, so they travel as one base64url(JSON)
//! cookie. It is not signed: an attacker who can write the victim's cookies defeats the `state` check either way.
//! `return_to` is re-checked by the route at the exit, since it is client state again by then.

use super::provider::OidcConfig;
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use erris::prelude::*;

/// Random bytes behind `state`, `nonce` and the PKCE verifier: 32 bytes are 43 base64url chars, RFC 7636's minimum.
const TOKEN_BYTES: usize = 32;

/// A random token as unpadded base64url: 43 characters from the unreserved set.
pub(crate) fn random_token() -> erris::Result<String> {
    let mut bytes = [0u8; TOKEN_BYTES];
    getrandom::fill(&mut bytes)?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

/// The S256 code challenge (RFC 7636 §4.2): unpadded `base64url(sha256(verifier))`.
///
/// The hash input is the ASCII verifier string, not the raw bytes it encodes: the provider hashes what it receives.
pub(crate) fn challenge_s256(verifier: &str) -> String {
    let digest = aws_lc_rs::digest::digest(&aws_lc_rs::digest::SHA256, verifier.as_bytes());
    URL_SAFE_NO_PAD.encode(digest.as_ref())
}

/// The values the flow carries from the start redirect to the callback, as one cookie value.
#[derive(Clone, PartialEq, Eq)]
pub struct FlowState {
    /// The `state` the provider echoes back; the callback checks it against the cookie value.
    pub state: String,
    /// The OIDC `nonce`, checked inside the ID token.
    pub nonce: String,
    /// The PKCE verifier; its challenge goes out in the redirect, the verifier in the code exchange.
    pub verifier: String,
    /// Where to send the browser after a successful sign-in; empty when no page asked to return.
    pub return_to: String,
}

// Hand-written: the verifier and the nonce are what make a stolen code useless; no `{:?}` in a log may print them.
impl std::fmt::Debug for FlowState {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("FlowState")
            .field("state", &self.state)
            .field("nonce", &"<redacted>")
            .field("verifier", &"<redacted>")
            .field("return_to", &self.return_to)
            .finish()
    }
}

impl FlowState {
    /// Mints a fresh flow state, with `return_to` carried through.
    pub fn returning_to(return_to: &str) -> erris::Result<Self> {
        Ok(Self {
            state: random_token()?,
            nonce: random_token()?,
            // A fresh PKCE verifier (RFC 7636 §4.1). Only `S256` is implemented: `plain` is for clients
            // without SHA-256.
            verifier: random_token()?,
            return_to: return_to.to_string(),
        })
    }

    /// Encodes to a cookie value: unpadded base64url of the JSON, since a raw `return_to` could hold `;`, `,` or
    /// spaces and split the cookie.
    pub fn encode(&self) -> erris::Result<String> {
        let json = serde_json::to_string(&serde_json::json!({
            "state": self.state,
            "nonce": self.nonce,
            "verifier": self.verifier,
            "return_to": self.return_to,
        }))?;
        Ok(URL_SAFE_NO_PAD.encode(json.as_bytes()))
    }

    /// Decodes a cookie value; anything malformed is `None`, not an error, since the cookie is client state.
    pub fn decode(value: &str) -> Option<Self> {
        let bytes = URL_SAFE_NO_PAD.decode(value).ok()?;
        let json = String::from_utf8(bytes).ok()?;
        let value: serde_json::Value = serde_json::from_str(&json).ok()?;
        let obj = value.as_object()?;
        Some(Self {
            state: string_field(obj, "state")?,
            nonce: string_field(obj, "nonce")?,
            verifier: string_field(obj, "verifier")?,
            return_to: string_field(obj, "return_to")?,
        })
    }
}

/// A string field of a decoded flow-state object; absent or non-string is `None`.
fn string_field(obj: &serde_json::Map<String, serde_json::Value>, name: &str) -> Option<String> {
    obj.get(name).and_then(serde_json::Value::as_str).map(String::from)
}

/// The address the browser is sent to at the start of the flow; the query is percent-encoded by the serializer.
pub fn authorization_url(authorization_endpoint: &str, config: &OidcConfig, flow: &FlowState) -> String {
    let mut serializer = form_urlencoded::Serializer::new(String::new());
    serializer.append_pair("response_type", "code");
    serializer.append_pair("client_id", &config.client_id);
    // Verbatim: the provider compares `redirect_uri` byte for byte with the one at the exchange.
    serializer.append_pair("redirect_uri", &config.redirect_url);
    serializer.append_pair("scope", "openid profile email");
    serializer.append_pair("state", &flow.state);
    serializer.append_pair("nonce", &flow.nonce);
    serializer.append_pair("code_challenge", &challenge_s256(&flow.verifier));
    serializer.append_pair("code_challenge_method", "S256");
    let query = serializer.finish();

    // Some providers' endpoint already carries a query string (`…/authorize?realm=x`).
    let separator = if authorization_endpoint.contains('?') { '&' } else { '?' };
    format!("{authorization_endpoint}{separator}{query}")
}
