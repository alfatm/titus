//! Unit tests for [`crate::room`]: the rooms driven through their Rust API over the in-memory journal.
//! Every test names the mutation of "never lose an edit" it exists to catch. No test depends on wall-clock
//! timing: the runtime's clock is paused, the journal's gates are semaphores that make callers really yield,
//! a step is forced with explicit `yield_now`, and a silence is proven by a timer the paused clock only
//! reaches when nothing else can run.

use crate::room::{ConnId, Event, Limits, Refusal, Rooms, Session};
use crate::test_journal::TestJournal;
use erris::prelude::*;
use erris::{WrapReport, be};
use model::id::{PageId, UserId};
use model::journal::Journal;
use std::sync::Arc;
use tokio::task::yield_now;
use tokio::time::{Duration, timeout};
use yrs::updates::decoder::Decode;
use yrs::updates::encoder::Encode;
use yrs::{Any, Doc, GetString, Map, ReadTxn, StateVector, Text, TextRef, Transact, Update};

/// Long enough that only a broken promise (or a paused clock with nothing else to run) reaches it.
const PATIENCE: Duration = Duration::from_secs(60);

/// A page's room, its journal and the page id, the way the server would hold them.
struct Fixture {
    journal: Arc<TestJournal>,
    rooms: Arc<Rooms<TestJournal>>,
    page: PageId,
}

fn fixture() -> Fixture {
    fixture_with(Limits::default())
}

fn fixture_with(limits: Limits) -> Fixture {
    let journal = Arc::new(TestJournal::new());
    let rooms = Arc::new(Rooms::new(Arc::clone(&journal), limits));
    Fixture { journal, rooms, page: PageId::generate() }
}

fn user() -> UserId {
    UserId::generate()
}

/// Join `page`'s room as a fresh member.
async fn join(f: &Fixture) -> erris::Result<Session<TestJournal>> {
    f.rooms.join(f.page, user()).await
}

/// One client's side of the page: its own document and the text everyone types into, the way offidia's block
/// text lives in a mergeable text (D-005).
struct Actor {
    doc: Doc,
    text: TextRef,
}

impl Actor {
    /// A client with its own id; the updates it makes identify their author by it.
    fn new(client: u64) -> Self {
        let doc = Doc::with_client_id(client);
        let text = doc.get_or_insert_text("t");
        Self { doc, text }
    }

    /// Types `what` at the end of its own view and returns the update (v1) a client would send for it.
    fn typed(&self, what: &str) -> Vec<u8> {
        let mut txn = self.doc.transact_mut();
        self.text.push(&mut txn, what);
        txn.encode_update_v1()
    }

    /// Takes one update as it arrives from the room.
    fn apply(&self, update: &[u8]) -> erris::Result<()> {
        let decoded = Update::decode_v1(update).wrap_report(format_args!("an update from the room does not decode"))?;
        self.doc
            .transact_mut()
            .apply_update(decoded)
            .wrap_report(format_args!("an update from the room does not apply"))?;
        Ok(())
    }

    fn string(&self) -> String {
        self.text.get_string(&self.doc.transact())
    }

    /// The client's state vector (v1): what it can tell the room it already has.
    fn state(&self) -> Vec<u8> {
        self.doc.transact().state_vector().encode_v1()
    }
}

/// The state vector of a client that holds nothing.
fn empty_state() -> Vec<u8> {
    StateVector::default().encode_v1()
}

/// Runs `work` under the promise that the room answers every call it takes; a call that sits past the paused
/// clock's patience fails the test instead of hanging it.
async fn within<T>(work: impl std::future::Future<Output = T>) -> erris::Result<T> {
    let done = timeout(PATIENCE, work).await;
    match done.ok() {
        Some(value) => Ok(value),
        None => Err(erris::report!("the room sat on a call it owes an answer to")),
    }
}

/// The next event, under the promise that the room delivers what it acknowledged.
async fn next_within<J: Journal>(session: &mut Session<J>) -> erris::Result<Option<Event>> {
    within(session.next()).await
}

/// True when the session's queue stays empty: the room has nothing to tell it (for now).
async fn stays_quiet<J: Journal>(session: &mut Session<J>) -> bool {
    let ended = timeout(PATIENCE, session.next()).await;
    ended.is_err()
}

/// Reads everything the session's queue holds and then goes quiet; bounded and clock-paused, so it ends when
/// the queue is simply empty.
async fn drain<J: Journal>(session: &mut Session<J>) -> Vec<Event> {
    let mut events = Vec::new();
    for _ in 0..32 {
        let arrived = timeout(PATIENCE, session.next()).await;
        match arrived.ok() {
            Some(Some(event)) => events.push(event),
            _ => break,
        }
    }
    events
}

/// Lets every other task on this runtime run its ready steps, `rounds` times over.
async fn settled(rounds: usize) {
    for _ in 0..rounds {
        yield_now().await;
    }
}

/// Waits (by yielding, never by the clock) until `want` appends of `page` have reached the journal.
async fn reached_appends(f: &Fixture, page: PageId, want: usize) -> erris::Result<()> {
    for _ in 0..2000 {
        let arrived = f.journal.arrived(page);
        if arrived == want {
            return Ok(());
        }
        settled(1).await;
    }
    let at = f.journal.arrived(page);
    Err(erris::report!(format!("the journal saw {at} appends of page {page}, not the {want} the test waits for")))
}

/// Waits (by yielding, never by the clock) until `want` appends of `page` have been stored.
async fn reached_stores(f: &Fixture, page: PageId, want: usize) -> erris::Result<()> {
    for _ in 0..2000 {
        let stored = f.journal.appends(page).len();
        if stored == want {
            return Ok(());
        }
        settled(1).await;
    }
    Err(erris::report!(format!("the journal never stored {want} updates of page {page}")))
}

/// Waits (by yielding, never by the clock) until `want` loads of `page` have reached the journal.
async fn reached_loads(f: &Fixture, page: PageId, want: usize) -> erris::Result<()> {
    for _ in 0..2000 {
        let loads = f.journal.loads(page);
        if loads == want {
            return Ok(());
        }
        settled(1).await;
    }
    let at = f.journal.loads(page);
    Err(erris::report!(format!("the journal saw {at} loads of page {page}, not the {want} the test waits for")))
}

fn expect_edit(event: Event) -> erris::Result<Arc<[u8]>> {
    match event {
        Event::Edit(update) => Ok(update),
        other => Err(erris::report!(format!("expected an Edit event, the room sent {other:?}"))),
    }
}

fn expect_presence(event: Event, conn: ConnId) -> erris::Result<Arc<[u8]>> {
    match event {
        Event::Presence { conn: at, payload, .. } if at == conn => Ok(payload),
        other => Err(erris::report!(format!("expected a Presence event of {conn:?}, the room sent {other:?}"))),
    }
}

fn expect_left(event: Event, conn: ConnId) -> erris::Result<()> {
    match event {
        Event::Left { conn: at } if at == conn => Ok(()),
        other => Err(erris::report!(format!("expected a Left event of {conn:?}, the room sent {other:?}"))),
    }
}

/// An update (v1) that decodes cleanly and holds exactly one item: the string "y" whose parent is given as the
/// item id (11, 0) — the plain text item the seeded update of client 11 created. lib0 v1 spells this: one
/// client, one block, info 4 (a string item with no origin bits, so its parent rides along), a parent-info
/// varint of 0 ("parent by item id"), the parent id, the string, and an empty delete set. Applying it finds
/// (11, 0) holding text — not a shared type, not deleted — and yrs refuses the update outright
/// (`UpdateError::InvalidParent`, yrs-0.28.2/src/update.rs:491): the page-bricking case, but decodable.
fn update_parented_on_a_text_item() -> Vec<u8> {
    vec![1_u8, 1, 12, 0, 4, 0, 11, 0, 1, b'y', 0]
}

/// While the journal holds an append, the edit has not returned, the others have heard nothing, and a `sync`
/// from another session does not return either; the moment the append is stored, all three move. Catches
/// acknowledging, broadcasting or letting `sync` read before the edit is stored (D-008).
#[tokio::test(start_paused = true)]
async fn an_edit_is_acknowledged_only_once_the_journal_stored_it() -> erris::Result<()> {
    let f = fixture();
    let a = join(&f).await;
    let a = be::ok!(a, "A joins")?;
    let b = join(&f).await;
    let b = be::ok!(b, "B joins")?;
    let c = join(&f).await;
    let mut c = be::ok!(c, "C joins")?;

    let gate = be::ok!(f.journal.hold_appends(f.page).await, "the test holds this page's appends at the journal")?;
    let actor = Actor::new(11);
    let handle = tokio::spawn(async move {
        let update = actor.typed("stored later");
        a.edit(update).await
    });
    reached_appends(&f, f.page, 1).await?;

    let unfinished = !handle.is_finished();
    be::sure!(unfinished, "edit has not returned while its append waits at the journal")?;
    let nothing_stored = f.journal.appends(f.page).is_empty();
    be::sure!(nothing_stored, "nothing is stored while the journal holds the append")?;
    let sync_handle = tokio::spawn(async move {
        let reply = b.sync(&empty_state()).await;
        (reply, b)
    });
    settled(50).await;
    let sync_pends = !sync_handle.is_finished();
    be::sure!(sync_pends, "a sync from another session does not return while an edit waits to be stored")?;
    let quiet = stays_quiet(&mut c).await;
    be::sure!(quiet, "the other sessions have received nothing while the edit is unacknowledged")?;

    drop(gate);
    let acked = be::ok!(within(handle).await?, "the edit task does not die")?;
    be::sure!(acked.is_ok(), "the edit is acknowledged once the journal has stored it")?;

    let (synced, mut b) = be::ok!(within(sync_handle).await?, "the parked sync completes after the release")?;
    let reply = be::ok!(synced, "a sync answers once the append has stored")?;
    let witness = Actor::new(21);
    be::ok!(witness.apply(&reply.update), "the parked sync's update applies to a fresh document")?;
    be::eq!(witness.string(), "stored later".to_string(), "the sync that waited answers with the stored edit")?;

    let event = be::some!(next_within(&mut b).await?, "B receives the stored edit")?;
    let update = expect_edit(event)?;
    let actor_b = Actor::new(22);
    be::ok!(actor_b.apply(update.as_ref()), "A's stored edit applies to B's document")?;
    be::eq!(actor_b.string(), "stored later".to_string(), "B now holds what A typed")?;
    let event = be::some!(next_within(&mut c).await?, "C receives it too")?;
    let _update = expect_edit(event)?;
    Ok(())
}

