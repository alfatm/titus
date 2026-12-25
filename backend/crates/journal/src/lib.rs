//! The edit journal of Titus (D-007, D-008): the store behind [`model::journal::Journal`] that keeps every
//! edit of every page forever, with its author and time.
//!
//! The newest edits of a page are rows in PostgreSQL ([`PgJournal`]); older runs are sealed into immutable
//! objects in an object store ([`ObjectStore`]) while PostgreSQL keeps their index (the `segments` table, and
//! [`Sealed`] for what one seal produced). The product's first principle rules every choice here:
//!
//! - an edit is acknowledged only once it is stored: [`Journal::append`](model::journal::Journal::append)
//!   answers `Ok` after the commit, never before — [`PgJournal`] keeps the trait's contract exactly;
//! - on doubt the journal refuses instead of dropping or overwriting: [`Journal::load`](model::journal::Journal::load)
//!   returns the whole history or an [`Error`] naming the defect, never a history with a hole;
//! - nothing is deleted automatically: the only delete in this crate is a seal's own, in the same transaction
//!   that records the object holding those edits; a segment row and its object are never rewritten or removed.
//!
//! The object store is a trait, not an S3 client: the S3 implementation belongs to the next lane; tests seal
//! into an in-memory one.

#![cfg_attr(not(test), deny(clippy::arithmetic_side_effects))]

#[cfg(test)]
mod append_in_db_tests;
#[cfg(test)]
mod comment_edits_db_tests;
#[cfg(test)]
mod history_db_tests;
#[cfg(test)]
mod journal_db_tests;
#[cfg(test)]
mod moved_threads_db_tests;
#[cfg(test)]
mod names_db_tests;
mod pg;
mod segment;
#[cfg(test)]
mod segment_tests;
mod store;
#[cfg(test)]
mod test_store;
#[cfg(test)]
mod versions_db_tests;

pub use pg::{Error, PgJournal, SealLimits, Sealed, Version, VersionAuthor, VersionName, append_in};
pub use store::{ObjectStore, Opened};
