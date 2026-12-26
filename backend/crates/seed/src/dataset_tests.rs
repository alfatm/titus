//! The dataset's own verdicts: the embedded document reads whole, offidia's lookup answers as offidia's
//! `i18n.js` answers, and every refusal `parse` promises has a test fed the minimal document that earns it —
//! beside it, the very same document with the one offending value fixed, which the parse must accept.

use crate::dataset::{self, Demo, English, demo, parse, plan};
use erris::be;
use erris::prelude::*;
use std::collections::HashMap;

/// An offidia document over given pages and trash entries.
fn doc(pages: &str, trash: &str) -> String {
    format!(r#"{{"pages": {pages}, "trash": {trash}, "assets": {{}}}}"#)
}

/// One page of a minimal document: its id, and the raw JSON of its `parent` (`null` at the top level).
fn page(id: &str, parent: &str) -> String {
    format!(r#"{{"id": "{id}", "title": "{id}", "parent": {parent}, "blocks": []}}"#)
}

/// A `pages` array holding one page.
fn one(id: &str, parent: &str) -> String {
    format!("[{}]", page(id, parent))
}

/// One trash entry: its root, the parent it came from, and its pages.
fn trash(root: &str, from: &str, pages: &str) -> String {
    let entry = format!(r#"{{"root": "{root}", "from": "{from}", "pages": {pages}}}"#);
    format!("[{entry}]")
}

/// The parse refuses this document, and the refusal says the named thing.
fn refused(json: &str, named: &str) -> erris::Result<()> {
    let outcome = parse(json).into_std();
    let report = be::err!(outcome, "the parse accepted what it must refuse: {json}")?;
    let said = report.to_string();
    be::sure!(said.contains(named), "the refusal names `{named}`; it said: {said}")?;
    Ok(())
}

/// The parse accepts this document.
fn accepted(json: &str) -> erris::Result<()> {
    let outcome = parse(json).into_std();
    be::ok!(outcome, "the parse refused what it must accept: {json}")?;
    Ok(())
}

/// A dictionary over given entries, each `key` to its English or to offidia's `null`.
fn dictionary(entries: &[(&str, Option<&str>)]) -> English {
    let t = entries.iter().map(|(key, word)| ((*key).to_string(), (*word).map(|word| word.to_string()))).collect();
    English { t, assets: HashMap::new() }
}

/// The ids of the pages a plan writes.
fn ids<'a>(pages: &[&'a dataset::OffidiaPage]) -> Vec<&'a str> {
    pages.iter().map(|page| page.id.as_str()).collect()
}

/// The embedded demo reads: offidia's thirty pages and one trash entry, the marker standing at the top under
/// its English title, and the assets both files are asked to carry.
///
/// Mutation this catches: an embedded file that no longer reads — a typo in `doc.json`, a dictionary that is
/// not the one for this document, a page id offidia's links name but the document does not carry. Any of it
/// makes the seed refuse its own demo before it reaches a database.
#[test]
fn the_embedded_demo_reads() -> erris::Result<()> {
    let (demo, english) = demo()?;
    be::eq!(demo.pages.len(), 30, "offidia's thirty pages")?;
    be::eq!(demo.trash.len(), 1, "and one trash entry")?;
    be::sure!(!demo.assets.is_empty(), "the document carries its own assets")?;
    be::sure!(!english.t.is_empty(), "and the dictionary carries its strings")?;
    let marker = be::ok!(dataset::marker(&demo), "a top-level page stands")?;
    be::eq!(marker.id.as_str(), "p-start", "offidia's start page heads the document")?;
    let title = be::ok!(dataset::marker_title(&demo, &english), "the marker's title reads")?;
    be::eq!(title.as_str(), "Getting started", "in the words offidia's dictionary translates it into")?;
    Ok(())
}

