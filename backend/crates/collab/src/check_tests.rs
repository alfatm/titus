//! Unit tests for the tick of a to-do — [`check_update`] plain, [`Rooms::set_checked`] under a paused clock: every
//! test names the mutation it exists to catch.

use crate::check::{Check, check_update};
use crate::room::{Checked, Event, Limits, Rooms, Session};
use crate::test_journal::TestJournal;
use erris::prelude::*;
use erris::{WrapReport, be};
use model::id::{PageId, UserId};
use std::sync::Arc;
use tokio::time::{Duration, timeout};
use yrs::updates::decoder::Decode;
use yrs::{Any, Doc, GetString, Map, MapPrelim, Out, ReadTxn, StateVector, Text, TextPrelim, Transact, Update};

/// Long enough that only a broken promise (or a paused clock with nothing else to run) reaches it.
const PATIENCE: Duration = Duration::from_secs(60);

/// One block of a test page: its id, its type, its `checked` and `deleted` as stored, and its text.
struct TestBlock {
    id: &'static str,
    kind: &'static str,
    checked: Option<Any>,
    deleted: bool,
    html: &'static str,
}

fn todo(id: &'static str, checked: bool) -> TestBlock {
    TestBlock { id, kind: "todo", checked: checked.then_some(Any::Bool(true)), deleted: false, html: "Call Anna" }
}

