//! The demo as data: offidia's own document, whole, with offidia's English dictionary beside it.
//!
//! `offidia/doc.json` is offidia's `src/doc.json` byte for byte and `offidia/en.json` is offidia's
//! `src/js/demo-en.js` read once into JSON: `t`, the strings keyed by their Korean original (and by
//! `{id}::{original}` where the same original reads differently in one place), and `assets`, the pictures
//! whose lettering is English. `offidia/LICENSE` is offidia's licence — MIT, github.com/cr545l/offidia at
//! commit `dc03ad6`. The seed writes the pages, icons and blocks offidia's demo shows, in the words offidia
//! itself translates them into; offidia ships no Russian dictionary.
//!
//! offidia's format carries more than Titus has a place for: a page that is a database (`db`), a row of one
//! (`props`) and every page below either wait for the databases wave, and so does a block of a type Titus has
//! no block for. [`plan`] draws that line once, so a run writes what it can and counts what it left behind.
//! A document that means nothing — an id twice, a parent that names no page, a child standing before its
//! parent, a trash entry without its root, the marker page in the trash — is refused here, at the parse, so
//! a run either writes a workspace or writes nothing at all.

use erris::prelude::*;
use serde::Deserialize;
use std::collections::{HashMap, HashSet};

/// offidia's demo document: `src/doc.json` at commit `dc03ad6`, embedded whole.
const DOC_JSON: &str = include_str!("../offidia/doc.json");

/// offidia's English dictionary for that very document: `src/js/demo-en.js` at the same commit, as JSON.
const EN_JSON: &str = include_str!("../offidia/en.json");

/// The prefix of an `asset:` reference: a block's source or a page's mark naming a picture the document
/// carries by id rather than the bytes of one.
pub const ASSET: &str = "asset:";

/// One offidia block: a flat map of its fields, kept as JSON because offidia's format carries fields Titus
/// does not store — the run copies the ones its editor knows and reads nothing else.
pub type Block = serde_json::Map<String, serde_json::Value>;

/// One page of offidia's document. offidia omits fields freely and adds others Titus ignores, so nothing
/// here is required beyond the id and nothing is refused for being unknown.
#[derive(Debug, Deserialize)]
pub struct OffidiaPage {
    /// offidia's own id: what its pages and blocks are linked by, and what the seed answers in `page`
    /// fields and links.
    pub id: String,
    #[serde(default)]
    pub title: String,
    /// An emoji, or an `asset:` reference to a picture used as the mark.
    #[serde(default)]
    pub icon: Option<String>,
    /// offidia's id of the parent page; none at the top level.
    #[serde(default)]
    pub parent: Option<String>,
    /// The page's font: `serif` or `mono`; absent for the default.
    #[serde(default)]
    pub font: Option<serde_json::Value>,
    /// The page's blocks drawn in small text.
    #[serde(default, rename = "smallText")]
    pub small_text: Option<serde_json::Value>,
    /// The page drawn the width of the window.
    #[serde(default, rename = "fullWidth")]
    pub full_width: Option<serde_json::Value>,
    /// The page's cover: a `preset:` one, an `asset:` picture, or a picture of another page.
    #[serde(default)]
    pub cover: Option<serde_json::Value>,
    /// Where the cover's picture stands, top to bottom, in percent.
    #[serde(default, rename = "coverPos")]
    pub cover_pos: Option<serde_json::Value>,
    /// The tags the page wears: a list of names.
    #[serde(default)]
    pub tags: Option<serde_json::Value>,
    #[serde(default)]
    pub blocks: Vec<Block>,
    /// A page that is a database: its columns and views. Left for the databases wave.
    #[serde(default)]
    pub db: Option<serde_json::Value>,
    /// A row of a database. Left for the databases wave.
    #[serde(default)]
    pub props: Option<serde_json::Value>,
}

/// One entry of offidia's trash: a page that was deleted, with what was under it.
#[derive(Debug, Deserialize)]
pub struct TrashEntry {
    /// offidia's id of the page that was trashed — the root of what the entry holds.
    pub root: String,
    /// offidia's id of the parent that page came from.
    #[serde(default)]
    pub from: Option<String>,
    #[serde(default)]
    pub pages: Vec<OffidiaPage>,
}

