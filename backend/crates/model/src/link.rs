//! The links a page's text holds, as the editor and the seed write them (D-034): a page mention `#p/<page>`, a block
//! mention `#p/<page>/b/<block>`, and this app's address of a page, `/p/<page>`, with `#<block>` for one of its
//! blocks, on any host — the server does not know the host it is reached at. Read from stored inline HTML, whose
//! start tags the editor's serializer writes with double-quoted attribute values. The address is the authority:
//! `data-page` and `data-block` are only kept by the sanitizer when they match it.

use std::ops::Range;
use uuid::Uuid;

/// The longest block id an address names, in bytes.
pub const BLOCK_ID_MAX: usize = 64;

/// What an address names in this workspace.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Target {
    /// `#p/<page>`: a page mention.
    Mention { page: Uuid },
    /// `#p/<page>/b/<block>`: a block mention.
    BlockMention { page: Uuid, block: String },
    /// `<origin>/p/<page>`, or `<origin>/p/<page>#<block>`: the page's address, as *Copy link to block* writes it.
    /// `origin` is `http://<host>` or `https://<host>` as written, or empty for a bare path.
    Url { origin: String, page: Uuid, block: Option<String> },
}

impl Target {
    /// The page named.
    pub fn page(&self) -> Uuid {
        match self {
            Target::Mention { page } | Target::BlockMention { page, .. } | Target::Url { page, .. } => *page,
        }
    }

    /// The block named, if any.
    pub fn block(&self) -> Option<&str> {
        match self {
            Target::Mention { .. } => None,
            Target::BlockMention { block, .. } => Some(block.as_str()),
            Target::Url { block, .. } => block.as_deref(),
        }
    }

    /// The address written back: `#p/<page>`, `#p/<page>/b/<block>`, `<origin>/p/<page>[#<block>]`, the page id as
    /// `Uuid`'s `Display` writes it (lower case, hyphens). [`target_of`] reads it back to the same target.
    pub fn href(&self) -> String {
        match self {
            Target::Mention { page } => format!("#p/{page}"),
            Target::BlockMention { page, block } => format!("#p/{page}/b/{block}"),
            Target::Url { origin, page, block: None } => format!("{origin}/p/{page}"),
            Target::Url { origin, page, block: Some(block) } => format!("{origin}/p/{page}#{block}"),
        }
    }
}

/// What `href` — an attribute value as stored, entities undecoded — names, or `None` for any other address.
pub fn target_of(href: &str) -> Option<Target> {
    let mention = href.strip_prefix("#p/");
    if let Some(rest) = mention {
        let split = rest.split_once("/b/");
        return match split {
            Some((page, block)) => {
                Some(Target::BlockMention { page: page_id(page)?, block: block_id(block)?.to_owned() })
            }
            None => Some(Target::Mention { page: page_id(rest)? }),
        };
    }
    let (origin, path) = split_origin(href)?;
    let rest = path.strip_prefix("/p/")?;
    let split = rest.split_once('#');
    let (page, block) = match split {
        Some((page, block)) => (page_id(page)?, Some(block_id(block)?.to_owned())),
        None => (page_id(rest)?, None),
    };
    Some(Target::Url { origin: origin.to_owned(), page, block })
}

/// `href` split into its origin and its path: `http://<host>` or `https://<host>` (scheme ASCII
/// case-insensitive, host non-empty and free of `?` and `#`) and the rest from the `/` after the host; an empty
/// origin and the whole of `href` when it names no scheme. `None` for a scheme with no `/` after its host, or a
/// bad host.
fn split_origin(href: &str) -> Option<(&str, &str)> {
    let scheme = ["http://", "https://"].into_iter().find(|scheme| {
        let head = href.get(..scheme.len());
        head.is_some_and(|head| head.eq_ignore_ascii_case(scheme))
    });
    let Some(scheme) = scheme else {
        return Some(("", href));
    };
    let after = href.get(scheme.len()..)?;
    let host_len = after.find('/')?;
    let host = after.get(..host_len)?;
    if host.is_empty() || host.contains(['?', '#']) {
        return None;
    }
    href.split_at_checked(scheme.len().checked_add(host_len)?)
}

