//! A page's tags read from documents built as the editor writes them (D-047). Plain `#[test]`s — nothing here needs a
//! database.

use crate::tags::{Tag, tags};
use erris::be;
use erris::prelude::*;
use model::tag::TAGS_PER_PAGE;
use yrs::{Any, Doc, Map, MapPrelim, Transact};

/// A document whose root map `page` holds `entries`, each a key and a value.
fn page_of(entries: &[(&str, Any)]) -> Doc {
    let doc = Doc::new();
    let page = doc.get_or_insert_map("page");
    let mut txn = doc.transact_mut();
    for (key, value) in entries {
        page.insert(&mut txn, *key, value.clone());
    }
    drop(txn);
    doc
}

/// A tag as `tags` answers it.
fn tag(key: &str, name: &str) -> Tag {
    Tag { key: key.to_owned(), name: name.to_owned() }
}

/// Each `tag:` entry holding a string with a clean name is a tag, keyed again from its value and ordered by that key;
/// every other entry of the map is none.
///
/// Mutation this catches: the entry's own key trusted (`tag:zzz` holding `Alpha` would sort last and key as `zzz`);
/// the name not cleaned (` #Beta ` reaching the index with its `#`); a value that is no string read (a number, a nested
/// map); an entry without the prefix read (`icon`); a blank name kept as a tag with an empty key.
#[test]
fn a_tag_is_a_prefixed_entry_holding_a_clean_name() -> erris::Result<()> {
    let doc = page_of(&[
        ("icon", Any::from("🌿")),
        ("tag:zzz", Any::from("Alpha")),
        ("tag:beta", Any::from(" #Beta ")),
        ("tag:number", Any::from(7.0)),
        ("tag:blank", Any::from(" # ")),
        ("tags", Any::from("Gamma")),
    ]);
    let page = doc.get_or_insert_map("page");
    {
        let mut txn = doc.transact_mut();
        page.insert(&mut txn, "tag:nested", MapPrelim::default());
    }
    be::eq!(tags(&doc), vec![tag("alpha", "Alpha"), tag("beta", "Beta")], "the two clean names, by their keys")?;
    Ok(())
}

/// Two entries giving one key are one tag, the first in the order of their stored keys; at most fifty, the first fifty
/// by key.
///
/// Mutation this catches: the last entry winning (`tag:b-copy`'s `PROJECT` over `tag:a`'s `Project`); duplicates kept
/// as two tags; no limit, or the limit taken in stored order rather than by key.
#[test]
fn one_key_is_one_tag_and_fifty_at_most() -> erris::Result<()> {
    let doc = page_of(&[("tag:b-copy", Any::from("PROJECT")), ("tag:a", Any::from("Project"))]);
    be::eq!(tags(&doc), vec![tag("project", "Project")], "the first stored key's form stands")?;

    let names: Vec<String> = (0..TAGS_PER_PAGE + 5).map(|n| format!("t{n:03}")).collect();
    // Stored under keys that sort the other way round, so the first fifty by stored key are the last by tag key.
    let entries: Vec<(String, Any)> =
        names.iter().enumerate().map(|(n, name)| (format!("tag:{:03}", 999 - n), Any::from(name.as_str()))).collect();
    let borrowed: Vec<(&str, Any)> = entries.iter().map(|(key, value)| (key.as_str(), value.clone())).collect();
    let many = tags(&page_of(&borrowed));
    be::eq!(many.len(), TAGS_PER_PAGE, "fifty at most")?;
    let first = many.first().map(|tag| tag.key.as_str());
    let last = many.last().map(|tag| tag.key.as_str());
    be::eq!(first, Some("t000"), "the first by key")?;
    be::eq!(last, Some("t049"), "through the fiftieth by key")?;
    Ok(())
}
