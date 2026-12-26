//! The co-editing room of one page: the in-memory heart where the people on a page meet (D-009).
//!
//! The room keeps the page's Yjs document and the journal behind it, and it obeys the product's first principle:
//! an edit is acknowledged only once [`Journal::append`] has stored it; where storage is in doubt the room refuses
//! and closes rather than go on answering from a document nobody can trust. The consequences run through this
//! module:
//!
//! - an edit runs in a task of its own, so work the room has started is never tied to the caller's future: the
//!   task applies, then stores, under one edit lock per room — which is what makes the journal's order the apply
//!   order, and makes `sync` wait behind an append instead of reading an applied-but-unstored edit
//!   ([`Room::store_edit`], [`Session::sync`]);
//! - a restore is the room's own edit: it takes the same edit lock, is computed against the document under that
//!   lock, and rides the same store path — with no size limit, since the limit binds what a client sends
//!   (D-020) ([`Rooms::restore`]);
//! - blocks written into the page take the same edit lock and store path, computed against the document under
//!   the lock, under the client's limit, since a move arrives as the client's own request; the threads of moved
//!   blocks ride to the journal with the edit, and the pages concerned are told from the write's own task
//!   ([`Rooms::append`]);
//! - a comment on selected text takes the same edit lock and store path: its mark is computed under the lock, and
//!   its thread rides to the journal with the edit ([`Rooms::comment_text`]);
//! - a to-do ticked from the list of tasks takes the same edit lock and store path: whether its block stands, is a
//!   to-do and its page is unlocked is read from the document under the lock ([`Rooms::set_checked`]); so do a row's
//!   values set from a database's view ([`Rooms::set_values`]);
//! - an update this room cannot apply cleanly (it errors, or leaves the document waiting for updates the journal
//!   does not hold) was never stored, and an append that fails leaves storage unknown: both close the room for
//!   everyone ([`Room::close`]), so the next join reloads the page from the journal — the one thing still trusted;
//! - the title and the icon live in the document, and their copies for the tree ride to the journal with the
//!   edit that changed them, in the same transaction ([`Room::store_edit`]);
//! - a slow client is closed alone, and the others hear its `Left` at once, so queues stay bounded and no ghost
//!   cursor outlives the client that stopped reading ([`Room::fan_out`]);
//! - a room is only as durable as its journal: every acknowledged edit sits in it, so a room nobody is in is
//!   simply dropped and the next join loads the page again ([`Room::try_retire`]).
//!
//! # Locks, and why one page never has two live rooms
//!
//! Three locks meet here: the registry (`Rooms::registry`), the room's state (`Room::state` — its slots, its
//! live-session and in-flight-edit counts, and its closed mark), and the edit lock (`Room::edit_lock`).
//!
//! - Order between the first two is always **registry → state**: every step that reads or writes both takes the
//!   registry lock first and only then the state lock of the room it holds under that registry lock. Nothing here
//!   ever takes the registry lock while holding the state lock, so no cycle between them can form. The state
//!   lock is sync-only and never held across an `.await`; the registry lock is held only for these short steps.
//! - The edit lock is never taken while holding the registry or state lock. The one nesting that exists runs the
//!   other way: an edit task holds the edit lock while briefly taking the state lock to fan out, which is what
//!   orders deliveries to match appends; a move's write also takes the registry lock, and then another room's state
//!   lock, to tell the pages its blocks left. Since neither the registry nor a state lock ever spans an await, no
//!   holder of either can wait on an edit lock.
//!
//! A join counts itself in `live` under the state lock while it decides to adopt the room, and every step that
//! retires a room holds the registry lock across its check of `live` and `inflight` and its removal of the
//! entry. So at the instant retirement removes the entry, no joiner holds the room (anyone who adopted counts in
//! `live` and blocks retirement; anyone who didn't cannot see a removed entry), and a successor can only be
//! inserted after this removal, under the same registry lock. The closed paths remove the entry the same way,
//! under the registry lock and only while it still names this very room. Hence at most one room per page is ever
//! *live* — open to entering, registering, editing — at a time, and no join/leave/close/load interleaving puts
//! two of them on the journal for one page. A retired room cannot even be storing: an edit task counts in
//! `inflight` from before it is spawned to after its last journal call returns, so retirement waits out every
//! append that room started. A room closes only under its edit lock (a failed load apart, which no
//! session ever entered), so no append of a closed room is in flight when its successor loads.

use crate::append::Append;
use crate::check::Check;
use crate::header::Header;
use crate::mark::{Marked, TextComment};
use crate::template::Fill;
use crate::values::SetValues;
use erris::tracked::TrackedResult;
use erris::{Report, WrapReport};
use model::id::{PageId, ThreadId, UserId};
use model::journal::{EditMeta, Forward, Journal, NewThread};
use parking_lot::Mutex;
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Weak};
use tokio::sync::{mpsc, watch};
use yrs::encoding::read::Cursor;
use yrs::updates::decoder::{Decode, Decoder, DecoderV1};
use yrs::updates::encoder::Encode;
use yrs::{Any, Doc, GetString, Map, Out, ReadTxn, StateVector, Transact, Update};

/// What a room refuses to grow past. A room answers with [`Refusal::TooLarge`] instead of taking the bytes;
/// nothing is stored and the room's document is unchanged.
#[derive(Debug, Clone, Copy)]
pub struct Limits {
    /// The largest single edit (Yjs update), in bytes.
    pub max_update_bytes: usize,
    /// The largest single presence payload, in bytes.
    pub max_presence_bytes: usize,
    /// The events one slow client may leave unread before the room closes it; a session's own queue never blocks
    /// the room or the other sessions.
    pub queue: usize,
    /// The bytes of events one slow client may leave unread before the room closes it — the same bound as
    /// `queue`, spent on fat updates instead of many small ones.
    pub queue_bytes: usize,
}

impl Default for Limits {
    fn default() -> Self {
        // 1 MiB covers a paste-sized burst into one page's document; 4 KiB is generous for a caret position,
        // 1024 queued events is a long burst a client can fall behind through before the room drops it, and
        // 8 MiB lets such a burst also be paste-sized several times over before bytes, not count, drop it.
        Self { max_update_bytes: 1_048_576, max_presence_bytes: 4_096, queue: 1_024, queue_bytes: 8_388_608 }
    }
}

/// One connection's number inside its room; unique within the process.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct ConnId(pub u64);

/// The next connection number: every session ever opened in this process gets its own, so ids from rooms long
/// gone never alias ids of today's rooms.
static NEXT_CONN: AtomicU64 = AtomicU64::new(1);

/// What the room sends a session: what others did — a session never sees its own edits echoed back — that the
/// page's comments changed, and that the session's member's Inbox changed.
#[derive(Debug, Clone)]
pub enum Event {
    /// Someone else's stored edit: the Yjs update (v1) exactly as the journal received it.
    Edit(Arc<[u8]>),
    /// Someone else's presence, new or changed. The payload is the bytes that client sent; the server reads none
    /// of it. A joiner is sent the last presence of everyone already in the room.
    Presence { conn: ConnId, user: UserId, payload: Arc<[u8]> },
    /// Someone else left (their [`Session`] was dropped).
    Left { conn: ConnId },
    /// The page's comments changed (D-035), whoever changed them: every session is told, the writer's own too. It
    /// carries nothing; the client asks the API for them.
    Comments,
    /// The member's Inbox changed (D-036); carries nothing. Only the sessions of the members concerned are told,
    /// on whatever page they are; the client asks the API for it.
    Inbox,
    /// Rows of the database this page is came, went, moved, or had their title, icon or values changed (D-052): every
    /// session on the database's page is told, the writer's own too. It names the rows; none names them all. The
    /// client asks the API for them.
    Rows(Arc<[PageId]>),
}

impl Event {
    /// The bytes this event adds to the queue of the session it lands in; what [`Limits::queue_bytes`] counts.
    fn queued_bytes(&self) -> usize {
        match self {
            Event::Edit(update) => update.len(),
            Event::Presence { payload, .. } => payload.len(),
            Event::Rows(rows) => rows.len().saturating_mul(16),
            Event::Left { .. } | Event::Comments | Event::Inbox => 0,
        }
    }
}

/// The answer to [`Session::sync`]: what the client lacks, and where the room stands.
#[derive(Debug)]
pub struct SyncReply {
    /// The update (v1) that brings a client holding the state vector it synced with up to the room's state.
    pub update: Vec<u8>,
    /// The room's state vector (v1), read at the same instant as `update` — the client can trust one exactly as
    /// much as the other.
    pub state: Vec<u8>,
}

/// Why a call was refused: the room took nothing, stored nothing and told nobody.
#[derive(Debug, thiserror::Error)]
pub enum Refusal {
    /// The bytes are not a Yjs update / state vector. Nothing was stored.
    #[error("the bytes are not a valid Yjs update or state vector; nothing was stored")]
    Malformed,
    /// Past [`Limits`]. Nothing was stored.
    #[error("the bytes pass the limit of {limit} bytes; nothing was stored")]
    TooLarge { limit: usize },
    /// The journal did not store the edit. Whether it did is unknowable, so the room closed: its document holds
    /// an edit of unknown storage, and the next join reloads the page from the journal.
    #[error("the journal did not store the edit: {0}")]
    NotStored(Report),
    /// The room is closed for this session (it fell behind, or the room failed); the client must join again.
    #[error("the room is closed for this session; join again")]
    Closed,
}

/// How [`Rooms::restore`] ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Restored {
    /// The page now reads as it did right after the named edit: one edit was stored and sent to everyone on it.
    Changed,
    /// The page already read so: nothing was stored and nobody was told anything.
    Unchanged,
    /// The page's history holds no edit with that number: nothing was loaded, stored or told.
    NoSuchEdit,
}

/// How [`Rooms::append`] ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Appended {
    /// The blocks (and the title), or the header, were stored as one edit and sent to everyone on the page.
    Written,
    /// There was nothing to write: nothing stored, nobody told.
    Unchanged,
    /// The edit would pass the limit on one edit: nothing stored, nobody told.
    TooLarge { limit: usize },
}

/// How [`Rooms::comment_text`] ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[must_use]
pub enum Commented {
    /// The mark, the thread and its first comment were stored, and the mark sent to everyone on the page.
    Written,
    /// The block, its row or its column is gone: nothing stored, nobody told.
    Gone,
    /// The text no longer reads as the browser read it: nothing stored, nobody told.
    TextChanged,
    /// The edit would pass the limit on one edit: nothing stored, nobody told.
    TooLarge { limit: usize },
}

/// How [`Rooms::set_checked`] ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[must_use]
pub enum Checked {
    /// The tick was stored as one edit and sent to everyone on the page.
    Written,
    /// The to-do already read so: nothing stored, nobody told.
    Unchanged,
    /// No block under that id, a deleted one, or one that is no to-do: nothing stored, nobody told.
    Gone,
    /// The page is locked (D-039): nothing stored, nobody told.
    Locked,
}