/// A journal that refuses an append refuses the edit with `NotStored` and closes the room: every session's
/// stream ends, every later call answers `Closed`, and a new join loads the page from the journal and edits
/// without a trace of the doomed one. Catches a room that lives on with an unstored edit.
#[tokio::test(start_paused = true)]
async fn a_failed_append_closes_the_room_and_the_page_reloads_clean() -> erris::Result<()> {
    let f = fixture();
    let a = join(&f).await;
    let mut a = be::ok!(a, "A joins")?;
    let b = join(&f).await;
    let mut b = be::ok!(b, "B joins")?;

    let actor = Actor::new(11);
    f.journal.fail_next_append();
    let refused = a.edit(actor.typed("lost")).await.err();
    let refused_journal = matches!(refused, Some(Refusal::NotStored(_)));
    be::sure!(refused_journal, "an edit the journal refused answers NotStored")?;

    let a_ended = next_within(&mut a).await?;
    be::sure!(a_ended.is_none(), "the room closed A's stream: its document can no longer be trusted")?;
    let b_ended = next_within(&mut b).await?;
    be::sure!(b_ended.is_none(), "and B's with it")?;
    let late = a.edit(actor.typed("late")).await.err();
    let closed = matches!(late, Some(Refusal::Closed));
    be::sure!(closed, "a later call to the closed room answers Closed")?;
    let unloaded = f.rooms.open_pages().is_empty();
    be::sure!(unloaded, "the closed room left the registry")?;
    be::sure!(f.journal.loads(f.page) == 1, "the failed room loaded the journal once")?;

    let c = join(&f).await;
    let c = be::ok!(c, "C joins after the close")?;
    be::sure!(f.journal.loads(f.page) == 2, "the new join reloaded the page from the journal")?;
    let synced = c.sync(&empty_state()).await;
    let reply = be::ok!(synced, "C syncs the whole page")?;
    let fresh = Actor::new(21);
    be::ok!(fresh.apply(&reply.update), "the reload applies to a fresh document")?;
    be::eq!(fresh.string(), String::new(), "the page holds no trace of the edit storage failed on")?;
    let actor_c = Actor::new(22);
    let took = c.edit(actor_c.typed("fresh")).await;
    be::sure!(took.is_ok(), "and the new room is not stuck holding an edit")?;
    be::sure!(f.journal.appends(f.page).len() == 1, "only the fresh edit was ever stored")?;
    Ok(())
}

/// An update the room's document cannot take — it decodes, but its dependencies are missing and the apply
/// leaves the document waiting for structs — is answered `Malformed`, was never stored, and closes the room;
/// a new join reloads the old content. Catches storing before applying (the page-bricking bug).
#[tokio::test(start_paused = true)]
async fn an_update_the_document_cannot_take_is_never_stored() -> erris::Result<()> {
    let f = fixture();
    let a = join(&f).await;
    let a = be::ok!(a, "A joins")?;
    let b = join(&f).await;
    let mut b = be::ok!(b, "B joins")?;

    let actor = Actor::new(11);
    let kept = actor.typed("kept");
    let took = a.edit(kept.clone()).await;
    be::sure!(took.is_ok(), "the room takes a clean edit")?;
    let event = be::some!(next_within(&mut b).await?, "B receives it")?;
    let _update = expect_edit(event)?;

    // A client the room has never heard from types twice, each typing its own update, and sends only the
    // second: its block depends on the first, which the room lacks.
    let ghost = Actor::new(99);
    let _invisible = ghost.typed("later");
    let orphan = ghost.typed("more");
    let refused = a.edit(orphan).await.err();
    let malformed = matches!(refused, Some(Refusal::Malformed));
    be::sure!(malformed, "an update that leaves the document waiting for structs it lacks is refused Malformed")?;

    let stored = f.journal.appends(f.page);
    let kept_only = match stored.first() {
        Some(only) => only == &kept,
        None => false,
    };
    let one_kept = stored.len() == 1 && kept_only;
    be::sure!(one_kept, "the journal records exactly the clean edit — the refused one was never stored")?;

    let ended = next_within(&mut b).await?;
    be::sure!(ended.is_none(), "the room closed for everyone")?;
    let late = a.edit(actor.typed("late")).await.err();
    let closed = matches!(late, Some(Refusal::Closed));
    be::sure!(closed, "later calls answer Closed")?;

    let d = join(&f).await;
    let d = be::ok!(d, "a new join opens the page again")?;
    let synced = d.sync(&empty_state()).await;
    let reply = be::ok!(synced, "it syncs the whole page")?;
    let fresh = Actor::new(21);
    be::ok!(fresh.apply(&reply.update), "and the answer applies to a fresh document")?;
    be::eq!(fresh.string(), "kept".to_string(), "the reloaded page is the old content, whole")?;
    Ok(())
}

/// Dropping the `edit` future while its append is held stops nothing: the room keeps the in-flight edit's
/// place even after every session value is gone, and the newcomer that joins meanwhile lands in the same
/// room and receives the edit once it stores — the journal holds it, and a fresh sync shows it. Catches work
/// tied to the caller's future, and unloading a room with an edit in flight.
#[tokio::test(start_paused = true)]
async fn an_edit_outlives_the_dropping_of_its_caller() -> erris::Result<()> {
    let f = fixture();
    let a = join(&f).await;
    let a = be::ok!(a, "A joins")?;
    let b = join(&f).await;
    let b = be::ok!(b, "B joins")?;

    let gate = be::ok!(f.journal.hold_appends(f.page).await, "the test holds this page's appends at the journal")?;
    let actor = Actor::new(11);
    let update = actor.typed("detached");
    let raced = timeout(Duration::ZERO, a.edit(update)).await;
    let cut_off = raced.is_err();
    be::sure!(cut_off, "the edit call was cut off while its append waited at the journal")?;
    drop(a);
    reached_appends(&f, f.page, 1).await?;
    drop(b);
    // Nobody is left holding a session — yet the edit task is between the apply and the store, so the room
    // must not retire: a reload racing this append would open a room the journal parts from. `open_pages`
    // lists pages with live sessions, so the proof is E's join below landing in the same room.
    let e = f.rooms.join(f.page, user()).await;
    let mut e = be::ok!(e, "E joins while the edit is in flight")?;

    drop(gate);
    reached_stores(&f, f.page, 1).await?;
    let event =
        be::some!(next_within(&mut e).await?, "the newcomer, the only other session now, received the orphaned edit")?;
    let update = expect_edit(event)?;
    let actor_e = Actor::new(12);
    be::ok!(actor_e.apply(update.as_ref()), "and it applies to E's document")?;
    be::eq!(actor_e.string(), "detached".to_string(), "E holds the edit nobody was told about")?;
    let one_load = f.journal.loads(f.page) == 1;
    be::sure!(one_load, "E joined the same room — none was reloaded behind the in-flight append")?;

    let synced = e.sync(&empty_state()).await;
    let reply = be::ok!(synced, "E syncs the page")?;
    let fresh = Actor::new(21);
    be::ok!(fresh.apply(&reply.update), "the sync's answer applies to a fresh document")?;
    be::eq!(fresh.string(), "detached".to_string(), "and a fresh sync shows the edit")?;
    Ok(())
}

/// With edit 1 held at the journal, edit 2 from another session does not reach the journal until the first
/// append stored; the journal's order is exactly the order the other clients received them in. Catches the
/// edit lock not held across append.
#[tokio::test(start_paused = true)]
async fn the_edit_lock_is_held_across_the_append() -> erris::Result<()> {
    let f = fixture();
    let a = join(&f).await;
    let a = be::ok!(a, "A joins")?;
    let b = join(&f).await;
    let b = be::ok!(b, "B joins")?;
    let c = join(&f).await;
    let mut c = be::ok!(c, "C joins, and reads everything")?;

    let actor_a = Actor::new(71);
    let actor_b = Actor::new(72);
    let from_a = actor_a.typed("one");
    let from_b = actor_b.typed("two");

    let gate = be::ok!(f.journal.hold_appends(f.page).await, "the test holds this page's appends at the journal")?;
    let edit_one = tokio::spawn(async move { a.edit(from_a).await });
    reached_appends(&f, f.page, 1).await?;
    let edit_two = tokio::spawn(async move { b.edit(from_b).await });
    settled(200).await;

    let one_call = f.journal.arrived(f.page) == 1;
    be::sure!(
        one_call,
        "until the release the journal has seen exactly one append call: the second edit waits at the room's edit lock"
    )?;
    let two_pending = !edit_two.is_finished();
    be::sure!(two_pending, "the second edit has not returned while the first holds the lock")?;
    let quiet = stays_quiet(&mut c).await;
    be::sure!(quiet, "and the other sessions have heard nothing")?;

    drop(gate);
    let first_ack = be::ok!(within(edit_one).await?, "edit one runs to its end")?;
    be::sure!(first_ack.is_ok(), "edit one is acknowledged")?;
    let second_ack = be::ok!(within(edit_two).await?, "edit two runs to its end")?;
    be::sure!(second_ack.is_ok(), "edit two is acknowledged")?;

    let event = be::some!(next_within(&mut c).await?, "C receives an edit")?;
    let got_first = expect_edit(event)?;
    let event = be::some!(next_within(&mut c).await?, "and the other")?;
    let got_second = expect_edit(event)?;
    let stored = f.journal.appends(f.page);
    let same_order = match (stored.first(), stored.get(1)) {
        (Some(one), Some(two)) => one.as_slice() == got_first.as_ref() && two.as_slice() == got_second.as_ref(),
        _ => false,
    };
    be::sure!(same_order, "the journal's order is the order the other clients received them in")?;
    be::ok!(c_actor_apply(&got_first), "the received updates apply")?;
    be::ok!(c_actor_apply(&got_second), "in that order")?;
    Ok(())
}

