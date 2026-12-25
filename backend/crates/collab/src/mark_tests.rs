//! Unit tests for the mark of a comment on selected text — [`mark_text`] and [`mark_update`] plain,
//! [`Rooms::comment_text`] under a paused clock: every test names the mutation it exists to catch. The room's fixture
//! and helpers are the ones `append_tests.rs` uses, copied here, never edited there.

use crate::mark::{Marked, TextComment, mark_text, mark_update};
use crate::room::{Commented, Event, Limits, Refusal, Rooms, Session};
use crate::test_journal::TestJournal;
use erris::prelude::*;
use erris::{WrapReport, be};
use model::id::{CommentId, PageId, ThreadId, UserId};
use model::journal::NewThread;
use std::sync::Arc;
use tokio::task::yield_now;
use tokio::time::{Duration, timeout};
use uuid::Uuid;
use yrs::updates::decoder::Decode;
use yrs::updates::encoder::Encode;
use yrs::{
    Any,
    Doc,
    GetString,
    Map,
    MapPrelim,
    MapRef,
    Out,
    ReadTxn,
    StateVector,
    Text,
    TextPrelim,
    TextRef,
    Transact,
    Update,
};

/// The thread the tables mark with: `U` of the brief's cases.
const U: &str = "11111111-1111-4111-8111-111111111111";
/// Another thread's mark, already in the text: `V`.
const V: &str = "22222222-2222-4222-8222-222222222222";
/// A page a chip names: `P`.
const P: &str = "33333333-3333-4333-8333-333333333333";

/// A limit on one edit that no test's mark but the one about it comes near.
const LIMIT: usize = 1 << 20;

/// The thread `U`.
fn thread_u() -> erris::Result<ThreadId> {
    let id = Uuid::parse_str(U).wrap_report("U is a uuid")?;
    Ok(ThreadId(id))
}

/// `html` with each insertion applied, the last first, as the room applies them.
fn applied(html: &str, insertions: &[(usize, String)]) -> erris::Result<String> {
    let mut out = html.to_owned();
    for (at, inserted) in insertions.iter().rev() {
        let fits = out.is_char_boundary(*at);
        be::sure!(fits, "the insertion at {at} stands on a character's boundary of {out:?}")?;
        out.insert_str(*at, inserted);
    }
    Ok(out)
}

/// The brief's notation: `[x]` for `<span data-comment="U">x</span>`, and `V`, `P` for their uuids.
fn spelled(notation: &str) -> String {
    notation
        .replace('[', &format!("<span data-comment=\"{U}\">"))
        .replace(']', "</span>")
        .replace("\"V\"", &format!("\"{V}\""))
        .replace("/P\"", &format!("/{P}\""))
        .replace("\"P\"", &format!("\"{P}\""))
}

