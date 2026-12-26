//! The values of a database's row (D-052): the root map `values` of the row's document, one plain JSON object a
//! property, each saying its own kind, so a property may change its type without a write into any row. This module says
//! which values the server reads and what the copy it keeps beside the page holds.
//!
//! The document is the truth and keeps whatever a peer wrote: a value past its limit or of a shape this module does not
//! know is left out of the copy, never refused.

use crate::id::{PageId, UserId};
use serde_json::{Map, Value as Json};
use std::collections::HashSet;

/// The longest text value, in characters.
pub const TEXT_MAX_CHARS: usize = 20_000;
/// The most options one value names.
pub const OPTIONS_MAX: usize = 100;
/// The most members one value names.
pub const PEOPLE_MAX: usize = 100;
/// The most rows one relation's value names (D-055).
pub const ROWS_MAX: usize = 500;
/// The most files one value names.
pub const FILES_MAX: usize = 100;
/// The longest name of a file in a files value, in characters.
pub const FILE_NAME_MAX_CHARS: usize = 200;
/// The longest media type of an uploaded file in a files value, in characters.
pub const FILE_TYPE_MAX_CHARS: usize = 100;
/// The longest address of a linked file in a files value, in characters.
pub const FILE_LINK_MAX_CHARS: usize = 2_000;
/// The largest size of a file a files value says: the largest whole number a browser's number holds exactly.
pub const FILE_SIZE_MAX: u64 = (1 << 53) - 1;
/// [`FILE_SIZE_MAX`] as the number a value spells it with.
const FILE_SIZE_LIMIT: f64 = 9_007_199_254_740_991.0;
/// The most values the copy of one row holds.
pub const VALUES_MAX: usize = 200;
/// The longest id of a property or an option, in characters.
pub const ID_MAX_CHARS: usize = 64;

/// The id under which a database names the title column: a row's title is its page's, never one of its values.
pub const TITLE_ID: &str = "title";

/// One value of a row, of one of the kinds a property's type writes.
#[derive(Debug, Clone, PartialEq)]
pub enum Value {
    /// `{ "text": … }`: text, url, email and phone write it. Never empty, never holding a NUL.
    Text(String),
    /// `{ "number": … }`: a finite number.
    Number(f64),
    /// `{ "check": true }`: a ticked checkbox; unticked is no value.
    Check,
    /// `{ "options": […] }`: the ids of the options chosen, never none.
    Options(Vec<String>),
    /// `{ "date": …, "end"?: … }`: a wall clock's day, or day and minute (D-044), and where a range ends.
    Date { date: String, end: Option<String> },
    /// `{ "people": […] }`: the members named, never none.
    People(Vec<UserId>),
    /// `{ "rows": […] }`: the pages a relation names, rows of the database it points at (D-055), each once, never none.
    /// Only the shape is the value's: whether each still stands is read where it is shown.
    Rows(Vec<PageId>),
    /// `{ "files": […] }`: files uploaded to the workspace and links to files elsewhere, in the member's order, never
    /// none. Only the shape is the value's: whether an uploaded file stands is seen where it is read, as for a block.
    Files(Vec<FileRef>),
}

/// One file of a files value: `{ "src", "name", "type"?, "size"? }`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileRef {
    /// `asset:` and the uploaded file's 64 lower-case hex digits, or an `http(s)` address of a file elsewhere.
    pub src: String,
    /// What the file is called and is saved as: one line, never blank.
    pub name: String,
    /// The media type the server answered for an upload; never for a link.
    pub media_type: Option<String>,
    /// The upload's size in bytes; never for a link.
    pub size: Option<u64>,
}

