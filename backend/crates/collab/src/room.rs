//! The co-editing room of one page: the in-memory heart where the people on a page meet (D-009).
//!
//! The room keeps the page's Yjs document and the journal behind it, and it obeys the product's first principle:
//! an edit reaches this room's clients only after [`Journal::append`] has acknowledged storing it, and a call that
//! cannot promise storage is refused instead of dropped or overwritten. The consequences run through this module:
//!
//! - the journal append and the apply to the document happen under one edit lock per room, so the journal's order
//!   and the document's order can never part ([`Room::apply_edit`]);
//! - a stored update that then fails to apply contradicts the journal — the room cannot trust its document
//!   anymore and closes for everyone rather than answer from a document that diverged ([`Room::close`]);
//! - a slow client is closed alone: delivering to the room's clients never waits on one queue ([`Room::fan_out`]);
//! - a room is only as durable as its journal: every edit is appended before it is acknowledged, so the last
//!   session leaving simply drops the room, and the next join reloads the page from the journal ([`Rooms::join`]).

use erris::tracked::TrackedResult;
use erris::{Report, WrapReport};
use model::id::{PageId, UserId};
use model::journal::Journal;
use parking_lot::Mutex;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Weak};
use tokio::sync::{mpsc, watch};
use yrs::updates::decoder::Decode;
use yrs::updates::encoder::Encode;
use yrs::{Doc, ReadTxn, StateVector, Transact, Update};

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
}

impl Default for Limits {
    fn default() -> Self {
        // 1 MiB covers a paste-sized burst into one page's document; 4 KiB is generous for a caret position,
        // and 1024 queued events is a long burst a client can fall behind through before the room drops it.
        Self { max_update_bytes: 1_048_576, max_presence_bytes: 4_096, queue: 1_024 }
    }
}

/// One connection's number inside its room; unique within the process.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct ConnId(pub u64);

/// The next connection number: every session ever opened in this process gets its own, so ids from rooms long
/// gone never alias ids of today's rooms.
static NEXT_CONN: AtomicU64 = AtomicU64::new(1);

/// What the room sends a session; everything in it is about somebody else — a session never sees its own edits
/// echoed back.
#[derive(Debug, Clone)]
pub enum Event {
    /// Someone else's stored edit: the Yjs update (v1) exactly as the journal received it.
    Edit(Arc<[u8]>),
    /// Someone else's presence, new or changed. The payload is the bytes that client sent; the server reads none
    /// of it. A joiner is sent the last presence of everyone already in the room.
    Presence { conn: ConnId, user: UserId, payload: Arc<[u8]> },
    /// Someone else left (their [`Session`] was dropped).
    Left { conn: ConnId },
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
    /// The journal did not store the edit. The room's document is unchanged and nobody was told.
    #[error("the journal did not store the edit: {0}")]
    NotStored(Report),
    /// The room is closed for this session (it fell behind, or the room failed); the client must join again.
    #[error("the room is closed for this session; join again")]
    Closed,
}

/// How opening a room went wrong, for a [`Rooms::join`] that fails; it rides inside the returned report.
#[derive(Debug, thiserror::Error)]
enum Error {
    /// The page's journal load finished, but not well: every joiner that shared the load hears the same reason.
    #[error("the page {page} could not be opened from the journal: {reason}")]
    LoadFailed { page: PageId, reason: String },
    /// The load that this join was to share ended without an answer (the opening join was cancelled); the page
    /// is left unopened, so joining again starts a fresh load.
    #[error("the journal load of page {page} ended before it answered; join again")]
    Interrupted { page: PageId },
    /// The room closed between this join sharing its load and registering — the page must be reloaded.
    #[error("the room of page {page} closed while this session was joining; join again")]
    ClosedWhileJoining { page: PageId },
}

/// Why a room's journal load never finished, shared with the joiners waiting on it.
type LoadOutcome = Result<(), String>;

/// The rooms of this process, one per page being edited. Cheap to clone-share behind an [`Arc`].
pub struct Rooms<J: Journal> {
    journal: Arc<J>,
    limits: Limits,
    /// Every page whose room is live (opened, or being opened right now). A room that nobody is in, or whose
    /// opening failed, is not in here — the journal is the page's truth, this map is only who is meeting now.
    registry: Arc<Mutex<HashMap<PageId, Arc<Room<J>>>>>,
}

