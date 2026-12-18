//! The seed against a real PostgreSQL: a full run on an empty database — members, tree order, title
//! copies, trash, and every page's content through the journal; a second run that changes nothing; and a
//! member who signed in before the seed keeps their account. The journal runs over a store that answers
//! an error for every put and get — appending and loading touch only PostgreSQL, and a seed that reached
//! the store would fail loudly. They carry `#[ignore = "database"]` and run under `just test-db`.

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
use yrs::{Doc, GetString, Map, Transact};

/// The issuer every test seeds under — the pair it keys accounts by, beside the dataset's subjects.
const ISSUER: &str = "http://issuer.test";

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

/// The titles of a parent's children in the tree, in the order the tree answers them.
fn row_titles(tree: &[pages::Page], parent: PageId) -> Vec<&str> {
    tree.iter().filter(|page| page.parent_id == Some(parent)).map(|page| page.title.as_str()).collect()
}

/// A full run on an empty database: the two members with the dataset's subjects under the given issuer,
/// the tree standing in dataset order with its titles copied (the trashed leaf absent, the trash holding
/// it), and every page's own journal carrying its title and exactly its blocks.
///
/// Mutation this catches: the title copy not passed with the append — the tree stands untitled; the
/// sibling order lost — a row answers shuffled, or every page at the head; content missing — a page's
/// journal holds no edit, or not the one that carries its blocks.
#[tokio::test]
#[ignore = "database"]
async fn a_full_run_fills_an_empty_database() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let demo = dataset::demo()?;
    let journal = journal(pool);
    let outcome = be::ok!(seed::run(pool, &journal, ISSUER, &demo).await, "the seed runs on the empty database")?;

    let keys: Vec<&str> = outcome.members.iter().map(|(key, _id)| key.as_str()).collect();
    be::eq!(keys.as_slice(), ["dev", "dev2"], "both members, in dataset order")?;
    be::eq!(outcome.already, None, "nothing stood before the run")?;
    be::eq!(outcome.created, 7, "all seven pages were made")?;
    be::eq!(outcome.trashed, 1, "one of them went to the trash")?;

    let accounts: Vec<(String, String)> =
        sqlx::query_as("SELECT oidc_issuer, oidc_subject FROM users ORDER BY oidc_subject").fetch_all(pool).await?;
    let mut wanted: Vec<(String, String)> =
        demo.members.iter().map(|member| (ISSUER.to_string(), member.subject.clone())).collect();
    wanted.sort();
    be::eq!(accounts.as_slice(), wanted.as_slice(), "two users, the dataset's subjects, under the given issuer")?;

    let tree = be::ok!(pages::tree(pool).await, "the tree answers")?;
    be::eq!(tree.len(), 6, "six pages stand — the trashed leaf is absent")?;
    let top: Vec<&str> = tree.iter().filter(|page| page.parent_id.is_none()).map(|page| page.title.as_str()).collect();
    be::eq!(top.as_slice(), ["Добро пожаловать в Titus", "Проекты"], "the top level stands in dataset order")?;
    for (parent, row) in [
        ("Добро пожаловать в Titus", ["Как пользоваться редактором", "Задачи на неделю"].as_slice()),
        ("Проекты", ["Titus"].as_slice()),
        ("Titus", ["Заметки со встречи"].as_slice()),
    ] {
        let id = be::some!(tree.iter().find(|page| page.title == parent).map(|page| page.id), "the parent stands")?;
        let read = row_titles(&tree, id);
        be::eq!(read.as_slice(), row, "the children of `{parent}` stand in dataset order")?;
    }

    let list = be::ok!(pages::trashed(pool).await, "the trash answers")?;
    be::eq!(list.len(), 1, "the trash holds one page")?;
    let marked = be::some!(list.first(), "the trash entry")?;
    be::eq!(marked.page.title.as_str(), "Старый черновик", "the old draft sits in the trash")?;

    let mut specs = Vec::new();
    dataset::walk(&demo.pages, &mut specs);
    for spec in specs {
        // The page that spec wrote: the tree for a standing one, the trash list for the marked leaf.
        let id = if spec.trashed {
            let entry = be::some!(
                list.iter().find(|entry| entry.page.title == spec.title),
                "the trashed page `{}` stands in the trash",
                spec.title
            )?;
            entry.page.id
        } else {
            let row = be::some!(
                tree.iter().find(|page| page.title == spec.title),
                "the page `{}` stands in the tree",
                spec.title
            )?;
            row.id
        };
        let page = be::ok!(pages::get(pool, id).await, "the page reads by id")?;
        content_matches(&journal, &page, spec).await?;
    }
    Ok(())
}