impl Value {
    /// The value as the copy keeps it: its kind's object, the shape it was read from.
    #[must_use]
    pub fn to_json(&self) -> Json {
        let mut object = Map::new();
        match self {
            Value::Text(text) => {
                object.insert("text".to_owned(), Json::String(text.clone()));
            }
            Value::Number(number) => {
                // A finite number always has a JSON form; `read` admits no other.
                let number = serde_json::Number::from_f64(*number).map_or(Json::Null, Json::Number);
                object.insert("number".to_owned(), number);
            }
            Value::Check => {
                object.insert("check".to_owned(), Json::Bool(true));
            }
            Value::Options(options) => {
                let ids = options.iter().map(|id| Json::String(id.clone())).collect();
                object.insert("options".to_owned(), Json::Array(ids));
            }
            Value::Date { date, end } => {
                object.insert("date".to_owned(), Json::String(date.clone()));
                if let Some(end) = end {
                    object.insert("end".to_owned(), Json::String(end.clone()));
                }
            }
            Value::People(people) => {
                let ids = people.iter().map(|member| Json::String(member.0.to_string())).collect();
                object.insert("people".to_owned(), Json::Array(ids));
            }
            Value::Rows(rows) => {
                let ids = rows.iter().map(|row| Json::String(row.0.to_string())).collect();
                object.insert("rows".to_owned(), Json::Array(ids));
            }
            Value::Files(files) => {
                let files = files.iter().map(FileRef::to_json).collect();
                object.insert("files".to_owned(), Json::Array(files));
            }
        }
        Json::Object(object)
    }
}

impl FileRef {
    /// The file as a value holds it: its fields, `type` and `size` only when it has them.
    #[must_use]
    pub fn to_json(&self) -> Json {
        let mut object = Map::new();
        object.insert("src".to_owned(), Json::String(self.src.clone()));
        object.insert("name".to_owned(), Json::String(self.name.clone()));
        if let Some(media_type) = &self.media_type {
            object.insert("type".to_owned(), Json::String(media_type.clone()));
        }
        if let Some(size) = self.size {
            object.insert("size".to_owned(), Json::Number(size.into()));
        }
        Json::Object(object)
    }
}

/// The uploaded file `src` names: its 64 lower-case hex digits when it is `asset:` and exactly those, as a block's
/// picture or file names one.
#[must_use]
pub fn asset_of(src: &str) -> Option<&str> {
    let digits = src.strip_prefix("asset:")?;
    let hex = digits.bytes().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c));
    (digits.len() == 64 && hex).then_some(digits)
}

/// Whether `src` is the address of a file elsewhere a files value may name: `http://` or `https://` and something
/// after it, at most [`FILE_LINK_MAX_CHARS`] characters, no blank (the byte-order mark among them) and no control
/// character.
#[must_use]
pub fn is_file_link(src: &str) -> bool {
    let rest = src.strip_prefix("https://").or_else(|| src.strip_prefix("http://"));
    let Some(rest) = rest else {
        return false;
    };
    let fits = src.chars().count() <= FILE_LINK_MAX_CHARS;
    let clean = !src.chars().any(|c| c.is_control() || is_blank(c));
    fits && clean && !rest.is_empty()
}

/// Whether `name` may name a file in a files value: 1 to [`FILE_NAME_MAX_CHARS`] characters on one line, no control
/// character (a title's are folded to a space before it is written), never blank.
#[must_use]
pub fn is_file_name(name: &str) -> bool {
    let count = name.chars().count();
    let fits = (1..=FILE_NAME_MAX_CHARS).contains(&count);
    fits && !name.chars().any(char::is_control) && !name.chars().all(is_blank)
}

/// Whether `c` is a blank as a browser's `\s` reads one: whitespace, or the byte-order mark.
fn is_blank(c: char) -> bool {
    c.is_whitespace() || c == '\u{feff}'
}

/// Whether `media_type` may stand as an uploaded file's type: 1 to [`FILE_TYPE_MAX_CHARS`] characters, no control
/// character.
#[must_use]
pub fn is_file_type(media_type: &str) -> bool {
    let count = media_type.chars().count();
    (1..=FILE_TYPE_MAX_CHARS).contains(&count) && !media_type.chars().any(char::is_control)
}

