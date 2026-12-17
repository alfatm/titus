//! The OIDC provider as a runtime object: the configuration, one shared HTTP client, and the discovery document and
//! key set behind the TTL cache. The code exchange is here; what a verified sign-in writes to an account lives in
//! the lane above.
//!
//! A provider that cannot be reached, or answers something unusable, is a failure: a report whose cause is the
//! transport's or the parser's own error. A token the provider issued but the check refuses is not: it is the
//! [`TokenVerdict`] the verification hands back.
//!
//! The HTTP client is built here, never with `Client::new()`: connect and whole-request timeouts on every call the
//! server makes — the discovery document, the key set and the token exchange — and no redirects followed. These
//! requests ride the sign-in path, so nothing may hang, and an endpoint answering 3xx is a refusal, not a hop into
//! wherever the answer points.

use super::cache::{TtlCache, TtlCacheParts};
use super::discovery::Discovery;
use super::jwks::{JWKS_TTL_SECS, JwksSet};
use super::token::{Expected, IdTokenError, TokenVerdict, now_seconds, verify_id_token_at};
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use erris::prelude::*;
use parking_lot::Mutex;
use std::collections::HashMap;
use std::sync::Arc;

/// How long a fetched discovery document stays trusted; the same window as the key set's.
pub const DISCOVERY_TTL_SECS: u64 = 15 * 60;

/// How long connecting to the provider may take; these requests ride the sign-in path, so nothing may hang.
const CONNECT_TIMEOUT_SECS: u64 = 5;

/// The most of one provider answer that is read. Real ones are a few KiB; the cap bounds a misbehaving endpoint.
pub const MAX_PROVIDER_BODY_BYTES: usize = 1024 * 1024;

/// The whole-request deadline, body included: enough for a distant provider, tight enough to free a wedged login.
const REQUEST_TIMEOUT_SECS: u64 = 10;

/// Builds the HTTP client every provider fetch and the token exchange run through: the timeouts above, and
/// [`reqwest::redirect::Policy::none()`] — the issuer, the token endpoint and the key set are the operator's words,
/// and a redirect from any of them names an address the operator never did.
fn build_client() -> erris::Result<reqwest::Client> {
    let builder = reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(CONNECT_TIMEOUT_SECS))
        .timeout(std::time::Duration::from_secs(REQUEST_TIMEOUT_SECS))
        .redirect(reqwest::redirect::Policy::none());
    let client = builder.build()?;
    Ok(client)
}

/// The OIDC settings, filled from the install's configuration by whoever builds the [`Provider`]; this crate reads
/// no environment.
///
/// `PartialEq` lets a reload keep the running provider (its caches and remembered auth style) when the
/// configuration came out unchanged.
#[derive(Clone, PartialEq, Eq)]
pub struct OidcConfig {
    pub issuer: String,
    pub client_id: String,
    pub client_secret: Option<String>,
    pub redirect_url: String,
    /// How a confidential client sends its secret, over whatever the discovery document offers. `None`: the
    /// discovery decides, and a probe when it names no method.
    pub token_endpoint_auth_method: Option<ClientAuth>,
}

// Hand-written: the client secret is a credential that no `{:?}` in a log may print.
impl std::fmt::Debug for OidcConfig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("OidcConfig")
            .field("issuer", &self.issuer)
            .field("client_id", &self.client_id)
            .field("client_secret", &self.client_secret.as_ref().map(|_| "<redacted>"))
            .field("redirect_url", &self.redirect_url)
            .field("token_endpoint_auth_method", &self.token_endpoint_auth_method)
            .finish()
    }
}

/// How a confidential client carries its secret to the token endpoint, spelled as the registry of OAuth client
/// authentication methods spells it (`token_endpoint_auth_method`, RFC 7591 §2).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ClientAuth {
    /// `client_secret_basic`: the secret in the `Authorization: Basic` header; the form carries no credentials.
    Basic,
    /// `client_secret_post`: `client_id` and `client_secret` as form fields; no header.
    Post,
}

impl ClientAuth {
    /// Every method this client speaks.
    pub const ALL: [Self; 2] = [Self::Basic, Self::Post];

