//! A database's fields as documents hold them (D-052). A row's values: the root map `values`, one plain JSON object a
//! property, read into the copy the server keeps beside the page ([`model::values::copy`]), and written as the web
//! editor writes them, set from outside the editor through the page's room or with a row's first edit. A database's
//! properties and views: the root maps `props` and `views`, written with its first edit as the web client reads them.

use erris::prelude::*;
use model::values::{FileRef, VALUES_MAX, Value};
use serde_json::{Map, Number, Value as Json};
use std::collections::HashMap;
use std::sync::Arc;
use yrs::types::map::MapPrelim;
use yrs::updates::decoder::Decode;
use yrs::{Any, Doc, Map as _, MapRef, OffsetKind, Options, Out, ReadTxn, Text, Transact, Update};

/// The root map of a row's document that holds its values, the name the web editor gives it.
const VALUES_ROOT: &str = "values";

/// The copy of the values the document holds, read through the given transaction: `None` when it holds none the copy
/// can carry. It reads and creates nothing: a document without the root costs one lookup and gains no root. An entry
/// that is no plain JSON object (a shared type, a buffer, a number JSON cannot write) is left out, as any value of a
/// shape the copy does not know.
pub(crate) fn values_copy<R: ReadTxn>(txn: &R) -> Option<Json> {
    let root = txn.get_map(VALUES_ROOT)?;
    let entries: Vec<(String, Json)> = root
        .iter(txn)
        .filter_map(|(key, out)| {
            match out {
                Out::Any(any) => json_of(&any).map(|json| (key.to_owned(), json)),
                _ => None,
            }
        })
        .collect();
    model::values::copy(entries.iter().map(|(key, json)| (key.as_str(), json)))
}

/// A plain value of the document as JSON; `None` for what JSON cannot write: a buffer, or a number that is not finite.
fn json_of(any: &Any) -> Option<Json> {
    let json = match any {
        Any::Null | Any::Undefined => Json::Null,
        Any::Bool(flag) => Json::Bool(*flag),
        Any::Number(yrs::any::Number::Int(number)) => Json::Number(Number::from(*number)),
        Any::Number(yrs::any::Number::Float(number)) => Json::Number(Number::from_f64(*number)?),
        Any::String(text) => Json::String(text.to_string()),
        Any::Buffer(_) => return None,
        Any::Array(items) => Json::Array(items.iter().map(json_of).collect::<Option<Vec<Json>>>()?),
        Any::Map(fields) => {
            let object: Option<Map<String, Json>> =
                fields.iter().map(|(key, value)| json_of(value).map(|json| (key.clone(), json))).collect();
            Json::Object(object?)
        }
    };
    Some(json)
}

/// The copy of the values a whole state holds (a Yjs v1 update applied to an empty document): what a page's first edit
/// files beside it when the page is made with its document, a copy's included. The refusals of a state that does not
/// decode, does not apply, or is left waiting for updates, as `header_update`'s.
pub fn values_of(state: &[u8]) -> erris::Result<Option<Json>> {
    let scratch = Doc::with_options(Options { offset_kind: OffsetKind::Bytes, ..Options::default() });
    let decoded = Update::decode_v1(state).wrap_report(format_args!("the state does not decode"))?;
    scratch.transact_mut().apply_update(decoded).wrap_report(format_args!("the state does not apply"))?;
    let txn = scratch.transact();
    let waiting = txn.has_missing_updates();
    if waiting {
        return Err(erris::report!("the state is left waiting for updates it does not hold"));
    }
    Ok(values_copy(&txn))
}

