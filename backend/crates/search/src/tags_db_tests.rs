//! A page's tags over a real PostgreSQL (D-047): what a reindex writes, how they narrow a search and are found by its
//! words, and the workspace's list of them. The tag rows are planted directly except in the test that reads a page
//! through the journal. Every test takes a database of its own from `testkit` and carries `#[ignore = "database"]`;
//! they run under `just test-db -p search tags`.

use crate::index;
use crate::query::{self, Ask, Order, TAGS_ASKED_MAX};
use crate::tags::{self, WornTag};
use erris::be;
use erris::prelude::*;
use journal::{ObjectStore, PgJournal, SealLimits};
use model::id::{PageId, UserId};
use model::journal::{EditMeta, Journal};
use sqlx::PgPool;
use std::sync::Arc;
use testkit::Database;
use yrs::{Doc, Map, ReadTxn, StateVector, Transact};

/// The store that keeps nothing: the pages here are small and unsealed, and the journal must never ask it for anything.
#[derive(Debug)]
struct RefusingStore;

impl ObjectStore for RefusingStore {
    async fn put(&self, _key: &str, _bytes: Vec<u8>) -> erris::Result<()> {
        Err(erris::report!("the test store refuses to keep anything"))
    }

    async fn get(&self, _key: &str) -> erris::Result<Option<Vec<u8>>> {
        Err(erris::report!("the test store keeps nothing to read"))
    }
}

/// A member to own pages: `pages` demands a `users` row.
async fn member(pool: &PgPool) -> erris::Result<UserId> {
    let author = UserId::generate();
    sqlx::query("INSERT INTO users (id, oidc_issuer, oidc_subject, name) VALUES ($1, $2, $3, $4)")
        .bind(author.0)
        .bind("http://issuer.test")
        .bind(format!("subject-{author}"))
        .bind("A member")
        .execute(pool)
        .await?;
    Ok(author)
}

/// A page of the tree with a title, a parent and a trash mark, and its index mark; its `position` is its id as text.
async fn page(
    pool: &PgPool,
    title: &str,
    parent: Option<PageId>,
    trashed: bool,
    author: UserId,
) -> erris::Result<PageId> {
    let id = PageId::generate();
    sqlx::query(
        "INSERT INTO pages (id, parent_id, position, title, created_by, trashed_at, trashed_by)
         VALUES ($1, $2, $3, $4, $5, CASE WHEN $6 THEN now() ELSE NULL END, CASE WHEN $6 THEN $5 ELSE NULL END)",
    )
    .bind(id.0)
    .bind(parent.map(|parent_id| parent_id.0))
    .bind(id.to_string())
    .bind(title)
    .bind(author.0)
    .bind(trashed)
    .execute(pool)
    .await?;
    sqlx::query("INSERT INTO search_pages (page_id, indexed_seq) VALUES ($1, 1)").bind(id.0).execute(pool).await?;
    Ok(id)
}

/// The page wears these names, planted as the index writes them: the key, then the name.
async fn wear(pool: &PgPool, page: PageId, names: &[&str]) -> erris::Result<()> {
    for name in names {
        sqlx::query("INSERT INTO page_tags (page_id, tag, name) VALUES ($1, $2, $3)")
            .bind(page.0)
            .bind(model::tag::key(name))
            .bind(*name)
            .execute(pool)
            .await?;
    }
    Ok(())
}

/// The ids a search answered, in its order.
async fn found(pool: &PgPool, ask: &Ask<'_>) -> erris::Result<Vec<PageId>> {
    let found = query::search(pool, ask).await?;
    Ok(found.pages.iter().map(|hit| hit.page.id).collect())
}

/// Names as a list the `Ask` takes.
fn names(names: &[&str]) -> Vec<String> {
    names.iter().map(|name| (*name).to_owned()).collect()
}

/// The page's tag rows, `(key, name)` by key.
async fn rows(pool: &PgPool, page: PageId) -> erris::Result<Vec<(String, String)>> {
    let rows = sqlx::query_as("SELECT tag, name FROM page_tags WHERE page_id = $1 ORDER BY tag")
        .bind(page.0)
        .fetch_all(pool)
        .await?;
    Ok(rows)
}

