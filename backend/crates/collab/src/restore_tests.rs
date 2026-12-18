//! Unit tests for the room restore ([`Rooms::restore`]): every test names the mutation it exists to catch. The
//! fixture and the helpers are the ones `room_tests.rs` uses — copied here, never edited there. No test depends
//! on wall-clock timing: the runtime's clock is paused, the journal's gates make callers really yield, and a
//! silence is proven by a timer the paused clock only reaches when nothing else can run.

use crate::room::{Event, Limits, Refusal, Restored, Rooms, Session};
use crate::test_journal::TestJournal;
use erris::prelude::*;
use erris::{WrapReport, be};
use model::id::{PageId, UserId};
use std::sync::Arc;
use tokio::task::yield_now;
use tokio::time::{Duration, timeout};
use yrs::updates::decoder::Decode;
use yrs::updates::encoder::Encode;
use yrs::{Doc, GetString, Map, MapRef, StateVector, Text, TextRef, Transact, Update};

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

/// One client's page: the title text and the page map — the roots the editor writes, under the names it gives
/// them (D-014, D-021). The roots are taken before any transaction, so the updates it makes identify their
/// author by the client's id.
struct Titled {
    doc: Doc,
    title: TextRef,
    page: MapRef,
}

impl Titled {
    /// A client with its own id.
    fn new(client: u64) -> Self {
        let doc = Doc::with_client_id(client);
        let title = doc.get_or_insert_text("title");
        let page = doc.get_or_insert_map("page");
        Self { doc, title, page }
    }

    /// Replaces the whole title with `text` and returns the update (v1) a client would send for it.
    fn retitle(&self, text: &str) -> Vec<u8> {
        let mut txn = self.doc.transact_mut();
        let len = self.title.len(&txn);
        self.title.remove_range(&mut txn, 0, len);
        self.title.insert(&mut txn, 0, text);
        txn.encode_update_v1()
    }

