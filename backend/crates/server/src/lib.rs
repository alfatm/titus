//! The Titus server: the CLI ([`cli`]) over one process — configuration, logging, the migration gate, the HTTP
//! router. The library is the test surface; [`cli::run`] is what the `titus-server` binary calls.

#![cfg_attr(not(test), deny(clippy::arithmetic_side_effects))]

mod app;
#[cfg(test)]
mod app_tests;
pub mod cli;
pub(crate) mod config;
#[cfg(test)]
mod config_tests;
pub(crate) mod health;
#[cfg(test)]
mod health_tests;
pub(crate) mod indexer;
#[cfg(test)]
mod indexer_tests;
mod logging;
pub(crate) mod reminders;
#[cfg(test)]
mod reminders_tests;
pub(crate) mod seal;
#[cfg(test)]
mod seal_tests;

pub use config::Config;