/// A reindex writes the page's tags as its map holds them, and the next one replaces them whole.
///
/// Mutation this catches: the tags not written; the old rows left (a tag taken off still found, or the insert refused
/// by the key); the stored key written in place of the one computed from the name; the raw name written uncleaned.
#[tokio::test]
#[ignore = "database"]
async fn a_reindex_writes_the_tags_and_replaces_them() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let id = page(pool, "Tagged", None, false, author).await?;
    let journal = PgJournal::new(pool.clone(), Arc::new(RefusingStore), SealLimits::default());

    let doc = Doc::new();
    let root = doc.get_or_insert_map("page");
    {
        let mut txn = doc.transact_mut();
        root.insert(&mut txn, "tag:projects/titus", "Projects / Titus");
        root.insert(&mut txn, "tag:old", "#Done");
    }
    let update = doc.transact().encode_state_as_update_v1(&StateVector::default());
    journal.append(id, author, &update, EditMeta::default()).await?;
    index::reindex(pool, &journal, id).await?;
    let expected =
        vec![("done".to_owned(), "Done".to_owned()), ("projects/titus".to_owned(), "Projects/Titus".to_owned())];
    be::eq!(rows(pool, id).await?, expected, "each tag its key and its clean name")?;

    let before = doc.transact().state_vector();
    {
        let mut txn = doc.transact_mut();
        root.remove(&mut txn, "tag:old");
        root.insert(&mut txn, "tag:ideas", "Ideas");
    }
    let update = doc.transact().encode_state_as_update_v1(&before);
    journal.append(id, author, &update, EditMeta::default()).await?;
    index::reindex(pool, &journal, id).await?;
    let expected =
        vec![("ideas".to_owned(), "Ideas".to_owned()), ("projects/titus".to_owned(), "Projects/Titus".to_owned())];
    be::eq!(rows(pool, id).await?, expected, "the tag taken off is gone and the new one is there")?;
    Ok(())
}

/// `tags` keeps the pages wearing every tag asked, itself or one within it; `without_tags` keeps those wearing none of
/// them nor one within; with words or without.
///
/// Mutation this catches: a prefix match (`projectsx` taken for within `projects`); within not read (`projects/titus`
/// missed by `projects`); any tag asked for every one; `without_tags` ignoring what lies within; the case of a name
/// asked mattering; a blank name refusing or matching nothing; the filters dropped when there are words.
#[tokio::test]
#[ignore = "database"]
async fn tags_narrow_the_search() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let a = page(pool, "a note", None, false, author).await?;
    wear(pool, a, &["Projects/Titus"]).await?;
    let b = page(pool, "b note", None, false, author).await?;
    wear(pool, b, &["projects", "Other"]).await?;
    let c = page(pool, "c note", None, false, author).await?;
    wear(pool, c, &["projectsx"]).await?;
    let d = page(pool, "d", None, false, author).await?;

    let by_title = |tags: &[&str], without: &[&str]| {
        Ask { order: Order::Title, tags: names(tags), without_tags: names(without), ..Ask::default() }
    };
    be::eq!(found(pool, &by_title(&["PROJECTS"], &[])).await?, vec![a, b], "the tag and the one within it")?;
    be::eq!(found(pool, &by_title(&["projects/titus"], &[])).await?, vec![a], "a level down, that tag alone")?;
    be::eq!(found(pool, &by_title(&["projects", "other"], &[])).await?, vec![b], "every tag asked is worn")?;
    be::eq!(found(pool, &by_title(&["projects", " # "], &[])).await?, vec![a, b], "a blank name is ignored")?;
    be::eq!(found(pool, &by_title(&[], &["projects"])).await?, vec![c, d], "none of it, nor within it")?;
    be::eq!(found(pool, &by_title(&["projects"], &["other"])).await?, vec![a], "both at once")?;

    let worded = Ask { query: "note", ..by_title(&["projects"], &[]) };
    be::eq!(found(pool, &worded).await?, vec![a, b], "the words and the tags narrow together")?;
    let hit = query::search(pool, &by_title(&["other"], &[])).await?;
    let first = be::some!(hit.pages.first(), "the page wearing it answers")?;
    be::eq!(first.tags, names(&["Other", "projects"]), "with the names of its tags, by key")?;
    Ok(())
}

