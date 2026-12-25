//! Unit tests for the blocks write — [`append_update`] plain, [`Rooms::append`] under a paused clock: every
//! test names the mutation it exists to catch. The fixture and the helpers are the ones `restore_tests.rs`
//! uses — copied here, never edited there. No test depends on wall-clock timing: the runtime's clock is
//! paused, the journal's gates make callers really yield, and a silence is proven by a timer the paused clock
//! only reaches when nothing else can run.

use crate::append::{Append, Field, NewBlock, NewCell, NewColumn, NewRow, NewTable, append_update};
use crate::header::Header;
use crate::room::{Appended, Event, Limits, Refusal, Rooms, Session};
use crate::test_journal::TestJournal;
use erris::prelude::*;
use erris::{WrapReport, be};
use model::id::{PageId, ThreadId, UserId};
use model::journal::Forward;
use std::sync::Arc;
use tokio::task::yield_now;
use tokio::time::{Duration, timeout};
use yrs::updates::decoder::Decode;
use yrs::{Any, Doc, GetString, Map, MapPrelim, MapRef, Number, Out, ReadTxn, Text, TextPrelim, Transact, Update};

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

/// Reads everything the session's queue holds and then goes quiet; bounded and clock-paused, so it ends when
/// the queue is simply empty — `next` having answered `None`.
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

/// One block of a page state a test builds: (id, pos, type, indent, html, deleted).
type Seed = (&'static str, &'static str, &'static str, u8, &'static str, bool);

/// A whole page state (a Yjs v1 update) as `seed::doc::page_update` writes one: the root `title` text, and one
/// nested map per block under `blocks`, each holding its `pos`, `type`, `indent` and `html`.
fn page_state(title: &str, blocks: &[Seed]) -> Vec<u8> {
    let doc = Doc::new();
    let title_text = doc.get_or_insert_text("title");
    let blocks_map = doc.get_or_insert_map("blocks");
    let mut txn = doc.transact_mut();
    if !title.is_empty() {
        title_text.push(&mut txn, title);
    }
    for (id, pos, kind, indent, html, deleted) in blocks {
        let entry = blocks_map.insert(&mut txn, *id, MapPrelim::default());
        entry.insert(&mut txn, "pos", *pos);
        entry.insert(&mut txn, "type", *kind);
        entry.insert(&mut txn, "indent", Any::from(i64::from(*indent)));
        entry.insert(&mut txn, "html", TextPrelim::new(*html));
        if *deleted {
            entry.insert(&mut txn, "deleted", true);
        }
    }
    txn.encode_update_v1()
}

/// A client's edit that writes one block of its own into the page: pos, type, indent and html as the editor
/// stores them.
fn block_edit(id: &str, pos: &str, html: &str) -> Vec<u8> {
    let doc = Doc::new();
    let blocks = doc.get_or_insert_map("blocks");
    let mut txn = doc.transact_mut();
    let entry = blocks.insert(&mut txn, id, MapPrelim::default());
    entry.insert(&mut txn, "pos", pos);
    entry.insert(&mut txn, "type", "p");
    entry.insert(&mut txn, "indent", Any::from(0_i64));
    entry.insert(&mut txn, "html", TextPrelim::new(html));
    txn.encode_update_v1()
}

/// One block as read back: the tuple the tests read in page order, plus the `pos` and `color` tests 1 and 2
/// read beyond it.
#[derive(Debug)]
struct ReadBlock {
    id: String,
    pos: String,
    kind: String,
    /// The integer its `indent` is stored as, `None` for any other kind of value.
    indent: Option<i64>,
    html: String,
    deleted: bool,
    /// Its `color` field, when it holds one.
    color: Option<String>,
}

/// The page read back from whole states applied in order: the title, and every block map in page order
/// (ascending (pos, id)).
fn read_back(updates: &[&[u8]]) -> erris::Result<(String, Vec<ReadBlock>)> {
    let doc = Doc::new();
    let mut txn = doc.transact_mut();
    for update in updates {
        let decoded = Update::decode_v1(update).wrap_report(format_args!("a state does not decode"))?;
        txn.apply_update(decoded).wrap_report(format_args!("a state does not apply"))?;
    }
    let title = match txn.get_text("title") {
        Some(text) => text.get_string(&txn),
        None => String::new(),
    };
    let mut blocks: Vec<(String, String, ReadBlock)> = Vec::new();
    if let Some(map) = txn.get_map("blocks") {
        for (id, value) in map.iter(&txn) {
            let held = match value {
                Out::YMap(block) => block,
                _ => continue,
            };
            let pos = string_of(&held, &txn, "pos");
            let indent = match held.get(&txn, "indent") {
                Some(Out::Any(Any::Number(Number::Int(value)))) => Some(value),
                _ => None,
            };
            let html = match held.get(&txn, "html") {
                Some(Out::YText(text)) => text.get_string(&txn),
                _ => String::new(),
            };
            let deleted = matches!(held.get(&txn, "deleted"), Some(Out::Any(Any::Bool(true))));
            let color = match held.get(&txn, "color") {
                Some(Out::Any(Any::String(found))) => Some(found.to_string()),
                _ => None,
            };
            let block = ReadBlock {
                id: id.to_string(),
                pos: pos.clone(),
                kind: string_of(&held, &txn, "type"),
                indent,
                html,
                deleted,
                color,
            };
            blocks.push((pos, id.to_string(), block));
        }
    }
    blocks.sort_by(|a, b| (&a.0, &a.1).cmp(&(&b.0, &b.1)));
    let ordered: Vec<ReadBlock> = blocks.into_iter().map(|(_, _, block)| block).collect();
    Ok((title, ordered))
}

