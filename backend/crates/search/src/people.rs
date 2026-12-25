//! Whom a page's text names, as the index keeps it (D-036): read from exactly the texts its links are read from
//! ([`crate::links`]), so a name stands where a reader sees it and nowhere else. An Inbox entry about a page's text is
//! shown while its block still names the member here.

use crate::links;
use model::id::UserId;
use model::inline::people_of;
use std::collections::BTreeSet;
use yrs::Doc;

/// Whom the live blocks of `doc` name (D-036): `(block, member)`, each once, sorted.
pub fn people(doc: &Doc) -> Vec<(String, UserId)> {
    let mut found: BTreeSet<(String, UserId)> = BTreeSet::new();
    for block in links::shown_blocks(doc) {
        for html in &block.texts {
            for member in people_of(html) {
                found.insert((block.key.clone(), member));
            }
        }
    }
    found.into_iter().collect()
}