/// How [`Rooms::set_values`] ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[must_use]
pub enum ValuesSet {
    /// The values were stored as one edit and sent to everyone on the page.
    Written,
    /// Every one already read so: nothing stored, nobody told.
    Unchanged,
    /// The page is locked (D-039): nothing stored, nobody told.
    Locked,
    /// The edit would pass the limit on one edit: nothing stored, nobody told.
    TooLarge { limit: usize },
    /// The row would hold more values than a row may ([`model::values::VALUES_MAX`]): nothing stored, nobody told.
    TooMany,
}

/// How [`Rooms::fill_template`] ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[must_use]
pub enum TemplateFilled {
    /// The template's content was stored as one edit and sent to everyone on the page.
    Written,
    /// The template brought nothing the page lacks: nothing stored, nobody told.
    Unchanged,
    /// The page holds more than one empty paragraph: nothing stored, nobody told.
    NotEmpty,
    /// The page is locked (D-039): nothing stored, nobody told.
    Locked,
}

/// How opening a room went wrong, for a [`Rooms::join`] that fails; it rides inside the returned report.
#[derive(Debug, thiserror::Error)]
enum Error {
    /// The page's journal load finished, but not well: every joiner that shared the load hears the same reason.
    #[error("the page {page} could not be opened from the journal: {reason}")]
    LoadFailed { page: PageId, reason: String },
    /// The load this join was to share ended without an answer; the page is left unopened, so joining again
    /// starts a fresh load.
    #[error("the journal load of page {page} ended before it answered; join again")]
    Interrupted { page: PageId },
    /// Rooms kept closing or retiring under this join faster than it could register; the caller should try again
    /// when the page is quieter.
    #[error("rooms of page {page} kept closing while this session tried to join it; join again")]
    RetriedTooOften { page: PageId },
}

/// Why a room's journal load never finished, shared with the joiners waiting on it.
type LoadOutcome = Result<(), String>;

/// How many times one [`Rooms::join`] may find a room closed under it and try the next one. A join never fails
/// merely for racing a leave or a close — each retry faces a room that is a fresh attempt — so only a page whose
/// rooms fail in a steady stream exhausts this.
const JOIN_TRIES: usize = 8;

/// The rooms of this process, one per page being edited. Cheap to clone-share behind an [`Arc`].
pub struct Rooms<J: Journal> {
    journal: Arc<J>,
    limits: Limits,
    /// Every page whose room is live (opened, or being opened right now). A room nobody is in, or whose opening
    /// failed or closed, is not in here — the journal is the page's truth, this map is only who is meeting now.
    registry: Arc<Mutex<HashMap<PageId, Arc<Room<J>>>>>,
}

impl<J: Journal> Rooms<J> {
    /// Rooms backed by `journal`, grown past nothing the `limits` forbid.
    pub fn new(journal: Arc<J>, limits: Limits) -> Self {
        Self { journal, limits, registry: Arc::new(Mutex::new(HashMap::new())) }
    }

    /// Joins the page's room. The first to join an empty room loads the page from the journal; joins of a room
    /// whose load is still running share that load rather than start another. A load that fails — a stored
    /// update that does not decode or apply, or one that leaves the document waiting for updates the journal
    /// does not hold, is never skipped or papered over — fails every joiner and leaves no room behind, and the
    /// next join tries again. A join that finds the room it entered closed or retired under it tries the next
    /// room, up to [`JOIN_TRIES`] times.
    pub async fn join(&self, page: PageId, user: UserId) -> erris::Result<Session<J>> {
        for _try in 0..JOIN_TRIES {
            let joined = self.join_once(page, user).await;
            match joined {
                TrackedResult::Ok(Some(session)) => return TrackedResult::Ok(session),
                // The room this join had entered closed or retired before it could register. That room is gone
                // from the registry; the next attempt opens or adopts the page's next room.
                TrackedResult::Ok(None) => continue,
                TrackedResult::Err(report) => return TrackedResult::Err(report),
            }
        }
        TrackedResult::Err(Error::RetriedTooOften { page }.into())
    }

    /// Restores `page` to how it read right after edit `seq`, as one new edit authored by `user` (D-020): the page's
    /// room — loaded for this when nobody has the page open — computes, under its edit lock and against the document
    /// it holds at that instant, the smallest edit that makes the page read so, stores it through
    /// [`Journal::append`] filed as a restore of `seq`, and sends it to everyone on the page. An edit queued behind
    /// the lock lands after the restore and merges with it like any concurrent edit. No size limit applies: the limit
    /// binds what a client sends. A failure to store closes the room, as for an edit. Dropping
    /// the call stops none of it: once the room has the restore, it is stored and sent whatever the caller does.
    pub async fn restore(&self, page: PageId, user: UserId, seq: i64) -> erris::Result<Restored> {
        // A number the history lacks names no page to restore: no room is joined for it.
        let loaded = self.journal.load_through(page, seq).await?;
        let Some(updates) = loaded else {
            return TrackedResult::Ok(Restored::NoSuchEdit);
        };
        // The replay, off the runtime and outside any lock.
        let replayed = tokio::task::spawn_blocking(move || crate::replay::state_at(page, &updates))
            .await
            .wrap_report(format_args!("page {page}: the replay through edit {seq} did not finish"))?;
        let target = replayed?;
        // A session of the server's own, counted like any: it keeps the room from retiring until the restore is
        // done. It never sends presence; dropping it leaves as any session does.
        let session = self.join(page, user).await?;
        let restored = session.restore(target, seq).await;
        drop(session);
        match restored {
            Ok(outcome) => TrackedResult::Ok(outcome),
            // Storage unknown: as for an edit, the room closed and the report names why.
            Err(Refusal::NotStored(report)) => TrackedResult::Err(report),
            Err(refusal) => {
                TrackedResult::Err(erris::report!("page {page}: the restore to edit {seq} was refused: {refusal}"))
            }
        }
    }

    /// Writes `append` at the end of `page`, as one edit authored by `user`: the page's room — loaded for this
    /// when nobody has the page open — computes it under its edit lock against the document it holds at that
    /// instant, stores it through [`Journal::append`] and sends it to everyone on the page. The client's limit on
    /// one edit applies. A failure to store closes the room, as for an edit. A block that names where it stood
    /// (`NewBlock::from`) is filed by the journal as a forward to the id the edit gives it, in the edit's transaction,
    /// and takes its threads along there, with those whose marks its text brings (D-035): the pages the blocks left
    /// hear that their comments changed once the edit is stored or its storing is unknown, and this page once it is
    /// stored, whatever became of the caller.
    pub async fn append(&self, page: PageId, user: UserId, append: Append) -> erris::Result<Appended> {
        let session = self.join(page, user).await?;
        let appended = session.write(ServerWrite::Blocks(append)).await;
        drop(session);
        match appended {
            Ok(outcome) => TrackedResult::Ok(outcome),
            // Storage unknown: as for an edit, the room closed and the report names why.
            Err(Refusal::NotStored(report)) => TrackedResult::Err(report),
            // The bytes are a client's, so the client's limit refused them: nothing stored, the room goes on.
            Err(Refusal::TooLarge { limit }) => TrackedResult::Ok(Appended::TooLarge { limit }),
            Err(refusal) => TrackedResult::Err(erris::report!("page {page}: the blocks were refused: {refusal}")),
        }
    }

    /// Writes `header` into `page`, as one edit authored by `user`, exactly as [`Rooms::append`] writes blocks: the
    /// page's room — loaded for this when nobody has the page open — computes it under its edit lock, stores it
    /// through [`Journal::append`] with the tree's copies of the title and the icon, and sends it to everyone on the
    /// page. The client's limit on one edit applies. A failure to store closes the room, as for an edit.
    pub async fn set_header(&self, page: PageId, user: UserId, header: Header) -> erris::Result<Appended> {
        let session = self.join(page, user).await?;
        let appended = session.write(ServerWrite::Header(header)).await;
        drop(session);
        match appended {
            Ok(outcome) => TrackedResult::Ok(outcome),
            // Storage unknown: as for an edit, the room closed and the report names why.
            Err(Refusal::NotStored(report)) => TrackedResult::Err(report),
            // The bytes are a client's, so the client's limit refused them: nothing stored, the room goes on.
            Err(Refusal::TooLarge { limit }) => TrackedResult::Ok(Appended::TooLarge { limit }),
            Err(refusal) => TrackedResult::Err(erris::report!("page {page}: the header was refused: {refusal}")),
        }
    }

    /// Ticks the to-do `block` of `page`, or unticks it, as one edit authored by `user`, exactly as
    /// [`Rooms::set_header`] writes a header: the page's room — loaded for this when nobody has the page open —
    /// reads, under its edit lock and from the document it holds at that instant, whether the block stands and is a
    /// to-do and whether the page is locked, stores the edit through [`Journal::append`] and sends it to everyone on
    /// the page. The client's limit on one edit applies. A failure to store closes the room, as for an edit.
    pub async fn set_checked(&self, page: PageId, user: UserId, block: String, done: bool) -> erris::Result<Checked> {
        let session = self.join(page, user).await?;
        let checked = session.set_checked(block, done).await;
        drop(session);
        match checked {
            Ok(outcome) => TrackedResult::Ok(outcome),
            // Storage unknown: as for an edit, the room closed and the report names why.
            Err(Refusal::NotStored(report)) => TrackedResult::Err(report),
            Err(refusal) => TrackedResult::Err(erris::report!("page {page}: the tick was refused: {refusal}")),
        }
    }

    /// Sets the values of the row `page` (D-052), each property to its value or cleared (`None`), as one edit
    /// authored by `user`, exactly as [`Rooms::set_checked`] writes a tick: the page's room — loaded for this when
    /// nobody has the page open — reads, under its edit lock and from the document it holds at that instant, which
    /// values already read so and whether the page is locked, stores the edit through [`Journal::append`] with the copy
    /// of the values, and sends it to everyone on the page; those who have its database open hear of the row. The
    /// client's limit on one edit applies. A failure to store closes the room, as for an edit.
    pub async fn set_values(
        &self,
        page: PageId,
        user: UserId,
        values: Vec<(String, Option<model::values::Value>)>,
    ) -> erris::Result<ValuesSet> {
        let session = self.join(page, user).await?;
        let set = session.set_values(values).await;
        drop(session);
        match set {
            Ok(outcome) => TrackedResult::Ok(outcome),
            // Storage unknown: as for an edit, the room closed and the report names why.
            Err(Refusal::NotStored(report)) => TrackedResult::Err(report),
            // The bytes are the client's, so the client's limit refused them: nothing stored, the room goes on.
            Err(Refusal::TooLarge { limit }) => TrackedResult::Ok(ValuesSet::TooLarge { limit }),
            Err(refusal) => TrackedResult::Err(erris::report!("page {page}: the values were refused: {refusal}")),
        }
    }

    /// Writes `template` — a template's copy for `page`, a whole state as one Yjs v1 update — into `page` as one edit
    /// authored by `user`, exactly as [`Rooms::set_checked`] writes a tick: the page's room — loaded for this when
    /// nobody has the page open — reads, under its edit lock and from the document it holds at that instant, whether
    /// the page is still empty and unlocked, stores the edit through [`Journal::append`] and sends it to everyone on
    /// the page. No size limit applies, as for a restore: the content is the server's copy, not a client's bytes. A
    /// failure to store closes the room, as for an edit.
    pub async fn fill_template(&self, page: PageId, user: UserId, template: Vec<u8>) -> erris::Result<TemplateFilled> {
        let session = self.join(page, user).await?;
        let filled = session.fill_template(template).await;
        drop(session);
        match filled {
            Ok(outcome) => TrackedResult::Ok(outcome),
            // Storage unknown: as for an edit, the room closed and the report names why.
            Err(Refusal::NotStored(report)) => TrackedResult::Err(report),
            Err(refusal) => TrackedResult::Err(erris::report!("page {page}: the template was refused: {refusal}")),
        }
    }