/// The string a block map holds under `key`, reading as empty when it holds none.
fn string_of<T: ReadTxn>(map: &MapRef, txn: &T, key: &str) -> String {
    match map.get(txn, key) {
        Some(Out::Any(Any::String(held))) => held.to_string(),
        _ => String::new(),
    }
}

/// One block to append: type, depth, text, no fields.
fn block(kind: &str, indent: u8, html: &str) -> NewBlock {
    NewBlock { kind: kind.to_string(), indent, html: html.to_string(), fields: Vec::new(), table: None, from: None }
}

/// A page of "One" and "Two": the appended blocks land after them, in order, under fresh ids that differ; the
/// depth reads back as the integer the editor stores, the colour as the editor's string, and each new key is
/// past the page's last one and ends in a character other than `0`.
///
/// Mutation this catches: blocks put first; ids reused; indent stored as a float.
#[test]
fn blocks_go_after_the_last_one_with_fresh_ids() -> erris::Result<()> {
    let state = page_state("Page", &[("x", "a0", "p", 0, "One", false), ("y", "a1", "p", 0, "Two", false)]);
    let append = Append {
        title: None,
        blocks: vec![
            NewBlock {
                kind: "h2".to_string(),
                indent: 0,
                html: "New".to_string(),
                fields: vec![("color".to_string(), Field::Text("red".to_string()))],
                table: None,
                from: None,
            },
            NewBlock {
                kind: "p".to_string(),
                indent: 1,
                html: "Kid".to_string(),
                fields: Vec::new(),
                table: None,
                from: None,
            },
        ],
    };
    let written = append_update(&state, &append)?.map(|edit| edit.update);
    let edit = be::some!(written, "an append with blocks writes an edit")?;
    let (title, blocks) = read_back(&[state.as_slice(), edit.as_slice()])?;
    be::eq!(&title, &"Page".to_owned(), "the title stands")?;
    be::sure!(blocks.len() == 4, "the page holds the two blocks and the two appended ones")?;
    let own: Vec<&str> = blocks.iter().take(2).map(|held| held.id.as_str()).collect();
    let fresh: Vec<&ReadBlock> = blocks.iter().skip(2).collect();
    be::eq!(&own, &vec!["x", "y"], "the page's own blocks keep their place, first")?;
    let h2 = be::some!(fresh.first(), "the first appended block")?;
    let kid = be::some!(fresh.get(1), "the second appended block")?;
    be::eq!(&h2.kind, &"h2".to_owned(), "the h2 lands third, after the last block")?;
    be::eq!(&h2.html, &"New".to_owned(), "with its text")?;
    be::eq!(&h2.color, &Some("red".to_owned()), "and the colour as the editor's string")?;
    be::eq!(&kid.kind, &"p".to_owned(), "the paragraph lands after it")?;
    be::eq!(&kid.indent, &Some(1_i64), "the depth reads back as the integer the editor stores")?;
    be::eq!(&kid.html, &"Kid".to_owned(), "with its text")?;
    be::sure!(
        h2.id != "x" && h2.id != "y" && kid.id != "x" && kid.id != "y" && h2.id != kid.id,
        "the ids are fresh and differ"
    )?;
    for new in fresh {
        let beyond = new.pos.as_str() > "a1";
        be::sure!(beyond, "each appended key is past the page's last one, a1")?;
        let last = new.pos.chars().last();
        be::sure!(matches!(last, Some(c) if c != '0'), "and ends in a character other than `0`")?;
    }
    Ok(())
}

/// A deleted block stands past where the live ones end: the new block's key is drawn after the greatest one —
/// the deleted block's — so a block an undo brings back lands among the old ones, not among the new.
///
/// Mutation this catches: the end computed over live blocks only.
#[test]
fn a_deleted_block_with_a_later_key_stays_behind_the_new_ones() -> erris::Result<()> {
    let state = page_state("", &[("x", "a0", "p", 0, "One", false), ("z", "a5", "p", 0, "Zed", true)]);
    let append = Append { title: None, blocks: vec![block("p", 0, "New")] };
    let written = append_update(&state, &append)?.map(|edit| edit.update);
    let edit = be::some!(written, "the append writes an edit")?;
    let (_title, blocks) = read_back(&[state.as_slice(), edit.as_slice()])?;
    be::sure!(blocks.len() == 3, "the page holds both old blocks and the new one")?;
    let last = be::some!(blocks.last(), "the page has a last block")?;
    be::sure!(last.id != "x" && last.id != "z", "the last is the new block")?;
    let beyond = last.pos.as_str() > "a5";
    be::sure!(beyond, "its key was drawn after the deleted block's a5, not the live last's a0")?;
    Ok(())
}

