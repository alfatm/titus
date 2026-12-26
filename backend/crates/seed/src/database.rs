//! offidia's databases as Titus keeps them (D-052): a database's properties and views, written into its page's
//! document as the web client reads them, and a row's values, written into the row's.
//!
//! offidia keeps both sides of a paired relation and the values of both; Titus keeps the first of a pair and reads the
//! other backwards (D-055), so the second side's values are not written; where offidia's sub-items or dependencies name
//! a pair, the side Titus keeps is the one saying a row's parent or what it waits for, and it carries the role (D-064,
//! D-065). A view a page of offidia's keeps in its database block goes to the database's document under that block's
//! id as its place (D-056). A form's words and questions go to its view's `form` (D-067), a feed's hidden text to its
//! `noBody` (D-068). A button's steps, the automations and the layout of rows' pages are written in Titus's words
//! (D-069, D-070, D-071), a view's grouping each setting under its own key (D-072). What Titus has no place for — a
//! property type or a view kind it does not draw, an automation or a set it cannot carry, a button's step it cannot
//! carry, sub-items or dependencies over relations that are not one pair of the database to itself, a step of a range
//! of numbers it does not offer, and what each member keeps in their own browser (the parents opened, the groups
//! folded) — is left out and counted by [`left_out`].

use crate::dataset::{
    ASSET,
    AutomationIn,
    ChartIn,
    DatabaseIn,
    Demo,
    DepsIn,
    FormIn,
    GroupIn,
    OffidiaPage,
    PropertyIn,
    TimelineIn,
    ViewIn,
    translate,
};
use crate::doc::Reading;
use erris::prelude::*;
use model::values::FileRef;
use serde_json::{Value as Json, json};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use yrs::{Any, Map, MapPrelim, MapRef, TransactionMut};

/// The id of the title's column, offidia's and Titus's alike.
const TITLE: &str = model::values::TITLE_ID;

/// The kinds of view Titus draws, offidia's names and its own alike.
const VIEW_KINDS: [&str; 9] = ["table", "board", "list", "calendar", "gallery", "timeline", "chart", "form", "feed"];

/// A timeline's scales Titus stores; month, the one drawn when none is stored, is written as none (D-063).
const TIMELINE_SCALES: [&str; 4] = ["day", "week", "quarter", "year"];

/// A chart's words Titus stores under each key, offidia's alike; the one drawn when none is stored, offidia's default
/// too, is written as none (D-066).
const CHART_WORDS: [(&str, &[&str]); 5] = [
    ("kind", &["hbar", "line", "donut"]),
    ("unit", &["day", "week", "year"]),
    ("agg", &["avg", "min", "max"]),
    ("sort", &["value_desc", "value_asc", "name_asc", "name_desc"]),
    ("height", &["small", "large"]),
];

/// The words a level of grouping is made by beyond the default (D-072), offidia's alike: a date's unit or how far from
/// today, a text's first letter, a status's group.
const GROUP_BYS: [&str; 6] = ["relative", "day", "week", "year", "alpha", "group"];

/// The sizes of a number's ranges a level of grouping offers (D-072).
const GROUP_STEPS: [i64; 5] = [1, 10, 100, 1000, 10000];

/// offidia's property types read as dates: what a level of grouping counts by its unit, *relative* when none is said.
const DATE_KINDS: [&str; 3] = ["date", "created_time", "last_edited_time"];

/// The property types an automation sets (D-069), offidia's alike.
const SETTABLE: [&str; 10] =
    ["select", "status", "multi_select", "checkbox", "date", "text", "number", "url", "email", "phone"];

/// The most automations a database keeps, and the most properties one sets (D-069).
const AUTOMATIONS_MAX: usize = 50;
const SETS_MAX: usize = 20;

/// The most properties pinned under a row's title, and the most sections of a row's page (D-070).
const PINS_MAX: usize = 15;
const SECTIONS_MAX: usize = 30;

/// One entry of a document's map of maps: the key it stands under, its plain fields, the maps of maps inside it, and
/// the single maps inside it, each under its own id; a button's step and an automation hold their sets by property;
/// `keyed` holds the fields whose key is made from what they say, a view's hidden group.
#[derive(Debug, Clone, PartialEq)]
pub struct Entry {
    pub id: String,
    pub fields: Vec<(&'static str, Any)>,
    pub under: Vec<(&'static str, Vec<Entry>)>,
    pub maps: Vec<Entry>,
    pub sets: Option<Vec<(String, Any)>>,
    pub keyed: Vec<(String, Any)>,
}

/// A database's document beside its title and icon: the entries of its roots `props`, `views`, `automations` and
/// `sections`, and what its root map `page` holds of the layout of rows' pages.
#[derive(Debug, Clone, PartialEq)]
pub struct DatabaseOut {
    pub props: Vec<Entry>,
    pub views: Vec<Entry>,
    pub automations: Vec<Entry>,
    pub sections: Vec<Entry>,
    pub page: Vec<(&'static str, Any)>,
}

/// What stands across the databases of one document, read once.
#[derive(Debug, Default)]
pub struct Book<'a> {
    /// Each database by its page's id.
    databases: HashMap<&'a str, &'a DatabaseIn>,
    /// The other side of a pair to the side that holds the values: the one saying a row's parent or what it waits
    /// for, else the one met first.
    mirrors: HashMap<&'a str, &'a str>,
    /// The views other pages' blocks keep of a database, each with its block's id, by the database's page.
    placed: HashMap<&'a str, Vec<(&'a str, Vec<ViewIn>)>>,
}

impl<'a> Book<'a> {
    /// The databases of `demo`, its trash's among them.
    pub fn read(demo: &'a Demo) -> erris::Result<Self> {
        let mut book = Self::default();
        for page in every_page(demo) {
            if let Some(database) = &page.db {
                book.databases.insert(page.id.as_str(), database);
                // The side that carries a role holds the values, wherever it stands in the pair (D-064, D-065).
                let roled =
                    [parent_pair(database, &page.id), blocked_by_pair(database, &page.id).map(|(pair, _)| pair)];
                for (held, other) in roled.into_iter().flatten() {
                    book.mirrors.insert(other.id.as_str(), held.id.as_str());
                }
                for property in database.props.iter().filter(|property| property.kind == "relation") {
                    let pair = property.pair.as_deref();
                    // A pair met before from its other side makes this one the side read backwards.
                    let own = pair.filter(|pair| !book.mirrors.contains_key(pair));
                    let met = own.filter(|own| book.databases.values().any(|held| holds(held, own, &property.id)));
                    if let Some(own) = met {
                        book.mirrors.insert(property.id.as_str(), own);
                    }
                }
            }
            for block in &page.blocks {
                let field = |key: &str| block.get(key).and_then(Json::as_str);
                let (Some("database"), Some(id), Some(database)) = (field("type"), field("id"), field("db")) else {
                    continue;
                };
                let Some(views) = block.get("views") else {
                    continue;
                };
                let views: Vec<ViewIn> = serde_json::from_value(views.clone())
                    .wrap_report(format_args!("reading the views of the database block `{id}`"))?;
                book.placed.entry(database).or_default().push((id, views));
            }
        }
        Ok(book)
    }

    /// The database `page` is a row of: its parent, when that is one.
    pub fn over(&self, page: &OffidiaPage) -> Option<&'a DatabaseIn> {
        page.parent.as_deref().and_then(|parent| self.databases.get(parent).copied())
    }
}

/// Whether `database` holds the relation `own`, met before `other`: a relation paired with another of its own
/// database meets both sides in one database, the first of them being the one that stands earlier.
fn holds(database: &DatabaseIn, own: &str, other: &str) -> bool {
    let at = |id: &str| database.props.iter().position(|property| property.id == id);
    match (at(own), at(other)) {
        (Some(own), Some(other)) => own < other,
        (Some(_), None) => true,
        (None, _) => false,
    }
}