/// The table of the contract, each case a stored text, a range and what the browser read there, and the text marked
/// with the quote — or `None` for a refusal.
///
/// Mutation this catches: an offset counted in bytes or `char`s (the emoji and the references land elsewhere);
/// insertions applied first to last (each later one shifted); a chip wrapped inside (its text rewritten by the
/// browser, the mark lost); an entity cut (a span inside `&amp;`).
#[test]
fn the_selected_text_is_wrapped_run_by_run() -> erris::Result<()> {
    type Case = (&'static str, usize, usize, &'static str, Option<(&'static str, Option<&'static str>)>);
    let chip = "see <a href=\"#p/P\" data-page=\"P\">Plan</a> now";
    let cases: Vec<Case> = vec![
        ("abcd", 1, 3, "bc", Some(("a[bc]d", Some("bc")))),
        ("a<b>bc</b>d", 1, 4, "bcd", Some(("a<b>[bc]</b>[d]", Some("bcd")))),
        ("x &amp; y&nbsp;z", 2, 6, "& y\u{a0}", Some(("x [&amp; y&nbsp;]z", Some("& y")))),
        ("one<br>two", 1, 5, "netw", Some(("o[ne]<br>[tw]o", Some("ne tw")))),
        ("one<br>two", 1, 5, "ne\ntw", Some(("o[ne]<br>[tw]o", Some("ne tw")))),
        ("go 😀 on", 3, 5, "😀", Some(("go [😀] on", None))),
        ("go 😀 on", 3, 4, "😀", None),
        ("go 😀 on", 4, 5, "😀", None),
        (chip, 2, 9, "e Plan ", Some(("se[e ][<a href=\"#p/P\" data-page=\"P\">Plan</a>][ ]now", Some("e Plan")))),
        (chip, 5, 7, "la", None),
        (
            "<a href=\"https://x.y\">link text</a>",
            0,
            4,
            "link",
            Some(("<a href=\"https://x.y\">[link] text</a>", None)),
        ),
        ("a<span data-comment=\"V\">bc</span>d", 2, 4, "cd", Some(("a<span data-comment=\"V\">b[c]</span>[d]", None))),
        ("<span data-color=\"red\">ab</span>", 0, 2, "ab", Some(("<span data-color=\"red\">[ab]</span>", None))),
        ("abcd", 1, 3, "bd", None),
        ("abcd", 3, 5, "d", None),
        ("abcd", 2, 2, "", None),
        ("a&foo;b", 0, 7, "a&foo;b", Some(("[a&foo;b]", Some("a&foo;b")))),
        ("a<br><br> <br>b", 1, 2, " ", None),
    ];
    let thread = thread_u()?;
    for (html, start, end, text, want) in cases {
        let html = spelled(html);
        let marking = mark_text(&html, start, end, text, thread);
        match (marking, want) {
            (None, None) => {}
            (Some(marking), Some((marked, quote))) => {
                let got = applied(&html, &marking.insertions)?;
                be::eq!(got, spelled(marked), "{html:?} {start}..{end} is marked run by run")?;
                if let Some(quote) = quote {
                    be::eq!(marking.quote.as_str(), quote, "{html:?} {start}..{end} quotes the covered text")?;
                }
            }
            (got, want) => {
                return Err(erris::report!(format!("{html:?} {start}..{end}: got {got:?}, want {want:?}")));
            }
        }
    }
    Ok(())
}

/// Forty words with a tab, a U+0000 and a space after each and a `<br>` between them, marked whole: the quote holds at
/// most 120 characters, single spaces between words, no control character, nothing to trim.
///
/// Mutation this catches: a quote the database refuses (U+0000 kept) or keeps whole past 120 characters; a run of
/// whitespace not folded.
#[test]
fn a_quote_is_folded_and_cut() -> erris::Result<()> {
    let mut html = String::new();
    let mut text = String::new();
    for _ in 0..40 {
        html.push_str("wörd\t\u{0} <br>");
        text.push_str("wörd\t\u{0} ");
    }
    let end = text.encode_utf16().count();
    let marking = mark_text(&html, 0, end, &text, thread_u()?);
    let marking = be::some!(marking, "the whole text is marked")?;
    let quote = marking.quote;
    be::sure!(quote.chars().count() <= 120, "at most 120 characters: {quote:?}")?;
    be::sure!(quote.chars().count() > 100, "cut, not emptied: {quote:?}")?;
    be::sure!(!quote.chars().any(char::is_control), "no control character: {quote:?}")?;
    be::sure!(!quote.contains("  "), "single spaces: {quote:?}")?;
    be::eq!(quote.trim(), quote.as_str(), "trimmed at both ends")?;
    be::sure!(quote.starts_with("wörd wörd "), "the words, one space apart: {quote:?}")?;
    Ok(())
}

/// A page state of one map per block under `blocks`, each holding its `type` and `html`; `deleted` on the ones asked.
fn page_state(blocks: &[(&str, &str, &str, bool)]) -> Vec<u8> {
    let doc = Doc::new();
    let root = doc.get_or_insert_map("blocks");
    let mut txn = doc.transact_mut();
    for (id, kind, html, deleted) in blocks {
        let entry = root.insert(&mut txn, *id, MapPrelim::default());
        entry.insert(&mut txn, "pos", "a0");
        entry.insert(&mut txn, "type", *kind);
        entry.insert(&mut txn, "indent", Any::from(0_i64));
        entry.insert(&mut txn, "html", TextPrelim::new(*html));
        if *deleted {
            entry.insert(&mut txn, "deleted", true);
        }
    }
    txn.encode_update_v1()
}

