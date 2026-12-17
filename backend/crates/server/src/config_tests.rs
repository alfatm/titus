//! Unit tests for [`crate::config`]: the required variable and the documented defaults, parsed over fixed variable
//! sets.

use crate::config::{Config, DEFAULT_LISTEN, DEFAULT_MIGRATIONS_DIR, LogFormat};
use envstruct::EnvVars;
use erris::be;
use erris::prelude::*;

const URL: &str = "postgres://titus:titus_dev_password@127.0.0.1:5433/titus";

/// The pair the CLI cannot boot without: the database URL. Absent, and blank alike.
#[test]
fn a_config_without_the_database_url_is_refused() -> erris::Result<()> {
    let absent = Config::from_vars(&EnvVars::from([("TITUS_LISTEN", "127.0.0.1:5999")]));
    let report = be::err!(absent, "no TITUS_DATABASE_URL is no config")?;
    be::contains!(&report.to_string(), "TITUS_DATABASE_URL", "the refusal names the variable")?;

    let blank = Config::from_vars(&EnvVars::from([("TITUS_DATABASE_URL", "  ")]));
    let report = be::err!(blank, "a blank TITUS_DATABASE_URL is no config")?;
    be::contains!(&report.to_string(), "TITUS_DATABASE_URL", "the refusal names the variable")?;
    Ok(())
}

/// Every default of `docs/CONFIGURATION.md`, with nothing set but the required URL.
#[test]
fn the_defaults_are_the_documented_table() -> erris::Result<()> {
    let config = be::ok!(Config::from_vars(&EnvVars::from([("TITUS_DATABASE_URL", URL)])), "the URL is enough")?;
    be::eq!(&config.listen, DEFAULT_LISTEN)?;
    be::eq!(config.database.max_connections, 10)?;
    be::eq!(&config.migrations_dir, &std::path::PathBuf::from(DEFAULT_MIGRATIONS_DIR))?;
    be::eq!(config.log_format, LogFormat::Text)?;
    be::eq!(&config.database.url, URL)?;
    Ok(())
}

/// A set variable keeps its value over the default, and `json` is the other log format.
#[test]
fn set_variables_win_over_the_defaults() -> erris::Result<()> {
    let config = be::ok!(
        Config::from_vars(&EnvVars::from([
            ("TITUS_DATABASE_URL", URL),
            ("TITUS_LISTEN", "127.0.0.1:6000"),
            ("TITUS_DATABASE_MAX_CONNECTIONS", "4"),
            ("TITUS_MIGRATIONS_DIR", "sql/migrations"),
            ("TITUS_LOG_FORMAT", "json"),
        ])),
        "the full table parses"
    )?;
    be::eq!(&config.listen, "127.0.0.1:6000")?;
    be::eq!(config.database.max_connections, 4)?;
    be::eq!(&config.migrations_dir, &std::path::PathBuf::from("sql/migrations"))?;
    be::eq!(config.log_format, LogFormat::Json)?;
    Ok(())
}

/// The log format is two values, not any word.
#[test]
fn a_log_format_outside_text_and_json_is_refused() -> erris::Result<()> {
    let refused = Config::from_vars(&EnvVars::from([("TITUS_DATABASE_URL", URL), ("TITUS_LOG_FORMAT", "yaml")]));
    let _refusal = be::err!(refused, "`yaml` is no log format")?;
    Ok(())
}