/// Applies a received update to a fresh actor and returns its view of the text.
fn c_actor_apply(update: &Arc<[u8]>) -> erris::Result<String> {
    let actor = Actor::new(73);
    actor.apply(update.as_ref())?;
    Ok(actor.string())
}

/// Holding a page's appends at the journal leaves every other page running: an edit to another page
/// completes while the first page's edit is still in flight. Catches a lock shared between rooms.
#[tokio::test(start_paused = true)]
async fn a_held_append_on_one_page_leaves_the_other_pages_running() -> erris::Result<()> {
    let f = fixture();
    let other = PageId::generate();
    let first = f.rooms.join(f.page, user()).await;
    let first = be::ok!(first, "A joins page one")?;
    let second = f.rooms.join(other, user()).await;
    let second = be::ok!(second, "A joins page two")?;

    let gate = be::ok!(f.journal.hold_appends(f.page).await, "the test holds this page's appends at the journal")?;
    let actor = Actor::new(11);
    let held = tokio::spawn(async move {
        let update = actor.typed("held");
        first.edit(update).await
    });
    reached_appends(&f, f.page, 1).await?;

    let actor_two = Actor::new(12);
    let answered = within(second.edit(actor_two.typed("sibling"))).await?;
    let refused = answered.err();
    let accepted = refused.is_none();
    be::sure!(accepted, "an edit to another page completes while the first page's append is held")?;
    be::sure!(f.journal.appends(other).len() == 1, "and was stored")?;

    drop(gate);
    let acked = be::ok!(within(held).await?, "the held edit runs to its end")?;
    be::sure!(acked.is_ok(), "and page one's edit is acknowledged once its append stores")?;
    Ok(())
}

/// Ten joins of one cold room wait on a single, yielding `load` and all answer with the same page. Catches a
/// load per joiner (with a load that really yields).
#[tokio::test(start_paused = true)]
async fn ten_joins_share_one_load_and_answer_with_the_same_page() -> erris::Result<()> {
    let f = fixture();
    let actor = Actor::new(71);
    let shared = actor.typed("shared");
    f.journal.set_page(f.page, vec![shared]);

    let gate = be::ok!(f.journal.hold_loads(f.page).await, "the test holds this page's loads at the journal")?;
    let mut handles = Vec::new();
    for _ in 0..10 {
        let rooms = Arc::clone(&f.rooms);
        let page = f.page;
        handles.push(tokio::spawn(async move { rooms.join(page, user()).await }));
    }
    reached_loads(&f, f.page, 1).await?;
    settled(200).await;
    let one_load = f.journal.loads(f.page) == 1;
    be::sure!(one_load, "all ten joins wait on one journal load")?;

    drop(gate);
    let mut sessions = Vec::new();
    for handle in handles {
        let joined = be::ok!(within(handle).await?, "a joining task is answered")?;
        let session = be::ok!(joined, "its join opens the room")?;
        sessions.push(session);
    }
    be::sure!(f.journal.loads(f.page) == 1, "and the journal was asked exactly once")?;
    be::eq!(f.rooms.open_pages(), vec![f.page], "one room holds them all")?;
    be::sure!(sessions.len() == 10, "every join got its own session")?;

    let mut first_state: Option<Vec<u8>> = None;
    for session in &mut sessions {
        let synced = session.sync(&empty_state()).await;
        let reply = be::ok!(synced, "each session syncs the whole page")?;
        let known = first_state.clone();
        match known {
            Some(state) => be::eq!(reply.state, state, "every session answers with the same room state")?,
            None => {
                let fresh = Actor::new(72);
                be::ok!(fresh.apply(&reply.update), "the page applies to a fresh document")?;
                be::eq!(fresh.string(), "shared".to_string(), "the whole room answers with the journal's page")?;
                first_state = Some(reply.state);
            }
        }
    }
    Ok(())
}

/// The opening join is dropped while its load is held: every waiter is answered — with an error or a session,
/// none hangs — and a later join succeeds. Catches waiters stranded by a cancelled opener.
#[tokio::test(start_paused = true)]
async fn a_dropped_opener_frees_the_waiters_and_the_page_reopens() -> erris::Result<()> {
    let f = fixture();
    let gate = be::ok!(f.journal.hold_loads(f.page).await, "the test holds this page's loads at the journal")?;
    let rooms = Arc::clone(&f.rooms);
    let page = f.page;
    let opener = tokio::spawn(async move { rooms.join(page, user()).await });
    reached_loads(&f, f.page, 1).await?;

    let mut waiters = Vec::new();
    for _ in 0..9 {
        let rooms = Arc::clone(&f.rooms);
        let page = f.page;
        waiters.push(tokio::spawn(async move { rooms.join(page, user()).await }));
    }
    settled(200).await;

    opener.abort();
    drop(gate);
    let mut answered = 0usize;
    for waiter in waiters {
        let joined = be::ok!(within(waiter).await?, "a waiter is answered, not stranded")?;
        // The contract: an error or a session — the opener never answered the load, so an error is what the
        // room owes, but either answer frees the joiner, and only a session means the waiter can go on.
        let a_session = joined.ok().is_some();
        if a_session {
            answered += 1;
        }
    }
    let later = f.rooms.join(f.page, user()).await;
    let _later = be::ok!(later, "a later join opens the page for good")?;
    be::sure!(f.journal.loads(f.page) == 2, "the later join loaded the page afresh, once")?;
    let _ = answered;
    Ok(())
}

/// A journal whose stored update decodes but will not apply, and a journal that leaves the loaded document
/// waiting for an update it does not hold: both fail the join and leave no room; after repair the page opens
/// with the whole content. Catches skipping or tolerating a broken journal.
#[tokio::test(start_paused = true)]
async fn a_journal_the_document_cannot_be_built_from_fails_the_join() -> erris::Result<()> {
    // (a) an update that decodes cleanly and yrs refuses to apply: it parents an item onto a text item.
    let f = fixture();
    let good = Actor::new(11).typed("first");
    let bogus = update_parented_on_a_text_item();
    f.journal.set_page(f.page, vec![good.clone(), bogus]);

    let failed = f.rooms.join(f.page, user()).await;
    let report = be::err!(failed, "a page whose stored update will not apply does not open")?;
    be::contains!(&report.to_string(), "does not apply", "the failure says what was wrong with the page")?;
    let no_room = f.rooms.open_pages().is_empty();
    be::sure!(no_room, "the failed load left no room behind")?;

    f.journal.set_page(f.page, vec![good]);
    let repaired = f.rooms.join(f.page, user()).await;
    let c = be::ok!(repaired, "after the repair the page opens")?;
    let synced = c.sync(&empty_state()).await;
    let reply = be::ok!(synced, "C syncs the whole page")?;
    let fresh = Actor::new(12);
    be::ok!(fresh.apply(&reply.update), "and the page applies to a fresh document")?;
    be::eq!(fresh.string(), "first".to_string(), "whole, as stored")?;

    // (b) a journal missing an update the document waits for: only the second typing of a client is stored,
    // so the loaded document ends with pending structs.
    let other = PageId::generate();
    let author = Actor::new(31);
    let first_only = author.typed("one");
    let second_only = author.typed("two");
    f.journal.set_page(other, vec![second_only.clone()]);

    let failed = f.rooms.join(other, user()).await;
    let report = be::err!(failed, "a page that loads to a document waiting for updates does not open")?;
    be::contains!(
        &report.to_string(),
        "waiting for updates",
        "the failure says the journal is missing something the document waits for"
    )?;
    let pages = f.rooms.open_pages();
    let no_room = !pages.contains(&other);
    be::sure!(no_room, "and that failed load left no room behind either")?;

    let full = vec![first_only, second_only];
    f.journal.set_page(other, full);
    let repaired = f.rooms.join(other, user()).await;
    let d = be::ok!(repaired, "after the journal is made whole, the page opens")?;
    let synced = d.sync(&empty_state()).await;
    let reply = be::ok!(synced, "D syncs the whole page")?;
    let fresh = Actor::new(32);
    be::ok!(fresh.apply(&reply.update), "and it applies to a fresh document")?;
    be::eq!(fresh.string(), "onetwo".to_string(), "carrying everything the journal now holds")?;
    Ok(())
}

/// A session that stops listening is closed alone, after its own queue fills by event count: it drains what it
/// had buffered and ends, its later calls answer `Closed`, the others hear its `Left` at that moment, and the
/// room keeps taking edits. Catches unbounded queues and ghost cursors.
#[tokio::test(start_paused = true)]
async fn a_session_that_stops_listening_closes_alone_and_the_others_hear_it() -> erris::Result<()> {
    let f = fixture_with(Limits { queue: 2, ..Limits::default() });
    let a = join(&f).await;
    let mut a = be::ok!(a, "A joins")?;
    let b = join(&f).await;
    let mut b = be::ok!(b, "B joins — and will never read")?;
    let c = join(&f).await;
    let mut c = be::ok!(c, "C joins — and reads everything")?;

    let actor = Actor::new(41);
    for round in 1..=3 {
        let took = a.edit(actor.typed("tick")).await;
        be::sure!(took.is_ok(), "the room keeps acknowledging edits while B stops listening (round {round})")?;
        let event = be::some!(next_within(&mut c).await?, "C receives every edit (round {round})")?;
        let _update = expect_edit(event)?;
    }
    let event = be::some!(next_within(&mut c).await?, "C hears B leave at the moment the room closed it")?;
    expect_left(event, b.conn())?;
    let event = be::some!(next_within(&mut a).await?, "and so does the editor")?;
    expect_left(event, b.conn())?;

    let first = be::some!(next_within(&mut b).await?, "B still holds the first event it buffered")?;
    let _update = expect_edit(first)?;
    let second = be::some!(next_within(&mut b).await?, "B still holds the second, and only those two")?;
    let _update = expect_edit(second)?;
    let ended = next_within(&mut b).await?;
    be::sure!(ended.is_none(), "the closed session's stream ends after what it had buffered")?;

    let late = Actor::new(43).typed("late");
    let refused = b.edit(late).await.err();
    let closed = matches!(refused, Some(Refusal::Closed));
    be::sure!(closed, "the closed session is refused Closed")?;

    let took = a.edit(actor.typed("after")).await;
    be::sure!(took.is_ok(), "the room goes on acknowledging edits")?;
    let event = be::some!(next_within(&mut c).await?, "and C still receives them all")?;
    let _update = expect_edit(event)?;

    drop(b);
    let quiet = stays_quiet(&mut c).await;
    be::sure!(quiet, "the closed session's drop says nothing more: its leave was already told")?;
    Ok(())
}

