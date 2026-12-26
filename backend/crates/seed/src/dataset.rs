//! The demo as data: offidia's own document, whole, with offidia's English dictionary beside it.
//!
//! `offidia/doc.json` is offidia's `src/doc.json` byte for byte and `offidia/en.json` is offidia's
//! `src/js/demo-en.js` read once into JSON: `t`, the strings keyed by their Korean original (and by
//! `{id}::{original}` where the same original reads differently in one place), and `assets`, the pictures
//! whose lettering is English. `offidia/LICENSE` is offidia's licence — MIT, github.com/cr545l/offidia at
//! commit `dc03ad6`. The seed writes the pages, icons and blocks offidia's demo shows, in the words offidia
//! itself translates them into; offidia ships no Russian dictionary.
//!
//! offidia's format carries more than Titus has a place for: a block of a type Titus has no block for, a view it
//! does not draw. A run writes what it can and counts what it left behind. A document that means nothing — an id
//! twice, a parent that names no page, a child standing before its parent, a trash entry without its root, the
//! marker page in the trash — is refused here, at the parse, so a run either writes a workspace or writes nothing at
//! all.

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
    /// A page that is a database: its properties and views.
    #[serde(default)]
    pub db: Option<DatabaseIn>,
    /// The values of a database's row, by property id.
    #[serde(default)]
    pub props: Option<serde_json::Map<String, serde_json::Value>>,
    /// Set to `true` on a row that is a template of its database's rows.
    #[serde(default)]
    pub tpl: Option<serde_json::Value>,
}

/// offidia's database, as far as the seed reads it.
#[derive(Debug, Default, Deserialize)]
pub struct DatabaseIn {
    #[serde(default)]
    pub props: Vec<PropertyIn>,
    #[serde(default)]
    pub views: Vec<ViewIn>,
    #[serde(default)]
    pub automations: Vec<AutomationIn>,
    /// Sub-items: the relation saying a row's parent and its other side.
    #[serde(default)]
    pub subitems: Option<SubItemsIn>,
    /// Dependencies: the relation saying what a row waits for, its other side, and how rows move.
    #[serde(default)]
    pub deps: Option<DepsIn>,
    /// How the rows' pages lay out the properties.
    #[serde(default)]
    pub layout: Option<LayoutIn>,
}

/// offidia's sub-items: the pair of relations of a database to itself, the parent's side and the children's.
#[derive(Debug, Default, Deserialize)]
pub struct SubItemsIn {
    #[serde(default)]
    pub parent: Option<String>,
    #[serde(default)]
    pub children: Option<String>,
}

/// offidia's dependencies: the pair of relations of a database to itself, what a row waits for and what waits for it;
/// how rows move (`overlap`, `gap`, `none`), whether weekends are skipped, and the date property that moves.
#[derive(Debug, Default, Deserialize)]
pub struct DepsIn {
    #[serde(default, rename = "blockedBy")]
    pub blocked_by: Option<String>,
    #[serde(default)]
    pub blocking: Option<String>,
    #[serde(default)]
    pub shift: Option<String>,
    #[serde(default)]
    pub weekends: Option<bool>,
    #[serde(default)]
    pub date: Option<String>,
}

/// One automation of offidia's: when it acts, and what it sets.
#[derive(Debug, Deserialize)]
pub struct AutomationIn {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub off: Option<bool>,
    #[serde(default)]
    pub trigger: TriggerIn,
    /// Each `{ prop, value }`, `{ prop, now: true }` or `{ prop, clear: true }`.
    #[serde(default)]
    pub actions: Vec<serde_json::Value>,
}

/// When an automation acts: `add`, a row added; `edit`, a change of `prop`, to `to` when given (an option's id, or a
/// tick).
#[derive(Debug, Default, Deserialize)]
pub struct TriggerIn {
    #[serde(default, rename = "type")]
    pub kind: String,
    #[serde(default)]
    pub prop: Option<String>,
    #[serde(default)]
    pub to: Option<serde_json::Value>,
}

