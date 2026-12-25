//! A page's tags (D-047): words the page wears, kept in its own document. A tag is one key of the root map `page`,
//! [`KEY_PREFIX`] and the tag's [`key`], holding its name as a string: one key a tag, so two members tagging at once
//! both keep theirs. This module says what a name and a key are; the editor holds the same rules (offidia's
//! `tagClean` and `tagKey`), so a name cleans alike on both sides.

/// The most characters a tag's name holds.
pub const TAG_MAX_CHARS: usize = 60;
/// The most tags a page wears.
pub const TAGS_PER_PAGE: usize = 50;
/// What the key of a tag in the page's map starts with: `tag:projects/titus` holds `Projects/Titus`.
pub const KEY_PREFIX: &str = "tag:";

/// A blank as the editor's `\s` reads one: Unicode white space and the byte-order mark.
fn is_blank(c: char) -> bool {
    c.is_whitespace() || c == '\u{feff}'
}

/// The name a tag wears: control characters (Unicode `Cc`) and runs of blanks become one space, the result trimmed;
/// leading `#`s, `/`s and blanks go; at most [`TAG_MAX_CHARS`] characters are kept; `/` splits levels, and
/// the blanks around each level and the empty levels go. Empty: no tag. A clean name cleans to itself.
pub fn clean(name: &str) -> String {
    let mut spaced = String::with_capacity(name.len());
    let mut blank_run = false;
    for c in name.chars() {
        let blank = c.is_control() || is_blank(c);
        if blank {
            if !blank_run {
                spaced.push(' ');
            }
            blank_run = true;
        } else {
            spaced.push(c);
            blank_run = false;
        }
    }
    let unhashed = spaced.trim_start_matches(|c| matches!(c, '#' | '/') || is_blank(c));
    let cut: String = unhashed.chars().take(TAG_MAX_CHARS).collect();
    let levels: Vec<&str> =
        cut.split('/').map(|level| level.trim_matches(is_blank)).filter(|level| !level.is_empty()).collect();
    levels.join("/")
}

/// The tag's key: its [`clean`] name in lower case by the full Unicode mapping, so two names differing only in case are
/// one tag. Empty: no tag.
pub fn key(name: &str) -> String {
    clean(name).to_lowercase()
}

#[cfg(test)]
mod tests {
    use super::{TAG_MAX_CHARS, clean, key};
    use erris::be;

    /// A name is cleaned as offidia's `tagClean` cleans it.
    ///
    /// Mutation this catches: a control character kept (PostgreSQL refuses a NUL, and a line break would split the
    /// pill); runs of blanks not folded; the `#`s left on, or only one taken; the blanks after them kept; the levels
    /// not trimmed or empty ones kept; the cut counted in bytes, or made after the levels are joined (`a / b` cut at
    /// 60 would differ); the byte-order mark read as a letter.
    #[test]
    fn a_name_is_cleaned_as_offidia_cleans_it() -> std::result::Result<(), erris::Report> {
        be::eq!(clean("  Projects   Titus "), "Projects Titus", "runs of blanks fold, the ends trimmed")?;
        be::eq!(clean("a\u{0}b\nc\u{85}d"), "a b c d", "control characters become spaces")?;
        be::eq!(clean("##  done"), "done", "every leading # goes, and the blanks after them")?;
        be::eq!(clean("c#"), "c#", "a # inside the name stays")?;
        be::eq!(clean(" Projects / Titus //x/ "), "Projects/Titus/x", "levels trimmed, empty ones gone")?;
        be::eq!(clean("/ / "), "", "nothing but slashes is no tag")?;
        be::eq!(clean("#"), "", "a # alone is no tag")?;
        be::eq!(clean("\u{feff}tag\u{feff}"), "tag", "the byte-order mark is a blank, as the editor reads it")?;
        let long = "я".repeat(TAG_MAX_CHARS + 5);
        be::eq!(clean(&long).chars().count(), TAG_MAX_CHARS, "at most sixty characters, counted as characters")?;
        let levels = format!("{}/ b", "a".repeat(TAG_MAX_CHARS - 2));
        be::eq!(clean(&levels), "a".repeat(TAG_MAX_CHARS - 2), "the cut comes before the levels, as offidia's does")?;
        Ok(())
    }

    /// A clean name cleans to itself, so a name stored is found under the key it was stored by.
    ///
    /// Mutation this catches: one run of `#`s taken and a second left behind a blank or a slash, which the next cleaning
    /// takes.
    #[test]
    fn a_clean_name_cleans_to_itself() -> std::result::Result<(), erris::Report> {
        for name in ["# #a", "#/#a", "/ # / a # / #b", "#\u{feff}#a"] {
            let once = clean(name);
            be::ne!(once.chars().next(), Some('#'), "no leading # is left")?;
            be::eq!(clean(&once), once, "the second cleaning changes nothing")?;
        }
        Ok(())
    }

    /// The key is the clean name in lower case by the full mapping.
    ///
    /// Mutation this catches: the key not cleaned (`#Tag` and `tag` two tags); ASCII-only lowering (`ПРОЕКТ` and
    /// `проект` two tags); a simple one-to-one mapping (`İ` lowers to two characters).
    #[test]
    fn the_key_is_the_clean_name_in_lower_case() -> std::result::Result<(), erris::Report> {
        be::eq!(key(" #Projects/ Titus"), "projects/titus", "cleaned, then lowered")?;
        be::eq!(key("ПРОЕКТ"), "проект", "any language")?;
        be::eq!(key("İ"), "i\u{307}", "by the full mapping")?;
        be::eq!(key("  "), "", "a blank name has no key")?;
        Ok(())
    }
}
