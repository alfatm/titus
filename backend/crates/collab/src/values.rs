//! A row's values as its document holds them (D-052): the root map `values`, one plain JSON object a property, read
//! into the copy the server keeps beside the page ([`model::values::copy`]).

use serde_json::{Map, Number, Value as Json};
use yrs::{Any, Map as _, Out, ReadTxn};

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
