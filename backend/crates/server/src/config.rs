//! The process's one environment read: every variable of the table in `docs/CONFIGURATION.md`, parsed by
//! `envstruct` under the `TITUS_` prefix. Nothing else calls into `std::env`; everything downstream takes a
//! [`Config`] value.
//!
//! A set-but-blank required variable is refused, not read as a value: blank is an unset required variable.
//! The OIDC part of the configuration is [`oidc::OidcConfig`] on purpose — its hand-written `Debug` is what
//! keeps the client secret out of every `{:?}` of a `Config`, log lines included.

use db::DatabaseConfig;
use envstruct::{EnvParseNested, EnvParsePrimitive, EnvStruct, EnvVars};
use erris::prelude::*;
use std::path::PathBuf;

/// The address `run` binds to unless `TITUS_LISTEN` says otherwise.
pub const DEFAULT_LISTEN: &str = "127.0.0.1:5300";
/// The migrations directory relative to the working directory.
pub const DEFAULT_MIGRATIONS_DIR: &str = "migrations";
/// How long a session lives unless `TITUS_SESSION_HOURS` says otherwise: 14 days, in the variable's own
/// spelling for the parse.
pub const DEFAULT_SESSION_HOURS: &str = "336";
/// The accepted span of `TITUS_SESSION_HOURS`, in hours: one hour to a year.
pub const SESSION_HOURS_RANGE: std::ops::RangeInclusive<u32> = 1..=8760;

/// What one boot refuses: a value of the table present but meaningless.
#[derive(Debug, thiserror::Error)]
pub enum Error {
    /// `TITUS_DATABASE_URL` set to blanks.
    #[error("`TITUS_DATABASE_URL` is set but blank: unset it, or give it the database URL")]
    BlankDatabaseUrl,
    /// `TITUS_LOG_FORMAT` is neither `text` nor `json`.
    #[error("`TITUS_LOG_FORMAT` must be `text` or `json`, got {value:?}")]
    BadLogFormat { value: String },
    /// `TITUS_PUBLIC_URL` set to blanks.
    #[error("`TITUS_PUBLIC_URL` is set but blank: unset it, or give it the URL members reach this install at")]
    BlankPublicUrl,
    /// `TITUS_PUBLIC_URL` is not a bare `http(s)` origin.
    #[error(
        "`TITUS_PUBLIC_URL` must be an `http://` or `https://` origin with no path, query or fragment, \
         got {value:?} (example: `https://titus.example.com`)"
    )]
    BadPublicUrl { value: String },
    /// `TITUS_OIDC_ISSUER` set to blanks.
    #[error("`TITUS_OIDC_ISSUER` is set but blank: unset it, or give it the provider's issuer URL")]
    BlankOidcIssuer,
    /// `TITUS_OIDC_CLIENT_ID` set to blanks.
    #[error("`TITUS_OIDC_CLIENT_ID` is set but blank: unset it, or give it the client id registered at the provider")]
    BlankOidcClientId,
    /// `TITUS_OIDC_TOKEN_ENDPOINT_AUTH_METHOD` is neither `client_secret_basic` nor `client_secret_post`.
    #[error(
        "`TITUS_OIDC_TOKEN_ENDPOINT_AUTH_METHOD` must be `client_secret_basic` or `client_secret_post`, \
         got {value:?}"
    )]
    BadTokenEndpointAuthMethod { value: String },
    /// `TITUS_SESSION_HOURS` is outside [`SESSION_HOURS_RANGE`].
    #[error(
        "`TITUS_SESSION_HOURS` must be between {min} and {max} hours, got {hours}",
        min = SESSION_HOURS_RANGE.start(),
        max = SESSION_HOURS_RANGE.end()
    )]
    BadSessionHours { hours: u32 },
}

/// The log line shape: `text` for a person at a terminal, `json` for a log collector.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LogFormat {
    Text,
    Json,
}

/// Everything the process reads, built once per invocation and threaded on.
#[derive(Debug, Clone)]
pub struct Config {
    /// Address:port the HTTP server binds to.
    pub listen: String,
    /// The Postgres pool settings.
    pub database: DatabaseConfig,
    /// Directory holding the forward-only `*.sql` migrations.
    pub migrations_dir: PathBuf,
    /// The log line shape.
    pub log_format: LogFormat,
    /// The origin members reach this install at, no trailing slash: the cookies' scope and the sign-in
    /// redirect's address are read off it.
    pub public_url: String,
    /// The one OIDC provider, in the shape the provider client takes; its `Debug` redacts the secret.
    pub oidc: oidc::OidcConfig,
    /// How long a minted session lives, in hours.
    pub session_hours: u32,
}