/// The lone empty paragraph gives way — marked deleted, still in the map — and the appended block is the only
/// live one; a paragraph holding text, and a pair of empty ones, keep their places.
///
/// Mutation this catches: the empty line kept; a block removed instead of marked; a text-holding line dropped.
#[test]
fn the_lone_empty_paragraph_gives_way() -> erris::Result<()> {
    let append = Append { title: None, blocks: vec![block("p", 0, "New")] };

    let state = page_state("", &[("p1", "a0", "p", 0, "", false)]);
    let written = append_update(&state, &append)?.map(|edit| edit.update);
    let edit = be::some!(written, "the append writes an edit")?;
    let (_title, blocks) = read_back(&[state.as_slice(), edit.as_slice()])?;
    be::sure!(blocks.len() == 2, "the lone paragraph is still in the map beside the new block")?;
    let first = be::some!(blocks.first(), "the page has blocks")?;
    be::eq!(&first.id, &"p1".to_owned(), "the one beside it is the lone paragraph")?;
    be::sure!(first.deleted, "it is marked deleted, not removed")?;
    let live = blocks.iter().filter(|held| !held.deleted).count();
    be::sure!(live == 1, "the new block is the only live one")?;

    let state = page_state("", &[("p1", "a0", "p", 0, "x", false)]);
    let written = append_update(&state, &append)?.map(|edit| edit.update);
    let edit = be::some!(written, "the append writes an edit")?;
    let (_title, blocks) = read_back(&[state.as_slice(), edit.as_slice()])?;
    let first = be::some!(blocks.first(), "the page has blocks")?;
    be::sure!(first.id == "p1" && !first.deleted, "a paragraph holding text is kept")?;

    let state = page_state("", &[("p1", "a0", "p", 0, "", false), ("p2", "a1", "p", 0, "", false)]);
    let written = append_update(&state, &append)?.map(|edit| edit.update);
    let edit = be::some!(written, "the append writes an edit")?;
    let (_title, blocks) = read_back(&[state.as_slice(), edit.as_slice()])?;
    be::sure!(blocks.len() == 3, "both paragraphs stay in the map")?;
    let marked = blocks.iter().filter(|held| held.deleted).count();
    be::sure!(marked == 0, "neither of the two empty paragraphs gives way")?;
    Ok(())
}

/// The title is written into an empty one — *Turn into page* names the new page — and a titled page keeps its
/// title.
///
/// Mutation this catches: a title overwritten.
#[test]
fn the_title_is_written_only_into_an_empty_one() -> erris::Result<()> {
    let append = Append { title: Some("Moved".to_string()), blocks: vec![block("p", 0, "New")] };

    let state = page_state("", &[("x", "a0", "p", 0, "One", false)]);
    let written = append_update(&state, &append)?.map(|edit| edit.update);
    let edit = be::some!(written, "the append writes an edit")?;
    let (title, _blocks) = read_back(&[state.as_slice(), edit.as_slice()])?;
    be::eq!(&title, &"Moved".to_owned(), "an empty title takes the moved-in page's name")?;

    let state = page_state("Keep", &[("x", "a0", "p", 0, "One", false)]);
    let written = append_update(&state, &append)?.map(|edit| edit.update);
    let edit = be::some!(written, "the append writes an edit")?;
    let (title, _blocks) = read_back(&[state.as_slice(), edit.as_slice()])?;
    be::eq!(&title, &"Keep".to_owned(), "a titled page keeps its title")?;
    Ok(())
}

/// Nothing to write writes nothing: an empty append on a page with blocks, and a title for a titled page with
/// no blocks, both answer no edit.
///
/// Mutation this catches: an empty edit stored as a version.
#[test]
fn nothing_to_write_writes_nothing() -> erris::Result<()> {
    let state = page_state("Page", &[("x", "a0", "p", 0, "One", false), ("y", "a1", "p", 0, "Two", false)]);
    let empty = append_update(&state, &Append::default())?.map(|edit| edit.update);
    be::sure!(empty.is_none(), "an empty append on a page with blocks writes nothing")?;

    let titled = page_state("Here", &[]);
    let append = Append { title: Some("T".to_string()), blocks: Vec::new() };
    let written = append_update(&titled, &append)?.map(|edit| edit.update);
    be::sure!(written.is_none(), "a title for a titled page with no blocks writes nothing")?;
    Ok(())
}

/// Two appends over one state draw different keys, and both land when applied to one document: both blocks
/// live, neither lost.
///
/// Mutation this catches: a key drawn without the random tail.
#[test]
fn two_appends_at_once_keep_both() -> erris::Result<()> {
    let state = page_state("Page", &[("x", "a0", "p", 0, "One", false)]);
    let append = Append { title: None, blocks: vec![block("p", 0, "First"), block("p", 0, "Second")] };
    let one = append_update(&state, &append)?.map(|edit| edit.update);
    let one = be::some!(one, "the first append writes an edit")?;
    let two = append_update(&state, &append)?.map(|edit| edit.update);
    let two = be::some!(two, "the second append writes an edit")?;

    let (_title, first_read) = read_back(&[state.as_slice(), one.as_slice()])?;
    let first_key = be::some!(first_read.last(), "the first append's page has blocks")?;
    let (_title, second_read) = read_back(&[state.as_slice(), two.as_slice()])?;
    let second_key = be::some!(second_read.last(), "the second append's page has blocks")?;
    let differ = first_key.pos != second_key.pos;
    be::sure!(differ, "two appends over one state draw different keys")?;

    let (_title, blocks) = read_back(&[state.as_slice(), one.as_slice(), two.as_slice()])?;
    be::sure!(blocks.len() == 5, "the page holds its block and both appended ones")?;
    let live = blocks.iter().filter(|held| !held.deleted).count();
    be::sure!(live == 5, "neither appended block was lost")?;
    Ok(())
}