/// More than ten tags of either kind is refused with its own code; names of one key count once.
///
/// Mutation this catches: no limit; the limit counting names before they are cleaned and joined by key (ten tags
/// written in two cases refused); the limit checked on one list only.
#[tokio::test]
#[ignore = "database"]
async fn more_than_ten_tags_are_refused() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ten: Vec<String> = (0..TAGS_ASKED_MAX).map(|n| format!("t{n}")).collect();
    let twice: Vec<String> = ten.iter().flat_map(|name| [name.clone(), name.to_uppercase()]).collect();
    let ask = Ask { tags: twice.clone(), without_tags: twice, ..Ask::default() };
    be::ok!(query::search(pool, &ask).await.into_std(), "ten tags of each kind, written in two cases, are taken")?;
    let eleven: Vec<String> = (0..=TAGS_ASKED_MAX).map(|n| format!("t{n}")).collect();
    for ask in [Ask { tags: eleven.clone(), ..Ask::default() }, Ask { without_tags: eleven.clone(), ..Ask::default() }]
    {
        let report = be::err!(query::search(pool, &ask).await.into_std(), "eleven tags are refused")?;
        let refused = report.unwrap_ref::<query::Error>().is_some_and(|err| matches!(err, query::Error::TooManyTags));
        be::sure!(refused, "as TooManyTags")?;
    }
    Ok(())
}

/// A word of the query found in a tag's name finds the page as a word of its text does: no block is named, and a
/// search of titles alone does not read it.
///
/// Mutation this catches: tags not read for words (the page lost); tags read for a search of titles alone; a tag's word
/// not joining the title's (`plan roadmap` needs both); the tag's key matched rather than its folded name.
#[tokio::test]
#[ignore = "database"]
async fn a_word_in_a_tag_finds_the_page() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let tagged = page(pool, "Plan", None, false, author).await?;
    wear(pool, tagged, &["Roadmap/Ёлка"]).await?;

    let found_all = query::search(pool, &Ask { query: "plan елк", ..Ask::default() }).await?;
    let hit = be::some!(found_all.pages.first(), "the title's word and the tag's word find the page")?;
    be::eq!(hit.page.id, tagged, "the tagged page")?;
    be::empty!(&hit.blocks, "and no block is named")?;
    let roadmap = found(pool, &Ask { query: "ROADMAP", ..Ask::default() }).await?;
    be::eq!(roadmap, vec![tagged], "a word of the tag alone finds it")?;
    let titles = found(pool, &Ask { query: "roadmap", titles_only: true, ..Ask::default() }).await?;
    be::empty!(&titles, "a search of titles alone does not read tags")?;
    Ok(())
}

/// The workspace's list: every tag worn by a page that stands, by key, in the form most pages wear (the first by
/// character code among equals), with how many pages wear that very tag.
///
/// Mutation this catches: a page in the trash, or under one, counted; the first form seen taken over the most worn;
/// the tie broken by the database's collation (`beta` before `Beta`); a tag within counted for the one above it; the
/// order by name rather than key.
#[tokio::test]
#[ignore = "database"]
async fn the_workspace_lists_the_tags_worn() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let one = page(pool, "one", None, false, author).await?;
    wear(pool, one, &["Work", "beta"]).await?;
    let two = page(pool, "two", None, false, author).await?;
    wear(pool, two, &["work", "Beta", "Work/Sub"]).await?;
    let three = page(pool, "three", None, false, author).await?;
    wear(pool, three, &["work"]).await?;
    let trashed = page(pool, "trashed", None, true, author).await?;
    wear(pool, trashed, &["WORK", "Gone"]).await?;
    let under = page(pool, "under", Some(trashed), false, author).await?;
    wear(pool, under, &["Hidden"]).await?;

    let worn = tags::workspace(pool).await?;
    let tag = |key: &str, name: &str, count: i64| WornTag { key: key.to_owned(), name: name.to_owned(), count };
    let expected = vec![tag("beta", "Beta", 2), tag("work", "work", 3), tag("work/sub", "Work/Sub", 1)];
    be::eq!(worn, expected, "the standing pages' tags, by key")?;
    Ok(())
}