    /// Marks the text `comment` names in `page` and opens its thread, as one edit by `user` (D-035): the page's room —
    /// loaded for this when nobody has the page open — computes the mark under its edit lock against the document it
    /// holds at that instant, and stores the edit through [`Journal::append`] with the thread and its first comment in
    /// that edit's transaction; then sends it to everyone on the page, the browser that asked included, and tells them
    /// that the page's comments changed. The client's limit on one edit applies. A failure to store closes the room, as
    /// for an edit.
    pub async fn comment_text(&self, page: PageId, user: UserId, comment: TextComment) -> erris::Result<Commented> {
        let session = self.join(page, user).await?;
        let commented = session.comment_text(comment).await;
        drop(session);
        match commented {
            Ok(outcome) => TrackedResult::Ok(outcome),
            // Storage unknown: as for an edit, the room closed and the report names why.
            Err(Refusal::NotStored(report)) => TrackedResult::Err(report),
            Err(refusal) => {
                TrackedResult::Err(erris::report!("page {page}: the comment's mark was refused: {refusal}"))
            }
        }
    }

    /// One attempt at [`Rooms::join`]: `Ok(None)` means the room closed under this join and another room should
    /// be tried; `Err` means the caller's join has failed for a reason a retry would not change.
    async fn join_once(&self, page: PageId, user: UserId) -> erris::Result<Option<Session<J>>> {
        let (room, opening) = match self.enter(page) {
            Enter::Opening(room) => (room, true),
            Enter::Adopted(room) => (room, false),
        };
        // From here this join counts in the room's `live`: the guard returns that count — and retires the room
        // if it was the last — should the join fail from here on or be dropped before a session takes over.
        let mut guard = JoinGuard::new(Arc::clone(&room), opening);
        if opening {
            // Until `room.open()` answers the shared load, this guard also fails the load on this join's behalf
            // — through the `?` below or through the caller dropping this future — so a failed or cancelled load
            // never leaves a room that would poison the page nor strands the joiners sharing it.
            let loaded = room.load_from_journal().await;
            let failure = loaded.err();
            if let Some(report) = failure {
                let reason = report.to_string();
                room.fail_load(&reason);
                return TrackedResult::Err(report);
            }
            room.open();
        } else {
            let opened = room.await_open().await;
            opened?;
        }
        let registered = room.register(user);
        match registered {
            Some(session) => {
                guard.disarm();
                TrackedResult::Ok(Some(session))
            }
            None => TrackedResult::Ok(None),
        }
    }

    /// Tells every session on `page` that its comments changed. Only an open room is told: none is opened or loaded
    /// for it, since whoever opens the page later asks for its comments then. Never waits and never fails: a session
    /// whose queue is full is closed alone, as for any event, and asks again when it rejoins.
    pub fn comments_changed(&self, page: PageId) {
        tell_comments(&self.registry, page);
    }

    /// Tells every session of `members`, on whatever page it is, that their Inbox changed. No room is opened for
    /// it, and a member with no page open hears nothing. Never waits and never fails, as `comments_changed`: a
    /// session whose queue is full is closed alone, and asks again when it rejoins.
    pub fn inbox_changed(&self, members: &[UserId]) {
        if members.is_empty() {
            return;
        }
        // The registry lock is let go before any room's state is locked: the module's lock order.
        let rooms: Vec<Arc<Room<J>>> = {
            let registry = self.registry.lock();
            registry.values().map(Arc::clone).collect()
        };
        for room in rooms {
            room.tell_members(members, &|| Event::Inbox);
        }
    }

    /// Tells every session on the database's page `database` that its rows `rows` changed (D-052), or, past
    /// 500 of them, that any may have. Only an open room is told: none is opened or loaded for it, since
    /// whoever opens the database later reads its rows then. Never waits and never fails, as `comments_changed`.
    pub fn rows_changed(&self, database: PageId, rows: &[PageId]) {
        tell_rows(&self.registry, database, rows);
    }

    /// The limits these rooms were built with.
    pub fn limits(&self) -> Limits {
        self.limits
    }

    /// The journal these rooms store through, for reads that need no room: a page's history and the page at
    /// an edit. Every write still goes through a room.
    pub fn journal(&self) -> &Arc<J> {
        &self.journal
    }

    /// Pages with at least one live session, for tests and diagnostics. A room whose sessions have all been
    /// closed for slowness but not yet dropped still counts: someone holds those sessions, and the room owes
    /// them a live registry entry until they do not.
    pub fn open_pages(&self) -> Vec<PageId> {
        let registry = self.registry.lock();
        let mut pages: Vec<PageId> =
            registry.iter().filter(|(_, room)| room.live_sessions() > 0).map(|(page, _)| *page).collect();
        pages.sort();
        pages
    }

    /// The room for `page` this join enters, taking the registry lock first and the room's state lock second
    /// (the module's lock order). An open room is adopted and counts this joiner at once — so a retirement that
    /// races this one either sees the count and stands down, or has already removed the entry and never meets
    /// this joiner. A missing, retired or closed entry yields a fresh room this joiner must load and open; a
    /// stale closed entry is removed here, which is exact because the entry is this very room, and matches what
    /// the close paths do under this same pair of locks.
    fn enter(&self, page: PageId) -> Enter<J> {
        let mut registry = self.registry.lock();
        let existing = registry.get(&page).map(Arc::clone);
        if let Some(room) = existing {
            let adopted = room.adopt();
            if adopted {
                return Enter::Adopted(room);
            }
            // The entry names a room that has closed or retired: it owes the page nothing and must not be
            // entered. Removing it here is exact — the entry is this very room — and matches what the close
            // paths do under this same pair of locks.
            let names_this = {
                let current = registry.get(&page);
                match current {
                    Some(current) => Arc::ptr_eq(current, &room),
                    None => false,
                }
            };
            if names_this {
                registry.remove(&page);
            }
        }
        // The room counts this joiner as its first live session from its first breath: no step between here and
        // the load can mistake the page for empty and retire it out from under its opener.
        let room = Arc::new_cyclic(|myself| {
            Room::new(page, Arc::clone(&self.journal), self.limits, Arc::clone(&self.registry), Weak::clone(myself))
        });
        registry.insert(page, Arc::clone(&room));
        Enter::Opening(room)
    }
}

/// What [`Rooms::enter`] settled this joiner into.
enum Enter<J: Journal> {
    /// The live room the joiner adopted and already counts it in; it shares that room's load.
    Adopted(Arc<Room<J>>),
    /// A fresh room registered for this joiner, which it must load from the journal and open.
    Opening(Arc<Room<J>>),
}

/// One session's standing inside its room, as long as it may still receive events.
struct Slot {
    user: UserId,
    tx: mpsc::Sender<Event>,
    /// The payload this session last announced; a later joiner is sent it, so newcomers see the cursors that
    /// are already on the page.
    presence: Option<Arc<[u8]>>,
    /// Shared with the session: set when the room closes this session (a queue it let fill, or the room itself
    /// closing), so its later calls answer `Closed` and its `next` ends at `None`.
    closed: Arc<AtomicBool>,
    /// The bytes currently sitting unread in this session's queue; shared between the fan-out side that adds to
    /// it and the session that takes events out. [`Limits::queue_bytes`] bounds it.
    queued: Arc<AtomicUsize>,
}

/// What a room owes its page right now: who is meeting, and whether the room may meet at all. The room's state
/// lock (the module's lock order) guards all of it together, because retirement, closing and entering all read
/// the same three numbers at once.
struct State {
    /// The sessions that may still receive events, by connection.
    slots: HashMap<ConnId, Slot>,
    /// The live [`Session`] values: sessions whose owner has not dropped them, whether or not they still hold a
    /// slot — a session closed for slowness counts until it is dropped, because the room still owes it a place
    /// to call from.
    live: usize,
    /// The edit tasks that have started and not finished. A room with an edit in flight must not be unloaded:
    /// its append may still land in the journal, and a room loaded behind it would diverge from the journal —
    /// that is the interleaving this count exists to make impossible.
    inflight: usize,
    /// Set once the room closed (R4) or retired: no join, no edit, and the registry entry no longer names it.
    closed: bool,
}

/// The room of one page: its document, its sessions, and the journal the edits of every session pass through.
struct Room<J: Journal> {
    page: PageId,
    journal: Arc<J>,
    limits: Limits,
    registry: Arc<Mutex<HashMap<PageId, Arc<Room<J>>>>>,
    /// This room's own handle, for removing the registry entry only while it still names this very room.
    myself: Weak<Room<J>>,
    /// `None` while the opening join loads the page, then the answer every joiner of this room shares.
    loaded: watch::Sender<Option<Arc<LoadOutcome>>>,
    /// A loaded room keeps its receiver alive so the shared answer always has somewhere to land.
    _answer: watch::Receiver<Option<Arc<LoadOutcome>>>,
    /// The single room lock held across apply, journal append and the fan-out that follows: it is what makes
    /// the journal's edit order the document's edit order and the clients' receive order, and what keeps `sync`
    /// from reading an applied-but-unstored edit. It is the only lock this crate holds across a journal call,
    /// and it is never taken while holding the registry or state lock.
    edit_lock: tokio::sync::Mutex<()>,
    /// The page's Yjs document. Every read (sync) is one transaction, so it always sees a whole instant.
    doc: Mutex<Doc>,
    /// The copy of the values the document holds (D-052), as the load or the last edit left it: what an edit's copy is
    /// compared with. Taken only while holding `doc`.
    values: Mutex<Option<serde_json::Value>>,
    state: Mutex<State>,
}

impl<J: Journal> Room<J> {
    fn new(
        page: PageId,
        journal: Arc<J>,
        limits: Limits,
        registry: Arc<Mutex<HashMap<PageId, Arc<Room<J>>>>>,
        myself: Weak<Room<J>>,
    ) -> Self {
        let (loaded, _answer) = watch::channel(None);
        let state = State { slots: HashMap::new(), live: 1, inflight: 0, closed: false };
        Self {
            page,
            journal,
            limits,
            registry,
            myself,
            loaded,
            _answer,
            edit_lock: tokio::sync::Mutex::new(()),
            doc: Mutex::new(Doc::new()),
            values: Mutex::new(None),
            state: Mutex::new(state),
        }
    }

    /// Adopts this room for a joiner counting itself in `live`, under the state lock: true when the room still
    /// stands open. Called with the registry lock held (the module's lock order), which is what lets retirement
    /// and entering never both win for the same room.
    fn adopt(&self) -> bool {
        let mut state = self.state.lock();
        let open = !state.closed;
        if open {
            state.live = state.live.saturating_add(1);
        }
        open
    }

