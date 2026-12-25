//! The reminders' clock over a real PostgreSQL: it tells, at its first tick, every reminder whose moment came, in as
//! many rounds as that takes, and returns when asked to stop. The reminders are put into the index by hand, their
//! moments written into the rows, as the search indexer would leave them. Every test takes a database of its own from
//! `testkit` and carries `#[ignore = "database"]`; they run under `just test-db -p server reminders`.

use crate::reminders::{self, Timing};
use erris::be;
use erris::prelude::*;
use model::id::{PageId, UserId};
use sqlx::PgPool;
use std::collections::BTreeSet;
use std::time::Duration;
use testkit::Database;
use tokio::sync::watch;

/// A member, with the `users` row an entry demands.
async fn member(pool: &PgPool) -> erris::Result<UserId> {
    let id = UserId::generate();
    sqlx::query("INSERT INTO users (id, oidc_issuer, oidc_subject, name) VALUES ($1, $2, $3, $4)")
        .bind(id.0)
        .bind("http://issuer.test")
        .bind(format!("subject-{id}"))
        .bind("A member")
        .execute(pool)
        .await?;
    Ok(id)
}

/// A page of the tree whose block `b1` reminds each of `members` at a moment long gone, still pending.
async fn page_reminding(pool: &PgPool, author: UserId, members: &[UserId]) -> erris::Result<PageId> {
    let page = PageId::generate();
    sqlx::query("INSERT INTO pages (id, position, title, created_by) VALUES ($1, $2, 'A page', $3)")
        .bind(page.0)
        .bind(page.to_string())
        .bind(author.0)
        .execute(pool)
        .await?;
    sqlx::query("INSERT INTO search_pages (page_id, indexed_seq) VALUES ($1, 0)").bind(page.0).execute(pool).await?;
    sqlx::query("INSERT INTO search_blocks (page_id, block_id, pos, body) VALUES ($1, 'b1', 'b1', 'call')")
        .bind(page.0)
        .execute(pool)
        .await?;
    let ids: Vec<sqlx::types::uuid::Uuid> = members.iter().map(|member| member.0).collect();
    sqlx::query(
        "INSERT INTO block_reminders (page_id, block_id, member_id, at, date, pending)
         SELECT $1, 'b1', unnest($2::uuid[]), '2000-01-01 10:00+00', '2000-01-01', true",
    )
    .bind(page.0)
    .bind(&ids)
    .execute(pool)
    .await?;
    Ok(page)
}

/// Three members' reminders due behind one of a member who does not exist, rounds of one, a tick an hour away after
/// the first: the first tick tells all three, each heard by the callback, each with an entry, and the stop returns the
/// task.
///
/// Mutation this catches: one round a tick, or a full round that tells nobody taken for the last (members wait an
/// hour); the callback not called, or called with nobody; a stop not heard.
#[tokio::test]
#[ignore = "database"]
async fn the_first_tick_tells_everything_due_in_rounds() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let members = [member(pool).await?, member(pool).await?, member(pool).await?];
    page_reminding(pool, author, &members).await?;
    let ghost = UserId::generate();
    page_reminding(pool, author, &[ghost]).await?;
    sqlx::query("UPDATE block_reminders SET at = '1999-01-01 10:00+00' WHERE member_id = $1")
        .bind(ghost.0)
        .execute(pool)
        .await?;

    let (heard_tx, mut heard_rx) = tokio::sync::mpsc::unbounded_channel::<Vec<UserId>>();
    let told = move |members: &[UserId]| {
        heard_tx.send(members.to_vec()).ok();
    };
    let (stop_tx, stop_rx) = watch::channel(false);
    let timing = Timing { every: Duration::from_secs(3600), round: 1 };
    let handle = tokio::spawn(reminders::run(pool.clone(), timing, stop_rx, told));

    let mut heard: BTreeSet<UserId> = BTreeSet::new();
    let mut calls = 0u32;
    while heard.len() < 3 && calls < 3 {
        let next = tokio::time::timeout(Duration::from_secs(5), heard_rx.recv()).await;
        let next = be::ok!(next, "a round is heard within 5 s")?;
        let next = be::some!(next, "the callback still stands")?;
        be::eq!(next.len(), 1, "a round of one tells one")?;
        heard.extend(next);
        calls = calls.saturating_add(1);
    }
    be::eq!(heard, members.into_iter().collect::<BTreeSet<_>>(), "all three, at the first tick")?;
    let entries: i64 =
        sqlx::query_scalar("SELECT count(*) FROM inbox WHERE remind_at IS NOT NULL").fetch_one(pool).await?;
    be::eq!(entries, 3, "each with an entry")?;

    stop_tx.send(true).ok();
    let joined = be::ok!(tokio::time::timeout(Duration::from_secs(5), handle).await, "returned within 5 s")?;
    be::ok!(joined, "and ended on its own answer")?;
    be::sure!(heard_rx.try_recv().is_err(), "a round that tells nobody calls nothing")?;
    Ok(())
}
