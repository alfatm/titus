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

/// A date in the text (D-044): a wall clock's words, the same for every reader, and the reminder it carries.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DateChip {
    /// `YYYY-MM-DD` or `YYYY-MM-DDTHH:MM`, exactly as the text holds it.
    pub date: String,
    /// Whom to remind and when (D-045); `None`: no reminder, or one whose attributes do not all hold.
    pub remind: Option<Remind>,
}

/// A date's reminder (D-045).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Remind {
    /// The moment to remind at, in milliseconds since the Unix epoch, on a whole minute.
    pub at_ms: i64,
    /// Whom to remind: 1 to [`REMIND_MAX_MEMBERS`], each once, in the order the text names them.
    pub members: Vec<UserId>,
}

/// The most members one date reminds.
pub const REMIND_MAX_MEMBERS: usize = 20;

/// The dates `html` holds, in reading order, each as often as it stands: a `<span>` start tag whose `data-date` is a
/// day, or a day and a time, that exists, years 1900 to 2199, written as the editor stores it. Any other value is no
/// date. The tag is read as the browser reads it ([`link::attribute`]), the values as strictly as the editor writes
/// them.
///
/// A reminder stands when its three attributes all hold: `data-remind` one of the values the date's form offers,
/// `data-at` a moment written `YYYY-MM-DDTHH:MMZ`, `data-for` 1 to [`REMIND_MAX_MEMBERS`] members' ids as the editor
/// writes them, one space between, each once. The moment must also be one some time zone gives for that date and
/// that lead (UTC−12 to UTC+14): a moment no member's clock could have computed reminds nobody. One that fails takes
/// the reminder away and leaves the date.
///
/// The same one pass as [`people_of`].
#[must_use]
pub fn dates_of(html: &str) -> Vec<DateChip> {
    let mut found = Vec::new();
    if !holds_name(html, DATE) {
        return found;
    }
    let mut rest = html;
    while let Some(open) = rest.find('<') {
        let tagged = rest.get(open..).unwrap_or_default();
        // At least the `<` itself: the walk always moves on.
        let end = link::tag_end(tagged);
        let tag = tagged.get(..end).unwrap_or(tagged);
        let chip = date_chip(tag);
        if let Some(chip) = chip {
            found.push(chip);
        }
        rest = tagged.get(end..).unwrap_or_default();
    }
    found
}

/// The attribute of a date.
const DATE: &str = "data-date";

/// The leads a date with a time offers, as stored, in minutes.
const LEADS_TIMED: [(&str, i64); 9] =
    [("0", 0), ("5m", 5), ("10m", 10), ("15m", 15), ("30m", 30), ("1h", 60), ("2h", 120), ("1d", 1440), ("2d", 2880)];

/// The leads a whole day offers, counted from [`DAY_REMIND_MINUTE`], in minutes.
const LEADS_DAY: [(&str, i64); 4] = [("0", 0), ("1d", 1440), ("2d", 2880), ("1w", 10_080)];

/// The minute of a whole day its reminder counts from: 09:00.
const DAY_REMIND_MINUTE: i64 = 9 * 60;

/// The earliest and the latest a clock stands from UTC, in minutes: UTC−12 and UTC+14.
const OFFSETS: std::ops::RangeInclusive<i64> = -12 * 60..=14 * 60;

const MINUTE_MS: i64 = 60_000;

/// The date the start tag `tag` holds, as [`dates_of`] reads one.
fn date_chip(tag: &str) -> Option<DateChip> {
    if !is_named(tag, "<span") {
        return None;
    }
    let date = link::attribute(tag, DATE)?;
    let wall = wall_minutes(date, 1900..=2199)?;
    let remind = remind_of(tag, wall);
    Some(DateChip { date: date.to_owned(), remind })
}