    /// The registry spelling.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Basic => "client_secret_basic",
            Self::Post => "client_secret_post",
        }
    }

    /// The method a registry spelling names, surrounding blanks aside; `None` for one this client does not speak.
    pub fn parse(raw: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|method| method.as_str() == raw.trim())
    }
}

/// The provider: configuration plus the live handles to it.
#[derive(Clone)]
pub struct Provider {
    config: OidcConfig,
    client: reqwest::Client,
    discovery_url: String,
    discovery: TtlCache<Discovery>,
    jwks: TtlCache<JwksSet>,
    /// The method a probe found to produce a 2xx; `None` until then, and never set while the configuration or the
    /// discovery names the method. Shared by every clone, so later logins do not re-probe.
    probed_auth: Arc<Mutex<Option<ClientAuth>>>,
}

/// What the token endpoint handed back that the sign-in reads: the ID token alone. An access token, when sent, is
/// not kept: nothing here calls the provider on the member's behalf.
#[derive(Clone)]
pub struct TokenExchange {
    pub id_token: String,
}

// Hand-written: the ID token is a live credential that no `{:?}` in a log may print.
impl std::fmt::Debug for TokenExchange {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TokenExchange").field("id_token", &"<redacted>").finish()
    }
}

/// What the token endpoint answered the code with, when its answer could be read.
#[derive(Debug)]
#[must_use]
pub enum Exchanged {
    /// The tokens.
    Tokens(TokenExchange),
    /// The provider refused the exchange with an error object (RFC 6749 §5.2).
    Refused(ProviderRefusal),
}

/// The provider's error object (RFC 6749 §5.2), its `error` and `error_description` verbatim: never a token or the
/// raw response body.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{}", self.words())]
pub struct ProviderRefusal {
    pub error: String,
    pub error_description: Option<String>,
}

impl ProviderRefusal {
    /// RFC 6749 §5.2 `invalid_grant`: the code is stale, replayed or not this client's — the browser's doing, not the
    /// operator's.
    pub fn is_invalid_grant(&self) -> bool {
        self.error == "invalid_grant"
    }

    /// The words behind the `#[error]`: the `error_description` in parentheses after the code, only when the
    /// provider sent one. A helper because one format string cannot hold the two shapes.
    fn words(&self) -> String {
        match &self.error_description {
            Some(description) => format!("token exchange refused: {} ({description})", self.error),
            None => format!("token exchange refused: {}", self.error),
        }
    }
}

/// Why the code exchange failed, when the provider answered with something unusable. No variant carries a token or
/// the raw response body. A provider that could not be reached is the transport's error alone.
#[derive(Debug, thiserror::Error)]
pub enum ExchangeError {
    /// The response was not a JSON object; why rides beneath it in the report.
    #[error("token exchange: the response is not a JSON object")]
    NotJson,
    /// The response carried no usable `id_token`.
    #[error("token exchange: the response carries no id_token")]
    MissingIdToken,
    /// The discovery document lists the token endpoint's client authentication methods and names none this client
    /// speaks; the secret is not sent. The provider's list rides along.
    #[error(
        "token exchange: the provider's token_endpoint_auth_methods_supported ({}) names neither \
         client_secret_basic nor client_secret_post; set token_endpoint_auth_method to override it",
        _0.join(", ")
    )]
    NoCommonClientAuth(Vec<String>),
}

impl Provider {
    /// Builds a provider fetching discovery from `{issuer}/.well-known/openid-configuration`.
    pub fn configure(config: OidcConfig) -> erris::Result<Self> {
        let discovery_url = format!("{}/.well-known/openid-configuration", config.issuer);
        Self::with_discovery_url(config, discovery_url).track()
    }