/// `bytes` as a file's size: a whole number from 0 to [`FILE_SIZE_MAX`], or `None`.
#[must_use]
pub fn file_size(bytes: f64) -> Option<u64> {
    let whole = bytes.fract() == 0.0 && (0.0..=FILE_SIZE_LIMIT).contains(&bytes);
    // Whole, and within what a `u64` and a browser's number both hold exactly: the cast is exact.
    #[expect(clippy::cast_possible_truncation, clippy::cast_sign_loss, reason = "a whole number from 0 to 2^53 - 1")]
    whole.then_some(bytes as u64)
}

/// Whether `id` may name a property, an option or a view: 1 to 64 of `A-Z a-z 0-9 _ -`.
#[must_use]
pub fn is_id(id: &str) -> bool {
    let length = id.len();
    let fits = (1..=ID_MAX_CHARS).contains(&length);
    fits && id.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
}

/// The value the property `key` holds as `json`, or `None` for anything the shape does not allow: a key that is no id
/// or names the title, an object of no kind or of two, a field of the wrong type, an empty value, one past its limit.
/// A NUL is taken out of a text: PostgreSQL's `jsonb` refuses it, and a text that held nothing else is then empty.
#[must_use]
pub fn read(key: &str, json: &Json) -> Option<Value> {
    if !is_id(key) || key == TITLE_ID {
        return None;
    }
    let object = json.as_object()?;
    let has_end = object.contains_key("end");
    let fields = object.len();
    // The one field of each kind; a date alone may carry `end` beside it.
    let lone = fields == 1;
    if let Some(text) = object.get("text") {
        return if lone { read_text(text) } else { None };
    }
    if let Some(number) = object.get("number") {
        let finite = number.as_f64().filter(|number| number.is_finite());
        return if lone { finite.map(Value::Number) } else { None };
    }
    if let Some(check) = object.get("check") {
        let ticked = check.as_bool() == Some(true);
        return (lone && ticked).then_some(Value::Check);
    }
    if let Some(options) = object.get("options") {
        return if lone { read_options(options) } else { None };
    }
    if let Some(date) = object.get("date") {
        let fits = fields == 1 || (fields == 2 && has_end);
        return if fits { read_date(date, object.get("end")) } else { None };
    }
    if let Some(people) = object.get("people") {
        return if lone { read_people(people) } else { None };
    }
    if let Some(rows) = object.get("rows") {
        return if lone { read_rows(rows) } else { None };
    }
    if let Some(files) = object.get("files") {
        return if lone { read_files(files) } else { None };
    }
    None
}

/// The value the property `key` holds as the JSON text `spelt`, as [`read`] reads it; `None` for a text that is no
/// JSON.
#[must_use]
pub fn read_spelt(key: &str, spelt: &str) -> Option<Value> {
    let json: Json = serde_json::from_str(spelt).ok()?;
    read(key, &json)
}

/// The copy of a row's values the server keeps beside its page: `{ propertyId: value }` of the values [`read`]
/// admits, the first [`VALUES_MAX`] by id, or `None` when none is left.
#[must_use]
pub fn copy<'a>(values: impl IntoIterator<Item = (&'a str, &'a Json)>) -> Option<Json> {
    let mut read: Vec<(&str, Value)> =
        values.into_iter().filter_map(|(key, json)| self::read(key, json).map(|value| (key, value))).collect();
    if read.is_empty() {
        return None;
    }
    read.sort_by_key(|(key, _)| *key);
    let object: Map<String, Json> =
        read.into_iter().take(VALUES_MAX).map(|(key, value)| (key.to_owned(), value.to_json())).collect();
    Some(Json::Object(object))
}

/// A text value: a string, NULs taken out, neither empty then nor past [`TEXT_MAX_CHARS`].
fn read_text(text: &Json) -> Option<Value> {
    let text: String = text.as_str()?.chars().filter(|c| *c != '\0').collect();
    let count = text.chars().count();
    let fits = (1..=TEXT_MAX_CHARS).contains(&count);
    fits.then_some(Value::Text(text))
}

