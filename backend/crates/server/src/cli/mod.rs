//! The `titus-server` binary's subcommand tree; no subcommand means `run`. `run` never migrates: `migrate up` is
//! the only command that applies the schema, and `run` refuses a pending one instead.

mod migrate;
mod search;

use crate::Config;
use clap::{Parser, Subcommand};
use erris::prelude::*;

#[derive(Parser)]
#[command(name = "titus-server", about = "Titus server", version)]
struct Cli {
    #[command(subcommand)]
    command: Option<Command>,
}

#[derive(Debug, Subcommand)]
enum Command {
    /// Start the HTTP server (the default when no subcommand is given).
    Run,
    /// Database schema migrations (forward-only — there is no `down`).
    Migrate {
        #[command(subcommand)]
        action: migrate::Action,
    },
    /// The search index (derived from the journal; the running server keeps it current by itself).
    Search {
        #[command(subcommand)]
        action: search::Action,
    },
}

/// No subcommand means `run`.
fn resolve(command: Option<Command>) -> Command {
    command.unwrap_or(Command::Run)
}

/// Parse argv and dispatch. The [`Config`] is parsed once per invocation, in the arm that runs.
pub async fn run() -> erris::Result<()> {
    let cli = Cli::parse();
    match resolve(cli.command) {
        Command::Run => {
            let config = init_config_and_logging()?;
            crate::app::serve(config).await
        }
        Command::Migrate { action } => {
            let config = init_config_and_logging()?;
            migrate::run(action, config).await
        }
        Command::Search { action } => {
            let config = init_config_and_logging()?;
            search::run(action, config).await
        }
    }
}

/// The config, then its log subscriber, before anything logs: every invalid value refuses every subcommand alike.
fn init_config_and_logging() -> erris::Result<Config> {
    let config = Config::from_env()?;
    crate::logging::init(&config)?;
    Ok(config)
}