/// The entries of a table's `cols` or `rows` map in `(pos, id)` order, the order the editor reads them in.
fn entries_in_order<T: ReadTxn>(map: &MapRef, txn: &T) -> Vec<(String, MapRef)> {
    let mut held: Vec<(String, String, MapRef)> = map
        .iter(txn)
        .filter_map(|(id, value)| {
            match value {
                Out::YMap(entry) => Some((string_of(&entry, txn, "pos"), id.to_string(), entry)),
                _ => None,
            }
        })
        .collect();
    held.sort_by(|a, b| (&a.0, &a.1).cmp(&(&b.0, &b.1)));
    held.into_iter().map(|(_, id, entry)| (id, entry)).collect()
}

/// The nested map a map holds under `key`, or a refusal naming it.
fn map_at<T: ReadTxn>(map: &MapRef, txn: &T, key: &str) -> erris::Result<MapRef> {
    match map.get(txn, key) {
        Some(Out::YMap(held)) => Ok(held),
        other => Err(erris::report!(format!("`{key}` holds {other:?}, not a map"))),
    }
}

/// A row's cell under `col`: its shared text's string, or a refusal when it is no shared text.
fn cell_text<T: ReadTxn>(cells: &MapRef, txn: &T, col: &str) -> erris::Result<String> {
    match cells.get(txn, col) {
        Some(Out::YText(text)) => Ok(text.get_string(txn)),
        other => Err(erris::report!(format!("the cell under {col} holds {other:?}, not a shared text"))),
    }
}

/// A table lands with its grid in the shape the editor reads: `hrow` set and no `hcol`; its columns and rows in
/// order under fresh ids of 10 base62 characters, all distinct; a column's width as a number and its colour; a
/// row's colour; every cell a shared text under its column's id; the cell colours under `colors` (present and
/// empty in a row of none); the block's own `html` an empty text.
///
/// Mutation this catches: the grid dropped (*Move to* would remove the source and land an empty table); cells
/// stored as strings; a cell under the wrong column; the column order lost.
#[test]
fn a_table_is_written_with_its_grid_and_fresh_ids() -> erris::Result<()> {
    let state = page_state("", &[("x", "a0", "p", 0, "One", false)]);
    let table = NewTable {
        hrow: true,
        hcol: false,
        cols: vec![
            NewColumn { width: Some(200.0), color: None },
            NewColumn { width: None, color: Some("red".to_string()) },
        ],
        rows: vec![
            NewRow {
                color: Some("blue".to_string()),
                cells: vec![
                    NewCell { html: "<b>a</b>".to_string(), color: None },
                    NewCell { html: "b".to_string(), color: Some("green_bg".to_string()) },
                ],
            },
            NewRow {
                color: None,
                cells: vec![
                    NewCell { html: "c".to_string(), color: None },
                    NewCell { html: String::new(), color: None },
                ],
            },
        ],
    };
    let grid = NewBlock {
        kind: "table".to_string(),
        indent: 0,
        html: String::new(),
        fields: Vec::new(),
        table: Some(table),
        from: None,
    };
    let append = Append { title: None, blocks: vec![grid] };
    let written = append_update(&state, &append)?.map(|edit| edit.update);
    let edit = be::some!(written, "an append of a table writes an edit")?;

    let doc = Doc::new();
    let mut txn = doc.transact_mut();
    for update in [state.as_slice(), edit.as_slice()] {
        let decoded = Update::decode_v1(update).wrap_report(format_args!("a state does not decode"))?;
        txn.apply_update(decoded).wrap_report(format_args!("a state does not apply"))?;
    }
    let blocks = be::some!(txn.get_map("blocks"), "the page holds its blocks")?;
    let found: Vec<MapRef> = blocks
        .iter(&txn)
        .filter_map(|(_id, value)| {
            match value {
                Out::YMap(entry) => Some(entry),
                _ => None,
            }
        })
        .filter(|entry| string_of(entry, &txn, "type") == "table")
        .collect();
    be::sure!(found.len() == 1, "the page holds one table")?;
    let block = be::some!(found.first(), "the table")?;
    be::sure!(matches!(block.get(&txn, "hrow"), Some(Out::Any(Any::Bool(true)))), "hrow is true")?;
    be::sure!(block.get(&txn, "hcol").is_none(), "hcol, not set, has no key")?;
    let own = match block.get(&txn, "html") {
        Some(Out::YText(text)) => Some(text.get_string(&txn)),
        _ => None,
    };
    be::eq!(&own, &Some(String::new()), "the block's own html is an empty shared text")?;

    let cols = entries_in_order(&map_at(block, &txn, "cols")?, &txn);
    be::sure!(cols.len() == 2, "two columns")?;
    let (first_col, first) = be::some!(cols.first(), "the first column")?;
    let (second_col, second) = be::some!(cols.get(1), "the second column")?;
    let width = match first.get(&txn, "width") {
        Some(Out::Any(Any::Number(Number::Float(value)))) => Some(value),
        _ => None,
    };
    be::eq!(&width, &Some(200.0), "the first column is 200 px wide, as a number")?;
    be::sure!(first.get(&txn, "color").is_none(), "the first column has no colour")?;
    be::eq!(&string_of(second, &txn, "color"), &"red".to_owned(), "the second column is red")?;
    be::sure!(second.get(&txn, "width").is_none(), "the second column's width is automatic")?;

    let rows = entries_in_order(&map_at(block, &txn, "rows")?, &txn);
    be::sure!(rows.len() == 2, "two rows")?;
    let (first_row, top) = be::some!(rows.first(), "the first row")?;
    let (second_row, bottom) = be::some!(rows.get(1), "the second row")?;
    be::eq!(&string_of(top, &txn, "color"), &"blue".to_owned(), "the first row is blue")?;
    let cells = map_at(top, &txn, "cells")?;
    be::eq!(&cell_text(&cells, &txn, first_col)?, &"<b>a</b>".to_owned(), "the first cell under the first column")?;
    be::eq!(&cell_text(&cells, &txn, second_col)?, &"b".to_owned(), "the second cell under the second column")?;
    let colors = map_at(top, &txn, "colors")?;
    let painted: Vec<(String, String)> = colors
        .iter(&txn)
        .map(|(col, value)| {
            let colour = match value {
                Out::Any(Any::String(held)) => held.to_string(),
                other => format!("{other:?}"),
            };
            (col.to_string(), colour)
        })
        .collect();
    be::eq!(&painted, &vec![(second_col.clone(), "green_bg".to_owned())], "only the second cell is coloured")?;

    be::sure!(bottom.get(&txn, "color").is_none(), "the second row has no colour")?;
    let cells = map_at(bottom, &txn, "cells")?;
    be::eq!(&cell_text(&cells, &txn, first_col)?, &"c".to_owned(), "the second row's first cell")?;
    be::eq!(&cell_text(&cells, &txn, second_col)?, &String::new(), "the second row's empty cell is a text")?;
    let colors = map_at(bottom, &txn, "colors")?;
    be::sure!(colors.len(&txn) == 0, "the second row's colours are present and empty")?;

    let ids = [first_col, second_col, first_row, second_row];
    for id in ids {
        let shaped = id.len() == 10 && id.chars().all(|c| c.is_ascii_alphanumeric());
        be::sure!(shaped, "every row and column id is 10 base62 characters")?;
    }
    let distinct: std::collections::HashSet<&String> = ids.into_iter().collect();
    be::sure!(distinct.len() == 4, "the four ids are distinct")?;
    Ok(())
}