/// An options value: 1 to [`OPTIONS_MAX`] ids.
fn read_options(options: &Json) -> Option<Value> {
    let options = options.as_array()?;
    let fits = (1..=OPTIONS_MAX).contains(&options.len());
    if !fits {
        return None;
    }
    let ids: Option<Vec<String>> =
        options.iter().map(|id| id.as_str().filter(|id| is_id(id)).map(str::to_owned)).collect();
    ids.map(Value::Options)
}

/// A date value: a wall clock's day or day and minute, and as much for its end when it has one.
fn read_date(date: &Json, end: Option<&Json>) -> Option<Value> {
    let date = date.as_str().filter(|date| crate::inline::is_wall_clock(date))?.to_owned();
    let end = match end {
        None => None,
        Some(end) => Some(end.as_str().filter(|end| crate::inline::is_wall_clock(end))?.to_owned()),
    };
    Some(Value::Date { date, end })
}

/// A people value: 1 to [`PEOPLE_MAX`] member ids, each written as the server writes one (lower case, hyphenated), so
/// the copy says what the document does.
fn read_people(people: &Json) -> Option<Value> {
    let people = people.as_array()?;
    let fits = (1..=PEOPLE_MAX).contains(&people.len());
    if !fits {
        return None;
    }
    let members: Option<Vec<UserId>> = people
        .iter()
        .map(|member| {
            let written = member.as_str()?;
            let id = uuid::Uuid::parse_str(written).ok()?;
            let ours = id.hyphenated().to_string() == written;
            ours.then_some(UserId(id))
        })
        .collect();
    members.map(Value::People)
}

/// A rows value: 1 to [`ROWS_MAX`] page ids, each once, each written as the server writes one (lower case,
/// hyphenated), as a people value's.
fn read_rows(rows: &Json) -> Option<Value> {
    let rows = rows.as_array()?;
    let fits = (1..=ROWS_MAX).contains(&rows.len());
    if !fits {
        return None;
    }
    let mut seen: HashSet<uuid::Uuid> = HashSet::with_capacity(rows.len());
    let mut ids: Vec<PageId> = Vec::with_capacity(rows.len());
    for row in rows {
        let written = row.as_str()?;
        let id = uuid::Uuid::parse_str(written).ok()?;
        let ours = id.hyphenated().to_string() == written;
        let fresh = seen.insert(id);
        if !(ours && fresh) {
            return None;
        }
        ids.push(PageId(id));
    }
    Some(Value::Rows(ids))
}

/// A files value: 1 to [`FILES_MAX`] files, each as [`read_file`] reads it; the same `src` may stand twice.
fn read_files(files: &Json) -> Option<Value> {
    let files = files.as_array()?;
    let fits = (1..=FILES_MAX).contains(&files.len());
    if !fits {
        return None;
    }
    let read: Option<Vec<FileRef>> = files.iter().map(read_file).collect();
    read.map(Value::Files)
}

/// One file of a files value: `src` an upload's ([`asset_of`]) or a link's ([`is_file_link`]), `name` as
/// [`is_file_name`] admits it, and for an upload alone a `type` ([`is_file_type`]) and a `size` ([`file_size`]); no
/// other field.
fn read_file(file: &Json) -> Option<FileRef> {
    let object = file.as_object()?;
    let known = object.keys().all(|key| matches!(key.as_str(), "src" | "name" | "type" | "size"));
    if !known {
        return None;
    }
    let src = object.get("src")?.as_str()?;
    let name = object.get("name")?.as_str()?;
    let uploaded = asset_of(src).is_some();
    let fits = (uploaded || is_file_link(src)) && is_file_name(name);
    if !fits {
        return None;
    }
    let media_type = match object.get("type") {
        None => None,
        Some(held) => Some(held.as_str().filter(|held| uploaded && is_file_type(held))?.to_owned()),
    };
    let size = match object.get("size") {
        None => None,
        // A browser writes a large whole number as a float: it is read by its value, not by its spelling.
        Some(held) => Some(held.as_f64().filter(|_| uploaded).and_then(file_size)?),
    };
    Some(FileRef { src: src.to_owned(), name: name.to_owned(), media_type, size })
}

