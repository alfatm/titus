//! What one block of a page says, as a reader sees it: the editor's own reading of the stored document,
//! ported from `frontend/src/lib/editor/model` (`sanitize.ts`, `caret-map.ts`, `page.ts`).
//!
//! A page's text lives only in its document — a history of Yjs updates — so the index reads that history the
//! same way the editor does: the `blocks` map, each block read through its type, hidden text left out. What
//! the editor shows, this says; what it hides, this never indexes.

use erris::prelude::*;
use yrs::updates::decoder::Decode;
use yrs::{Any, Doc, GetString, Map, Out, ReadTxn, Transact, Update};

/// The longest text of one block the index keeps, in characters.
pub const BODY_MAX_CHARS: usize = 20_000;

/// One block's text as the index keeps it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BlockText {
    /// The block's key in the page's `blocks` map: what the editor jumps to.
    pub id: String,
    /// The block's `pos` field, `""` when it holds none.
    pub pos: String,
    /// The plain text: see `blocks`.
    pub body: String,
}

/// The block types the editor knows — `BLOCK_TYPES` of `schema.ts`. A type outside these reads as a
/// paragraph, as the editor's `isRich` reads it.
const KNOWN_TYPES: [&str; 15] = [
    "p", "h1", "h2", "h3", "bullet", "number", "todo", "toggle", "quote", "callout", "code", "divider", "image",
    "file", "page",
];

/// The types whose kept `html` shows text to a reader: the rich types of `TEXT_TYPES` and `code`, whose
/// tagless HTML with `<br>` is text too, and `image`, whose kept `html` is its caption (D-026). `divider`
/// and `page` keep an `html` out of sight (D-011), and `file` shows its `name` before the caption its own
/// `html` holds.
const TEXT_TYPES: [&str; 12] =
    ["p", "h1", "h2", "h3", "bullet", "number", "todo", "toggle", "quote", "callout", "code", "image"];

/// The plain text of the editor's inline HTML: the editor's `htmlToText`, ported.
///
/// Tags drop out; `<br>` — and only a real `<br>`: the name, then whitespace, `/` or `>` — becomes a line
/// break. A tag runs to the first `>` outside quotes, so a `>` inside an attribute value does not end it, and
/// an unclosed tag runs to the end of the string. Entities decode within a text run only: an entity a tag
/// splits (`&am<b></b>p;`) is no entity, as the browser reads it.
pub fn html_to_text(html: &str) -> String {
    let mut out = String::with_capacity(html.len());
    let mut rest = html;
    while !rest.is_empty() {
        let opens_tag = rest.get(..1) == Some("<");
        if opens_tag {
            let end = tag_end(rest);
            let parts = rest.split_at_checked(end);
            let (tag, tail) = match parts {
                Some(pair) => pair,
                None => (rest, ""),
            };
            if is_break_tag(tag) {
                out.push('\n');
            }
            rest = tail;
        } else {
            let bytes = rest.as_bytes();
            let mut run = 0;
            while run < bytes.len() && bytes.get(run) != Some(&b'<') {
                run = run.saturating_add(1);
            }
            let parts = rest.split_at_checked(run);
            let (text, tail) = match parts {
                Some(pair) => pair,
                None => (rest, ""),
            };
            decode_entities(text, &mut out);
            rest = tail;
        }
    }
    out
}

/// The index after the tag that opens at the start of `tagged`: quoted attribute values are skipped whole,
/// so a `>` inside an `href` does not end the tag; an unclosed tag runs to the end. The editor's `tagEnd`
/// (`caret-map.ts`), ported.
fn tag_end(tagged: &str) -> usize {
    let bytes = tagged.as_bytes();
    let mut quote: Option<u8> = None;
    let mut j = 1;
    while j < bytes.len() {
        let at = bytes.get(j).copied();
        let in_quote = quote.is_some();
        if in_quote {
            // Only the quote that opened this attribute value closes it: a `'` inside `"it's"` opens
            // nothing and switches nothing.
            let closes = quote.is_some_and(|opened| at == Some(opened));
            if closes {
                quote = None;
            }
        } else {
            let opens = at == Some(b'"') || at == Some(b'\'');
            let ends_tag = at == Some(b'>');
            if opens {
                quote = at;
            } else if ends_tag {
                return j.saturating_add(1);
            }
        }
        j = j.saturating_add(1);
    }
    tagged.len()
}