/// A column's width lands rounded to a whole px, as the editor's `writeTable` stores `Math.round(width)`: a
/// column sent 200.5 px wide reads back 201.
///
/// Mutation this catches: the rounding dropped (the width stored as sent, 200.5).
#[test]
fn a_table_width_is_stored_rounded() -> erris::Result<()> {
    let state = page_state("", &[("x", "a0", "p", 0, "One", false)]);
    let table = NewTable { cols: vec![NewColumn { width: Some(200.5), color: None }], ..NewTable::default() };
    let grid = NewBlock {
        kind: "table".to_string(),
        indent: 0,
        html: String::new(),
        fields: Vec::new(),
        table: Some(table),
        from: None,
    };
    let append = Append { title: None, blocks: vec![grid] };
    let written = append_update(&state, &append)?.map(|edit| edit.update);
    let edit = be::some!(written, "an append of a table writes an edit")?;

    let doc = Doc::new();
    let mut txn = doc.transact_mut();
    for update in [state.as_slice(), edit.as_slice()] {
        let decoded = Update::decode_v1(update).wrap_report(format_args!("a state does not decode"))?;
        txn.apply_update(decoded).wrap_report(format_args!("a state does not apply"))?;
    }
    let blocks = be::some!(txn.get_map("blocks"), "the page holds its blocks")?;
    let found: Vec<MapRef> = blocks
        .iter(&txn)
        .filter_map(|(_id, value)| {
            match value {
                Out::YMap(entry) => Some(entry),
                _ => None,
            }
        })
        .filter(|entry| string_of(entry, &txn, "type") == "table")
        .collect();
    be::sure!(found.len() == 1, "the page holds one table")?;
    let block = be::some!(found.first(), "the table")?;
    let cols = entries_in_order(&map_at(block, &txn, "cols")?, &txn);
    let (_, column) = be::some!(cols.first(), "the one column")?;
    let width = match column.get(&txn, "width") {
        Some(Out::Any(Any::Number(Number::Float(value)))) => Some(value),
        _ => None,
    };
    be::eq!(&width, &Some(201.0), "the column sent 200.5 px wide is stored 201, as the editor rounds it")?;
    Ok(())
}

/// Nobody in the room: the append loads the page for this, files one edit — as a member's edit, not a
/// restore's — and leaves no room open.
///
/// Mutation this catches: the edit filed as a restore; the room kept open.
#[tokio::test(start_paused = true)]
async fn the_room_stores_one_edit_by_the_member() -> erris::Result<()> {
    let f = fixture();
    let state = page_state("Page", &[("x", "a0", "p", 0, "One", false)]);
    f.journal.set_page(f.page, vec![state]);

    let append = Append { title: None, blocks: vec![block("p", 0, "New")] };
    let appended = f.rooms.append(f.page, user(), append).await?;
    be::sure!(appended == Appended::Written, "the append is stored as one edit")?;

    let stored = f.journal.appends(f.page);
    be::sure!(stored.len() == 1, "exactly one edit was stored")?;
    let restores = f.journal.restores(f.page);
    be::eq!(&restores, &vec![None], "the edit is filed as a member's edit, not a restore")?;
    let open = f.rooms.open_pages();
    be::sure!(open.is_empty(), "the append leaves no room open")?;
    Ok(())
}

