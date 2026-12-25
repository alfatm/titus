//! How the editor's inline HTML reads: its character references, its line breaks, the marks of comments and the members
//! its chips name, ported from the editor's own reading (`sanitize.ts`, `caret-map.ts`, `comment-marks.ts`).

use crate::id::{ThreadId, UserId};
use crate::link;
use std::borrow::Cow;
use std::collections::HashSet;
use uuid::Uuid;

/// The threads whose marks stand in the stored inline HTML `html` (D-035), each once, in reading order. A mark is a
/// `span` start tag whose `data-comment` is a thread's id as the server writes it: lower case, with hyphens. The tag is
/// read as the browser reads it ([`link::attribute`]): a value in single quotes or none, an upper-case name, a `/`
/// before it, a tag the text ends inside after the value's closing quote.
///
/// One pass over the string: a text of a megabyte, sent by anyone who may move blocks, holds thousands of tags, and
/// each is read once.
#[must_use]
pub fn marks_of(html: &str) -> Vec<ThreadId> {
    span_ids(html, MARK).into_iter().map(ThreadId).collect()
}

/// The members `html` names, each once, in the order they first stand: a `<span>` tag whose `data-person` is a member's
/// id as the editor stores it, lower case with its hyphens. Any other value names nobody.
///
/// The same one pass as [`marks_of`], and the same strictness as a mark's id.
#[must_use]
pub fn people_of(html: &str) -> Vec<UserId> {
    span_ids(html, PERSON).into_iter().map(UserId).collect()
}

/// The attribute of a comment's mark.
const MARK: &str = "data-comment";

/// The attribute of a member's chip.
const PERSON: &str = "data-person";

/// The ids `attribute` holds in the `span` start tags of `html`, each once, in reading order, read as [`span_id`] reads
/// one. Every tag is read once, so a text of a megabyte costs one pass.
fn span_ids(html: &str, attribute: &str) -> Vec<Uuid> {
    let mut ids = Vec::new();
    if !holds_name(html, attribute) {
        return ids;
    }
    let mut seen: HashSet<Uuid> = HashSet::new();
    let mut rest = html;
    while let Some(open) = rest.find('<') {
        let tagged = rest.get(open..).unwrap_or_default();
        // At least the `<` itself: the walk always moves on.
        let end = link::tag_end(tagged);
        let tag = tagged.get(..end).unwrap_or(tagged);
        let id = span_id(tag, attribute);
        if let Some(id) = id {
            let fresh = seen.insert(id);
            if fresh {
                ids.push(id);
            }
        }
        rest = tagged.get(end..).unwrap_or_default();
    }
    ids
}

/// The stored inline HTML `html` without the marks of comments (D-035), their text and everything inside kept: what it
/// would read had nobody commented on it. Borrowed when it holds none.
///
/// One pass with a stack of the open `span`s, as the editor's `filterMarks` reads them: each `</span>` closes its own,
/// so a colour's end tag is never taken for a mark's; a stray `</span>` stays, a mark never closed loses its start tag
/// alone, and no character a reader sees is dropped. A mark's tag that names a colour too leaves a span of that colour
/// alone, as the sanitiser parts the two. A tag the text ends inside goes when its id is whole, with its tail, which
/// nobody sees; cut inside the id it is no mark, as for [`marks_of`], and stays.
#[must_use]
pub fn strip_marks(html: &str) -> Cow<'_, str> {
    if !holds_name(html, MARK) {
        return Cow::Borrowed(html);
    }
    let mut out = String::with_capacity(html.len());
    let mut changed = false;
    // One entry per open `span`: whether its tags are left out.
    let mut open: Vec<bool> = Vec::new();
    let mut rest = html;
    while let Some(at) = rest.find('<') {
        out.push_str(rest.get(..at).unwrap_or_default());
        let tagged = rest.get(at..).unwrap_or_default();
        let end = link::tag_end(tagged);
        let tag = tagged.get(..end).unwrap_or(tagged);
        rest = tagged.get(end..).unwrap_or_default();
        if is_named(tag, "<span") {
            let marks = mark_of(tag).is_some();
            // Only a colour's name is written back in double quotes: a value a peer quoted otherwise, holding a `"`,
            // would open an attribute of its own.
            let colour =
                if marks { link::attribute(tag, "data-color").filter(|name| is_colour_name(name)) } else { None };
            open.push(marks && colour.is_none());
            if let Some(colour) = colour {
                out.push_str("<span data-color=\"");
                out.push_str(colour);
                out.push_str("\">");
            }
            if marks {
                changed = true;
                continue;
            }
        } else if is_named(tag, "</span") {
            let closes = open.pop();
            if closes == Some(true) {
                continue;
            }
        }
        out.push_str(tag);
    }
    out.push_str(rest);
    if changed { Cow::Owned(out) } else { Cow::Borrowed(html) }
}