/// A page id: exactly the 36 bytes of the hyphenated form, either case.
fn page_id(text: &str) -> Option<Uuid> {
    if text.len() != 36 {
        return None;
    }
    Uuid::try_parse(text).ok()
}

/// A block id, as [`is_block_id`] takes one.
fn block_id(text: &str) -> Option<&str> {
    is_block_id(text).then_some(text)
}

/// Whether `id` is a block id an address may name: 1 to [`BLOCK_ID_MAX`] bytes, each an ASCII letter, digit, `-`
/// or `_`.
pub fn is_block_id(id: &str) -> bool {
    let sized = (1..=BLOCK_ID_MAX).contains(&id.len());
    let plain = id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_');
    sized && plain
}

/// The byte range of every `<a …>` start tag in `html`, in order: `<a` (ASCII case-insensitive) followed by ASCII
/// whitespace or `>`, to the end [`tag_end`] finds (an unclosed tag runs to the end of `html`).
///
/// Every tag is skipped whole as the editor's reading skips it, so an `<a` inside another tag's quoted value is
/// no anchor.
pub fn anchors(html: &str) -> Vec<Range<usize>> {
    let mut found = Vec::new();
    let mut at = 0usize;
    while let Some(offset) = html.get(at..).and_then(|rest| rest.find('<')) {
        let start = at.saturating_add(offset);
        let Some(tagged) = html.get(start..) else {
            break;
        };
        let end = start.saturating_add(tag_end(tagged));
        let named_a = tagged.get(..2).is_some_and(|head| head.eq_ignore_ascii_case("<a"));
        let after_name = tagged.as_bytes().get(2).copied();
        let ends_name = after_name.is_some_and(|c| c.is_ascii_whitespace() || c == b'>');
        if named_a && ends_name {
            found.push(start..end);
        }
        at = end;
    }
    found
}

/// The value of the attribute `name` in the start tag `tag`, as stored between double quotes: `name` preceded by
/// ASCII whitespace and followed by `="`, the value up to the next `"`. `None` when the tag holds no such attribute
/// (`href` is not read out of `data-href`).
///
/// A name is looked for only outside quoted values, so text inside another attribute's value is never read as an
/// attribute.
pub fn attribute<'a>(tag: &'a str, name: &str) -> Option<&'a str> {
    tag.get(attribute_range(tag, name)?)
}

/// The byte range in `tag` of the value [`attribute`] reads: where a rewrite puts another.
pub fn attribute_range(tag: &str, name: &str) -> Option<Range<usize>> {
    let needle = format!("{name}=\"");
    let bytes = tag.as_bytes();
    let mut quote: Option<u8> = None;
    let mut j = 0usize;
    while j < bytes.len() {
        let at = bytes.get(j).copied();
        if let Some(opened) = quote {
            if at == Some(opened) {
                quote = None;
            }
        } else {
            let before = j.checked_sub(1).and_then(|k| bytes.get(k));
            let spaced = before.is_some_and(u8::is_ascii_whitespace);
            let rest = tag.get(j..);
            let named = rest.is_some_and(|rest| rest.starts_with(&needle));
            if spaced && named {
                let start = j.saturating_add(needle.len());
                let length = tag.get(start..)?.find('"')?;
                return Some(start..start.saturating_add(length));
            }
            if at == Some(b'"') || at == Some(b'\'') {
                quote = at;
            }
        }
        j = j.saturating_add(1);
    }
    None
}