/// A and B are on the page: each hears the blocks as an `Event::Edit` exactly as stored, and a witness holding
/// the page and those bytes reads the appended block.
///
/// Mutation this catches: the fan-out skipped.
#[tokio::test(start_paused = true)]
async fn everyone_on_the_page_receives_the_blocks() -> erris::Result<()> {
    let f = fixture();
    let state = page_state("Page", &[("x", "a0", "p", 0, "One", false)]);
    f.journal.set_page(f.page, vec![state.clone()]);
    let a = join(&f).await;
    let mut a = be::ok!(a, "A joins")?;
    let b = join(&f).await;
    let mut b = be::ok!(b, "B joins")?;

    let append = Append { title: None, blocks: vec![block("p", 0, "New")] };
    let appended = f.rooms.append(f.page, user(), append).await?;
    be::sure!(appended == Appended::Written, "the append is stored")?;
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
    be::sure!(same_a && same_b, "both sessions received the edit exactly as stored")?;

    let (title, blocks) = read_back(&[state.as_slice(), a_update.as_ref()])?;
    be::eq!(&title, &"Page".to_owned(), "the witness reads the page")?;
    be::sure!(blocks.len() == 2, "the witness holds the old block and the appended one")?;
    Ok(())
}

/// The edit past the client's limit is refused whole: nothing stored, nobody told, and the room goes on taking
/// the clients' edits.
///
/// Mutation this catches: the client's limit dropped; the room closed on a refusal.
#[tokio::test(start_paused = true)]
async fn blocks_past_the_limit_are_refused_whole() -> erris::Result<()> {
    let f = fixture_with(Limits { max_update_bytes: 256, ..Limits::default() });
    let state = page_state("Page", &[("x", "a0", "p", 0, "One", false)]);
    f.journal.set_page(f.page, vec![state]);
    let a = join(&f).await;
    let mut a = be::ok!(a, "A joins")?;

    let big = "A".repeat(1000);
    let append = Append { title: None, blocks: vec![block("p", 0, &big)] };
    let appended = f.rooms.append(f.page, user(), append).await?;
    be::sure!(appended == Appended::TooLarge { limit: 256 }, "the append past the limit is refused")?;
    be::sure!(f.journal.appends(f.page).is_empty(), "nothing was stored")?;

    let events = drain(&mut a).await;
    let told = events.iter().any(|event| matches!(event, Event::Edit(_)));
    be::sure!(!told, "A was told nothing")?;
    let took = a.edit(block_edit("m", "aZ", "Later")).await;
    be::sure!(took.is_ok(), "the room still takes an edit")?;
    Ok(())
}

/// A's edit holds the room's edit lock while its append waits at the journal: the append computes against the
/// document under that lock — which holds A's block by then — and lands after the edit.
///
/// Mutation this catches: no edit lock (the append would reach the journal ahead of, or between, the edit
/// before it).
#[tokio::test(start_paused = true)]
async fn an_append_waits_for_the_edit_ahead_of_it() -> erris::Result<()> {
    let f = fixture();
    let state = page_state("Page", &[("x", "a0", "p", 0, "One", false)]);
    f.journal.set_page(f.page, vec![state.clone()]);
    let a = join(&f).await;
    let a = be::ok!(a, "A joins")?;

    let gate = be::ok!(f.journal.hold_appends(f.page).await, "the test holds this page's appends at the journal")?;
    let mine = block_edit("m", "aZ", "Amine");
    let expected_first = mine.clone();
    let handle = tokio::spawn(async move { a.edit(mine).await });
    reached_appends(&f, f.page, 1).await?;

    let appending = {
        let rooms = Arc::clone(&f.rooms);
        let page = f.page;
        let append = Append { title: None, blocks: vec![block("p", 0, "Appended")] };
        tokio::spawn(async move { rooms.append(page, user(), append).await })
    };
    // The append's wait is polled, not merely yielded through, as the restore's test does: on a paused clock
    // the window runs until the journal's count says the append reached its append — or 2000 yields pass.
    let mut seen = f.journal.arrived(f.page);
    for _ in 0..2000 {
        if seen == 2 {
            break;
        }
        settled(1).await;
        seen = f.journal.arrived(f.page);
    }
    let pends = !appending.is_finished();
    be::sure!(pends, "the append waits behind the edit for the room's edit lock")?;
    be::sure!(seen == 1, "the journal still saw only the append held at its door")?;

    drop(gate);
    let edit = be::ok!(within(handle).await?, "the edit task does not die")?;
    be::sure!(edit.is_ok(), "the edit ahead of the append is taken")?;
    let joined = within(appending).await?;
    let outcome = be::ok!(joined, "the append task does not die")?;
    let appended = be::ok!(outcome, "the append answers with a verdict")?;
    be::sure!(appended == Appended::Written, "the append lands after the edit")?;

    let stored = f.journal.appends(f.page);
    be::sure!(stored.len() == 2, "exactly two edits were stored")?;
    let first = match stored.first() {
        Some(first) => first == &expected_first,
        None => false,
    };
    be::sure!(first, "the journal saw A's edit first and the append's second")?;
    let refs: Vec<&[u8]> = std::iter::once(state.as_slice()).chain(stored.iter().map(<Vec<u8>>::as_slice)).collect();
    let (_title, blocks) = read_back(&refs)?;
    be::sure!(blocks.len() == 3, "the page holds the seeded block, A's and the appended one")?;
    let ids: Vec<&str> = blocks.iter().map(|held| held.id.as_str()).collect();
    let own: Vec<&str> = ids.iter().take(2).copied().collect();
    let fresh: Vec<&str> = ids.iter().skip(2).copied().collect();
    be::eq!(&own, &vec!["x", "m"], "the page holds the seeded block and A's, in order")?;
    let last = be::some!(blocks.last(), "the page has a last block")?;
    let appended_last = last.id != "x" && last.id != "m";
    let fresh_last = fresh.len() == 1 && fresh.contains(&last.id.as_str());
    be::sure!(appended_last && fresh_last, "the appended block is last, after the seeded two")?;
    Ok(())
}