impl<J: Journal> Rooms<J> {
    /// Rooms backed by `journal`, grown past nothing the `limits` forbid.
    pub fn new(journal: Arc<J>, limits: Limits) -> Self {
        Self { journal, limits, registry: Arc::new(Mutex::new(HashMap::new())) }
    }

    /// Joins the page's room. The first to join an empty room loads the page from the journal; joins of a room
    /// whose load is still running share that load rather than start another. A load that fails — a stored
    /// update that does not decode or apply is never skipped — leaves no room behind, and the next join tries
    /// again.
    pub async fn join(&self, page: PageId, user: UserId) -> erris::Result<Session<J>> {
        let (room, opens) = self.enter(page);
        if opens {
            // The guard answers the waiters and un-registers the page if this future never reaches `open` —
            // through the `?` below or through the caller dropping this join — so a failed load never leaves a
            // room that would poison the next join or strand these waiters.
            let _load_guard = LoadGuard(Arc::clone(&room));
            let loaded = room.load_from_journal().await;
            let failure = loaded.err();
            if let Some(report) = failure {
                room.fail_load(&report.to_string());
                return TrackedResult::Err(report);
            }
            room.open();
        } else {
            room.await_open().await?;
        }
        let session = room.register(user)?;
        TrackedResult::Ok(session)
    }

    /// Pages with at least one session, for tests and diagnostics.
    pub fn open_pages(&self) -> Vec<PageId> {
        let registry = self.registry.lock();
        let mut pages: Vec<PageId> =
            registry.iter().filter(|(_, room)| !room.sessions.lock().is_empty()).map(|(page, _)| *page).collect();
        pages.sort();
        pages
    }

    /// The room of `page` to join, and whether this caller must load the page from the journal. A live room is
    /// adopted as it is, loading or not; a closed one is replaced — the next room reloads the page, which is how
    /// a failed room recovers.
    fn enter(&self, page: PageId) -> (Arc<Room<J>>, bool) {
        let mut registry = self.registry.lock();
        let existing = registry.get(&page);
        let adopt = existing.filter(|room| !room.closed.load(Ordering::Acquire));
        if let Some(room) = adopt {
            return (Arc::clone(room), false);
        }
        let room = Arc::new_cyclic(|myself| {
            Room::new(page, Arc::clone(&self.journal), self.limits, Arc::clone(&self.registry), Weak::clone(myself))
        });
        registry.insert(page, Arc::clone(&room));
        (room, true)
    }
}

/// One session's standing inside its room.
struct Slot {
    user: UserId,
    tx: mpsc::Sender<Event>,
    /// The payload this session last announced; a later joiner is sent it, so newcomers see the cursors that
    /// are already on the page.
    presence: Option<Arc<[u8]>>,
    /// Shared with the session: set when the room closes this session (a queue it let fill, or the room itself
    /// closing), so its later calls answer `Closed` and its `next` ends at `None`.
    closed: Arc<AtomicBool>,
}