/// The text of `block`'s `html` once `updates` are applied in order.
fn html_after(updates: &[&[u8]], block: &str) -> erris::Result<String> {
    let doc = Doc::new();
    let mut txn = doc.transact_mut();
    for update in updates {
        let decoded = Update::decode_v1(update).wrap_report("an update decodes")?;
        txn.apply_update(decoded).wrap_report("an update applies")?;
    }
    let root = be::some!(txn.get_map("blocks"), "the page holds blocks")?;
    let Some(Out::YMap(entry)) = root.get(&txn, block) else {
        return Err(erris::report!(format!("the page holds no block {block}")));
    };
    let Some(Out::YText(text)) = entry.get(&txn, "html") else {
        return Err(erris::report!(format!("block {block} holds no text")));
    };
    Ok(text.get_string(&txn))
}

/// A comment of thread `U` on `start..end` of block `block`, reading `text`.
fn comment_on(
    block: &str,
    cell: Option<(&str, &str)>,
    start: usize,
    end: usize,
    text: &str,
) -> erris::Result<TextComment> {
    Ok(TextComment {
        thread: thread_u()?,
        comment: CommentId::generate(),
        block: block.to_owned(),
        cell: cell.map(|(row, col)| (row.to_owned(), col.to_owned())),
        start,
        end,
        text: text.to_owned(),
        body: "Why?".to_owned(),
    })
}

/// The edit of a [`Marked::Edit`], or a refusal naming what came instead.
fn edit_of(marked: Marked) -> erris::Result<(Vec<u8>, String)> {
    match marked {
        Marked::Edit { update, quote } => Ok((update, quote)),
        other => Err(erris::report!(format!("expected an edit, got {other:?}"))),
    }
}

/// A peer holding the page types `X` between `b` and `c` while the room marks `bc`: both edits applied to the page,
/// in either order, read `a`, the mark, `bXc` inside it, `d`.
///
/// Mutation this catches: the text replaced instead of marked (a cut and an insert would drop or double the peer's
/// `X`).
#[test]
fn the_mark_only_inserts() -> erris::Result<()> {
    let base = page_state(&[("x", "p", "abcd", false)]);
    let marked = mark_update(&base, &comment_on("x", None, 1, 3, "bc")?, LIMIT)?;
    let (mark, quote) = edit_of(marked)?;
    be::eq!(quote.as_str(), "bc", "the quote is the selected text")?;

    let peer = Doc::new();
    let blocks = peer.get_or_insert_map("blocks");
    let typed = {
        let mut txn = peer.transact_mut();
        let decoded = Update::decode_v1(&base).wrap_report("the base decodes")?;
        txn.apply_update(decoded).wrap_report("the base applies")?;
        let before = txn.state_vector();
        let Some(Out::YMap(entry)) = blocks.get(&txn, "x") else {
            return Err(erris::report!("the peer holds block x"));
        };
        let Some(Out::YText(text)) = entry.get(&txn, "html") else {
            return Err(erris::report!("block x holds its text"));
        };
        text.insert(&mut txn, 2, "X");
        txn.encode_state_as_update_v1(&before)
    };
    let want = format!("a<span data-comment=\"{U}\">bXc</span>d");
    let mark_first = html_after(&[&base, &mark, &typed], "x")?;
    be::eq!(mark_first, want, "the mark, then the typing")?;
    let typing_first = html_after(&[&base, &typed, &mark], "x")?;
    be::eq!(typing_first, want, "the typing, then the mark")?;
    Ok(())
}