/// The journal refuses the append: the room closes with the edit applied to its document and its storage
/// unknown; A hears nothing of it, a later call answers Closed, and `next` ends at `None`.
///
/// Mutation this catches: a room living on with an edit of unknown storage.
#[tokio::test(start_paused = true)]
async fn an_append_the_journal_did_not_store_closes_the_room() -> erris::Result<()> {
    let f = fixture();
    let state = page_state("Page", &[("x", "a0", "p", 0, "One", false)]);
    f.journal.set_page(f.page, vec![state]);
    let a = join(&f).await;
    let mut a = be::ok!(a, "A joins")?;

    f.journal.fail_next_append();
    let append = Append { title: None, blocks: vec![block("p", 0, "New")] };
    let refused = f.rooms.append(f.page, user(), append).await.err();
    be::sure!(refused.is_some(), "an append the journal did not store fails")?;

    let events = drain(&mut a).await;
    let told = events.iter().any(|event| matches!(event, Event::Edit(_)));
    be::sure!(!told, "the closed room told A nothing of the blocks it did not store")?;
    let late = a.edit(block_edit("m", "aZ", "Later")).await.err();
    let closed = matches!(late, Some(Refusal::Closed));
    be::sure!(closed, "a later call to the closed room answers Closed")?;
    Ok(())
}

/// Three blocks appended: the ids answered are the three new blocks' keys, in page order.
///
/// Mutation this catches: an id drawn twice (the answer naming a block the edit does not hold); the order lost.
#[test]
fn the_ids_answered_are_the_blocks_written() -> erris::Result<()> {
    let state = page_state("Page", &[("x", "a0", "p", 0, "One", false)]);
    let append =
        Append { title: None, blocks: vec![block("p", 0, "First"), block("p", 0, "Second"), block("p", 0, "Third")] };
    let written = append_update(&state, &append)?;
    let edit = be::some!(written, "an append with blocks writes an edit")?;
    be::eq!(edit.ids.len(), 3, "one id per block")?;
    let (_title, blocks) = read_back(&[state.as_slice(), edit.update.as_slice()])?;
    let fresh: Vec<String> = blocks.iter().skip(1).map(|held| held.id.clone()).collect();
    be::eq!(&fresh, &edit.ids, "the ids answered are the new blocks' keys, in page order")?;
    let texts: Vec<&str> = blocks.iter().skip(1).map(|held| held.html.as_str()).collect();
    be::eq!(&texts, &vec!["First", "Second", "Third"], "in the order the blocks were given")?;
    Ok(())
}

/// A block that names where it stood files one forward with the edit, to the id the edit gave it; a block that
/// names nothing files none.
///
/// Mutation this catches: the forward lost; filed with another id than the block's; a block without `from`
/// forwarded.
#[tokio::test(start_paused = true)]
async fn a_moved_block_files_its_forward_with_the_edit() -> erris::Result<()> {
    let f = fixture();
    let state = page_state("Page", &[("x", "a0", "p", 0, "One", false)]);
    f.journal.set_page(f.page, vec![state.clone()]);
    let source = PageId::generate();

    let mut moved = block("p", 0, "Moved");
    moved.from = Some((source, "b-1".to_owned()));
    let append = Append { title: None, blocks: vec![moved, block("p", 0, "Fresh")] };
    let appended = f.rooms.append(f.page, user(), append).await?;
    be::sure!(appended == Appended::Written, "the append is stored")?;

    let stored = f.journal.appends(f.page);
    let update = be::some!(stored.first(), "one edit was stored")?;
    let (_title, blocks) = read_back(&[state.as_slice(), update.as_slice()])?;
    let first = be::some!(blocks.get(1), "the first new block")?;
    be::eq!(&first.html, &"Moved".to_owned(), "the moved block lands first")?;
    let wanted = vec![vec![Forward {
        from_page: source,
        from_block: "b-1".to_owned(),
        to_block: first.id.clone(),
        marks: Vec::new(),
    }]];
    be::eq!(&f.journal.forwards(f.page), &wanted, "the edit files one forward, to the moved block's new id")?;
    Ok(())
}

