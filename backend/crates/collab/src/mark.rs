//! The mark a comment on selected text leaves in the text (D-035): `<span data-comment="<thread id>">` around each run
//! of the selected characters, written by inserting characters only, so a peer's typing in the same text merges with
//! it (D-005). Computed against the document the room holds, under its edit lock.

use erris::prelude::*;
use model::id::{CommentId, ThreadId};
use yrs::types::Delta;
use yrs::updates::decoder::Decode;
use yrs::{Any, Doc, GetString, In, Map, MapRef, OffsetKind, Options, Out, ReadTxn, Text, Transact, Update};

/// A comment on selected text, as the browser sends it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TextComment {
    /// The new thread's id, and its first comment's.
    pub thread: ThreadId,
    pub comment: CommentId,
    /// The block the text stands in; for a cell, its table.
    pub block: String,
    /// The cell, by its row's and its column's id; `None` for the block's own text.
    pub cell: Option<(String, String)>,
    /// The selected characters `start..end` of the plain text, in UTF-16 units as the browser counts them.
    pub start: usize,
    pub end: usize,
    /// What the browser read there.
    pub text: String,
    /// The comment itself, as `comment_body` keeps it.
    pub body: String,
}

/// What [`mark_text`] writes: each insertion as its byte offset in the text and the characters that go in there, in
/// reading order, and the quote the thread keeps.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Marking {
    pub(crate) insertions: Vec<(usize, String)>,
    pub(crate) quote: String,
}

/// How [`mark_update`] ended.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Marked {
    /// The edit, as one Yjs v1 update, and the quote.
    Edit { update: Vec<u8>, quote: String },
    /// The block, its row or its column is deleted, or was never there.
    Gone,
    /// The text no longer reads as the browser read it, or this kind of text takes no comment.
    TextChanged,
    /// The mark's own characters pass the limit on one edit.
    TooLarge,
}

/// The longest quote a thread keeps, in characters.
const QUOTE_MAX_CHARS: usize = 120;

/// The root map of block maps, the mark the editor puts on a block, a row or a column instead of removing it, and the
/// keys of a block map: the editor's names (`page.ts`, `table.ts`).
const BLOCKS: &str = "blocks";
const DELETED: &str = "deleted";
const TYPE: &str = "type";
const HTML: &str = "html";
const ROWS: &str = "rows";
const COLS: &str = "cols";
const CELLS: &str = "cells";
/// The block types whose own text takes no comment: code and an equation, whose text is plain, the blocks whose `html`
/// is a caption or out of sight, and a table, whose text is in its cells. Any other type, an unknown one among them,
/// reads as rich text.
const NO_COMMENT: [&str; 15] = [
    "code",
    "image",
    "file",
    "page",
    "database",
    "divider",
    "table",
    "toc",
    "breadcrumb",
    "equation",
    "video",
    "audio",
    "pdf",
    "bookmark",
    "embed",
];

/// Whether `c` counts nothing in the browser's plain text: a line break, or the zero-width space the editor strips.
fn counts_nothing(c: char) -> bool {
    matches!(c, '\r' | '\n' | '\u{200b}')
}

/// `text` without what counts nothing, for comparing what was read with what stands.
fn counted(text: &str) -> String {
    text.chars().filter(|c| !counts_nothing(*c)).collect()
}

/// The walk of [`mark_text`]: where it stands, what it covered, and what it is to insert.
struct Walk<'a> {
    start: usize,
    end: usize,
    /// The mark's start tag.
    open: &'a str,
    /// The UTF-16 units counted so far.
    at: usize,
    /// The byte range of the covered part of the run being walked: its first covered unit's start, its last one's end.
    run: Option<(usize, usize)>,
    insertions: Vec<(usize, String)>,
    /// The covered characters, what counts nothing left out: compared with what the browser read.
    covered: String,
    /// The covered characters with a space for each break among them: the quote before it is folded.
    quote: String,
    /// A break stands after the last covered character: the next covered one is preceded by a space.
    gap: bool,
    /// A unit was cut by `start` or `end`.
    cut: bool,
}

