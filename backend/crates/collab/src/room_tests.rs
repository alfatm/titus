//! Unit tests for [`crate::room`]: the rooms driven through their Rust API over the in-memory journal.
//! Every test names the mutation of "never lose an edit" it exists to catch. No test depends on wall-clock
//! timing: the runtime's clock is paused, deliveries the room promises are already queued when they are read,
//! and a silence is proven by a timer the paused clock only reaches when nothing else can run.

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
use yrs::{Doc, GetString, ReadTxn, StateVector, Text, TextRef, Transact, Update};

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

/// The next event, under the promise that the room delivers what it acknowledged.
async fn next_within<J: Journal>(session: &mut Session<J>) -> erris::Result<Option<Event>> {
    let arrived = timeout(PATIENCE, session.next()).await;
    let event = arrived.ok();
    match event {
        Some(event) => Ok(event),
        None => Err(erris::report!("the room never sent the event it owes this session")),
    }
}

/// True when the session's queue stays empty: the room has nothing to tell it (for now).
async fn stays_quiet<J: Journal>(session: &mut Session<J>) -> bool {
    timeout(PATIENCE, session.next()).await.is_err()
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

/// While the journal holds an append, the edit has not returned and the others have heard nothing; the moment
/// the append is stored, both do. Catches acknowledging or broadcasting an edit before it is stored (D-008).
#[tokio::test(start_paused = true)]
async fn an_edit_is_acknowledged_only_once_the_journal_stored_it() -> erris::Result<()> {
    let f = fixture();
    let a = join(&f).await;
    let a = be::ok!(a, "A joins")?;
    let b = join(&f).await;
    let mut b = be::ok!(b, "B joins")?;

    let gate = f.journal.hold_appends().await;
    let handle = tokio::spawn(async move {
        let actor = Actor::new(11);
        a.edit(actor.typed("stored later")).await
    });
    for _ in 0..1000 {
        if f.journal.arrived() > 0 {
            break;
        }
        yield_now().await;
    }

    be::sure!(f.journal.arrived() == 1, "the edit's append has reached the journal")?;
    let unfinished = !handle.is_finished();
    be::sure!(unfinished, "edit has not returned while its append waits at the journal")?;
    let nothing_stored = f.journal.appends(f.page).is_empty();
    be::sure!(nothing_stored, "nothing is stored while the journal holds the append")?;
    let quiet = stays_quiet(&mut b).await;
    be::sure!(quiet, "the other session has received nothing while the edit is unacknowledged")?;

    drop(gate);
    let acked = be::ok!(handle.await, "the edit task does not die")?;
    be::sure!(acked.is_ok(), "the edit is acknowledged once the journal has stored it")?;

    let event = be::some!(next_within(&mut b).await?, "the stored edit reaches the other session")?;
    let update = expect_edit(event)?;
    let actor_b = Actor::new(12);
    be::ok!(actor_b.apply(update.as_ref()), "A's stored edit applies to B's document")?;
    be::eq!(actor_b.string(), "stored later".to_string(), "B now holds what A typed")?;
    Ok(())
}

/// A journal that refuses an append refuses the edit too: `NotStored`, the others hear nothing, and a sync
/// answers with the document as it was. Catches applying an edit before storing it.
#[tokio::test(start_paused = true)]
async fn a_failed_append_refuses_the_edit_and_leaves_the_page_untouched() -> erris::Result<()> {
    let f = fixture();
    let a = join(&f).await;
    let a = be::ok!(a, "A joins")?;
    let b = join(&f).await;
    let mut b = be::ok!(b, "B joins")?;

    let actor = Actor::new(11);
    f.journal.fail_next_append();
    let refused = a.edit(actor.typed("lost")).await.err();
    let refused_journal = matches!(refused, Some(Refusal::NotStored(_)));
    be::sure!(refused_journal, "an edit the journal refused answers NotStored")?;

    let quiet = stays_quiet(&mut b).await;
    be::sure!(quiet, "nobody hears of an edit that was not stored")?;
    let nothing_recorded = f.journal.appends(f.page).is_empty();
    be::sure!(nothing_recorded, "the journal recorded nothing")?;

    let synced = b.sync(&empty_state()).await;
    let reply = be::ok!(synced, "a sync answers")?;
    let fresh = Actor::new(21);
    be::ok!(fresh.apply(&reply.update), "the sync's update applies to a fresh document")?;
    be::eq!(fresh.string(), String::new(), "the document the room answers from is unchanged")?;
    Ok(())
}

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
    be::sure!(f.journal.loads() == 1, "the open room loaded the journal exactly once")?;

    let c = join(&f).await;
    let c = be::ok!(c, "C joins after everybody left")?;
    be::sure!(f.journal.loads() == 2, "the fresh join loaded the journal again, exactly once")?;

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
    Ok(())
}