/// offidia's lookup: the `{id}::{original}` entry wins inside the place that names it, the plain entry answers
/// everywhere else, and an entry that holds nothing — a `null`, an empty string, or no key at all — lets the
/// original stand. A `null` under the keyed form falls through to the plain one, as offidia's `tr` does.
///
/// Mutation this catches: the plain key read first — every place-specific translation in offidia's dictionary
/// becomes dead weight; a `null` value taken for a word — a string the dictionary deliberately leaves
/// untranslated comes out empty; a keyed `null` treated as the answer rather than as no answer — the plain
/// translation offidia still shows is dropped.
#[test]
fn the_dictionary_looks_up_the_place_then_the_string() -> erris::Result<()> {
    let english = dictionary(&[
        ("목록", Some("List")),
        ("b-1::목록", Some("Lists")),
        ("사본", Some("Copy")),
        ("b-2::사본", None),
        ("여백", Some("")),
        ("그림", None),
    ]);
    be::eq!(dataset::translate(&english, "b-1", "목록").as_str(), "Lists", "the key that names the block wins")?;
    be::eq!(dataset::translate(&english, "b-9", "목록").as_str(), "List", "another block reads the plain key")?;
    be::eq!(
        dataset::translate(&english, "b-2", "사본").as_str(),
        "Copy",
        "a keyed null falls through to the plain key"
    )?;
    be::eq!(dataset::translate(&english, "b-1", "여백").as_str(), "여백", "an empty value shows the original")?;
    be::eq!(dataset::translate(&english, "b-1", "그림").as_str(), "그림", "and so does a null one")?;
    be::eq!(dataset::translate(&english, "b-1", "없는 글").as_str(), "없는 글", "and a key the dictionary has not")?;
    Ok(())
}

/// The plan holds every page of offidia's, databases and rows among them, each under one planned before it, and the
/// trash entry its root first wherever the entry keeps it.
///
/// Mutation this catches: a page left out of the plan — its links and relations name a page the run never made; the
/// trash's root planned where the entry lists it — the run marks another page of the entry.
#[test]
fn the_plan_holds_every_page_and_a_trash_entrys_root_first() -> erris::Result<()> {
    let (demo, _english) = demo()?;
    let written = ids(&plan(&demo).standing);
    be::eq!(written.len(), 30, "all of offidia's thirty pages")?;
    for kept in ["p-start", "p-dm-tasks", "p-dm-t1", "p-dm-tpl", "p-help-r1"] {
        be::sure!(written.contains(&kept), "`{kept}` is planned")?;
    }
    let entries = trash("p-x", "p-a", &format!("[{}, {}]", page("p-y", "\"p-a\""), page("p-x", "\"p-a\"")));
    let demo = be::ok!(parse(&doc(&one("p-a", "null"), &entries)), "an entry listing its root second reads")?;
    let plan = plan(&demo);
    let entry = be::some!(plan.trash.first(), "the entry is planned")?;
    be::eq!(ids(&entry.pages).as_slice(), ["p-x", "p-y"], "its root first")?;
    be::eq!(entry.from, Some("p-a"), "with the parent it came from")?;
    Ok(())
}

/// A page id standing twice is refused; the same document with two ids is accepted.
///
/// Mutation this catches: the id check dropped — two pages answer to one Titus id, the second overwrites the
/// first's content, and a link says nothing about which page it meant.
#[test]
fn a_page_id_twice_is_refused_beside_two_distinct_ids() -> erris::Result<()> {
    let twice = doc(&format!("[{}, {}]", page("p-a", "null"), page("p-a", "null")), "[]");
    refused(&twice, "stands twice")?;
    accepted(&doc(&format!("[{}, {}]", page("p-a", "null"), page("p-b", "null")), "[]"))
}

/// A parent that names no page is refused; the same page naming a page the document carries is accepted.
///
/// Mutation this catches: the parent check dropped — the page lands at the top level where it meant to hang
/// under a page, and the seeded tree is not offidia's.
#[test]
fn a_parent_that_names_no_page_is_refused_beside_a_real_one() -> erris::Result<()> {
    let ghost = doc(&format!("[{}, {}]", page("p-a", "null"), page("p-b", "\"p-gone\"")), "[]");
    refused(&ghost, "p-gone")?;
    accepted(&doc(&format!("[{}, {}]", page("p-a", "null"), page("p-b", "\"p-a\"")), "[]"))
}