impl Walk<'_> {
    /// One unit of the text, from byte `from` to byte `to` of the HTML, reading `decoded`, counting `units`.
    fn unit(&mut self, from: usize, to: usize, decoded: &str, units: usize) {
        if units == 0 {
            // A line break between covered characters reads as a space in the quote; it is never wrapped alone.
            let breaks = decoded.chars().any(|c| c == '\r' || c == '\n');
            if breaks && !self.covered.is_empty() {
                self.gap = true;
            }
            return;
        }
        let first = self.at;
        let last = self.at.saturating_add(units);
        self.at = last;
        let inside = first >= self.start && last <= self.end;
        if !inside {
            let overlaps = first < self.end && last > self.start;
            if overlaps {
                self.cut = true;
            }
            return;
        }
        let gap = self.gap && !self.covered.is_empty();
        if gap {
            self.quote.push(' ');
        }
        self.gap = false;
        self.quote.push_str(decoded);
        self.covered.extend(decoded.chars().filter(|c| !counts_nothing(*c)));
        self.run = match self.run {
            Some((opened, _)) => Some((opened, to)),
            None => Some((from, to)),
        };
    }

    /// The run being walked ends: its covered part, if any, is wrapped in one span.
    fn end_run(&mut self) {
        let run = self.run.take();
        if let Some((from, to)) = run {
            self.insertions.push((from, self.open.to_owned()));
            self.insertions.push((to, "</span>".to_owned()));
        }
    }

    /// A tag that is no chip: it ends the run, and a `<br>` reads as a space in the quote.
    fn tag(&mut self, tag: &str) {
        self.end_run();
        let breaks = model::inline::is_break_tag(tag);
        if breaks && !self.covered.is_empty() {
            self.gap = true;
        }
    }
}

/// The plain text of `run` (the text between two tags) as units, each passed to `each` with its byte range in `run`,
/// what it reads and the UTF-16 units it counts: a character reference [`model::inline::entity_at`] knows is one unit,
/// a `&` that begins none counts 1, and every other character is one unit of its UTF-16 length, a line break and the
/// zero-width space counting nothing.
fn units_of(run: &str, mut each: impl FnMut(usize, usize, &str, usize)) {
    let mut i = 0usize;
    while i < run.len() {
        let rest = run.get(i..).unwrap_or_default();
        let entity = rest.starts_with('&').then(|| model::inline::entity_at(run, i)).flatten();
        if let Some((decoded, consumed)) = entity {
            let units = counted(&decoded).encode_utf16().count();
            let to = i.saturating_add(consumed);
            each(i, to, &decoded, units);
            i = to;
            continue;
        }
        let Some(c) = rest.chars().next() else {
            break;
        };
        let to = i.saturating_add(c.len_utf8());
        let units = if counts_nothing(c) { 0 } else { c.len_utf16() };
        let mut buffer = [0u8; 4];
        each(i, to, c.encode_utf8(&mut buffer), units);
        i = to;
    }
}

/// Whether `tag` is an `<a>` start tag: `<a` (ASCII case-insensitive) followed by whitespace or `>`.
fn is_anchor(tag: &str) -> bool {
    let named = tag.get(..2).is_some_and(|head| head.eq_ignore_ascii_case("<a"));
    let after = tag.as_bytes().get(2);
    named && after.is_some_and(|c| c.is_ascii_whitespace() || *c == b'>')
}

/// Whether `tag` is an `</a>` end tag: `</a` (ASCII case-insensitive) followed by whitespace or `>`.
fn is_anchor_end(tag: &str) -> bool {
    let named = tag.get(..3).is_some_and(|head| head.eq_ignore_ascii_case("</a"));
    let after = tag.as_bytes().get(3);
    named && after.is_some_and(|c| c.is_ascii_whitespace() || *c == b'>')
}