/// A value as the web editor writes it under its property's id: one plain object of its kind's fields. A whole number
/// is written as JavaScript writes one, an integer, so the document reads the same whoever wrote it.
pub(crate) fn any_of(value: &Value) -> Any {
    let mut fields: HashMap<String, Any> = HashMap::with_capacity(2);
    match value {
        Value::Text(text) => {
            fields.insert("text".to_owned(), Any::String(Arc::from(text.as_str())));
        }
        Value::Number(number) => {
            fields.insert("number".to_owned(), Any::Number(yrs::any::Number::try_i64(*number)));
        }
        Value::Check => {
            fields.insert("check".to_owned(), Any::Bool(true));
        }
        Value::Options(options) => {
            let ids: Vec<Any> = options.iter().map(|id| Any::String(Arc::from(id.as_str()))).collect();
            fields.insert("options".to_owned(), Any::Array(Arc::from(ids)));
        }
        Value::Date { date, end } => {
            fields.insert("date".to_owned(), Any::String(Arc::from(date.as_str())));
            if let Some(end) = end {
                fields.insert("end".to_owned(), Any::String(Arc::from(end.as_str())));
            }
        }
        Value::People(people) => {
            let ids: Vec<Any> =
                people.iter().map(|member| Any::String(Arc::from(member.0.hyphenated().to_string()))).collect();
            fields.insert("people".to_owned(), Any::Array(Arc::from(ids)));
        }
        Value::Rows(rows) => {
            let ids: Vec<Any> = rows.iter().map(|row| Any::String(Arc::from(row.0.hyphenated().to_string()))).collect();
            fields.insert("rows".to_owned(), Any::Array(Arc::from(ids)));
        }
        Value::Files(files) => {
            let files: Vec<Any> = files.iter().map(file_any).collect();
            fields.insert("files".to_owned(), Any::Array(Arc::from(files)));
        }
    }
    Any::Map(Arc::new(fields))
}

/// One file of a files value as the web editor writes it: its fields, `type` and `size` only when it has them, the size
/// a number as JavaScript holds one.
fn file_any(file: &FileRef) -> Any {
    let mut fields: HashMap<String, Any> = HashMap::with_capacity(4);
    fields.insert("src".to_owned(), Any::String(Arc::from(file.src.as_str())));
    fields.insert("name".to_owned(), Any::String(Arc::from(file.name.as_str())));
    if let Some(media_type) = &file.media_type {
        fields.insert("type".to_owned(), Any::String(Arc::from(media_type.as_str())));
    }
    if let Some(size) = file.size {
        // At most `FILE_SIZE_MAX`, which a float holds exactly.
        #[expect(clippy::cast_precision_loss, reason = "a size of at most 2^53 - 1, held exactly")]
        let number = size as f64;
        fields.insert("size".to_owned(), Any::Number(yrs::any::Number::try_i64(number)));
    }
    Any::Map(Arc::new(fields))
}

/// What setting a row's values comes to, against one state of its page.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum SetValues {
    /// The edit that sets them, a Yjs v1 update.
    Edit(Vec<u8>),
    /// Every one already reads so: nothing to write.
    Unchanged,
    /// The page is locked (D-039): nothing is written into it from outside.
    Locked,
    /// The row would hold more than [`VALUES_MAX`] values, which its copy does not carry: a value would drop out of
    /// what every reader is answered.
    TooMany,
}

/// The editor's names (`page.ts`): the root map of page-wide fields and its `locked`.
const PAGE: &str = "page";
const LOCKED: &str = "locked";

/// Whether the copy carries the entry `out` under `key`.
fn is_value(key: &str, out: &Out) -> bool {
    match out {
        Out::Any(any) => json_of(any).is_some_and(|json| model::values::read(key, &json).is_some()),
        _ => false,
    }
}

/// Whether the row holds a value the copy carries under `key`.
fn holds_value<R: ReadTxn>(root: &MapRef, txn: &R, key: &str) -> bool {
    root.get(txn, key).is_some_and(|out| is_value(key, &out))
}