    /// Builds a provider fetching discovery from an explicit URL (tests use a local server); the document's
    /// `issuer` is still checked against the configured one.
    pub fn with_discovery_url(config: OidcConfig, discovery_url: String) -> erris::Result<Self> {
        Ok(Self {
            config,
            client: build_client()?,
            discovery_url,
            discovery: TtlCache::from(TtlCacheParts { name: "discovery", ttl_secs: DISCOVERY_TTL_SECS }),
            jwks: TtlCache::from(TtlCacheParts { name: "JWKS", ttl_secs: JWKS_TTL_SECS }),
            probed_auth: Arc::new(Mutex::new(None)),
        })
    }

    /// The configuration this provider was built from.
    pub fn config(&self) -> &OidcConfig {
        &self.config
    }

    /// The discovery document, lazily fetched from the cache.
    pub async fn discovery(&self) -> erris::Result<Arc<Discovery>> {
        self.discovery_at(now_seconds()).await.track()
    }

    /// Verifies a raw ID token against the provider at `now`, in unix seconds: the caller's clock, so fixtures whose
    /// `iat`/`exp` are fixed can name theirs. A refused token is the verdict; the error is only a provider whose
    /// discovery or key set cannot be had, fresh or cached.
    pub async fn verify_id_token_at(&self, raw: &str, nonce: Option<String>, now: u64) -> erris::Result<TokenVerdict> {
        let doc = self.discovery_at(now).await?;
        let expected = Expected { issuer: self.config.issuer.clone(), client_id: self.config.client_id.clone(), nonce };
        let set = self.jwks_at(&doc.jwks_uri, now).await?;
        let verdict = verify_id_token_at(&set, &expected, raw, now);
        // Only an unknown `kid` earns a (throttled) re-fetch: the provider may have rotated keys.
        if !matches!(verdict, TokenVerdict::Refused(IdTokenError::UnknownKid)) {
            return Ok(verdict);
        }
        let set = self.jwks_refresh(&doc.jwks_uri, now).await?;
        Ok(verify_id_token_at(&set, &expected, raw, now))
    }

    /// Exchanges an authorization code for tokens (OIDC Core §4.1.2). `redirect_uri` goes out exactly as configured:
    /// the provider compares it byte for byte.
    ///
    /// Client authentication (D-045): with a secret, the method is the configured one, else the one the discovery's
    /// `token_endpoint_auth_methods_supported` names when it names one of ours, else a probe. A public client sends
    /// only `client_id` in the body.
    pub async fn exchange_code(&self, code: &str, code_verifier: &str) -> erris::Result<Exchanged> {
        let doc = self.discovery().await?;

        let mut form = HashMap::new();
        form.insert("grant_type".to_string(), "authorization_code".to_string());
        form.insert("code".to_string(), code.to_string());
        form.insert("redirect_uri".to_string(), self.config.redirect_url.clone());
        form.insert("code_verifier".to_string(), code_verifier.to_string());

        let body = match &self.config.client_secret {
            Some(secret) => {
                let named = self.named_auth(doc.token_endpoint_auth_methods.as_deref())?;
                self.exchange_confidential(&doc.token_endpoint, &form, secret, named).await?
            }
            None => {
                let mut body_form = form;
                body_form.insert("client_id".to_string(), self.config.client_id.clone());
                self.exchange_attempt(&doc.token_endpoint, &body_form, None).await?.1
            }
        };

        parse_token_response(&body).track()
    }

    /// The method the configuration names, else the one the discovery's list names when it names exactly one of
    /// ours. `None` — the probe — when neither says, or when the list holds both: it says what the server supports,
    /// not which one this client was registered with. A list naming neither method is refused rather than probed:
    /// the provider has said both would fail.
    fn named_auth(&self, offered: Option<&[String]>) -> erris::Result<Option<ClientAuth>> {
        if let Some(configured) = self.config.token_endpoint_auth_method {
            return Ok(Some(configured));
        }
        let Some(offered) = offered else {
            return Ok(None);
        };
        let spoken: Vec<ClientAuth> =
            ClientAuth::ALL.into_iter().filter(|method| offered.iter().any(|name| name == method.as_str())).collect();
        match spoken.as_slice() {
            [] => Err(Report::from_error(ExchangeError::NoCommonClientAuth(offered.to_vec()))),
            [only] => Ok(Some(*only)),
            _ => Ok(None),
        }
    }

