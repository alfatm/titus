//! Databases in the tree against PostgreSQL (D-052): the tree and the templates stop at a database, while the walks
//! that keep every page (Recent here) keep its rows; and `places` answers where a page the tree leaves out stands.
//! Every test takes a database of its own from `testkit` and carries `#[ignore = "database"]`; they run under `just
//! test-db -p pages databases`.

use crate::copy::place_template;
use crate::{self as pages, Error, recent};
use erris::be;
use erris::prelude::*;
use model::id::{PageId, UserId};
use sqlx::PgPool;
use testkit::Database;

async fn member(pool: &PgPool, name: &str) -> erris::Result<UserId> {
    let id = UserId::generate();
    sqlx::query("INSERT INTO users (id, oidc_issuer, oidc_subject, name) VALUES ($1, $2, $3, $4)")
        .bind(id.0)
        .bind("http://issuer.test")
        .bind(format!("subject-{name}-{id}"))
        .bind(name)
        .execute(pool)
        .await?;
    Ok(id)
}

/// Marks `page` a database, as the server does when it makes one.
async fn make_database(pool: &PgPool, page: PageId) -> erris::Result<()> {
    sqlx::query("UPDATE pages SET database = true WHERE id = $1").bind(page.0).execute(pool).await?;
    Ok(())
}

fn ids(pages: &[pages::Page]) -> Vec<PageId> {
    pages.iter().map(|page| page.id).collect()
}

/// A database's rows and the pages under them are neither in the tree nor among the templates' pages, the database
/// itself is, with its mark; Recent keeps a row like any page.
///
/// Mutations: the tree's walk going below a database (its rows in the sidebar), stopping at it (the database gone with
/// them), stopping below a row instead; the templates' walk going below one; the mark not read; Recent taught to skip
/// rows too.
#[tokio::test]
#[ignore = "database"]
async fn the_tree_and_the_templates_stop_at_a_database_and_recent_does_not() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = member(pool, "Ann").await?;
    let top = pages::create(pool, ann, None, None).await?.id;
    let base = pages::create(pool, ann, Some(top), None).await?.id;
    make_database(pool, base).await?;
    let row = pages::create(pool, ann, Some(base), None).await?.id;
    let under_row = pages::create(pool, ann, Some(row), None).await?.id;
    let beside = pages::create(pool, ann, Some(top), Some(base)).await?.id;

    let tree = pages::tree(pool).await?;
    be::eq!(ids(&tree), vec![top, base, beside], "the tree holds the database and stops there")?;
    let marked: Vec<bool> = tree.iter().map(|page| page.database).collect();
    be::eq!(marked, vec![false, true, false], "and says which page is one")?;

    let kept = PageId::generate();
    let mut tx = pool.begin().await?;
    place_template(&mut tx, ann, kept).await?;
    tx.commit().await?;
    let inner = pages::create(pool, ann, Some(kept), None).await?.id;
    make_database(pool, inner).await?;
    let inner_row = pages::create(pool, ann, Some(inner), None).await?.id;
    be::eq!(ids(&pages::templates(pool).await?), vec![kept, inner], "the templates stop at a database too")?;

    for page in [row, under_row, inner_row] {
        recent::note_opened(pool, ann, page).await?;
    }
    let opened: Vec<PageId> = recent::list(pool, ann, 10).await?.into_iter().map(|opened| opened.page.id).collect();
    be::eq!(opened, vec![under_row, row], "Recent keeps a row and the page under it, as any page")?;
    Ok(())
}

/// `places` answers each page asked, in order, with whether it stands and the pages above it from the top: a row, a
/// template's page, a page under a trashed one, one trashed itself; an id no page answers to is left out, and more
/// than 100 ids are refused.
///
/// Mutations: the ancestors answered bottom up, the page itself among them, `standing` read from the page alone (a
/// page under a trashed one called standing), an unknown id answered or failing the read, the order asked lost, the
/// limit off by one.
#[tokio::test]
#[ignore = "database"]
async fn places_answers_where_each_page_stands() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = member(pool, "Ann").await?;
    let top = pages::create(pool, ann, None, None).await?.id;
    let base = pages::create(pool, ann, Some(top), None).await?.id;
    make_database(pool, base).await?;
    let row = pages::create(pool, ann, Some(base), None).await?.id;
    let kept = PageId::generate();
    let mut tx = pool.begin().await?;
    place_template(&mut tx, ann, kept).await?;
    tx.commit().await?;
    let in_template = pages::create(pool, ann, Some(kept), None).await?.id;
    let doomed = pages::create(pool, ann, None, Some(top)).await?.id;
    let below_doomed = pages::create(pool, ann, Some(doomed), None).await?.id;
    pages::trash(pool, doomed, ann).await?;

    let asked = [row, PageId::generate(), in_template, below_doomed, doomed, top];
    let places = pages::places(pool, &asked).await?;
    let answered: Vec<(PageId, bool, Vec<PageId>)> =
        places.iter().map(|place| (place.page.id, place.standing, ids(&place.above))).collect();
    let want = vec![
        (row, true, vec![top, base]),
        (in_template, true, vec![kept]),
        (below_doomed, false, vec![doomed]),
        (doomed, false, vec![]),
        (top, true, vec![]),
    ];
    be::eq!(answered, want, "each page, whether it stands, and the pages above it from the top")?;

    let hundred: Vec<PageId> = std::iter::repeat_n(row, 100).collect();
    be::eq!(pages::places(pool, &hundred).await?.len(), 100, "100 ids are answered, the same twice included")?;
    let more: Vec<PageId> = std::iter::repeat_n(row, 101).collect();
    let refused = pages::places(pool, &more).await;
    let report = be::err!(refused, "101 ids are refused")?;
    be::sure!(matches!(report.unwrap_ref::<Error>(), Some(Error::TooMany(101))), "as too many")?;
    Ok(())
}
