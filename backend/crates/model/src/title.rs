//! The copy of a page's title the tree keeps (D-014). The title's truth is the root text `title` of the
//! page's document, co-edited and kept in history like any other text; the tree holds only a copy, and this
//! module says what that copy is.

/// The longest copy of a title the tree keeps, in characters.
pub const TITLE_MAX_CHARS: usize = 500;

/// The copy of a document's title the tree shows: every line break a space, trimmed, and cut to
/// [`TITLE_MAX_CHARS`] characters (characters, not bytes). The document keeps the whole title; only the copy
/// is cut, so nothing is lost.
pub fn title_copy(raw: &str) -> String {
    // A run of line-break characters is one break: it stands for one space. (A document typed in a browser
    // carries `\n`; a peer from elsewhere may carry `\r\n`.)
    let mut folded = String::with_capacity(raw.len());
    let mut pending_break = false;
    for c in raw.chars() {
        if c == '\n' || c == '\r' {
            pending_break = true;
            continue;
        }
        if pending_break {
            folded.push(' ');
            pending_break = false;
        }
        folded.push(c);
    }
    folded.trim().chars().take(TITLE_MAX_CHARS).collect()
}

#[cfg(test)]
mod tests {
    use super::{TITLE_MAX_CHARS, title_copy};
    use erris::be;

    /// The copy folds every line break to a space, trims, and counts characters, not bytes: `"a\nb"` becomes
    /// `"a b"`, `"  x  "` becomes `"x"`, and six hundred `ё` are cut to the five hundred the copy allows.
    ///
    /// Mutation this catches: the fold or the trim dropped — the tree shows a title with a break or padding
    /// in it; the cut counting bytes — 500 two-byte `ё` (1000 bytes) would be cut to 250 characters, or a
    /// 600-character title would keep all 600 because its byte length was not consulted.
    #[test]
    fn title_copy_folds_trims_and_cuts_by_character() -> std::result::Result<(), erris::Report> {
        be::eq!(title_copy("a\nb").as_str(), "a b", "a line break stands as one space")?;
        be::eq!(title_copy("a\r\nb\r").as_str(), "a b", "a break is a break, however it is spelled")?;
        be::eq!(title_copy("  x  ").as_str(), "x", "whitespace around is gone")?;
        be::eq!(title_copy("\n x \n").as_str(), "x", "and a break is whitespace to trim")?;
        let long = "\u{455}".repeat(600);
        let cut = title_copy(&long);
        be::eq!(cut.chars().count(), TITLE_MAX_CHARS, "the copy holds at most {TITLE_MAX_CHARS} characters")?;
        be::eq!(cut.as_str(), "\u{455}".repeat(TITLE_MAX_CHARS).as_str(), "and they are the first ones, whole")?;
        Ok(())
    }
}