/// The `TITUS_*` shape; a field without a default is required.
#[derive(Debug, Clone, EnvStruct)]
struct Env {
    /// Address:port the server binds to.
    #[env(default = DEFAULT_LISTEN)]
    listen: String,
    /// Postgres DSN; there is no running without a database, so no default.
    database_url: String,
    /// Open connections at most in the pool.
    #[env(default = "10")]
    database_max_connections: u32,
    /// Directory of the migration files.
    #[env(default = DEFAULT_MIGRATIONS_DIR)]
    migrations_dir: PathBuf,
    /// `text` or `json`; checked by [`Config::resolve`], not by the parse.
    #[env(default = "text")]
    log_format: String,
    /// The origin members reach this install at; no default — guessing where an install lives is guessing
    /// where its cookies and redirects go.
    public_url: String,
    /// The provider's issuer URL.
    oidc_issuer: String,
    /// The client id registered at the provider.
    oidc_client_id: String,
    /// The client secret; blank means the client is public (no secret).
    oidc_client_secret: Option<String>,
    /// How the secret goes to the token endpoint; absent means the provider's discovery decides.
    oidc_token_endpoint_auth_method: Option<String>,
    /// Session lifetime in hours; bounds checked by [`Config::resolve`], not by the parse.
    #[env(default = DEFAULT_SESSION_HOURS)]
    session_hours: u32,
}

impl Config {
    /// Read the process environment once.
    pub fn from_env() -> erris::Result<Self> {
        Self::from_vars(&EnvVars::process())
    }

    /// [`Self::from_env`] over a fixed set of variables, so tests stay off `std::env::set_var` (unsafe since Rust
    /// 2024). Variables outside the set are not read.
    pub(crate) fn from_vars(vars: &EnvVars) -> erris::Result<Self> {
        let env = Env::parse_from_env_vars(vars, "TITUS", None)?;
        Self::resolve(env).track()
    }

    fn resolve(env: Env) -> erris::Result<Self> {
        if env.database_url.trim().is_empty() {
            return Err(Error::BlankDatabaseUrl.into());
        }
        let log_format = match env.log_format.as_str() {
            "text" => LogFormat::Text,
            "json" => LogFormat::Json,
            other => return Err(Error::BadLogFormat { value: other.to_string() }.into()),
        };
        if env.public_url.trim().is_empty() {
            return Err(Error::BlankPublicUrl.into());
        }
        let Some(public_url) = resolve_public_url(&env.public_url) else {
            return Err(Error::BadPublicUrl { value: env.public_url }.into());
        };
        let public_url = public_url.to_string();
        if env.oidc_issuer.trim().is_empty() {
            return Err(Error::BlankOidcIssuer.into());
        }
        if env.oidc_client_id.trim().is_empty() {
            return Err(Error::BlankOidcClientId.into());
        }
        // Blank is none: a public client is configured by not having a secret, and the variable's presence
        // with blanks is the operator saying "none" the only way an environment can.
        let client_secret = env.oidc_client_secret.filter(|secret| !secret.trim().is_empty());
        let token_endpoint_auth_method = match env.oidc_token_endpoint_auth_method.as_deref() {
            Some(raw) => {
                match oidc::ClientAuth::parse(raw) {
                    Some(method) => Some(method),
                    None => return Err(Error::BadTokenEndpointAuthMethod { value: raw.to_string() }.into()),
                }
            }
            None => None,
        };
        if !SESSION_HOURS_RANGE.contains(&env.session_hours) {
            return Err(Error::BadSessionHours { hours: env.session_hours }.into());
        }
        Ok(Self {
            listen: env.listen,
            database: DatabaseConfig { url: env.database_url, max_connections: env.database_max_connections },
            migrations_dir: env.migrations_dir,
            log_format,
            oidc: oidc::OidcConfig {
                issuer: env.oidc_issuer,
                client_id: env.oidc_client_id,
                client_secret,
                // The browser reaches the callback through the public origin, wherever the server itself binds.
                redirect_url: format!("{public_url}/v1/auth/callback"),
                token_endpoint_auth_method,
            },
            public_url,
            session_hours: env.session_hours,
        })
    }
}

/// Trim `raw` to a bare `http(s)` origin: surrounding blanks and a trailing slash go, everything the origin
/// must not hold — a path, a query, a fragment, blanks or control characters inside — refuses it. The stored
/// value carries no trailing slash, so `format!("{origin}/…")` never doubles one.
fn resolve_public_url(raw: &str) -> Option<&str> {
    let value = raw.trim();
    // The scheme is case-insensitive; the host part is kept exactly as written.
    let lower = value.to_ascii_lowercase();
    let scheme_len = if lower.starts_with("https://") {
        8
    } else if lower.starts_with("http://") {
        7
    } else {
        0
    };
    if scheme_len == 0 {
        return None;
    }
    let origin = value.get(scheme_len..)?.trim_end_matches('/');
    if origin.is_empty()
        || origin.contains(['/', '?', '#'])
        || origin.chars().any(|c| (c as u32) < 0x20 || c == '\u{7f}' || c == ' ')
    {
        return None;
    }
    // Written as a browser writes an `Origin`, or sign-out (which compares the two as text) refuses every
    // browser: no default port, an ASCII host (a Unicode name in its `xn--` form), no trailing dot.
    let default_port = if scheme_len == 8 { ":443" } else { ":80" };
    if origin.ends_with(default_port) || !origin.is_ascii() || origin.ends_with('.') {
        return None;
    }
    // `checked_add` because the lint wants the sum named, not because a byte offset can overflow here.
    value.get(..scheme_len.checked_add(origin.len())?)
}