/// A paragraph `a[b]` of thread `U`, a table with a mark of `V` in one cell and of `U` again in another, both moved,
/// and a block with a mark of its own written fresh: the paragraph's forward names `U`, the table's `V` alone, and
/// the fresh block files no forward.
///
/// Mutation this catches: the cells forgotten; a thread claimed by two forwards; a fresh block's mark filed.
#[tokio::test(start_paused = true)]
async fn a_moved_blocks_forward_names_the_threads_of_its_text() -> erris::Result<()> {
    let f = fixture();
    let state = page_state("Page", &[("x", "a0", "p", 0, "One", false)]);
    f.journal.set_page(f.page, vec![state.clone()]);
    let source = PageId::generate();
    let u = ThreadId::generate();
    let v = ThreadId::generate();
    let w = ThreadId::generate();
    let mark = |thread: ThreadId, words: &str| format!("<span data-comment=\"{thread}\">{words}</span>");

    let mut paragraph = block("p", 0, &format!("a{}", mark(u, "b")));
    paragraph.from = Some((source, "b-1".to_owned()));
    let cell = |html: String| NewCell { html, color: None };
    let mut table = block("table", 0, "");
    table.table = Some(NewTable {
        cols: vec![NewColumn::default(), NewColumn::default()],
        rows: vec![NewRow { color: None, cells: vec![cell(mark(v, "c")), cell(mark(u, "d"))] }],
        ..NewTable::default()
    });
    table.from = Some((source, "b-2".to_owned()));
    let fresh = block("p", 0, &mark(w, "e"));
    let append = Append { title: None, blocks: vec![paragraph, table, fresh] };
    let appended = f.rooms.append(f.page, user(), append).await?;
    be::sure!(appended == Appended::Written, "the append is stored")?;

    let filed = f.journal.forwards(f.page);
    let edit = be::some!(filed.first(), "one edit was stored")?;
    let marks: Vec<(&str, Vec<ThreadId>)> =
        edit.iter().map(|forward| (forward.from_block.as_str(), forward.marks.clone())).collect();
    let wanted = vec![("b-1", vec![u]), ("b-2", vec![v])];
    be::eq!(&marks, &wanted, "each moved block names the threads its text brings, each thread once")?;
    Ok(())
}

/// A block of text that says it stood on `from`, as a move writes it.
fn moved_from(from: PageId) -> Append {
    let mut moved = block("p", 0, "Moved");
    moved.from = Some((from, "b-1".to_owned()));
    Append { title: None, blocks: vec![moved] }
}

/// Whether the session, read until it goes quiet, hears that its page's comments changed.
async fn hears_comments(session: &mut Session<TestJournal>) -> bool {
    drain(session).await.iter().any(|event| matches!(event, Event::Comments))
}

/// The journal answers a move with a failure, so whether it was stored is unknown: the page the block left hears that
/// its comments changed all the same, since its threads may be gone from it.
///
/// Mutation this catches: the source told only of a move known to be stored.
#[tokio::test(start_paused = true)]
async fn a_move_of_unknown_storage_tells_the_page_it_left() -> erris::Result<()> {
    let f = fixture();
    let source = PageId::generate();
    let on_source = f.rooms.join(source, user()).await;
    let mut on_source = be::ok!(on_source, "a member has the source open")?;

    f.journal.fail_next_append();
    let refused = f.rooms.append(f.page, user(), moved_from(source)).await.err();
    be::sure!(refused.is_some(), "a move the journal did not answer for fails")?;
    be::sure!(hears_comments(&mut on_source).await, "the source hears that its comments changed")?;
    Ok(())
}

/// The request that asked for a move is gone while the journal stores it: both pages still hear that their comments
/// changed.
///
/// Mutation this catches: the pages told by the caller, after the write answered it.
#[tokio::test(start_paused = true)]
async fn a_move_whose_caller_is_gone_tells_both_pages() -> erris::Result<()> {
    let f = fixture();
    let source = PageId::generate();
    let on_source = f.rooms.join(source, user()).await;
    let mut on_source = be::ok!(on_source, "a member has the source open")?;
    let on_target = join(&f).await;
    let mut on_target = be::ok!(on_target, "a member has the target open")?;

    let gate = be::ok!(f.journal.hold_appends(f.page).await, "the test holds the target's appends at the journal")?;
    let rooms = Arc::clone(&f.rooms);
    let page = f.page;
    let caller = tokio::spawn(async move { rooms.append(page, user(), moved_from(source)).await });
    reached_appends(&f, f.page, 1).await?;
    caller.abort();
    let gone = within(caller).await?.is_err_and(|error| error.is_cancelled());
    be::sure!(gone, "the caller went away before the journal answered")?;
    drop(gate);

    be::sure!(hears_comments(&mut on_source).await, "the source hears that its comments changed")?;
    be::sure!(hears_comments(&mut on_target).await, "the target hears that its comments changed")?;
    Ok(())
}

/// A header write and a member's own edit through the room file no forward.
///
/// Mutation this catches: forwards leaking into other writes.
#[tokio::test(start_paused = true)]
async fn a_header_and_an_edit_file_no_forward() -> erris::Result<()> {
    let f = fixture();
    let state = page_state("Page", &[("x", "a0", "p", 0, "One", false)]);
    f.journal.set_page(f.page, vec![state]);

    let header = Header { title: Some("Plan B".to_owned()), icon: None };
    let set = f.rooms.set_header(f.page, user(), header).await?;
    be::sure!(set == Appended::Written, "the header is stored")?;
    let a = join(&f).await;
    let a = be::ok!(a, "A joins")?;
    let took = within(a.edit(block_edit("m", "aZ", "Later"))).await?;
    be::sure!(took.is_ok(), "the member's edit is stored")?;
    drop(a);

    let none: Vec<Vec<Forward>> = vec![Vec::new(), Vec::new()];
    be::eq!(&f.journal.forwards(f.page), &none, "neither write files a forward")?;
    Ok(())
}