/// An update past `max_update_bytes` is refused `TooLarge` before the journal is asked; a smaller one still
/// passes. Catches a missing size check.
#[tokio::test(start_paused = true)]
async fn an_update_past_the_size_limit_is_refused_and_stored_nowhere() -> erris::Result<()> {
    let f = fixture_with(Limits { max_update_bytes: 512, max_presence_bytes: 4_096, queue: 16 });
    let a = join(&f).await;
    let a = be::ok!(a, "A joins")?;

    let actor = Actor::new(11);
    let big = actor.typed(&"x".repeat(2_000));
    be::sure!(big.len() > 512, "the test's update really is past the limit")?;
    let refused = a.edit(big).await.err();
    let too_large = matches!(refused, Some(Refusal::TooLarge { limit }) if limit == 512);
    be::sure!(too_large, "an update past the limit is refused TooLarge naming the limit")?;

    let nothing_stored = f.journal.append_count() == 0;
    be::sure!(nothing_stored, "the refused update never reached the journal")?;

    let small = a.edit(actor.typed("fits")).await;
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
    be::sure!(f.journal.loads() == 1, "the failed join loaded the journal once")?;

    f.journal.set_page(f.page, vec![good]);
    let repaired = f.rooms.join(f.page, user()).await;
    let c = be::ok!(repaired, "after the repair the page opens")?;
    be::sure!(f.journal.loads() == 2, "the next join asks the journal again")?;

    let synced = c.sync(&empty_state()).await;
    let reply = be::ok!(synced, "C syncs the whole page")?;
    let fresh = Actor::new(22);
    be::ok!(fresh.apply(&reply.update), "and it applies to a fresh document")?;
    be::eq!(fresh.string(), "first".to_string(), "the repaired page is the page that was stored")?;
    be::eq!(f.rooms.open_pages(), vec![f.page], "the room stands open now")?;
    Ok(())
}

/// Ten joins of one empty room share a single journal load. Catches a load per joiner.
#[tokio::test(start_paused = true)]
async fn ten_concurrent_joins_load_an_empty_room_once() -> erris::Result<()> {
    let f = fixture();
    let mut handles = Vec::new();
    for _ in 0..10 {
        let rooms = Arc::clone(&f.rooms);
        let page = f.page;
        handles.push(tokio::spawn(async move { rooms.join(page, user()).await }));
    }
    let mut sessions = Vec::new();
    for handle in handles {
        let joined = be::ok!(handle.await, "a joining task runs")?;
        sessions.push(be::ok!(joined, "its join opens the room")?);
    }

    be::sure!(f.journal.loads() == 1, "ten joins of an empty room load the journal exactly once")?;
    be::eq!(f.rooms.open_pages(), vec![f.page], "and one room holds them all")?;
    be::sure!(sessions.len() == 10, "every join got its own session")?;
    Ok(())
}

/// A session that stops listening is closed alone, after its own queue fills: its `next` ends on the events it
/// had already buffered, its later calls answer `Closed`, and the room keeps taking edits for everybody else.
/// Catches a slow client blocking the room, or the room falling instead of the slow one.
#[tokio::test(start_paused = true)]
async fn a_session_that_stops_listening_closes_alone() -> erris::Result<()> {
    let f = fixture_with(Limits { max_update_bytes: 1_048_576, max_presence_bytes: 4_096, queue: 2 });
    let a = join(&f).await;
    let a = be::ok!(a, "A joins")?;
    let b = join(&f).await;
    let mut b = be::ok!(b, "B joins — and will never read")?;
    let c = join(&f).await;
    let mut c = be::ok!(c, "C joins — and reads everything")?;

    let actor = Actor::new(41);
    for round in 1..=4 {
        let took = a.edit(actor.typed("tick")).await;
        be::sure!(took.is_ok(), "the room keeps acknowledging edits while B stops listening (round {round})")?;
        let event = be::some!(next_within(&mut c).await?, "C receives every edit (round {round})")?;
        let _update = expect_edit(event)?;
    }

    let first = be::some!(next_within(&mut b).await?, "B still holds the first event it buffered")?;
    let _update = expect_edit(first)?;
    let second = be::some!(next_within(&mut b).await?, "B still holds the second, and only those two")?;
    let _update = expect_edit(second)?;
    let ended = timeout(PATIENCE, b.next()).await;
    let drained = ended.as_ref().is_ok_and(|event| event.is_none());
    be::sure!(drained, "the closed session's stream ends after what it had buffered")?;

    let late = actor.typed("late");
    let refused = b.edit(late).await.err();
    let closed = matches!(refused, Some(Refusal::Closed));
    be::sure!(closed, "the closed session is refused Closed")?;

    let took = a.edit(actor.typed("after")).await;
    be::sure!(took.is_ok(), "the room goes on acknowledging edits")?;
    let event = be::some!(next_within(&mut c).await?, "and C still receives them all")?;
    let _update = expect_edit(event)?;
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