/// Two relations of `database` (offidia's page `own`) to itself, each the other's side: `a` first.
type Pair<'d> = (&'d PropertyIn, &'d PropertyIn);

/// The relations `a` and `b` of `database` (offidia's page `own`) when they are one pair of it to itself, as offidia's
/// sub-items and dependencies want them.
fn self_pair<'d>(database: &'d DatabaseIn, own: &str, a: Option<&str>, b: Option<&str>) -> Option<Pair<'d>> {
    let find = |id: Option<&str>| {
        let id = id?;
        database
            .props
            .iter()
            .find(|property| property.id == id && property.kind == "relation" && property.db.as_deref() == Some(own))
    };
    let (a, b) = (find(a)?, find(b)?);
    let paired = a.id != b.id && a.pair.as_deref() == Some(b.id.as_str()) && b.pair.as_deref() == Some(a.id.as_str());
    paired.then_some((a, b))
}

/// The relation saying a row's parent and its other side, when offidia's sub-items stand over one pair of the database
/// to itself (D-064).
fn parent_pair<'d>(database: &'d DatabaseIn, own: &str) -> Option<Pair<'d>> {
    let subitems = database.subitems.as_ref()?;
    self_pair(database, own, subitems.parent.as_deref(), subitems.children.as_deref())
}

/// The relation saying what a row waits for, its other side and offidia's settings, when dependencies stand over one
/// pair of the database to itself that is not the parent's: one relation never holds both roles (D-065).
fn blocked_by_pair<'d>(database: &'d DatabaseIn, own: &str) -> Option<(Pair<'d>, &'d DepsIn)> {
    let deps = database.deps.as_ref()?;
    let pair = self_pair(database, own, deps.blocked_by.as_deref(), deps.blocking.as_deref())?;
    let taken = parent_pair(database, own).is_some_and(|(parent, children)| {
        [parent.id.as_str(), children.id.as_str()].iter().any(|id| *id == pair.0.id || *id == pair.1.id)
    });
    (!taken).then_some((pair, deps))
}

/// Every page of the document, the trash's after the standing ones.
fn every_page(demo: &Demo) -> impl Iterator<Item = &OffidiaPage> {
    demo.pages.iter().chain(demo.trash.iter().flat_map(|entry| &entry.pages))
}

/// The assets the document's rows name as their files, by id: what the run uploads before it writes a row.
pub fn row_files(demo: &Demo) -> BTreeSet<&str> {
    let values = every_page(demo).filter_map(|page| page.props.as_ref()).flat_map(|props| props.values());
    let files = values.filter_map(Json::as_array).flatten();
    files.filter_map(|file| file.get("src").and_then(Json::as_str)).filter_map(|src| src.strip_prefix(ASSET)).collect()
}

/// The type Titus calls offidia's `kind` by; `None` for one it has none for.
fn property_type(kind: &str) -> Option<&str> {
    match kind {
        "text" | "number" | "checkbox" | "select" | "multi_select" | "status" | "date" | "url" | "email" | "phone"
        | "files" | "relation" | "formula" | "rollup" | "button" => Some(kind),
        "unique_id" => Some("row_number"),
        "created_time" => Some("created_at"),
        "last_edited_time" => Some("edited_at"),
        _other => None,
    }
}

/// What of the database `page` Titus has none for, each by its name and how many: the property types and view kinds
/// it does not draw, the views placed in other pages among them; a button's step, an automation or one of its sets it
/// cannot carry; sub-items or dependencies over relations that are not one pair of the database to itself; a step of a
/// range it does not offer, the second level's own *hide empty*; and what is each member's own in Titus, the parents a
/// view keeps open and the groups it keeps folded.
pub fn left_out(page: &OffidiaPage, book: &Book<'_>) -> BTreeMap<String, usize> {
    let mut left: BTreeMap<String, usize> = BTreeMap::new();
    let Some(database) = &page.db else {
        return left;
    };
    let mut count = |what: String, many: usize| {
        if many > 0 {
            let held = left.entry(what).or_insert(0);
            *held = held.saturating_add(many);
        }
    };
    for property in &database.props {
        let known = property.kind == TITLE || property_type(&property.kind).is_some();
        count(format!("{} property", property.kind), usize::from(!known));
    }
    let placed = book.placed.get(page.id.as_str()).into_iter().flatten().flat_map(|(_block, views)| views);
    for view in database.views.iter().chain(placed) {
        let known = VIEW_KINDS.contains(&view.kind.as_str());
        count(format!("{} view", view.kind), usize::from(!known));
        if !known {
            continue;
        }
        count("open parent".to_string(), view.sub_open.len());
        let levels = [view.group_cfg.as_ref(), view.sub_group_cfg.as_ref()];
        count("folded group".to_string(), levels.iter().flatten().map(|cfg| cfg.collapsed.len()).sum());
        let steps = levels.iter().flatten().filter_map(|cfg| cfg.step.as_ref());
        count("group setting".to_string(), steps.filter(|step| step_in(step).is_none()).count());
        let first = view.group_cfg.as_ref().is_some_and(|cfg| cfg.hide_empty);
        let second = view.sub_group_cfg.as_ref().is_some_and(|cfg| cfg.hide_empty);
        count("group setting".to_string(), usize::from(subgroup_of(view, database).is_some() && first != second));
    }
    for property in database.props.iter().filter(|property| property.kind == "button") {
        let steps = steps_in(property);
        let kept = steps.iter().filter(|step| step_of(step, steps, database, &page.id, book, None).is_some()).count();
        count("button step".to_string(), steps.len().saturating_sub(kept));
    }
    for (at, automation) in database.automations.iter().enumerate() {
        let read = (at < AUTOMATIONS_MAX).then(|| automation_of(automation, database, book)).flatten();
        match read {
            Some(read) => count("automation set".to_string(), read.left),
            None => count("automation".to_string(), 1),
        }
    }
    count(
        "sub-items".to_string(),
        usize::from(database.subitems.is_some() && parent_pair(database, &page.id).is_none()),
    );
    let deps = database.deps.is_some() && blocked_by_pair(database, &page.id).is_none();
    count("dependencies".to_string(), usize::from(deps));
    left
}