    /// Whether this room still has live session values, for [`Rooms::open_pages`].
    fn live_sessions(&self) -> usize {
        let state = self.state.lock();
        state.live
    }

    /// Loads the page's stored updates and applies them in order to this room's document. An update that does
    /// not decode or apply fails the whole load, and so does a document that ends the load waiting for updates
    /// of its own: a journal missing an update another replica holds is a failure to show, never papered over
    /// by answering with half a page.
    async fn load_from_journal(&self) -> erris::Result<()> {
        let updates = self.journal.load(self.page).await?;
        let loaded: erris::Result<()> = {
            let doc = self.doc.lock();
            let mut outcome = TrackedResult::Ok(());
            // A transaction per stored update, as each was applied live: see [`crate::state_at`] for why.
            for (number, update) in updates.iter().enumerate() {
                let decoded = Update::decode_v1(update)
                    .wrap_report(format_args!("page {} holds stored update #{number} that does not decode", self.page));
                let decoded = match decoded {
                    TrackedResult::Ok(decoded) => decoded,
                    TrackedResult::Err(report) => {
                        outcome = TrackedResult::Err(report);
                        break;
                    }
                };
                let applied = doc
                    .transact_mut()
                    .apply_update(decoded)
                    .wrap_report(format_args!("page {} holds stored update #{number} that does not apply", self.page));
                let failed = applied.err();
                if let Some(report) = failed {
                    outcome = TrackedResult::Err(report);
                    break;
                }
            }
            let txn = doc.transact();
            // `has_missing_updates` (yrs-0.28.2/src/transaction.rs:286, on the `ReadTxn` trait) is exactly the
            // question here: it reports `store.pending` — structs whose dependencies the document lacks — and
            // `store.pending_ds` — a delete set whose blocks are missing (yrs-0.28.2/src/store.rs:87, :98).
            // A document loaded with either pending is not the page the journal describes.
            let pending = txn.has_missing_updates();
            if pending && outcome.is_ok() {
                let report = erris::report!(format!(
                    "page {} loads to a document left waiting for updates its journal does not hold",
                    self.page
                ));
                outcome = TrackedResult::Err(report);
            }
            *self.values.lock() = crate::values::values_copy(&txn);
            outcome
        };
        loaded
    }

    /// Publishes the load's success to every joiner sharing this room.
    fn open(&self) {
        self.loaded.send(Some(Arc::new(Ok(())))).ok();
    }

    /// Publishes the load's failure to every joiner sharing this room and closes the room, so the waiters hear
    /// the reason and the next join opens a fresh room and retries. Only the first reason counts — a load, and a
    /// room, answer once.
    fn fail_load(&self, reason: &str) {
        let reason = reason.to_string();
        let first = self.loaded.send_if_modified(|answer| {
            let free = answer.is_none();
            if free {
                *answer = Some(Arc::new(Err(reason)));
            }
            free
        });
        if first {
            self.close("the page could not be opened from the journal");
        }
    }

    /// Waits for this room's load to answer, and takes its verdict: `Ok` once the document holds the page,
    /// an error that names why it never will.
    async fn await_open(&self) -> erris::Result<()> {
        let mut answer = self.loaded.subscribe();
        let waited = answer.wait_for(Option::is_some).await.map(drop);
        if waited.is_err() {
            return TrackedResult::Err(Error::Interrupted { page: self.page }.into());
        }
        let outcome = answer.borrow_and_update().clone();
        let outcome = match outcome {
            Some(outcome) => outcome,
            None => return TrackedResult::Err(Error::Interrupted { page: self.page }.into()),
        };
        match outcome.as_ref() {
            Ok(()) => TrackedResult::Ok(()),
            Err(reason) => TrackedResult::Err(Error::LoadFailed { page: self.page, reason: reason.clone() }.into()),
        }
    }

    /// Opens a session in this room, once its load has answered `Ok`; `None` when the room closed or retired
    /// under this join and the joiner should try the page's next room. The registration and the greeting — this
    /// room's sessions' last presences, queued to the newcomer — happen under one state lock, so no `Presence`
    /// or `Left` fanned out afterwards can land in the newcomer's queue before its greeting, and a presence
    /// landing between the two can neither double up nor go unseen.
    fn register(self: &Arc<Self>, user: UserId) -> Option<Session<J>> {
        let conn = ConnId(NEXT_CONN.fetch_add(1, Ordering::Relaxed));
        let (tx, rx) = mpsc::channel(self.limits.queue.max(1));
        let closed = Arc::new(AtomicBool::new(false));
        let queued = Arc::new(AtomicUsize::new(0));
        let mut state = self.state.lock();
        if state.closed {
            return None;
        }
        let mut greeting: Vec<Event> = Vec::new();
        for (other, slot) in state.slots.iter() {
            let payload = slot.presence.clone();
            if let Some(payload) = payload {
                greeting.push(Event::Presence { conn: *other, user: slot.user, payload });
            }
        }
        let slot =
            Slot { user, tx: tx.clone(), presence: None, closed: Arc::clone(&closed), queued: Arc::clone(&queued) };
        state.slots.insert(conn, slot);
        // A newcomer whose own greeting does not fit its queue is born behind and closes exactly as any client
        // that fills its queue does — `Left` to the others included.
        self.deliver_all_locked(&mut state, conn, &greeting);
        drop(state);
        Some(Session { room: Arc::clone(self), conn, user, rx, closed, queued })
    }

    /// The whole life of one edit, in its own task: apply, then store, then tell, under the edit lock. Dropping
    /// whoever awaited [`Session::edit`] stops none of it.
    async fn store_edit(
        self: Arc<Self>,
        conn: ConnId,
        user: UserId,
        mine: Arc<AtomicBool>,
        update: Vec<u8>,
    ) -> Result<(), Refusal> {
        let _edit = self.edit_lock.lock().await;
        // Enough may have happened while the lock was waited for: this session closed, or the room with it.
        let live = self.live(&mine);
        if live.is_err() {
            return Err(Refusal::Closed);
        }
        // Declared after the lock's guard, so it goes first: an edit that ends anywhere but at its answer (a
        // panic under it) closes the room while the lock is still held, before any waiter can read a document
        // that may be ahead of the journal.
        let mut unfinished = CloseUnlessFinished { room: &self, armed: true };
        self.apply_and_store(conn, user, update, Filed::default(), &mut unfinished).await
    }

    /// The whole life of one restore, in its own task, as [`store_edit`] runs an edit: the revert is computed
    /// against the document under the same edit lock, and the edit it computes rides the one store path. A
    /// revert that changes nothing stores nothing and tells nobody; one that cannot be computed left the
    /// document untouched and the room open.
    async fn store_restore(
        self: Arc<Self>,
        conn: ConnId,
        user: UserId,
        mine: Arc<AtomicBool>,
        target: Vec<u8>,
        restored_from: i64,
    ) -> Result<Restored, Refusal> {
        let _edit = self.edit_lock.lock().await;
        // Enough may have happened while the lock was waited for: this session closed, or the room with it.
        let live = self.live(&mine);
        if live.is_err() {
            return Err(Refusal::Closed);
        }
        let mut unfinished = CloseUnlessFinished { room: &self, armed: true };
        // The page as the room holds it at this instant — the very document the revert's edit will apply to.
        let current = {
            let doc = self.doc.lock();
            let txn = doc.transact();
            txn.encode_state_as_update_v1(&StateVector::default())
        };
        let reverted = crate::revert::revert_update(&current, &target);
        match reverted {
            TrackedResult::Err(report) => {
                unfinished.armed = false;
                tracing::error!(
                    page = %self.page,
                    error = %report,
                    "a restore could not be computed; nothing was stored"
                );
                Err(Refusal::Malformed)
            }
            TrackedResult::Ok(None) => {
                unfinished.armed = false;
                Ok(Restored::Unchanged)
            }
            TrackedResult::Ok(Some(edit)) => {
                let filed = Filed { restored_from: Some(restored_from), ..Filed::default() };
                self.apply_and_store(conn, user, edit, filed, &mut unfinished).await?;
                Ok(Restored::Changed)
            }
        }
    }

    /// The whole life of one server write into the page (blocks, or the header), in its own task, as
    /// [`Room::store_restore`] runs a restore: the edit is computed against the document under the same edit lock
    /// and rides the one store path, under the client's limit, since the write arrives as the client's own
    /// request. A write that writes nothing stores nothing and tells nobody; one past the limit is refused whole
    /// and leaves the room open; one that cannot be computed left the document untouched and the room open.
    async fn store_write(
        self: Arc<Self>,
        conn: ConnId,
        user: UserId,
        mine: Arc<AtomicBool>,
        write: ServerWrite,
    ) -> Result<Appended, Refusal> {
        let _edit = self.edit_lock.lock().await;
        // Enough may have happened while the lock was waited for: this session closed, or the room with it.
        let live = self.live(&mine);
        if live.is_err() {
            return Err(Refusal::Closed);
        }
        let mut unfinished = CloseUnlessFinished { room: &self, armed: true };
        // The page as the room holds it at this instant — the very document the blocks' edit will apply to.
        let current = {
            let doc = self.doc.lock();
            let txn = doc.transact();
            txn.encode_state_as_update_v1(&StateVector::default())
        };
        // The edit, and the forwards of the blocks it wrote that a move took: a header files none.
        let written: erris::Result<Option<(Vec<u8>, Vec<Forward>)>> = match &write {
            ServerWrite::Blocks(append) => {
                crate::append::append_update(&current, append).map(|edit| {
                    edit.map(|edit| {
                        let forwards = forwards_of(append, &edit.ids);
                        (edit.update, forwards)
                    })
                })
            }
            ServerWrite::Header(header) => {
                crate::header::header_update(&current, header).map(|update| update.map(|update| (update, Vec::new())))
            }
        };
        match written {
            TrackedResult::Err(report) => {
                unfinished.armed = false;
                tracing::error!(
                    page = %self.page,
                    error = %report,
                    "the write could not be computed; nothing was stored"
                );
                Err(Refusal::Malformed)
            }
            TrackedResult::Ok(None) => {
                unfinished.armed = false;
                Ok(Appended::Unchanged)
            }
            TrackedResult::Ok(Some((edit, forwards))) => {
                // The client's bytes, the client's limit; the comparison bound to a local, as the crate's rule.
                let limit = self.limits.max_update_bytes;
                let past = edit.len() > limit;
                if past {
                    unfinished.armed = false;
                    return Err(Refusal::TooLarge { limit });
                }
                let filed = Filed { forwards: &forwards, ..Filed::default() };
                let stored = self.apply_and_store(conn, user, edit, filed, &mut unfinished).await;
                // A move takes the blocks' threads along in the edit's transaction (D-035): the pages they left hear it
                // whether it was stored or that is unknown, since asking once too often costs one read; this page
                // hears it once stored, and a room closed on doubt sends its sessions to load everything anew. Told
                // here, not by the caller: this task runs on when the request that asked for it is gone.
                let doubt = matches!(stored, Err(Refusal::NotStored(_)));
                let reached = stored.is_ok() || doubt;
                if reached {
                    let left: HashSet<PageId> =
                        forwards.iter().map(|forward| forward.from_page).filter(|from| *from != self.page).collect();
                    for page in left {
                        tell_comments(&self.registry, page);
                    }
                }
                if stored.is_ok() && !forwards.is_empty() {
                    self.tell_all(&|| Event::Comments);
                }
                stored?;
                Ok(Appended::Written)
            }
        }
    }

