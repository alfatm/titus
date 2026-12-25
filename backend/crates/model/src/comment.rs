//! What a comment's text may be (D-035), and the members it names (D-036). A member is named by a mention,
//! `@[<uuid>]`: the text keeps the id, never the name, so a member who changes their name is shown by the new one.
//! A mention is text like any other towards the limit: its 39 characters count.

use crate::id::UserId;
use uuid::Uuid;

/// The longest comment, in characters.
pub const COMMENT_MAX_CHARS: usize = 10_000;

/// The length of a mention, in characters and in bytes alike: `@[`, the 36 of the uuid, `]`.
const MENTION_CHARS: usize = 39;

/// The comment as it is kept, or none for a text that is refused: every line break `\n`, every run of other control
/// characters but the tab one space, trimmed; refused when nothing that shows is left (see [`shows_nothing`]) or more
/// than [`COMMENT_MAX_CHARS`] characters are — never cut, for the end of what a member wrote would be lost without a
/// word. A mention counts its 39 characters.
#[must_use]
pub fn comment_body(raw: &str) -> Option<String> {
    let mut folded = String::with_capacity(raw.len());
    // A `\r` already stood for the break a `\n` right after it would repeat.
    let mut after_return = false;
    // A run of control characters is one space, however long.
    let mut in_run = false;
    for c in raw.chars() {
        let follows_return = after_return;
        after_return = c == '\r';
        if c == '\n' && follows_return {
            continue;
        }
        let kept = match c {
            '\r' | '\n' => Some('\n'),
            '\t' => Some('\t'),
            other if other.is_control() => None,
            other => Some(other),
        };
        match kept {
            Some(kept) => {
                folded.push(kept);
                in_run = false;
            }
            None => {
                if !in_run {
                    folded.push(' ');
                }
                in_run = true;
            }
        }
    }
    let body = folded.trim();
    let count = body.chars().count();
    if body.chars().all(shows_nothing) || count > COMMENT_MAX_CHARS {
        return None;
    }
    Some(body.to_owned())
}

/// A character that shows nothing on its own: whitespace, the zero-width space and joiners, the word joiner, the soft
/// hyphen and the byte-order mark. A comment of these alone reads as empty, and is as empty as one of nothing.
fn shows_nothing(c: char) -> bool {
    c.is_whitespace() || matches!(c, '\u{00ad}' | '\u{200b}'..='\u{200d}' | '\u{2060}' | '\u{feff}')
}

/// The members `body` names, each once, in the order they first stand: `@[<uuid>]`, the uuid in lower case with its
/// hyphens. Anything else is text. Whether a member has that id is not known here.
#[must_use]
pub fn mentions_of(body: &str) -> Vec<UserId> {
    let mut named: Vec<UserId> = Vec::new();
    for (at, _) in body.match_indices("@[") {
        let found = body.get(at..).and_then(mention_at);
        let Some(member) = found else {
            continue;
        };
        if !named.contains(&member) {
            named.push(member);
        }
    }
    named
}

/// The first `max` characters of `body`, a mention counted whole and never cut: one that does not fit ends the text
/// before it. The whole body when it fits.
#[must_use]
pub fn excerpt(body: &str, max: usize) -> String {
    let mut shown = String::new();
    let mut count = 0_usize;
    let mut rest = body;
    while let Some(next) = rest.chars().next() {
        let (chars, bytes) = match mention_at(rest) {
            Some(_) => (MENTION_CHARS, MENTION_CHARS),
            None => (1, next.len_utf8()),
        };
        count = count.saturating_add(chars);
        if count > max {
            break;
        }
        let Some((piece, after)) = rest.split_at_checked(bytes) else {
            break;
        };
        shown.push_str(piece);
        rest = after;
    }
    shown
}

/// The member a mention at the very start of `text` names; none when `text` does not start with one.
fn mention_at(text: &str) -> Option<UserId> {
    let inner = text.strip_prefix("@[")?;
    let (id, after) = inner.split_at_checked(36)?;
    after.strip_prefix(']')?;
    let exact = id.bytes().enumerate().all(|(at, byte)| {
        match at {
            8 | 13 | 18 | 23 => byte == b'-',
            _ => byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte),
        }
    });
    if !exact {
        return None;
    }
    Uuid::try_parse(id).ok().map(UserId)
}

#[cfg(test)]
mod tests {
    use super::{COMMENT_MAX_CHARS, comment_body, excerpt, mentions_of};
    use crate::id::UserId;
    use erris::be;
    use uuid::Uuid;

    /// Two fixed members, so that a test spells their mentions out.
    const ANN: &str = "0b5f6a1e-2c3d-4e5f-8a9b-0c1d2e3f4a5b";
    const BEN: &str = "9f8e7d6c-5b4a-4398-8776-655443322110";

    /// The member a fixed id names.
    fn id(text: &str) -> std::result::Result<UserId, erris::Report> {
        let parsed = be::ok!(Uuid::try_parse(text), "a fixed id parses")?;
        Ok(UserId(parsed))
    }