/// The insertions that wrap the characters `start..end` of the stored inline HTML `html` in marks of `thread`; `None`
/// when they no longer read `text`.
///
/// One pass over `html`. A tag counts nothing and ends the run before it; the text between two tags is a run, whose
/// covered part — from its first covered counted unit to its last — is wrapped in one span. A chip (an `<a>` whose
/// start tag carries `data-page`, up to its `</a>`) is one unit whatever it holds, wrapped whole from outside: the
/// browser rewrites a chip's text. Refused: an empty range, a range past the text's end, a unit cut by `start` or
/// `end` (a surrogate pair, what a reference decodes to, a chip), covered characters that differ from `text` once
/// what counts nothing is out of both, and a blank quote.
#[must_use]
pub(crate) fn mark_text(html: &str, start: usize, end: usize, text: &str, thread: ThreadId) -> Option<Marking> {
    if start >= end {
        return None;
    }
    let open = format!("<span data-comment=\"{thread}\">");
    let mut walk = Walk {
        start,
        end,
        open: &open,
        at: 0,
        run: None,
        insertions: Vec::new(),
        covered: String::new(),
        quote: String::new(),
        gap: false,
        cut: false,
    };
    // A chip being read: where its start tag began, and its text so far.
    let mut chip: Option<(usize, String)> = None;
    let mut i = 0usize;
    while i < html.len() {
        let rest = html.get(i..).unwrap_or_default();
        if rest.starts_with('<') {
            let to = i.saturating_add(model::link::tag_end(rest));
            let tag = html.get(i..to).unwrap_or_default();
            let chip_from = chip.as_ref().map(|(from, _)| *from);
            match chip_from {
                Some(from) => {
                    if is_anchor_end(tag) {
                        let taken = chip.take();
                        let label = taken.map(|(_, label)| label).unwrap_or_default();
                        let units = counted(&label).encode_utf16().count();
                        walk.unit(from, to, &label, units);
                        walk.end_run();
                    }
                }
                None => {
                    walk.tag(tag);
                    let opens_chip = is_anchor(tag) && model::link::attribute(tag, "data-page").is_some();
                    if opens_chip {
                        chip = Some((i, String::new()));
                    }
                }
            }
            i = to;
            continue;
        }
        let run_len = rest.find('<').unwrap_or(rest.len());
        let run = rest.get(..run_len).unwrap_or_default();
        match chip.as_mut() {
            Some((_, label)) => units_of(run, |_, _, decoded, _| label.push_str(decoded)),
            None => {
                units_of(run, |from, to, decoded, units| {
                    walk.unit(i.saturating_add(from), i.saturating_add(to), decoded, units);
                })
            }
        }
        i = i.saturating_add(run_len);
    }
    // A chip left open runs to the end of the text.
    let unclosed = chip.take();
    if let Some((from, label)) = unclosed {
        let units = counted(&label).encode_utf16().count();
        walk.unit(from, html.len(), &label, units);
    }
    walk.end_run();
    let short = walk.at < end;
    if short || walk.cut || walk.covered != counted(text) {
        return None;
    }
    let quote = folded_quote(&walk.quote);
    if quote.is_empty() {
        return None;
    }
    Some(Marking { insertions: walk.insertions, quote })
}

/// The quote a thread keeps of `raw`: every run of whitespace and control characters one space, trimmed, the first
/// [`QUOTE_MAX_CHARS`] characters, trimmed at the end again. PostgreSQL refuses U+0000, and a refused insert closes the
/// room: no control character is left.
fn folded_quote(raw: &str) -> String {
    let mut folded = String::with_capacity(raw.len());
    let mut in_space = false;
    for c in raw.chars() {
        let space = c.is_whitespace() || c.is_control();
        if space {
            if !in_space {
                folded.push(' ');
            }
            in_space = true;
        } else {
            folded.push(c);
            in_space = false;
        }
    }
    let cut: String = folded.trim().chars().take(QUOTE_MAX_CHARS).collect();
    cut.trim_end().to_owned()
}

