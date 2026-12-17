//! The co-editing rooms of Titus: a room per page, where the people editing that page meet in the server's
//! memory (D-009), over one Yjs document per page.
//!
//! The crate is the in-memory heart of co-editing and nothing else: no network, no database, no object store.
//! A driver (the server's websocket lane) feeds it [`Session`]s and relays [`Event`]s, and every edit travels
//! through the [`model::journal::Journal`] trait before it is acknowledged — an edit the journal did not store
//! is refused, never applied, and never sent (D-008, "never lose an edit"). Tests drive it through the Rust API
//! with an in-memory journal.
//!
//! The surface: [`Rooms`] opens a [`Session`] per connection ([`Rooms::join`]); a session takes its client's
//! edits ([`Session::edit`]), its presence ([`Session::presence`]) and sync requests ([`Session::sync`]), and
//! hands back what the others did ([`Session::next`]). Dropping a session leaves the room; a room nobody is in
//! is unloaded, because every acknowledged edit already sits in the journal.

#![cfg_attr(not(test), deny(clippy::arithmetic_side_effects))]

mod room;
#[cfg(test)]
mod room_tests;
#[cfg(test)]
mod test_journal;

pub use room::{ConnId, Event, Limits, Refusal, Rooms, Session, SyncReply};
