//! `pages::recent` against a real PostgreSQL: the front-moving rewrite, one member's list beside another's,
//! the trash's hiding and the restore's return, and the limit cutting the newest. They take a database of
//! their own from `testkit` and carry `#[ignore = "database"]`, running under `just test-db`.

use crate as pages;
use erris::be;
use erris::prelude::*;
use model::id::{PageId, UserId};
use sqlx::PgPool;
use testkit::Database;

/// A member to open pages: every test inserts its own `users` rows, because the tree demands one.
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

/// The member's Recent ids, in the order [`pages::recent::list`] answers them.
async fn recent_ids(pool: &PgPool, member: UserId, limit: i64) -> erris::Result<Vec<PageId>> {
    let found = pages::recent::list(pool, member, limit).await?;
    Ok(found.into_iter().map(|opened| opened.page.id).collect())
}

/// Opening A, B, C puts the latest first; opening A again moves it to the front of its own row's list, and
/// the table still holds exactly one row for the pair — rewritten, not doubled, with a newer time on it.
///
/// Mutation this catches: `ORDER BY` ascending (the oldest open would lead the list); `ON CONFLICT DO
/// NOTHING` (A would stay last, its time never moving).
#[tokio::test]
#[ignore = "database"]
async fn opening_again_moves_a_page_to_the_front_and_keeps_one_row() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let m = be::ok!(member(pool, "Ana").await, "a member")?;

    let a = be::ok!(pages::create(pool, m, None, None).await, "the first page")?;
    let b = be::ok!(pages::create(pool, m, None, None).await, "the second page")?;
    let c = be::ok!(pages::create(pool, m, None, None).await, "the third page")?;
    be::ok!(pages::recent::note_opened(pool, m, a.id).await, "A is opened")?;
    be::ok!(pages::recent::note_opened(pool, m, b.id).await, "B is opened")?;
    be::ok!(pages::recent::note_opened(pool, m, c.id).await, "C is opened")?;

    let found = be::ok!(pages::recent::list(pool, m, 30).await, "the list answers")?;
    let ids: Vec<PageId> = found.iter().map(|opened| opened.page.id).collect();
    be::eq!(ids.as_slice(), [c.id, b.id, a.id], "the latest open leads")?;
    let first_open = be::some!(found.iter().find(|opened| opened.page.id == a.id), "A stands in its own list")?;
    let first_ms = first_open.opened_at_ms;

    be::ok!(pages::recent::note_opened(pool, m, a.id).await, "A is opened again")?;
    let found = be::ok!(pages::recent::list(pool, m, 30).await, "the list answers again")?;
    let ids: Vec<PageId> = found.iter().map(|opened| opened.page.id).collect();
    be::eq!(ids.as_slice(), [a.id, c.id, b.id], "the second open moves A to the front")?;
    let again_open = be::some!(found.iter().find(|opened| opened.page.id == a.id), "A stands in the moved list")?;
    be::sure!(again_open.opened_at_ms > first_ms, "A's open time moved with it")?;

    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM recent_pages WHERE user_id = $1 AND page_id = $2")
        .bind(m.0)
        .bind(a.id.0)
        .fetch_one(pool)
        .await?;
    be::eq!(count, 1, "one row per member and page — the second open rewrote it in place")?;
    Ok(())
}

/// One member's opens never reach another's list: each sees exactly the pages they opened, and a member who
/// opened nothing sees nothing.
///
/// Mutation this catches: the `user_id` filter dropped — every member would read every member's list.
#[tokio::test]
#[ignore = "database"]
async fn each_member_sees_only_their_own() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ana = be::ok!(member(pool, "Ana").await, "the first member")?;
    let boris = be::ok!(member(pool, "Boris").await, "the second member")?;
    let carol = be::ok!(member(pool, "Carol").await, "a member who opens nothing")?;

    let a = be::ok!(pages::create(pool, ana, None, None).await, "a page")?;
    let b = be::ok!(pages::create(pool, boris, None, None).await, "another page")?;
    be::ok!(pages::recent::note_opened(pool, ana, a.id).await, "Ana opens A")?;
    be::ok!(pages::recent::note_opened(pool, boris, b.id).await, "Boris opens B")?;

    let row = be::ok!(recent_ids(pool, ana, 30).await, "Ana's list answers")?;
    be::eq!(row.as_slice(), [a.id], "Ana sees only her open")?;
    let row = be::ok!(recent_ids(pool, boris, 30).await, "Boris's list answers")?;
    be::eq!(row.as_slice(), [b.id], "Boris sees only his")?;
    let row = be::ok!(recent_ids(pool, carol, 30).await, "Carol's list answers")?;
    be::sure!(row.is_empty(), "the member who opened nothing sees nothing: {row:?}")?;
    Ok(())
}

/// Trashing P leaves out P and everything it hides — its own mark and the row standing under it alike — and
/// the rows survive the trash: restoring P brings the whole branch back at its place in the list.
///
/// Mutation this catches: only the page's own trash mark read (the child C would show while its parent hides);
/// rows deleted on trash (nothing would come back on the restore).
#[tokio::test]
#[ignore = "database"]
async fn the_trash_and_what_it_hides_are_left_out_and_return_on_restore() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let m = be::ok!(member(pool, "Ana").await, "a member")?;

    let p = be::ok!(pages::create(pool, m, None, None).await, "a parent")?;
    let c = be::ok!(pages::create(pool, m, Some(p.id), None).await, "its child")?;
    let s = be::ok!(pages::create(pool, m, None, None).await, "a standing page")?;
    be::ok!(pages::recent::note_opened(pool, m, p.id).await, "P is opened")?;
    be::ok!(pages::recent::note_opened(pool, m, c.id).await, "C is opened")?;
    be::ok!(pages::recent::note_opened(pool, m, s.id).await, "S is opened")?;

    be::ok!(pages::trash(pool, p.id, m).await, "P goes to the trash, C hides with it")?;
    let row = be::ok!(recent_ids(pool, m, 30).await, "the list answers")?;
    be::eq!(row.as_slice(), [s.id], "the trashed page and the one under it are left out")?;

    be::ok!(pages::restore(pool, p.id).await, "P is restored")?;
    let row = be::ok!(recent_ids(pool, m, 30).await, "the list answers again")?;
    be::eq!(row.as_slice(), [s.id, c.id, p.id], "both come back at their places, the rows never gone")?;
    Ok(())
}

/// A limit cuts the list to the newest opens: of five pages opened in order, two answers the last two,
/// newest first.
///
/// Mutation this catches: the limit ignored (all five would answer); the limit applied before the order (a
/// cut of the oldest, or an arbitrary two, would answer).
#[tokio::test]
#[ignore = "database"]
async fn the_limit_keeps_the_newest() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let m = be::ok!(member(pool, "Ana").await, "a member")?;

    let mut opened = Vec::new();
    for _ in 0..5 {
        let page = be::ok!(pages::create(pool, m, None, None).await, "a page")?;
        be::ok!(pages::recent::note_opened(pool, m, page.id).await, "and it is opened")?;
        opened.push(page.id);
    }

    let row = be::ok!(recent_ids(pool, m, 2).await, "a two-page list answers")?;
    let wanted: Vec<PageId> = opened.iter().rev().take(2).copied().collect();
    be::eq!(row.as_slice(), wanted.as_slice(), "the last two opened, newest first")?;
    Ok(())
}