#[cfg(test)]
mod tests {
    use super::{FILES_MAX, ROWS_MAX, TEXT_MAX_CHARS, Value, copy, read};
    use erris::be;
    use erris::prelude::*;
    use serde_json::{Value as Json, json};

    /// The cases of a relation's value the client's reader is tried on too.
    const ROWS_CASES: &str = include_str!("../../../../frontend/src/lib/database/rows-value-cases.json");

    /// The cases of a files value the client's reader is tried on too.
    const FILES_CASES: &str = include_str!("../../../../frontend/src/lib/database/files-value-cases.json");

    /// Every kind reads from its own object and from no other shape: two kinds at once, an unknown field, a wrong
    /// type, an empty value, an unticked box, a key that is no id or names the title, a date that does not exist.
    ///
    /// Mutations: a kind's field read with others beside it, `check: false` read as ticked, an empty text or list kept,
    /// the title read as a value, a key's form unchecked, a 30 February admitted, a date's `end` unchecked,
    /// a member's id admitted in another spelling than the copy writes.
    #[test]
    fn each_kind_reads_from_its_own_shape_only() -> erris::Result<()> {
        let member = "0c1d2e3f-4a5b-4c6d-8e7f-8091a2b3c4d5";
        let good: [(Json, Value); 7] = [
            (json!({ "text": "a\nb" }), Value::Text("a\nb".to_owned())),
            (json!({ "number": 2.5 }), Value::Number(2.5)),
            (json!({ "check": true }), Value::Check),
            (json!({ "options": ["o1", "o-2"] }), Value::Options(vec!["o1".to_owned(), "o-2".to_owned()])),
            (json!({ "date": "2026-02-28" }), Value::Date { date: "2026-02-28".to_owned(), end: None }),
            (
                json!({ "date": "2026-02-28T09:30", "end": "2026-03-01" }),
                Value::Date { date: "2026-02-28T09:30".to_owned(), end: Some("2026-03-01".to_owned()) },
            ),
            (json!({ "people": [member] }), Value::People(vec![crate::id::UserId(uuid::Uuid::parse_str(member)?)])),
        ];
        for (json, want) in good {
            be::eq!(read("p1", &json), Some(want.clone()), "{json} reads")?;
            be::eq!(want.to_json(), json, "and writes back as it was read")?;
        }
        let bad = [
            json!({ "text": "a", "number": 1 }),
            json!({ "text": "a", "x": 1 }),
            json!({ "text": 1 }),
            json!({ "text": "" }),
            json!({ "check": false }),
            json!({ "options": [] }),
            json!({ "options": ["a b"] }),
            json!({ "date": "2026-02-30" }),
            json!({ "date": "2026-02-28", "end": "tomorrow" }),
            json!({ "end": "2026-02-28" }),
            json!({ "people": ["not a member"] }),
            json!({ "people": [member.to_uppercase()] }),
            json!({ "people": [member.replace('-', "")] }),
            json!({ "people": [] }),
            json!("text"),
            json!({}),
        ];
        for json in bad {
            be::eq!(read("p1", &json), None, "{json} is no value")?;
        }
        be::eq!(read("title", &json!({ "text": "a" })), None, "the title is never a value")?;
        be::eq!(read("a b", &json!({ "text": "a" })), None, "a key that is no id names no property")?;
        be::eq!(read(&"k".repeat(65), &json!({ "text": "a" })), None, "nor one past 64 characters")?;
        Ok(())
    }

