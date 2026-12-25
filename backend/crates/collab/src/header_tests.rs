//! Unit tests for the header write — [`header_update`] plain, [`Rooms::set_header`] under a paused clock: every
//! test names the mutation it exists to catch. The fixture and the helpers are the ones `append_tests.rs` uses —
//! copied here, never edited there.

use crate::header::{Header, header_update};
use crate::room::{Appended, Event, Limits, Rooms, Session};
use crate::test_journal::TestJournal;
use erris::prelude::*;
use erris::{WrapReport, be};
use model::id::{PageId, UserId};
use std::sync::Arc;
use tokio::time::{Duration, timeout};
use yrs::updates::decoder::Decode;
use yrs::{Any, Doc, GetString, Map, Out, ReadTxn, StateVector, Text, Transact, Update};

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

fn expect_edit(event: Event) -> erris::Result<Arc<[u8]>> {
    match event {
        Event::Edit(update) => Ok(update),
        other => Err(erris::report!(format!("expected an Edit event, the room sent {other:?}"))),
    }
}

/// A whole page state (a Yjs v1 update) holding the root `title` text and, when given, the icon under the root
/// map `page`, as the editor writes them.
fn header_state(title: &str, icon: Option<&str>) -> Vec<u8> {
    let doc = Doc::new();
    let title_text = doc.get_or_insert_text("title");
    let page = doc.get_or_insert_map("page");
    let mut txn = doc.transact_mut();
    if !title.is_empty() {
        title_text.push(&mut txn, title);
    }
    if let Some(icon) = icon {
        page.insert(&mut txn, "icon", icon);
    }
    txn.encode_update_v1()
}

/// A document holding every update, applied in order.
fn witness(updates: &[&[u8]]) -> erris::Result<Doc> {
    let doc = Doc::new();
    for update in updates {
        let decoded = Update::decode_v1(update).wrap_report(format_args!("an update decodes"))?;
        doc.transact_mut().apply_update(decoded).wrap_report(format_args!("an update applies"))?;
    }
    Ok(doc)
}

/// The title and the icon a document holding `updates` reads.
fn read_header(updates: &[&[u8]]) -> erris::Result<(String, Option<String>)> {
    let doc = witness(updates)?;
    let title = doc.get_or_insert_text("title");
    let page = doc.get_or_insert_map("page");
    let txn = doc.transact();
    let icon = match page.get(&txn, "icon") {
        Some(Out::Any(Any::String(icon))) => Some(icon.to_string()),
        Some(other) => Some(format!("not a string: {other:?}")),
        None => None,
    };
    Ok((title.get_string(&txn), icon))
}

/// The whole state of a document holding `updates`, as one update.
fn whole(updates: &[&[u8]]) -> erris::Result<Vec<u8>> {
    let doc = witness(updates)?;
    let txn = doc.transact();
    Ok(txn.encode_state_as_update_v1(&StateVector::default()))
}

/// The header that sets the title alone.
fn title_only(title: &str) -> Header {
    Header { title: Some(title.to_owned()), icon: None }
}

/// The header that sets the icon alone; `None` removes it.
fn icon_only(icon: Option<&str>) -> Header {
    Header { title: None, icon: Some(icon.map(str::to_owned)) }
}

/// A peer, on the base title `Plan for May`, inserts `big ` after `Plan `; the header, computed from the same base,
/// sets `Plan for June`. Both applied in either order read `Plan big for June`.
///
/// Mutation this catches: the whole title deleted and inserted again — the peer's `big ` would vanish with it.
#[test]
fn a_new_title_keeps_what_a_peer_typed_inside_it() -> erris::Result<()> {
    let base = header_state("Plan for May", None);
    let peer = {
        let doc = witness(&[base.as_slice()])?;
        let title = doc.get_or_insert_text("title");
        let mut txn = doc.transact_mut();
        title.insert(&mut txn, 5, "big ");
        txn.encode_update_v1()
    };
    let edit = header_update(&base, &title_only("Plan for June"))?;
    let edit = be::some!(edit, "a new title writes an edit")?;

    let (one, _) = read_header(&[base.as_slice(), peer.as_slice(), edit.as_slice()])?;
    be::eq!(one.as_str(), "Plan big for June", "the peer's edit first, then the header")?;
    let (two, _) = read_header(&[base.as_slice(), edit.as_slice(), peer.as_slice()])?;
    be::eq!(two.as_str(), "Plan big for June", "the header first, then the peer's edit")?;
    Ok(())
}