    /// The whole life of one comment on selected text, in its own task, as [`Room::store_write`] runs a write: the
    /// mark is computed against the document under the same edit lock and rides the one store path with its thread,
    /// under the client's limit; everyone on the page then hears that its comments changed. A block that is gone, a
    /// text that reads otherwise, an edit past the limit and a mark that cannot be computed store nothing, tell
    /// nobody, and leave the document untouched and the room open.
    async fn store_comment(
        self: Arc<Self>,
        conn: ConnId,
        user: UserId,
        mine: Arc<AtomicBool>,
        comment: TextComment,
    ) -> Result<Commented, Refusal> {
        let _edit = self.edit_lock.lock().await;
        // Enough may have happened while the lock was waited for: this session closed, or the room with it.
        let live = self.live(&mine);
        if live.is_err() {
            return Err(Refusal::Closed);
        }
        let mut unfinished = CloseUnlessFinished { room: &self, armed: true };
        // The page as the room holds it at this instant — the very document the mark's edit will apply to.
        let current = {
            let doc = self.doc.lock();
            let txn = doc.transact();
            txn.encode_state_as_update_v1(&StateVector::default())
        };
        // The client's request, the client's limit.
        let limit = self.limits.max_update_bytes;
        let marked = crate::mark::mark_update(&current, &comment, limit);
        match marked {
            TrackedResult::Err(report) => {
                unfinished.armed = false;
                tracing::error!(
                    page = %self.page,
                    error = %report,
                    "a comment's mark could not be computed; nothing was stored"
                );
                Err(Refusal::Malformed)
            }
            TrackedResult::Ok(Marked::Gone) => {
                unfinished.armed = false;
                Ok(Commented::Gone)
            }
            TrackedResult::Ok(Marked::TextChanged) => {
                unfinished.armed = false;
                Ok(Commented::TextChanged)
            }
            TrackedResult::Ok(Marked::TooLarge) => {
                unfinished.armed = false;
                Ok(Commented::TooLarge { limit })
            }
            TrackedResult::Ok(Marked::Edit { update, quote }) => {
                // The whole edit, its bookkeeping included; the comparison bound to a local, as the crate's rule.
                let past = update.len() > limit;
                if past {
                    unfinished.armed = false;
                    return Ok(Commented::TooLarge { limit });
                }
                let thread = NewThread {
                    id: comment.thread,
                    comment: comment.comment,
                    block: comment.block,
                    quote,
                    body: comment.body,
                };
                let filed = Filed { comment: Some(&thread), ..Filed::default() };
                self.apply_and_store(conn, user, update, filed, &mut unfinished).await?;
                // Told here, not by the caller: this task runs on when the request that asked for it is gone, and a
                // mark whose thread nobody asks for would stand unlit.
                self.tell_all(&|| Event::Comments);
                Ok(Commented::Written)
            }
        }
    }

    /// The whole life of one tick, in its own task, as [`Room::store_write`] runs a write: the block, its type and the
    /// page's lock are read from the document under the same edit lock, and the edit rides the one store path under
    /// the client's limit. A block that is gone, a page that is locked, a tick already standing and an edit that
    /// cannot be computed store nothing, tell nobody, and leave the document untouched and the room open.
    async fn store_check(
        self: Arc<Self>,
        conn: ConnId,
        user: UserId,
        mine: Arc<AtomicBool>,
        block: String,
        done: bool,
    ) -> Result<Checked, Refusal> {
        let _edit = self.edit_lock.lock().await;
        // Enough may have happened while the lock was waited for: this session closed, or the room with it.
        let live = self.live(&mine);
        if live.is_err() {
            return Err(Refusal::Closed);
        }
        let mut unfinished = CloseUnlessFinished { room: &self, armed: true };
        // The page as the room holds it at this instant — the very document the tick's edit will apply to.
        let current = {
            let doc = self.doc.lock();
            let txn = doc.transact();
            txn.encode_state_as_update_v1(&StateVector::default())
        };
        let checked = crate::check::check_update(&current, &block, done);
        match checked {
            TrackedResult::Err(report) => {
                unfinished.armed = false;
                tracing::error!(page = %self.page, error = %report, "a tick could not be computed; nothing was stored");
                Err(Refusal::Malformed)
            }
            TrackedResult::Ok(Check::Unchanged) => {
                unfinished.armed = false;
                Ok(Checked::Unchanged)
            }
            TrackedResult::Ok(Check::Gone) => {
                unfinished.armed = false;
                Ok(Checked::Gone)
            }
            TrackedResult::Ok(Check::Locked) => {
                unfinished.armed = false;
                Ok(Checked::Locked)
            }
            TrackedResult::Ok(Check::Edit(update)) => {
                // The client's limit, as for every write the server makes for a member; bound to a local, as the
                // crate's rule.
                let limit = self.limits.max_update_bytes;
                let past = update.len() > limit;
                if past {
                    unfinished.armed = false;
                    return Err(Refusal::TooLarge { limit });
                }
                self.apply_and_store(conn, user, update, Filed::default(), &mut unfinished).await?;
                Ok(Checked::Written)
            }
        }
    }

    /// The whole life of one setting of a row's values, in its own task, as [`Room::store_check`] runs a tick: which
    /// values already read so and the page's lock are read from the document under the same edit lock, and the edit
    /// rides the one store path under the client's limit, its copy of the values with it. Values already standing, a
    /// page that is locked and an edit that cannot be computed store nothing, tell nobody, and leave the document
    /// untouched and the room open.
    async fn store_values(
        self: Arc<Self>,
        conn: ConnId,
        user: UserId,
        mine: Arc<AtomicBool>,
        values: Vec<(String, Option<model::values::Value>)>,
    ) -> Result<ValuesSet, Refusal> {
        let _edit = self.edit_lock.lock().await;
        // Enough may have happened while the lock was waited for: this session closed, or the room with it.
        let live = self.live(&mine);
        if live.is_err() {
            return Err(Refusal::Closed);
        }
        let mut unfinished = CloseUnlessFinished { room: &self, armed: true };
        // The page as the room holds it at this instant — the very document the edit will apply to.
        let current = {
            let doc = self.doc.lock();
            let txn = doc.transact();
            txn.encode_state_as_update_v1(&StateVector::default())
        };
        let set = crate::values::values_update(&current, &values);
        match set {
            TrackedResult::Err(report) => {
                unfinished.armed = false;
                tracing::error!(page = %self.page, error = %report, "values could not be computed; nothing was stored");
                Err(Refusal::Malformed)
            }
            TrackedResult::Ok(SetValues::Unchanged) => {
                unfinished.armed = false;
                Ok(ValuesSet::Unchanged)
            }
            TrackedResult::Ok(SetValues::Locked) => {
                unfinished.armed = false;
                Ok(ValuesSet::Locked)
            }
            TrackedResult::Ok(SetValues::TooMany) => {
                unfinished.armed = false;
                Ok(ValuesSet::TooMany)
            }
            TrackedResult::Ok(SetValues::Edit(update)) => {
                // The client's limit, as for every write the server makes for a member; bound to a local, as the
                // crate's rule.
                let limit = self.limits.max_update_bytes;
                let past = update.len() > limit;
                if past {
                    unfinished.armed = false;
                    return Err(Refusal::TooLarge { limit });
                }
                self.apply_and_store(conn, user, update, Filed::default(), &mut unfinished).await?;
                Ok(ValuesSet::Written)
            }
        }
    }

    /// The whole life of one template written into the page, in its own task, as [`Room::store_check`] runs a tick:
    /// whether the page is empty and unlocked is read from the document under the same edit lock, and the edit rides
    /// the one store path with no size limit, as a restore's. A page that holds more, a locked one, a template that
    /// brings nothing and an edit that cannot be computed store nothing, tell nobody, and leave the document untouched
    /// and the room open.
    async fn store_template(
        self: Arc<Self>,
        conn: ConnId,
        user: UserId,
        mine: Arc<AtomicBool>,
        template: Vec<u8>,
    ) -> Result<TemplateFilled, Refusal> {
        let _edit = self.edit_lock.lock().await;
        // Enough may have happened while the lock was waited for: this session closed, or the room with it.
        let live = self.live(&mine);
        if live.is_err() {
            return Err(Refusal::Closed);
        }
        let mut unfinished = CloseUnlessFinished { room: &self, armed: true };
        // The page as the room holds it at this instant — the very document the edit will apply to.
        let current = {
            let doc = self.doc.lock();
            let txn = doc.transact();
            txn.encode_state_as_update_v1(&StateVector::default())
        };
        let filled = crate::template::template_update(&current, &template);
        match filled {
            TrackedResult::Err(report) => {
                unfinished.armed = false;
                tracing::error!(
                    page = %self.page,
                    error = %report,
                    "a template could not be written; nothing was stored"
                );
                Err(Refusal::Malformed)
            }
            TrackedResult::Ok(Fill::Unchanged) => {
                unfinished.armed = false;
                Ok(TemplateFilled::Unchanged)
            }
            TrackedResult::Ok(Fill::NotEmpty) => {
                unfinished.armed = false;
                Ok(TemplateFilled::NotEmpty)
            }
            TrackedResult::Ok(Fill::Locked) => {
                unfinished.armed = false;
                Ok(TemplateFilled::Locked)
            }
            TrackedResult::Ok(Fill::Edit(update)) => {
                self.apply_and_store(conn, user, update, Filed::default(), &mut unfinished).await?;
                Ok(TemplateFilled::Written)
            }
        }
    }