/// A queue that overflows by BYTES — long before the event count — closes that one session alone, with the
/// same `Left` to the others, and the room goes on. Catches an event-count-only queue bound.
#[tokio::test(start_paused = true)]
async fn a_session_whose_queue_overflows_in_bytes_closes_alone() -> erris::Result<()> {
    let f = fixture_with(Limits { queue: 64, queue_bytes: 5_000, ..Limits::default() });
    let a = join(&f).await;
    let a = be::ok!(a, "A joins, and announces where it is")?;
    let b = join(&f).await;
    let mut b = be::ok!(b, "B joins — and will never read")?;
    let c = join(&f).await;
    let mut c = be::ok!(c, "C joins — and reads everything")?;

    let big = vec![b'z'; 3_000];
    let took = a.presence(big.clone()).await;
    be::sure!(took.is_ok(), "the first fat presence is sent (B queues 3000 bytes, under the limit)")?;
    let event = be::some!(next_within(&mut c).await?, "C receives the first presence")?;
    let _payload = expect_presence(event, a.conn())?;
    let took = a.presence(big).await;
    be::sure!(took.is_ok(), "the second fat presence is sent too — B's queue passes the byte limit, not the count")?;
    let event = be::some!(next_within(&mut c).await?, "C receives it")?;
    let _payload = expect_presence(event, a.conn())?;
    let event = be::some!(next_within(&mut c).await?, "C hears B leave at that moment")?;
    expect_left(event, b.conn())?;

    let buffered = be::some!(next_within(&mut b).await?, "B still holds the first presence it buffered")?;
    let _payload = expect_presence(buffered, a.conn())?;
    let ended = next_within(&mut b).await?;
    be::sure!(ended.is_none(), "the byte-closed session's stream ends after what it had buffered")?;
    let refused = b.presence(b"late".to_vec()).await.err();
    let closed = matches!(refused, Some(Refusal::Closed));
    be::sure!(closed, "the byte-closed session is refused Closed")?;

    let actor = Actor::new(41);
    let took = a.edit(actor.typed("on")).await;
    be::sure!(took.is_ok(), "the room goes on taking edits")?;
    let event = be::some!(next_within(&mut c).await?, "and C still receives them")?;
    let _update = expect_edit(event)?;
    Ok(())
}

/// B changes its presence and then leaves while C joins; whichever order the two tasks run in, C never ends
/// with a presence of B after B's `Left` — its greeting is queued before anything later can fan out to it.
/// Catches a greeting queued outside the lock.
#[tokio::test(start_paused = true)]
async fn a_joiner_is_greeted_before_any_later_presence_or_leave() -> erris::Result<()> {
    for greet_first in [true, false] {
        let f = fixture();
        let a = join(&f).await;
        let _a = be::ok!(a, "A joins")?;
        let b = join(&f).await;
        let b = be::ok!(b, "B joins")?;
        let b_conn = b.conn();
        let took = b.presence(b"b1".to_vec()).await;
        be::sure!(took.is_ok(), "B announces where it is")?;

        let rooms = Arc::clone(&f.rooms);
        let page = f.page;
        // The two spawn orders are the two total orders this (current-thread) runtime can force: C joining
        // first, or B moving and leaving first.
        let (joiner, mover) = if greet_first {
            let joiner = tokio::spawn(async move { rooms.join(page, user()).await });
            let mover = tokio::spawn(async move {
                let took = b.presence(b"b2".to_vec()).await;
                be::sure!(took.is_ok(), "B changes where it is")?;
                drop(b);
                Ok(())
            });
            (joiner, mover)
        } else {
            let mover = tokio::spawn(async move {
                let took = b.presence(b"b2".to_vec()).await;
                be::sure!(took.is_ok(), "B changes where it is")?;
                drop(b);
                Ok(())
            });
            let joiner = tokio::spawn(async move { rooms.join(page, user()).await });
            (joiner, mover)
        };
        let joined = be::ok!(within(joiner).await?, "C's join is answered")?;
        let mut c = be::ok!(joined, "C joins while B moves and leaves")?;
        let moved = within(mover).await?;
        let moved = be::ok!(moved, "B's move-and-leave task completes")?;
        let refused = moved.err();
        be::sure!(refused.is_none(), "B changed where it is and left in order")?;

        let events = drain(&mut c).await;
        let left_at = events.iter().rposition(|event| matches!(event, Event::Left { conn } if *conn == b_conn));
        let last_presence_at =
            events.iter().rposition(|event| matches!(event, Event::Presence { conn, .. } if *conn == b_conn));
        let ordered = match (left_at, last_presence_at) {
            (Some(left), Some(presence)) => presence < left,
            _ => true,
        };
        be::sure!(ordered, "C never ends with a presence of B after B's Left (greet-first = {greet_first})")?;
    }
    Ok(())
}

/// A room holding an edit in flight is not unloaded, not even by every session leaving — and a session
/// closed for slowness still holds the room through its drop. The newcomer that joins meanwhile lands in the
/// same room and sees the edit once it stores. Catches unloading a room with an edit in flight.
#[tokio::test(start_paused = true)]
async fn an_edit_in_flight_holds_the_room_and_a_newcomer_sees_it() -> erris::Result<()> {
    let f = fixture_with(Limits { queue: 2, ..Limits::default() });
    let a = join(&f).await;
    let a = be::ok!(a, "A joins")?;
    let b = join(&f).await;
    let b = be::ok!(b, "B joins — and will stop reading")?;
    let c = join(&f).await;
    let c = be::ok!(c, "C joins — and reads everything")?;

    let gate = be::ok!(f.journal.hold_appends(f.page).await, "the test holds this page's appends at the journal")?;
    let actor = Actor::new(11);
    let editor = tokio::spawn(async move {
        let update = actor.typed("held");
        a.edit(update).await
    });
    reached_appends(&f, f.page, 1).await?;

    // B announces until A — deep in its append, never reading — fills its little queue and is closed for
    // slowness; its session value stays alive inside the edit task.
    for round in 1..=3 {
        let took = b.presence(format!("p{round}").into_bytes()).await;
        be::sure!(took.is_ok(), "B keeps announcing (round {round})")?;
    }

    // Everyone else leaves; the room stands on its live session and its in-flight edit alone.
    drop(b);
    drop(c);
    let d = join(&f).await;
    let mut d = be::ok!(d, "D joins while the old members are gone and the edit is in flight")?;
    let one_room = f.journal.loads(f.page) == 1;
    be::sure!(one_room, "D entered the same room — the room with an edit in flight was never unloaded or reloaded")?;

    drop(gate);
    let acked = be::ok!(within(editor).await?, "the held edit runs to its end")?;
    be::sure!(acked.is_ok(), "and is acknowledged")?;

    let mut saw_held = false;
    for _ in 0..8 {
        let arrived = timeout(PATIENCE, d.next()).await;
        match arrived.ok() {
            Some(Some(event)) => {
                if expect_edit(event).is_ok() {
                    saw_held = true;
                    break;
                }
            }
            _ => break,
        }
    }
    be::sure!(saw_held, "D, who joined while the edit was in flight, receives it after the release")?;
    Ok(())
}

/// A join racing the last leave, in both orders that can be forced: afterwards one room serves the page, the
/// joiner's edit reaches those who come after, and `open_pages()` lists the page once. The leave-before-join
/// order also closes the old room with a session still inside it — the stale room's removal must never touch
/// the successor's registry entry. Catches two live rooms for one page.
#[tokio::test(start_paused = true)]
async fn a_join_racing_the_last_leave_leaves_one_room() -> erris::Result<()> {
    // Order one: the joiner is in the room before the last session leaves — the room must stand.
    {
        let f = fixture();
        let a = join(&f).await;
        let a = be::ok!(a, "A joins")?;
        let actor = Actor::new(81);
        let took = a.edit(actor.typed("kept")).await;
        be::sure!(took.is_ok(), "A's edit is journaled")?;
        let j = f.rooms.join(f.page, user()).await;
        let j = be::ok!(j, "J joins while A holds the room")?;
        drop(a);
        settled(20).await;
        let one_load = f.journal.loads(f.page) == 1;
        be::sure!(one_load, "A's leave unloaded nothing: the room J joined was never replaced")?;

        let early = f.rooms.join(f.page, user()).await;
        let mut early = be::ok!(early, "E joins before J's edit")?;
        let actor_j = Actor::new(82);
        let took = j.edit(actor_j.typed("added")).await;
        be::sure!(took.is_ok(), "J's edit is acknowledged")?;
        let event = be::some!(next_within(&mut early).await?, "the edit reaches the session that joined alongside")?;
        let update = expect_edit(event)?;
        let witness = Actor::new(83);
        be::ok!(witness.apply(&update), "and it applies")?;
        be::eq!(witness.string(), "added".to_string(), "as the text J typed into the page")?;

        let t3 = f.rooms.join(f.page, user()).await;
        let t3 = be::ok!(t3, "T joins after J's edit")?;
        let synced = t3.sync(&empty_state()).await;
        let reply = be::ok!(synced, "T syncs the whole page")?;
        be::ok!(witness.apply(&reply.update), "the full page applies to the witness")?;
        be::eq!(witness.string(), "keptadded".to_string(), "so the joiner's edit reached those who come after")?;
        be::eq!(f.rooms.open_pages(), vec![f.page], "and exactly one room stands for the page")?;
        drop(j);
        drop(early);
        drop(t3);
        settled(20).await;
        let gone = f.rooms.open_pages().is_empty();
        be::sure!(gone, "one room, and it leaves when its people do")?;
    }

    // Order two: the last session goes first (its room even closes around it), the next join loads behind it.
    {
        let f = fixture();
        let a = join(&f).await;
        let a = be::ok!(a, "A joins")?;
        let actor = Actor::new(91);
        let took = a.edit(actor.typed("kept")).await;
        be::sure!(took.is_ok(), "A's edit is journaled")?;
        f.journal.fail_next_append();
        let doomed = a.edit(actor.typed("doomed")).await.err();
        let refused = matches!(doomed, Some(Refusal::NotStored(_)));
        be::sure!(refused, "a failed append closes the room around A")?;

        let gate = be::ok!(f.journal.hold_loads(f.page).await, "the test holds this page's loads at the journal")?;
        let rooms = Arc::clone(&f.rooms);
        let page = f.page;
        let j = tokio::spawn(async move { rooms.join(page, user()).await });
        reached_loads(&f, f.page, 2).await?;
        // The last value of the closed room drops while the successor is mid-load; its leave may remove
        // nothing that is not its own room's.
        drop(a);
        settled(50).await;
        drop(gate);
        let joined = be::ok!(within(j).await?, "J's join is answered")?;
        let j = be::ok!(joined, "J opens the page afresh")?;
        let one_room = f.journal.loads(f.page) == 2;
        be::sure!(one_room, "the successor loaded once, and the stale room's leave unloaded nothing of it")?;

        let actor_j = Actor::new(92);
        let took = j.edit(actor_j.typed("added")).await;
        be::sure!(took.is_ok(), "J's edit is acknowledged")?;
        let t3 = f.rooms.join(f.page, user()).await;
        let t3 = be::ok!(t3, "T joins after J's edit")?;
        let synced = t3.sync(&empty_state()).await;
        let reply = be::ok!(synced, "T syncs the whole page")?;
        let witness = Actor::new(93);
        be::ok!(witness.apply(&reply.update), "and the page applies to a witness")?;
        be::eq!(witness.string(), "keptadded".to_string(), "with the joiner's edit on top of the journal's page")?;
        be::eq!(f.rooms.open_pages(), vec![f.page], "and the page is listed once")?;
        drop(j);
        drop(t3);
        settled(20).await;
        let gone = f.rooms.open_pages().is_empty();
        be::sure!(gone, "and it leaves when its people do")?;
    }
    Ok(())
}