/// A table of two live columns, a deleted one, a live row and a deleted one, and a column `c3` no row holds a cell
/// for.
fn table_state() -> Vec<u8> {
    let doc = Doc::new();
    let root = doc.get_or_insert_map("blocks");
    let mut txn = doc.transact_mut();
    let table = root.insert(&mut txn, "t", MapPrelim::default());
    table.insert(&mut txn, "pos", "a0");
    table.insert(&mut txn, "type", "table");
    table.insert(&mut txn, "html", TextPrelim::new("hidden"));
    let cols = table.insert(&mut txn, "cols", MapPrelim::default());
    for (id, deleted) in [("c1", false), ("c2", false), ("cd", true), ("c3", false)] {
        let col = cols.insert(&mut txn, id, MapPrelim::default());
        col.insert(&mut txn, "pos", id);
        if deleted {
            col.insert(&mut txn, "deleted", true);
        }
    }
    let rows = table.insert(&mut txn, "rows", MapPrelim::default());
    for (id, deleted) in [("r1", false), ("rd", true)] {
        let row = rows.insert(&mut txn, id, MapPrelim::default());
        row.insert(&mut txn, "pos", id);
        if deleted {
            row.insert(&mut txn, "deleted", true);
        }
        let cells = row.insert(&mut txn, "cells", MapPrelim::default());
        cells.insert(&mut txn, "c1", TextPrelim::new("one"));
        cells.insert(&mut txn, "c2", TextPrelim::new("two"));
        cells.insert(&mut txn, "cd", TextPrelim::new("gone"));
        row.insert(&mut txn, "colors", MapPrelim::default());
    }
    txn.encode_update_v1()
}

/// The cell `col` of row `row` of table `t` once `updates` are applied.
fn cell_after(updates: &[&[u8]], row: &str, col: &str) -> erris::Result<String> {
    let doc = Doc::new();
    let mut txn = doc.transact_mut();
    for update in updates {
        let decoded = Update::decode_v1(update).wrap_report("an update decodes")?;
        txn.apply_update(decoded).wrap_report("an update applies")?;
    }
    let root = be::some!(txn.get_map("blocks"), "the page holds blocks")?;
    let table = map_in(&root, &txn, "t")?;
    let rows = map_in(&table, &txn, "rows")?;
    let held = map_in(&rows, &txn, row)?;
    let cells = map_in(&held, &txn, "cells")?;
    let Some(Out::YText(text)) = cells.get(&txn, col) else {
        return Err(erris::report!(format!("row {row} holds no cell {col}")));
    };
    Ok(text.get_string(&txn))
}

/// The map `key` of `map`, or a refusal naming it.
fn map_in<T: ReadTxn>(map: &MapRef, txn: &T, key: &str) -> erris::Result<MapRef> {
    match map.get(txn, key) {
        Some(Out::YMap(found)) => Ok(found),
        _ => Err(erris::report!(format!("no map {key}"))),
    }
}