/// The edit that marks `comment`'s text in a document holding `current` (a whole state as a Yjs v1 update), its own
/// characters at most `limit` bytes. The same refusals as `header_update`: a state that does not decode, does not
/// apply, or is left waiting for updates.
pub(crate) fn mark_update(current: &[u8], comment: &TextComment, limit: usize) -> erris::Result<Marked> {
    // A fresh random client id: the edit is new content of its own. Byte offsets, as `header_update` uses.
    let scratch = Doc::with_options(Options { offset_kind: OffsetKind::Bytes, ..Options::default() });
    let state = Update::decode_v1(current).wrap_report(format_args!("the current state does not decode"))?;
    scratch.transact_mut().apply_update(state).wrap_report(format_args!("the current state does not apply"))?;
    let waiting = scratch.transact().has_missing_updates();
    if waiting {
        return Err(erris::report!("the current state is left waiting for updates it does not hold"));
    }
    // The root before any live transaction: `get_or_insert_*` takes its own transaction and deadlocks beside one.
    let blocks = scratch.get_or_insert_map(BLOCKS);
    let mut txn = scratch.transact_mut();

    let held = blocks.get(&txn, &comment.block);
    let Some(Out::YMap(block)) = held else {
        return Ok(Marked::Gone);
    };
    if is_deleted(&block, &txn) {
        return Ok(Marked::Gone);
    }
    let kind = match block.get(&txn, TYPE) {
        Some(Out::Any(Any::String(kind))) => kind.to_string(),
        _ => String::new(),
    };
    let found = match &comment.cell {
        None => {
            if NO_COMMENT.contains(&kind.as_str()) {
                return Ok(Marked::TextChanged);
            }
            block.get(&txn, HTML)
        }
        Some((row, col)) => {
            if kind != "table" {
                return Ok(Marked::TextChanged);
            }
            let row = live_entry(&block, &txn, ROWS, row);
            let column = live_entry(&block, &txn, COLS, col);
            let (Some(row), Some(_column)) = (row, column) else {
                return Ok(Marked::Gone);
            };
            // A cell the row holds no text for reads empty: nothing in it to comment on.
            match row.get(&txn, CELLS) {
                Some(Out::YMap(cells)) => cells.get(&txn, col),
                _ => None,
            }
        }
    };
    let Some(Out::YText(text)) = found else {
        return Ok(Marked::TextChanged);
    };
    let html = text.get_string(&txn);
    // `len` counts what `get_string` renders (in this document, bytes) plus one per embed: where the two disagree, a
    // byte offset into the string is no index into the text (`revert.rs`).
    let len = usize::try_from(text.len(&txn)).unwrap_or(usize::MAX);
    if len != html.len() {
        return Ok(Marked::TextChanged);
    }
    let marking = mark_text(&html, comment.start, comment.end, &comment.text, comment.thread);
    let Some(marking) = marking else {
        return Ok(Marked::TextChanged);
    };
    // Told before a character is written: any member can select a text of as many runs as an edit holds.
    let written: usize = marking.insertions.iter().map(|(_, inserted)| inserted.len()).sum();
    if written > limit {
        return Ok(Marked::TooLarge);
    }
    // One walk over the text, first to last: an insertion by its index walks the text from its start each time, and
    // thousands of runs in a long text would hold the page's edit lock for minutes.
    let mut delta: Vec<Delta<In>> = Vec::new();
    let mut from = 0usize;
    for (at, inserted) in marking.insertions {
        let kept = at.saturating_sub(from);
        if kept > 0 {
            let kept = u32::try_from(kept).wrap_report(format_args!("the offset {at} passes a text's offsets"))?;
            delta.push(Delta::Retain(kept, None));
        }
        delta.push(Delta::Inserted(In::from(inserted), None));
        from = at;
    }
    text.apply_delta(&mut txn, delta);
    Ok(Marked::Edit { update: txn.encode_update_v1(), quote: marking.quote })
}

/// Whether the block, row or column `map` is marked deleted.
fn is_deleted<T: ReadTxn>(map: &MapRef, txn: &T) -> bool {
    matches!(map.get(txn, DELETED), Some(Out::Any(Any::Bool(true))))
}

/// The entry `id` of the table's `rows` or `cols` map `key`, when the map, the entry and its standing are all there.
fn live_entry<T: ReadTxn>(table: &MapRef, txn: &T, key: &str, id: &str) -> Option<MapRef> {
    let Some(Out::YMap(entries)) = table.get(txn, key) else {
        return None;
    };
    let Some(Out::YMap(entry)) = entries.get(txn, id) else {
        return None;
    };
    (!is_deleted(&entry, txn)).then_some(entry)
}