    /// Apply, store, tell — the one path every edit rides, a client's, a restore, a server's write, a comment's
    /// mark and a tick, under the edit lock its caller holds: the difference is only what the edit is filed as.
    async fn apply_and_store(
        &self,
        conn: ConnId,
        user: UserId,
        update: Vec<u8>,
        filed: Filed<'_>,
        unfinished: &mut CloseUnlessFinished<'_, J>,
    ) -> Result<(), Refusal> {
        // Apply first: an update the document cannot take cleanly was never stored, so the room answers
        // `Malformed` and closes its (clean) document away with a reload that cannot lose anything. The
        // document's title and icon are read on both sides of the apply, and its values after it, beside the copy the
        // room keeps, under the same document lock: when this edit changed one, its copy rides to the journal with the
        // edit (D-014, D-021, D-052).
        // Only an update holding a shared type can deepen the document; a keystroke pays for no walk of it.
        let shared = crate::depth::holds_shared_type(&update);
        let (applied, title, icon, values) = {
            let doc = self.doc.lock();
            let mut txn = doc.transact_mut();
            let title_before = document_title(&txn);
            let icon_before = document_icon(&txn);
            let decoded = Update::decode_v1(&update);
            let applied = match decoded {
                Err(_) => Apply::Rejected,
                Ok(decoded) => {
                    let integrated = txn.apply_update(decoded);
                    let failed = integrated.is_err();
                    if failed {
                        Apply::Rejected
                    } else if txn.has_missing_updates() {
                        // The same public read as in [`Room::load_from_journal`] (see the note there): this
                        // update left the document waiting for structs or deletes it lacks — an update whose
                        // dependencies the room does not have. The document can no longer be trusted, and
                        // nothing was stored, so closing it costs a clean reload.
                        Apply::Pending
                    } else {
                        // Before the update the document was at most `SHARED_MAX` deep and the update adds at most
                        // as much (a client's bytes are counted in `check_update`, the server's own writes nest a few
                        // levels), so applying it recursed no deeper than twice that; stored, a deeper document
                        // would let the next edit go deeper still (see `crate::depth`).
                        let deep = shared && crate::depth::live::too_deep(&txn);
                        if deep { Apply::TooDeep } else { Apply::Applied }
                    }
                }
            };
            let title_after = document_title(&txn);
            let icon_after = document_icon(&txn);
            let changed = applied == Apply::Applied && title_before != title_after;
            let title = changed.then(|| model::title::title_copy(&title_after));
            let icon_changed = applied == Apply::Applied && icon_before != icon_after;
            let icon: Option<Option<String>> =
                icon_changed.then(|| icon_after.as_deref().and_then(model::icon::icon_copy));
            let values_after = crate::values::values_copy(&txn);
            let mut kept = self.values.lock();
            let values_changed = applied == Apply::Applied && *kept != values_after;
            let values: Option<Option<serde_json::Value>> = values_changed.then(|| values_after.clone());
            if values_changed {
                *kept = values_after;
            }
            (applied, title, icon, values)
        };
        if applied == Apply::TooDeep {
            self.close("an update nesting shared types deeper than a page may arrived");
            return Err(Refusal::Malformed);
        }
        if applied != Apply::Applied {
            self.close("an update this room could not apply cleanly to its document arrived");
            return Err(Refusal::Malformed);
        }
        // The bytes travel to the journal, and to the others, exactly as the client sent them; the title and
        // icon copies travel with them in the one transaction the journal opens for this edit.
        let meta = EditMeta {
            title: title.as_deref(),
            icon: icon.as_ref().map(|icon| icon.as_deref()),
            values: values.as_ref().map(|values| values.as_ref()),
            restored_from: filed.restored_from,
            forwards: filed.forwards,
            comment: filed.comment,
        };
        let appended = self.journal.append(self.page, user, &update, meta).await;
        let unknown = appended.err();
        if let Some(report) = unknown {
            // The edit sits in the document while whether it is in the journal is unknown — the one doubt
            // first principle says to refuse rather than answer from: close, and let the next join load the
            // page from the journal, the update either in it or not, and a client that never heard an answer
            // free to send it again (a journal tolerates the repeat).
            tracing::error!(
                page = %self.page,
                error = %report,
                "the journal did not store an update this room had already applied; closing the room"
            );
            self.close("the journal did not store an update this room had already applied");
            return Err(Refusal::NotStored(report));
        }
        let stored: Arc<[u8]> = Arc::from(update.as_slice());
        // Under the edit lock still: deliveries of stored edits happen in append order.
        self.fan_out(conn, &move || Event::Edit(Arc::clone(&stored)));
        unfinished.armed = false;
        let shown = title.is_some() || icon.is_some() || values.is_some();
        if shown {
            self.tell_database();
        }
        Ok(())
    }

    /// Tells those who have this page's database open that the row changed (D-052), when the page is a row: the
    /// journal is asked which database that is in a task of its own, so the edit's answer never waits on it and never
    /// fails with it. A failure to ask is logged and tells nobody.
    fn tell_database(&self) {
        let page = self.page;
        let journal = Arc::clone(&self.journal);
        let registry = Arc::clone(&self.registry);
        tokio::spawn(async move {
            let asked = journal.database_of(page).await;
            match asked {
                TrackedResult::Ok(Some(database)) => tell_rows(&registry, database, &[page]),
                TrackedResult::Ok(None) => {}
                TrackedResult::Err(report) => {
                    tracing::warn!(
                        page = %page,
                        error = %report,
                        "the database of an edited page could not be read; nobody was told of its row"
                    );
                }
            }
        });
    }

    /// Stores `payload` as this session's last presence and tells the others.
    fn store_presence(&self, conn: ConnId, user: UserId, payload: Arc<[u8]>) -> Result<(), Refusal> {
        let mut state = self.state.lock();
        let known = state.slots.contains_key(&conn);
        if !known {
            return Err(Refusal::Closed);
        }
        {
            let slot = state.slots.get_mut(&conn);
            if let Some(slot) = slot {
                slot.presence = Some(Arc::clone(&payload));
            }
        }
        let mut targets: Vec<ConnId> = state.slots.keys().copied().filter(|other| *other != conn).collect();
        self.send_locked(&mut state, &mut targets, &move || {
            Event::Presence { conn, user, payload: Arc::clone(&payload) }
        });
        Ok(())
    }

    /// Hands the event `make` builds to every live slot but `except`. Delivery never waits: a queue that
    /// overflows — by event count or by `queue_bytes` — closes that one session and the others hear its `Left`
    /// at once, while the room and the rest go on. All of it happens under the state lock, so every queue
    /// receives the room's events in the order the room made them.
    fn fan_out(&self, except: ConnId, make: &dyn Fn() -> Event) {
        let mut state = self.state.lock();
        let mut targets: Vec<ConnId> = state.slots.keys().copied().filter(|other| *other != except).collect();
        self.send_locked(&mut state, &mut targets, make);
    }

    /// Hands the event `make` builds to every live slot, as [`Room::fan_out`] does but with nobody left out.
    fn tell_all(&self, make: &dyn Fn() -> Event) {
        let mut state = self.state.lock();
        let mut targets: Vec<ConnId> = state.slots.keys().copied().collect();
        self.send_locked(&mut state, &mut targets, make);
    }

    /// Hands the event `make` builds to the live slots of `members` only, as [`Room::tell_all`] does for everyone.
    /// Nothing is made when none of them is here.
    fn tell_members(&self, members: &[UserId], make: &dyn Fn() -> Event) {
        let mut state = self.state.lock();
        let mut targets: Vec<ConnId> =
            state.slots.iter().filter(|(_, slot)| members.contains(&slot.user)).map(|(conn, _)| *conn).collect();
        if targets.is_empty() {
            return;
        }
        self.send_locked(&mut state, &mut targets, make);
    }

    /// Tries `make()` on every conn in `targets`, dropping those the room closes, and then announces each
    /// closed session's `Left` to all the rest. The caller holds the state lock.
    fn send_locked(&self, state: &mut State, targets: &mut Vec<ConnId>, make: &dyn Fn() -> Event) {
        let event = make();
        let round: Vec<ConnId> = std::mem::take(targets);
        let mut closed: Vec<ConnId> = Vec::new();
        for conn in round {
            let arrived = self.deliver_locked(state, conn, &event);
            if arrived {
                targets.push(conn);
            } else {
                closed.push(conn);
            }
        }
        self.announce_locked(state, &mut closed);
    }

    /// Queues `event` for `conn`, or closes it: a queue past `queue` events, or past `queue_bytes` with this
    /// event, is a client that stopped listening — closing it is what bounds memory and cursors. True when the
    /// event arrived. The caller holds the state lock.
    fn deliver_locked(&self, state: &mut State, conn: ConnId, event: &Event) -> bool {
        let known = state.slots.contains_key(&conn);
        if !known {
            return true;
        }
        let bytes = event.queued_bytes();
        let fits = {
            let slot = state.slots.get(&conn);
            let queued = match slot {
                Some(slot) => slot.queued.load(Ordering::Acquire),
                None => return true,
            };
            match queued.checked_add(bytes) {
                Some(total) => total <= self.limits.queue_bytes,
                None => false,
            }
        };
        if !fits {
            self.close_locked(state, conn);
            return false;
        }
        let tx = {
            let slot = state.slots.get(&conn);
            match slot {
                Some(slot) => slot.tx.clone(),
                None => return true,
            }
        };
        let sent = tx.try_send(event.clone());
        if sent.is_err() {
            self.close_locked(state, conn);
            return false;
        }
        let slot = state.slots.get_mut(&conn);
        if let Some(slot) = slot {
            slot.queued.fetch_add(bytes, Ordering::AcqRel);
        }
        true
    }

    /// Queues every event in `events` for `conn` in order, closing it at the first that does not fit, and
    /// announces a `Left` if this is what closed it. The caller holds the state lock.
    fn deliver_all_locked(&self, state: &mut State, conn: ConnId, events: &[Event]) {
        let mut closed: Vec<ConnId> = Vec::new();
        for event in events {
            let arrived = self.deliver_locked(state, conn, event);
            if !arrived {
                closed.push(conn);
                break;
            }
        }
        self.announce_locked(state, &mut closed);
    }

    /// Tells every remaining live slot that each conn in `closed` left — and a slot whose queue is too full to
    /// hear a `Left` is itself too deaf to keep (closed and announced in turn, bounded: every round closes a
    /// slot that was open, and no slot closes twice). A closed session is never left behind as a ghost cursor.
    /// The caller holds the state lock.
    fn announce_locked(&self, state: &mut State, closed: &mut Vec<ConnId>) {
        while let Some(conn) = closed.pop() {
            let targets: Vec<ConnId> = state.slots.keys().copied().collect();
            for other in targets {
                if other == conn {
                    continue;
                }
                let tx = {
                    let slot = state.slots.get(&other);
                    match slot {
                        Some(slot) => slot.tx.clone(),
                        None => continue,
                    }
                };
                let sent = tx.try_send(Event::Left { conn });
                if sent.is_err() {
                    self.close_locked(state, other);
                    closed.push(other);
                }
            }
        }
    }

    /// Closes one session's door under the state lock: its flag answers `Closed` to its calls, and dropping
    /// its sender lets its queue drain and then end. Announcing its `Left`, and returning its live count at
    /// its drop, are the callers' steps.
    fn close_locked(&self, state: &mut State, conn: ConnId) {
        let slot = state.slots.remove(&conn);
        if let Some(slot) = slot {
            slot.closed.store(true, Ordering::Release);
        }
    }

    /// A session value was dropped: it leaves the slots (its last `Left`, if it still held one), gives back its
    /// live count, and the room retires if it has nothing left to keep it. Nothing is written: every
    /// acknowledged edit is already in the journal, so an empty room owes the page nothing.
    fn leave(&self, conn: ConnId) {
        {
            let mut state = self.state.lock();
            let gone = state.slots.remove(&conn).is_some();
            // A slot it no longer holds was closed for slowness — the others already heard its `Left` then,
            // and its drop sends nothing more (R5).
            if gone {
                let mut targets: Vec<ConnId> = state.slots.keys().copied().collect();
                self.send_locked(&mut state, &mut targets, &move || Event::Left { conn });
            }
            state.live = state.live.saturating_sub(1);
        }
        self.try_retire();
    }