/// The database `page` holds as its document stores it, its names translated; `None` for a page that is none.
pub fn database_of(page: &OffidiaPage, book: &Book<'_>, reading: &Reading<'_>) -> erris::Result<Option<DatabaseOut>> {
    let Some(database) = &page.db else {
        return Ok(None);
    };
    let mut layout = layout_of(database, reading)?;
    let mut props: Vec<Entry> = Vec::with_capacity(database.props.len());
    let mut keys = Keys::default();
    for property in &database.props {
        let name = translate(reading.english, &property.id, &property.name);
        if property.kind == TITLE {
            // The entry under the title's id renames its column and is nothing else.
            props.push(Entry {
                id: TITLE.to_string(),
                fields: vec![("name", Any::from(name))],
                under: Vec::new(),
                maps: Vec::new(),
                sets: None,
                keyed: Vec::new(),
            });
            continue;
        }
        let Some(kind) = property_type(&property.kind) else {
            continue;
        };
        let mut fields = vec![("name", Any::from(name)), ("type", Any::from(kind)), ("pos", Any::from(keys.next()?))];
        fields.extend(settings_of(property, database, book, reading)?);
        fields.extend(role_of(property, database, &page.id));
        fields.extend(layout.places.remove(property.id.as_str()).into_iter().flatten());
        let mut options: Vec<Entry> = Vec::with_capacity(property.options.len());
        let mut keys = Keys::default();
        for option in &property.options {
            let name = translate(reading.english, &option.id, &option.name);
            let mut fields = vec![("name", Any::from(name)), ("pos", Any::from(keys.next()?))];
            // `default` is offidia's word for no colour.
            let color = option.color.as_deref().filter(|color| *color != "default");
            fields.extend(color.map(|color| ("color", Any::from(color))));
            fields.extend(option.group.as_deref().map(|group| ("group", Any::from(group))));
            options.push(Entry {
                id: option.id.clone(),
                fields,
                under: Vec::new(),
                maps: Vec::new(),
                sets: None,
                keyed: Vec::new(),
            });
        }
        let mut under = if options.is_empty() { Vec::new() } else { vec![("options", options)] };
        if property.kind == "button" {
            let (settings, steps) = button_of(property, database, &page.id, book, reading)?;
            fields.extend(settings);
            // the map of steps stands from the start, as the web client makes it with the property
            under.push(("steps", steps));
        }
        props.push(Entry { id: property.id.clone(), fields, under, maps: Vec::new(), sets: None, keyed: Vec::new() });
    }
    let mut views: Vec<Entry> = Vec::new();
    let mut keys = Keys::default();
    let own = database.views.iter().map(|view| (None, view));
    let placed = book.placed.get(page.id.as_str()).into_iter().flatten();
    let placed = placed.flat_map(|(block, views)| views.iter().map(move |view| (Some(*block), view)));
    for (set, view) in own.chain(placed) {
        if VIEW_KINDS.contains(&view.kind.as_str()) {
            views.push(view_of(view, set, keys.next()?, database, &page.id, reading)?);
        }
    }
    let mut automations: Vec<Entry> = Vec::new();
    let mut keys = Keys::default();
    for automation in database.automations.iter().take(AUTOMATIONS_MAX) {
        let Some(read) = automation_of(automation, database, book) else {
            continue;
        };
        let name = translate(reading.english, &automation.id, &automation.name);
        let mut fields = vec![("name", Any::from(name)), ("pos", Any::from(keys.next()?))];
        fields.extend(read.fields);
        let (id, sets) = (automation.id.clone(), Some(read.sets));
        automations.push(Entry { id, fields, under: Vec::new(), maps: Vec::new(), sets, keyed: Vec::new() });
    }
    Ok(Some(DatabaseOut { props, views, automations, sections: layout.sections, page: layout.page }))
}

/// The role a relation carries, as the web client reads it: `parent` on the side saying a row's parent (D-064);
/// `blocked_by` on the side saying what a row waits for, with offidia's settings beside it, `overlap` (the default)
/// written as none, weekends only when skipped, the date that moves only when it is a date property (D-065).
fn role_of(property: &PropertyIn, database: &DatabaseIn, own: &str) -> Fields {
    let mut fields: Fields = Vec::new();
    let parent = parent_pair(database, own).map(|(parent, _children)| parent.id.as_str());
    if parent == Some(property.id.as_str()) {
        fields.push(("role", Any::from("parent")));
    }
    let Some(((held, _blocking), deps)) = blocked_by_pair(database, own) else {
        return fields;
    };
    if held.id != property.id {
        return fields;
    }
    fields.push(("role", Any::from("blocked_by")));
    let shift = deps.shift.as_deref().filter(|shift| matches!(*shift, "gap" | "none"));
    fields.extend(shift.map(|shift| ("shift", Any::from(shift))));
    fields.extend((deps.weekends == Some(true)).then(|| ("weekends", Any::from(true))));
    let dates = deps.date.as_deref().filter(|date| database.props.iter().any(|p| p.id == *date && p.kind == "date"));
    fields.extend(dates.map(|dates| ("dates", Any::from(dates))));
    fields
}

/// An automation of offidia's in Titus's words (D-069): its *when* and *off*, its sets by property, and how many of
/// offidia's sets it could not carry.
struct AutomationOut {
    fields: Fields,
    sets: Vec<(String, Any)>,
    left: usize,
}

/// `automation` as the database's document keeps it: a change of a property under `on`, `prop` and `to` (an option's
/// id or a tick), a row added under none; `off` only when off; each set Titus can write, at most `SETS_MAX`. `None`
/// when its *when* cannot be carried: an id in no shape, a property Titus does not write or that a member writes into
/// other rows (the other side of a relation, D-055), worked out, or a value changed to on a type that names none or of
/// an option that is not there.
fn automation_of(automation: &AutomationIn, database: &DatabaseIn, book: &Book<'_>) -> Option<AutomationOut> {
    if !model::values::is_id(&automation.id) {
        return None;
    }
    let mut fields: Fields = Vec::new();
    fields.extend((automation.off == Some(true)).then(|| ("off", Any::from(true))));
    let trigger = &automation.trigger;
    if trigger.kind == "edit" {
        let prop = trigger.prop.as_deref()?;
        let property = database.props.iter().find(|property| property.id == prop)?;
        let computed = ["formula", "rollup", "unique_id", "created_time", "last_edited_time", "button"];
        let written = property.kind == TITLE
            || (property_type(&property.kind).is_some()
                && !computed.contains(&property.kind.as_str())
                && !book.mirrors.contains_key(prop));
        if !written {
            return None;
        }
        fields.extend([("on", Any::from("edit")), ("prop", Any::from(prop))]);
        match (&trigger.to, property.kind.as_str()) {
            (None, _any) => {}
            (Some(Json::Bool(ticked)), "checkbox") => fields.push(("to", Any::from(*ticked))),
            (Some(Json::String(option)), "select" | "status") if property.options.iter().any(|o| o.id == *option) => {
                fields.push(("to", Any::from(option.as_str())));
            }
            _other => return None,
        }
    }
    let mut sets: Vec<(String, Any)> = Vec::new();
    for action in &automation.actions {
        let prop = action.get("prop").and_then(Json::as_str).unwrap_or_default();
        let into = database.props.iter().find(|property| property.id == prop);
        let to = into.and_then(|into| automation_set(action, into));
        let fresh = !sets.iter().any(|(held, _to)| held == prop);
        if let (Some(to), true, true) = (to, fresh, sets.len() < SETS_MAX) {
            sets.push((prop.to_string(), any_of(&to)));
        }
    }
    let left = automation.actions.len().saturating_sub(sets.len());
    Some(AutomationOut { fields, sets, left })
}

/// One action of offidia's as an automation's set (D-069): `{ clear }`, `{ today }` for a date's *now*, or `{ value }`
/// as a row stores it; `None` for a type Titus does not set or a value its shape refuses, an option that is not there
/// among them.
fn automation_set(action: &Json, into: &PropertyIn) -> Option<Json> {
    if !SETTABLE.contains(&into.kind.as_str()) {
        return None;
    }
    let clear = json!({ "clear": true });
    if action.get("clear") == Some(&Json::Bool(true)) {
        return Some(clear);
    }
    if action.get("now") == Some(&Json::Bool(true)) {
        return (into.kind == "date").then(|| json!({ "today": true }));
    }
    let raw = action.get("value")?;
    let option = |id: &str| into.options.iter().any(|option| option.id == id);
    let value = match (into.kind.as_str(), raw) {
        ("select" | "status", Json::String(id)) if id.is_empty() => return Some(clear),
        ("select" | "status", Json::String(id)) if option(id) => json!({ "options": [id] }),
        ("multi_select", Json::Array(ids)) if ids.is_empty() => return Some(clear),
        ("multi_select", Json::Array(ids)) if ids.iter().all(|id| id.as_str().is_some_and(option)) => {
            json!({ "options": ids })
        }
        ("checkbox", Json::Bool(false)) => return Some(clear),
        ("checkbox", Json::Bool(true)) => json!({ "check": true }),
        ("number", Json::Number(number)) => json!({ "number": number }),
        ("date" | "text" | "url" | "email" | "phone", Json::String(text)) if text.is_empty() => return Some(clear),
        ("date", Json::String(day)) => json!({ "date": day }),
        ("text" | "url" | "email" | "phone", Json::String(text)) => json!({ "text": text }),
        _other => return None,
    };
    model::values::read(&into.id, &value).is_some().then(|| json!({ "value": value }))
}