/// A cell of a table is marked, the other cell and the table's hidden text left as they were; a deleted block, row
/// or column, and a block never there, are `Gone`; a code block, an image's caption, a table's own text, a table of
/// contents' and a breadcrumb's hidden text, a cell no row holds and a text holding an embed are `TextChanged`.
///
/// Mutation this catches: `deleted` not read (a mark in a row nobody sees); a caption or a code block marked; a mark
/// into the hidden text a paragraph turned into a table of contents or a breadcrumb keeps; an embed's text marked at
/// offsets that are not its string's.
#[test]
fn a_cell_is_marked_and_what_is_gone_is_told_apart() -> erris::Result<()> {
    let table = table_state();
    let marked = mark_update(&table, &comment_on("t", Some(("r1", "c1")), 0, 3, "one")?, LIMIT)?;
    let (edit, _) = edit_of(marked)?;
    be::eq!(cell_after(&[&table, &edit], "r1", "c1")?, format!("<span data-comment=\"{U}\">one</span>"), "marked")?;
    be::eq!(cell_after(&[&table, &edit], "r1", "c2")?, "two".to_owned(), "the other cell as it was")?;
    be::eq!(html_after(&[&table, &edit], "t")?, "hidden".to_owned(), "the table's hidden text as it was")?;

    let gone = [("rd", "c1"), ("r1", "cd"), ("r9", "c1"), ("r1", "c9")];
    for (row, col) in gone {
        let found = mark_update(&table, &comment_on("t", Some((row, col)), 0, 3, "one")?, LIMIT)?;
        be::eq!(found, Marked::Gone, "row {row}, column {col} is gone")?;
    }
    let empty = mark_update(&table, &comment_on("t", Some(("r1", "c3")), 0, 3, "one")?, LIMIT)?;
    be::eq!(empty, Marked::TextChanged, "a cell the row holds no text for reads empty")?;
    let own = mark_update(&table, &comment_on("t", None, 0, 3, "hid")?, LIMIT)?;
    be::eq!(own, Marked::TextChanged, "a table's own text takes no comment")?;

    let page = page_state(&[
        ("del", "p", "abcd", true),
        ("code", "code", "abcd", false),
        ("img", "image", "abcd", false),
        ("toc", "toc", "abcd", false),
        ("crumb", "breadcrumb", "abcd", false),
        ("odd", "whatever", "abcd", false),
    ]);
    let deleted = mark_update(&page, &comment_on("del", None, 0, 2, "ab")?, LIMIT)?;
    be::eq!(deleted, Marked::Gone, "a deleted block is gone")?;
    let missing = mark_update(&page, &comment_on("nowhere", None, 0, 2, "ab")?, LIMIT)?;
    be::eq!(missing, Marked::Gone, "a block never there is gone")?;
    let in_cell = mark_update(&page, &comment_on("odd", Some(("r1", "c1")), 0, 2, "ab")?, LIMIT)?;
    be::eq!(in_cell, Marked::TextChanged, "a cell of a block that is no table")?;
    for block in ["code", "img", "toc", "crumb"] {
        let refused = mark_update(&page, &comment_on(block, None, 0, 2, "ab")?, LIMIT)?;
        be::eq!(refused, Marked::TextChanged, "{block} takes no comment")?;
    }
    let unknown = mark_update(&page, &comment_on("odd", None, 0, 2, "ab")?, LIMIT)?;
    be::sure!(matches!(unknown, Marked::Edit { .. }), "an unknown type reads as a paragraph: {unknown:?}")?;

    let embedded = with_embed(&page)?;
    let refused = mark_update(&embedded, &comment_on("odd", None, 0, 2, "ab")?, LIMIT)?;
    be::eq!(refused, Marked::TextChanged, "a text holding an embed")?;
    Ok(())
}

/// An equation's text and the caption of a video, an audio, a PDF, a bookmark and an embed, and the hidden text of a
/// database block, take no comment: each is `TextChanged`, while a paragraph holding the same text is marked.
///
/// Mutation this catches: any of the seven left out of the types that take no comment — a mark written into an
/// equation's TeX (which stores no tags) or into a caption the editor never marks.
#[test]
fn the_new_blocks_text_takes_no_comment() -> erris::Result<()> {
    let kinds = ["equation", "video", "audio", "pdf", "bookmark", "embed", "database"];
    let mut blocks: Vec<(&str, &str, &str, bool)> = kinds.iter().map(|kind| (*kind, *kind, "abcd", false)).collect();
    blocks.push(("para", "p", "abcd", false));
    let page = page_state(&blocks);
    for kind in kinds {
        let refused = mark_update(&page, &comment_on(kind, None, 0, 2, "ab")?, LIMIT)?;
        be::eq!(refused, Marked::TextChanged, "{kind} takes no comment")?;
    }
    let marked = mark_update(&page, &comment_on("para", None, 0, 2, "ab")?, LIMIT)?;
    be::sure!(matches!(marked, Marked::Edit { .. }), "a paragraph beside them is marked: {marked:?}")?;
    Ok(())
}

/// `state` with an embed pushed into block `odd`'s text, as a whole state.
fn with_embed(state: &[u8]) -> erris::Result<Vec<u8>> {
    let doc = Doc::new();
    let root = doc.get_or_insert_map("blocks");
    let mut txn = doc.transact_mut();
    let decoded = Update::decode_v1(state).wrap_report("the state decodes")?;
    txn.apply_update(decoded).wrap_report("the state applies")?;
    let Some(Out::YMap(entry)) = root.get(&txn, "odd") else {
        return Err(erris::report!("block odd stands"));
    };
    let Some(Out::YText(text)) = entry.get(&txn, "html") else {
        return Err(erris::report!("block odd holds its text"));
    };
    let text: TextRef = text;
    text.insert_embed(&mut txn, 4, Any::from("picture"));
    Ok(txn.encode_state_as_update_v1(&StateVector::default()))
}