    /// The room failed: it closed for every session — their queues drain what is in them, then end, and their
    /// calls answer `Closed` — and the page's entry goes, while it still names this room, so the next join
    /// reloads it from the journal, which is the one thing the room still trusts.
    fn close(&self, reason: &str) {
        {
            let mut registry = self.registry.lock();
            let mut state = self.state.lock();
            if state.closed {
                return;
            }
            state.closed = true;
            let slots: Vec<Slot> = state.slots.drain().map(|(_, slot)| slot).collect();
            for slot in slots {
                slot.closed.store(true, Ordering::Release);
            }
            let names_this = {
                let current = registry.get(&self.page);
                match current {
                    Some(current) => Weak::ptr_eq(&self.myself, &Arc::downgrade(current)),
                    None => false,
                }
            };
            if names_this {
                registry.remove(&self.page);
            }
        }
        tracing::error!(
            page = %self.page,
            "the co-editing room of this page closed: {reason}; the next join reloads the page from the journal"
        );
    }

    /// A live count or an edit task gave back its hold: retire the room if nothing is left to keep it. One
    /// step, under the registry lock and then the state lock (the module's lock order): mark it closed, and
    /// remove the registry entry only while it still names this very room — a successor inserted meanwhile is
    /// never removed by mistake.
    fn try_retire(&self) {
        let mut registry = self.registry.lock();
        let mut state = self.state.lock();
        let idle = state.live == 0 && state.inflight == 0 && !state.closed;
        if idle {
            state.closed = true;
        }
        drop(state);
        if idle {
            let names_this = {
                let current = registry.get(&self.page);
                match current {
                    Some(current) => Weak::ptr_eq(&self.myself, &Arc::downgrade(current)),
                    None => false,
                }
            };
            if names_this {
                registry.remove(&self.page);
            }
        }
    }

    /// Whether this session may still act: its own door and the room's must both stand.
    fn live(&self, mine: &AtomicBool) -> Result<(), Refusal> {
        let closed_here = mine.load(Ordering::Acquire);
        let state = self.state.lock();
        let closed_room = state.closed;
        drop(state);
        if closed_here || closed_room {
            return Err(Refusal::Closed);
        }
        Ok(())
    }
}

/// The forwards of an append (D-022): each block that names where it stood, paired with the id the edit gave it,
/// in the blocks' order, with the threads its text and its cells mark (D-035). A thread an earlier block of the edit
/// already claimed is left out, so that one thread goes to one place; a block written fresh files nothing and claims
/// nothing. One pass over the moved texts, as the append itself takes.
fn forwards_of(append: &Append, ids: &[String]) -> Vec<Forward> {
    let mut claimed: HashSet<ThreadId> = HashSet::new();
    let mut forwards = Vec::new();
    for (block, id) in append.blocks.iter().zip(ids) {
        let Some((from_page, from_block)) = block.from.clone() else {
            continue;
        };
        let cells = block.table.iter().flat_map(|table| &table.rows).flat_map(|row| &row.cells);
        let texts = std::iter::once(block.html.as_str()).chain(cells.map(|cell| cell.html.as_str()));
        let mut marks = Vec::new();
        for text in texts {
            for thread in model::inline::marks_of(text) {
                let fresh = claimed.insert(thread);
                if fresh {
                    marks.push(thread);
                }
            }
        }
        forwards.push(Forward { from_page, from_block, to_block: id.clone(), marks });
    }
    forwards
}

/// Tells every session on `page` that its comments changed, when a room holds the page; see
/// [`Rooms::comments_changed`]. Takes the registry lock alone and lets it go before the room's state lock: the module's
/// lock order.
fn tell_comments<J: Journal>(registry: &Mutex<HashMap<PageId, Arc<Room<J>>>>, page: PageId) {
    let room = {
        let registry = registry.lock();
        registry.get(&page).map(Arc::clone)
    };
    if let Some(room) = room {
        room.tell_all(&|| Event::Comments);
    }
}

/// The most rows one [`Event::Rows`] names: past them it names none, and the client reads them all.
const ROWS_TOLD_MAX: usize = 500;

/// Tells every session on the database's page that its rows changed, when a room holds the page; see
/// [`Rooms::rows_changed`]. Takes the registry lock alone and lets it go before the room's state lock: the module's
/// lock order.
fn tell_rows<J: Journal>(registry: &Mutex<HashMap<PageId, Arc<Room<J>>>>, database: PageId, rows: &[PageId]) {
    let room = {
        let registry = registry.lock();
        registry.get(&database).map(Arc::clone)
    };
    let Some(room) = room else {
        return;
    };
    let named: Arc<[PageId]> = if rows.len() > ROWS_TOLD_MAX { Arc::from([]) } else { Arc::from(rows) };
    room.tell_all(&|| Event::Rows(Arc::clone(&named)));
}

/// What an edit is filed as, beside its bytes and the copies the room reads from it: nothing for a client's own.
#[derive(Default)]
struct Filed<'a> {
    restored_from: Option<i64>,
    forwards: &'a [Forward],
    comment: Option<&'a NewThread>,
}

/// What the server writes into a page as one edit by a member, through [`Room::store_write`]: blocks moved in
/// ([`Rooms::append`]), or the title and icon set from the page tree ([`Rooms::set_header`]).
enum ServerWrite {
    Blocks(Append),
    Header(Header),
}

/// Whether an apply left the room's document trustworthy.
#[derive(PartialEq, Eq)]
enum Apply {
    Applied,
    /// The update was rejected outright; the document is unchanged.
    Rejected,
    /// The apply integrated something but left the document waiting for updates it lacks — a page the journal
    /// no longer describes.
    Pending,
    /// The update applied cleanly but left a live shared type deeper than [`crate::depth::SHARED_MAX`]: a page whose
    /// next deletion could overflow the stack, never stored.
    TooDeep,
}

/// Closes the room when an edit ends without reaching its answer; see [`Room::store_edit`].
struct CloseUnlessFinished<'a, J: Journal> {
    room: &'a Room<J>,
    armed: bool,
}

impl<J: Journal> Drop for CloseUnlessFinished<'_, J> {
    fn drop(&mut self) {
        if self.armed {
            self.room.close("an edit of this page ended without an answer");
        }
    }
}

/// Holds a room's in-flight count for one edit task and returns it when the task ends, in every direction —
/// answer, refusal, panic — so retirement never passes a room whose append may still land.
struct EditGuard<J: Journal> {
    room: Arc<Room<J>>,
}

impl<J: Journal> EditGuard<J> {
    /// Counts the edit from before its task exists: the room cannot be retired, and its page reloaded behind
    /// it, between here and the guard's drop — also when the task is dropped without ever running.
    fn new(room: Arc<Room<J>>) -> Self {
        let mut state = room.state.lock();
        state.inflight = state.inflight.saturating_add(1);
        drop(state);
        Self { room }
    }
}

impl<J: Journal> Drop for EditGuard<J> {
    fn drop(&mut self) {
        let mut state = self.room.state.lock();
        state.inflight = state.inflight.saturating_sub(1);
        drop(state);
        self.room.try_retire();
    }
}

/// Stands a join's place in its room until a session takes it over: on any other end — an error, or the caller
/// dropping the join — it answers a load the opening join never answered (so its waiters go free and the page
/// is left unopened), gives the live count back, and lets an emptied room retire.
struct JoinGuard<J: Journal> {
    room: Arc<Room<J>>,
    opening: bool,
    armed: bool,
}

impl<J: Journal> JoinGuard<J> {
    fn new(room: Arc<Room<J>>, opening: bool) -> Self {
        Self { room, opening, armed: true }
    }

    fn disarm(&mut self) {
        self.armed = false;
    }
}

impl<J: Journal> Drop for JoinGuard<J> {
    fn drop(&mut self) {
        if !self.armed {
            return;
        }
        if self.opening {
            self.room.fail_load("the join that opened this room ended before its journal load answered");
        }
        let mut state = self.room.state.lock();
        state.live = state.live.saturating_sub(1);
        drop(state);
        self.room.try_retire();
    }
}

/// The page document's root text that holds its title — the title's truth (D-014), the name the web editor
/// gives it ([`model::title`] keeps the copy the tree shows).
const TITLE_ROOT: &str = "title";

/// The string of the document's root text [`TITLE_ROOT`], read through the given transaction. This reads and
/// creates nothing: a document without that root answers `None` from [`ReadTxn::get_text`] — never an
/// inserted root — and reads here as the empty string, so a page never titled costs the room no update.
fn document_title<R: ReadTxn>(txn: &R) -> String {
    match txn.get_text(TITLE_ROOT) {
        Some(title) => title.get_string(txn),
        None => String::new(),
    }
}

/// The page document's root map of page-wide fields, and its key holding the page's icon — the icon's truth
/// (D-021), the names the web editor gives them ([`model::icon`] keeps the copy the tree shows).
const PAGE_ROOT: &str = "page";
const ICON_KEY: &str = "icon";

/// The document's icon: the string under [`ICON_KEY`] of the root map [`PAGE_ROOT`], read through the given
/// transaction. Like [`document_title`] it reads and creates nothing; no root, no key, or a value that is not
/// a string all read as `None`.
fn document_icon<R: ReadTxn>(txn: &R) -> Option<String> {
    let root = txn.get_map(PAGE_ROOT);
    match root {
        None => None,
        Some(map) => {
            let held = map.get(txn, ICON_KEY);
            match held {
                Some(Out::Any(Any::String(icon))) => Some(icon.to_string()),
                _ => None,
            }
        }
    }
}

/// Whether these bytes are exactly one well-formed Yjs update (v1): a whole update, and nothing after its
/// end. Bytes trailing the update are as malformed as bytes failing to parse it — a client that sends an
/// update plus junk has produced no update a reader will ever rebuild, and the junk must not be journalled.
/// Nothing of the decoded form outlives this call.
fn check_update(update: &[u8]) -> Result<(), Refusal> {
    // Before yrs decodes anything: a plain value nested too deep overflows its decoder's stack, and shared types nested
    // too deep overflow its deletion's, either aborting the server.
    let deep = crate::depth::too_deep(update);
    if deep {
        return Err(Refusal::Malformed);
    }
    let mut decoder = DecoderV1::new(Cursor::new(update));
    let decoded = Update::decode(&mut decoder);
    let malformed = decoded.is_err();
    if malformed {
        return Err(Refusal::Malformed);
    }
    let trailing = holds_trailing_bytes(&mut decoder);
    if trailing {
        return Err(Refusal::Malformed);
    }
    Ok(())
}

/// Whether `decoder`'s cursor still holds bytes past what was decoded. Once a decoder owns the cursor, yrs
/// 0.28 hands its unread tail back only through `Decoder::read_to_end`, which returns exactly the bytes the
/// cursor has not consumed — so a non-empty rest is `has_content` answered, without a re-encode.
fn holds_trailing_bytes<D: Decoder>(decoder: &mut D) -> bool {
    let rest = decoder.read_to_end();
    match rest {
        Ok(bytes) => !bytes.is_empty(),
        // A decoder that cannot even say what it has left has not earned the trust of `Ok`.
        Err(_err) => true,
    }
}

/// One client's place in a page's room. Dropping it leaves the room: the others get [`Event::Left`] (unless it
/// was already closed for slowness, which they already heard), and a room nobody is in is unloaded — the
/// journal holds every acknowledged edit, so leaving writes nothing.
pub struct Session<J: Journal> {
    room: Arc<Room<J>>,
    conn: ConnId,
    user: UserId,
    rx: mpsc::Receiver<Event>,
    closed: Arc<AtomicBool>,
    queued: Arc<AtomicUsize>,
}