/// After everyone leaves — including two sessions that closed each other by filling their queues — the
/// registry is empty: slow-closed sessions still count until dropped, and their drops are what retire the
/// room. Catches a leaked room.
#[tokio::test(start_paused = true)]
async fn nobody_leaves_a_room_behind_not_even_slow_closed_sessions() -> erris::Result<()> {
    let f = fixture_with(Limits { queue: 1, ..Limits::default() });
    let slow_one = join(&f).await;
    let slow_one = be::ok!(slow_one, "the first slow client joins")?;
    let slow_two = join(&f).await;
    let slow_two = be::ok!(slow_two, "the second slow client joins")?;

    let took = slow_one.presence(b"x".to_vec()).await;
    be::sure!(took.is_ok(), "the first announces; it fills the second's one-event queue")?;
    let took = slow_two.presence(b"y".to_vec()).await;
    be::sure!(took.is_ok(), "the second announces; the first's queue is now full too")?;
    let took = slow_one.presence(b"z".to_vec()).await;
    be::sure!(took.is_ok(), "the first announces again — the second's queue overflows and closes it")?;
    // The second's `Left` cannot fit the first's full queue either: the first closes as equally deaf, and so
    // the two slow clients have closed each other out of the room.
    let refused = slow_two.edit(Vec::new()).await.err();
    let closed = matches!(refused, Some(Refusal::Closed));
    be::sure!(closed, "the second is closed to its calls")?;
    let refused = slow_one.edit(Vec::new()).await.err();
    let closed = matches!(refused, Some(Refusal::Closed));
    be::sure!(closed, "the first is closed to its calls by the deaf cascade")?;

    // Both are closed, yet the room stands: closed-for-slowness sessions still count until they are dropped.
    let open = f.rooms.open_pages();
    be::eq!(open, vec![f.page], "the room lives as long as its dropped-not-yet session values do")?;

    drop(slow_one);
    drop(slow_two);
    settled(20).await;
    let empty = f.rooms.open_pages().is_empty();
    be::sure!(empty, "with every session value dropped, no room stands for the page")?;
    Ok(())
}

/// Input checks at the doors of `presence` and `sync`: an oversized presence and an oversized state vector
/// answer `TooLarge`, bytes that are no state vector answer `Malformed`, and a closed room answers `Closed`
/// to every one of them. Catches missing input checks.
#[tokio::test(start_paused = true)]
async fn presences_and_syncs_past_the_limits_or_no_good_are_refused() -> erris::Result<()> {
    let f = fixture_with(Limits { max_update_bytes: 64, max_presence_bytes: 8, queue: 16, queue_bytes: 1_048_576 });
    let a = join(&f).await;
    let a = be::ok!(a, "A joins")?;
    let b = join(&f).await;
    let b = be::ok!(b, "B joins")?;

    let refused = b.presence(vec![0_u8; 9]).await.err();
    let too_large = matches!(refused, Some(Refusal::TooLarge { limit }) if limit == 8);
    be::sure!(too_large, "a presence past the limit is refused TooLarge naming the limit")?;
    let took = b.presence(vec![0_u8; 8]).await;
    be::sure!(took.is_ok(), "a presence at the limit is taken")?;

    let refused = b.sync(&[0xf_u8; 70]).await.err();
    let too_large = matches!(refused, Some(Refusal::TooLarge { limit }) if limit == 64);
    be::sure!(too_large, "a state vector past the update limit is refused TooLarge")?;
    let junk = vec![0xff_u8, 0xff, 0xff, 0xff, 0xff];
    let refused = b.sync(&junk).await.err();
    let malformed = matches!(refused, Some(Refusal::Malformed));
    be::sure!(malformed, "bytes that are no state vector are refused Malformed")?;
    let synced = b.sync(&empty_state()).await;
    be::sure!(synced.is_ok(), "a real state vector is answered")?;

    f.journal.fail_next_append();
    let actor = Actor::new(11);
    let refused = a.edit(actor.typed("doomed")).await.err();
    let refused = matches!(refused, Some(Refusal::NotStored(_)));
    be::sure!(refused, "a failed append closes the room")?;
    let refused = b.presence(b"x".to_vec()).await.err();
    let closed = matches!(refused, Some(Refusal::Closed));
    be::sure!(closed, "presence to a closed room answers Closed")?;
    let refused = b.sync(&empty_state()).await.err();
    let closed = matches!(refused, Some(Refusal::Closed));
    be::sure!(closed, "sync to a closed room answers Closed")?;
    let refused = b.edit(b"x".to_vec()).await.err();
    let closed = matches!(refused, Some(Refusal::Closed));
    be::sure!(closed, "and so does edit")?;
    Ok(())
}

// ---- carried over from the crate's first contract, where it still describes this one ----

/// A's edit reaches B as `Event::Edit` and A's own queue stays empty. Catches the sender's echo, and a room
/// that never broadcasts.
#[tokio::test(start_paused = true)]
async fn an_edit_reaches_the_others_but_never_its_own_sender() -> erris::Result<()> {
    let f = fixture();
    let a = join(&f).await;
    let mut a = be::ok!(a, "A joins")?;
    let b = join(&f).await;
    let mut b = be::ok!(b, "B joins")?;

    let actor_a = Actor::new(11);
    let took = a.edit(actor_a.typed("hello")).await;
    be::sure!(took.is_ok(), "the stored edit is acknowledged")?;

    let event = be::some!(next_within(&mut b).await?, "B receives A's edit")?;
    let update = expect_edit(event)?;
    let actor_b = Actor::new(12);
    be::ok!(actor_b.apply(update.as_ref()), "A's update applies to B")?;
    be::eq!(actor_b.string(), "hello".to_string(), "B holds A's text")?;

    let quiet = stays_quiet(&mut a).await;
    be::sure!(quiet, "a session never hears its own edit back")?;
    Ok(())
}

/// Two clients type concurrently — each update is made before either is acknowledged — and every side ends on
/// one string. Catches lost or misordered concurrent edits.
#[tokio::test(start_paused = true)]
async fn concurrent_typing_converges_on_every_side() -> erris::Result<()> {
    let f = fixture();
    let a = join(&f).await;
    let mut a = be::ok!(a, "A joins")?;
    let b = join(&f).await;
    let mut b = be::ok!(b, "B joins")?;

    let actor_a = Actor::new(51);
    let actor_b = Actor::new(52);
    // Both edits are made here, before either room trip: each is blind to the other.
    let from_a = actor_a.typed("aaa");
    let from_b = actor_b.typed("bbb");
    let took_a = a.edit(from_a).await;
    be::sure!(took_a.is_ok(), "A's edit is acknowledged")?;
    let took_b = b.edit(from_b).await;
    be::sure!(took_b.is_ok(), "B's edit is acknowledged")?;

    let event = be::some!(next_within(&mut b).await?, "B receives A's edit")?;
    let update = expect_edit(event)?;
    be::ok!(actor_b.apply(update.as_ref()), "A's edit applies to B")?;
    let event = be::some!(next_within(&mut a).await?, "A receives B's edit")?;
    let update = expect_edit(event)?;
    be::ok!(actor_a.apply(update.as_ref()), "B's edit applies to A")?;

    let synced = a.sync(&actor_a.state()).await;
    let reply = be::ok!(synced, "A syncs what it still lacks")?;
    be::ok!(actor_a.apply(&reply.update), "the room's answer applies to A")?;

    let fresh = Actor::new(53);
    let synced = b.sync(&empty_state()).await;
    let full = be::ok!(synced, "a sync from an empty state answers the whole page")?;
    be::ok!(fresh.apply(&full.update), "the whole page applies to a fresh document")?;

    be::eq!(actor_a.string(), actor_b.string(), "both clients converged on one string")?;
    be::eq!(actor_b.string(), fresh.string(), "the room holds that same string")?;
    let kept = fresh.string().len();
    be::sure!(kept == 6, "both typing is kept, nothing was lost")?;
    Ok(())
}