/// Two runs take two pairs of tags: a limit one byte under them refuses the mark as too large, their very length
/// lets it be written.
///
/// Mutation this catches: the limit not read, or read as the count of insertions; the limit itself refused.
#[test]
fn a_mark_past_the_limit_is_told_before_it_is_written() -> erris::Result<()> {
    let base = page_state(&[("x", "p", "a<b>b</b>", false)]);
    let comment = comment_on("x", None, 0, 2, "ab")?;
    let open = format!("<span data-comment=\"{U}\">");
    let tags = (open.len() + "</span>".len()) * 2;
    let refused = mark_update(&base, &comment, tags - 1)?;
    be::eq!(refused, Marked::TooLarge, "one byte past the limit")?;
    let marked = mark_update(&base, &comment, tags)?;
    let (mark, _) = edit_of(marked)?;
    let html = html_after(&[&base, &mark], "x")?;
    be::eq!(html, format!("{open}a</span><b>{open}b</span></b>"), "both runs are marked at the limit")?;
    Ok(())
}

// --- The room. ---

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
    for _ in 0..4 {
        let event = within(session.next()).await?;
        match be::some!(event, "the session hears of the page")? {
            Event::Edit(update) => return Ok(update),
            Event::Left { .. } => {}
            other => return Err(erris::report!(format!("expected an Edit event, the room sent {other:?}"))),
        }
    }
    Err(erris::report!("the session heard no edit"))
}

/// A client's edit over `base` that makes block `x` read `html`: cut whole and written anew.
fn retyped(base: &[u8], html: &str) -> erris::Result<Vec<u8>> {
    let doc = Doc::new();
    let blocks = doc.get_or_insert_map("blocks");
    let mut txn = doc.transact_mut();
    let decoded = Update::decode_v1(base).wrap_report("the base decodes")?;
    txn.apply_update(decoded).wrap_report("the base applies")?;
    let before = txn.state_vector();
    let Some(Out::YMap(entry)) = blocks.get(&txn, "x") else {
        return Err(erris::report!("block x stands"));
    };
    let Some(Out::YText(text)) = entry.get(&txn, "html") else {
        return Err(erris::report!("block x holds its text"));
    };
    let len = text.len(&txn);
    text.remove_range(&mut txn, 0, len);
    text.insert(&mut txn, 0, html);
    Ok(txn.encode_state_as_update_v1(&before))
}

/// A client's edit that writes a block of its own into the page.
fn block_edit(id: &str, html: &str) -> Vec<u8> {
    let doc = Doc::new();
    let blocks = doc.get_or_insert_map("blocks");
    let mut txn = doc.transact_mut();
    let entry = blocks.insert(&mut txn, id, MapPrelim::default());
    entry.insert(&mut txn, "pos", "aZ");
    entry.insert(&mut txn, "type", "p");
    entry.insert(&mut txn, "html", TextPrelim::new(html));
    txn.encode_update_v1()
}

/// The page a fresh join reads: the whole state its sync answers an empty client.
async fn page_read(f: &Fixture) -> erris::Result<Vec<u8>> {
    let session = join(f).await?;
    let reply = session.sync(&StateVector::default().encode_v1()).await;
    let reply = be::ok!(reply, "a fresh join syncs")?;
    Ok(reply.update)
}