/// The edit that makes the document holding `current` (a whole state as a Yjs v1 update) hold `values`: each property
/// set to its value, written as the web editor writes one, or cleared (`None`), its entry removed. A property already
/// holding exactly that value, or cleared and holding none, is not written. The refusals of `header_update`.
pub(crate) fn values_update(current: &[u8], values: &[(String, Option<Value>)]) -> erris::Result<SetValues> {
    // A fresh random client id: the edit is new content of its own.
    let scratch = Doc::with_options(Options { offset_kind: OffsetKind::Bytes, ..Options::default() });
    let state = Update::decode_v1(current).wrap_report(format_args!("the current state does not decode"))?;
    scratch.transact_mut().apply_update(state).wrap_report(format_args!("the current state does not apply"))?;
    let waiting = scratch.transact().has_missing_updates();
    if waiting {
        return Err(erris::report!("the current state is left waiting for updates it does not hold"));
    }

    // The roots before any live transaction: `get_or_insert_*` takes its own transaction and deadlocks beside one.
    let root = scratch.get_or_insert_map(VALUES_ROOT);
    let page = scratch.get_or_insert_map(PAGE);

    let mut txn = scratch.transact_mut();
    let mut changes: Vec<(&str, Option<Any>)> = Vec::with_capacity(values.len());
    for (key, value) in values {
        let held = root.get(&txn, key);
        let wanted = value.as_ref().map(any_of);
        let same = match (&held, &wanted) {
            (None, None) => true,
            (Some(Out::Any(held)), Some(wanted)) => held == wanted,
            _ => false,
        };
        if !same {
            changes.push((key.as_str(), wanted));
        }
    }
    if changes.is_empty() {
        return Ok(SetValues::Unchanged);
    }
    let locked = matches!(page.get(&txn, LOCKED), Some(Out::Any(Any::Bool(true))));
    if locked {
        return Ok(SetValues::Locked);
    }
    // A row its editor already brought past the limit still takes a clear and a value in another's place.
    let held = root.iter(&txn).filter(|(key, out)| is_value(key, out)).count();
    let added = changes.iter().filter(|(key, wanted)| wanted.is_some() && !holds_value(&root, &txn, key)).count();
    let cleared = changes.iter().filter(|(key, wanted)| wanted.is_none() && holds_value(&root, &txn, key)).count();
    let after = held.saturating_add(added).saturating_sub(cleared);
    if added > cleared && after > VALUES_MAX {
        return Ok(SetValues::TooMany);
    }
    for (key, wanted) in changes {
        match wanted {
            Some(any) => {
                root.insert(&mut txn, key, any);
            }
            None => {
                root.remove(&mut txn, key);
            }
        }
    }
    Ok(SetValues::Edit(txn.encode_update_v1()))
}

/// A row made with its first edit: its title, icon and values.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct NewRowPage {
    /// The title as the document holds it; empty leaves the row untitled.
    pub title: String,
    /// The icon as the editor stores one; the caller has checked it.
    pub icon: Option<String>,
    /// The values by property id, each one [`model::values::read`] admits under its id: the caller has seen to it.
    pub values: Vec<(String, Value)>,
}

/// The root text holding the title, and the page map's key holding the icon: the editor's names (`page.ts`).
const TITLE: &str = "title";
const ICON: &str = "icon";

/// The first edit of a row, written into an empty document as one Yjs v1 update: the title into the root text, the icon
/// into the page map, each value under its property's id in the root map `values`, as the web editor writes them.
/// `None` when it writes nothing.
pub fn row_update(row: &NewRowPage) -> Option<Vec<u8>> {
    let scratch = Doc::with_options(Options { offset_kind: OffsetKind::Bytes, ..Options::default() });
    let title = scratch.get_or_insert_text(TITLE);
    let page = scratch.get_or_insert_map(PAGE);
    let root = scratch.get_or_insert_map(VALUES_ROOT);
    let mut txn = scratch.transact_mut();
    let mut written = false;
    if !row.title.is_empty() {
        title.push(&mut txn, row.title.as_str());
        written = true;
    }
    if let Some(icon) = &row.icon {
        page.insert(&mut txn, ICON, icon.as_str());
        written = true;
    }
    for (key, value) in &row.values {
        root.insert(&mut txn, key.as_str(), any_of(value));
        written = true;
    }
    written.then(|| txn.encode_update_v1())
}

/// A database made with its first edit (D-052): its title, icon, the name of its title's column, properties and views,
/// in order.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct NewDatabase {
    /// The title as the document holds it; empty leaves it untitled.
    pub title: String,
    /// The icon as the editor stores one; the caller has checked it.
    pub icon: Option<String>,
    /// The name of the title's column; empty: the column shows the title's word.
    pub title_name: String,
    pub properties: Vec<NewProperty>,
    pub views: Vec<NewView>,
}

/// A property of a new database; the caller has checked it against the stored shape.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewProperty {
    pub id: String,
    pub name: String,
    /// The type's name in the stored shape (`text`, `multi_select`…).
    pub kind: String,
    /// A number's format (`comma`, `percent`); none: plain.
    pub format: Option<String>,
    /// A row number's prefix (D-058); none: the number alone.
    pub prefix: Option<String>,
    pub options: Vec<NewOption>,
}

/// An option of a new property.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewOption {
    pub id: String,
    pub name: String,
    /// A name of the editor's colours without `_bg`; none: default.
    pub color: Option<String>,
    /// A status's group (`todo`, `doing`, `done`).
    pub group: Option<String>,
}

