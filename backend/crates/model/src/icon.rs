//! The copy of a page's icon the tree keeps (D-021). The icon's truth is the key `icon` of the root map
//! `page` of the page's document, co-edited and kept in history like the title; the tree holds only a copy,
//! and this module says what that copy is.

/// The longest copy of an icon the tree keeps, in bytes: a short mark (an emoji, a flag, a named icon with
/// its colour).
pub const ICON_MAX_BYTES: usize = 64;

/// The copy of a document's icon the tree shows: the icon trimmed; none when that is empty, longer than
/// [`ICON_MAX_BYTES`] bytes, or holds a control character. The document keeps whatever it holds; only the
/// tree goes without, so nothing is lost. A NUL must not reach the tree: PostgreSQL `text` refuses it, and
/// the edit carrying it could never be stored.
pub fn icon_copy(raw: &str) -> Option<String> {
    // Trimmed as the editor trims (JavaScript's `trim`): it strips the byte-order mark and keeps U+0085,
    // which is a control character and refuses the copy; Rust's own `trim` does the opposite on both.
    let icon = raw.trim_matches(|c: char| (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}');
    let unfit = icon.is_empty() || icon.len() > ICON_MAX_BYTES || icon.chars().any(char::is_control);
    if unfit {
        return None;
    }
    Some(icon.to_owned())
}

#[cfg(test)]
mod tests {
    use super::{ICON_MAX_BYTES, icon_copy};
    use erris::be;

    /// The copy trims, counts bytes and refuses what the tree cannot show: `" 🌿 "` becomes `"🌿"`, an empty
    /// or whitespace-only mark is none, sixteen crabs (64 bytes) stand and seventeen (68) do not, and a mark
    /// holding a NUL or a line break is none.
    ///
    /// Mutation this catches: counting characters instead of bytes — seventeen crabs are seventeen
    /// characters and would stand; the limit off by one or left at 32 — a mark the tree promised to keep
    /// loses it, or one it cannot show reaches the row; the trim dropped — the tree shows padding around the
    /// mark; Rust's `trim` used as it stands — a byte-order mark shows as an invisible mark and `🌿` plus
    /// U+0085 stands where the editor refuses it; a NUL reaching the tree — PostgreSQL refuses the edit carrying it.
    #[test]
    fn icon_copy_trims_and_refuses_what_the_tree_cannot_show() -> std::result::Result<(), erris::Report> {
        be::eq!(icon_copy(" 🌿 ").as_deref(), Some("🌿"), "whitespace around is gone")?;
        be::sure!(icon_copy("").is_none(), "an empty mark is none")?;
        be::sure!(icon_copy("   ").is_none(), "a mark of nothing is no mark")?;
        let crabs = "🦀".repeat(ICON_MAX_BYTES / 4);
        be::eq!(crabs.len(), ICON_MAX_BYTES, "sixteen crabs are the sixty-four bytes the copy allows")?;
        be::eq!(icon_copy(&crabs).as_deref(), Some(crabs.as_str()), "and they stand, by byte count")?;
        let over = format!("{crabs}🦀");
        be::sure!(icon_copy(&over).is_none(), "seventeen crabs are 68 bytes, more than the copy keeps")?;
        be::sure!(icon_copy("a\0b").is_none(), "a NUL must not reach the tree")?;
        be::sure!(icon_copy("a\nb").is_none(), "nor does any other control character")?;
        be::sure!(icon_copy("\u{feff}").is_none(), "a byte-order mark alone is blank, as the editor trims it")?;
        be::sure!(icon_copy("🌿\u{85}").is_none(), "a trailing U+0085 is a control character the editor refuses")?;
        Ok(())
    }
}
