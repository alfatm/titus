//! The co-editing rooms of Titus: a room per page, where the people editing that page meet in the server's
//! memory (D-009), over one Yjs document per page.
//!
//! The crate is the in-memory heart of co-editing and nothing else: no network, no database, no object store.
//! A driver (the server's websocket lane) feeds it [`Session`]s and relays [`Event`]s, and every edit travels
//! through the [`model::journal::Journal`] trait before it is acknowledged — the room's document takes the edit
//! first, but under a lock that hides it from every reader until the journal has stored it, and where storage is
//! in doubt the room closes and the page reloads from the journal rather than keep answering from a document
//! nobody can trust (D-008, "never lose an edit"). Tests drive it through the Rust API with an in-memory
//! journal.
//!
//! The surface: [`Rooms`] opens a [`Session`] per connection ([`Rooms::join`]); a session takes its client's
//! edits ([`Session::edit`]), its presence ([`Session::presence`]) and sync requests ([`Session::sync`]), and
//! hands back what the others did ([`Session::next`]). Dropping a session leaves the room; a room nobody is in
//! is unloaded, because every acknowledged edit already sits in the journal. [`revert_update`] computes the
//! one edit that makes a page's document read as it read after an earlier edit (D-020); the room calls it.
//! [`state_at`] replays the journal's stored updates into the read-only page a version opens. A restore
//! ([`Rooms::restore`]) is computed and stored by the page's room like an edit. The room also writes the blocks
//! a member moves into its page ([`Rooms::append`]), as one edit by that member, and marks the text a comment on
//! selected text hangs on, storing its thread with that edit ([`Rooms::comment_text`], D-035), ticks a to-do from
//! the list of tasks ([`Rooms::set_checked`], D-046), and sets a row's values ([`Rooms::set_values`], D-052).
//! [`copy_update`] writes the document of a page's copy (D-030), and [`filled_update`] the first edit of a page made
//! with its content, [`row_update`] a row's and [`database_update`] a database's; [`Rooms::fill_template`] writes a
//! template's copy into an empty page as one edit by the member who chose it.

#![cfg_attr(not(test), deny(clippy::arithmetic_side_effects))]

mod append;
#[cfg(test)]
mod append_tests;
mod check;
#[cfg(test)]
mod check_tests;
mod copy;
#[cfg(test)]
mod copy_tests;
mod depth;
#[cfg(test)]
mod depth_tests;
mod fill;
mod header;
#[cfg(test)]
mod header_tests;
mod mark;
#[cfg(test)]
mod mark_tests;
mod replay;
#[cfg(test)]
mod replay_tests;
#[cfg(test)]
mod restore_tests;
mod revert;
#[cfg(test)]
mod revert_tests;
mod room;
#[cfg(test)]
mod room_tests;
mod template;
#[cfg(test)]
mod template_tests;
#[cfg(test)]
mod test_journal;
mod values;
#[cfg(test)]
mod values_tests;
mod wire;
#[cfg(test)]
mod wire_tests;

pub use append::{Append, AppendEdit, Field, NewBlock, NewCell, NewColumn, NewRow, NewTable, append_update};
pub use copy::{Copied, CopySpec, FreshIds, copy_update, fresh_block_ids};
pub use fill::{Filled, filled_update};
pub use header::{Header, header_update};
pub use mark::TextComment;
pub use replay::state_at;
pub use revert::revert_update;
pub use room::{
    Appended,
    Checked,
    Commented,
    ConnId,
    Event,
    Limits,
    Refusal,
    Restored,
    Rooms,
    Session,
    SyncReply,
    TemplateFilled,
    ValuesSet,
};
pub use template::{TemplateFits, locked, template_fits};
pub use values::{NewDatabase, NewOption, NewProperty, NewRowPage, NewView, database_update, row_update, values_of};
pub use wire::{ClientFrame, ServerFrame, WireError};