/// Ann and Ben are on the page; Ann comments on `bc`: one edit is stored, filed with the thread — its block, quote
/// and body — and Ann as its author; Ann's browser and Ben's both hear that very edit, then that the page's comments
/// changed, and the page reads the mark.
///
/// Mutation this catches: the thread left out of `EditMeta`; the asking browser not told (the fan-out skipping the
/// author's sessions); the edit filed under someone else; nobody told of the comments, or told before the edit.
#[tokio::test(start_paused = true)]
async fn the_room_stores_the_mark_with_its_thread() -> erris::Result<()> {
    let f = fixture();
    let state = page_state(&[("x", "p", "abcd", false)]);
    f.journal.set_page(f.page, vec![state.clone()]);
    let asking = user();
    let mut ann = be::ok!(f.rooms.join(f.page, asking).await, "Ann joins")?;
    let mut ben = be::ok!(join(&f).await, "Ben joins")?;

    let comment = comment_on("x", None, 1, 3, "bc")?;
    let wanted = NewThread {
        id: comment.thread,
        comment: comment.comment,
        block: "x".to_owned(),
        quote: "bc".to_owned(),
        body: "Why?".to_owned(),
    };
    let commented = f.rooms.comment_text(f.page, asking, comment).await?;
    be::eq!(commented, Commented::Written, "the comment is written")?;
    let stored = f.journal.appends(f.page);
    be::eq!(stored.len(), 1, "one edit is stored")?;
    be::eq!(f.journal.comments(f.page), vec![Some(wanted)], "filed with its thread")?;
    be::eq!(f.journal.authors(f.page), vec![asking], "by the member who commented")?;

    let to_ann = heard(&mut ann).await?;
    let to_ben = heard(&mut ben).await?;
    let first = be::some!(stored.first(), "the stored edit")?;
    be::sure!(to_ann.as_ref() == first.as_slice(), "Ann hears the edit as stored")?;
    be::sure!(to_ben.as_ref() == first.as_slice(), "Ben hears the edit as stored")?;
    for session in [&mut ann, &mut ben] {
        let after = drain(session).await;
        let told = after.iter().filter(|event| matches!(event, Event::Comments)).count();
        be::eq!(told, 1, "and then, once, that the comments changed")?;
    }
    let html = html_after(&[&state, first], "x")?;
    be::eq!(html, format!("a<span data-comment=\"{U}\">bc</span>d"), "the page reads the mark")?;
    Ok(())
}

/// Text that reads otherwise, a deleted block and a mark past the limit on one edit each answer their refusal: nothing
/// stored, Ann told nothing, and the room still takes her edit.
///
/// Mutation this catches: the guard left armed on a refusal (the room closed, Ann's edit refused `Closed`).
#[tokio::test(start_paused = true)]
async fn a_refused_comment_leaves_the_room_open() -> erris::Result<()> {
    let f = fixture_with(Limits { max_update_bytes: 1024, ..Limits::default() });
    let long: String = (0..40).map(|_| "a<b>b</b>").collect();
    let state =
        page_state(&[("x", "p", "abcd", false), ("del", "p", "abcd", true), ("long", "p", long.as_str(), false)]);
    f.journal.set_page(f.page, vec![state]);
    let mut ann = be::ok!(join(&f).await, "Ann joins")?;

    let changed = f.rooms.comment_text(f.page, user(), comment_on("x", None, 1, 3, "zz")?).await?;
    be::eq!(changed, Commented::TextChanged, "other text")?;
    let gone = f.rooms.comment_text(f.page, user(), comment_on("del", None, 1, 3, "bc")?).await?;
    be::eq!(gone, Commented::Gone, "a deleted block")?;
    let all: String = (0..40).map(|_| "ab").collect();
    let large = f.rooms.comment_text(f.page, user(), comment_on("long", None, 0, 80, &all)?).await?;
    be::eq!(large, Commented::TooLarge { limit: 1024 }, "eighty spans pass the limit")?;
    be::sure!(f.journal.appends(f.page).is_empty(), "nothing was stored")?;

    let events = drain(&mut ann).await;
    let told = events.iter().any(|event| matches!(event, Event::Edit(_) | Event::Comments));
    be::sure!(!told, "Ann was told nothing")?;
    let took = ann.edit(block_edit("m", "Later")).await;
    be::sure!(took.is_ok(), "the room still takes an edit")?;
    be::eq!(f.journal.appends(f.page).len(), 1, "and stores it")?;
    Ok(())
}