/// offidia's layout of a row's page: the pinned properties in order, whether their names show, how each hides, the
/// first group's order, the named sections with their properties in order, and three switches.
#[derive(Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct LayoutIn {
    pub pin: Vec<String>,
    pub pin_labels: Option<bool>,
    pub hide: HashMap<String, String>,
    pub main: Vec<String>,
    pub sections: Vec<SectionIn>,
    pub panel: Option<bool>,
    pub icons: Option<bool>,
    pub full_width: Option<bool>,
}

/// A named section of a row's page and its properties in order.
#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct SectionIn {
    pub id: String,
    pub name: String,
    pub props: Vec<String>,
}

/// A property of offidia's database: its type and what each type sets beside it.
#[derive(Debug, Deserialize)]
pub struct PropertyIn {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default)]
    pub options: Vec<OptionIn>,
    #[serde(default)]
    pub format: Option<String>,
    /// A formula's text, naming properties by their names.
    #[serde(default)]
    pub expr: Option<String>,
    #[serde(default)]
    pub prefix: Option<String>,
    /// A relation's database, by its page.
    #[serde(default)]
    pub db: Option<String>,
    /// A relation's other side, a property of the related database.
    #[serde(default)]
    pub pair: Option<String>,
    /// A rollup's relation, the related property it reads, and what it works out.
    #[serde(default)]
    pub rel: Option<String>,
    #[serde(default)]
    pub target: Option<String>,
    #[serde(default)]
    pub calc: Option<String>,
    /// A button's label, its colour, and its steps under `steps`.
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub action: Option<serde_json::Value>,
}

/// An option of a select, a multi-select or a status.
#[derive(Debug, Deserialize)]
pub struct OptionIn {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub group: Option<String>,
}

/// A view of offidia's database.
#[derive(Debug, Deserialize)]
pub struct ViewIn {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default)]
    pub sorts: Vec<SortIn>,
    /// Conditions and groups of them, all of which hold.
    #[serde(default)]
    pub filters: Vec<serde_json::Value>,
    #[serde(default)]
    pub hidden: Vec<String>,
    #[serde(default)]
    pub widths: HashMap<String, serde_json::Value>,
    #[serde(default)]
    pub calc: HashMap<String, String>,
    #[serde(default)]
    pub group: Option<String>,
    #[serde(default, rename = "groupCfg")]
    pub group_cfg: Option<GroupIn>,
    /// The property the groups are grouped by again, and how.
    #[serde(default, rename = "subGroup")]
    pub sub_group: Option<String>,
    #[serde(default, rename = "subGroupCfg")]
    pub sub_group_cfg: Option<GroupIn>,
    /// How sub-items show: `parents`, `flat`, or nested when absent.
    #[serde(default)]
    pub sub: Option<String>,
    /// The rows whose sub-items stand open.
    #[serde(default, rename = "subOpen")]
    pub sub_open: Vec<String>,
    #[serde(default)]
    pub date: Option<String>,
    #[serde(default)]
    pub cover: Option<String>,
    #[serde(default)]
    pub card: Option<String>,
    /// A timeline's own settings; offidia writes `null` for none.
    #[serde(default)]
    pub timeline: Option<TimelineIn>,
    /// A chart's own settings.
    #[serde(default)]
    pub chart: Option<ChartIn>,
    /// A form's words and questions.
    #[serde(default)]
    pub form: Option<FormIn>,
    /// A feed's setting.
    #[serde(default)]
    pub feed: Option<FeedIn>,
}

/// A chart's settings, each absent for offidia's default: its kind (bar), the property it counts by (`x`) and a date's
/// unit (`xUnit`, month), whether a status counts by its group (`byGroup`), the number it works out (`y`, `count`) and
/// how (`agg`, sum), the property splitting it (`group`), the order (`sort`, `default`), whether rows without a value
/// count (`omitEmpty`), whether the legend, the values and the grid show (each absent: shown), the palette (`auto`) and
/// the height (medium).
#[derive(Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ChartIn {
    pub kind: Option<String>,
    pub x: Option<String>,
    pub x_unit: Option<String>,
    pub by_group: Option<bool>,
    pub y: Option<String>,
    pub agg: Option<String>,
    pub group: Option<String>,
    pub sort: Option<String>,
    pub omit_empty: Option<bool>,
    pub legend: Option<bool>,
    pub values: Option<bool>,
    pub grid: Option<bool>,
    pub palette: Option<String>,
    pub height: Option<String>,
}