impl<J: Journal> Session<J> {
    /// This connection's number inside its room.
    pub fn conn(&self) -> ConnId {
        self.conn
    }

    /// The update that brings a client holding `client_state` (a Yjs state vector, v1) up to the room's state,
    /// and the room's own state vector, both read at one instant: the diff answers exactly that vector, and a
    /// client already holding everything gets an update that changes nothing.
    ///
    /// Takes the room's edit lock: a sync must never answer from a document that holds an edit the journal has
    /// not acknowledged yet, so it waits behind an append exactly as the next editor does.
    pub async fn sync(&self, client_state: &[u8]) -> Result<SyncReply, Refusal> {
        let live = self.room.live(&self.closed);
        if live.is_err() {
            return Err(Refusal::Closed);
        }
        if client_state.len() > self.room.limits.max_update_bytes {
            return Err(Refusal::TooLarge { limit: self.room.limits.max_update_bytes });
        }
        let mut decoder = DecoderV1::new(Cursor::new(client_state));
        let decoded = StateVector::decode(&mut decoder);
        let wanted = match decoded {
            Ok(wanted) => wanted,
            Err(_err) => return Err(Refusal::Malformed),
        };
        // The same rule as [`check_update`]'s: a state vector with bytes after its end is no state vector.
        let trailing = holds_trailing_bytes(&mut decoder);
        if trailing {
            return Err(Refusal::Malformed);
        }
        let _edit = self.room.edit_lock.lock().await;
        // The edit this sync waited behind may have closed the room, leaving a document the journal does not
        // vouch for: answer from it never.
        let still_live = self.room.live(&self.closed);
        if still_live.is_err() {
            return Err(Refusal::Closed);
        }
        let reply = {
            let doc = self.room.doc.lock();
            let txn = doc.transact();
            SyncReply { update: txn.encode_state_as_update_v1(&wanted), state: txn.state_vector().encode_v1() }
        };
        Ok(reply)
    }

    /// Takes one edit (a Yjs update, v1) from this client. `Ok` means stored: the journal acknowledged this
    /// exact update, the room's document had taken it before that, and only then did the others hear of it. A
    /// refusal stored nothing and told nobody — except that an unknown storage ([`Refusal::NotStored`]) or an
    /// update the document could not take cleanly closes the room, because its document can no longer be
    /// trusted. Dropping this future does not stop work the room has started: the apply, the append and the
    /// telling run to their end in a task of their own, and an answer may have been made to no one. Requires a
    /// tokio runtime to be running this future.
    pub async fn edit(&self, update: Vec<u8>) -> Result<(), Refusal> {
        let live = self.room.live(&self.closed);
        if live.is_err() {
            return Err(Refusal::Closed);
        }
        if update.len() > self.room.limits.max_update_bytes {
            return Err(Refusal::TooLarge { limit: self.room.limits.max_update_bytes });
        }
        // Check the bytes before the room takes anything: the check is a function of its own on purpose, since
        // a decoded update is not `Send`, and keeping only the raw bytes past the spawn below keeps the task
        // sendable. The same immutable bytes are decoded again for the apply.
        let checked = check_update(&update);
        if checked.is_err() {
            return Err(Refusal::Malformed);
        }
        let inflight = EditGuard::new(Arc::clone(&self.room));
        let task_room = Arc::clone(&self.room);
        let mine = Arc::clone(&self.closed);
        let conn = self.conn;
        let user = self.user;
        let task = tokio::spawn(async move {
            let _inflight = inflight;
            task_room.store_edit(conn, user, mine, update).await
        });
        let done = task.await;
        match done {
            Ok(answer) => answer,
            // The task died mid-edit and closed the room on its way, under the edit lock; or the runtime is
            // going down and it never ran. Either way there is no answer to give but that nothing is known.
            Err(_) => Err(Refusal::Closed),
        }
    }

    /// Runs a restore to the state `target` (a whole state as a Yjs v1 update) in a task of its own, as
    /// [`Session::edit`] runs an edit: dropping this future stops none of it. No size limit applies — the
    /// restore is computed from the journal's own history, and the limit binds what a client sends (D-020).
    async fn restore(&self, target: Vec<u8>, restored_from: i64) -> Result<Restored, Refusal> {
        let live = self.room.live(&self.closed);
        if live.is_err() {
            return Err(Refusal::Closed);
        }
        let inflight = EditGuard::new(Arc::clone(&self.room));
        let task_room = Arc::clone(&self.room);
        let mine = Arc::clone(&self.closed);
        let conn = self.conn;
        let user = self.user;
        let task = tokio::spawn(async move {
            let _inflight = inflight;
            task_room.store_restore(conn, user, mine, target, restored_from).await
        });
        let done = task.await;
        match done {
            Ok(answer) => answer,
            // The task died mid-restore and closed the room on its way, under the edit lock; or the runtime is
            // going down and it never ran. Either way there is no answer to give but that nothing is known.
            Err(_) => Err(Refusal::Closed),
        }
    }

    /// Runs `write` in a task of its own, as [`Session::restore`] runs a restore: dropping this
    /// future stops none of it. The client's limit applies — the edit past it is refused, nothing stored, and
    /// the room goes on.
    async fn write(&self, write: ServerWrite) -> Result<Appended, Refusal> {
        let live = self.room.live(&self.closed);
        if live.is_err() {
            return Err(Refusal::Closed);
        }
        let inflight = EditGuard::new(Arc::clone(&self.room));
        let task_room = Arc::clone(&self.room);
        let mine = Arc::clone(&self.closed);
        let conn = self.conn;
        let user = self.user;
        let task = tokio::spawn(async move {
            let _inflight = inflight;
            task_room.store_write(conn, user, mine, write).await
        });
        let done = task.await;
        match done {
            Ok(answer) => answer,
            // The task died mid-write and closed the room on its way, under the edit lock; or the runtime is
            // going down and it never ran. Either way there is no answer to give but that nothing is known.
            Err(_) => Err(Refusal::Closed),
        }
    }

    /// Runs a tick in a task of its own, as [`Session::write`] runs a write: dropping this future stops none of it.
    async fn set_checked(&self, block: String, done: bool) -> Result<Checked, Refusal> {
        let live = self.room.live(&self.closed);
        if live.is_err() {
            return Err(Refusal::Closed);
        }
        let inflight = EditGuard::new(Arc::clone(&self.room));
        let task_room = Arc::clone(&self.room);
        let mine = Arc::clone(&self.closed);
        let conn = self.conn;
        let user = self.user;
        let task = tokio::spawn(async move {
            let _inflight = inflight;
            task_room.store_check(conn, user, mine, block, done).await
        });
        let done = task.await;
        match done {
            Ok(answer) => answer,
            // The task died mid-write and closed the room on its way, under the edit lock; or the runtime is
            // going down and it never ran. Either way there is no answer to give but that nothing is known.
            Err(_) => Err(Refusal::Closed),
        }
    }

    /// Runs a setting of values in a task of its own, as [`Session::set_checked`] runs a tick: dropping this future
    /// stops none of it.
    async fn set_values(&self, values: Vec<(String, Option<model::values::Value>)>) -> Result<ValuesSet, Refusal> {
        let live = self.room.live(&self.closed);
        if live.is_err() {
            return Err(Refusal::Closed);
        }
        let inflight = EditGuard::new(Arc::clone(&self.room));
        let task_room = Arc::clone(&self.room);
        let mine = Arc::clone(&self.closed);
        let conn = self.conn;
        let user = self.user;
        let task = tokio::spawn(async move {
            let _inflight = inflight;
            task_room.store_values(conn, user, mine, values).await
        });
        let done = task.await;
        match done {
            Ok(answer) => answer,
            // The task died mid-write and closed the room on its way, under the edit lock; or the runtime is
            // going down and it never ran. Either way there is no answer to give but that nothing is known.
            Err(_) => Err(Refusal::Closed),
        }
    }

    /// Runs a template's write in a task of its own, as [`Session::set_checked`] runs a tick: dropping this future
    /// stops none of it.
    async fn fill_template(&self, template: Vec<u8>) -> Result<TemplateFilled, Refusal> {
        let live = self.room.live(&self.closed);
        if live.is_err() {
            return Err(Refusal::Closed);
        }
        let inflight = EditGuard::new(Arc::clone(&self.room));
        let task_room = Arc::clone(&self.room);
        let mine = Arc::clone(&self.closed);
        let conn = self.conn;
        let user = self.user;
        let task = tokio::spawn(async move {
            let _inflight = inflight;
            task_room.store_template(conn, user, mine, template).await
        });
        let done = task.await;
        match done {
            Ok(answer) => answer,
            // The task died mid-write and closed the room on its way, under the edit lock; or the runtime is
            // going down and it never ran. Either way there is no answer to give but that nothing is known.
            Err(_) => Err(Refusal::Closed),
        }
    }

    /// Runs `comment` in a task of its own, as [`Session::write`] runs a write: dropping this future stops none of
    /// it. The client's limit applies — the mark past it is refused, nothing stored, and the room goes on.
    async fn comment_text(&self, comment: TextComment) -> Result<Commented, Refusal> {
        let live = self.room.live(&self.closed);
        if live.is_err() {
            return Err(Refusal::Closed);
        }
        let inflight = EditGuard::new(Arc::clone(&self.room));
        let task_room = Arc::clone(&self.room);
        let mine = Arc::clone(&self.closed);
        let conn = self.conn;
        let user = self.user;
        let task = tokio::spawn(async move {
            let _inflight = inflight;
            task_room.store_comment(conn, user, mine, comment).await
        });
        let done = task.await;
        match done {
            Ok(answer) => answer,
            // The task died mid-write and closed the room on its way, under the edit lock; or the runtime is
            // going down and it never ran. Either way there is no answer to give but that nothing is known.
            Err(_) => Err(Refusal::Closed),
        }
    }

    /// Tells the others where this client is; the payload is opaque to the server and becomes this session's
    /// last presence, which a later joiner is sent.
    // The crate's contract fixes this as `async`: the server's driver awaits it like every other room call.
    // Presence is memory and fan-out only — it is never stored — so there is nothing to await yet.
    #[expect(clippy::unused_async, reason = "the public surface of this crate fixes `sync` and `presence` as async")]
    pub async fn presence(&self, payload: Vec<u8>) -> Result<(), Refusal> {
        let live = self.room.live(&self.closed);
        if live.is_err() {
            return Err(Refusal::Closed);
        }
        if payload.len() > self.room.limits.max_presence_bytes {
            return Err(Refusal::TooLarge { limit: self.room.limits.max_presence_bytes });
        }
        self.room.store_presence(self.conn, self.user, Arc::from(payload))
    }

    /// The next thing this client must be told; `None` once the room is closed for it. Whatever was already
    /// queued arrives first, even when the session was just closed.
    pub async fn next(&mut self) -> Option<Event> {
        let event = self.rx.recv().await;
        if let Some(event) = &event {
            let bytes = event.queued_bytes();
            self.queued.fetch_sub(bytes, Ordering::Release);
        }
        event
    }
}

impl<J: Journal> Drop for Session<J> {
    fn drop(&mut self) {
        self.room.leave(self.conn);
    }
}
