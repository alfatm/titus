//! Reading a page's text: each field from its first source in order, whatever order the page writes them in, and
//! the bytes decoded by the charset the header, a byte order mark or a `<meta>` names.

use crate::html::{Found, decode, read};
use erris::be;
use erris::prelude::*;
use std::time::{Duration, Instant};

/// `og:` comes before `twitter:` and both before `<title>` and `description`, even written after them; the first of
/// each counts. Catches the order turned (the page's `<title>` over `og:title`), the last of a kind kept instead of
/// the first, and `twitter:` read before `og:`.
#[test]
fn og_then_twitter_then_the_page_s_own() -> erris::Result<()> {
    let page = r#"<html><head><title>Plain</title>
        <meta name="description" content="plain words">
        <meta name="twitter:title" content="Bird">
        <meta property="og:title" content="Graph">
        <meta property="og:title" content="Second graph">
        <meta name="twitter:description" content="bird words">
        <meta name="twitter:image" content="/bird.png">
        <meta property="og:image" content="/graph.png">
        </head><body><title>Not the page's</title></body></html>"#;
    let found = read(page);
    be::eq!(found.title.as_deref(), Some("Graph"))?;
    be::eq!(found.description.as_deref(), Some("bird words"))?;
    be::eq!(found.image.as_deref(), Some("/graph.png"))?;
    let plain = read("<title>Plain &amp; simple</title><title>Second</title><meta name=description content='words'>");
    be::eq!(plain.title.as_deref(), Some("Plain & simple"), "the first title, its entity decoded")?;
    be::eq!(plain.description.as_deref(), Some("words"))?;
    Ok(())
}

/// The icon is the first `<link>` whose `rel` holds the word `icon` (`shortcut icon` too, `apple-touch-icon` not),
/// and `<base>` the first one. A `<meta>` inside a script is no tag. Catches `rel` matched as a substring (the
/// touch icon taken), a blank `content` kept as a value, and script text tokenized as markup.
#[test]
fn the_icon_the_base_and_what_is_no_markup() -> erris::Result<()> {
    let page = r#"<head>
        <script>var s = '<meta property="og:title" content="From a script">';</script>
        <link rel="apple-touch-icon" href="/touch.png">
        <link rel="Shortcut Icon" href="/fav.png">
        <link rel="icon" href="/second.png">
        <base href="https://cdn.example/assets/"><base href="https://other.example/">
        <meta property="og:title" content="  ">
        <meta property="og:description" content="Real">
        </head>"#;
    let found = read(page);
    be::eq!(
        found,
        Found {
            title: None,
            description: Some("Real".to_owned()),
            image: None,
            icon: Some("/fav.png".to_owned()),
            base: Some("https://cdn.example/assets/".to_owned()),
        }
    )?;
    Ok(())
}

/// A title cut by the read bound is kept as far as it was read. Catches an open title thrown away at the end.
#[test]
fn a_title_cut_at_the_bound_is_kept() -> erris::Result<()> {
    be::eq!(read("<title>Cut here").title.as_deref(), Some("Cut here"))?;
    Ok(())
}

/// Windows-1251 by the header, by `<meta charset>` and by `<meta http-equiv>`; a BOM over a header that says
/// otherwise; UTF-8 when nothing says. Catches the header's charset ignored, the prescan missing either `<meta>`
/// form, and the BOM read after the header.
#[test]
fn the_charset_from_the_header_a_bom_then_a_meta() -> erris::Result<()> {
    // "Привет" in Windows-1251.
    let privet: &[u8] = &[0xCF, 0xF0, 0xE8, 0xE2, 0xE5, 0xF2];
    let body = [b"<title>".as_slice(), privet, b"</title>"].concat();
    be::eq!(read(&decode(&body, Some("text/html; charset=\"windows-1251\""))).title.as_deref(), Some("Привет"))?;
    let meta = [b"<meta charset=windows-1251>".as_slice(), &body].concat();
    be::eq!(read(&decode(&meta, Some("text/html"))).title.as_deref(), Some("Привет"))?;
    let equiv = [b"<meta http-equiv=Content-Type content='text/html; charset=cp1251'>".as_slice(), &body].concat();
    be::eq!(read(&decode(&equiv, None)).title.as_deref(), Some("Привет"))?;
    let bom = [b"\xEF\xBB\xBF<title>".as_slice(), "Привет".as_bytes(), b"</title>"].concat();
    be::eq!(read(&decode(&bom, Some("text/html; charset=windows-1251"))).title.as_deref(), Some("Привет"))?;
    let plain = ["<title>".as_bytes(), "Привет".as_bytes(), b"</title>"].concat();
    be::eq!(read(&decode(&plain, None)).title.as_deref(), Some("Привет"))?;
    Ok(())
}

/// A page made to slow the tokenizer down, one tag of 180 000 attributes in a mebibyte, gives what was read before
/// its time ran out. Catches the page read in one feed, which takes most of a minute.
#[test]
fn a_tag_of_very_many_attributes_does_not_hold_the_reader() -> erris::Result<()> {
    let many: String = (0..180_000).map(|n| format!(" {n:x}")).collect();
    let page = format!("<title>Kept</title><p{many}>");
    let start = Instant::now();
    let found = read(&page);
    be::lt!(start.elapsed(), Duration::from_secs(5))?;
    be::eq!(found.title.as_deref(), Some("Kept"))?;
    Ok(())
}