    /// Puts `icon` under the page map's `icon` key, or takes it out with `None`, and returns the update.
    fn set_icon(&self, icon: Option<&str>) -> Vec<u8> {
        let mut txn = self.doc.transact_mut();
        match icon {
            Some(icon) => {
                self.page.insert(&mut txn, "icon", icon);
            }
            None => {
                self.page.remove(&mut txn, "icon");
            }
        };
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

    /// The title the document holds.
    fn title(&self) -> String {
        self.title.get_string(&self.doc.transact())
    }
}

/// Seeds the page with one client's two edits — a title of "One", then one of "Two" — and returns the client
/// with both updates.
fn seeded(f: &Fixture, client: u64) -> (Titled, Vec<u8>, Vec<u8>) {
    let titled = Titled::new(client);
    let one = titled.retitle("One");
    let two = titled.retitle("Two");
    f.journal.set_page(f.page, vec![one.clone(), two.clone()]);
    (titled, one, two)
}

/// The page as it reads once `updates` are applied in order, with its title.
fn title_of(updates: &[Vec<u8>]) -> erris::Result<String> {
    let state = crate::state_at(PageId::generate(), updates)?;
    let reader = Doc::new();
    let decoded = Update::decode_v1(&state).wrap_report(format_args!("the replayed state does not decode"))?;
    reader.transact_mut().apply_update(decoded).wrap_report(format_args!("the replayed state does not apply"))?;
    let title = reader.get_or_insert_text("title");
    Ok(title.get_string(&reader.transact()))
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
async fn next_within(session: &mut Session<TestJournal>) -> erris::Result<Option<Event>> {
    within(session.next()).await
}

/// Reads everything the session's queue holds and then goes quiet; bounded and clock-paused, so it ends when
/// the queue is simply empty.
async fn drain(session: &mut Session<TestJournal>) -> Vec<Event> {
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

fn expect_edit(event: Event) -> erris::Result<Arc<[u8]>> {
    match event {
        Event::Edit(update) => Ok(update),
        other => Err(erris::report!(format!("expected an Edit event, the room sent {other:?}"))),
    }
}

/// The `Event::Edit` the session must hear, past any `Left` that comes first.
async fn heard(session: &mut Session<TestJournal>) -> erris::Result<Arc<[u8]>> {
    let event = next_within(session).await?;
    let event = be::some!(event, "the session hears of the page")?;
    let event = match event {
        Event::Left { .. } => {
            let event = next_within(session).await?;
            be::some!(event, "the session hears of the page after the server's session leaves")?
        }
        other => other,
    };
    expect_edit(event)
}

/// Nobody holds the page: the restore loads the room for this, files the one edit it stored as a restore of
/// edit 1, and leaves nothing open.
///
/// Mutation this catches: `restored_from` not passed (`None`); the title copy not passed; the room kept open by
/// the restore.
#[tokio::test(start_paused = true)]
async fn a_restore_of_an_idle_page_is_one_filed_edit() -> erris::Result<()> {
    let f = fixture();
    let (_titled, one, two) = seeded(&f, 11);

    let restored = f.rooms.restore(f.page, user(), 1).await?;
    be::sure!(restored == Restored::Changed, "a restore of an idle page reports Changed")?;

    let stored = f.journal.appends(f.page);
    be::sure!(stored.len() == 1, "exactly one edit was stored")?;
    let restores = f.journal.restores(f.page);
    be::eq!(&restores, &vec![Some(1_i64)], "the stored edit is filed as a restore of edit 1")?;
    let titles = f.journal.titles(f.page);
    be::eq!(&titles, &vec![Some("One".to_owned())], "the stored edit carries the title's copy")?;

    let mut all = vec![one, two];
    all.extend(stored.iter().cloned());
    let title = title_of(&all)?;
    be::eq!(&title, &"One".to_owned(), "the page now reads as it did right after edit 1")?;
    let open = f.rooms.open_pages();
    be::sure!(open.is_empty(), "the restore leaves no room open")?;
    Ok(())
}

/// A and B are on the page: each hears the restore as an `Event::Edit` exactly as stored, a witness holding the
/// history and those bytes reads "One", and the room goes on taking the clients' edits.
///
/// Mutation this catches: the fan-out skipped or excluding a client; the restore closing the room under its
/// sessions; a client's edit filed as a restore.
#[tokio::test(start_paused = true)]
async fn everyone_on_the_page_receives_the_restore() -> erris::Result<()> {
    let f = fixture();
    let (_titled, one, two) = seeded(&f, 11);
    let a = join(&f).await;
    let mut a = be::ok!(a, "A joins")?;
    let b = join(&f).await;
    let mut b = be::ok!(b, "B joins")?;

    let restored = f.rooms.restore(f.page, user(), 1).await?;
    be::sure!(restored == Restored::Changed, "the restore changed the page")?;
    let stored = f.journal.appends(f.page);
    be::sure!(stored.len() == 1, "exactly one edit was stored")?;

    let a_update = heard(&mut a).await?;
    let b_update = heard(&mut b).await?;
    let same_a = match stored.first() {
        Some(first) => a_update.as_ref() == first.as_slice(),
        None => false,
    };
    let same_b = match stored.first() {
        Some(first) => b_update.as_ref() == first.as_slice(),
        None => false,
    };
    be::sure!(same_a && same_b, "both sessions received the restore exactly as stored")?;

    let witness = Titled::new(21);
    be::ok!(witness.apply(one.as_slice()), "the witness takes the first stored edit")?;
    be::ok!(witness.apply(two.as_slice()), "the witness takes the second stored edit")?;
    be::ok!(witness.apply(a_update.as_ref()), "the witness takes the edit the room sent")?;
    let title = witness.title();
    be::eq!(&title, &"One".to_owned(), "the witness holding the history and the sent bytes reads One")?;

    // The room goes on: A sends one more edit, and it is filed as a client's edit.
    let client = Doc::with_client_id(31);
    let text = client.get_or_insert_text("t");
    let typed = {
        let mut txn = client.transact_mut();
        text.push(&mut txn, "later");
        txn.encode_update_v1()
    };
    let took = a.edit(typed).await;
    be::sure!(took.is_ok(), "the room takes an edit after the restore")?;
    let restores = f.journal.restores(f.page);
    be::eq!(&restores, &vec![Some(1_i64), None], "the client's edit is filed as a client's edit")?;
    Ok(())
}

/// The head already reads as edit 2: the restore stores nothing, tells nobody, and leaves the room open.
///
/// Mutation this catches: an empty edit stored as a version; the room closed by a restore that changed nothing.
#[tokio::test(start_paused = true)]
async fn a_restore_that_changes_nothing_stores_nothing() -> erris::Result<()> {
    let f = fixture();
    let (titled, _one, _two) = seeded(&f, 11);
    let a = join(&f).await;
    let mut a = be::ok!(a, "A joins")?;

    let restored = f.rooms.restore(f.page, user(), 2).await?;
    be::sure!(restored == Restored::Unchanged, "a restore to the head reports Unchanged")?;
    be::sure!(f.journal.appends(f.page).is_empty(), "nothing was stored")?;
    let events = drain(&mut a).await;
    let told = events.iter().any(|event| matches!(event, Event::Edit(_)));
    be::sure!(!told, "nobody was told anything")?;
    let took = a.edit(titled.retitle("Later")).await;
    be::sure!(took.is_ok(), "the room still takes an edit")?;
    Ok(())
}

/// The history holds edits 1 and 2 only: a restore to 0 or to 3 opens no room at all.
///
/// Mutation this catches: joining (loading the room) before checking the number.
#[tokio::test(start_paused = true)]
async fn a_number_the_history_lacks_opens_nothing() -> erris::Result<()> {
    let f = fixture();
    let (_titled, _one, _two) = seeded(&f, 11);

    let below = f.rooms.restore(f.page, user(), 0).await?;
    be::sure!(below == Restored::NoSuchEdit, "a restore below the first edit reports NoSuchEdit")?;
    let past = f.rooms.restore(f.page, user(), 3).await?;
    be::sure!(past == Restored::NoSuchEdit, "a restore past the newest edit reports NoSuchEdit")?;
    be::sure!(f.journal.appends(f.page).is_empty(), "nothing was stored")?;
    be::sure!(f.journal.loads(f.page) == 0, "no room was joined for a number the history lacks")?;
    Ok(())
}

/// A's edit holds the room's edit lock while its append waits at the journal: the restore computes its revert
/// against the document under that lock — "Three" — and lands after the edit.
///
/// Mutation this catches: a restore that does not wait on the edit lock (it would reach the journal ahead of,
/// or between, the edit before it), and a revert computed against the journal rather than the room's document
/// (the page would end as a merge of "One" and "Three").
#[tokio::test(start_paused = true)]
async fn a_restore_waits_for_the_edit_ahead_of_it() -> erris::Result<()> {
    let f = fixture();
    let (titled, one, two) = seeded(&f, 11);
    let a = join(&f).await;
    let a = be::ok!(a, "A joins")?;

    let gate = be::ok!(f.journal.hold_appends(f.page).await, "the test holds this page's appends at the journal")?;
    let three = titled.retitle("Three");
    let expected_first = three.clone();
    let handle = tokio::spawn(async move { a.edit(three).await });
    reached_appends(&f, f.page, 1).await?;

    let restoring = {
        let rooms = Arc::clone(&f.rooms);
        let page = f.page;
        tokio::spawn(async move { rooms.restore(page, user(), 1).await })
    };
    // The restore's wait is polled, not merely yielded through: on a paused clock the replay's task off the
    // runtime needs the yield window to run, so the window runs until the journal's count says the restore
    // reached its append — or 2000 yields pass and the count still says it did not, which is what the test
    // below reads.
    let mut seen = f.journal.arrived(f.page);
    for _ in 0..2000 {
        if seen == 2 {
            break;
        }
        settled(1).await;
        seen = f.journal.arrived(f.page);
    }
    let pends = !restoring.is_finished();
    be::sure!(pends, "the restore waits behind the edit for the room's edit lock")?;
    be::sure!(seen == 1, "the journal still saw only the append held at its door")?;

    drop(gate);
    let edit = be::ok!(within(handle).await?, "the edit task does not die")?;
    be::sure!(edit.is_ok(), "the edit ahead of the restore is taken")?;
    let joined = within(restoring).await?;
    let outcome = be::ok!(joined, "the restore task does not die")?;
    let restored = be::ok!(outcome, "the restore answers with a verdict")?;
    be::sure!(restored == Restored::Changed, "the restore lands after the edit")?;

    let stored = f.journal.appends(f.page);
    be::sure!(stored.len() == 2, "exactly two edits were stored")?;
    let first = match stored.first() {
        Some(first) => first == &expected_first,
        None => false,
    };
    be::sure!(first, "the journal saw A's edit first and the restore's second")?;
    let mut all = vec![one, two];
    all.extend(stored.iter().cloned());
    let title = title_of(&all)?;
    be::eq!(&title, &"One".to_owned(), "the page ended as edit 1's page, not a merge of One and Three")?;
    Ok(())
}

/// The journal refuses the restore's append: the room closes with the revert applied to its document and its
/// storage unknown, and a fresh join reloads the page clean.
///
/// Mutation this catches: a room that lives on with a restore of unknown storage applied to its document.
#[tokio::test(start_paused = true)]
async fn a_restore_the_journal_did_not_store_closes_the_room() -> erris::Result<()> {
    let f = fixture();
    let (_titled, _one, _two) = seeded(&f, 11);
    let a = join(&f).await;
    let mut a = be::ok!(a, "A joins")?;

    f.journal.fail_next_append();
    let refused = f.rooms.restore(f.page, user(), 1).await.err();
    be::sure!(refused.is_some(), "a restore the journal did not store fails")?;

    let events = drain(&mut a).await;
    let told = events.iter().any(|event| matches!(event, Event::Edit(_)));
    be::sure!(!told, "the closed room told A nothing of the restore it did not store")?;
    let late = a.edit(Vec::new()).await.err();
    let closed = matches!(late, Some(Refusal::Closed));
    be::sure!(closed, "a later call to the closed room answers Closed")?;

    let c = join(&f).await;
    let c = be::ok!(c, "C joins after the close")?;
    be::sure!(f.journal.loads(f.page) == 2, "the new join reloaded the page from the journal")?;
    let synced = c.sync(&empty_state()).await;
    let reply = be::ok!(synced, "C syncs the whole page")?;
    let witness = Titled::new(21);
    be::ok!(witness.apply(&reply.update), "the reload applies to a fresh document")?;
    be::eq!(&witness.title(), &"Two".to_owned(), "the page reloads as the journal holds it")?;
    Ok(())
}

/// The client's limit is 64 bytes here: the restore's 300-byte edit is stored whole, as one edit.
///
/// Mutation this catches: the client's size limit applied to the restore (refused, or split into several edits).
#[tokio::test(start_paused = true)]
async fn a_restore_past_the_clients_limit_is_stored_whole() -> erris::Result<()> {
    let f = fixture_with(Limits { max_update_bytes: 64, ..Limits::default() });
    let titled = Titled::new(11);
    let big = "A".repeat(300);
    let one = titled.retitle(&big);
    let two = titled.retitle("Two");
    f.journal.set_page(f.page, vec![one.clone(), two.clone()]);
    let a = join(&f).await;
    let mut a = be::ok!(a, "A joins")?;

    let restored = f.rooms.restore(f.page, user(), 1).await?;
    be::sure!(restored == Restored::Changed, "the restore changed the page")?;
    let stored = f.journal.appends(f.page);
    be::sure!(stored.len() == 1, "exactly one append, whole")?;
    let first = match stored.first() {
        Some(first) => first,
        None => return Err(erris::report!("the restore's edit is missing from the journal")),
    };
    be::sure!(first.len() > 64, "the restore's edit passes the client's limit and was stored anyway")?;

    let event = heard(&mut a).await?;
    be::sure!(event.len() > 64, "A receives it as one edit")?;
    let same = match stored.first() {
        Some(first) => event.as_ref() == first.as_slice(),
        None => false,
    };
    be::sure!(same, "A receives the restore exactly as stored")?;

    let mut all = vec![one, two];
    all.extend(stored.iter().cloned());
    let title = title_of(&all)?;
    be::eq!(&title, &big, "the page reads the 300 A's of edit 1")?;
    Ok(())
}

/// The icon of edit 2 comes back with the restore, and its tree copy rides the restore's edit like the title's.
///
/// Mutation this catches: the icon read lost when `store_edit` was split (a restore not carrying the icon's
/// tree copy).
#[tokio::test(start_paused = true)]
async fn a_restore_brings_the_icon_copy_back() -> erris::Result<()> {
    let f = fixture();
    let titled = Titled::new(11);
    let one = titled.retitle("One");
    let icon = titled.set_icon(Some("🌿"));
    let two = titled.retitle("Two");
    let iconless = titled.set_icon(None);
    f.journal.set_page(f.page, vec![one, icon, two, iconless]);

    let restored = f.rooms.restore(f.page, user(), 2).await?;
    be::sure!(restored == Restored::Changed, "the restore changed the page")?;
    let icons = f.journal.icons(f.page);
    be::eq!(&icons, &vec![Some(Some("🌿".to_owned()))], "the restore carries the icon's copy")?;
    let titles = f.journal.titles(f.page);
    be::eq!(&titles, &vec![Some("One".to_owned())], "the restore carries the title's copy")?;
    let restores = f.journal.restores(f.page);
    be::eq!(&restores, &vec![Some(2_i64)], "the restore's edit is filed as a restore of edit 2")?;
    Ok(())
}

/// The edit ahead of a restore fails to store and closes the room: the restore queued behind it answers an
/// error without storing anything, and the page still opens from the journal.
///
/// Mutation this catches: the room's `live` check in `store_restore` read before the edit lock — the restore
/// would be stored on top of a document the journal never got, and the page would never load again.
#[tokio::test(start_paused = true)]
async fn a_restore_behind_an_unstored_edit_stores_nothing() -> erris::Result<()> {
    let f = fixture();
    let (titled, _one, _two) = seeded(&f, 11);
    let a = join(&f).await;
    let a = be::ok!(a, "A joins")?;

    let gate = be::ok!(f.journal.hold_appends(f.page).await, "the appends are held")?;
    f.journal.fail_next_append();
    let three = titled.retitle("Three");
    let handle = tokio::spawn(async move { a.edit(three).await });
    reached_appends(&f, f.page, 1).await?;
    let restoring = {
        let rooms = Arc::clone(&f.rooms);
        let page = f.page;
        tokio::spawn(async move { rooms.restore(page, user(), 1).await })
    };
    // The paused clock runs PATIENCE out only once every task waits: the restore is queued on the lock.
    let quiet = timeout(PATIENCE, std::future::pending::<()>()).await;
    be::sure!(quiet.is_err(), "the restore waits on the edit lock")?;
    drop(gate);
    let edit = be::ok!(within(handle).await?, "the edit task ends")?;
    be::sure!(matches!(edit, std::result::Result::Err(Refusal::NotStored(_))), "the edit ahead was not stored")?;
    let joined = within(restoring).await?;
    let outcome = be::ok!(joined, "the restore task ends")?;
    be::sure!(outcome.is_err(), "the restore behind a closed room is refused")?;
    be::sure!(f.journal.appends(f.page).is_empty(), "nothing was stored")?;
    let c = join(&f).await;
    be::sure!(c.is_ok(), "the page still opens from the journal")?;
    Ok(())
}