/// The reminder of the date tag `tag` whose wall clock is `wall`, as [`dates_of`] reads one.
fn remind_of(tag: &str, wall: Wall) -> Option<Remind> {
    let lead = link::attribute(tag, "data-remind")?;
    let at = link::attribute(tag, "data-at")?;
    let members = link::attribute(tag, "data-for")?;
    let (leads, from): (&[(&str, i64)], i64) = match wall.minute {
        Some(minute) => (&LEADS_TIMED, minute),
        None => (&LEADS_DAY, DAY_REMIND_MINUTE),
    };
    let lead = leads.iter().find(|(name, _)| *name == lead).map(|(_, minutes)| *minutes)?;
    let at = at.strip_suffix('Z').filter(|at| at.len() == 16)?;
    let at = wall_minutes(at, 1800..=2300)?;
    let at_minutes = at.days * 1440 + at.minute?;
    let due = wall.days * 1440 + from - lead;
    let offset = due - at_minutes;
    if !OFFSETS.contains(&offset) {
        return None;
    }
    let members = members_of(members)?;
    Some(Remind { at_ms: at_minutes * MINUTE_MS, members })
}

/// The members `value` names, as `data-for` holds them: 1 to [`REMIND_MAX_MEMBERS`] ids as the editor writes them,
/// lower case with hyphens, one space between, each once. Any other value names nobody at all.
fn members_of(value: &str) -> Option<Vec<UserId>> {
    let mut members: Vec<UserId> = Vec::new();
    for part in value.split(' ') {
        let id = Uuid::try_parse(part).ok()?;
        let as_written = id.to_string() == part;
        let again = members.contains(&UserId(id));
        if !as_written || again || members.len() == REMIND_MAX_MEMBERS {
            return None;
        }
        members.push(UserId(id));
    }
    Some(members)
}

/// A wall clock's day and minute.
#[derive(Debug, Clone, Copy)]
struct Wall {
    /// Days since 1970-01-01.
    days: i64,
    /// The minute of the day; `None`: the whole day.
    minute: Option<i64>,
}

/// Whether `value` is a wall clock as a date in the text writes one (`YYYY-MM-DD` or `YYYY-MM-DDTHH:MM`, a day that
/// exists), of any year four digits write: a database's date value is read so (D-052).
pub(crate) fn is_wall_clock(value: &str) -> bool {
    wall_minutes(value, 0..=9999).is_some()
}

/// `YYYY-MM-DD` or `YYYY-MM-DDTHH:MM` read as a day that exists, its year in `years`, and its minute; any other
/// string, a 30 February or a 24:00 among them, is none.
fn wall_minutes(value: &str, years: std::ops::RangeInclusive<i64>) -> Option<Wall> {
    let bytes = value.as_bytes();
    let timed = match bytes.len() {
        10 => false,
        16 => true,
        _other => return None,
    };
    let at = |i: usize| bytes.get(i).copied();
    let marks = at(4) == Some(b'-') && at(7) == Some(b'-');
    let time_marks = !timed || (at(10) == Some(b'T') && at(13) == Some(b':'));
    if !marks || !time_marks {
        return None;
    }
    let year = digits(value, 0, 4)?;
    let month = digits(value, 5, 2)?;
    let day = digits(value, 8, 2)?;
    if !years.contains(&year) || !(1..=12).contains(&month) || !(1..=days_in_month(year, month)).contains(&day) {
        return None;
    }
    let minute = if timed {
        let hour = digits(value, 11, 2)?;
        let minute = digits(value, 14, 2)?;
        let exists = (0..24).contains(&hour) && (0..60).contains(&minute);
        if !exists {
            return None;
        }
        Some(hour * 60 + minute)
    } else {
        None
    };
    Some(Wall { days: days_from_civil(year, month, day), minute })
}

/// The number written by the `len` ASCII digits at `from` in `value`; `None` when any of them is no digit.
fn digits(value: &str, from: usize, len: usize) -> Option<i64> {
    let part = value.get(from..from.checked_add(len)?)?;
    if !part.bytes().all(|c| c.is_ascii_digit()) {
        return None;
    }
    part.parse().ok()
}

/// How many days `month` of `year` has, in the Gregorian calendar.
fn days_in_month(year: i64, month: i64) -> i64 {
    match month {
        2 if is_leap(year) => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _other => 31,
    }
}

/// Whether `year` is a leap year: every fourth, but not every hundredth, but every four hundredth.
fn is_leap(year: i64) -> bool {
    (year % 4 == 0 && year % 100 != 0) || year % 400 == 0
}

