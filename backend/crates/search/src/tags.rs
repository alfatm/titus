//! A page's tags as the index keeps them (D-047), and the workspace's tags read from them. The truth is the page's own
//! map: a tag is there while a page wears it, and no list of tags is kept apart.

use erris::prelude::*;
use model::tag::{KEY_PREFIX, TAGS_PER_PAGE, clean};
use sqlx::PgPool;
use std::collections::BTreeMap;
use yrs::{Any, Doc, Map, Out, Transact};

/// The most tags the workspace's list answers.
pub const TAGS_LIST_MAX: i64 = 2000;

/// One tag a page wears.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Tag {
    /// [`model::tag::key`] of the name: what a search and the list compare.
    pub key: String,
    /// The name as the page wears it, cleaned.
    pub name: String,
}

/// One tag of the workspace.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WornTag {
    pub key: String,
    /// The form most pages wear; among forms worn as often, the first by character code.
    pub name: String,
    /// How many pages wear this very tag (those wearing only one within it not counted).
    pub count: i64,
}

/// The tags of `doc`, by key: every entry of the root map `page` whose key starts with [`KEY_PREFIX`] and whose value
/// is a string with a clean name. The key is computed again from the value, whatever the entry's own key says; two
/// entries giving one key are one, the first in the order of their stored keys; at most [`TAGS_PER_PAGE`], the first
/// by key.
pub fn tags(doc: &Doc) -> Vec<Tag> {
    // The root is taken before the transaction opens: `get_or_insert_map` takes a write transaction of its own.
    let root = doc.get_or_insert_map("page");
    let txn = doc.transact();
    let mut stored: BTreeMap<String, String> = BTreeMap::new();
    for (entry, value) in root.iter(&txn) {
        if !entry.starts_with(KEY_PREFIX) {
            continue;
        }
        let Out::Any(Any::String(name)) = value else {
            continue;
        };
        stored.insert(entry.to_owned(), name.to_string());
    }
    let mut by_key: BTreeMap<String, String> = BTreeMap::new();
    for name in stored.into_values() {
        // The key of the value as stored, as `model::tag::key` makes it: cleaning twice may differ (`# #a`).
        let name = clean(&name);
        let tag = name.to_lowercase();
        if tag.is_empty() {
            continue;
        }
        by_key.entry(tag).or_insert(name);
    }
    by_key.into_iter().take(TAGS_PER_PAGE).map(|(key, name)| Tag { key, name }).collect()
}

/// Every tag worn by a page that stands (neither trashed nor under a trashed page), by key, at most
/// [`TAGS_LIST_MAX`].
pub async fn workspace(pool: &PgPool) -> erris::Result<Vec<WornTag>> {
    let rows: Vec<(String, String, i64)> = sqlx::query_as(WORKSPACE).bind(TAGS_LIST_MAX).fetch_all(pool).await?;
    Ok(rows.into_iter().map(|(key, name, count)| WornTag { key, name, count }).collect())
}

/// The tags of the pages that stand: each key once, the form worn by the most of them (the first by character code
/// among equals), and how many wear it. `$1`: how many tags at most.
const WORKSPACE: &str = "
    WITH RECURSIVE visible AS (
        SELECT id FROM pages WHERE parent_id IS NULL AND trashed_at IS NULL
        UNION ALL
        SELECT p.id FROM pages p JOIN visible v ON p.parent_id = v.id WHERE p.trashed_at IS NULL
    ),
    forms AS (
        SELECT t.tag, t.name, count(*) AS worn
        FROM page_tags t
        JOIN visible v ON v.id = t.page_id
        GROUP BY t.tag, t.name
    )
    SELECT f.tag, (array_agg(f.name ORDER BY f.worn DESC, f.name COLLATE \"C\"))[1], sum(f.worn)::bigint
    FROM forms f
    GROUP BY f.tag
    ORDER BY f.tag
    LIMIT $1
";
