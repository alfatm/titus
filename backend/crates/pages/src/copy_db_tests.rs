//! Copy placement and subtree reads against PostgreSQL.

use crate::copy::{CopyBelow, Original, TopAt, place_copies, standing_subtree};
use crate::{self as pages, Error};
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

fn original(page: &pages::Page) -> Original {
    Original {
        id: page.id,
        parent_id: page.parent_id,
        position: page.position.clone(),
        database: page.database,
        template_of: None,
    }
}

fn refused_as(report: &erris::Report, wanted: impl FnOnce(&Error) -> bool) -> bool {
    report.unwrap_ref::<Error>().is_some_and(wanted)
}

// Mutation caught: including a trashed subtree, dropping depth order, or omitting the requested root.
#[tokio::test]
#[ignore = "database"]
async fn the_subtree_lists_the_standing_pages_parents_first() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let by = member(pool, "author").await?;
    let a_id = PageId(uuid::Uuid::from_u128(u128::MAX));
    let b_id = PageId(uuid::Uuid::from_u128(1));
    let d_id = PageId(uuid::Uuid::from_u128(2));
    let position = pages::key_between(None, None)?;
    for (id, parent) in [(a_id, None), (b_id, Some(a_id)), (d_id, Some(b_id))] {
        sqlx::query("INSERT INTO pages (id, parent_id, position, title, created_by) VALUES ($1, $2, $3, '', $4)")
            .bind(id.0)
            .bind(parent.map(|parent| parent.0))
            .bind(&position)
            .bind(by.0)
            .execute(pool)
            .await?;
    }
    let a = pages::get(pool, a_id).await?;
    let b = pages::get(pool, b_id).await?;
    let d = pages::get(pool, d_id).await?;
    let c = pages::create(pool, by, Some(a.id), Some(b.id)).await?;
    let e = pages::create(pool, by, Some(c.id), None).await?;
    let _f = pages::create(pool, by, None, Some(a.id)).await?;
    pages::trash(pool, c.id, by).await?;
    assert_eq!(standing_subtree(pool, a.id).await?, vec![original(&a), original(&b), original(&d)]);
    assert_eq!(standing_subtree(pool, b.id).await?.first().map(|page| page.id), Some(b.id));
    let outcome = standing_subtree(pool, c.id).await;
    let c_error = be::err!(outcome, "C is trashed")?;
    assert!(refused_as(&c_error, |error| matches!(error, Error::Trashed(id) if *id == c.id)));
    let outcome = standing_subtree(pool, e.id).await;
    let e_error = be::err!(outcome, "E is hidden")?;
    assert!(refused_as(&e_error, |error| matches!(error, Error::Trashed(id) if *id == e.id)));
    let missing = PageId::generate();
    let outcome = standing_subtree(pool, missing).await;
    let missing_error = be::err!(outcome, "the id is missing")?;
    assert!(refused_as(&missing_error, |error| matches!(error, Error::NotFound(id) if *id == missing)));
    Ok(())
}

