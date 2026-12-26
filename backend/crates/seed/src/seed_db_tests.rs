//! The seed against a real PostgreSQL: a full run on an empty database — offidia's tree standing in English
//! with its title copies, its icons, its trash and every page's content through the journal, and the counts
//! the run answers with; a second run that changes nothing; and a member who signed in before the seed keeps
//! their account. The journal runs over a store that answers an error for every put and get — appending and
//! loading touch only PostgreSQL, and a seed that reached the store would fail loudly. They carry
//! `#[ignore = "database"]` and run under `just test-db`.

use crate::{dataset, seed};
use erris::be;
use erris::prelude::*;
use journal::{ObjectStore, PgJournal, SealLimits};
use model::id::PageId;
use model::journal::Journal;
use sqlx::{AssertSqlSafe, PgPool};
use std::sync::Arc;
use testkit::Database;
use yrs::updates::decoder::Decode;
use yrs::{Any, Doc, GetString, Map, Out, Transact};

/// The issuer every test seeds under — the pair it keys accounts by, beside the members' subjects.
const ISSUER: &str = "http://issuer.test";

/// offidia's start page, translated: the marker a second run finds.
const MARKER: &str = "Getting started";

/// The store a seed must never reach: every answer is an error.
struct FailingStore;

impl ObjectStore for FailingStore {
    async fn put(&self, key: &str, _bytes: Vec<u8>) -> erris::Result<()> {
        Err(erris::report!("the seed reached the object store at `{key}`: it writes no segment"))
    }

    async fn get(&self, key: &str) -> erris::Result<Option<Vec<u8>>> {
        Err(erris::report!("the seed reached the object store at `{key}`: it reads no segment"))
    }
}

/// The journal of a run: PostgreSQL only, as the contract says appending is.
fn journal(pool: &PgPool) -> PgJournal<FailingStore> {
    PgJournal::new(pool.clone(), Arc::new(FailingStore), SealLimits::default())
}

/// Every stored update of a page, applied to a fresh doc.
fn doc_of(updates: &[Vec<u8>]) -> erris::Result<Doc> {
    let doc = Doc::new();
    {
        let mut txn = doc.transact_mut();
        for update in updates {
            let decoded = be::ok!(Decode::decode_v1(update), "a stored update decodes as v1")?;
            let outcome = txn.apply_update(decoded);
            be::ok!(outcome, "a stored update applies to a fresh doc")?;
        }
    }
    Ok(doc)
}

/// How many rows a table holds. Both tables this asks are named by literals in this file.
async fn rows(pool: &PgPool, table: &str) -> erris::Result<i64> {
    let count: i64 = sqlx::query_scalar(AssertSqlSafe(format!("SELECT count(*) FROM {table}"))).fetch_one(pool).await?;
    Ok(count)
}

/// The titles of a parent's children, in the order the tree answers them.
fn row_titles(tree: &[pages::Page], parent: PageId) -> Vec<&str> {
    tree.iter().filter(|page| page.parent_id == Some(parent)).map(|page| page.title.as_str()).collect()
}

/// The page of the tree with this title.
fn standing<'a>(tree: &'a [pages::Page], title: &str) -> erris::Result<&'a pages::Page> {
    let page = tree.iter().find(|page| page.title == title);
    let page = be::some!(page, "the tree holds `{title}`")?;
    Ok(page)
}