/// Whether `tag` is a `<br>`: the name `<br` compared ASCII-case-insensitively, then a fourth character
/// that ends the name — whitespace, `/` or `>`. `<brak` names no break.
fn is_break_tag(tag: &str) -> bool {
    let name = tag.get(..3);
    let named_br = name.is_some_and(|head| head.eq_ignore_ascii_case("<br"));
    if !named_br {
        return false;
    }
    let after_name = tag.get(3..).and_then(|tail| tail.chars().next());
    after_name.is_some_and(|c| c.is_whitespace() || c == '/' || c == '>')
}

/// `run` pushed onto `out` with its character references decoded — the editor's `decodeEntities`
/// (`sanitize.ts`), whose window the caret map reads in too.
fn decode_entities(run: &str, out: &mut String) {
    let bytes = run.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        let at_amp = bytes.get(i) == Some(&b'&');
        if !at_amp {
            let mut j = i;
            while bytes.get(j).is_some_and(|c| *c != b'&') {
                j = j.saturating_add(1);
            }
            let plain = run.get(i..j);
            if let Some(text) = plain {
                out.push_str(text);
            }
            i = j;
            continue;
        }
        let entity = entity_at(run, i);
        match entity {
            Some((decoded, consumed)) => {
                out.push_str(&decoded);
                i = i.saturating_add(consumed);
            }
            None => {
                out.push('&');
                i = i.saturating_add(1);
            }
        }
    }
}

/// The entity standing at `start` (the `&`) in `run`: its decoded text and the bytes it took, counting the
/// `&`. Nothing at all when no entity stands there: the reference forms are the editor's, and a maximal run
/// longer than one is no reference even where cutting it short would end on a `;` — as the editor's regex,
/// which cannot backtrack onto a `;` a longer run hides behind, reads it.
fn entity_at(run: &str, start: usize) -> Option<(String, usize)> {
    let after = run.get(start.saturating_add(1)..)?;
    let hex = after.starts_with("#x") || after.starts_with("#X");
    if hex {
        let digits = after.get(2..)?;
        return numeric(digits, 16, 29, 2, |c| c.is_ascii_hexdigit());
    }
    let decimal = after.starts_with('#');
    if decimal {
        let digits = after.get(1..)?;
        return numeric(digits, 10, 30, 1, |c| c.is_ascii_digit());
    }
    named(after)
}

/// A numeric reference over `digits` — `&#{prefix}` then the digits, then `;`: decoded to its code point,
/// or to U+FFFD when 0, a surrogate, past U+10FFFF or too large to be a number at all.
fn numeric(
    digits: &str,
    radix: u32,
    max_digits: usize,
    prefix: usize,
    wanted: impl Fn(u8) -> bool,
) -> Option<(String, usize)> {
    let len = maximal(digits.as_bytes(), wanted);
    let counted = (1..=max_digits).contains(&len);
    let closed = digits.get(len..).is_some_and(|tail| tail.starts_with(';'));
    if !counted || !closed {
        return None;
    }
    let body = digits.get(..len)?;
    // The editor's `fromCodePoint`: a value from 1 to U+10FFFF that is no surrogate, and U+FFFD for
    // everything else — 0 among them (`char::from_u32` alone would read 0 as NUL), and a number too
    // large to be one.
    let value = u32::from_str_radix(body, radix).ok();
    let scalar = value.filter(|v| (1..=0x10FFFF).contains(v) && !(0xD800..=0xDFFF).contains(v));
    let decoded = scalar.and_then(char::from_u32).unwrap_or('\u{fffd}');
    let consumed = 1usize.saturating_add(prefix).saturating_add(len).saturating_add(1);
    Some((decoded.to_string(), consumed))
}

/// A named reference at the start of `after`: the six the editor decodes; any other name is no entity and
/// stays verbatim, exactly as it stands.
fn named(after: &str) -> Option<(String, usize)> {
    let bytes = after.as_bytes();
    let opens = bytes.first().is_some_and(u8::is_ascii_alphabetic);
    if !opens {
        return None;
    }
    let len = maximal(bytes, |c| c.is_ascii_alphanumeric());
    let counted = (1..=31).contains(&len);
    let closed = after.get(len..).is_some_and(|tail| tail.starts_with(';'));
    if !counted || !closed {
        return None;
    }
    let name = after.get(..len)?;
    let decoded: &str = match name {
        "amp" => "&",
        "lt" => "<",
        "gt" => ">",
        "quot" => "\"",
        "apos" => "'",
        "nbsp" => "\u{a0}",
        _other => return None,
    };
    let consumed = 1usize.saturating_add(len).saturating_add(1);
    Some((decoded.to_owned(), consumed))
}