/// Whether `html` holds the attribute name `name` (lower case) anywhere, in any case: the quick refusal before a walk.
fn holds_name(html: &str, name: &str) -> bool {
    html.as_bytes().windows(name.len()).any(|window| window.eq_ignore_ascii_case(name.as_bytes()))
}

/// Whether `value` can be a colour's name as the editor writes one (`red`, `blue_bg`): ASCII letters, digits, `_`, `-`.
fn is_colour_name(value: &str) -> bool {
    !value.is_empty() && value.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
}

/// Whether the tag `tag` opens with `name` (`<span`, `</span>`), compared ASCII-case-insensitively, then whitespace,
/// `/` or `>`: `<spanner` is no `span`.
fn is_named(tag: &str, name: &str) -> bool {
    let named = tag.get(..name.len()).is_some_and(|head| head.eq_ignore_ascii_case(name));
    let after_name = tag.get(name.len()..).and_then(|tail| tail.chars().next());
    named && after_name.is_some_and(|c| c.is_whitespace() || c == '/' || c == '>')
}

/// The thread the start tag `tag` marks, as [`span_id`] reads its `data-comment`, as the editor's `markOf` reads it.
fn mark_of(tag: &str) -> Option<ThreadId> {
    span_id(tag, MARK).map(ThreadId)
}

