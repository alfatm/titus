//! The plain text of a page, what it links to, whom it names, its to-dos, the reminders of its dates and its tags, as
//! the search index keeps them: a per-block plain-text copy of every page, derived from the journal.
//!
//! The index is written behind the edits and never inside an edit's transaction: an edit is acknowledged
//! once the journal has it, and nothing about search may refuse, delay or fail one ([`text`] says what a
//! block's text is, [`index`] keeps the rows, [`debounce`] says when a stale page is read again). A page's
//! mark, `search_pages.indexed_seq`, is a lower bound on the journal head: the rows hold the page as of
//! that edit or a later one, never an earlier one, so a page whose head has moved past its mark is simply
//! due again — no edit can stay unindexed for good. The whole index is derived: it may be thrown away and
//! rebuilt from the journal at any time, and nothing here is the truth of anything.

#![cfg_attr(not(test), deny(clippy::arithmetic_side_effects))]

pub mod dates;
#[cfg(test)]
mod dates_tests;
pub mod debounce;
#[cfg(test)]
mod debounce_tests;
pub mod index;
#[cfg(test)]
mod index_db_tests;
pub mod links;
#[cfg(test)]
mod links_tests;
pub mod people;
#[cfg(test)]
mod people_tests;
pub mod preview;
#[cfg(test)]
mod preview_tests;
pub mod query;
#[cfg(test)]
mod query_db_tests;
#[cfg(test)]
mod query_tests;
pub mod refs;
#[cfg(test)]
mod refs_db_tests;
pub mod snippet;
#[cfg(test)]
mod snippet_tests;
pub mod tags;
#[cfg(test)]
mod tags_db_tests;
#[cfg(test)]
mod tags_tests;
pub mod tasks;
#[cfg(test)]
mod tasks_db_tests;
#[cfg(test)]
mod templates_db_tests;
pub mod text;
#[cfg(test)]
mod text_tests;