// Mutation caught: placing first or last, committing independently, taking the original's creator, or
// inserting every descendant under the root instead of its own copied parent.
#[tokio::test]
#[ignore = "database"]
async fn the_copies_land_after_the_original_and_stand_only_with_the_commit() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool, "author").await?;
    let copier = member(pool, "copier").await?;
    let x = pages::create(pool, author, None, None).await?;
    let a = pages::create(pool, author, None, Some(x.id)).await?;
    let hidden = pages::create(pool, author, None, Some(a.id)).await?;
    let y = pages::create(pool, author, None, Some(hidden.id)).await?;
    let b = pages::create(pool, author, Some(a.id), None).await?;
    let c = pages::create(pool, author, Some(b.id), None).await?;
    pages::trash(pool, hidden.id, author).await?;
    let a2 = PageId::generate();
    let b2 = PageId::generate();
    let c2 = PageId::generate();
    let below = [
        CopyBelow { id: b2, parent: a2, position: b.position.clone(), database: false, template_of: false },
        CopyBelow { id: c2, parent: b2, position: c.position.clone(), database: false, template_of: false },
    ];
    let mut tx = pool.begin().await?;
    place_copies(&mut tx, copier, a.id, a2, TopAt::Beside, &below, crate::databases::ROWS_MAX).await?;
    tx.rollback().await?;
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM pages WHERE id = ANY($1)")
        .bind(vec![a2.0, b2.0, c2.0])
        .fetch_one(pool)
        .await?;
    assert_eq!(count, 0);

    let mut tx = pool.begin().await?;
    place_copies(&mut tx, copier, a.id, a2, TopAt::Beside, &below, crate::databases::ROWS_MAX).await?;
    tx.commit().await?;
    let tree = pages::tree(pool).await?;
    let top: Vec<PageId> = tree.iter().filter(|page| page.parent_id.is_none()).map(|page| page.id).collect();
    assert_eq!(top, vec![x.id, a.id, a2, y.id]);
    let root = pages::get(pool, a2).await?;
    let child = pages::get(pool, b2).await?;
    let grandchild = pages::get(pool, c2).await?;
    assert_eq!(root.parent_id, None);
    assert!(a.position < root.position && root.position < hidden.position);
    assert_eq!(child.parent_id, Some(a2));
    assert_eq!(child.position, b.position);
    assert_eq!(grandchild.parent_id, Some(b2));
    assert_eq!(grandchild.position, c.position);
    assert_eq!((root.title.as_str(), child.title.as_str()), ("", ""));
    assert_eq!((root.created_by, child.created_by), (copier, copier));
    Ok(())
}

// Mutation caught: placing a copy beside an original trashed after the read.
#[tokio::test]
#[ignore = "database"]
async fn a_trashed_original_is_refused_and_nothing_is_placed() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let by = member(pool, "author").await?;
    let a = pages::create(pool, by, None, None).await?;
    assert_eq!(standing_subtree(pool, a.id).await?, vec![original(&a)]);
    pages::trash(pool, a.id, by).await?;
    let copy = PageId::generate();
    let mut tx = pool.begin().await?;
    let outcome = place_copies(&mut tx, by, a.id, copy, TopAt::Beside, &[], crate::databases::ROWS_MAX).await;
    let error = be::err!(outcome, "the original is trashed")?;
    assert!(refused_as(&error, |error| matches!(error, Error::Trashed(id) if *id == a.id)));
    tx.rollback().await?;
    let count: i64 =
        sqlx::query_scalar("SELECT count(*) FROM pages WHERE id = $1").bind(copy.0).fetch_one(pool).await?;
    assert_eq!(count, 0);
    Ok(())
}

// Mutation caught: a copy's parent taken on trust (the copy of `b` would land under the unrelated page `x`), or checked
// against every page of the tree instead of the copies placed before it (a child named before its parent).
#[tokio::test]
#[ignore = "database"]
async fn a_parent_that_is_no_copy_placed_before_is_refused() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let by = member(pool, "author").await?;
    let x = pages::create(pool, by, None, None).await?;
    let a = pages::create(pool, by, None, Some(x.id)).await?;
    let (a2, b2, c2) = (PageId::generate(), PageId::generate(), PageId::generate());
    let unrelated =
        [CopyBelow { id: b2, parent: x.id, position: "a0".to_owned(), database: false, template_of: false }];
    let child_first = [
        CopyBelow { id: c2, parent: b2, position: "a0".to_owned(), database: false, template_of: false },
        CopyBelow { id: b2, parent: a2, position: "a0".to_owned(), database: false, template_of: false },
    ];
    for below in [&unrelated[..], &child_first[..]] {
        let mut tx = pool.begin().await?;
        let outcome = place_copies(&mut tx, by, a.id, a2, TopAt::Beside, below, crate::databases::ROWS_MAX).await;
        let error = be::err!(outcome, "a parent that is no copy placed before")?;
        drop(error);
        tx.commit().await?;
        let count: i64 = sqlx::query_scalar("SELECT count(*) FROM pages WHERE id = ANY($1)")
            .bind(vec![a2.0, b2.0, c2.0])
            .fetch_one(pool)
            .await?;
        assert_eq!(count, 0, "nothing inserted, even in a transaction committed after the refusal");
    }
    Ok(())
}
