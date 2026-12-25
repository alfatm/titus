//! How the editor's inline HTML reads: its character references, its line breaks and the marks of comments, ported
//! from the editor's own reading (`sanitize.ts`, `caret-map.ts`, `comment-marks.ts`).

use crate::id::ThreadId;
use crate::link;
use std::collections::HashSet;
use uuid::Uuid;

/// The threads whose marks stand in the stored inline HTML `html` (D-035), each once, in reading order. A mark is a
/// `span` start tag whose `data-comment` is a thread's id as the server writes it: lower case, with hyphens.
///
/// One pass over the string: a text of a megabyte, sent by anyone who may move blocks, holds thousands of tags, and
/// each is read once.
#[must_use]
pub fn marks_of(html: &str) -> Vec<ThreadId> {
    let mut marks = Vec::new();
    if !html.contains("data-comment") {
        return marks;
    }
    let mut seen: HashSet<ThreadId> = HashSet::new();
    let mut rest = html;
    while let Some(open) = rest.find('<') {
        let tagged = rest.get(open..).unwrap_or_default();
        // At least the `<` itself: the walk always moves on.
        let end = link::tag_end(tagged);
        let tag = tagged.get(..end).unwrap_or(tagged);
        let thread = mark_of(tag);
        if let Some(thread) = thread {
            let fresh = seen.insert(thread);
            if fresh {
                marks.push(thread);
            }
        }
        rest = tagged.get(end..).unwrap_or_default();
    }
    marks
}

/// The thread the start tag `tag` marks: a `span` (its name ASCII-case-insensitive, then whitespace, `/` or `>`) whose
/// `data-comment` reads back to the same string as a thread's id. `None` for every other tag and value, as the editor's
/// `markOf` reads them.
fn mark_of(tag: &str) -> Option<ThreadId> {
    let named = tag.get(..5).is_some_and(|head| head.eq_ignore_ascii_case("<span"));
    let after_name = tag.get(5..).and_then(|tail| tail.chars().next());
    let span = named && after_name.is_some_and(|c| c.is_whitespace() || c == '/' || c == '>');
    if !span {
        return None;
    }
    let value = link::attribute(tag, "data-comment")?;
    let id = Uuid::try_parse(value).ok()?;
    let as_written = id.to_string() == value;
    as_written.then_some(ThreadId(id))
}

/// Whether `tag` is a `<br>`: the name `<br` compared ASCII-case-insensitively, then a fourth character
/// that ends the name — whitespace, `/` or `>`. `<brak` names no break.
pub fn is_break_tag(tag: &str) -> bool {
    let name = tag.get(..3);
    let named_br = name.is_some_and(|head| head.eq_ignore_ascii_case("<br"));
    if !named_br {
        return false;
    }
    let after_name = tag.get(3..).and_then(|tail| tail.chars().next());
    after_name.is_some_and(|c| c.is_whitespace() || c == '/' || c == '>')
}

/// The entity standing at `start` (the `&`) in `run`: its decoded text and the bytes it took, counting the
/// `&`. Nothing at all when no entity stands there: the reference forms are the editor's, and a maximal run
/// longer than one is no reference even where cutting it short would end on a `;` — as the editor's regex,
/// which cannot backtrack onto a `;` a longer run hides behind, reads it.
pub fn entity_at(run: &str, start: usize) -> Option<(String, usize)> {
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

#[cfg(test)]
mod tests {
    use super::marks_of;
    use crate::id::ThreadId;
    use erris::be;
    use erris::prelude::*;

    /// `[x]` of thread `thread`: the mark the server writes around the words `x`.
    fn marked(thread: ThreadId, inner: &str) -> String {
        format!("<span data-comment=\"{thread}\">{inner}</span>")
    }

    /// Two marks of `U` around one of `V`, nested and side by side, name `U` then `V`, each once; what the editor calls
    /// no mark names nothing: an upper-case id, a value that is no id, the words in the text, the words inside another
    /// attribute's value, a tag whose name only starts with `span`; an unclosed tag ends the walk without a panic.
    ///
    /// Mutation this catches: text or another attribute's value read as the attribute; a value the editor calls no
    /// thread taken for one; a thread named twice; the name's end not checked.
    #[test]
    fn marks_of_names_each_thread_once() -> erris::Result<()> {
        let u = ThreadId::generate();
        let v = ThreadId::generate();
        let nested = marked(u, &format!("a{}b", marked(v, "c")));
        let html = format!("<b>{nested}</b> and {}", marked(u, "<i>d</i>"));
        be::eq!(marks_of(&html), vec![u, v], "nested and side by side: each thread once, in reading order")?;

        let upper = format!("<span data-comment=\"{}\">a</span>", u.to_string().to_uppercase());
        let words = format!("data-comment=\"{u}\" &lt;span data-comment=\"{u}\"&gt;");
        let inside = format!("<span title='x data-comment=\"{u}\"'>a</span>");
        let longer = format!("<spanner data-comment=\"{u}\">a</spanner>");
        let not_an_id = "<span data-comment=\"x\">a</span>".to_owned();
        let unclosed = format!("a<span data-comment=\"{u}");
        for html in [upper, words, inside, longer, not_an_id, unclosed] {
            be::sure!(marks_of(&html).is_empty(), "`{html}` names no thread")?;
        }
        let spaced = format!("<SPAN\tclass=\"x\" data-comment=\"{u}\">a</SPAN>");
        be::eq!(marks_of(&spaced), vec![u], "the tag's name in any case, then whitespace")?;
        Ok(())
    }
}