/// The days from 1970-01-01 to the given day of the Gregorian calendar, negative before it: counted in eras of 400
/// years from 1 March of year 0, so that a leap day ends its year.
fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = year.div_euclid(400);
    let year_of_era = year - era * 400;
    let month_from_march = (month + 9) % 12;
    let day_of_year = (153 * month_from_march + 2) / 5 + day - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    era * 146_097 + day_of_era - 719_468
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
    use super::{DateChip, Remind, dates_of, marks_of, people_of, strip_marks};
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

    /// A date as the editor stores it, with the reminder attributes given.
    fn date(date: &str, remind: &str) -> String {
        format!("<span data-date=\"{date}\"{remind}>{}</span>", date.replace('T', " "))
    }

    /// Every date stands in reading order, as often as it stands, the text around it and a member's chip beside it
    /// read past; a day that exists is a date at month ends and leap days, a day that does not, or a value of another
    /// shape, is none.
    ///
    /// Mutation this catches: a leap year counted by fours alone (1900-02-29, 2100-02-29 taken) or not at all
    /// (2000-02-29, 2024-02-29 refused); a month's length off by one (04-31 taken, 12-31 refused); the year's bounds
    /// moved; 24:00 or a minute 60 taken; a date read twice dropped; a tag other than `span` read.
    #[test]
    fn dates_of_reads_every_date_that_exists() -> erris::Result<()> {
        let ann = UserId::generate();
        let html = format!(
            "a {} <b>{}</b> {} {}",
            date("2026-12-26", ""),
            date("2026-12-26T15:00", ""),
            chip(ann),
            date("2026-12-26", "")
        );
        let read: Vec<String> = dates_of(&html).into_iter().map(|chip| chip.date).collect();
        be::eq!(read, vec!["2026-12-26", "2026-12-26T15:00", "2026-12-26"], "every date, in reading order")?;

        let real = [
            "2000-02-29",
            "2024-02-29",
            "2026-12-31",
            "2026-04-30",
            "1900-01-01",
            "2199-12-31",
            "2026-12-31T23:59",
            "2026-01-01T00:00",
        ];
        for value in real {
            be::eq!(dates_of(&date(value, "")).len(), 1, "`{value}` is a date")?;
        }
        let none = [
            "1900-02-29",
            "2100-02-29",
            "2023-02-29",
            "2026-04-31",
            "2026-13-01",
            "2026-00-10",
            "2026-12-00",
            "1899-12-31",
            "2200-01-01",
            "2026-12-26T24:00",
            "2026-12-26T12:60",
            "2026-1-01",
            "2026-12-26 15:00",
            "2026-12-26T15:00Z",
            "2026-12-26T1500",
            "+026-12-26",
        ];
        for value in none {
            be::sure!(dates_of(&date(value, "")).is_empty(), "`{value}` is no date")?;
        }
        let elsewhere = [
            "<time data-date=\"2026-12-26\">x</time>".to_owned(),
            "<spanner data-date=\"2026-12-26\">x</spanner>".to_owned(),
            "data-date=\"2026-12-26\"".to_owned(),
            "<span title='data-date=\"2026-12-26\"'>x</span>".to_owned(),
            "a<span data-date=\"2026-12-26".to_owned(),
        ];
        for html in elsewhere {
            be::sure!(dates_of(&html).is_empty(), "`{html}` holds no date")?;
        }
        Ok(())
    }

    /// A reminder's moment is the UTC minute `data-at` names, read to the epoch across a leap day, a month's end and a
    /// year's; a whole day counts its lead from 09:00 of the member's clock; its members come in the order written.
    ///
    /// Mutation this catches: the epoch off by a day at a leap year or before 1970 (the era arithmetic); a whole day's
    /// lead counted from midnight (2000-02-29 refused as out of every zone); the members' order or a member lost.
    #[test]
    fn a_reminder_reads_its_moment_and_members() -> erris::Result<()> {
        let ann = UserId::generate();
        let ben = UserId::generate();
        let cases = [
            ("2026-12-26T15:00", "1h", "2026-12-26T11:00Z", 1_798_282_800_000_i64),
            ("2024-02-29T00:30", "1h", "2024-02-28T23:30Z", 1_709_163_000_000),
            ("2000-03-01", "1d", "2000-02-29T09:00Z", 951_814_800_000),
            ("2027-01-01T00:00", "2d", "2026-12-30T00:00Z", 1_798_588_800_000),
            ("1900-03-01T00:00", "0", "1900-03-01T00:00Z", -2_203_891_200_000),
        ];
        for (day, lead, at, at_ms) in cases {
            let html = date(day, &format!(" data-remind=\"{lead}\" data-at=\"{at}\" data-for=\"{ann} {ben}\""));
            let want = DateChip { date: day.to_owned(), remind: Some(Remind { at_ms, members: vec![ann, ben] }) };
            be::eq!(dates_of(&html), vec![want], "`{day}` {lead} before")?;
        }
        Ok(())
    }

    /// One reminder attribute missing or wrong takes the reminder away and leaves the date: a lead the date's form does
    /// not offer, a moment of another shape or no clock could give, members written otherwise, twice or past twenty.
    ///
    /// Mutation this catches: one list of leads for both forms; the zone bounds widened or dropped; a moment without
    /// its `Z` taken; an upper-case id, a doubled space, a repeated member or a twenty-first taken.
    #[test]
    fn a_wrong_reminder_leaves_the_date() -> erris::Result<()> {
        let ann = UserId::generate();
        let ben = UserId::generate();
        let many: Vec<String> = (0..21).map(|_| UserId::generate().to_string()).collect();
        let twenty = many.get(..20).unwrap_or_default().join(" ");
        let reminded = |day: &str, lead: &str, at: &str, members: &str| {
            date(day, &format!(" data-remind=\"{lead}\" data-at=\"{at}\" data-for=\"{members}\""))
        };
        let timed = "2026-12-26T15:00";
        let all = format!("{ann} {ben}");
        let wrong = [
            date(timed, &format!(" data-at=\"2026-12-26T14:00Z\" data-for=\"{ann}\"")),
            date(timed, &format!(" data-remind=\"1h\" data-for=\"{ann}\"")),
            date(timed, " data-remind=\"1h\" data-at=\"2026-12-26T14:00Z\""),
            reminded(timed, "1w", "2026-12-19T15:00Z", &all),
            reminded("2026-12-26", "5m", "2026-12-26T08:55Z", &all),
            reminded(timed, "3h", "2026-12-26T12:00Z", &all),
            reminded(timed, "1h", "2026-12-26T14:00", &all),
            reminded(timed, "1h", "2026-12-26 14:00Z", &all),
            reminded(timed, "1h", "2026-12-27T02:01Z", &all),
            reminded(timed, "1h", "2026-12-25T23:59Z", &all),
            reminded(timed, "1h", "2026-12-26T14:00Z", &ann.to_string().to_uppercase()),
            reminded(timed, "1h", "2026-12-26T14:00Z", &format!("{ann}  {ben}")),
            reminded(timed, "1h", "2026-12-26T14:00Z", &format!("{ann} {ben} {ann}")),
            reminded(timed, "1h", "2026-12-26T14:00Z", &many.join(" ")),
            reminded(timed, "1h", "2026-12-26T14:00Z", ""),
        ];
        for html in wrong {
            let read = dates_of(&html);
            let want = vec![DateChip { date: timed.to_owned(), remind: None }];
            let day = vec![DateChip { date: "2026-12-26".to_owned(), remind: None }];
            be::sure!(read == want || read == day, "`{html}` keeps its date and no reminder: {read:?}")?;
        }
        let edges = [
            reminded(timed, "1h", "2026-12-27T02:00Z", &twenty),
            reminded(timed, "1h", "2026-12-26T00:00Z", &ann.to_string()),
        ];
        for html in edges {
            let read = dates_of(&html);
            be::sure!(read.first().is_some_and(|chip| chip.remind.is_some()), "`{html}` reminds: UTC−12 and UTC+14")?;
        }
        Ok(())
    }
}
