//! What a comment's text may be (D-035).

/// The longest comment, in characters.
pub const COMMENT_MAX_CHARS: usize = 10_000;

/// The comment as it is kept, or none for a text that is refused: every line break `\n`, every run of other control
/// characters but the tab one space, trimmed; refused when nothing is left or more than [`COMMENT_MAX_CHARS`]
/// characters are — never cut, for the end of what a member wrote would be lost without a word.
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
    if body.is_empty() || count > COMMENT_MAX_CHARS {
        return None;
    }
    Some(body.to_owned())
}

#[cfg(test)]
mod tests {
    use super::{COMMENT_MAX_CHARS, comment_body};
    use erris::be;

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
}