    /// The confidential-client exchange: the named method alone, else the method a probe found, else the probe —
    /// Basic, and the form once if Basic drew a refusal of the client's authentication ([`client_auth_refused`]).
    /// Any other answer — a refused grant, a 5xx — says nothing about the method and is returned as it came.
    async fn exchange_confidential(
        &self,
        url: &str,
        form: &HashMap<String, String>,
        secret: &str,
        named: Option<ClientAuth>,
    ) -> erris::Result<String> {
        let known = named.or_else(|| self.read_probed_auth());
        if let Some(method) = known {
            return Ok(self.exchange_with(url, form, secret, method).await?.1);
        }
        let (status, body) = self.exchange_with(url, form, secret, ClientAuth::Basic).await?;
        if status.is_success() {
            self.remember_probed_auth(ClientAuth::Basic);
            return Ok(body);
        }
        if !client_auth_refused(status, &body) {
            return Ok(body);
        }
        let (status, body) = self.exchange_with(url, form, secret, ClientAuth::Post).await?;
        if status.is_success() {
            self.remember_probed_auth(ClientAuth::Post);
        }
        Ok(body)
    }

    /// One confidential attempt carrying the secret by `method`.
    async fn exchange_with(
        &self,
        url: &str,
        form: &HashMap<String, String>,
        secret: &str,
        method: ClientAuth,
    ) -> erris::Result<(reqwest::StatusCode, String)> {
        match method {
            ClientAuth::Basic => {
                self.exchange_attempt(url, form, Some(basic_credentials(&self.config.client_id, secret))).await.track()
            }
            ClientAuth::Post => self.exchange_attempt(url, &self.credentials_in(form, secret), None).await.track(),
        }
    }

    /// The grant fields plus `client_id` and `client_secret`.
    fn credentials_in(&self, form: &HashMap<String, String>, secret: &str) -> HashMap<String, String> {
        let mut with_credentials = form.clone();
        with_credentials.insert("client_id".to_string(), self.config.client_id.clone());
        with_credentials.insert("client_secret".to_string(), secret.to_string());
        with_credentials
    }

    /// The method a probe found, or `None` before its first 2xx. The guard is dropped here, before any `.await`,
    /// since it is not `Send`.
    fn read_probed_auth(&self) -> Option<ClientAuth> {
        let guard = self.probed_auth.lock();
        *guard
    }

    /// Remembers the method that just produced a 2xx under the probe.
    fn remember_probed_auth(&self, method: ClientAuth) {
        *self.probed_auth.lock() = Some(method);
    }

    /// One POST to the token endpoint; `basic` is the pre-encoded `Authorization` value, if any.
    async fn exchange_attempt(
        &self,
        url: &str,
        form: &HashMap<String, String>,
        basic: Option<String>,
    ) -> erris::Result<(reqwest::StatusCode, String)> {
        let mut request = self.client.post(url);
        if let Some(basic) = basic {
            request = request.header(reqwest::header::AUTHORIZATION, basic);
        }
        let response = request.form(form).send().await?;
        let status = response.status();
        let body = read_capped(response).await?;
        Ok((status, body))
    }

    async fn discovery_at(&self, now: u64) -> erris::Result<Arc<Discovery>> {
        let client = self.client.clone();
        let url = self.discovery_url.clone();
        let expected = self.config.issuer.clone();
        let fetched_over_tls = url.starts_with("https://");
        self.discovery
            .get(
                now,
                async move || fetch_body(&client, &url).await.track(),
                move |json| Discovery::from_json(json, &expected, fetched_over_tls),
            )
            .await
            .track()
    }

    async fn jwks_at(&self, jwks_uri: &str, now: u64) -> erris::Result<Arc<JwksSet>> {
        let client = self.client.clone();
        let url = jwks_uri.to_string();
        self.jwks.get(now, async move || fetch_body(&client, &url).await, JwksSet::from_json).await.track()
    }

