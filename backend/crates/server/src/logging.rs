//! The one place this binary installs a `tracing` subscriber: [`init`], from every subcommand that logs, before
//! anything else runs. The level is a fixed `info`; `TITUS_LOG_FORMAT` only picks the line shape.

use crate::Config;
use crate::config::LogFormat;
use erris::prelude::*;

/// Installs the process-wide subscriber; `try_init`, so a second call is an error, not a panic.
pub(crate) fn init(config: &Config) -> erris::Result<()> {
    let filter = tracing_subscriber::EnvFilter::default().add_directive(tracing::Level::INFO.into());
    let builder = tracing_subscriber::fmt().with_env_filter(filter);
    let result = if config.log_format == LogFormat::Json { builder.json().try_init() } else { builder.try_init() };
    result.wrap_report("could not install the tracing subscriber")?;
    Ok(())
}