/// A full run on an empty database: offidia's ten standing pages in English, hanging as offidia hangs them
/// and in offidia's order, with their emoji marks and one document read back whole; the trash holding offidia's
/// one deleted page; and the counts the run answers with.
///
/// Mutation this catches: the title copy not passed with the append — the tree stands untitled; the icon
/// kept out of the document — the page has no mark of its own; the icon copy not passed with the append —
/// the tree checks below fail, the copy never written; the sibling
/// order lost — a row answers shuffled, or every page at the head; a parent unresolved — a page lands at the
/// top level; content missing — a page's journal holds no edit, or not the one carrying its blocks; a page
/// left out of the count or counted twice — the report the person reads is a lie.
#[tokio::test]
#[ignore = "database"]
async fn a_full_run_fills_an_empty_database_with_offidias_demo() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let (demo, english) = dataset::demo()?;
    let journal = journal(pool);
    let outcome =
        be::ok!(seed::run(pool, &journal, ISSUER, &demo, &english).await, "the seed runs on the empty database")?;

    let keys: Vec<&str> = outcome.members.iter().map(|(key, _id)| key.as_str()).collect();
    be::eq!(keys.as_slice(), ["dev", "dev2"], "both development members, in the seed's order")?;
    be::eq!(outcome.already, None, "nothing stood before the run")?;
    be::eq!(outcome.created, 11, "ten standing pages and one trashed")?;
    be::eq!(outcome.trashed, 1, "one of them marked in the trash")?;
    be::eq!(outcome.databases, 20, "twenty pages wait for the databases wave")?;
    be::eq!(outcome.subpages, 0, "every sub-page block named a page that was written")?;
    be::eq!(outcome.icons, 1, "one page is marked with an `asset:` picture")?;
    let skipped: usize = outcome.blocks.values().sum();
    be::eq!(skipped, 13, "blocks of types Titus has none for")?;
    for kind in ["equation", "video", "audio", "pdf", "bookmark", "embed"] {
        be::eq!(outcome.blocks.get(kind), None, "{kind} blocks are written now")?;
    }
    be::eq!(outcome.blocks.get("table"), None, "tables are written now")?;
    be::eq!(outcome.blocks.get("toc"), None, "tables of contents are written now")?;
    be::eq!(outcome.blocks.get("breadcrumb"), None, "the breadcrumb is written now")?;
    for kind in ["columns", "column"] {
        be::eq!(outcome.blocks.get(kind), None, "{kind} blocks are read into the blocks they hold")?;
    }
    be::eq!(outcome.blocks.get("synced"), Some(&3), "offidia's synced blocks among them")?;
    be::eq!(outcome.blocks.get("p"), None, "a type Titus has loses no block")?;

    let accounts: Vec<(String, String)> =
        sqlx::query_as("SELECT oidc_issuer, oidc_subject FROM users ORDER BY oidc_subject").fetch_all(pool).await?;
    let mut wanted: Vec<(String, String)> =
        seed::members().map(|member| (ISSUER.to_string(), member.subject.to_string())).collect();
    wanted.sort();
    be::eq!(accounts.as_slice(), wanted.as_slice(), "two users, the dex's subjects, under the given issuer")?;

    let tree = be::ok!(pages::tree(pool).await, "the tree answers")?;
    be::eq!(tree.len(), 10, "ten pages stand — the trashed one is absent")?;
    let top: Vec<&str> = tree.iter().filter(|page| page.parent_id.is_none()).map(|page| page.title.as_str()).collect();
    be::eq!(top.as_slice(), [MARKER], "offidia's start page is the only one at the top")?;
    let marker = standing(&tree, MARKER)?;
    be::eq!(marker.icon.as_deref(), Some("👋"), "and it keeps offidia's mark")?;
    for (parent, row) in [
        (
            MARKER,
            [
                "Block tour",
                "Demo: Website redesign",
                "Page features",
                "Databases",
                "Keyboard shortcuts and input rules",
            ]
            .as_slice(),
        ),
        ("Demo: Website redesign", ["Kickoff meeting notes"].as_slice()),
        ("Page features", ["Letter — serif font", "Full width · mono · small text", "Locked page"].as_slice()),
    ] {
        let row_parent = standing(&tree, parent)?;
        let read = row_titles(&tree, row_parent.id);
        be::eq!(read.as_slice(), row, "the children of `{parent}` stand in offidia's order")?;
    }
    let mono = standing(&tree, "Full width · mono · small text")?;
    be::eq!(mono.icon.as_deref(), None, "the page marked with a picture keeps no mark")?;

    let list = be::ok!(pages::trashed(pool).await, "the trash answers")?;
    be::eq!(list.len(), 1, "the trash holds one page")?;
    let marked = be::some!(list.first(), "the trash entry")?;
    be::eq!(marked.page.title.as_str(), "Old idea notes", "offidia's deleted page sits there")?;
    // Mutation this catches: the trash pass appending without the icon's copy — the deleted page loses its mark.
    be::eq!(marked.page.icon.as_deref(), Some("💭"), "with offidia's mark")?;

    let start = be::ok!(pages::get(pool, marker.id).await, "the marker page reads by id")?;
    let updates = be::ok!(journal.load(start.id).await, "its journal answers")?;
    be::eq!(updates.len(), 1, "the page carries exactly the one edit the seed appended")?;
    let doc = doc_of(&updates)?;
    let title_root = doc.get_or_insert_text("title");
    let page_root = doc.get_or_insert_map("page");
    let blocks = doc.get_or_insert_map("blocks");
    let txn = doc.transact();
    be::eq!(title_root.get_string(&txn).as_str(), MARKER, "the document holds the English title")?;
    let icon = match page_root.get(&txn, "icon") {
        Some(Out::Any(Any::String(mark))) => Some(mark.to_string()),
        _other => None,
    };
    be::eq!(icon.as_deref(), Some("👋"), "and the mark, under the root `page`'s key `icon`")?;
    let maps = usize::try_from(blocks.len(&txn)).wrap_report("the block count does not fit in a usize")?;
    be::eq!(maps, 27, "and one entry per convertible block of `{MARKER}`")?;
    let tour = standing(&tree, "Block tour")?;
    let mut subpage: Option<String> = None;
    for (_key, out) in blocks.iter(&txn) {
        let Out::YMap(map) = out else {
            continue;
        };
        let field = map.get(&txn, "page");
        if let Some(Out::Any(Any::String(page))) = field {
            subpage = Some(page.to_string());
            // Every sub-page block of the start page names a seeded page; one of them is Block tour.
        }
    }
    let page_field = be::some!(subpage, "a sub-page block carries a `page` field")?;
    let wanted: Vec<String> = tree.iter().map(|page| page.id.to_string()).collect();
    be::sure!(wanted.contains(&page_field), "the field answers with a Titus page id: {page_field}")?;
    be::eq!(tour.title.as_str(), "Block tour", "offidia's second page stands under its English title")?;
    Ok(())
}

