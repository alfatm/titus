//! Templates in the lists the search index answers, over a real PostgreSQL: a template and the page under it are in no
//! list of the pages that stand, the ordinary pages beside them are, and a link within a template to its own block
//! lands. The index rows are planted directly. Every test takes a database of its own from `testkit` and carries
//! `#[ignore = "database"]`; they run under `just test-db -p search templates`.

use crate::query::{self, Ask};
use crate::refs::{self, BlockRef, State};
use crate::{tags, tasks};
use erris::be;
use erris::prelude::*;
use model::id::{PageId, UserId};
use sqlx::PgPool;
use std::collections::BTreeSet;
use testkit::Database;

/// The pages every test reads: two ordinary pages, a template, and a page under the template.
struct Set {
    plain: PageId,
    other: PageId,
    template: PageId,
    under: PageId,
}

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

/// A page with its index mark and one open to-do block `b` reading "alpha task", wearing the tag `shared`; its
/// `position` is its id as text.
async fn page(pool: &PgPool, parent: Option<PageId>, template: bool, author: UserId) -> erris::Result<PageId> {
    let id = PageId::generate();
    sqlx::query(
        "INSERT INTO pages (id, parent_id, position, title, created_by, template) VALUES ($1, $2, $3, 'Alpha', $4, $5)",
    )
    .bind(id.0)
    .bind(parent.map(|parent_id| parent_id.0))
    .bind(id.to_string())
    .bind(author.0)
    .bind(template)
    .execute(pool)
    .await?;
    sqlx::query("INSERT INTO search_pages (page_id, indexed_seq) VALUES ($1, 1)").bind(id.0).execute(pool).await?;
    sqlx::query(
        "INSERT INTO search_blocks (page_id, block_id, pos, body, task_done)
         VALUES ($1, 'b', 'a0', 'alpha task', false)",
    )
    .bind(id.0)
    .execute(pool)
    .await?;
    sqlx::query("INSERT INTO page_tags (page_id, tag, name) VALUES ($1, 'shared', 'shared')")
        .bind(id.0)
        .execute(pool)
        .await?;
    Ok(id)
}

/// A link from block `b` of `source` to `target` (its block `block`, when given).
async fn link(pool: &PgPool, source: PageId, target: PageId, block: Option<&str>) -> erris::Result<()> {
    let kind = if block.is_some() { "block_mention" } else { "mention" };
    sqlx::query(
        "INSERT INTO links (source_page, source_block, kind, target_page, target_block) VALUES ($1, 'b', $2, $3, $4)",
    )
    .bind(source.0)
    .bind(kind)
    .bind(target.0)
    .bind(block)
    .execute(pool)
    .await?;
    Ok(())
}

/// The set, every page linking to `plain`, and the template's block linking to its own block.
async fn set(pool: &PgPool) -> erris::Result<Set> {
    let author = member(pool).await?;
    let plain = page(pool, None, false, author).await?;
    let other = page(pool, None, false, author).await?;
    let template = page(pool, None, true, author).await?;
    let under = page(pool, Some(template), false, author).await?;
    for source in [other, template, under] {
        link(pool, source, plain, None).await?;
    }
    Ok(Set { plain, other, template, under })
}

// Mutation caught: `AND NOT template` taken off the start of the search's walk, so a template or a page under one is
// found.
#[tokio::test]
#[ignore = "database"]
async fn a_search_finds_no_template() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let set = set(pool).await?;
    let found = query::search(pool, &Ask { query: "alpha", ..Ask::default() }).await?;
    let ids: BTreeSet<PageId> = found.pages.iter().map(|hit| hit.page.id).collect();
    be::eq!(ids, BTreeSet::from([set.plain, set.other]), "the ordinary pages, and they alone")?;
    Ok(())
}

// Mutation caught: `AND NOT template` taken off the start of the tags' walk, so a template's tag is counted.
#[tokio::test]
#[ignore = "database"]
async fn the_workspace_tags_count_no_template() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let _set = set(pool).await?;
    let worn = tags::workspace(pool).await?;
    let counts: Vec<(String, i64)> = worn.into_iter().map(|tag| (tag.key, tag.count)).collect();
    be::eq!(counts, vec![("shared".to_owned(), 2)], "worn by the two ordinary pages")?;
    Ok(())
}

// Mutation caught: `AND NOT template` taken off the start of the tasks' walk, so a template's to-do is a task.
#[tokio::test]
#[ignore = "database"]
async fn the_tasks_hold_no_template() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let set = set(pool).await?;
    let listed = tasks::list(pool, tasks::Ask { done: false, mine: None, under: None, limit: 100 }).await?;
    let pages: BTreeSet<PageId> = listed.tasks.iter().map(|task| task.page).collect();
    be::eq!(pages, BTreeSet::from([set.plain, set.other]), "the ordinary pages' to-dos alone")?;
    be::eq!(listed.total, 2, "counted alike")?;
    Ok(())
}

// Mutation caught: `AND NOT template` taken off the start of the backlinks' walk, so a template, or a page under one,
// links to a page.
#[tokio::test]
#[ignore = "database"]
async fn a_template_is_no_backlink() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let set = set(pool).await?;
    let found = refs::backlinks(pool, set.plain).await?;
    let pages: Vec<PageId> = found.links.iter().map(|link| link.page.id).collect();
    be::eq!(pages, vec![set.other], "the ordinary page links, the template and its page do not")?;
    be::eq!((found.total, found.pages), (1, 1), "counted alike")?;
    Ok(())
}

// Mutation caught: the resolver's walk leaving templates out, so a link within a template to its own block, or to a
// block of a page under it, answers `trashed`.
#[tokio::test]
#[ignore = "database"]
async fn a_block_of_a_template_lands() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let set = set(pool).await?;
    let asked =
        [BlockRef { page: set.template, block: "b".to_owned() }, BlockRef { page: set.under, block: "b".to_owned() }];
    let resolved = refs::resolve(pool, &asked).await?;
    let states: Vec<State> = resolved.iter().map(|one| one.state).collect();
    be::eq!(states, vec![State::Live, State::Live], "both stand")?;
    Ok(())
}