/// The acknowledged text survives the room emptying and a fresh join answers from the journal — loaded again
/// exactly once. Catches state kept only in memory, or a wrong reload.
#[tokio::test(start_paused = true)]
async fn a_page_survives_the_room_emptying_and_reloads_from_the_journal() -> erris::Result<()> {
    let f = fixture();
    let a = join(&f).await;
    let a = be::ok!(a, "A joins")?;
    let b = join(&f).await;
    let mut b = be::ok!(b, "B joins")?;

    let actor = Actor::new(11);
    let took = a.edit(actor.typed("kept")).await;
    be::sure!(took.is_ok(), "A's edit is acknowledged")?;
    let event = be::some!(next_within(&mut b).await?, "B receives it")?;
    let kept = expect_edit(event)?;
    let actor_b = Actor::new(12);
    be::ok!(actor_b.apply(kept.as_ref()), "and applies it")?;
    be::eq!(actor_b.string(), "kept".to_string(), "B holds the page")?;

    drop(a);
    drop(b);
    let unloaded = f.rooms.open_pages().is_empty();
    be::sure!(unloaded, "the room unloaded once nobody was in it")?;
    be::sure!(f.journal.loads(f.page) == 1, "the open room loaded the journal exactly once")?;

    let c = join(&f).await;
    let c = be::ok!(c, "C joins after everybody left")?;
    be::sure!(f.journal.loads(f.page) == 2, "the fresh join loaded the journal again, exactly once")?;

    let synced = c.sync(&empty_state()).await;
    let reply = be::ok!(synced, "C syncs the whole page")?;
    let fresh = Actor::new(21);
    be::ok!(fresh.apply(&reply.update), "the reload applies to a fresh document")?;
    be::eq!(fresh.string(), "kept".to_string(), "the reloaded page is the page that was edited")?;
    be::eq!(f.rooms.open_pages(), vec![f.page], "and the room is open again")?;
    Ok(())
}

/// Two sessions race two hundred edits into the room; replaying the journal's appends in order into an empty
/// document yields exactly the room's document. Catches a journal order that parts from the apply order.
#[tokio::test(start_paused = true)]
async fn two_hundred_racing_edits_replay_from_the_journal_in_apply_order() -> erris::Result<()> {
    let f = fixture();
    let a = join(&f).await;
    let a = be::ok!(a, "A joins")?;
    let b = join(&f).await;
    let b = be::ok!(b, "B joins")?;

    let page = f.page;
    let first = tokio::spawn(async move {
        let actor = Actor::new(61);
        let mut stored = 0usize;
        for _ in 0..100 {
            let took = a.edit(actor.typed("a")).await;
            if took.is_ok() {
                stored += 1;
            }
        }
        (a, stored)
    });
    let second = tokio::spawn(async move {
        let actor = Actor::new(62);
        let mut stored = 0usize;
        for _ in 0..100 {
            let took = b.edit(actor.typed("b")).await;
            if took.is_ok() {
                stored += 1;
            }
        }
        (b, stored)
    });

    let (first, second) = tokio::join!(first, second);
    let (a, a_stored) = be::ok!(first, "A's task runs to the end, all edits acknowledged")?;
    let (_b, b_stored) = be::ok!(second, "B's task runs to the end, all edits acknowledged")?;
    be::sure!(a_stored == 100 && b_stored == 100, "two hundred edits were acknowledged")?;

    let stored = f.journal.appends(page);
    be::sure!(stored.len() == 200, "the journal holds every acknowledged edit")?;
    let replay = Actor::new(63);
    for update in &stored {
        be::ok!(replay.apply(update), "a journaled edit replays")?;
    }

    let synced = a.sync(&empty_state()).await;
    let reply = be::ok!(synced, "the room answers a sync from an empty state")?;
    let room = Actor::new(64);
    be::ok!(room.apply(&reply.update), "the room's whole state applies to a fresh document")?;

    be::eq!(room.string(), replay.string(), "the journal's order is the document's order")?;
    let kept = room.string().len();
    be::sure!(kept == 200, "every racing edit is in the page")?;
    Ok(())
}

/// Bytes that are no Yjs update are refused `Malformed`, and the journal never sees them. Catches storing
/// unchecked bytes.
#[tokio::test(start_paused = true)]
async fn bytes_that_are_no_update_are_refused_and_recorded_nowhere() -> erris::Result<()> {
    let f = fixture();
    let a = join(&f).await;
    let a = be::ok!(a, "A joins")?;

    // A varint that runs past the end of the bytes: nothing a Yjs encoder could ever emit.
    let junk = vec![0xff_u8, 0xff, 0xff, 0xff, 0xff];
    let refused = a.edit(junk).await.err();
    let malformed = matches!(refused, Some(Refusal::Malformed));
    be::sure!(malformed, "bytes that are no update are refused Malformed")?;

    let nothing_recorded = f.journal.append_count() == 0;
    be::sure!(nothing_recorded, "the journal recorded nothing for bytes it never saw")?;
    let took = a.edit(Actor::new(12).typed("sound")).await;
    be::sure!(took.is_ok(), "bytes refused at the door closed nothing: the room still takes an edit")?;
    Ok(())
}

/// A real update with one byte past its end is no update: the edit is refused `Malformed`, the journal
/// records nothing, and the room stays open — the same bytes without the trailing one are taken. Catches
/// `check_update` ignoring what trails the update it decoded, and journalling junk a reader will never
/// rebuild, one MiB of it per edit, forever.
#[tokio::test(start_paused = true)]
async fn an_update_with_a_trailing_byte_is_refused_and_recorded_nowhere() -> erris::Result<()> {
    let f = fixture();
    let a = join(&f).await;
    let a = be::ok!(a, "A joins")?;

    let actor = Actor::new(11);
    let update = actor.typed("a whole update, and then");
    let mut padded = update.clone();
    padded.push(0x00);
    let refused = a.edit(padded).await.err();
    let malformed = matches!(refused, Some(Refusal::Malformed));
    be::sure!(malformed, "a valid update plus one byte is refused Malformed")?;

    let nothing_recorded = f.journal.append_count() == 0;
    be::sure!(nothing_recorded, "the padded update never reached the journal")?;

    let took = a.edit(update).await;
    be::sure!(took.is_ok(), "the very update without its byte is taken: the door closed nothing")?;
    let stored = f.journal.appends(f.page).len();
    be::sure!(stored == 1, "and exactly the clean edit is in the journal")?;
    Ok(())
}

/// A state vector with one byte past its end is refused `Malformed` — while the very same bytes without the
/// trailing one are answered `Synced`. Catches a `sync` that decodes a state vector and steps over the junk
/// behind it.
#[tokio::test(start_paused = true)]
async fn a_state_vector_with_a_trailing_byte_is_refused() -> erris::Result<()> {
    let f = fixture();
    let a = join(&f).await;
    let a = be::ok!(a, "A joins")?;

    let mut padded = empty_state();
    padded.push(0x00);
    let refused = a.sync(&padded).await.err();
    let malformed = matches!(refused, Some(Refusal::Malformed));
    be::sure!(malformed, "a state vector plus one byte is refused Malformed")?;

    let synced = a.sync(&empty_state()).await;
    be::sure!(synced.is_ok(), "the same vector without the byte is answered `Synced`")?;
    Ok(())
}

/// An update past `max_update_bytes` is refused `TooLarge` before the journal is asked; a smaller one still
/// passes. Catches a missing size check.
#[tokio::test(start_paused = true)]
async fn an_update_past_the_size_limit_is_refused_and_stored_nowhere() -> erris::Result<()> {
    let f = fixture_with(Limits { max_update_bytes: 512, ..Limits::default() });
    let a = join(&f).await;
    let a = be::ok!(a, "A joins")?;

    let actor = Actor::new(11);
    let big = actor.typed(&"x".repeat(2_000));
    let over = big.len() > 512;
    be::sure!(over, "the test's update really is past the limit")?;
    let refused = a.edit(big).await.err();
    let too_large = matches!(refused, Some(Refusal::TooLarge { limit }) if limit == 512);
    be::sure!(too_large, "an update past the limit is refused TooLarge naming the limit")?;

    let nothing_stored = f.journal.append_count() == 0;
    be::sure!(nothing_stored, "the refused update never reached the journal")?;

    let fits = Actor::new(12).typed("fits");
    let small = a.edit(fits).await;
    be::sure!(small.is_ok(), "an update within the limit is still taken")?;
    Ok(())
}

/// A page whose stored updates hide a corrupt one cannot be opened at all: the join fails, no room is left
/// behind, and after the journal is repaired a join succeeds and shows the page. Catches skipping a broken
/// edit, or a poisoned room left to answer future joins.
#[tokio::test(start_paused = true)]
async fn a_corrupt_stored_update_fails_the_join_and_leaves_no_room() -> erris::Result<()> {
    let f = fixture();
    let good = Actor::new(21).typed("first");
    let junk = vec![0xff_u8, 0xff, 0xff, 0xff, 0xff];
    f.journal.set_page(f.page, vec![good.clone(), junk]);

    let failed = f.rooms.join(f.page, user()).await;
    let report = be::err!(failed, "a page with a corrupt stored update does not open")?;
    be::contains!(&report.to_string(), "does not decode", "the failure says what was wrong with the page")?;

    let no_room = f.rooms.open_pages().is_empty();
    be::sure!(no_room, "the failed load left no room behind")?;
    be::sure!(f.journal.loads(f.page) == 1, "the failed join loaded the journal once")?;

    f.journal.set_page(f.page, vec![good]);
    let repaired = f.rooms.join(f.page, user()).await;
    let c = be::ok!(repaired, "after the repair the page opens")?;
    be::sure!(f.journal.loads(f.page) == 2, "the next join asks the journal again")?;

    let synced = c.sync(&empty_state()).await;
    let reply = be::ok!(synced, "C syncs the whole page")?;
    let fresh = Actor::new(22);
    be::ok!(fresh.apply(&reply.update), "and it applies to a fresh document")?;
    be::eq!(fresh.string(), "first".to_string(), "the repaired page is the page that was stored")?;
    be::eq!(f.rooms.open_pages(), vec![f.page], "the room stands open now")?;
    Ok(())
}

