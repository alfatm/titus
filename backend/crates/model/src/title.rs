//! The copy of a page's title the tree keeps (D-014). The title's truth is the root text `title` of the
//! page's document, co-edited and kept in history like any other text; the tree holds only a copy, and this
//! module says what that copy is.

/// The longest copy of a title the tree keeps, in characters.
pub const TITLE_MAX_CHARS: usize = 500;

/// The copy of a document's title the tree shows: every run of control characters (a line break, a tab, a
/// NUL) one space, trimmed, cut to [`TITLE_MAX_CHARS`] characters (characters, not bytes) and trimmed again
/// after the cut. The document keeps the whole title; only the copy is cut, so nothing is lost. A NUL must
/// not reach the tree: PostgreSQL `text` refuses it, and the edit carrying it could never be stored.
pub fn title_copy(raw: &str) -> String {
    // A run of control characters is one break: it stands for one space. (A document typed in a browser
    // carries `\n`; a peer from elsewhere may carry `\r\n`, a tab or a NUL.)
    let mut folded = String::with_capacity(raw.len());
    let mut pending_break = false;
    for c in raw.chars() {
        if c.is_control() {
            pending_break = true;
            continue;
        }
        if pending_break {
            folded.push(' ');
            pending_break = false;
        }
        folded.push(c);
    }
    let cut: String = folded.trim().chars().take(TITLE_MAX_CHARS).collect();
    cut.trim_end().to_owned()
}

#[cfg(test)]
mod tests {
    use super::{TITLE_MAX_CHARS, title_copy};
    use erris::be;

    /// The copy folds every run of control characters to a space, trims, and counts characters, not bytes:
    /// `"a\nb"` becomes `"a b"`, `"a\0b"` becomes `"a b"`, `"  x  "` becomes `"x"`, six hundred `ё` are cut to
    /// the five hundred the copy allows, and a cut that ends on a space is trimmed again.
    ///
    /// Mutation this catches: the fold reading line breaks only — a NUL reaches the tree and PostgreSQL
    /// refuses the edit carrying it; the fold or the trim dropped — the tree shows a title with a break or
    /// padding in it; the cut counting bytes — 600 two-byte `ё` would be cut to 250 characters; the trim
    /// after the cut dropped — a copy ends in a space.
    #[test]
    fn title_copy_folds_trims_and_cuts_by_character() -> std::result::Result<(), erris::Report> {
        be::eq!(title_copy("a\nb").as_str(), "a b", "a line break stands as one space")?;
        be::eq!(title_copy("a\r\nb\r").as_str(), "a b", "a break is a break, however it is spelled")?;
        be::eq!(title_copy("a\0b\tc").as_str(), "a b c", "a NUL and a tab are breaks too")?;
        be::eq!(title_copy("  x  ").as_str(), "x", "whitespace around is gone")?;
        be::eq!(title_copy("\n x \n").as_str(), "x", "and a break is whitespace to trim")?;
        be::eq!(title_copy("").as_str(), "", "an empty title is an empty copy")?;
        let long = "ё".repeat(600);
        let cut = title_copy(&long);
        be::eq!(cut.chars().count(), TITLE_MAX_CHARS, "the copy holds at most {TITLE_MAX_CHARS} characters")?;
        be::eq!(cut.as_str(), "ё".repeat(TITLE_MAX_CHARS).as_str(), "and they are the first ones, whole")?;
        let spaced = format!("{} tail", "x".repeat(TITLE_MAX_CHARS - 1));
        be::eq!(title_copy(&spaced), "x".repeat(TITLE_MAX_CHARS - 1), "a cut ending on a space is trimmed")?;
        Ok(())
    }
}