/// The layout of rows' pages as Titus keeps it (D-070): each property's group, its order there and how it hides, by
/// the property's id; the sections in order; the switches of the root map `page`.
#[derive(Debug, Default)]
struct LayoutOut {
    places: HashMap<String, Fields>,
    sections: Vec<Entry>,
    page: Fields,
}

/// offidia's layout of rows' pages in Titus's words: the pinned (at most `PINS_MAX`), the sections' (at most
/// `SECTIONS_MAX`) and then the first group's properties each placed and ordered as offidia lists them, a property
/// named twice taking its first place, as offidia reads it; *hide when empty* and *always*; the switches each only
/// when it is not the default. A property Titus does not write takes no place; a section's id in no shape of Titus's
/// is drawn anew.
fn layout_of(database: &DatabaseIn, reading: &Reading<'_>) -> erris::Result<LayoutOut> {
    let mut out = LayoutOut::default();
    let Some(layout) = &database.layout else {
        return Ok(out);
    };
    let written = |id: &str| {
        database
            .props
            .iter()
            .any(|property| property.id == id && property.kind != TITLE && property_type(&property.kind).is_some())
    };
    let mut used: BTreeSet<&str> = BTreeSet::new();
    let mut groups: Vec<(Option<String>, Vec<&str>)> =
        vec![(Some("pin".to_string()), take(&layout.pin, PINS_MAX, &mut used, written))];
    let mut sections_keys = Keys::default();
    let mut ids: BTreeSet<String> = BTreeSet::new();
    for (at, section) in layout.sections.iter().take(SECTIONS_MAX).enumerate() {
        let drawn = format!("section-{}", at.saturating_add(1));
        let id =
            if model::values::is_id(&section.id) && !ids.contains(&section.id) { section.id.clone() } else { drawn };
        ids.insert(id.clone());
        let name = translate(reading.english, &section.id, &section.name);
        let fields = vec![("name", Any::from(name)), ("pos", Any::from(sections_keys.next()?))];
        out.sections.push(Entry {
            id: id.clone(),
            fields,
            under: Vec::new(),
            maps: Vec::new(),
            sets: None,
            keyed: Vec::new(),
        });
        groups.push((Some(id), take(&section.props, usize::MAX, &mut used, written)));
    }
    groups.push((None, take(&layout.main, usize::MAX, &mut used, written)));
    for (place, members) in groups {
        let mut keys = Keys::default();
        for id in members {
            let mut fields: Fields = Vec::new();
            fields.extend(place.as_deref().map(|place| ("place", Any::from(place))));
            fields.push(("rowPos", Any::from(keys.next()?)));
            out.places.insert(id.to_string(), fields);
        }
    }
    for (id, hide) in &layout.hide {
        let hides = matches!(hide.as_str(), "empty" | "always") && written(id);
        if hides {
            out.places.entry(id.clone()).or_default().push(("hide", Any::from(hide.as_str())));
        }
    }
    let switches = [
        ("pin_names", layout.pin_labels == Some(false), false),
        ("row_icons", layout.icons == Some(false), false),
        ("row_side", layout.panel == Some(true), true),
        ("row_wide", layout.full_width == Some(true), true),
    ];
    out.page.extend(
        switches.into_iter().filter(|(_key, set, _stored)| *set).map(|(key, _set, stored)| (key, Any::from(stored))),
    );
    Ok(out)
}

/// Of `ids`, at most `max` that `written` admits and no group took before, in order; each taken is marked `used`.
fn take<'l>(
    ids: &'l [String],
    max: usize,
    used: &mut BTreeSet<&'l str>,
    written: impl Fn(&str) -> bool,
) -> Vec<&'l str> {
    let mut kept: Vec<&str> = Vec::new();
    for id in ids {
        let free = kept.len() < max && written(id) && !used.contains(id.as_str());
        if free {
            used.insert(id.as_str());
            kept.push(id.as_str());
        }
    }
    kept
}