/// A joiner is first sent the presence of everyone already in the room; presence travels while they type; a
/// departure gives the rest `Left`; and the last departure empties `open_pages()`. Catches lost presence, lost
/// leave, and a leaked room.
#[tokio::test(start_paused = true)]
async fn presence_travels_cursors_leave_and_the_room_empties() -> erris::Result<()> {
    let f = fixture();
    let a = join(&f).await;
    let mut a = be::ok!(a, "A joins")?;
    let b = join(&f).await;
    let mut b = be::ok!(b, "B joins")?;

    let took = a.presence(b"a".to_vec()).await;
    be::sure!(took.is_ok(), "A announces where it is")?;
    let took = b.presence(b"b".to_vec()).await;
    be::sure!(took.is_ok(), "B announces where it is")?;
    let event = be::some!(next_within(&mut b).await?, "B hears A's presence")?;
    let payload = expect_presence(event, a.conn())?;
    let heard_a = payload.as_ref() == b"a".as_slice();
    be::sure!(heard_a, "with A's payload")?;
    let event = be::some!(next_within(&mut a).await?, "A hears B's presence")?;
    let payload = expect_presence(event, b.conn())?;
    let heard_b = payload.as_ref() == b"b".as_slice();
    be::sure!(heard_b, "with B's payload")?;

    let c = join(&f).await;
    let mut c = be::ok!(c, "C joins last")?;
    let c_conn = c.conn();
    // C is greeted with both presences; the order between two known sessions is the room's choice.
    let greeted: Vec<(ConnId, Arc<[u8]>)> = {
        let first = be::some!(next_within(&mut c).await?, "C is greeted with a presence")?;
        let second = be::some!(next_within(&mut c).await?, "C is greeted with the other presence")?;
        let greet = |event: Event| {
            match event {
                Event::Presence { conn, payload, .. } => Some((conn, payload)),
                _ => None,
            }
        };
        let first = be::some!(greet(first), "the greeting carries a presence, nothing else")?;
        let second = be::some!(greet(second), "both greeting events are presences")?;
        vec![first, second]
    };
    let greeted_a = greeted.iter().any(|(conn, payload)| *conn == a.conn() && payload.as_ref() == b"a".as_slice());
    let greeted_b = greeted.iter().any(|(conn, payload)| *conn == b.conn() && payload.as_ref() == b"b".as_slice());
    be::sure!(greeted_a && greeted_b, "the greeting is the last presence of everyone already in the room")?;

    let took = c.presence(b"c".to_vec()).await;
    be::sure!(took.is_ok(), "C announces where it is")?;
    let event = be::some!(next_within(&mut a).await?, "A hears C's presence")?;
    let payload = expect_presence(event, c_conn)?;
    let heard_c = payload.as_ref() == b"c".as_slice();
    be::sure!(heard_c, "with C's payload")?;
    let event = be::some!(next_within(&mut b).await?, "B hears C's presence too")?;
    let _payload = expect_presence(event, c_conn)?;

    drop(c);
    let event = be::some!(next_within(&mut a).await?, "A hears C leave")?;
    expect_left(event, c_conn)?;
    let event = be::some!(next_within(&mut b).await?, "and so does B")?;
    expect_left(event, c_conn)?;

    drop(a);
    drop(b);
    let empty = f.rooms.open_pages().is_empty();
    be::sure!(empty, "the last departure empties open_pages() — the journal holds the page")?;
    Ok(())
}

/// A sync with a state vector that already holds everything gets an update that changes nothing and the room's
/// state vector equal to the client's. Catches sync sending the wrong diff.
#[tokio::test(start_paused = true)]
async fn sync_from_a_state_that_has_everything_changes_nothing() -> erris::Result<()> {
    let f = fixture();
    let a = join(&f).await;
    let a = be::ok!(a, "A joins")?;
    let b = join(&f).await;
    let mut b = be::ok!(b, "B joins")?;

    let actor = Actor::new(11);
    let took = a.edit(actor.typed("full")).await;
    be::sure!(took.is_ok(), "A's edit is acknowledged")?;
    let event = be::some!(next_within(&mut b).await?, "B receives it")?;
    let update = expect_edit(event)?;
    let actor_b = Actor::new(12);
    be::ok!(actor_b.apply(update.as_ref()), "and B now holds everything")?;

    let before = actor_b.state();
    let synced = b.sync(&before).await;
    let reply = be::ok!(synced, "B syncs with the state it has")?;
    be::ok!(actor_b.apply(&reply.update), "the answer is a well-formed update")?;
    be::eq!(actor_b.string(), "full".to_string(), "applying it changes nothing B has")?;
    be::eq!(reply.state, before, "the room's state vector is exactly the one B holds")?;
    Ok(())
}

/// A `Synced` update carries the room's whole delete set even to a session whose state vector already holds
/// every struct. The browser leans on this after every rejoin to tell whether the room holds its deletions
/// (D-013); without it, every open of a page that ever held one would send an edit. Catches a `sync` reply
/// trimming the delete set to the delta the state vector lacks.
#[tokio::test(start_paused = true)]
async fn a_sync_from_the_room_s_own_state_still_carries_the_room_s_whole_delete_set() -> erris::Result<()> {
    let f = fixture();
    let a = join(&f).await;
    let a = be::ok!(a, "A joins")?;
    let b = join(&f).await;
    let b = be::ok!(b, "B joins")?;

    let actor = Actor::new(11);
    let stored = a.edit(actor.typed("hello world")).await;
    be::sure!(stored.is_ok(), "the room stores an insertion")?;
    // The same actor deletes: an update whose whole content is a delete set, as any deletion is.
    let deletion = {
        let mut txn = actor.doc.transact_mut();
        actor.text.remove_range(&mut txn, 0, 6);
        txn.encode_update_v1()
    };
    let stored = a.edit(deletion).await;
    be::sure!(stored.is_ok(), "the room stores a deletion")?;

    let synced = b.sync(&empty_state()).await;
    let whole = be::ok!(synced, "B syncs and now holds everything the room has")?;
    let synced = b.sync(&whole.state).await;
    let again = be::ok!(synced, "B syncs again with the room's own state vector")?;

    let decoded = Update::decode_v1(&again.update).wrap_report(format_args!("the answer is a well-formed update"))?;
    let blocks = decoded.state_vector();
    be::sure!(blocks.is_empty(), "a state that holds every struct is sent no structs")?;
    let deletions = decoded.delete_set();
    be::sure!(!deletions.is_empty(), "the answer still carries the room's delete set")?;
    let full = Update::decode_v1(&whole.update).wrap_report(format_args!("the full answer is a well-formed update"))?;
    be::eq!(deletions, full.delete_set(), "and all of it: the same delete set a sync from nothing gets")?;
    Ok(())
}

/// A sync that waited behind an append the journal then refused is answered `Closed`, never from the document
/// that holds the unstored edit. Catches a sync that does not look again once it has the edit lock.
#[tokio::test(start_paused = true)]
async fn a_sync_that_waited_behind_a_refused_append_is_refused_too() -> erris::Result<()> {
    let f = fixture();
    let a = join(&f).await;
    let a = be::ok!(a, "A joins")?;
    let b = join(&f).await;
    let b = be::ok!(b, "B joins")?;

    let gate = be::ok!(f.journal.hold_appends(f.page).await, "the test holds this page's appends at the journal")?;
    f.journal.fail_next_append();
    let actor = Actor::new(11);
    let edit_handle = tokio::spawn(async move { a.edit(actor.typed("never stored")).await });
    reached_appends(&f, f.page, 1).await?;
    let sync_handle = tokio::spawn(async move { b.sync(&empty_state()).await });
    settled(50).await;
    let sync_pends = !sync_handle.is_finished();
    be::sure!(sync_pends, "the sync waits behind the edit being stored")?;

    drop(gate);
    let refused = be::ok!(within(edit_handle).await?, "the edit task does not die")?.err();
    let not_stored = matches!(refused, Some(Refusal::NotStored(_)));
    be::sure!(not_stored, "the journal refused the edit")?;
    let synced = be::ok!(within(sync_handle).await?, "the sync task does not die")?.err();
    let closed = matches!(synced, Some(Refusal::Closed));
    be::sure!(closed, "the sync that waited is refused, not answered from the unstored document")?;
    Ok(())
}

/// The document's `title` is the page's title: an edit into that root takes its copy for the tree along to
/// the journal, and an edit into any other root takes none. Catches the room always passing `None` (a page
/// renamed live while the tree keeps showing the old title forever), always passing `Some` (every body
/// keystroke rewrites the tree row), and a copy skipped when it is empty (an erased title stays in the tree).
#[tokio::test(start_paused = true)]
async fn an_edit_to_the_title_stores_its_copy_and_other_edits_store_none() -> erris::Result<()> {
    let f = fixture();
    let a = join(&f).await;
    let a = be::ok!(a, "A joins")?;

    // A client names the page the way the editor does: typing into the root text `title`. The copy the tree
    // gets folds the line break to a space and trims (D-014) — the copy, not the document's whole title.
    let typer = Doc::with_client_id(11);
    let title = typer.get_or_insert_text("title");
    let typed = {
        let mut txn = typer.transact_mut();
        title.push(&mut txn, "\nHi\nthere ");
        txn.encode_update_v1()
    };
    let took = a.edit(typed).await;
    be::sure!(took.is_ok(), "the room takes the title edit")?;
    let titles = f.journal.titles(f.page);
    let want = vec![Some("Hi there".to_owned())];
    be::eq!(&titles, &want, "the title edit appends with the tree's copy of it")?;

    // An edit into another root — any body text — changes no title and carries no copy.
    let actor = Actor::new(12);
    let took = a.edit(actor.typed("body")).await;
    be::sure!(took.is_ok(), "the room takes a body edit too")?;
    let titles = f.journal.titles(f.page);
    let want = vec![Some("Hi there".to_owned()), None];
    be::eq!(&titles, &want, "an edit that touches no title appends with None")?;

    // Deleting the whole title is a change too: the tree's copy becomes empty, not left as it was.
    let erased = {
        let mut txn = typer.transact_mut();
        let len = title.len(&txn);
        title.remove_range(&mut txn, 0, len);
        txn.encode_update_v1()
    };
    let took = a.edit(erased).await;
    be::sure!(took.is_ok(), "the room takes the erasing edit")?;
    let titles = f.journal.titles(f.page);
    let want = vec![Some("Hi there".to_owned()), None, Some(String::new())];
    be::eq!(&titles, &want, "an emptied title appends with an empty copy")?;
    // Mutation this catches: the icon copied whenever the title changes — a rename rewrites the tree's icon.
    be::eq!(f.journal.icons(f.page), vec![None, None, None], "no edit of the title carries an icon copy")?;
    Ok(())
}