/// A timeline's settings: its scale (`unit`, absent: month), a second date property its bars end on (`end`), whether
/// the table at its left stands (`table`, absent: it does), and the properties that table shows beside the title.
#[derive(Debug, Deserialize)]
pub struct TimelineIn {
    #[serde(default)]
    pub unit: Option<String>,
    #[serde(default)]
    pub end: Option<String>,
    #[serde(default)]
    pub table: Option<bool>,
    #[serde(default)]
    pub cols: Vec<String>,
    /// `false` hides the arrows of dependencies.
    #[serde(default)]
    pub deps: Option<bool>,
}

/// What a form asks: its title, its description and its questions in order, none meaning every property a member
/// fills.
#[derive(Debug, Default, Deserialize)]
pub struct FormIn {
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub desc: String,
    #[serde(default)]
    pub fields: Option<Vec<QuestionIn>>,
}

/// One question of a form: the property it asks, its own words, its note, and whether it must be answered.
#[derive(Debug, Deserialize)]
pub struct QuestionIn {
    pub prop: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub desc: String,
    #[serde(default)]
    pub required: bool,
}

/// A feed's setting: `body` false hides the pages' text.
#[derive(Debug, Default, Deserialize)]
pub struct FeedIn {
    #[serde(default)]
    pub body: Option<bool>,
}

/// One sort of a view.
#[derive(Debug, Deserialize)]
pub struct SortIn {
    pub prop: String,
    #[serde(default)]
    pub desc: bool,
}

/// How a view makes and shows its groups: by what (a date's unit or `relative`, a text's first letter, a status's
/// group), a number's range, their order, empty ones hidden, and the groups folded and hidden by their keys.
#[derive(Debug, Default, Deserialize)]
pub struct GroupIn {
    #[serde(default)]
    pub by: Option<String>,
    #[serde(default)]
    pub step: Option<serde_json::Value>,
    #[serde(default)]
    pub sort: Option<String>,
    #[serde(default, rename = "hideEmpty")]
    pub hide_empty: bool,
    #[serde(default)]
    pub collapsed: Vec<String>,
    #[serde(default)]
    pub hidden: Vec<String>,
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

/// What one run writes: the pages it creates, in the order it creates them.
#[derive(Debug)]
pub struct Plan<'a> {
    /// The standing pages, in `pages` order — a parent always ahead of its children, siblings in order.
    pub standing: Vec<&'a OffidiaPage>,
    /// The trash, entry by entry.
    pub trash: Vec<Trash<'a>>,
}

/// One trash entry as the run writes it.
#[derive(Debug)]
pub struct Trash<'a> {
    /// The page the run sends to the trash once its content is written.
    pub root: &'a OffidiaPage,
    /// The root first, then what was under it: the order they are created in.
    pub pages: Vec<&'a OffidiaPage>,
    /// offidia's id of the parent the root came from — where it would stand restored, and where the seed
    /// hangs it now; none at the top level.
    pub from: Option<&'a str>,
}

/// The pages of `demo` in the order the run creates them: the standing ones as the document lists them, which
/// `validate` has read as parents before children, then each trash entry, its root first.
pub fn plan(demo: &Demo) -> Plan<'_> {
    let trash = demo.trash.iter().filter_map(|entry| {
        // `validate` read every entry as holding its root.
        let root = entry.pages.iter().find(|page| page.id == entry.root)?;
        let below = entry.pages.iter().filter(|page| page.id != entry.root);
        let pages: Vec<&OffidiaPage> = std::iter::once(root).chain(below).collect();
        Some(Trash { root, pages, from: entry.from.as_deref() })
    });
    Plan { standing: demo.pages.iter().collect(), trash: trash.collect() }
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