    /// A NUL is taken out of a text, which may leave it empty; the limits are counted in characters, the last one in.
    ///
    /// Mutations: the NUL kept (`jsonb` refuses the edit for good), a text of NULs kept as an empty value, the limit
    /// counted in bytes or off by one, 101 options or 101 people admitted.
    #[test]
    fn a_nul_is_taken_out_and_the_limits_hold() -> erris::Result<()> {
        be::eq!(read("p", &json!({ "text": "a\u{0}b" })), Some(Value::Text("ab".to_owned())), "the NUL goes")?;
        be::eq!(read("p", &json!({ "text": "\u{0}" })), None, "a text of NULs is empty")?;
        let at_limit = "ё".repeat(TEXT_MAX_CHARS);
        be::sure!(read("p", &json!({ "text": at_limit })).is_some(), "20 000 characters fit, bytes aside")?;
        let past = "a".repeat(TEXT_MAX_CHARS + 1);
        be::eq!(read("p", &json!({ "text": past })), None, "one more does not")?;
        let options: Vec<String> = (0..100).map(|at| format!("o{at}")).collect();
        be::sure!(read("p", &json!({ "options": options })).is_some(), "100 options fit")?;
        let options: Vec<String> = (0..101).map(|at| format!("o{at}")).collect();
        be::eq!(read("p", &json!({ "options": options })), None, "101 do not")?;
        let people: Vec<String> = (0..101).map(|_| uuid::Uuid::new_v4().to_string()).collect();
        be::eq!(read("p", &json!({ "people": people })), None, "nor 101 people")?;
        Ok(())
    }

    /// A relation's value reads as the client's reader reads it: the one list of cases both sides are tried on.
    ///
    /// Mutations: an id in another spelling admitted (upper case, no hyphens, braces), one named twice kept, an
    /// empty list kept, a field beside `rows` admitted; a good value not written back as it was read.
    #[test]
    fn a_rows_value_reads_as_the_shared_cases_say() -> erris::Result<()> {
        let cases: Json = serde_json::from_str(ROWS_CASES)?;
        let good = be::some!(cases.get("good").and_then(Json::as_array), "the cases list good values")?;
        let bad = be::some!(cases.get("bad").and_then(Json::as_array), "and bad ones")?;
        be::sure!(!good.is_empty() && !bad.is_empty(), "neither list is empty")?;
        for json in good {
            let value = be::some!(read("p1", json), "{json} reads")?;
            be::sure!(matches!(value, Value::Rows(_)), "{json} reads as rows")?;
            be::eq!(&value.to_json(), json, "and writes back as it was read")?;
        }
        for json in bad {
            be::eq!(read("p1", json), None, "{json} is no value")?;
        }
        Ok(())
    }

    /// A relation names at most 500 rows, the last one in.
    ///
    /// Mutations: the limit off by one either way, or the limit of people (100) applied to rows.
    #[test]
    fn a_rows_value_holds_at_most_500() -> erris::Result<()> {
        let rows: Vec<String> = (0..ROWS_MAX).map(|_| uuid::Uuid::new_v4().to_string()).collect();
        be::sure!(read("p", &json!({ "rows": rows })).is_some(), "500 rows fit")?;
        let rows: Vec<String> = (0..=ROWS_MAX).map(|_| uuid::Uuid::new_v4().to_string()).collect();
        be::eq!(read("p", &json!({ "rows": rows })), None, "501 do not")?;
        Ok(())
    }