/// offidia's document, as far as the seed reads it.
#[derive(Debug, Deserialize)]
pub struct Demo {
    #[serde(default)]
    pub pages: Vec<OffidiaPage>,
    #[serde(default)]
    pub trash: Vec<TrashEntry>,
    /// The document's own assets, `asset:` id to data URL: the picture an image block points at when
    /// offidia's English dictionary has no English lettering of it.
    #[serde(default)]
    pub assets: HashMap<String, String>,
}

/// offidia's English dictionary: `t`, its strings, and `assets`, the data URLs of its lettered pictures.
#[derive(Debug, Default, Deserialize)]
pub struct English {
    /// The original string, or `{id}::{original}`, to its English. A value offidia leaves `null` shows the
    /// original.
    #[serde(default)]
    pub t: HashMap<String, Option<String>>,
    #[serde(default)]
    pub assets: HashMap<String, String>,
}

/// The embedded demo and its dictionary: offidia's document, validated, and the English offidia wrote for
/// exactly that document.
pub fn demo() -> erris::Result<(Demo, English)> {
    let demo = parse(DOC_JSON)?;
    let english: English = serde_json::from_str(EN_JSON).wrap_report("reading offidia's English dictionary")?;
    Ok((demo, english))
}

/// Read offidia's document from JSON and refuse every shape the seed could not write.
pub fn parse(json: &str) -> erris::Result<Demo> {
    let demo: Demo = serde_json::from_str(json).wrap_report("reading offidia's demo document")?;
    validate(&demo)?;
    Ok(demo)
}

/// The page a second run looks for: the first top-level page in `pages` order. Its translated title is what
/// stands in the tree, and what says the demo is already here.
pub fn marker(demo: &Demo) -> erris::Result<&OffidiaPage> {
    demo.pages
        .iter()
        .find(|page| page.parent.is_none())
        .ok_or_report("the document names no top-level page: the seed has no marker to read")
}

/// The marker's title in English: the title copy a second run finds in the tree.
pub fn marker_title(demo: &Demo, english: &English) -> erris::Result<String> {
    let page = marker(demo)?;
    Ok(translate(english, &page.id, &page.title))
}

/// offidia's lookup (`tr`, in `i18n.js`): the dictionary's `{id}::{s}` entry when it holds a word, else its
/// `{s}` entry when that holds one, else `s` itself. offidia counts only a non-empty string — a `null` or an
/// empty value, and a key it does not carry at all, leave the original standing.
pub fn translate(english: &English, id: &str, s: &str) -> String {
    let keyed = format!("{id}::{s}");
    for key in [keyed.as_str(), s] {
        let word = match english.t.get(key) {
            Some(Some(word)) if !word.is_empty() => Some(word.as_str()),
            _ => None,
        };
        if let Some(word) = word {
            return word.to_string();
        }
    }
    s.to_string()
}

/// What one run writes: the pages it creates, in the order it creates them, and the count of what waits for
/// the databases wave.
#[derive(Debug)]
pub struct Plan<'a> {
    /// The standing pages, in `pages` order — a parent always ahead of its children, siblings in order.
    pub standing: Vec<&'a OffidiaPage>,
    /// The trash, entry by entry.
    pub trash: Vec<Trash<'a>>,
    /// Pages left out: every database, every row of one, and every descendant of either.
    pub databases: usize,
}

/// One trash entry as the run writes it.
#[derive(Debug)]
pub struct Trash<'a> {
    /// The page the run sends to the trash once its content is written.
    pub root: &'a OffidiaPage,
    /// The root first, then what was under it: the order they are created in.
    pub pages: Vec<&'a OffidiaPage>,
    /// offidia's id of the parent the root came from — where it would stand restored, and where the seed
    /// hangs it now. Top level when that page is not one the seed writes.
    pub from: Option<&'a str>,
}