/// A second run answers the marker and changes nothing: no page made, the tree standing as it stood, the
/// edits and the users rows none the wiser.
///
/// Mutation this catches: a seed that duplicates — the marker check dropped, and the second run plants a
/// second copy of every page and doubles the journal.
#[tokio::test]
#[ignore = "database"]
async fn a_second_run_finds_the_demo_and_changes_nothing() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let (demo, english) = dataset::demo()?;
    let journal = journal(pool);
    be::ok!(seed::run(pool, &journal, ISSUER, &demo, &english).await, "the first run fills the database")?;
    let before = be::ok!(pages::tree(pool).await, "the tree answers")?;
    let marker = standing(&before, MARKER)?;
    let edits_before = rows(pool, "edits").await?;
    let users_before = rows(pool, "users").await?;

    let second = be::ok!(seed::run(pool, &journal, ISSUER, &demo, &english).await, "the second run answers")?;
    be::eq!(second.already, Some(marker.id), "the marker is offidia's start page")?;
    be::eq!(second.created, 0, "no page was made")?;
    be::eq!(second.trashed, 0, "nothing went to the trash")?;
    be::eq!(second.members.len(), 2, "the members were still upserted")?;

    let after = be::ok!(pages::tree(pool).await, "the tree answers again")?;
    be::eq!(after.as_slice(), before.as_slice(), "the tree stands exactly as it stood")?;
    be::eq!(rows(pool, "edits").await?, edits_before, "the journal holds the same edits")?;
    be::eq!(rows(pool, "users").await?, users_before, "and the same users")?;
    Ok(())
}

/// A member who signed in before the seed keeps their id: the same subject answers the account the seed writes
/// pages under, and no second account appears.
///
/// Mutation this catches: a seed that makes a second account for the dex user — it would sign in under another
/// key or insert beside the standing row, and the person would open an empty workspace.
#[tokio::test]
#[ignore = "database"]
async fn a_member_signed_in_before_the_seed_keeps_their_account() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let (demo, english) = dataset::demo()?;
    let dev = be::some!(seed::members().next(), "the seed's first member")?;
    let profile = oidc::Profile {
        subject: dev.subject.to_string(),
        email: None,
        email_verified: None,
        name: Some("signed in first".to_string()),
        picture: None,
    };
    let before =
        be::ok!(auth::sign_in::sign_in(pool, ISSUER, &profile).await, "the dev user signed in once before the seed")?;

    let journal = journal(pool);
    let outcome = be::ok!(seed::run(pool, &journal, ISSUER, &demo, &english).await, "the seed runs")?;
    be::eq!(outcome.members.first().map(|(_key, id)| *id), Some(before), "the seed's upsert answered the standing id")?;

    let tree = be::ok!(pages::tree(pool).await, "the tree answers")?;
    let marker = standing(&tree, MARKER)?;
    be::eq!(marker.created_by, before, "the demo's pages were made by the account that stood before the seed")?;
    be::eq!(rows(pool, "users").await?, 2, "and still only the two accounts stand")?;
    Ok(())
}
