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
/// The region sealed-segment requests are signed with unless `TITUS_S3_REGION` says otherwise: the one
/// every S3 server accepts.
pub const DEFAULT_S3_REGION: &str = "us-east-1";
/// How often the seal scheduler looks for due pages unless `TITUS_SEAL_INTERVAL_SECONDS` says otherwise,
/// in the variable's own spelling for the parse.
pub const DEFAULT_SEAL_INTERVAL_SECONDS: &str = "60";
/// The accepted span of `TITUS_SEAL_INTERVAL_SECONDS`, in seconds: one second to an hour.
pub const SEAL_INTERVAL_RANGE: std::ops::RangeInclusive<u32> = 1..=3600;
/// The largest upload unless `TITUS_UPLOAD_MAX_MB` says otherwise: 50 mebibytes, in the variable's own
/// spelling for the parse.
pub const DEFAULT_UPLOAD_MAX_MB: &str = "50";
/// The accepted span of `TITUS_UPLOAD_MAX_MB`, in mebibytes: one to a gigabyte.
pub const UPLOAD_MAX_MB_RANGE: std::ops::RangeInclusive<u32> = 1..=1024;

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
    /// `TITUS_S3_ENDPOINT` set to blanks.
    #[error("`TITUS_S3_ENDPOINT` is set but blank: unset it for AWS, or give it the address of the S3 server")]
    BlankS3Endpoint,
    /// `TITUS_S3_REGION` set to blanks.
    #[error(
        "`TITUS_S3_REGION` is set but blank: unset it for `us-east-1`, or give it the region the S3 server signs with"
    )]
    BlankS3Region,
    /// `TITUS_S3_BUCKET` set to blanks.
    #[error(
        "`TITUS_S3_BUCKET` is set but blank: it names the bucket the sealed segments live in, \
         and the server never creates one"
    )]
    BlankS3Bucket,
    /// `TITUS_S3_ACCESS_KEY` set to blanks.
    #[error(
        "`TITUS_S3_ACCESS_KEY` is set but blank: the store is configured by the operator — there is no \
         credential chain to fall back on"
    )]
    BlankS3AccessKey,
    /// `TITUS_S3_SECRET_KEY` set to blanks.
    #[error(
        "`TITUS_S3_SECRET_KEY` is set but blank: the store is configured by the operator — there is no \
         credential chain to fall back on"
    )]
    BlankS3SecretKey,
    /// `TITUS_S3_PATH_STYLE` is neither `true` nor `false`.
    #[error("`TITUS_S3_PATH_STYLE` must be `true` or `false`, got {value:?}")]
    BadS3PathStyle { value: String },
    /// `TITUS_SEAL_INTERVAL_SECONDS` is outside [`SEAL_INTERVAL_RANGE`].
    #[error(
        "`TITUS_SEAL_INTERVAL_SECONDS` must be between {min} and {max} seconds, got {seconds}",
        min = SEAL_INTERVAL_RANGE.start(),
        max = SEAL_INTERVAL_RANGE.end()
    )]
    BadSealInterval { seconds: u32 },
    /// `TITUS_UPLOAD_MAX_MB` is outside [`UPLOAD_MAX_MB_RANGE`].
    #[error(
        "`TITUS_UPLOAD_MAX_MB` must be between {min} and {max} megabytes, got {mb}",
        min = UPLOAD_MAX_MB_RANGE.start(),
        max = UPLOAD_MAX_MB_RANGE.end()
    )]
    BadUploadMax { mb: u32 },
    /// `TITUS_LINK_PREVIEWS` is neither `true` nor `false`.
    #[error("`TITUS_LINK_PREVIEWS` must be `true` or `false`, got {value:?}")]
    BadLinkPreviews { value: String },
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
    /// Where sealed segments live, in the shape the store takes; its `Debug` redacts the secret.
    pub s3: s3store::S3Config,
    /// How often the seal scheduler asks the journal which pages are due.
    pub seal_interval: std::time::Duration,
    /// The largest file a member can upload, in bytes.
    pub upload_max_bytes: u64,
    /// Whether the server reads the pages members bookmark (D-042).
    pub link_previews: bool,
}

