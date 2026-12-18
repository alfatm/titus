//! The dataset's own verdicts: the embedded demo reads whole, and every refusal `parse` promises has a
//! test fed the minimal JSON that earns it — beside it, the very same JSON with the one offending value
//! fixed, which the parse must accept.

use crate::dataset::{demo, parse, walk};
use erris::be;
use erris::prelude::*;

/// One member, enough for any page to name its author.
const MEMBERS: &str = r#"[{"key":"dev","subject":"subject-1","name":"dev","email":"dev@example.test"}]"#;

/// A dataset over given members and pages.
fn dataset_with(members: &str, pages: &str) -> String {
    format!(r#"{{"members": {members}, "pages": {pages}}}"#)
}

/// A one-page dataset whose single page carries exactly one block.
fn one_block(block: &str) -> String {
    let pages = format!(r#"[{{"title":"T","author":"dev","blocks": [{block}]}}]"#);
    dataset_with(MEMBERS, &pages)
}

/// The parse refuses this JSON, and the refusal says the named thing.
fn refused(json: &str, named: &str) -> erris::Result<()> {
    let outcome = parse(json).into_std();
    let report = be::err!(outcome, "the parse accepted what it must refuse: {json}")?;
    let said = report.to_string();
    be::sure!(said.contains(named), "the refusal names `{named}`; it said: {said}")?;
    Ok(())
}

/// The parse accepts this JSON.
fn accepted(json: &str) -> erris::Result<()> {
    let outcome = parse(json).into_std();
    be::ok!(outcome, "the parse refused what it must accept: {json}")?;
    Ok(())
}

/// The embedded demo reads: two members, two top-level pages, seven pages in the tree, and the one
/// trashed page is the leaf the contract says it is.
///
/// Mutation this catches: a broken `demo.json` — a typo, a stray field, an author key no member carries,
/// any of it makes the seed refuse its own dataset before it reaches a database.
#[test]
fn the_embedded_demo_reads() -> erris::Result<()> {
    let demo = demo()?;
    be::eq!(demo.members.len(), 2, "two members")?;
    be::eq!(demo.pages.len(), 2, "two top-level pages")?;
    let mut pages = Vec::new();
    walk(&demo.pages, &mut pages);
    be::eq!(pages.len(), 7, "seven pages in the tree")?;
    let trashed = be::some!(pages.iter().copied().find(|page| page.trashed), "one page is trashed")?;
    be::eq!(trashed.title.as_str(), "Старый черновик", "the trashed page is the old draft")?;
    be::sure!(trashed.children.is_empty(), "and it is a leaf")?;
    let welcome = be::some!(demo.pages.first(), "the first top-level page")?;
    be::eq!(welcome.icon.as_deref(), Some("👋"), "the demo opens with the waving page")?;
    Ok(())
}

/// A dataset with no pages is refused; the same dataset with one page is accepted.
///
/// Mutation this catches: the empty-tree check dropped — a run would "succeed" and fill the database
/// with nothing.
#[test]
fn pages_empty_is_refused_beside_one_page() -> erris::Result<()> {
    refused(&dataset_with(MEMBERS, "[]"), "no pages")?;
    accepted(&one_block(r#"{"type": "p", "html": "x"}"#))
}

/// A member key standing twice is refused; the same members with distinct keys are accepted.
///
/// Mutation this catches: the duplicate-key check dropped — two members would answer one author name
/// and the first's identity would win pages the second wrote.
#[test]
fn a_member_key_twice_is_refused_beside_distinct_keys() -> erris::Result<()> {
    let twice = r#"[
        {"key": "dev", "subject": "s-1", "name": "one", "email": "one@example.test"},
        {"key": "dev", "subject": "s-2", "name": "two", "email": "two@example.test"}
    ]"#;
    let distinct = r#"[
        {"key": "dev", "subject": "s-1", "name": "one", "email": "one@example.test"},
        {"key": "dev2", "subject": "s-2", "name": "two", "email": "two@example.test"}
    ]"#;
    let pages = r#"[{"title": "T", "author": "dev", "blocks": []}]"#;
    refused(&dataset_with(twice, pages), "stands")?;
    accepted(&dataset_with(distinct, pages))
}

/// A page whose author names no member is refused; the same page naming a real member is accepted.
///
/// Mutation this catches: the author check dropped — the run would crash mid-seed on the map lookup,
/// after it had already written pages.
#[test]
fn an_author_that_names_no_member_is_refused_beside_a_real_one() -> erris::Result<()> {
    let ghost = r#"[{"title": "T", "author": "ghost", "blocks": []}]"#;
    refused(&dataset_with(MEMBERS, ghost), "ghost")?;
    let nested =
        dataset_with(MEMBERS, r#"[{"title": "T", "author": "dev", "children": [{"title": "C", "author": "ghost"}]}]"#);
    refused(&nested, "ghost")?;
    accepted(&dataset_with(
        MEMBERS,
        r#"[{"title": "T", "author": "dev", "children": [{"title": "C", "author": "dev"}]}]"#,
    ))
}

/// A block of a kind outside the twelve the seed writes is refused — `image` included, which would need
/// an upload; the same page with a known kind is accepted.
///
/// Mutation this catches: the kind list loosened or dropped — the editor would read an unknown type as
/// a paragraph and the seeded page would not hold what the dataset promised.
#[test]
fn a_block_kind_outside_the_twelve_is_refused_beside_a_known_one() -> erris::Result<()> {
    refused(&one_block(r#"{"type": "image", "html": "x"}"#), "image")?;
    refused(&one_block(r#"{"type": "p ", "html": "x"}"#), "p ")?;
    accepted(&one_block(r#"{"type": "divider"}"#))
}

/// An indent past eight is refused; the deepest indent the editor keeps, eight, is accepted.
///
/// Mutation this catches: the bound moved off the editor's own eight — the editor clamps the stored
/// indent and the page reads back indented differently than it was written.
#[test]
fn an_indent_past_eight_is_refused_beside_eight() -> erris::Result<()> {
    refused(&one_block(r#"{"type": "p", "html": "x", "indent": 9}"#), "indent 9")?;
    accepted(&one_block(r#"{"type": "p", "html": "x", "indent": 8}"#))
}

/// A code block must carry its `text` and no `html`; a code block with the text alone is accepted.
///
/// Mutation this catches: the two arms collapsed — a code block fed `html` would store markup inside the
/// plain-text escaping, and one with neither would store an empty block the dataset never said was empty.
#[test]
fn a_code_block_without_its_text_alone_is_refused_beside_one_with_it() -> erris::Result<()> {
    refused(&one_block(r#"{"type": "code"}"#), "text alone")?;
    refused(&one_block(r#"{"type": "code", "text": "x", "html": "<b>x</b>"}"#), "text alone")?;
    accepted(&one_block(r#"{"type": "code", "text": "x"}"#))
}

/// A text type must carry its `html` and no `text`; the same block with `html` alone is accepted.
///
/// Mutation this catches: the check reading only for `html` and missing `text` — the seed would drop the
/// text a JSON author put in the only field the editor will read.
#[test]
fn a_text_block_without_its_html_alone_is_refused_beside_one_with_it() -> erris::Result<()> {
    refused(&one_block(r#"{"type": "p"}"#), "inline HTML")?;
    refused(&one_block(r#"{"type": "h2", "html": "x", "text": "y"}"#), "inline HTML")?;
    accepted(&one_block(r#"{"type": "quote", "html": "x"}"#))
}

/// A divider carries neither `html` nor `text`; the bare divider is accepted.
///
/// Mutation this catches: dividers fed like the text types — a divider with content would seed a block
/// that shows text the editor says it cannot show.
#[test]
fn a_divider_with_content_is_refused_beside_a_bare_one() -> erris::Result<()> {
    refused(&one_block(r#"{"type": "divider", "html": "x"}"#), "divider with content")?;
    refused(&one_block(r#"{"type": "divider", "text": "x"}"#), "divider with content")?;
    accepted(&one_block(r#"{"type": "divider"}"#))
}

/// A colour outside the editor's nine — even dressed as `_bg` twice — is refused; a colour name and its
/// `_bg` form are accepted.
///
/// Mutation this catches: the `_bg` suffix accepted on any word, or the list dropped — the editor reads
/// an unknown colour as none and the seeded colour silently disappears.
#[test]
fn a_colour_outside_the_nine_is_refused_beside_the_nine_and_their_bg() -> erris::Result<()> {
    refused(&one_block(r#"{"type": "p", "html": "x", "color": "rainbow"}"#), "rainbow")?;
    refused(&one_block(r#"{"type": "p", "html": "x", "color": "blue_bg_bg"}"#), "blue_bg_bg")?;
    refused(&one_block(r#"{"type": "p", "html": "x", "color": "bg"}"#), "`bg`")?;
    accepted(&one_block(r#"{"type": "p", "html": "x", "color": "blue"}"#))?;
    accepted(&one_block(r#"{"type": "p", "html": "x", "color": "yellow_bg"}"#))
}

/// A trashed page with children is refused; the trashed leaf is accepted.
///
/// Mutation this catches: the leaf rule dropped — the seed would hide a subtree under a trashed parent
/// and the tree would show none of it with no way the demo says to bring it back.
#[test]
fn a_trashed_page_with_children_is_refused_beside_a_trashed_leaf() -> erris::Result<()> {
    let with_child = dataset_with(
        MEMBERS,
        r#"[{"title": "T", "author": "dev", "trashed": true, "children": [{"title": "C", "author": "dev"}]}]"#,
    );
    refused(&with_child, "children")?;
    let leaf = dataset_with(MEMBERS, r#"[{"title": "T", "author": "dev", "trashed": true}]"#);
    accepted(&leaf)
}

/// A field the dataset types do not carry is refused, wherever it stands — beside the same JSON
/// without it.
///
/// Mutation this catches: `deny_unknown_fields` dropped — a misspelt field (`tilte`) would read as its
/// default and the seed would write a page nobody described.
#[test]
fn an_unknown_field_is_refused_beside_the_same_json_without_it() -> erris::Result<()> {
    let misspelt = dataset_with(MEMBERS, r#"[{"tilte": "T", "author": "dev"}]"#);
    refused(&misspelt, "reading the demo dataset")?;
    let block_field = one_block(r#"{"type": "p", "html": "x", "checked": false, "cheked": false}"#);
    refused(&block_field, "reading the demo dataset")?;
    accepted(&dataset_with(MEMBERS, r#"[{"title": "T", "author": "dev"}]"#))
}