/// A page that stands before its parent in the document is refused in both arrays the seed creates from —
/// the standing pages and a trash entry — beside the same document with the parent first.
///
/// Mutation this catches: the order check dropped — the run asks the tree for a child before it has made the
/// parent, and either stops mid-seed or hangs the page where nothing was meant to be.
#[test]
fn a_child_before_its_parent_is_refused_beside_the_order_the_seed_creates_in() -> erris::Result<()> {
    let backwards = doc(&format!("[{}, {}]", page("p-b", "\"p-a\""), page("p-a", "null")), "[]");
    refused(&backwards, "stands before its parent")?;
    let in_trash = doc(
        &one("p-a", "null"),
        &trash("p-x", "p-a", &format!("[{}, {}]", page("p-y", "\"p-x\""), page("p-x", "null"))),
    );
    refused(&in_trash, "stands before")?;
    let ordered = doc(
        &one("p-a", "null"),
        &trash("p-x", "p-a", &format!("[{}, {}]", page("p-x", "null"), page("p-y", "\"p-x\""))),
    );
    accepted(&ordered)
}

/// A trash entry that does not hold its own root is refused; the entry that holds it is accepted.
///
/// Mutation this catches: the root check dropped — the entry's pages are created and nothing is ever marked,
/// so the seed leaves the deleted page standing in the tree.
#[test]
fn a_trash_entry_without_its_root_is_refused_beside_one_that_holds_it() -> erris::Result<()> {
    let headless = doc(&one("p-a", "null"), &trash("p-gone", "p-a", &format!("[{}]", page("p-x", "null"))));
    refused(&headless, "holds no such page")?;
    accepted(&doc(&one("p-a", "null"), &trash("p-x", "p-a", &format!("[{}]", page("p-x", "null")))))
}

/// The marker page — the first top-level page — sent to the trash is refused; the same document with the
/// marker standing is accepted.
///
/// Mutation this catches: this check dropped — a trashed marker answers to no title in the tree, so the
/// marker check never fires and every further run plants another copy of the whole demo.
#[test]
fn a_trashed_marker_is_refused_beside_a_standing_one() -> erris::Result<()> {
    let trashed = doc(
        &format!("[{}, {}]", page("p-a", "null"), page("p-b", "\"p-a\"")),
        &trash("p-a", "null", &one("p-a", "null")),
    );
    refused(&trashed, "is in the trash")?;
    let standing = doc(
        &format!("[{}, {}]", page("p-a", "null"), page("p-c", "null")),
        &trash("p-b", "p-a", &one("p-b", "\"p-a\"")),
    );
    accepted(&standing)
}

/// A page with no id at all is refused by the read itself, beside the same page carrying one.
///
/// Mutation this catches: the id made optional — a page the seed cannot name, cannot hang a child under and
/// cannot link to, would be created and unreachable.
#[test]
fn a_page_without_an_id_is_refused_beside_one_that_carries_it() -> erris::Result<()> {
    let nameless = doc(r#"[{"title": "T", "blocks": []}]"#, "[]");
    refused(&nameless, "reading offidia's demo document")?;
    accepted(&doc(&one("p-a", "null"), "[]"))
}

/// The document's shape is read as far as Titus stores it and no further: fields the seed has no place for
/// (`fav`) ride along without a refusal, and a page whose `blocks` are absent reads as one
/// with none.
///
/// Mutation this catches: `deny_unknown_fields` added — offidia's format carries much the seed ignores, so
/// the whole document would be refused; `blocks` made required — an empty page would fail the read.
#[test]
fn offidias_extra_fields_are_read_and_left_alone() -> erris::Result<()> {
    let json = doc(r#"[{"id": "p-a", "title": "A", "cover": "asset:img", "fav": true, "tpl": "x", "db": null}]"#, "[]");
    let demo: Demo = be::ok!(parse(&json), "offidia's extra fields are nobody's business")?;
    let first = be::some!(demo.pages.first(), "the page read")?;
    be::sure!(first.blocks.is_empty(), "and a page with no `blocks` is a page with none")?;
    be::sure!(first.db.is_none(), "a `db` that is null is not a database")?;
    Ok(())
}
