//! The sign-in routes: `start`, `callback`, `sign-out`, and the string functions under them.
//!
//! A caller-supplied destination ends up in a redirect address and an HTML page, so those functions are the
//! dangerous part: both routes are browser navigations, every refusal of the callback has one shape, and the
//! session row is minted only after every check has passed.

use crate::State;
use axum::Router;
use axum::body::Body;
use axum::extract::{Query, State as StateExtractor};
use axum::http::header::{self, HeaderMap, HeaderValue};
use axum::http::{HeaderName, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use oidc::FlowState;
use oidc::flow::authorization_url;
use oidc::provider::Exchanged;
use oidc::token::{TokenVerdict, now_seconds};
use std::collections::HashMap;

/// Where a sign-in lands when the caller supplied no usable destination: the web app's landing page.
const DEFAULT_RETURN: &str = "/";

/// Where `start` sends a browser when the provider cannot even be reached: the sign-in screen says so, and
/// its `error=provider` is a different story from a refused login.
const PROVIDER_REFUSAL: &str = "/sign-in?error=provider";

/// The callback's one refusal destination, for every cause: it names which check closed is all an attacker
/// could learn from the difference.
const OIDC_REFUSAL: &str = "/sign-in?error=oidc";

/// The cap on a `return_to` value, in bytes: it lands in a redirect address and an HTML page.
const RETURN_TO_MAX_LEN: usize = 2048;

/// How much of the provider's `error` parameter the log keeps: enough to name the failure, never enough
/// for the value to stand in for a log line of its own.
const PROVIDER_ERROR_MAX_CHARS: usize = 200;

/// The sign-in routes over `state`.
pub(crate) fn router(state: State) -> Router {
    Router::new()
        .route("/v1/auth/start", get(start))
        .route("/v1/auth/callback", get(callback))
        .route("/v1/auth/sign-out", post(sign_out))
        .with_state(state)
}

/// Reduce a caller-supplied destination to a same-origin path, or to [`DEFAULT_RETURN`]. An open-redirect
/// gate, so an allow-list:
///
/// - exactly one leading `/`: a browser reads `//host` as someone else's site, and a value that starts any
///   other way is an absolute address outright;
/// - no backslash: `/\host` re-parses as `//host`;
/// - no control characters, and the length capped: the value lands in a header and in HTML.
///
/// `starts_with`, never indexing: a multi-byte first character would panic at a non-char boundary.
pub(crate) fn safe_return_to(raw: &str) -> &str {
    if raw.is_empty() || raw.len() > RETURN_TO_MAX_LEN {
        return DEFAULT_RETURN;
    }
    if !raw.starts_with('/') || raw.starts_with("//") {
        return DEFAULT_RETURN;
    }
    if raw.contains('\\') || raw.chars().any(|c| c < '\u{20}' || c == '\u{7f}') {
        return DEFAULT_RETURN;
    }
    raw
}

/// Mint the flow state and send the browser to the provider's authorization endpoint.
async fn start(StateExtractor(state): StateExtractor<State>, Query(query): Query<HashMap<String, String>>) -> Response {
    let return_to = safe_return_to(query.get("return_to").map(String::as_str).unwrap_or(""));
    let flow = match FlowState::returning_to(return_to).into_std() {
        Ok(flow) => flow,
        Err(err) => {
            tracing::warn!(error = %err, "oidc start: the flow state could not be minted");
            return redirect(PROVIDER_REFUSAL, None);
        }
    };

    // A dead provider answers the sign-in screen, not a JSON 500 that dead-ends a browser navigation. The
    // fetch is lazy for exactly this reason: boot never touched it.
    let doc = match state.provider.discovery().await.into_std() {
        Ok(doc) => doc,
        Err(err) => {
            tracing::warn!(error = %err, "oidc start: discovery unavailable");
            return redirect(PROVIDER_REFUSAL, None);
        }
    };

    let encoded = match flow.encode().into_std() {
        Ok(encoded) => encoded,
        Err(err) => {
            tracing::warn!(error = %err, "oidc start: the flow state could not be encoded");
            return redirect(PROVIDER_REFUSAL, None);
        }
    };

    // The flow cookie rides the bounce page, never a redirect: proxies and CDNs that strip `Set-Cookie`
    // from a 3xx answer would drop the flow cookie here and fail every sign-in at the callback — with both
    // ends of the flow answering a page, no cookie ever rides on a redirect. The nonce travels with it.
    let flow_cookie = state.cookies.flow(&encoded);
    let location = authorization_url(&doc.authorization_endpoint, state.provider.config(), &flow);
    let mut response = bounce_page(&location);
    append_cookie(&mut response, flow_cookie.as_str());
    response
}

/// The provider's redirect back. The flow cookie's clear is computed before the first refusal, so no branch
/// leaves the flow state behind; the session row is minted last.
async fn callback(
    StateExtractor(state): StateExtractor<State>,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    let clear = state.cookies.clear_flow();

    // Did this browser start this login at all? The cookie carries state, nonce, verifier and destination.
    let flow = match state.cookies.flow_value(&headers).as_deref().and_then(FlowState::decode) {
        Some(flow) => flow,
        None => {
            tracing::warn!("oidc callback: no usable flow cookie");
            return refuse(&clear);
        }
    };

    // The cookie is client state again: re-run the gate `start` ran.
    let return_to = safe_return_to(&flow.return_to);

    let requested_state = query.get("state").map(String::as_str).unwrap_or("");
    if requested_state.is_empty() || requested_state != flow.state {
        tracing::warn!("oidc callback: the state does not match the flow cookie");
        return refuse(&clear);
    }

    // The provider's own failure, most often `access_denied`: there is no code to exchange. The value is
    // attacker-chosen text, so it is logged with Debug — quotes and escapes visible — and capped: raw, a
    // newline inside it would forge a log line after this one.
    if let Some(error) = query.get("error").filter(|error| !error.is_empty()) {
        tracing::warn!(provider_error = ?provider_error_for_log(error), "oidc callback: the provider reported an error");
        return refuse(&clear);
    }

    let code = query.get("code").map(String::as_str).unwrap_or("");
    if code.is_empty() {
        tracing::warn!("oidc callback: no code on a passed login");
        return refuse(&clear);
    }

    let exchanged = match state.provider.exchange_code(code, &flow.verifier).await.into_std() {
        Err(err) => {
            tracing::warn!(error = %err, "oidc callback: the code exchange failed");
            return refuse(&clear);
        }
        Ok(Exchanged::Refused(refused)) => {
            tracing::warn!(%refused, "oidc callback: the provider refused the exchange");
            return refuse(&clear);
        }
        Ok(Exchanged::Tokens(exchanged)) => exchanged,
    };

    // The nonce check is what makes this browser's own token the only one that passes.
    let claims = match state
        .provider
        .verify_id_token_at(&exchanged.id_token, Some(flow.nonce.clone()), now_seconds())
        .await
        .into_std()
    {
        Err(err) => {
            tracing::warn!(error = %err, "oidc callback: the key set could not be read");
            return refuse(&clear);
        }
        Ok(TokenVerdict::Refused(refused)) => {
            tracing::warn!(%refused, "oidc callback: the id token was refused");
            return refuse(&clear);
        }
        Ok(TokenVerdict::Valid(claims)) => claims,
    };

    let profile = match oidc::Profile::from_verified(&claims).into_std() {
        Ok(profile) => profile,
        Err(err) => {
            tracing::warn!(error = %err, "oidc callback: the verified token names no member");
            return refuse(&clear);
        }
    };
    // The configured issuer joins the subject as the account key: it is the value the token's `iss` was
    // verified against, and it is what keeps two providers' matching `sub` values two members (D-010).
    let user =
        match auth::sign_in::sign_in(&state.pool, state.provider.config().issuer.as_str(), &profile).await.into_std() {
            Ok(user) => user,
            Err(err) => {
                tracing::warn!(error = %err, "oidc callback: the sign-in could not be written");
                return refuse(&clear);
            }
        };
    let token = match auth::session::issue(&state.pool, user, state.session_hours).await.into_std() {
        Ok(token) => token,
        Err(err) => {
            tracing::warn!(error = %err, "oidc callback: the session could not be minted");
            return refuse(&clear);
        }
    };

    // The bounce page, not a 302: the new session cookie must not ride a redirect a proxy could strip
    // the `Set-Cookie` from — see [`bounce_page`].
    let mut response = bounce_page(return_to);
    append_cookie(&mut response, &state.cookies.session(token.as_str(), state.session_hours));
    append_cookie(&mut response, &clear);
    response
}

/// Revoke the session the cookie carries and clear the cookie. A row the store could not delete expires on
/// its own; the browser's half is done either way, so sign-out answers done. The CSRF gate comes first:
/// signing out is state-changing, and no other site gets to end this browser's session.
async fn sign_out(StateExtractor(state): StateExtractor<State>, headers: HeaderMap) -> Response {
    if cross_site_sign_out(&headers, &state.public_url) {
        tracing::warn!("sign-out: refused as a cross-site request");
        return StatusCode::FORBIDDEN.into_response();
    }
    if let Some(token) = state.cookies.session_value(&headers) {
        let revoked = auth::session::revoke(&state.pool, &token).await.into_std();
        if let Err(err) = revoked {
            tracing::warn!(error = %err, "sign-out: the session could not be revoked");
        }
    }
    let mut response = StatusCode::NO_CONTENT.into_response();
    append_cookie(&mut response, &state.cookies.clear_session());
    response
}

/// `Sec-Fetch-Site` is the browser's own word on where the request came from; the `http` crate has no
/// constant for it.
const SEC_FETCH_SITE: HeaderName = HeaderName::from_static("sec-fetch-site");

/// Does this request say it came from another site? `cross-site` in `Sec-Fetch-Site` says so; an `Origin`
/// that is not the install's public origin — an `Origin` not readable as text included — says so too.
/// What is not stated refuses nothing: the gate honors what a browser states and does not invent a
/// refusal a headerless tool's sign-out would flash at an already-signed-out person.
fn cross_site_sign_out(headers: &HeaderMap, public_url: &str) -> bool {
    let fetch = headers.get(SEC_FETCH_SITE);
    if fetch.is_some_and(|value| value.as_bytes().eq_ignore_ascii_case(b"cross-site")) {
        return true;
    }
    match headers.get(header::ORIGIN) {
        Some(value) => {
            match value.to_str() {
                Ok(origin) => !origin.eq_ignore_ascii_case(public_url),
                Err(_err) => true,
            }
        }
        None => false,
    }
}

/// Every callback refusal: one destination, the flow cookie cleared, the reason only in the log — never a
/// code, token, verifier or cookie value.
fn refuse(clear: &str) -> Response {
    redirect(OIDC_REFUSAL, Some(clear))
}

/// The part of the provider's `error` the log keeps: its first [`PROVIDER_ERROR_MAX_CHARS`] characters.
/// The caller logs it with Debug, so quotes and newlines come out escaped and visible — the raw value is
/// attacker-chosen text, and unbounded or raw, it writes log lines of its own.
pub(crate) fn provider_error_for_log(error: &str) -> String {
    error.chars().take(PROVIDER_ERROR_MAX_CHARS).collect()
}

/// The 200 bounce page both ends of the flow answer with — `start` on its way to the provider, the
/// callback on its way to `return_to`. No cookie ever rides a redirect: a proxy or CDN that strips
/// `Set-Cookie` from a 3xx answer cannot lose the flow state or the session. `no-store` keeps the page
/// (and the addresses it carries) out of caches; `no-referrer` because the callback URL holds the code
/// and the state and the authorization URL holds the challenge — neither belongs in a request to the
/// next site.
fn bounce_page(target: &str) -> Response {
    let mut response = (
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, HeaderValue::from_static("text/html; charset=utf-8")),
            (header::CACHE_CONTROL, HeaderValue::from_static("no-store")),
            (header::REFERRER_POLICY, HeaderValue::from_static("no-referrer")),
        ],
    )
        .into_response();
    *response.body_mut() = Body::from(bounce_html(target));
    response
}