/// How many bytes at the start of `bytes` satisfy `wanted` — the whole maximal run, so a caller can see a
/// run longer than any bound for what it is.
fn maximal(bytes: &[u8], wanted: impl Fn(u8) -> bool) -> usize {
    let mut n = 0;
    while bytes.get(n).is_some_and(|c| wanted(*c)) {
        n = n.saturating_add(1);
    }
    n
}

/// The page's document: `updates` applied in order to an empty document.
///
/// This reads a page the way opening its room does, and refuses the same ways: an update that does not
/// decode or does not apply fails the whole read, and so does a document left waiting for updates the
/// journal does not hold — half a page is never an answer.
pub fn document(updates: &[Vec<u8>]) -> erris::Result<Doc> {
    let doc = Doc::new();
    let mut txn = doc.transact_mut();
    for (number, update) in updates.iter().enumerate() {
        let decoded = Update::decode_v1(update).wrap_report(format_args!("stored update #{number} does not decode"));
        let decoded = match decoded {
            Ok(decoded) => decoded,
            Err(report) => return Err(report),
        };
        let applied = txn.apply_update(decoded).wrap_report(format_args!("stored update #{number} does not apply"));
        let failed = applied.err();
        if let Some(report) = failed {
            return Err(report);
        }
    }
    let pending = txn.has_missing_updates();
    if pending {
        return Err(erris::report!(
            "the stored updates leave the document waiting for updates the journal does not hold"
        ));
    }
    drop(txn);
    Ok(doc)
}

/// The text of every block a reader sees, sorted by `(pos, id)` — the page's own order.
///
/// A block is what the editor's `view` shows: the plain text of its `html` for the types that show text —
/// an `image`'s `html` is its caption (D-026) —, a `file`'s `name` and then its caption, nothing for a
/// deleted block or a type that hides its text. Control characters read as spaces (a `<br>`'s line break
/// among them), the result is trimmed, and a block longer than [`BODY_MAX_CHARS`] keeps its first that many
/// characters; what is left empty is no text at all.
pub fn blocks(doc: &Doc) -> Vec<BlockText> {
    // The root is taken before the transaction opens: `get_or_insert_map` takes a write transaction of its
    // own and would deadlock beside a live one.
    let root = doc.get_or_insert_map("blocks");
    let txn = doc.transact();
    let mut found: Vec<BlockText> = Vec::new();
    for (key, value) in root.iter(&txn) {
        let Out::YMap(map) = value else {
            continue;
        };
        let deleted = map.get(&txn, "deleted");
        let marked = matches!(deleted, Some(Out::Any(Any::Bool(true))));
        if marked {
            continue;
        }
        let kind = match map.get(&txn, "type") {
            Some(Out::Any(Any::String(name))) if KNOWN_TYPES.contains(&name.as_ref()) => name.to_string(),
            _other => "p".to_owned(),
        };
        let shows_html = TEXT_TYPES.contains(&kind.as_str());
        let shows_name = kind == "file";
        // `divider` and `page`: their kept `html` is text out of sight (D-011).
        if !shows_html && !shows_name {
            continue;
        }
        let raw = if shows_name {
            // The card shows its name, then the caption (D-026); either alone when the other is empty.
            let name = match map.get(&txn, "name") {
                Some(Out::Any(Any::String(name))) => name.to_string(),
                _other => String::new(),
            };
            let caption = match map.get(&txn, "html") {
                Some(Out::YText(text)) => html_to_text(text.get_string(&txn).as_str()),
                _other => String::new(),
            };
            if name.is_empty() {
                caption
            } else if caption.is_empty() {
                name
            } else {
                format!("{name} {caption}")
            }
        } else {
            // A text block's, and an image's caption (D-026): read from the same kept `html`.
            let html = match map.get(&txn, "html") {
                Some(Out::YText(text)) => text,
                _other => continue,
            };
            html_to_text(html.get_string(&txn).as_str())
        };
        let cleaned: String = raw.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
        let trimmed = cleaned.trim();
        let body: String = trimmed.chars().take(BODY_MAX_CHARS).collect();
        if body.is_empty() {
            continue;
        }
        let pos = match map.get(&txn, "pos") {
            Some(Out::Any(Any::String(pos))) => pos.to_string(),
            _other => String::new(),
        };
        found.push(BlockText { id: key.to_string(), pos, body });
    }
    found.sort_by(|a, b| (&a.pos, &a.id).cmp(&(&b.pos, &b.id)));
    found
}