/// A whole page state (a Yjs v1 update) holding `blocks` under the root map `blocks`, as the editor writes them, and
/// the page's `locked` when asked.
fn page_state(blocks: &[TestBlock], locked: bool) -> Vec<u8> {
    let doc = Doc::new();
    let blocks_map = doc.get_or_insert_map("blocks");
    let page = doc.get_or_insert_map("page");
    let mut txn = doc.transact_mut();
    for block in blocks {
        let entry = blocks_map.insert(&mut txn, block.id, MapPrelim::default());
        entry.insert(&mut txn, "type", block.kind);
        entry.insert(&mut txn, "pos", "a0");
        entry.insert(&mut txn, "html", TextPrelim::new(block.html));
        if let Some(checked) = &block.checked {
            entry.insert(&mut txn, "checked", checked.clone());
        }
        if block.deleted {
            entry.insert(&mut txn, "deleted", true);
        }
    }
    if locked {
        page.insert(&mut txn, "locked", true);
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

/// The block's `checked` as a document holding `updates` stores it, and its text.
fn read_block(updates: &[&[u8]], id: &str) -> erris::Result<(Option<Out>, String)> {
    let doc = witness(updates)?;
    let blocks = doc.get_or_insert_map("blocks");
    let txn = doc.transact();
    let Some(Out::YMap(map)) = blocks.get(&txn, id) else {
        return Err(erris::report!("the block {id} is no map"));
    };
    let html = match map.get(&txn, "html") {
        Some(Out::YText(text)) => text.get_string(&txn),
        _other => String::new(),
    };
    Ok((map.get(&txn, "checked"), html))
}

/// The whole state of a document holding `updates`, as one update.
fn whole(updates: &[&[u8]]) -> erris::Result<Vec<u8>> {
    let doc = witness(updates)?;
    let txn = doc.transact();
    Ok(txn.encode_state_as_update_v1(&StateVector::default()))
}

fn edit_of(check: Check) -> erris::Result<Vec<u8>> {
    match check {
        Check::Edit(update) => Ok(update),
        other => Err(erris::report!(format!("expected an edit, the tick came to {other:?}"))),
    }
}

/// A to-do not ticked is ticked: its `checked` reads `true`; unticked again, the key is gone, as the editor stores
/// an untick, not a `false`.
///
/// Mutation this catches: an untick that writes `false` (or leaves `true`); a tick written under another key.
#[test]
fn a_tick_is_stored_as_the_editor_stores_it() -> erris::Result<()> {
    let base = page_state(&[todo("b1", false)], false);
    let tick = edit_of(check_update(&base, "b1", true)?)?;
    let (checked, _) = read_block(&[base.as_slice(), tick.as_slice()], "b1")?;
    be::sure!(matches!(checked, Some(Out::Any(Any::Bool(true)))), "the tick reads true")?;

    let ticked = whole(&[base.as_slice(), tick.as_slice()])?;
    let untick = edit_of(check_update(&ticked, "b1", false)?)?;
    let (checked, _) = read_block(&[ticked.as_slice(), untick.as_slice()], "b1")?;
    be::sure!(checked.is_none(), "the untick removes the key")?;
    Ok(())
}

/// A tick already standing, and an untick of a to-do whose `checked` holds something other than `true` (which the
/// editor reads as not ticked), write nothing.
///
/// Mutation this catches: an edit for every call; a tick read as any value present rather than `true` alone.
#[test]
fn a_tick_already_standing_writes_nothing() -> erris::Result<()> {
    let ticked = page_state(&[todo("b1", true)], false);
    be::eq!(check_update(&ticked, "b1", true)?, Check::Unchanged, "ticking a ticked to-do")?;
    let open = page_state(&[todo("b1", false)], false);
    be::eq!(check_update(&open, "b1", false)?, Check::Unchanged, "unticking an open to-do")?;
    let odd = TestBlock { checked: Some(Any::String("yes".into())), ..todo("b1", false) };
    let odd = page_state(&[odd], false);
    be::eq!(check_update(&odd, "b1", false)?, Check::Unchanged, "a value that is not true reads as not ticked")?;
    let ticks = check_update(&odd, "b1", true)?;
    be::sure!(matches!(ticks, Check::Edit(_)), "and ticking it writes")?;
    Ok(())
}

/// No block under the id, a deleted to-do and a paragraph are all no to-do to tick.
///
/// Mutation this catches: the `deleted` mark not read; the type not read, so any block takes a `checked`.
#[test]
fn only_a_live_to_do_is_ticked() -> erris::Result<()> {
    let deleted = TestBlock { deleted: true, ..todo("gone", false) };
    let paragraph = TestBlock { kind: "p", ..todo("para", false) };
    let state = page_state(&[todo("b1", false), deleted, paragraph], false);
    be::eq!(check_update(&state, "nope", true)?, Check::Gone, "no block under that id")?;
    be::eq!(check_update(&state, "gone", true)?, Check::Gone, "a deleted to-do")?;
    be::eq!(check_update(&state, "para", true)?, Check::Gone, "a paragraph")?;
    Ok(())
}

/// A locked page takes no tick; a tick already standing on it is answered as standing.
///
/// Mutation this catches: the page's lock not read, so the list writes into a locked page.
#[test]
fn a_locked_page_takes_no_tick() -> erris::Result<()> {
    let state = page_state(&[todo("b1", false), todo("b2", true)], true);
    be::eq!(check_update(&state, "b1", true)?, Check::Locked, "the lock refuses the tick")?;
    be::eq!(check_update(&state, "b2", true)?, Check::Unchanged, "nothing to write, nothing refused")?;
    Ok(())
}

/// A peer types into the to-do's text while the tick is computed from the same base: both stand, in either order.
///
/// Mutation this catches: the tick written by putting the block's map anew, which would take the peer's text away.
#[test]
fn a_tick_keeps_what_a_peer_typed_in_the_block() -> erris::Result<()> {
    let base = page_state(&[todo("b1", false)], false);
    let peer = {
        let doc = witness(&[base.as_slice()])?;
        let blocks = doc.get_or_insert_map("blocks");
        let mut txn = doc.transact_mut();
        let Some(Out::YMap(map)) = blocks.get(&txn, "b1") else {
            return Err(erris::report!("the block is no map"));
        };
        let Some(Out::YText(html)) = map.get(&txn, "html") else {
            return Err(erris::report!("the block holds no text"));
        };
        html.push(&mut txn, " today");
        txn.encode_update_v1()
    };
    let tick = edit_of(check_update(&base, "b1", true)?)?;
    for order in [[peer.as_slice(), tick.as_slice()], [tick.as_slice(), peer.as_slice()]] {
        let (checked, html) = read_block(&[base.as_slice(), order[0], order[1]], "b1")?;
        be::sure!(matches!(checked, Some(Out::Any(Any::Bool(true)))), "the tick stands")?;
        be::eq!(html.as_str(), "Call Anna today", "the peer's text stands")?;
    }
    Ok(())
}

/// A member is on the page; another ticks a to-do from the list: one edit is stored, filed under the member who
/// ticked, and the member on the page hears it exactly as stored.
///
/// Mutation this catches: the edit stored without being sent, or filed under another author.
#[tokio::test(start_paused = true)]
async fn rooms_set_checked_stores_one_edit_and_tells_the_page() -> erris::Result<()> {
    let journal = Arc::new(TestJournal::new());
    let rooms = Rooms::new(Arc::clone(&journal), Limits::default());
    let page = PageId::generate();
    let state = page_state(&[todo("b1", false)], false);
    journal.set_page(page, vec![state.clone()]);
    let mut on_page: Session<TestJournal> = rooms.join(page, UserId::generate()).await?;

    let ticker = UserId::generate();
    let checked = rooms.set_checked(page, ticker, "b1".to_owned(), true).await?;
    be::eq!(checked, Checked::Written, "the tick is stored")?;
    be::eq!(journal.authors(page), vec![ticker], "filed under the member who ticked")?;
    let stored = journal.appends(page);
    be::sure!(stored.len() == 1, "exactly one edit was stored")?;

    let mut event = timeout(PATIENCE, on_page.next()).await.ok().flatten();
    if let Some(Event::Left { .. }) = event {
        event = timeout(PATIENCE, on_page.next()).await.ok().flatten();
    }
    let Some(Event::Edit(update)) = event else {
        return Err(erris::report!(format!("expected the tick's edit, the room sent {event:?}")));
    };
    be::sure!(stored.first().is_some_and(|first| update.as_ref() == first.as_slice()), "heard as stored")?;
    let (checked, _) = read_block(&[state.as_slice(), update.as_ref()], "b1")?;
    be::sure!(matches!(checked, Some(Out::Any(Any::Bool(true)))), "the witness reads the tick")?;
    Ok(())
}

/// A tick refused for a locked page, for a block that is no to-do, or already standing stores nothing.
///
/// Mutation this catches: a refusal or a no-op that still appends to the journal.
#[tokio::test(start_paused = true)]
async fn rooms_set_checked_stores_nothing_it_refuses() -> erris::Result<()> {
    let journal = Arc::new(TestJournal::new());
    let rooms = Rooms::new(Arc::clone(&journal), Limits::default());
    let locked = PageId::generate();
    journal.set_page(locked, vec![page_state(&[todo("b1", false)], true)]);
    let open = PageId::generate();
    journal.set_page(open, vec![page_state(&[todo("b1", true)], false)]);
    let member = UserId::generate();

    be::eq!(rooms.set_checked(locked, member, "b1".to_owned(), true).await?, Checked::Locked, "locked")?;
    be::eq!(rooms.set_checked(open, member, "b2".to_owned(), true).await?, Checked::Gone, "no such to-do")?;
    be::eq!(rooms.set_checked(open, member, "b1".to_owned(), true).await?, Checked::Unchanged, "already so")?;
    be::sure!(journal.appends(locked).is_empty() && journal.appends(open).is_empty(), "nothing was stored")?;
    Ok(())
}