/// The id the start tag `tag` holds in `attribute`: a `span` (its name ASCII-case-insensitive, then whitespace, `/` or
/// `>`) whose `attribute` reads back to the same string as an id, lower case with hyphens. `None` for every other tag
/// and value.
fn span_id(tag: &str, attribute: &str) -> Option<Uuid> {
    if !is_named(tag, "<span") {
        return None;
    }
    let value = link::attribute(tag, attribute)?;
    let id = Uuid::try_parse(value).ok()?;
    let as_written = id.to_string() == value;
    as_written.then_some(id)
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
    use super::{marks_of, people_of, strip_marks};
    use crate::id::{ThreadId, UserId};
    use erris::be;
    use erris::prelude::*;
    use std::borrow::Cow;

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

    /// A mark a peer or an import wrote as the browser reads it, not as the server writes it, still names its thread,
    /// and goes from a copy's text: a single-quoted value, an unquoted one, an upper-case name, a `/` before the name.
    /// A colour sharing the tag is written back only when it is a colour's name.
    ///
    /// Mutation this catches: the double-quoted form alone read (a forged mark brings no thread and stands unlit in the
    /// target, or stays in a copy); a colour value written back as it was read (a `"` in it opens an attribute).
    #[test]
    fn a_mark_is_read_as_the_browser_reads_it() -> erris::Result<()> {
        let u = ThreadId::generate();
        let forms = [
            format!("<span data-comment='{u}'>a</span>"),
            format!("<span data-comment={u}>a</span>"),
            format!("<span DATA-COMMENT=\"{u}\">a</span>"),
            format!("<span/data-comment=\"{u}\">a</span>"),
            format!("<span class=x data-comment = '{u}' >a</span>"),
        ];
        for html in forms {
            be::eq!(marks_of(&html), vec![u], "`{html}` names its thread")?;
            be::eq!(strip_marks(&html).as_ref(), "a", "`{html}` goes from a copy")?;
        }
        let colour = format!("<span data-comment='{u}' data-color='red\" onclick=\"x'>a</span>");
        be::eq!(strip_marks(&colour).as_ref(), "a", "a colour that is no colour's name is not written back")?;
        let named = format!("<span data-comment='{u}' data-color=blue_bg>a</span>");
        be::eq!(strip_marks(&named).as_ref(), "<span data-color=\"blue_bg\">a</span>", "a colour's name is kept")?;
        Ok(())
    }

    /// `@Ann` as the editor stores the chip.
    fn chip(member: UserId) -> String {
        format!("<span data-person=\"{member}\">@Ann</span>")
    }

    /// One chip names its member; two name both, in the order they first stand; the same member twice is named once,
    /// a comment's mark beside them names nobody. What the editor stores as no chip names nobody: an upper-case id, a
    /// cut id, a tag the text ends inside, an `<a data-person>`, a `<spanner>`, the id inside another attribute's
    /// value, the words in the text.
    ///
    /// Mutation this catches: a member named twice; the order of first standing lost; a value that is no id as the
    /// editor writes it taken for one; a tag other than `span` read; another attribute's value read as the attribute;
    /// `data-comment` read for `data-person` (the shared scan given the wrong attribute).
    #[test]
    fn people_of_names_each_member_once() -> erris::Result<()> {
        let ann = UserId::generate();
        let ben = UserId::generate();
        let thread = ThreadId::generate();
        be::eq!(people_of(&format!("hi {}", chip(ann))), vec![ann], "one chip names its member")?;
        let both = format!("<b>{}</b>, {} and {}", chip(ben), marked(thread, &chip(ann)), chip(ben));
        be::eq!(people_of(&both), vec![ben, ann], "each member once, in the order they first stand")?;

        let upper = format!("<span data-person=\"{}\">@A</span>", ann.to_string().to_uppercase());
        let cut = format!("<span data-person=\"{}\">@A</span>", ann.to_string().get(..35).unwrap_or_default());
        let unclosed = format!("a<span data-person=\"{ann}");
        let anchor = format!("<a data-person=\"{ann}\">@A</a>");
        let longer = format!("<spanner data-person=\"{ann}\">@A</spanner>");
        let inside = format!("<span title='x data-person=\"{ann}\"'>@A</span>");
        let words = format!("data-person=\"{ann}\" &lt;span data-person=\"{ann}\"&gt;");
        let marked_only = marked(thread, "a");
        for html in [upper, cut, unclosed, anchor, longer, inside, words, marked_only] {
            be::sure!(people_of(&html).is_empty(), "`{html}` names nobody")?;
        }
        Ok(())
    }

    /// The editor's own cases (`comment-marks.test.ts`, `filterMarks`): a mark goes with its own end tag and nothing
    /// else, around and inside formatting and a colour span, nested in another mark, over a link whose `href` holds a
    /// `>`; a text without a mark comes back borrowed. A malformed text loses no character: an unclosed mark loses its
    /// start tag alone, a stray `</span>` stays; a tag the text ends inside goes once its id is whole, else stays. A
    /// tag that is a mark and a colour leaves the colour.
    ///
    /// Mutation this catches: the wrong `</span>` dropped (the colour's for the mark's); text lost on a malformed
    /// string; a `>` in an attribute read as the tag's end; a string without marks rebuilt; a colour dropped with the
    /// mark it shares a tag with.
    #[test]
    fn strip_marks_takes_the_marks_and_nothing_else() -> erris::Result<()> {
        let u = ThreadId::generate();
        let v = ThreadId::generate();
        let cases = [
            (format!("a{}d", marked(u, "b<b>c</b>")), "ab<b>c</b>d".to_owned()),
            (marked(u, "<span data-color=\"red\">x</span>y"), "<span data-color=\"red\">x</span>y".to_owned()),
            (
                format!("<span data-color=\"red\">a{}c</span>", marked(u, "b")),
                "<span data-color=\"red\">abc</span>".to_owned(),
            ),
            (format!("a{}e", marked(u, &format!("b{}d", marked(v, "c")))), "abcde".to_owned()),
            (marked(u, "<a href=\"https://x.y/?a>b\">l</a>"), "<a href=\"https://x.y/?a>b\">l</a>".to_owned()),
            (format!("<SPAN data-comment=\"{u}\">a</Span >b"), "ab".to_owned()),
            (format!("a<span data-comment=\"{u}\">b"), "ab".to_owned()),
            (format!("a</span>b{}d", marked(u, "c")), "a</span>bcd".to_owned()),
            (
                format!("{}</span>b<span data-comment=\"{u}", marked(u, "a")),
                format!("a</span>b<span data-comment=\"{u}"),
            ),
            (format!("a<span data-comment=\"{u}\" cut"), "a".to_owned()),
            (
                format!("a<span data-comment=\"{u}\" data-color=\"red\">x</span>y"),
                "a<span data-color=\"red\">x</span>y".to_owned(),
            ),
            (
                format!("a<span data-color=\"red\" data-comment=\"{u}\">x</span>y"),
                "a<span data-color=\"red\">x</span>y".to_owned(),
            ),
        ];
        for (html, want) in cases {
            let stripped = strip_marks(&html);
            be::eq!(stripped.as_ref(), want.as_str(), "`{html}`")?;
            be::sure!(matches!(stripped, Cow::Owned(_)), "`{html}` is rebuilt")?;
        }
        let plain = "a<b>b</b><span data-color=\"red\">c</span> data-comment=\"x\"";
        let stripped = strip_marks(plain);
        be::sure!(
            matches!(stripped, Cow::Borrowed(held) if held == plain),
            "a text without marks comes back borrowed"
        )?;
        let no_id = "<span data-comment=\"x\">a</span>";
        be::sure!(
            matches!(strip_marks(no_id), Cow::Borrowed(held) if held == no_id),
            "a value that is no id is no mark"
        )?;
        Ok(())
    }
}