    /// One mention, two, the same one twice: each member once, in the order of their first mention. An upper-case
    /// uuid, one cut short, one with no closing bracket, one with no opening bracket: text, nobody named.
    ///
    /// Mutation this catches: the brackets not checked (`@ann` or a uuid with no `]` would name a member); repeats
    /// kept (a member named twice would be told twice); the case not checked (`Uuid::try_parse` alone takes upper
    /// case, and two spellings of one member would stand).
    #[test]
    fn a_mention_is_an_exact_token() -> std::result::Result<(), erris::Report> {
        let (ann, ben) = (id(ANN)?, id(BEN)?);
        be::eq!(mentions_of(&format!("hi @[{ANN}]!")), vec![ann], "one mention")?;
        be::eq!(mentions_of(&format!("@[{BEN}] and @[{ANN}]")), vec![ben, ann], "two, in their order")?;
        be::eq!(mentions_of(&format!("@[{ANN}] @[{BEN}] @[{ANN}]")), vec![ann, ben], "a repeat is named once")?;
        be::eq!(mentions_of(&format!("@[@[{ANN}]")), vec![ann], "a stray `@[` before one does not hide it")?;
        let upper = ANN.to_uppercase();
        be::eq!(mentions_of(&format!("@[{upper}]")), vec![], "upper case is text")?;
        let cut = ANN.get(..35).unwrap_or_default();
        be::eq!(mentions_of(&format!("@[{cut}]")), vec![], "a cut uuid is text")?;
        be::eq!(mentions_of(&format!("@[{ANN} and more")), vec![], "no closing bracket is text")?;
        be::eq!(mentions_of(&format!("@{ANN}]")), vec![], "no opening bracket is text")?;
        let simple = ANN.replace('-', "");
        be::eq!(mentions_of(&format!("@[{simple}xxxx]")), vec![], "hyphens in their place, or text")?;
        be::eq!(mentions_of("@[ё"), vec![], "a short tail after `@[` is text, and nothing panics")?;
        Ok(())
    }

    /// A body that fits is answered whole; plain text is cut at `max` characters, `ё` counting one; a mention over
    /// the edge is left out whole, the text ending before it; one that fits to the last character stays.
    ///
    /// Mutation this catches: bytes counted for characters (the `ё` text would end at half the length); a mention cut
    /// at the edge (half a token shown, which no reader can turn back into the member).
    #[test]
    fn an_excerpt_never_cuts_a_mention() -> std::result::Result<(), erris::Report> {
        be::eq!(excerpt("short", 10), "short", "a body that fits is whole")?;
        be::eq!(excerpt("abcdefgh", 5), "abcde", "plain text is cut at the limit")?;
        be::eq!(excerpt(&"ё".repeat(8), 5), "ё".repeat(5), "a character is one, whatever its bytes")?;
        let body = format!("hi @[{ANN}] there");
        be::eq!(excerpt(&body, 20), "hi ", "a mention over the edge is left out whole")?;
        be::eq!(excerpt(&body, 42), format!("hi @[{ANN}]"), "one that fits to its last character stays")?;
        be::eq!(excerpt(&body, 44), format!("hi @[{ANN}] t"), "and the text goes on after it")?;
        Ok(())
    }

    /// A body keeps its line breaks, each spelled `\n`, and its tabs; a run of other control characters is one
    /// space; the whole is trimmed; nothing left is refused, and so is a body of more than [`COMMENT_MAX_CHARS`]
    /// characters — refused, never cut, and counted in characters, not bytes.
    ///
    /// Mutation this catches: bytes counted for characters (10 000 two-byte `ё` would be refused); a NUL let
    /// through (PostgreSQL `text` refuses it, and the write would fail as the server's own error); a long body cut
    /// instead of refused (the end of what a member wrote lost without a word).
    #[test]
    fn a_body_folds_trims_and_is_never_cut() -> std::result::Result<(), erris::Report> {
        be::eq!(comment_body("a\r\nb\rc").as_deref(), Some("a\nb\nc"), "every break is spelled `\\n`")?;
        be::eq!(
            comment_body("a\0\u{7}b\tc").as_deref(),
            Some("a b\tc"),
            "a run of controls is one space; a tab stays"
        )?;
        be::eq!(comment_body("  x \n").as_deref(), Some("x"), "whitespace around is trimmed")?;
        be::eq!(comment_body(""), None, "an empty body is refused")?;
        be::eq!(comment_body(" \n\0 "), None, "and so is one with nothing but whitespace and controls")?;
        let longest = "ё".repeat(COMMENT_MAX_CHARS);
        be::eq!(comment_body(&longest).as_deref(), Some(longest.as_str()), "the longest body is kept whole")?;
        let longer = "ё".repeat(COMMENT_MAX_CHARS + 1);
        be::eq!(comment_body(&longer), None, "one character more is refused, not cut")?;
        Ok(())
    }

    /// A body of characters that show nothing (a no-break space, the zero-width space, joiners, the word joiner, the
    /// soft hyphen, the byte-order mark) is refused as an empty one is; one visible character among them keeps the
    /// body as it was written.
    ///
    /// Mutation this catches: only `trim`'s whitespace taken for empty (`\u{200b}` alone would be kept, a comment
    /// that shows as nothing); the invisible characters stripped from a body that has text (what was written changed).
    #[test]
    fn a_body_that_shows_nothing_is_refused() -> std::result::Result<(), erris::Report> {
        for blank in ["\u{200b}", " \u{feff}\u{200c} ", "\u{a0}\u{200d}\u{2060}", "\u{ad}\n\u{200b}"] {
            be::eq!(comment_body(blank), None, "{blank:?} shows nothing and is refused")?;
        }
        be::eq!(comment_body("\u{200b}x\u{feff}").as_deref(), Some("\u{200b}x\u{feff}"), "a letter among them stays")?;
        Ok(())
    }
}