    /// The unknown-`kid` path: re-fetches the key set, throttled by the cache.
    async fn jwks_refresh(&self, jwks_uri: &str, now: u64) -> erris::Result<Arc<JwksSet>> {
        let client = self.client.clone();
        let url = jwks_uri.to_string();
        self.jwks.refresh(now, async move || fetch_body(&client, &url).await, JwksSet::from_json).await.track()
    }
}

/// One GET for discovery or JWKS, body capped at [`MAX_PROVIDER_BODY_BYTES`]; a non-2xx status is an error.
async fn fetch_body(client: &reqwest::Client, url: &str) -> erris::Result<String> {
    let response = client.get(url).send().await.and_then(reqwest::Response::error_for_status)?;
    read_capped(response).await.track()
}

/// A provider answer read whole, counted as it streams so even an undeclared length stops at
/// [`MAX_PROVIDER_BODY_BYTES`]: these reads run on the unauthenticated sign-in path.
async fn read_capped(mut response: reqwest::Response) -> erris::Result<String> {
    let mut body = Vec::new();
    let mut next = response.chunk().await?;
    while let Some(chunk) = next {
        if body.len().saturating_add(chunk.len()) > MAX_PROVIDER_BODY_BYTES {
            return Err(erris::report!("the provider's answer is larger than {MAX_PROVIDER_BODY_BYTES} bytes"));
        }
        body.extend_from_slice(&chunk);
        next = response.chunk().await?;
    }
    // Checked as a borrowed `str`: its `Utf8Error` holds a position only, where `String::from_utf8`'s error would own
    // the whole body, tokens included. The copy is bounded by the cap above.
    let text = std::str::from_utf8(&body).wrap_report("the provider's answer is not UTF-8")?;
    Ok(text.to_owned())
}

/// Whether the token endpoint refused the client's authentication rather than the grant: a `401`, or an
/// `invalid_client` error object (RFC 6749 §5.2), which providers send with `400` as often as with `401`.
pub(super) fn client_auth_refused(status: reqwest::StatusCode, body: &str) -> bool {
    if status == reqwest::StatusCode::UNAUTHORIZED {
        return true;
    }
    // A probe of the body's shape, no failure: a body that is not JSON carries no `invalid_client` object.
    let value: Option<serde_json::Value> = serde_json::from_str(body).ok();
    status.is_client_error()
        && value.as_ref().and_then(|value| value.get("error")).and_then(serde_json::Value::as_str)
            == Some("invalid_client")
}

/// The `Authorization: Basic …` value (RFC 6749 §2.3.1): each half form-urlencoded before the base64, or a secret
/// with `+`, `/`, `=` or a space reads as a wrong one.
pub(super) fn basic_credentials(client_id: &str, client_secret: &str) -> String {
    let user = form_urlencoded::byte_serialize(client_id.as_bytes()).collect::<Vec<_>>().concat();
    let pass = form_urlencoded::byte_serialize(client_secret.as_bytes()).collect::<Vec<_>>().concat();
    format!("Basic {}", BASE64_STANDARD.encode(format!("{user}:{pass}")))
}

/// Parses the token endpoint's answer: an error object is [`Exchanged::Refused`]; otherwise a non-empty `id_token` is
/// required and anything else is ignored.
pub(super) fn parse_token_response(body: &str) -> erris::Result<Exchanged> {
    let value: serde_json::Value = serde_json::from_str(body).ok_or_report_with(|| ExchangeError::NotJson)?;
    let obj = value
        .as_object()
        .ok_or_report("the top-level value is not an object")
        .wrap_report_with(|| ExchangeError::NotJson)?;

    if let Some(error) = obj.get("error").and_then(serde_json::Value::as_str) {
        let refused = ProviderRefusal {
            error: error.to_string(),
            error_description: obj.get("error_description").and_then(serde_json::Value::as_str).map(String::from),
        };
        return Ok(Exchanged::Refused(refused));
    }

    let id_token = obj
        .get("id_token")
        .and_then(serde_json::Value::as_str)
        .filter(|token| !token.trim().is_empty())
        .ok_or(ExchangeError::MissingIdToken)?
        .to_string();

    Ok(Exchanged::Tokens(TokenExchange { id_token }))
}
