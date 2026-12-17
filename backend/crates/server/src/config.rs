//! The process's one environment read: every variable of the table in `docs/CONFIGURATION.md`, parsed by
//! `envstruct` under the `TITUS_` prefix. Nothing else calls into `std::env`; everything downstream takes a
//! [`Config`] value.
//!
//! A set-but-blank `TITUS_DATABASE_URL` is refused, not read as a URL: blank is an unset required variable.

use db::DatabaseConfig;
use envstruct::{EnvParseNested, EnvParsePrimitive, EnvStruct, EnvVars};
use erris::prelude::*;
use std::path::PathBuf;

/// The address `run` binds to unless `TITUS_LISTEN` says otherwise.
pub const DEFAULT_LISTEN: &str = "127.0.0.1:5300";
/// The migrations directory relative to the working directory.
pub const DEFAULT_MIGRATIONS_DIR: &str = "migrations";

/// What one boot refuses: a value of the table present but meaningless.
#[derive(Debug, thiserror::Error)]
pub enum Error {
    /// `TITUS_DATABASE_URL` set to blanks.
    #[error("`TITUS_DATABASE_URL` is set but blank: unset it, or give it the database URL")]
    BlankDatabaseUrl,
    /// `TITUS_LOG_FORMAT` is neither `text` nor `json`.
    #[error("`TITUS_LOG_FORMAT` must be `text` or `json`, got {value:?}")]
    BadLogFormat { value: String },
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
        Ok(Self {
            listen: env.listen,
            database: DatabaseConfig { url: env.database_url, max_connections: env.database_max_connections },
            migrations_dir: env.migrations_dir,
            log_format,
        })
    }
}