    /// A files value reads as the client's reader reads it: the one list of cases both sides are tried on.
    ///
    /// Mutations: a `data:`, `file:`, relative or upper-case address admitted, an asset id of another length or case
    /// admitted, a blank or two-line name kept, a type or a size kept on a link, a negative or fractional size kept, a
    /// field beside a file's four admitted, an empty list kept; a good value not written back as it was read.
    #[test]
    fn a_files_value_reads_as_the_shared_cases_say() -> erris::Result<()> {
        let cases: Json = serde_json::from_str(FILES_CASES)?;
        let good = be::some!(cases.get("good").and_then(Json::as_array), "the cases list good values")?;
        let bad = be::some!(cases.get("bad").and_then(Json::as_array), "and bad ones")?;
        be::sure!(!good.is_empty() && !bad.is_empty(), "neither list is empty")?;
        for json in good {
            let value = be::some!(read("p1", json), "{json} reads")?;
            be::sure!(matches!(value, Value::Files(_)), "{json} reads as files")?;
            be::eq!(&value.to_json(), json, "and writes back as it was read")?;
        }
        for json in bad {
            be::eq!(read("p1", json), None, "{json} is no value")?;
        }
        Ok(())
    }

    /// A files value holds at most 100 files; a name 200 characters and a link 2 000, the last one in; a size a browser
    /// wrote as a float reads as the whole number it is.
    ///
    /// Mutations: a limit off by one either way or counted in bytes; a whole size spelt `12.0` refused.
    #[test]
    fn a_files_value_keeps_its_limits() -> erris::Result<()> {
        let file = json!({ "src": "https://example.com/a", "name": "a" });
        let many: Vec<Json> = (0..FILES_MAX).map(|_| file.clone()).collect();
        be::sure!(read("p", &json!({ "files": many })).is_some(), "100 files fit")?;
        let many: Vec<Json> = (0..=FILES_MAX).map(|_| file.clone()).collect();
        be::eq!(read("p", &json!({ "files": many })), None, "101 do not")?;
        let name = |name: String| json!({ "files": [{ "src": "https://example.com/a", "name": name }] });
        be::sure!(read("p", &name("ё".repeat(200))).is_some(), "a name of 200 characters fits, bytes aside")?;
        be::eq!(read("p", &name("a".repeat(201))), None, "201 do not")?;
        let link = |length: usize| {
            let src = format!("https://e.com/{}", "a".repeat(length - "https://e.com/".len()));
            json!({ "files": [{ "src": src, "name": "a" }] })
        };
        be::sure!(read("p", &link(2_000)).is_some(), "an address of 2 000 characters fits")?;
        be::eq!(read("p", &link(2_001)), None, "2 001 do not")?;
        let asset = format!("asset:{}", "0".repeat(64));
        let float = json!({ "files": [{ "src": asset, "name": "a", "size": 12.0 }] });
        let read_back = be::some!(read("p", &float), "a size spelt as a float reads")?;
        be::eq!(
            read_back.to_json(),
            json!({ "files": [{ "src": asset, "name": "a", "size": 12 }] }),
            "as its whole number"
        )?;
        Ok(())
    }

    /// The copy holds what reads, by id, at most 200 of them, and is none when nothing reads.
    ///
    /// Mutations: a malformed value copied, the copy answered empty instead of none, the 201st value kept, or the
    /// values kept in another order than by id (the copy then changes with no value changing).
    #[test]
    fn the_copy_holds_what_reads_and_none_is_none() -> erris::Result<()> {
        let good = json!({ "text": "x" });
        let bad = json!({ "text": 5 });
        be::eq!(copy([("p2", &good), ("p1", &bad)]), Some(json!({ "p2": { "text": "x" } })), "the bad one goes")?;
        be::eq!(copy([("p1", &bad)]), None, "nothing that reads is no copy")?;
        be::eq!(copy(std::iter::empty()), None, "and neither is nothing")?;
        let keys: Vec<String> = (0..201).map(|at| format!("k{at:03}")).rev().collect();
        let many = copy(keys.iter().map(|key| (key.as_str(), &good)));
        let many = be::some!(many, "201 values copy")?;
        let held = be::some!(many.as_object(), "as an object")?;
        be::eq!(held.len(), 200, "at most 200 of them")?;
        be::sure!(held.contains_key("k199") && !held.contains_key("k200"), "the first 200 by id")?;
        Ok(())
    }
}