/// The room of one page: its document, its sessions, and the journal the edits of every session pass through.
struct Room<J: Journal> {
    page: PageId,
    journal: Arc<J>,
    limits: Limits,
    registry: Arc<Mutex<HashMap<PageId, Arc<Room<J>>>>>,
    /// This room's own handle, for evicting the registry entry only while it still names this very room.
    myself: Weak<Room<J>>,
    /// `None` while the opening join loads the page, then the answer every joiner of this room shares.
    loaded: watch::Sender<Option<Arc<LoadOutcome>>>,
    /// A loaded room keeps its receiver alive so the shared answer always has somewhere to land.
    _answer: watch::Receiver<Option<Arc<LoadOutcome>>>,
    /// Set once the room has failed (a stored update that would not apply); every session then answers
    /// `Closed`, and the next join of the page opens a fresh room from the journal.
    closed: AtomicBool,
    /// The single room lock held across journal append and apply: it is what makes the journal's edit order the
    /// document's edit order, and it is the only lock this crate holds across a journal call.
    edit_lock: tokio::sync::Mutex<()>,
    /// The page's Yjs document. Every read (sync) is one transaction, so it always sees a whole instant.
    doc: Mutex<Doc>,
    sessions: Mutex<HashMap<ConnId, Slot>>,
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
        Self {
            page,
            journal,
            limits,
            registry,
            myself,
            loaded,
            _answer,
            closed: AtomicBool::new(false),
            edit_lock: tokio::sync::Mutex::new(()),
            doc: Mutex::new(Doc::new()),
            sessions: Mutex::new(HashMap::new()),
        }
    }

    /// Loads the page's stored updates and applies them in order to this room's document. An update that does
    /// not decode or apply fails the whole load — a stored edit is never skipped, because a document missing it
    /// would answer every later join with the wrong page.
    async fn load_from_journal(&self) -> erris::Result<()> {
        let updates = self.journal.load(self.page).await?;
        let doc = self.doc.lock();
        let mut txn = doc.transact_mut();
        for (number, update) in updates.iter().enumerate() {
            let decoded = Update::decode_v1(update)
                .wrap_report(format_args!("page {} holds stored update #{number} that does not decode", self.page))?;
            txn.apply_update(decoded)
                .wrap_report(format_args!("page {} holds stored update #{number} that does not apply", self.page))?;
        }
        TrackedResult::Ok(())
    }

    /// Publishes the load's success to every joiner sharing this room.
    fn open(&self) {
        self.loaded.send(Some(Arc::new(Ok(())))).ok();
    }

    /// Publishes the load's failure to every joiner sharing this room and evicts the page, so the next join
    /// opens a fresh room and retries. Only the first reason counts — the load answers once.
    fn fail_load(&self, reason: &str) {
        let reason = reason.to_string();
        let marked = self.loaded.send_if_modified(|answer| {
            let free = answer.is_none();
            if free {
                *answer = Some(Arc::new(Err(reason)));
            }
            free
        });
        if marked {
            self.evict();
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

    /// Opens a session in this room, once its load has answered `Ok`. The registration and the greeting — this
    /// room's sessions' last presences, sent to the newcomer so it sees the page as the others see it — happen
    /// under one sessions lock, so a presence landing between the two can neither double up nor go unseen.
    fn register(self: &Arc<Self>, user: UserId) -> erris::Result<Session<J>> {
        let conn = ConnId(NEXT_CONN.fetch_add(1, Ordering::Relaxed));
        let (tx, rx) = mpsc::channel(self.limits.queue.max(1));
        let closed = Arc::new(AtomicBool::new(false));
        let mut greeting: Vec<Event> = Vec::new();
        {
            let mut sessions = self.sessions.lock();
            if self.closed.load(Ordering::Acquire) {
                return TrackedResult::Err(Error::ClosedWhileJoining { page: self.page }.into());
            }
            for (other, slot) in sessions.iter() {
                let presence = slot.presence.clone();
                if let Some(payload) = presence {
                    greeting.push(Event::Presence { conn: *other, user: slot.user, payload });
                }
            }
            let slot = Slot { user, tx: tx.clone(), presence: None, closed: Arc::clone(&closed) };
            sessions.insert(conn, slot);
        }
        for event in greeting {
            let sent = tx.try_send(event);
            if sent.is_err() {
                // More presences already in the room than this queue holds: the newcomer is born behind, and is
                // closed exactly as any other client that fills its queue.
                let slot = self.sessions.lock().remove(&conn);
                if let Some(slot) = slot {
                    slot.closed.store(true, Ordering::Release);
                }
                break;
            }
        }
        TrackedResult::Ok(Session { room: Arc::clone(self), conn, user, rx, closed })
    }

    /// Takes one edit from `conn`: size, then decode, then — under the room's edit lock, which is what keeps
    /// journal order and document order one — the journal's `append`; only once it acknowledged the bytes does
    /// the document take them and the others hear of it. Every refusal happens before the lock and stores
    /// nothing; a journal that does not store answers [`Refusal::NotStored`] with the room's document unchanged.
    async fn apply_edit(&self, conn: ConnId, user: UserId, mine: &AtomicBool, update: Vec<u8>) -> Result<(), Refusal> {
        let live = self.live(mine);
        if live.is_err() {
            return Err(Refusal::Closed);
        }
        if update.len() > self.limits.max_update_bytes {
            return Err(Refusal::TooLarge { limit: self.limits.max_update_bytes });
        }
        // Check the bytes before the journal is ever asked. The check is a function of its own on purpose: a
        // decoded update is not `Send`, and only this call's completion guarantees the decoded form is gone
        // before the awaits below. The same immutable bytes are decoded again for the apply afterwards.
        let checked = check_update(&update);
        if checked.is_err() {
            return Err(Refusal::Malformed);
        }
        // The bytes travel to the others, and to the journal, exactly as the client sent them.
        let stored: Arc<[u8]> = Arc::from(update.as_slice());
        let _edit = self.edit_lock.lock().await;
        // Enough may have happened while the lock was waited for: this session closed, or the room with it.
        let live = self.live(mine);
        if live.is_err() {
            return Err(Refusal::Closed);
        }
        let append = self.journal.append(self.page, user, stored.as_ref()).await;
        let report = append.err();
        if let Some(report) = report {
            return Err(Refusal::NotStored(report));
        }
        let decoded = Update::decode_v1(&update);
        let decoded = match decoded {
            Ok(decoded) => decoded,
            // The bytes were checked before they were stored, so this is the contradiction of rule 4 below:
            // the journal holds an edit this room cannot apply.
            Err(_) => {
                tracing::error!(page = %self.page, "a stored update of this page stopped decoding; closing the room");
                self.close();
                return Err(Refusal::Closed);
            }
        };
        let applied = {
            let doc = self.doc.lock();
            let mut txn = doc.transact_mut();
            txn.apply_update(decoded)
        };
        if let Err(err) = applied {
            // The update was checked before it was stored, so this contradicts the journal: the room's document
            // is no longer the page the journal describes, and answering from it could show an edit lost.
            tracing::error!(
                page = %self.page,
                error = %err,
                "a stored update of this page does not apply to the room's document; closing the room"
            );
            self.close();
            return Err(Refusal::Closed);
        }
        self.fan_out(conn, &move || Event::Edit(Arc::clone(&stored)));
        Ok(())
    }

    /// Stores `payload` as this session's last presence and tells the others.
    fn store_presence(&self, conn: ConnId, user: UserId, payload: Arc<[u8]>) -> Result<(), Refusal> {
        let stored = {
            let mut sessions = self.sessions.lock();
            let slot = sessions.get_mut(&conn);
            match slot {
                Some(slot) => {
                    slot.presence = Some(Arc::clone(&payload));
                    true
                }
                None => false,
            }
        };
        if !stored {
            return Err(Refusal::Closed);
        }
        self.fan_out(conn, &move || Event::Presence { conn, user, payload: Arc::clone(&payload) });
        Ok(())
    }

    /// Hands `event` to every session but `except`. Delivery never waits: a queue that is full closes that one
    /// session (its remaining events drain, then its `next` ends), while the room and the others go on.
    fn fan_out(&self, except: ConnId, make: &dyn Fn() -> Event) {
        let targets: Vec<(ConnId, mpsc::Sender<Event>)> = {
            let sessions = self.sessions.lock();
            sessions
                .iter()
                .filter(|(other, _)| **other != except)
                .map(|(other, slot)| (*other, slot.tx.clone()))
                .collect()
        };
        for (other, tx) in targets {
            let event = make();
            let sent = tx.try_send(event);
            if sent.is_err() {
                self.close_session(other);
            }
        }
    }

    /// Closes one session's door: its flag says `Closed` to its calls, and dropping its sender lets its queue
    /// drain and then end. No `Left` goes to the others for this — the session's client can still act on the
    /// page; it just stopped listening.
    fn close_session(&self, conn: ConnId) {
        let slot = self.sessions.lock().remove(&conn);
        if let Some(slot) = slot {
            slot.closed.store(true, Ordering::Release);
        }
    }

    /// A session left: the others hear `Left`, and with the last session gone the page is simply dropped — every
    /// acknowledged edit is already in the journal, so an empty room owes the page nothing.
    fn leave(&self, conn: ConnId) {
        let (gone, empty) = {
            let mut sessions = self.sessions.lock();
            let gone = sessions.remove(&conn).is_some();
            let empty = sessions.is_empty();
            (gone, empty)
        };
        if !gone {
            return;
        }
        self.fan_out(conn, &move || Event::Left { conn });
        if empty {
            self.evict();
        }
    }

    /// The room failed: it closed for every session — their queues drain what is in them, then end, and their
    /// calls answer `Closed` — and the page is evicted, so the next join reloads it from the journal, which is
    /// the one thing the room still trusts.
    fn close(&self) {
        self.closed.store(true, Ordering::Release);
        let slots: Vec<Slot> = {
            let mut sessions = self.sessions.lock();
            sessions.drain().map(|(_, slot)| slot).collect()
        };
        for slot in slots {
            slot.closed.store(true, Ordering::Release);
        }
        self.evict();
    }

    /// Removes this room's page from the registry — but only while the entry still names this very room, so a
    /// room that was already replaced by a fresher one leaves that one alone.
    fn evict(&self) {
        let stale = {
            let registry = self.registry.lock();
            let current = registry.get(&self.page);
            match current {
                Some(current) => Weak::ptr_eq(&self.myself, &Arc::downgrade(current)),
                None => false,
            }
        };
        if stale {
            self.registry.lock().remove(&self.page);
        }
    }

    /// Whether this session may still act: its own door and the room's must both stand.
    fn live(&self, mine: &AtomicBool) -> Result<(), Refusal> {
        let closed_here = mine.load(Ordering::Acquire);
        let closed_room = self.closed.load(Ordering::Acquire);
        if closed_here || closed_room {
            return Err(Refusal::Closed);
        }
        Ok(())
    }
}

/// Whether these bytes are a well-formed Yjs update (v1). Nothing of the decoded form outlives this call.
fn check_update(update: &[u8]) -> Result<(), Refusal> {
    let decoded = Update::decode_v1(update);
    let malformed = decoded.is_err();
    if malformed {
        return Err(Refusal::Malformed);
    }
    Ok(())
}

/// Answers a room's waiting joiners and evicts the page when the join that was loading it ends without opening
/// it — by error (`Room::fail_load` got there first, making this guard inert) or by the caller dropping the
/// join. Without it, a cancelled load would strand the waiters on a page nobody will ever open.
struct LoadGuard<J: Journal>(Arc<Room<J>>);

impl<J: Journal> Drop for LoadGuard<J> {
    fn drop(&mut self) {
        self.0.fail_load("the join that opened this room ended before its journal load answered");
    }
}

/// One client's place in a page's room. Dropping it leaves the room: the others get [`Event::Left`], and a room
/// nobody is in is unloaded — the journal holds every acknowledged edit, so leaving writes nothing.
pub struct Session<J: Journal> {
    room: Arc<Room<J>>,
    conn: ConnId,
    user: UserId,
    rx: mpsc::Receiver<Event>,
    closed: Arc<AtomicBool>,
}

impl<J: Journal> Session<J> {
    /// This connection's number inside its room.
    pub fn conn(&self) -> ConnId {
        self.conn
    }

    /// The update that brings a client holding `client_state` (a Yjs state vector, v1) up to the room's state,
    /// and the room's own state vector, both read at one instant: the diff answers exactly that vector, and a
    /// client already holding everything gets an update that changes nothing.
    // The crate's contract fixes this as `async`: the server's driver awaits it like every other room call.
    // Sync reads the room's own document only — it never touches the journal — so there is nothing to await yet.
    #[expect(clippy::unused_async, reason = "the public surface of this crate fixes `sync` as async")]
    pub async fn sync(&self, client_state: &[u8]) -> Result<SyncReply, Refusal> {
        let live = self.room.live(&self.closed);
        if live.is_err() {
            return Err(Refusal::Closed);
        }
        let decoded = StateVector::decode_v1(client_state);
        let client_state = match decoded {
            Ok(client_state) => client_state,
            Err(_) => return Err(Refusal::Malformed),
        };
        let reply = {
            let doc = self.room.doc.lock();
            let txn = doc.transact();
            SyncReply { update: txn.encode_state_as_update_v1(&client_state), state: txn.state_vector().encode_v1() }
        };
        Ok(reply)
    }

    /// Takes one edit (a Yjs update, v1) from this client. `Ok` means stored: the journal acknowledged this
    /// exact update, the room's document has taken it, and only then did the others hear of it. A refusal
    /// stored nothing and told nobody.
    pub async fn edit(&self, update: Vec<u8>) -> Result<(), Refusal> {
        self.room.apply_edit(self.conn, self.user, &self.closed, update).await
    }

    /// Tells the others where this client is; the payload is opaque to the server and becomes this session's
    /// last presence, which a later joiner is sent.
    // The crate's contract fixes this as `async`: the server's driver awaits it like every other room call.
    // Presence is memory and fan-out only — it is never stored — so there is nothing to await yet.
    #[expect(clippy::unused_async, reason = "the public surface of this crate fixes `presence` as async")]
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
        self.rx.recv().await
    }
}

impl<J: Journal> Drop for Session<J> {
    fn drop(&mut self) {
        self.room.leave(self.conn);
    }
}