/// A `302` to `location`, with one optional `Set-Cookie`. Only refusals ride it: they carry no cookie
/// that must survive, and the sign-in screen is a plain navigation target.
fn redirect(location: &str, set_cookie: Option<&str>) -> Response {
    let mut response = (StatusCode::FOUND, [(header::LOCATION, location)]).into_response();
    if let Some(cookie) = set_cookie {
        append_cookie(&mut response, cookie);
    }
    response
}

/// One `Set-Cookie` header. The values are built from constants and base64url tokens, so a refused
/// `HeaderValue` can only be a bug; the warning names it and dropping the header fails the sign-in
/// visibly rather than poisoning it.
fn append_cookie(response: &mut Response, cookie: &str) {
    let value = HeaderValue::from_str(cookie);
    match value {
        Ok(value) => {
            response.headers_mut().append(header::SET_COOKIE, value);
        }
        // The name only: a value the header refused could still be a live session token, and no log line
        // prints one.
        Err(err) => {
            let refused_name = cookie.split('=').next();
            tracing::warn!(cookie_name = ?refused_name, error = ?err, "a Set-Cookie value was refused, the sign-in fails visibly");
        }
    }
}

/// Escape a value for a double-quoted HTML attribute; one pass, so a produced entity's `&` is never
/// re-escaped.
fn escape_attr(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#x27;"),
            _ => out.push(c),
        }
    }
    out
}

/// The body of the 200 page both ends of the flow answer with — `start` on its way to the provider, the
/// successful callback on its way back; see [`callback`] for why they are pages. The script reads the target
/// from the DOM — the one place the value is embedded — and the meta refresh carries the same target for a
/// browser without scripts; the link is not in `<noscript>`, which
/// with scripts on is text, not an element `getElementById` can find.
pub(crate) fn bounce_html(target: &str) -> String {
    let target = escape_attr(target);
    format!(
        concat!(
            "<!doctype html><html><head><meta charset=\"utf-8\">\n",
            "<title>Signing in…</title>\n",
            "<meta http-equiv=\"refresh\" content=\"0; url={}\">\n",
            "</head>\n<body>\n",
            "<a id=\"go\" href=\"{}\">Continue</a>\n",
            "<script>location.replace(document.getElementById('go').href)</script>\n",
            "Signing in…</body></html>"
        ),
        target, target
    )
}