/// The page's journal, applied: its title text and exactly as many block entries as its spec.
async fn content_matches(
    journal: &PgJournal<FailingStore>,
    page: &pages::Page,
    spec: &dataset::PageSpec,
) -> erris::Result<()> {
    let updates = be::ok!(journal.load(page.id).await, "the page's journal answers")?;
    be::eq!(updates.len(), 1, "the page carries exactly the one edit the seed appended")?;
    let doc = doc_of(&updates)?;
    // The roots before the transaction: `Doc::get_or_insert_*` takes its own write transaction.
    let title_root = doc.get_or_insert_text("title");
    let blocks = doc.get_or_insert_map("blocks");
    let txn = doc.transact();
    let title = title_root.get_string(&txn);
    be::eq!(title.as_str(), spec.title.as_str(), "the document holds the page's title")?;
    let count = usize::try_from(blocks.len(&txn)).wrap_report("the block count does not fit in a usize")?;
    be::eq!(count, spec.blocks.len(), "and one entry per block of the page `{}`", spec.title)?;
    Ok(())
}

/// A second run answers the marker and changes nothing: no page made, the tree standing as it stood,
/// the edits and the users rows none the wiser.
///
/// Mutation this catches: a seed that duplicates — the marker check dropped, and the second run plants a
/// second copy of every page and doubles the journal.
#[tokio::test]
#[ignore = "database"]
async fn a_second_run_finds_the_demo_and_changes_nothing() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let demo = dataset::demo()?;
    let journal = journal(pool);
    be::ok!(seed::run(pool, &journal, ISSUER, &demo).await, "the first run fills the database")?;
    let before = be::ok!(pages::tree(pool).await, "the tree answers")?;
    let edits_before = rows(pool, "edits").await?;
    let users_before = rows(pool, "users").await?;

    let second = be::ok!(seed::run(pool, &journal, ISSUER, &demo).await, "the second run answers")?;
    let welcome = be::some!(before.first(), "the first standing page is the marker")?;
    be::eq!(second.already, Some(welcome.id), "the marker is the welcome page")?;
    be::eq!(second.created, 0, "no page was made")?;
    be::eq!(second.trashed, 0, "nothing went to the trash")?;
    be::eq!(second.members.len(), 2, "the members were still upserted")?;

    let after = be::ok!(pages::tree(pool).await, "the tree answers again")?;
    be::eq!(after.as_slice(), before.as_slice(), "the tree stands exactly as it stood")?;
    be::eq!(rows(pool, "edits").await?, edits_before, "the journal holds the same edits")?;
    be::eq!(rows(pool, "users").await?, users_before, "and the same users")?;
    Ok(())
}

/// A member who signed in before the seed keeps their id: the same subject answers the account the seed
/// writes pages under, and no second account appears.
///
/// Mutation this catches: a seed that makes a second account for the dex user — it would sign in under
/// another key or insert beside the standing row, and the person would open an empty workspace.
#[tokio::test]
#[ignore = "database"]
async fn a_member_signed_in_before_the_seed_keeps_their_account() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let demo = dataset::demo()?;
    let dev = be::some!(demo.members.first(), "the dataset's first member")?;
    let profile = oidc::Profile {
        subject: dev.subject.clone(),
        email: None,
        email_verified: None,
        name: Some("signed in first".to_string()),
        picture: None,
    };
    let before =
        be::ok!(auth::sign_in::sign_in(pool, ISSUER, &profile).await, "the dev user signed in once before the seed")?;

    let journal = journal(pool);
    let outcome = be::ok!(seed::run(pool, &journal, ISSUER, &demo).await, "the seed runs")?;
    be::eq!(outcome.members.first().map(|(_key, id)| *id), Some(before), "the seed's upsert answered the standing id")?;

    let tree = be::ok!(pages::tree(pool).await, "the tree answers")?;
    let welcome = be::some!(tree.first(), "the first standing page")?;
    be::eq!(welcome.created_by, before, "the demo's pages were made by the account that stood before the seed")?;
    be::eq!(rows(pool, "users").await?, 2, "and still only the two accounts stand")?;
    Ok(())
}