/// The index after the tag that opens at the start of `tagged`: quoted attribute values are skipped whole,
/// so a `>` inside an `href` does not end the tag; an unclosed tag runs to the end. The editor's `tagEnd`
/// (`caret-map.ts`), ported.
pub fn tag_end(tagged: &str) -> usize {
    let bytes = tagged.as_bytes();
    let mut quote: Option<u8> = None;
    let mut j = 1;
    while j < bytes.len() {
        let at = bytes.get(j).copied();
        let in_quote = quote.is_some();
        if in_quote {
            // Only the quote that opened this attribute value closes it: a `'` inside `"it's"` opens
            // nothing and switches nothing.
            let closes = quote.is_some_and(|opened| at == Some(opened));
            if closes {
                quote = None;
            }
        } else {
            let opens = at == Some(b'"') || at == Some(b'\'');
            let ends_tag = at == Some(b'>');
            if opens {
                quote = at;
            } else if ends_tag {
                return j.saturating_add(1);
            }
        }
        j = j.saturating_add(1);
    }
    tagged.len()
}

#[cfg(test)]
mod tests {
    use super::{BLOCK_ID_MAX, Target, anchors, attribute, is_block_id, target_of};
    use erris::be;
    use erris::prelude::*;
    use uuid::Uuid;

    const PAGE: &str = "0c5e1a3e-6f1b-4c2d-9a7e-3b8f2d1c4e5a";
    const BLOCK: &str = "5d2c8b1a-7e4f-4a3b-8c9d-1e2f3a4b5c6d";

    fn page() -> erris::Result<Uuid> {
        Ok(Uuid::try_parse(PAGE)?)
    }

    /// Every form the editor and the seed write, each read to its target.
    fn forms() -> erris::Result<Vec<(String, Target)>> {
        let page = page()?;
        let block = BLOCK.to_owned();
        Ok(vec![
            (format!("#p/{PAGE}"), Target::Mention { page }),
            (format!("#p/{}", PAGE.to_uppercase()), Target::Mention { page }),
            (format!("#p/{PAGE}/b/{BLOCK}"), Target::BlockMention { page, block: block.clone() }),
            (format!("#p/{PAGE}/b/b-help028"), Target::BlockMention { page, block: "b-help028".to_owned() }),
            (format!("/p/{PAGE}"), Target::Url { origin: String::new(), page, block: None }),
            (format!("/p/{PAGE}#{BLOCK}"), Target::Url { origin: String::new(), page, block: Some(block.clone()) }),
            (
                format!("https://t.example/p/{PAGE}#{BLOCK}"),
                Target::Url { origin: "https://t.example".to_owned(), page, block: Some(block) },
            ),
            (format!("HTTP://h:5173/p/{PAGE}"), Target::Url { origin: "HTTP://h:5173".to_owned(), page, block: None }),
        ])
    }

    /// Each form the editor, *Copy link to block* and the seed write reads to its target.
    ///
    /// Mutation this catches: the block split lost (a block mention read as a mention of a page `<p>/b/<b>`); the
    /// origin dropped or required; the seed's block ids (`b-help028`) refused.
    #[test]
    fn target_of_reads_each_form() -> erris::Result<()> {
        for (href, wanted) in forms()? {
            be::eq!(target_of(&href), Some(wanted), "`{href}` names its target")?;
        }
        Ok(())
    }

    /// Anything that is not exactly one of the forms names nothing.
    ///
    /// Mutation this catches: a prefix match (`starts_with` where the whole must match); a length unchecked (a
    /// 65-byte block id, a 32-hex page id).
    #[test]
    fn target_of_refuses_anything_else() -> erris::Result<()> {
        let long = "b".repeat(BLOCK_ID_MAX + 1);
        let simple = PAGE.replace('-', "");
        let refused = [
            "#p/x".to_owned(),
            format!("#p/{PAGE}/b/"),
            format!("#p/{PAGE}/b/a b"),
            format!("#p/{PAGE}/b/{long}"),
            format!("/p/{PAGE}/"),
            format!("/p/{PAGE}?x=1"),
            format!("/p/{PAGE}#"),
            format!("/p/{simple}"),
            format!("/p/{{{PAGE}}}"),
            format!("ftp://h/p/{PAGE}"),
            format!("https:///p/{PAGE}"),
            format!("//h/p/{PAGE}"),
            format!("/x/p/{PAGE}"),
            format!("p/{PAGE}"),
            "https://h".to_owned(),
        ];
        for href in refused {
            be::none!(target_of(&href), "`{href}` names nothing")?;
        }
        let longest = "b".repeat(BLOCK_ID_MAX);
        be::some!(target_of(&format!("#p/{PAGE}/b/{longest}")), "a block id of {BLOCK_ID_MAX} bytes still counts")?;
        Ok(())
    }

