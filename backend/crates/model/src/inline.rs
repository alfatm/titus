//! How the editor's inline HTML reads: its character references and its line breaks, ported from the editor's own
//! reading (`sanitize.ts`, `caret-map.ts`).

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