/// The `TITUS_*` shape; a field without a default is required.
#[derive(Clone, EnvStruct)]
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
    /// The S3 server's address; absent means AWS's own endpoint for the region.
    s3_endpoint: Option<String>,
    /// The region sealed-segment requests are signed with.
    #[env(default = DEFAULT_S3_REGION)]
    s3_region: String,
    /// The bucket the sealed segments live in; no default — the server never creates one, so it must
    /// be told where the segments go.
    s3_bucket: String,
    /// The access key the store signs with; the environment is the only credential source.
    s3_access_key: String,
    /// The secret key; `S3Config`'s `Debug` is what keeps it out of every `{:?}` of a `Config`.
    s3_secret_key: String,
    /// `true` or `false`; checked by [`Config::resolve`], not by the parse.
    #[env(default = "true")]
    s3_path_style: String,
    /// The seal interval in seconds; bounds checked by [`Config::resolve`], not by the parse.
    #[env(default = DEFAULT_SEAL_INTERVAL_SECONDS)]
    seal_interval_seconds: u32,
    /// The largest upload in mebibytes; bounds checked by [`Config::resolve`], not by the parse.
    #[env(default = DEFAULT_UPLOAD_MAX_MB)]
    upload_max_mb: u32,
    /// `true` or `false`; checked by [`Config::resolve`], not by the parse.
    #[env(default = "true")]
    link_previews: String,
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
        // Blank is refused, not read as "no endpoint": unset is the only way to say AWS, and a
        // variable set to blanks is an operator who meant to name a server and did not.
        let s3_endpoint = match &env.s3_endpoint {
            Some(endpoint) => {
                if endpoint.trim().is_empty() {
                    return Err(Error::BlankS3Endpoint.into());
                }
                Some(endpoint.clone())
            }
            None => None,
        };
        if env.s3_region.trim().is_empty() {
            return Err(Error::BlankS3Region.into());
        }
        if env.s3_bucket.trim().is_empty() {
            return Err(Error::BlankS3Bucket.into());
        }
        if env.s3_access_key.trim().is_empty() {
            return Err(Error::BlankS3AccessKey.into());
        }
        if env.s3_secret_key.trim().is_empty() {
            return Err(Error::BlankS3SecretKey.into());
        }
        let force_path_style = match env.s3_path_style.as_str() {
            "true" => true,
            "false" => false,
            other => return Err(Error::BadS3PathStyle { value: other.to_string() }.into()),
        };
        if !SEAL_INTERVAL_RANGE.contains(&env.seal_interval_seconds) {
            return Err(Error::BadSealInterval { seconds: env.seal_interval_seconds }.into());
        }
        if !UPLOAD_MAX_MB_RANGE.contains(&env.upload_max_mb) {
            return Err(Error::BadUploadMax { mb: env.upload_max_mb }.into());
        }
        // `checked_mul` because the lint wants the product checked; the range check above keeps it at most a
        // gibibyte, so the `None` branch cannot run.
        let upload_max_bytes =
            u64::from(env.upload_max_mb).checked_mul(1024).and_then(|mebibytes| mebibytes.checked_mul(1024));
        let Some(upload_max_bytes) = upload_max_bytes else {
            return Err(Error::BadUploadMax { mb: env.upload_max_mb }.into());
        };
        let link_previews = match env.link_previews.as_str() {
            "true" => true,
            "false" => false,
            other => return Err(Error::BadLinkPreviews { value: other.to_string() }.into()),
        };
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
            s3: s3store::S3Config {
                endpoint: s3_endpoint,
                region: env.s3_region,
                bucket: env.s3_bucket,
                access_key_id: env.s3_access_key,
                secret_access_key: env.s3_secret_key,
                force_path_style,
            },
            seal_interval: std::time::Duration::from_secs(u64::from(env.seal_interval_seconds)),
            upload_max_bytes,
            link_previews,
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