/// What a property carries beside its name, type and options, under Titus's names.
fn settings_of(
    property: &PropertyIn,
    database: &DatabaseIn,
    book: &Book<'_>,
    reading: &Reading<'_>,
) -> erris::Result<Vec<(&'static str, Any)>> {
    let mut fields: Vec<(&'static str, Any)> = Vec::new();
    // offidia's currencies by the codes Titus stores them under.
    let format = match property.format.as_deref() {
        Some("percent") => Some("percent"),
        Some("comma") => Some("comma"),
        Some("won") => Some("krw"),
        Some("dollar") => Some("usd"),
        _other => None,
    };
    fields.extend(format.map(|format| ("format", Any::from(format))));
    match property.kind.as_str() {
        "relation" => {
            let database = property.db.as_deref().and_then(|database| reading.pages.get(database));
            let database =
                database.ok_or_report(format_args!("the relation `{}` names no database the run made", property.id))?;
            fields.push(("target", Any::from(database.to_string())));
            let mirror = book.mirrors.get(property.id.as_str());
            fields.extend(mirror.map(|own| ("mirror", Any::from(*own))));
        }
        "formula" => {
            let expr = property.expr.as_deref().unwrap_or_default();
            fields.push(("expr", Any::from(expr_of(property, expr, database, reading))));
        }
        "rollup" => {
            fields.extend(property.rel.as_deref().map(|relation| ("relation", Any::from(relation))));
            fields.extend(property.target.as_deref().map(|of| ("of", Any::from(of))));
            // offidia's `count` is the related rows counted: Titus's calculation of that name counts them.
            let calc = property.calc.as_deref().map(|calc| if calc == "count" { "count_all" } else { calc });
            fields.extend(calc.map(|calc| ("calc", Any::from(calc))));
        }
        "unique_id" => fields.extend(property.prefix.as_deref().map(|prefix| ("prefix", Any::from(prefix)))),
        _other => {}
    }
    Ok(fields)
}

/// A formula as Titus stores it (D-057): offidia's text in English, each `prop("Name")` naming its property by id.
fn expr_of(property: &PropertyIn, expr: &str, database: &DatabaseIn, reading: &Reading<'_>) -> String {
    let mut text = translate(reading.english, &property.id, expr);
    for named in &database.props {
        let name = translate(reading.english, &named.id, &named.name);
        text = text.replace(&format!("prop(\"{name}\")"), &format!("prop(\"#{}\")", named.id));
    }
    text
}

/// An entry's plain fields, each under its key.
type Fields = Vec<(&'static str, Any)>;

/// A button's steps as offidia keeps them, under its action.
fn steps_in(property: &PropertyIn) -> &[Json] {
    let steps = property.action.as_ref().and_then(|action| action.get("steps")).and_then(Json::as_array);
    steps.map(Vec::as_slice).unwrap_or_default()
}

/// A button's label and colour, and each step Titus carries as the database's document stores it (D-071): its kind,
/// its order key, its settings in Titus's words, its sets in a map by property.
fn button_of(
    property: &PropertyIn,
    database: &DatabaseIn,
    own: &str,
    book: &Book<'_>,
    reading: &Reading<'_>,
) -> erris::Result<(Fields, Vec<Entry>)> {
    let mut fields: Vec<(&'static str, Any)> = Vec::new();
    let label = property.label.as_deref().filter(|label| !label.is_empty());
    fields.extend(label.map(|label| ("label", Any::from(translate(reading.english, &property.id, label)))));
    // `default` is offidia's word for no colour.
    let color = property.color.as_deref().filter(|color| *color != "default");
    fields.extend(color.map(|color| ("color", Any::from(color))));
    let steps = steps_in(property);
    let mut entries: Vec<Entry> = Vec::new();
    let mut keys = Keys::default();
    for step in steps {
        let Some(read) = step_of(step, steps, database, own, book, Some(reading)) else {
            continue;
        };
        let mut fields = vec![("pos", Any::from(keys.next()?))];
        fields.extend(read.fields);
        entries.push(Entry {
            id: read.id,
            fields,
            under: Vec::new(),
            maps: Vec::new(),
            sets: read.sets,
            keyed: Vec::new(),
        });
    }
    Ok((fields, entries))
}

/// A step of offidia's in Titus's words: its id, its settings, and for an edit or a row added its sets by property.
struct StepOut {
    id: String,
    fields: Vec<(&'static str, Any)>,
    sets: Option<Vec<(String, Any)>>,
}

/// `step` of a button standing in `here` (offidia's page `own`), among `steps`, as Titus keeps it; `None` for a step
/// Titus cannot carry: a kind it has none for, rows chosen by offidia's conditions, a database or a step it names that
/// is not there, a set it cannot write. Without `reading` the step is only judged, its pages not turned into Titus's.
fn step_of(
    step: &Json,
    steps: &[Json],
    here: &DatabaseIn,
    own: &str,
    book: &Book<'_>,
    reading: Option<&Reading<'_>>,
) -> Option<StepOut> {
    let text = |key: &str| step.get(key).and_then(Json::as_str).unwrap_or_default();
    let id = text("id");
    if !model::values::is_id(id) {
        return None;
    }
    // A page of the document as the run made it; judged alone, any page the document names.
    let page = |offidia: &str| -> Option<String> {
        match reading {
            Some(reading) => reading.pages.get(offidia).map(ToString::to_string),
            None => (!offidia.is_empty()).then(|| offidia.to_string()),
        }
    };
    // Another database by its page, written by its Titus page; this one written as none.
    let database = |db: &str, fields: &mut Vec<(&'static str, Any)>| -> Option<&DatabaseIn> {
        if db == own {
            return Some(here);
        }
        let held = book.databases.get(db).copied()?;
        fields.push(("db", Any::from(page(db)?)));
        Some(held)
    };
    let made_db = |from: &str| -> Option<&str> {
        let made = steps.iter().find(|one| one.get("id").and_then(Json::as_str) == Some(from))?;
        (made.get("type").and_then(Json::as_str) == Some("add"))
            .then(|| made.get("db").and_then(Json::as_str))
            .flatten()
    };
    let mut fields: Vec<(&'static str, Any)> = Vec::new();
    let kind = text("type");
    let into = match kind {
        "edit" | "icon" => {
            fields.push(("kind", Any::from(kind)));
            match text("target") {
                "made" => {
                    let from = text("from");
                    fields.extend([("target", Any::from("made")), ("from", Any::from(from))]);
                    let db = made_db(from)?;
                    if db == own { Some(here) } else { Some(book.databases.get(db).copied()?) }
                }
                "rel" => {
                    let rel =
                        here.props.iter().find(|property| property.id == text("rel") && property.kind == "relation")?;
                    fields.extend([("target", Any::from("rel")), ("rel", Any::from(rel.id.as_str()))]);
                    let db = rel.db.as_deref()?;
                    if db == own { Some(here) } else { Some(book.databases.get(db).copied()?) }
                }
                "db" => {
                    let chosen =
                        step.get("where").and_then(Json::as_array).is_some_and(|conditions| !conditions.is_empty());
                    if chosen {
                        return None;
                    }
                    fields.push(("target", Any::from("db")));
                    Some(database(text("db"), &mut fields)?)
                }
                _this => {
                    fields.push(("target", Any::from("this")));
                    Some(here)
                }
            }
        }
        "add" => {
            fields.push(("kind", Any::from("add")));
            Some(database(text("db"), &mut fields)?)
        }
        "open" => {
            fields.push(("kind", Any::from("open")));
            match text("target") {
                "made" => fields.extend([("target", Any::from("made")), ("from", Any::from(text("from")))]),
                "page" => fields.extend([("target", Any::from("page")), ("page", Any::from(page(text("page"))?))]),
                "url" => {
                    fields.extend([("target", Any::from("url")), ("url", Any::from(template_of(text("url"), here)))])
                }
                _this => fields.push(("target", Any::from("this"))),
            }
            fields.extend((text("how") == "full").then(|| ("how", Any::from("page"))));
            None
        }
        "confirm" => {
            fields.push(("kind", Any::from("ask")));
            for key in ["text", "ok", "cancel"] {
                let said = text(key);
                let said = reading.map_or_else(|| said.to_string(), |reading| translate(reading.english, id, said));
                fields.extend((!said.is_empty()).then(|| (key, Any::from(said))));
            }
            None
        }
        _other => return None,
    };
    if kind == "icon" {
        fields.extend((!text("icon").is_empty()).then(|| ("icon", Any::from(text("icon")))));
        return Some(StepOut { id: id.to_string(), fields, sets: None });
    }
    let Some(into) = into else {
        return Some(StepOut { id: id.to_string(), fields, sets: None });
    };
    let mut sets: Vec<(String, Any)> = Vec::new();
    for set in step.get("sets").and_then(Json::as_array).map(Vec::as_slice).unwrap_or_default() {
        let (prop, to) = set_of(set, into, here, page)?;
        sets.push((prop, any_of(&to)));
    }
    Some(StepOut { id: id.to_string(), fields, sets: Some(sets) })
}

/// One set of offidia's as Titus writes it into a property of `into` (D-071), a text's `{{Name}}` and a formula's
/// `prop("Name")` naming a property of `here` by id; the related rows as `page` gives them. `None` for what Titus
/// cannot write: a person (offidia's members are not carried), a property it does not set, a value its shape refuses.
fn set_of(
    set: &Json,
    into: &DatabaseIn,
    here: &DatabaseIn,
    page: impl Fn(&str) -> Option<String>,
) -> Option<(String, Json)> {
    let text = |key: &str| set.get(key).and_then(Json::as_str).unwrap_or_default();
    let prop = text("prop");
    let kind = into.props.iter().find(|property| property.id == prop).map(|property| property.kind.as_str())?;
    let list = matches!(kind, "multi_select" | "relation");
    let mode = Some(text("mode")).filter(|mode| list && matches!(*mode, "add" | "remove" | "toggle"));
    let moded = |mut to: Json| {
        if let (Some(mode), Some(fields)) = (mode, to.as_object_mut()) {
            fields.insert("mode".to_string(), json!(mode));
        }
        to
    };
    let to = match text("src") {
        "clear" => json!({ "clear": true }),
        "today" if kind == "date" => json!({ "today": true }),
        "now" if kind == "date" => json!({ "now": true }),
        "this" if kind == "relation" => moded(json!({ "self": true })),
        "made" if kind == "relation" => moded(json!({ "made": text("from") })),
        "copy" if here.props.iter().any(|property| property.id == text("copy")) => json!({ "copy": text("copy") }),
        "fx" => json!({ "formula": formula_of(text("fx"), here) }),
        "" => moded(value_of(set.get("value").unwrap_or(&Json::Null), kind, here, &page)?),
        _other => return None,
    };
    let value = to.get("value");
    let admitted = value.is_none_or(|value| prop == TITLE || model::values::read(prop, value).is_some());
    admitted.then(|| (prop.to_string(), to))
}

/// offidia's value of a set (D-071's words): a checkbox's `true`, `false` or `toggle`; a number, `+n`, `-n` or `=-n`; a
/// day, `today` or `now`; an option's id; a list of ids; a text.
fn value_of(raw: &Json, kind: &str, here: &DatabaseIn, page: impl Fn(&str) -> Option<String>) -> Option<Json> {
    let said = match raw {
        Json::Number(number) => number.to_string(),
        Json::Bool(flag) => flag.to_string(),
        other => other.as_str().unwrap_or_default().trim().to_string(),
    };
    let clear = json!({ "clear": true });
    let ids = || -> Vec<String> {
        match raw {
            Json::Array(items) => items.iter().filter_map(Json::as_str).map(ToString::to_string).collect(),
            Json::String(one) if !one.is_empty() => vec![one.clone()],
            _other => Vec::new(),
        }
    };
    let to = match kind {
        "checkbox" => {
            match said.as_str() {
                "toggle" => json!({ "flip": true }),
                "false" => clear,
                _true => json!({ "value": { "check": true } }),
            }
        }
        "number" if said.is_empty() => clear,
        "number" => {
            let (by, figure) = if let Some(rest) = said.strip_prefix('+') {
                (Some(1.0), rest)
            } else if let Some(rest) = said.strip_prefix('-') {
                (Some(-1.0), rest)
            } else {
                (None, said.strip_prefix('=').unwrap_or(&said))
            };
            let figure: f64 = figure.trim().parse().ok()?;
            match by {
                Some(sign) => json!({ "plus": sign * figure }),
                None => json!({ "value": { "number": figure } }),
            }
        }
        "date" => {
            match said.as_str() {
                "" | "clear" => clear,
                "now" => json!({ "now": true }),
                "today" => json!({ "today": true }),
                day => json!({ "value": { "date": day } }),
            }
        }
        "select" | "status" if said.is_empty() => clear,
        "select" | "status" => json!({ "value": { "options": [said] } }),
        "multi_select" => json!({ "value": { "options": ids() } }),
        "relation" => {
            let rows: Option<Vec<String>> = ids().iter().map(|row| page(row)).collect();
            json!({ "value": { "rows": rows? } })
        }
        "title" | "text" | "url" | "email" | "phone" if said.is_empty() => clear,
        "title" | "text" | "url" | "email" | "phone" => json!({ "value": { "text": template_of(&said, here) } }),
        _other => return None,
    };
    Some(to)
}

/// A text of offidia's, each `{{Name}}` of a property of `here` written `{{#<id>}}`.
fn template_of(text: &str, here: &DatabaseIn) -> String {
    let mut text = text.to_string();
    for named in &here.props {
        text = text.replace(&format!("{{{{{}}}}}", named.name), &format!("{{{{#{}}}}}", named.id));
    }
    text
}

/// A formula of offidia's over the pressed row, each `prop("Name")` of a property of `here` naming it by id.
fn formula_of(text: &str, here: &DatabaseIn) -> String {
    let mut text = text.to_string();
    for named in &here.props {
        text = text.replace(&format!("prop(\"{}\")", named.name), &format!("prop(\"#{}\")", named.id));
    }
    text
}

/// One view as the database's document stores it, at `pos`, belonging to the place `set` (none: the database's own).
fn view_of(
    view: &ViewIn,
    set: Option<&str>,
    pos: String,
    database: &DatabaseIn,
    own: &str,
    reading: &Reading<'_>,
) -> erris::Result<Entry> {
    let name = translate(reading.english, &view.id, &view.name);
    let mut fields = vec![("name", Any::from(name)), ("kind", Any::from(view.kind.as_str())), ("pos", Any::from(pos))];
    fields.extend(set.map(|set| ("set", Any::from(set))));
    let named =
        [("group", &view.group), ("date", &view.date), ("cover", &view.cover), ("card", &view.card)].into_iter();
    fields.extend(named.filter_map(|(key, value)| value.as_deref().map(|value| (key, Any::from(value)))));
    let hide_empty = view.group_cfg.as_ref().is_some_and(|cfg| cfg.hide_empty);
    fields.extend(hide_empty.then(|| ("hideEmpty", Any::from(true))));
    let mut keyed: Vec<(String, Any)> = Vec::new();
    let first = view.group.as_deref().map(|by| grouping_of(GROUP_KEYS, by, view.group_cfg.as_ref(), database));
    let second = subgroup_of(view, database).map(|by| {
        fields.push(("subgroup", Any::from(by)));
        grouping_of(SUBGROUP_KEYS, by, view.sub_group_cfg.as_ref(), database)
    });
    for (settings, hidden) in first.into_iter().chain(second) {
        fields.extend(settings);
        keyed.extend(hidden);
    }
    // how a view shows sub-items, only while they stand (D-064)
    let sub = view.sub.as_deref().filter(|sub| matches!(*sub, "parents" | "flat"));
    fields.extend(sub.filter(|_sub| parent_pair(database, own).is_some()).map(|sub| ("sub", Any::from(sub))));
    let timeline = view.timeline.as_ref().filter(|_timeline| view.kind == "timeline");
    fields.extend(timeline.map(|timeline| timeline_of(view, timeline, database)).into_iter().flatten());
    // a timeline's arrows hidden, only while dependencies stand (D-065)
    let no_deps = timeline.is_some_and(|timeline| timeline.deps == Some(false));
    fields.extend((no_deps && blocked_by_pair(database, own).is_some()).then(|| ("noDeps", Any::from(true))));
    let no_body = view.feed.as_ref().is_some_and(|feed| feed.body == Some(false));
    fields.extend(no_body.then(|| ("noBody", Any::from(true))));
    if !view.filters.is_empty() {
        let items: Vec<Json> = view.filters.iter().map(filter_of).collect();
        fields.push(("filter", any_of(&json!({ "op": "and", "items": items }))));
    }
    if !view.sorts.is_empty() {
        let sorts: Vec<Json> = view
            .sorts
            .iter()
            .map(
                |sort| {
                    if sort.desc { json!({ "prop": sort.prop, "desc": true }) } else { json!({ "prop": sort.prop }) }
                },
            )
            .collect();
        fields.push(("sorts", any_of(&Json::Array(sorts))));
    }
    let mut cols: Vec<Entry> = Vec::new();
    for property in &database.props {
        let known = property.kind == TITLE || property_type(&property.kind).is_some();
        let mut fields: Vec<(&'static str, Any)> = Vec::new();
        fields.extend(view.hidden.contains(&property.id).then(|| ("hidden", Any::from(true))));
        fields.extend(view.widths.get(&property.id).map(|width| ("width", any_of(width))));
        fields.extend(view.calc.get(&property.id).map(|calc| ("calc", Any::from(calc.as_str()))));
        let side = property.kind != TITLE && timeline.is_some_and(|timeline| timeline.cols.contains(&property.id));
        fields.extend(side.then(|| ("side", Any::from(true))));
        if known && !fields.is_empty() {
            cols.push(Entry {
                id: property.id.clone(),
                fields,
                under: Vec::new(),
                maps: Vec::new(),
                sets: None,
                keyed: Vec::new(),
            });
        }
    }
    let under = if cols.is_empty() { Vec::new() } else { vec![("cols", cols)] };
    // a chart's map stands from the start, as the web client makes it with the view, so that two members' first
    // settings land in one map
    let chart = (view.kind == "chart").then(|| {
        Entry {
            id: "chart".to_string(),
            fields: chart_of(view.chart.as_ref(), database),
            under: Vec::new(),
            maps: Vec::new(),
            sets: None,
            keyed: Vec::new(),
        }
    });
    let form = view.form.as_ref().map(|form| form_of(form, &view.id, database, reading)).transpose()?;
    let maps = chart.into_iter().chain(form.flatten()).collect();
    Ok(Entry { id: view.id.clone(), fields, under, maps, sets: None, keyed })
}

/// The keys a level of grouping's settings stand under on its view (D-072): how its groups are made, a range's step,
/// their order, and the prefix of a hidden group's key.
type LevelKeys = [&'static str; 4];
const GROUP_KEYS: LevelKeys = ["groupBy", "groupStep", "groupSort", "groupHide:"];
const SUBGROUP_KEYS: LevelKeys = ["subgroupBy", "subgroupStep", "subgroupSort", "subgroupHide:"];

/// The property `view` groups its groups by again: offidia's second level, beside a first, a property Titus writes and
/// not the first's.
fn subgroup_of<'v>(view: &'v ViewIn, database: &DatabaseIn) -> Option<&'v str> {
    let by = view.sub_group.as_deref()?;
    let written = database.props.iter().any(|property| property.id == by && property_type(&property.kind).is_some());
    (view.group.is_some() && view.group.as_deref() != Some(by) && written).then_some(by)
}

/// A level's step of a range Titus offers (D-072); `None` for any other.
fn step_in(step: &Json) -> Option<i64> {
    step.as_i64().filter(|step| GROUP_STEPS.contains(step))
}

/// A level of grouping by the property `by`, as its view stores it (D-072), each setting under its own key and only
/// when it is not Titus's default: a date's unit, *relative* when offidia says none (offidia's default), month written
/// as none; a text's first letter or a status's group; a range Titus offers; an order; and each group hidden, a key of
/// its own.
fn grouping_of(
    keys: LevelKeys,
    by: &str,
    cfg: Option<&GroupIn>,
    database: &DatabaseIn,
) -> (Fields, Vec<(String, Any)>) {
    let [by_key, step_key, sort_key, hide_key] = keys;
    let mut fields: Fields = Vec::new();
    let kind = database.props.iter().find(|property| property.id == by).map(|property| property.kind.as_str());
    let said = cfg.and_then(|cfg| cfg.by.as_deref());
    let word = if kind.is_some_and(|kind| DATE_KINDS.contains(&kind)) {
        match said {
            Some("month") => None,
            Some(unit @ ("day" | "week" | "year" | "relative")) => Some(unit),
            _offidias_default => Some("relative"),
        }
    } else {
        said.filter(|word| matches!(*word, "alpha" | "group"))
    };
    fields.extend(word.filter(|word| GROUP_BYS.contains(word)).map(|word| (by_key, Any::from(word))));
    let Some(cfg) = cfg else {
        return (fields, Vec::new());
    };
    fields.extend(cfg.step.as_ref().and_then(step_in).map(|step| (step_key, Any::from(step))));
    let sort = cfg.sort.as_deref().filter(|sort| matches!(*sort, "asc" | "desc"));
    fields.extend(sort.map(|sort| (sort_key, Any::from(sort))));
    let hidden = cfg.hidden.iter().map(|key| (format!("{hide_key}{key}"), Any::from(true))).collect();
    (fields, hidden)
}

/// A form's words and questions as its view's `form` stores them (D-067): the words in English, each question under
/// the property it asks with its order key, a question of a property Titus does not write left out; none when the form
/// carries nothing.
fn form_of(form: &FormIn, view: &str, database: &DatabaseIn, reading: &Reading<'_>) -> erris::Result<Option<Entry>> {
    let mut fields: Vec<(&'static str, Any)> = Vec::new();
    for (key, text) in [("title", &form.title), ("desc", &form.desc)] {
        if !text.is_empty() {
            fields.push((key, Any::from(translate(reading.english, view, text))));
        }
    }
    let mut qs: Vec<Entry> = Vec::new();
    let mut keys = Keys::default();
    for question in form.fields.iter().flatten() {
        let property = database.props.iter().find(|property| property.id == question.prop);
        // a button holds no value, so a form asks none of it (D-071)
        let known = property.is_some_and(|property| {
            property.kind == TITLE || property_type(&property.kind).is_some_and(|kind| kind != "button")
        });
        if !known {
            continue;
        }
        let mut fields = vec![("pos", Any::from(keys.next()?))];
        for (key, text) in [("label", &question.label), ("desc", &question.desc)] {
            if !text.is_empty() {
                fields.push((key, Any::from(translate(reading.english, view, text))));
            }
        }
        fields.extend(question.required.then(|| ("required", Any::from(true))));
        qs.push(Entry {
            id: question.prop.clone(),
            fields,
            under: Vec::new(),
            maps: Vec::new(),
            sets: None,
            keyed: Vec::new(),
        });
    }
    if fields.is_empty() && qs.is_empty() {
        return Ok(None);
    }
    let under = if qs.is_empty() { Vec::new() } else { vec![("qs", qs)] };
    Ok(Some(Entry { id: "form".to_string(), fields, under, maps: Vec::new(), sets: None, keyed: Vec::new() }))
}

/// A chart's settings as the web client reads them (D-066), each written only when it is not the default: a word of the
/// key's, a property that stands (the series neither the axis nor on a donut), a flag only when set, a shown part only
/// when hidden, a palette other than `auto`.
fn chart_of(chart: Option<&ChartIn>, database: &DatabaseIn) -> Vec<(&'static str, Any)> {
    let mut fields: Vec<(&'static str, Any)> = Vec::new();
    let Some(chart) = chart else {
        return fields;
    };
    // a button is drawn by no chart (D-071)
    let stands = |id: &&str| {
        database.props.iter().any(|p| p.id == *id && p.kind != "button" && property_type(&p.kind).is_some())
    };
    let words = [
        ("kind", &chart.kind),
        ("unit", &chart.x_unit),
        ("agg", &chart.agg),
        ("sort", &chart.sort),
        ("height", &chart.height),
    ];
    for (key, value) in words {
        let fits = CHART_WORDS
            .iter()
            .find(|(name, _words)| *name == key)
            .is_some_and(|(_name, words)| value.as_deref().is_some_and(|value| words.contains(&value)));
        fields.extend(value.as_deref().filter(|_value| fits).map(|value| (key, Any::from(value))));
    }
    let x = chart.x.as_deref().filter(stands);
    fields.extend(x.map(|x| ("x", Any::from(x))));
    fields.extend(chart.y.as_deref().filter(stands).map(|y| ("y", Any::from(y))));
    let donut = chart.kind.as_deref() == Some("donut");
    let series = chart.group.as_deref().filter(stands).filter(|series| !donut && Some(*series) != x);
    fields.extend(series.map(|series| ("series", Any::from(series))));
    let flags = [
        ("byGroup", chart.by_group == Some(true)),
        ("omitEmpty", chart.omit_empty == Some(true)),
        ("noLegend", chart.legend == Some(false)),
        ("noValues", chart.values == Some(false)),
        ("noGrid", chart.grid == Some(false)),
    ];
    fields.extend(flags.into_iter().filter(|(_key, set)| *set).map(|(key, _set)| (key, Any::from(true))));
    let palette = chart.palette.as_deref().filter(|palette| *palette != "auto");
    fields.extend(palette.map(|palette| ("palette", Any::from(palette))));
    fields
}

/// A timeline's settings as the web client reads them (D-063): its scale, month written as none; its end, a date
/// property other than its date; and its table at the left, written only when dropped.
fn timeline_of(view: &ViewIn, timeline: &TimelineIn, database: &DatabaseIn) -> Vec<(&'static str, Any)> {
    let mut fields: Vec<(&'static str, Any)> = Vec::new();
    let scale = timeline.unit.as_deref().filter(|unit| TIMELINE_SCALES.contains(unit));
    fields.extend(scale.map(|scale| ("scale", Any::from(scale))));
    let end = timeline.end.as_deref().filter(|end| Some(*end) != view.date.as_deref());
    let end = end.filter(|end| database.props.iter().any(|property| property.id == *end && property.kind == "date"));
    fields.extend(end.map(|end| ("dateEnd", Any::from(end))));
    fields.extend((timeline.table == Some(false)).then(|| ("noSide", Any::from(true))));
    fields
}

/// One condition of offidia's, or a group of them, as Titus writes it (D-054): the operator under `is`, a group's
/// word under `op`. The operators bear the same names in both.
fn filter_of(node: &Json) -> Json {
    if let Some(items) = node.get("items").and_then(Json::as_array) {
        let op = if node.get("group").and_then(Json::as_str) == Some("or") { "or" } else { "and" };
        let items: Vec<Json> = items.iter().map(filter_of).collect();
        return json!({ "op": op, "items": items });
    }
    let mut condition = serde_json::Map::new();
    for (theirs, ours) in [("prop", "prop"), ("op", "is"), ("value", "value")] {
        if let Some(value) = node.get(theirs) {
            condition.insert(ours.to_string(), value.clone());
        }
    }
    Json::Object(condition)
}

/// The values of the row `page` of `database`, by property id, each its kind's object (`model::values`): the options
/// chosen, a date with its end, the related rows as the pages the run made, a file as the upload `files` holds for its
/// asset. A property that keeps no value of its own — worked out, the other side of a relation, one Titus has none
/// for — writes none, nor does an empty one; a value the shape does not admit is refused, never left out unsaid.
pub fn values_of(
    page: &OffidiaPage,
    database: &DatabaseIn,
    book: &Book<'_>,
    reading: &Reading<'_>,
    files: &HashMap<String, pages::assets::AssetRow>,
) -> erris::Result<Vec<(String, Json)>> {
    let mut values: Vec<(String, Json)> = Vec::new();
    let Some(held) = &page.props else {
        return Ok(values);
    };
    for property in &database.props {
        let raw = held.get(&property.id).filter(|raw| !is_empty(raw));
        let kept = !book.mirrors.contains_key(property.id.as_str());
        let (Some(raw), true) = (raw, kept) else {
            continue;
        };
        let value = match property.kind.as_str() {
            "text" | "url" | "email" | "phone" => json!({ "text": raw }),
            "number" => json!({ "number": raw }),
            "checkbox" => json!({ "check": true }),
            "select" | "status" => json!({ "options": [raw] }),
            "multi_select" => json!({ "options": raw }),
            "date" => {
                match raw.as_str().and_then(|range| range.split_once('/')) {
                    Some((date, end)) => json!({ "date": date, "end": end }),
                    None => json!({ "date": raw }),
                }
            }
            "relation" => {
                let rows = raw.as_array().map(Vec::as_slice).unwrap_or_default();
                let rows: Option<Vec<String>> = rows
                    .iter()
                    .map(|row| row.as_str().and_then(|row| reading.pages.get(row)).map(ToString::to_string))
                    .collect();
                let rows = rows.ok_or_report(format_args!(
                    "the row `{}` relates by `{}` to a page the run did not make",
                    page.id, property.id
                ))?;
                json!({ "rows": rows })
            }
            "files" => {
                let list = raw.as_array().map(Vec::as_slice).unwrap_or_default();
                let list: Option<Vec<Json>> = list.iter().map(|file| file_of(file, page, reading, files)).collect();
                let list = list.ok_or_report(format_args!(
                    "the row `{}` names under `{}` a file the run did not upload",
                    page.id, property.id
                ))?;
                json!({ "files": list })
            }
            _none_kept => continue,
        };
        let admitted = model::values::read(&property.id, &value).is_some();
        if !admitted {
            return Err(erris::report!(
                "the row `{}` holds under `{}` no value of Titus's: {value}",
                page.id,
                property.id
            ));
        }
        values.push((property.id.clone(), value));
    }
    Ok(values)
}

/// Whether offidia's value says nothing: absent, unticked, an empty text or an empty list.
fn is_empty(raw: &Json) -> bool {
    match raw {
        Json::Null | Json::Bool(false) => true,
        Json::String(text) => text.is_empty(),
        Json::Array(list) => list.is_empty(),
        _other => false,
    }
}

/// One file of a row: a link as it stands, an asset of the document's as the upload the run made of it; `None` when
/// the run made none.
fn file_of(
    file: &Json,
    page: &OffidiaPage,
    reading: &Reading<'_>,
    files: &HashMap<String, pages::assets::AssetRow>,
) -> Option<Json> {
    let src = file.get("src").and_then(Json::as_str)?;
    let name = file.get("name").and_then(Json::as_str)?;
    let name = translate(reading.english, &page.id, name);
    let Some(asset) = src.strip_prefix(ASSET) else {
        return Some(FileRef { src: src.to_string(), name, media_type: None, size: None }.to_json());
    };
    let row = files.get(asset)?;
    let size = u64::try_from(row.size).ok();
    let src = format!("{ASSET}{}", row.id);
    Some(FileRef { src, name, media_type: Some(row.media_type.clone()), size }.to_json())
}

/// Plain JSON as the document keeps it: a whole number an integer, as the browser writes one.
pub fn any_of(json: &Json) -> Any {
    match json {
        Json::Null => Any::Null,
        Json::Bool(flag) => Any::from(*flag),
        Json::Number(number) => {
            match (number.as_i64(), number.as_f64()) {
                (Some(whole), _) => Any::from(whole),
                (None, Some(number)) => Any::from(number),
                (None, None) => Any::Null,
            }
        }
        Json::String(text) => Any::from(text.as_str()),
        Json::Array(items) => Any::from(items.iter().map(any_of).collect::<Vec<Any>>()),
        Json::Object(fields) => {
            Any::from(fields.iter().map(|(key, value)| (key.clone(), any_of(value))).collect::<HashMap<String, Any>>())
        }
    }
}

/// Write `entries` into `map`, each a map under its id, the maps inside it likewise.
pub fn write_entries(txn: &mut TransactionMut<'_>, map: &MapRef, entries: &[Entry]) {
    for entry in entries {
        let held = map.insert(txn, entry.id.as_str(), MapPrelim::default());
        for (key, value) in &entry.fields {
            held.insert(txn, *key, value.clone());
        }
        for (key, under) in &entry.under {
            let inner = held.insert(txn, *key, MapPrelim::default());
            write_entries(txn, &inner, under);
        }
        write_entries(txn, &held, &entry.maps);
        if let Some(sets) = &entry.sets {
            let inner = held.insert(txn, "sets", MapPrelim::default());
            for (prop, to) in sets {
                inner.insert(txn, prop.as_str(), to.clone());
            }
        }
        for (key, value) in &entry.keyed {
            held.insert(txn, key.as_str(), value.clone());
        }
    }
}

/// The order keys of one list, each after the one before.
#[derive(Debug, Default)]
struct Keys {
    last: Option<String>,
}

impl Keys {
    /// The key after the one drawn last, the first the first there is.
    fn next(&mut self) -> erris::Result<String> {
        let key = model::position::key_between(self.last.as_deref(), None)
            .wrap_report(format_args!("drawing the order key after {:?}", self.last))?;
        self.last = Some(key.clone());
        Ok(key)
    }
}