    /// What `href` writes, `target_of` reads back to the same target; an upper-case page id writes back lower case.
    ///
    /// Mutation this catches: the origin or the block lost on the way back (LK5 rewrites through it).
    #[test]
    fn href_writes_back_what_target_of_reads() -> erris::Result<()> {
        for (_href, target) in forms()? {
            let written = target.href();
            be::eq!(target_of(&written), Some(target), "`{written}` reads back to what wrote it")?;
        }
        let upper = be::some!(target_of(&format!("#p/{}", PAGE.to_uppercase())), "an upper-case id reads")?;
        be::eq!(upper.href(), format!("#p/{PAGE}"), "and writes back lower case")?;
        be::eq!(upper.page(), page()?, "the page named")?;
        be::none!(upper.block(), "a page mention names no block")?;
        Ok(())
    }

    /// A block id is what an address takes: the seed's ids, a uuid, up to [`BLOCK_ID_MAX`] bytes of the alphabet.
    ///
    /// Mutation this catches: the length unchecked (the empty id, 65 bytes taken); the alphabet unchecked (a space,
    /// a `/`, a non-ASCII letter taken).
    #[test]
    fn is_block_id_takes_what_an_address_takes() -> erris::Result<()> {
        let longest = "b".repeat(BLOCK_ID_MAX);
        for id in ["b-help028", BLOCK, longest.as_str()] {
            be::sure!(is_block_id(id), "`{id}` is a block id")?;
        }
        let long = "b".repeat(BLOCK_ID_MAX + 1);
        for id in ["", long.as_str(), "a b", "a/b", "é"] {
            be::sure!(!is_block_id(id), "`{id}` is no block id")?;
        }
        Ok(())
    }

    /// Start tags are found as the editor reads them, and attribute values read between their quotes.
    ///
    /// Mutation this catches: `<abbr>` read as an anchor; a `>` in a quoted value ending the tag; a name matched
    /// inside a longer one (`href` out of `data-href`, `page` out of `data-page`).
    #[test]
    fn anchors_and_attributes_read_stored_tags() -> erris::Result<()> {
        let html = format!(
            concat!(
                r##"x <a href="#p/{PAGE}" data-page="{PAGE}">m</a> <abbr>t</abbr> "##,
                r#"<a data-href="no" href="/q>r">l</a><a>e</a>"#,
            ),
            PAGE = PAGE
        );
        let ranges = anchors(&html);
        be::eq!(ranges.len(), 3, "three anchors, the `<abbr>` none of them")?;
        let mut tags = Vec::new();
        for range in ranges {
            let tag = be::some!(html.get(range), "a range lies within the text")?;
            be::sure!(tag.starts_with('<') && tag.ends_with('>'), "`{tag}` runs from `<` to `>`")?;
            tags.push(tag);
        }
        let first = be::some!(tags.first().copied(), "the first anchor")?;
        let second = be::some!(tags.get(1).copied(), "the second anchor")?;
        let third = be::some!(tags.get(2).copied(), "the third anchor")?;
        be::eq!(second, r#"<a data-href="no" href="/q>r">"#, "a `>` inside a value does not end the tag")?;
        be::eq!(attribute(second, "href"), Some("/q>r"), "`href` read whole, never out of `data-href`")?;
        be::eq!(attribute(first, "data-page"), Some(PAGE), "`data-page` read")?;
        be::none!(attribute(first, "page"), "`page` is not read out of `data-page`")?;
        be::eq!(third, "<a>", "a bare `<a>` is an anchor")?;
        be::none!(attribute(third, "href"), "with no `href`")?;
        Ok(())
    }
}
