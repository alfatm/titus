//! The `titus-server` binary: the CLI on the async runtime, its failure reported through [`ExitCode`].

#![cfg_attr(not(test), deny(clippy::arithmetic_side_effects))]

use std::process::ExitCode;

/// A failure is printed with its whole causal chain (`{report:?}`), not through `tracing`: it may be the logging
/// setup itself, or any boot error before a subscriber exists.
#[tokio::main]
async fn main() -> ExitCode {
    let result = titus::cli::run().await;
    if let erris::Result::Err(report) = &result {
        #[expect(clippy::disallowed_macros)]
        {
            eprintln!("titus-server: {report:?}");
        }
        return ExitCode::FAILURE;
    }
    ExitCode::SUCCESS
}