/// Titles of many-byte characters are cut where the characters are: `Привет мир` becomes `Привет мир!`, and
/// `🦀a` becomes `🦀b`, each reading as asked.
///
/// Mutation this catches: offsets counted in characters handed to a text counted in bytes — a panic, a torn
/// character, or the new text landing inside the old.
#[test]
fn a_title_is_cut_by_characters_not_bytes() -> erris::Result<()> {
    for (held, wanted) in [("Привет мир", "Привет мир!"), ("🦀a", "🦀b"), ("мир", "мор")] {
        let base = header_state(held, None);
        let edit = header_update(&base, &title_only(wanted))?;
        let edit = be::some!(edit, "a changed title writes an edit")?;
        let (title, _) = read_header(&[base.as_slice(), edit.as_slice()])?;
        be::eq!(title.as_str(), wanted, "the title reads as asked")?;
    }
    Ok(())
}

/// No icon, then `📄`, then `🧭`, then removed: the page map's `icon` key reads each in turn, then nothing; and
/// removing an icon that is not there writes nothing.
///
/// Mutation this catches: a removal that writes an empty string instead of removing the key; a write for nothing.
#[test]
fn the_icon_is_set_replaced_and_removed() -> erris::Result<()> {
    let mut state = header_state("Page", None);
    for (wanted, reads) in [(Some("📄"), Some("📄")), (Some("🧭"), Some("🧭")), (None, None)] {
        let edit = header_update(&state, &icon_only(wanted))?;
        let edit = be::some!(edit, "a changed icon writes an edit")?;
        let (title, icon) = read_header(&[state.as_slice(), edit.as_slice()])?;
        be::eq!(title.as_str(), "Page", "the title is left as it is")?;
        be::eq!(icon.as_deref(), reads, "the icon reads as asked")?;
        state = whole(&[state.as_slice(), edit.as_slice()])?;
    }
    let again = header_update(&state, &icon_only(None))?;
    be::sure!(again.is_none(), "removing an icon that is not there writes nothing")?;
    Ok(())
}

/// The title and the icon the page already holds: nothing to write.
///
/// Mutation this catches: an edit stored for every call, whether it changes anything or not.
#[test]
fn a_header_already_standing_writes_nothing() -> erris::Result<()> {
    let state = header_state("Plan", Some("📄"));
    let header = Header { title: Some("Plan".to_owned()), icon: Some(Some("📄".to_owned())) };
    let edit = header_update(&state, &header)?;
    be::sure!(edit.is_none(), "a header already standing writes nothing")?;
    let empty = header_update(&state, &Header::default())?;
    be::sure!(empty.is_none(), "a header setting nothing writes nothing")?;
    Ok(())
}

/// A member is on the page; the header sets a new title: one edit is stored, filed as a member's edit with the new
/// title as the tree's copy, and the member hears it exactly as stored.
///
/// Mutation this catches: the edit stored without being sent; the title's copy not filed with it; the edit filed
/// under another author than the member who set the header.
#[tokio::test(start_paused = true)]
async fn rooms_set_header_tells_the_page_and_files_the_title_copy() -> erris::Result<()> {
    let f = fixture();
    let state = header_state("Plan", None);
    f.journal.set_page(f.page, vec![state.clone()]);
    let a = join(&f).await;
    let mut a = be::ok!(a, "A joins")?;

    let setter = user();
    let set = f.rooms.set_header(f.page, setter, title_only("Plan B")).await?;
    be::sure!(set == Appended::Written, "the header is stored as one edit")?;
    be::eq!(f.journal.authors(f.page), vec![setter], "filed under the member who set it")?;

    let stored = f.journal.appends(f.page);
    be::sure!(stored.len() == 1, "exactly one edit was stored")?;
    let restores = f.journal.restores(f.page);
    be::eq!(&restores, &vec![None], "the edit is filed as a member's edit, not a restore")?;
    let titles = f.journal.titles(f.page);
    be::eq!(&titles, &vec![Some("Plan B".to_owned())], "the title's copy rides with the edit")?;

    let update = heard(&mut a).await?;
    let same = match stored.first() {
        Some(first) => update.as_ref() == first.as_slice(),
        None => false,
    };
    be::sure!(same, "the member received the edit exactly as stored")?;
    let (title, _) = read_header(&[state.as_slice(), update.as_ref()])?;
    be::eq!(title.as_str(), "Plan B", "the witness reads the new title")?;
    Ok(())
}
