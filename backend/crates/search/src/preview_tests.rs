//! A card's preview (D-062) read from a page's document: the cover with its position, the first picture by the page's
//! order, the first texts cut, and what is no source left out. Plain `#[test]`s — nothing here needs a database.

use crate::preview::{PREVIEW_MAX_CHARS, Preview, is_source, preview};
use yrs::{Any, Doc, Map, MapPrelim, MapRef, TextPrelim, Transact, TransactionMut};

const ASSET: &str = "asset:00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

/// A block as the editor writes it: `pos`, its `type`, and `html` for the types that show text.
fn block(root: &MapRef, txn: &mut TransactionMut<'_>, id: &str, pos: &str, kind: &str, html: &str) -> MapRef {
    let entry = root.insert(txn, id, MapPrelim::default());
    entry.insert(txn, "pos", pos);
    entry.insert(txn, "type", kind);
    entry.insert(txn, "html", TextPrelim::new(html));
    entry
}

/// A picture block holding `src`.
fn image(root: &MapRef, txn: &mut TransactionMut<'_>, id: &str, pos: &str, src: &str) -> MapRef {
    let entry = block(root, txn, id, pos, "image", "");
    entry.insert(txn, "src", src);
    entry
}

/// Mutation this catches: the cover not read, a preset refused, `coverPos` answered beside a preset or a `data:` cover,
/// a cover that is no source answered.
#[test]
fn the_cover_and_its_position_are_read_as_the_page_holds_them() {
    let doc = Doc::new();
    let page = doc.get_or_insert_map("page");
    page.insert(&mut doc.transact_mut(), "cover", ASSET);
    page.insert(&mut doc.transact_mut(), "coverPos", Any::Number(20.0.into()));
    let read = preview(&doc);
    assert_eq!(read.cover.as_deref(), Some(ASSET));
    assert_eq!(read.cover_pos, Some(20.0));

    page.insert(&mut doc.transact_mut(), "cover", "preset:sunrise");
    let read = preview(&doc);
    assert_eq!(read.cover.as_deref(), Some("preset:sunrise"));
    assert_eq!(read.cover_pos, None, "a preset has no position");

    page.insert(&mut doc.transact_mut(), "cover", "data:image/png;base64,AAAA");
    assert_eq!(preview(&doc), Preview::default(), "a data: cover is none");
    page.insert(&mut doc.transact_mut(), "cover", "preset:Not a name");
    assert_eq!(preview(&doc).cover, None);
    page.insert(&mut doc.transact_mut(), "cover", Any::Number(3.0.into()));
    assert_eq!(preview(&doc).cover, None, "a cover of another type is none");
}

/// Mutation this catches: the first picture taken by map order or id instead of `(pos, id)`, a deleted picture taken,
/// a `data:` picture answered instead of skipped, a block of another type's `src` taken.
#[test]
fn the_first_picture_is_the_first_by_the_pages_order_with_a_source() {
    let doc = Doc::new();
    let root = doc.get_or_insert_map("blocks");
    {
        let mut txn = doc.transact_mut();
        image(&root, &mut txn, "a-late", "a5", "https://example.com/late.png");
        image(&root, &mut txn, "z-data", "a1", "data:image/png;base64,AAAA");
        let gone = image(&root, &mut txn, "y-gone", "a2", "https://example.com/gone.png");
        gone.insert(&mut txn, "deleted", true);
        let file = block(&root, &mut txn, "x-file", "a3", "file", "");
        file.insert(&mut txn, "src", "https://example.com/file.pdf");
        image(&root, &mut txn, "w-first", "a4", ASSET);
    }
    assert_eq!(preview(&doc).image.as_deref(), Some(ASSET));
}

/// Mutation this catches: more than four texts taken, empty blocks counted among the four, the texts out of the page's
/// order, the cut missing or counted in bytes.
#[test]
fn the_first_four_texts_are_joined_and_cut() {
    let doc = Doc::new();
    let root = doc.get_or_insert_map("blocks");
    {
        let mut txn = doc.transact_mut();
        block(&root, &mut txn, "e", "a5", "p", "fifth");
        block(&root, &mut txn, "a", "a0", "h1", "<b>First</b>");
        block(&root, &mut txn, "b", "a1", "p", "   ");
        block(&root, &mut txn, "c", "a2", "divider", "hidden");
        block(&root, &mut txn, "d", "a3", "p", "second");
        block(&root, &mut txn, "f", "a4", "todo", "third");
        block(&root, &mut txn, "g", "a4x", "quote", "fourth");
    }
    assert_eq!(preview(&doc).text, "First\nsecond\nthird\nfourth");

    let long = Doc::new();
    let root = long.get_or_insert_map("blocks");
    block(&root, &mut long.transact_mut(), "a", "a0", "p", &"ё".repeat(PREVIEW_MAX_CHARS + 10));
    assert_eq!(preview(&long).text.chars().count(), PREVIEW_MAX_CHARS);
}

/// Mutation this catches: a blank page answering anything, or a root created by the read.
#[test]
fn a_blank_page_shows_nothing() {
    assert_eq!(preview(&Doc::new()), Preview::default());
}

/// Mutation this catches: a `data:`, a `file:` or a relative source let through, an upload's or a link's refused.
#[test]
fn a_source_is_an_upload_or_an_http_address() {
    assert!(is_source(ASSET));
    assert!(is_source("https://example.com/a.png"));
    assert!(is_source("http://example.com/a.png"));
    assert!(!is_source("data:image/png;base64,AAAA"));
    assert!(!is_source("file:///etc/passwd"));
    assert!(!is_source("/v1/assets/x"));
    assert!(!is_source("asset:XYZ"));
}
