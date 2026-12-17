//! Test helpers for tests that need a real PostgreSQL: [`Database`] hands each test a database of its own on the
//! server kept for tests, dropped with the value.
//!
//! Everything here is dev-dependency material: no crate that ships depends on `testkit`, and the server binary
//! never reads what these types read from the environment.

mod postgres;
#[cfg(test)]
mod postgres_tests;

pub use postgres::{Database, migrations_dir};