/// An edit of another block holds the room's edit lock while its append waits at the journal; Ann's edit, which retypes
/// `abcd` as `aZcd`, waits behind it, and a comment on `bc` behind that one. Once both edits are stored the comment
/// reads the text Ann changed: `TextChanged`, nothing more stored. The document changes only as Ann's own turn comes,
/// so a comment that read it on arrival would still have read `abcd`.
///
/// Mutation this catches: the state read before the lock (the comment would mark the text as it read before Ann's
/// edit, landing on the wrong characters).
#[tokio::test(start_paused = true)]
async fn a_comment_waits_for_the_edit_ahead_of_it() -> erris::Result<()> {
    let f = fixture();
    let state = page_state(&[("x", "p", "abcd", false)]);
    f.journal.set_page(f.page, vec![state.clone()]);
    let ann = be::ok!(join(&f).await, "Ann joins")?;
    let ben = be::ok!(join(&f).await, "Ben joins")?;

    let gate = be::ok!(f.journal.hold_appends(f.page).await, "the test holds this page's appends at the journal")?;
    let ahead = tokio::spawn(async move { ben.edit(block_edit("m", "Elsewhere")).await });
    reached_appends(&f, f.page, 1).await?;
    let edit = retyped(&state, "aZcd")?;
    let editing = tokio::spawn(async move { ann.edit(edit).await });
    settled(200).await;

    let commenting = {
        let rooms = Arc::clone(&f.rooms);
        let page = f.page;
        let comment = comment_on("x", None, 1, 3, "bc")?;
        tokio::spawn(async move { rooms.comment_text(page, user(), comment).await })
    };
    settled(200).await;
    be::sure!(!commenting.is_finished(), "the comment waits behind the edit for the room's edit lock")?;
    be::eq!(f.journal.arrived(f.page), 1, "the journal saw only the edit held at its door")?;

    drop(gate);
    let first = be::ok!(within(ahead).await?, "the first edit's task does not die")?;
    be::sure!(first.is_ok(), "the edit at the journal is taken")?;
    let edited = be::ok!(within(editing).await?, "the edit task does not die")?;
    be::sure!(edited.is_ok(), "the edit ahead of the comment is taken")?;
    let joined = be::ok!(within(commenting).await?, "the comment task does not die")?;
    let commented = be::ok!(joined, "the comment answers with a verdict")?;
    be::eq!(commented, Commented::TextChanged, "the text no longer reads `bc`")?;
    be::eq!(f.journal.appends(f.page).len(), 2, "only the two edits were stored")?;
    Ok(())
}

/// The journal refuses the comment's edit: the call fails, Ann's and Ben's sessions end without hearing it, and the
/// next join reads the page without the mark.
///
/// Mutation this catches: a mark kept in a room whose journal lacks it.
#[tokio::test(start_paused = true)]
async fn a_comment_the_journal_did_not_store_closes_the_room() -> erris::Result<()> {
    let f = fixture();
    let state = page_state(&[("x", "p", "abcd", false)]);
    f.journal.set_page(f.page, vec![state]);
    let mut ann = be::ok!(join(&f).await, "Ann joins")?;
    let mut ben = be::ok!(join(&f).await, "Ben joins")?;

    f.journal.fail_next_append();
    let refused = f.rooms.comment_text(f.page, user(), comment_on("x", None, 1, 3, "bc")?).await;
    be::sure!(refused.is_err(), "a comment the journal did not store fails")?;

    for session in [&mut ann, &mut ben] {
        let events = drain(session).await;
        let told = events.iter().any(|event| matches!(event, Event::Edit(_)));
        be::sure!(!told, "the closed room told nobody of the mark it did not store")?;
        let late = session.edit(block_edit("m", "Later")).await.err();
        be::sure!(matches!(late, Some(Refusal::Closed)), "the session is closed")?;
    }
    let page = page_read(&f).await?;
    be::eq!(html_after(&[&page], "x")?, "abcd".to_owned(), "the next join reads the page without the mark")?;
    Ok(())
}