/// The line the seed draws through the document: everything except a database, a row of one and their
/// descendants, in the order the run creates them.
pub fn plan(demo: &Demo) -> Plan<'_> {
    // One pass in document order, which `validate` has read as parents-before-children: a page is written
    // when it is neither a database nor a row itself, and when the page it hangs under is written too —
    // which drops a database's whole subtree, rows included, without a walk.
    let mut standing: Vec<&OffidiaPage> = Vec::with_capacity(demo.pages.len());
    let mut seeded: HashSet<&str> = HashSet::with_capacity(demo.pages.len());
    let mut databases = 0_usize;
    for page in &demo.pages {
        let under = page.parent.as_deref().is_none_or(|parent| seeded.contains(parent));
        if under && !is_database(page) {
            seeded.insert(page.id.as_str());
            standing.push(page);
        } else {
            databases = databases.saturating_add(1);
        }
    }
    let mut trash = Vec::with_capacity(demo.trash.len());
    for entry in &demo.trash {
        let mut root: Option<&OffidiaPage> = None;
        let mut below: Vec<&OffidiaPage> = Vec::with_capacity(entry.pages.len());
        let mut local: HashSet<&str> = HashSet::new();
        for page in &entry.pages {
            let under = page.parent.as_deref().is_none_or(|parent| local.contains(parent) || seeded.contains(parent));
            if !under || is_database(page) {
                databases = databases.saturating_add(1);
                continue;
            }
            local.insert(page.id.as_str());
            if page.id == entry.root {
                root = Some(page);
            } else {
                below.push(page);
            }
        }
        // The root heads its entry: `validate` read the entry as holding it and every page of the entry as
        // hanging under a page written before it. A root left out for the databases wave leaves the whole
        // entry unwritten — there would be nothing to mark.
        let Some(root) = root else {
            continue;
        };
        let mut pages = Vec::with_capacity(below.len().saturating_add(1));
        pages.push(root);
        pages.extend(below);
        trash.push(Trash { root, pages, from: entry.from.as_deref() });
    }
    Plan { standing, trash, databases }
}

/// Whether a page is a database or a row of one — the two shapes Titus has nowhere to put yet.
fn is_database(page: &OffidiaPage) -> bool {
    page.db.is_some() || page.props.is_some()
}

/// The document's own verdicts, each naming what it refuses: an id standing twice, a parent that names no
/// page, a child before the parent it hangs under, a trash entry missing its root, and a marker page sent to
/// the trash — which would leave every run planting a fresh copy of the demo.
fn validate(demo: &Demo) -> erris::Result<()> {
    // Read first, because it is the refusal that says most: a marker the run cannot leave standing is a
    // marker no run will ever find.
    if let Some(marker) = demo.pages.iter().find(|page| page.parent.is_none())
        && demo.trash.iter().any(|entry| entry.pages.iter().any(|page| page.id == marker.id))
    {
        return Err(erris::report!(
            "the marker page `{}` is in the trash: a trashed page answers to no title in the tree, so every \
             run would plant the demo again",
            marker.id
        ));
    }
    let pages: Vec<&OffidiaPage> = demo.pages.iter().chain(demo.trash.iter().flat_map(|entry| &entry.pages)).collect();
    let mut ids: HashSet<&str> = HashSet::with_capacity(pages.len());
    for page in &pages {
        let fresh = ids.insert(page.id.as_str());
        if !fresh {
            return Err(erris::report!("page id `{}` stands twice: the seed keys one Titus page by it", page.id));
        }
    }
    for page in &pages {
        if let Some(parent) = &page.parent
            && !ids.contains(parent.as_str())
        {
            return Err(erris::report!(
                "page `{}` hangs under `{}`: no page of the document carries that id",
                page.id,
                parent
            ));
        }
    }
    // The order the run creates in: a page of one array hangs under a page of the same array written before
    // it. A standing page's parent stands too; a trashed page names the parent it came from, which stands
    // outside its entry.
    let mut before: HashSet<&str> = HashSet::with_capacity(demo.pages.len());
    for page in &demo.pages {
        if let Some(parent) = &page.parent
            && !before.contains(parent.as_str())
        {
            return Err(erris::report!(
                "page `{}` stands before its parent `{}` in the document: the seed creates in that order",
                page.id,
                parent
            ));
        }
        before.insert(page.id.as_str());
    }
    for entry in &demo.trash {
        let held: HashSet<&str> = entry.pages.iter().map(|page| page.id.as_str()).collect();
        if !held.contains(entry.root.as_str()) {
            return Err(erris::report!(
                "the trash entry rooted at `{}` holds no such page: the seed has nothing to mark",
                entry.root
            ));
        }
        let mut before: HashSet<&str> = HashSet::with_capacity(entry.pages.len());
        for page in &entry.pages {
            let under = page.parent.as_deref().filter(|parent| held.contains(*parent)).unwrap_or_default();
            if !under.is_empty() && !before.contains(under) {
                return Err(erris::report!(
                    "the trashed page `{}` stands before the page `{}` it hangs under: the seed creates in \
                     that order",
                    page.id,
                    under
                ));
            }
            before.insert(page.id.as_str());
        }
    }
    Ok(())
}
