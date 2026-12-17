//! The cookie names and the `Set-Cookie` values, decided once from the public URL.
//!
//! On https the cookies carry the `__Host-` prefix and `Secure`: a sibling host can neither plant nor shadow
//! them, and the prefix demands `Secure`. On plain http a `Secure` cookie never comes back, so they stay
//! unprefixed and unsecured — the development case, never the documented production one.

use axum::http::{HeaderMap, header};

/// The session cookie's name on plain http.
const SESSION_COOKIE: &str = "titus_session";
/// The session cookie's name on an https install.
const HOST_SESSION_COOKIE: &str = "__Host-titus_session";
/// The flow-state cookie's names, by the same rule as the session cookie's.
const FLOW_COOKIE: &str = "titus_oidc_flow";
const HOST_FLOW_COOKIE: &str = "__Host-titus_oidc_flow";

/// A started flow's lifetime, in seconds: it expires rather than survive into the next sign-in attempt.
const FLOW_MAX_AGE_SECS: u32 = 600;

/// The two cookie names and their flags, from [`Cookies::for_public_url`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Cookies {
    secure: bool,
}

impl Cookies {
    /// The cookies of the install served at `public_url`: `Secure` and `__Host-` on https, plain on http.
    pub fn for_public_url(public_url: &str) -> Self {
        // Compared case-insensitively against the lower-cased head: the scheme is case-insensitive, and a
        // short URL must simply not be secure.
        let head = public_url.trim().get(..8).map(str::to_ascii_lowercase);
        let secure = head.is_some_and(|head| head == "https://");
        Self { secure }
    }

    /// The session cookie's name.
    pub fn session_name(&self) -> &'static str {
        if self.secure { HOST_SESSION_COOKIE } else { SESSION_COOKIE }
    }

    /// The flow-state cookie's name.
    pub fn flow_name(&self) -> &'static str {
        if self.secure { HOST_FLOW_COOKIE } else { FLOW_COOKIE }
    }

    /// The `Set-Cookie` for a minted session, living `hours` — the same hours its row was given.
    pub fn session(&self, token: &str, hours: u32) -> String {
        // Saturating, never wrapping: the config bounds the hours, the cookie outlives nobody by surprise.
        let max_age = u64::from(hours).saturating_mul(3600);
        self.set(self.session_name(), token, &format!("Max-Age={max_age}"))
    }

    /// The `Set-Cookie` for a started flow; its value is the encoded [`oidc::FlowState`].
    pub fn flow(&self, value: &str) -> String {
        self.set(self.flow_name(), value, &format!("Max-Age={FLOW_MAX_AGE_SECS}"))
    }

    /// The `Set-Cookie` that clears the session cookie — the setting one's flags whole, so it clears under
    /// the same scope it was set with.
    pub fn clear_session(&self) -> String {
        self.set(self.session_name(), "", "Max-Age=0")
    }

    /// The `Set-Cookie` that clears the flow cookie.
    pub fn clear_flow(&self) -> String {
        self.set(self.flow_name(), "", "Max-Age=0")
    }

    /// The shared shape: both cookies are host-wide, unreadable by script, and sent on top-level navigation
    /// — the sign-in is a browser navigation, and `Strict` would drop it coming from the provider.
    fn set(&self, name: &str, value: &str, last: &str) -> String {
        let mut cookie = format!("{name}={value}; Path=/; HttpOnly; SameSite=Lax; {last}");
        if self.secure {
            cookie.push_str("; Secure");
        }
        cookie
    }

    /// The session cookie's value on this request, `None` when it carries none.
    pub fn session_value(&self, headers: &HeaderMap) -> Option<String> {
        cookie_value(headers, self.session_name())
    }

    /// The flow cookie's value on this request, `None` when it carries none.
    pub fn flow_value(&self, headers: &HeaderMap) -> Option<String> {
        cookie_value(headers, self.flow_name())
    }
}

/// The value of the cookie `name` out of the request's `Cookie` headers, if any. axum carries no cookie
/// parser, and splitting on `;` and `=` is the whole of what a cookie jar sends back.
///
/// Every `Cookie` header counts — several headers together are the one jar — and each pair is read from
/// bytes: a pair that is not valid UTF-8 skips itself while the search moves on, so a foreign cookie
/// carrying a non-ASCII byte can neither take its header down nor hide the cookie that rides beside it.
pub(crate) fn cookie_value(headers: &HeaderMap, name: &str) -> Option<String> {
    headers.get_all(header::COOKIE).iter().flat_map(|header| header.as_bytes().split(|byte| *byte == b';')).find_map(
        |pair| {
            // `splitn`, not `split_once`: the pair's first `=` divides, everything after it is the value.
            let mut parts = pair.splitn(2, |byte| *byte == b'=');
            let key = parts.next()?.trim_ascii();
            let value = parts.next()?.trim_ascii();
            if key != name.as_bytes() {
                return None;
            }
            std::str::from_utf8(value).ok().map(str::to_string)
        },
    )
}