/// A view of a new database.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewView {
    pub id: String,
    pub name: String,
    /// `table`, `board` or `list`.
    pub kind: String,
    /// The id of the property grouped by.
    pub group: Option<String>,
}

/// The roots of a database's document and the keys of their entries: the names the web client reads
/// (`database/read.ts`).
const PROPS: &str = "props";
const VIEWS: &str = "views";
const NAME: &str = "name";
const TYPE: &str = "type";
const POS: &str = "pos";
const FORMAT: &str = "format";
const PREFIX: &str = "prefix";
const OPTIONS: &str = "options";
const COLOR: &str = "color";
const GROUP: &str = "group";
const KIND: &str = "kind";
/// The id under `props` whose entry only renames the title's column: a name, and no type.
const TITLE_COLUMN: &str = "title";

/// The first edit of a database, written into an empty document as one Yjs v1 update: the title and icon as
/// [`row_update`] writes them, the title column's name as the client's rename writes it (a map with a `name` alone
/// under `title` in `props`), each property a map under its id in the root map `props`, its options a map of maps
/// under `options`, each view a map under its id in the root map `views`; every one of them ordered by a `pos` key
/// drawn in the order given, as the client draws them (`model::position`). `None` when it writes nothing.
pub fn database_update(database: &NewDatabase) -> erris::Result<Option<Vec<u8>>> {
    let scratch = Doc::with_options(Options { offset_kind: OffsetKind::Bytes, ..Options::default() });
    let title = scratch.get_or_insert_text(TITLE);
    let page = scratch.get_or_insert_map(PAGE);
    let props = scratch.get_or_insert_map(PROPS);
    let views = scratch.get_or_insert_map(VIEWS);
    let mut txn = scratch.transact_mut();
    let mut written = false;
    if !database.title.is_empty() {
        title.push(&mut txn, database.title.as_str());
        written = true;
    }
    if let Some(icon) = &database.icon {
        page.insert(&mut txn, ICON, icon.as_str());
        written = true;
    }
    if !database.title_name.is_empty() {
        let held = props.insert(&mut txn, TITLE_COLUMN, MapPrelim::default());
        held.insert(&mut txn, NAME, database.title_name.as_str());
        written = true;
    }
    let keys = positions(database.properties.len())?;
    for (property, pos) in database.properties.iter().zip(keys) {
        let held = props.insert(&mut txn, property.id.as_str(), MapPrelim::default());
        held.insert(&mut txn, NAME, property.name.as_str());
        held.insert(&mut txn, TYPE, property.kind.as_str());
        held.insert(&mut txn, POS, pos);
        if let Some(format) = &property.format {
            held.insert(&mut txn, FORMAT, format.as_str());
        }
        if let Some(prefix) = &property.prefix {
            held.insert(&mut txn, PREFIX, prefix.as_str());
        }
        if !property.options.is_empty() {
            let options = held.insert(&mut txn, OPTIONS, MapPrelim::default());
            let keys = positions(property.options.len())?;
            for (option, pos) in property.options.iter().zip(keys) {
                let entry = options.insert(&mut txn, option.id.as_str(), MapPrelim::default());
                entry.insert(&mut txn, NAME, option.name.as_str());
                entry.insert(&mut txn, POS, pos);
                if let Some(color) = &option.color {
                    entry.insert(&mut txn, COLOR, color.as_str());
                }
                if let Some(group) = &option.group {
                    entry.insert(&mut txn, GROUP, group.as_str());
                }
            }
        }
        written = true;
    }
    let keys = positions(database.views.len())?;
    for (view, pos) in database.views.iter().zip(keys) {
        let held = views.insert(&mut txn, view.id.as_str(), MapPrelim::default());
        held.insert(&mut txn, NAME, view.name.as_str());
        held.insert(&mut txn, KIND, view.kind.as_str());
        held.insert(&mut txn, POS, pos);
        if let Some(group) = &view.group {
            held.insert(&mut txn, GROUP, group.as_str());
        }
        written = true;
    }
    Ok(written.then(|| txn.encode_update_v1()))
}

/// `count` order keys, each after the one before, the first the first key there is.
fn positions(count: usize) -> erris::Result<Vec<String>> {
    let mut keys: Vec<String> = Vec::with_capacity(count);
    for _ in 0..count {
        let key = model::position::key_between(keys.last().map(String::as_str), None)
            .wrap_report(format_args!("the order keys are spent after {count} entries"))?;
        keys.push(key);
    }
    Ok(keys)
}