/// The document's `page.icon` is the page's icon: an edit into that key takes its copy for the tree along to
/// the journal, an edit into any other root takes none, and a mark the tree cannot show (over 64 bytes) is a
/// change the document keeps and the tree goes without.
///
/// Mutation this catches: the icon never read (always `None`, the tree
/// shows no icon ever), the read done always (`Some` on a body edit rewrites the tree row), and the copy
/// skipped (an over-long icon reaching the tree).
#[tokio::test(start_paused = true)]
async fn an_edit_to_the_icon_stores_its_copy() -> erris::Result<()> {
    let f = fixture();
    let a = join(&f).await;
    let a = be::ok!(a, "A joins")?;

    // A client names the icon the way the editor does: a string under `icon` of the root map `page`. The
    // copy the tree gets trims (D-021) — `" 🌿 "` rides as `"🌿"`.
    let typer = Doc::with_client_id(11);
    let page = typer.get_or_insert_map("page");
    let set = {
        let mut txn = typer.transact_mut();
        page.insert(&mut txn, "icon", " 🌿 ");
        txn.encode_update_v1()
    };
    let took = a.edit(set).await;
    be::sure!(took.is_ok(), "the room takes the icon edit")?;
    let icons = f.journal.icons(f.page);
    let want = vec![Some(Some("🌿".to_owned()))];
    be::eq!(&icons, &want, "the icon edit appends with the tree's copy of it")?;

    // An edit into another root — any body text — changes no icon and carries no copy.
    let actor = Actor::new(12);
    let took = a.edit(actor.typed("body")).await;
    be::sure!(took.is_ok(), "the room takes a body edit too")?;
    let icons = f.journal.icons(f.page);
    let want = vec![Some(Some("🌿".to_owned())), None];
    be::eq!(&icons, &want, "an edit that touches no icon appends with None")?;

    // Removing the key is a change too: the tree's copy becomes none, not left as it was.
    let erased = {
        let mut txn = typer.transact_mut();
        page.remove(&mut txn, "icon");
        txn.encode_update_v1()
    };
    let took = a.edit(erased).await;
    be::sure!(took.is_ok(), "the room takes the removing edit")?;

    // A mark of 65 bytes stands in the document but is past the 64 bytes the tree keeps: the change rides,
    // its copy is none.
    let over_long = "x".repeat(65);
    let long = {
        let mut txn = typer.transact_mut();
        page.insert(&mut txn, "icon", over_long);
        txn.encode_update_v1()
    };
    let took = a.edit(long).await;
    be::sure!(took.is_ok(), "the room takes the over-long edit")?;
    let icons = f.journal.icons(f.page);
    let want = vec![Some(Some("🌿".to_owned())), None, Some(None), Some(None)];
    be::eq!(&icons, &want, "a removed icon and an over-long mark both append with Some(None)")?;
    Ok(())
}

/// An icon that is not a string is no icon: setting a number under the icon key changes no icon the tree can
/// show, so the edit carries no copy.
///
/// Mutation this catches: a non-string value read as an icon.
#[tokio::test(start_paused = true)]
async fn an_icon_that_is_not_a_string_is_no_icon() -> erris::Result<()> {
    let f = fixture();
    let a = join(&f).await;
    let a = be::ok!(a, "A joins")?;

    let typer = Doc::with_client_id(11);
    let page = typer.get_or_insert_map("page");
    let set = {
        let mut txn = typer.transact_mut();
        page.insert(&mut txn, "icon", Any::from(5));
        txn.encode_update_v1()
    };
    let took = a.edit(set).await;
    be::sure!(took.is_ok(), "the room takes the edit")?;
    let icons = f.journal.icons(f.page);
    let want = vec![None];
    be::eq!(&icons, &want, "a non-string icon is no icon before or after, and carries no copy")?;
    Ok(())
}

fn expect_comments(event: Event) -> erris::Result<()> {
    match event {
        Event::Comments => Ok(()),
        other => Err(erris::report!(format!("expected a Comments event, the room sent {other:?}"))),
    }
}

/// A change of comments is told to every session on the page, once each, and to no other page; a page nobody has
/// open gets no room for it. Catches the event sent to all but one (a `fan_out` with an `except`), every room told,
/// and a room opened or loaded for the signal.
#[tokio::test(start_paused = true)]
async fn a_change_of_comments_reaches_every_session_and_opens_no_room() -> erris::Result<()> {
    let f = fixture();
    let a = join(&f).await;
    let mut a = be::ok!(a, "A joins the page")?;
    let b = join(&f).await;
    let mut b = be::ok!(b, "B joins the page")?;
    let elsewhere = f.rooms.join(PageId::generate(), user()).await;
    let mut elsewhere = be::ok!(elsewhere, "C joins another page")?;

    f.rooms.comments_changed(f.page);
    let event = be::some!(next_within(&mut a).await?, "A hears that the comments changed")?;
    expect_comments(event)?;
    let event = be::some!(next_within(&mut b).await?, "and so does B")?;
    expect_comments(event)?;
    let quiet = stays_quiet(&mut a).await;
    be::sure!(quiet, "A hears it once")?;
    let quiet = stays_quiet(&mut b).await;
    be::sure!(quiet, "and B once")?;
    let quiet = stays_quiet(&mut elsewhere).await;
    be::sure!(quiet, "the other page hears nothing")?;

    let nobody = PageId::generate();
    let open_before = f.rooms.open_pages();
    f.rooms.comments_changed(nobody);
    settled(8).await;
    be::eq!(f.rooms.open_pages(), open_before, "no room is opened for a page nobody has open")?;
    be::eq!(f.journal.loads(nobody), 0, "and nothing is loaded for it")?;
    Ok(())
}

/// A session that never reads is closed alone by a change of comments that does not fit its queue, the reader
/// hears every change and the slow one's `Left`, and the room goes on. A queue of 2, not 1: the reader holds the
/// third `Comments` when the `Left` arrives, and a queue of 1 would close it too. Catches the signal waiting for a
/// slow client, or closing the room.
#[tokio::test(start_paused = true)]
async fn a_full_queue_loses_only_its_own_session_to_comments() -> erris::Result<()> {
    let f = fixture_with(Limits { queue: 2, ..Limits::default() });
    let reader = join(&f).await;
    let mut reader = be::ok!(reader, "the reader joins")?;
    let slow = join(&f).await;
    let mut slow = be::ok!(slow, "the slow one joins — and will never read")?;

    for round in 1..=3 {
        f.rooms.comments_changed(f.page);
        let event = be::some!(next_within(&mut reader).await?, "the reader hears every change (round {round})")?;
        expect_comments(event)?;
    }
    let event = be::some!(next_within(&mut reader).await?, "the reader hears the slow one leave")?;
    expect_left(event, slow.conn())?;

    let first = be::some!(next_within(&mut slow).await?, "the slow one holds the first change it buffered")?;
    expect_comments(first)?;
    let second = be::some!(next_within(&mut slow).await?, "and the second, and only those two")?;
    expect_comments(second)?;
    let ended = next_within(&mut slow).await?;
    be::sure!(ended.is_none(), "the closed session's stream ends after what it had buffered")?;

    be::eq!(f.rooms.open_pages(), vec![f.page], "the room stays open")?;
    let actor = Actor::new(51);
    let took = slow.edit(actor.typed("late")).await.err();
    be::sure!(matches!(took, Some(Refusal::Closed)), "the slow one is refused Closed")?;
    Ok(())
}

fn expect_inbox(event: Event) -> erris::Result<()> {
    match event {
        Event::Inbox => Ok(()),
        other => Err(erris::report!(format!("expected an Inbox event, the room sent {other:?}"))),
    }
}

/// A change of a member's Inbox reaches each of their sessions, once, on whichever page it is, and nobody else's,
/// not even a session on the same page; a member with no session gets nothing, and no room is opened or loaded for
/// it. Catches only the page's room told, every session told (`tell_all`), and a room opened for the signal.
#[tokio::test(start_paused = true)]
async fn an_inbox_change_reaches_every_session_of_the_member_and_no_other() -> erris::Result<()> {
    let f = fixture();
    let ann = user();
    let ben = user();
    let other = PageId::generate();
    let here = f.rooms.join(f.page, ann).await;
    let mut here = be::ok!(here, "Ann joins the page")?;
    let there = f.rooms.join(other, ann).await;
    let mut there = be::ok!(there, "Ann joins another page in a second tab")?;
    let beside = f.rooms.join(f.page, ben).await;
    let mut beside = be::ok!(beside, "Ben joins Ann's first page")?;

    f.rooms.inbox_changed(&[ann]);
    let event = be::some!(next_within(&mut here).await?, "Ann's first tab hears her Inbox changed")?;
    expect_inbox(event)?;
    let event = be::some!(next_within(&mut there).await?, "and so does her tab on the other page")?;
    expect_inbox(event)?;
    let quiet = stays_quiet(&mut here).await;
    be::sure!(quiet, "the first tab hears it once")?;
    let quiet = stays_quiet(&mut there).await;
    be::sure!(quiet, "and the second once")?;
    let quiet = stays_quiet(&mut beside).await;
    be::sure!(quiet, "Ben, on the same page, hears nothing")?;

    let open_before = f.rooms.open_pages();
    let loads = (f.journal.loads(f.page), f.journal.loads(other));
    f.rooms.inbox_changed(&[user()]);
    f.rooms.inbox_changed(&[]);
    settled(8).await;
    be::eq!(f.rooms.open_pages(), open_before, "no room is opened for a member with no page open")?;
    be::eq!((f.journal.loads(f.page), f.journal.loads(other)), loads, "and nothing is loaded for them")?;
    let quiet = stays_quiet(&mut here).await;
    be::sure!(quiet, "and Ann hears nothing of another member's change")?;
    let quiet = stays_quiet(&mut beside).await;
    be::sure!(quiet, "nor does Ben")?;
    Ok(())
}
