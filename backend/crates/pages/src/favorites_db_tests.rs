//! `pages::favorites` against a real PostgreSQL: the end-marking, the reorder drawing one key between seats,
//! the trash's hiding with the seat kept, one member's list beside another's, and the refusals. They take a
//! database of their own from `testkit` and carry `#[ignore = "database"]`, running under `just test-db`.

use crate as pages;
use erris::be;
use erris::prelude::*;
use model::id::{PageId, UserId};
use sqlx::PgPool;
use testkit::Database;

/// A member to mark pages: every test inserts its own `users` rows, because the tree demands one.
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

/// The member's favourite ids, in the order [`pages::favorites::list`] answers them.
async fn favorite_ids(pool: &PgPool, member: UserId) -> erris::Result<Vec<PageId>> {
    let found = pages::favorites::list(pool, member).await?;
    Ok(found.into_iter().map(|page| page.id).collect())
}

/// A report is the typed refusal `wanted`: the pages crate answers failures as reports with the typed
/// [`pages::Error`] inside, and this is the one reading every refusal test needs.
fn refused_as(report: &erris::Report, wanted: impl FnOnce(&pages::Error) -> bool) -> bool {
    report.unwrap_ref::<pages::Error>().is_some_and(wanted)
}

/// Marking A, B, C lists them in the order they were marked; marking B again changes nothing — the row keeps
/// its seat, it does not move to the end again.
///
/// Mutation this catches: a re-mark moving to the end (`ON CONFLICT` rewriting the position, or the row
/// deleted and re-inserted); the new key drawn before the greatest one (`key_between`'s arguments swapped,
/// the fresh mark landing at the head).
#[tokio::test]
#[ignore = "database"]
async fn marking_goes_to_the_end_and_marking_again_changes_nothing() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let m = be::ok!(member(pool, "Ana").await, "a member")?;

    let a = be::ok!(pages::create(pool, m, None, None).await, "the first page")?;
    let b = be::ok!(pages::create(pool, m, None, None).await, "the second page")?;
    let c = be::ok!(pages::create(pool, m, None, None).await, "the third page")?;
    be::ok!(pages::favorites::set(pool, m, a.id, true).await, "A is marked")?;
    be::ok!(pages::favorites::set(pool, m, b.id, true).await, "B is marked")?;
    be::ok!(pages::favorites::set(pool, m, c.id, true).await, "C is marked")?;

    let row = be::ok!(favorite_ids(pool, m).await, "the list answers")?;
    be::eq!(row.as_slice(), [a.id, b.id, c.id], "each mark went to the end")?;
    let b_seat: Option<String> =
        sqlx::query_scalar("SELECT position FROM favorite_pages WHERE user_id = $1 AND page_id = $2")
            .bind(m.0)
            .bind(b.id.0)
            .fetch_optional(pool)
            .await?;

    be::ok!(pages::favorites::set(pool, m, b.id, true).await, "B is marked again")?;
    let row = be::ok!(favorite_ids(pool, m).await, "the list answers again")?;
    be::eq!(row.as_slice(), [a.id, b.id, c.id], "the re-mark changed nothing")?;
    let b_seat_again: Option<String> =
        sqlx::query_scalar("SELECT position FROM favorite_pages WHERE user_id = $1 AND page_id = $2")
            .bind(m.0)
            .bind(b.id.0)
            .fetch_optional(pool)
            .await?;
    be::eq!(b_seat_again, b_seat, "and B's seat was never touched")?;
    Ok(())
}

/// Moving a favourite to the head with no `after`, then behind a named one, then after itself: the head takes
/// a key before the member's first other row, the named move a key between its row and the next one — the
/// moved page's own row no neighbour — and standing after itself answers without changing anything.
///
/// Mutation this catches: `after` read as "before" (the page would land ahead of the one it followed); the
/// own row counted as a neighbour (the key drawn against the page's own old position, landing it wrong).
#[tokio::test]
#[ignore = "database"]
async fn set_place_moves_to_the_named_or_to_the_head_and_after_itself_is_a_no_op() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let m = be::ok!(member(pool, "Ana").await, "a member")?;

    let a = be::ok!(pages::create(pool, m, None, None).await, "the first page")?;
    let b = be::ok!(pages::create(pool, m, None, None).await, "the second page")?;
    let c = be::ok!(pages::create(pool, m, None, None).await, "the third page")?;
    for page in [a.id, b.id, c.id] {
        be::ok!(pages::favorites::set(pool, m, page, true).await, "a page is marked")?;
    }

    be::ok!(pages::favorites::set_place(pool, m, c.id, None).await, "C moves to the head")?;
    let row = be::ok!(favorite_ids(pool, m).await, "the list answers")?;
    be::eq!(row.as_slice(), [c.id, a.id, b.id], "C stands first")?;

    be::ok!(pages::favorites::set_place(pool, m, a.id, Some(b.id)).await, "A moves behind B")?;
    let row = be::ok!(favorite_ids(pool, m).await, "the list answers again")?;
    be::eq!(row.as_slice(), [c.id, b.id, a.id], "A stands after B, not before it")?;

    be::ok!(pages::favorites::set_place(pool, m, b.id, Some(b.id)).await, "B is asked to stand after itself")?;
    let row = be::ok!(favorite_ids(pool, m).await, "the list answers a third time")?;
    be::eq!(row.as_slice(), [c.id, b.id, a.id], "and nothing changed")?;
    Ok(())
}

/// Trashing a favourite leaves it out of the list but keeps its row and its seat: it may still be named as
/// `after`, and the restore brings it back where it stood.
///
/// Mutation this catches: the trash deleting the row (the `after` below would refuse, and nothing would
/// return on the restore); trashed seats not counted (the moved page would not anchor at the trashed one's
/// seat).
#[tokio::test]
#[ignore = "database"]
async fn a_trashed_favourite_keeps_its_seat() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let m = be::ok!(member(pool, "Ana").await, "a member")?;

    let a = be::ok!(pages::create(pool, m, None, None).await, "the first page")?;
    let b = be::ok!(pages::create(pool, m, None, None).await, "the second page")?;
    let c = be::ok!(pages::create(pool, m, None, None).await, "the third page")?;
    for page in [a.id, b.id, c.id] {
        be::ok!(pages::favorites::set(pool, m, page, true).await, "a page is marked")?;
    }
    be::ok!(pages::trash(pool, b.id, m).await, "B goes to the trash")?;

    let row = be::ok!(favorite_ids(pool, m).await, "the list answers")?;
    be::eq!(row.as_slice(), [a.id, c.id], "the trashed favourite is left out")?;

    be::ok!(pages::favorites::set_place(pool, m, a.id, Some(b.id)).await, "A still moves behind the trashed B")?;
    let row = be::ok!(favorite_ids(pool, m).await, "the list answers again")?;
    be::eq!(row.as_slice(), [a.id, c.id], "A stands where it stood, behind B's kept seat")?;

    be::ok!(pages::restore(pool, b.id).await, "B is restored")?;
    let row = be::ok!(favorite_ids(pool, m).await, "the list answers a third time")?;
    be::eq!(row.as_slice(), [b.id, a.id, c.id], "B is back at its seat, A where it moved to")?;
    Ok(())
}

/// A trashed favourite's seat counts for a new mark and for a move, its positions set by hand: A at `a0`, the trashed
/// B at `a0z`, C at `a5`. Moving C behind A draws its key before B's seat; marking D draws one past C's. Once B is
/// restored the list reads A, C, B, D.
///
/// Then D, moved by hand to `b10`, is trashed while last; marking E draws a key past D's seat, not past B's `a0z`.
///
/// Mutation this catches: trashed rows left out of the neighbour query (C's key drawn after `a0` with no bound, past
/// B's seat); trashed rows left out of the end key's query (E drawn after B, before D's seat).
#[tokio::test]
#[ignore = "database"]
async fn a_trashed_seat_bounds_a_move_and_a_new_mark() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let m = be::ok!(member(pool, "Ana").await, "a member")?;
    let mut ids = Vec::new();
    for _ in 0..5 {
        ids.push(be::ok!(pages::create(pool, m, None, None).await, "a page")?.id);
    }
    let [a, b, c, d, e] = ids.as_slice() else {
        return Err(erris::report!("five pages"));
    };
    for (page, position) in [(a, "a0"), (b, "a0z"), (c, "a5")] {
        sqlx::query("INSERT INTO favorite_pages (user_id, page_id, position) VALUES ($1, $2, $3)")
            .bind(m.0)
            .bind(page.0)
            .bind(position)
            .execute(pool)
            .await?;
    }
    be::ok!(pages::trash(pool, *b, m).await, "B goes to the trash")?;
    be::ok!(pages::favorites::set_place(pool, m, *c, Some(*a)).await, "C moves behind A")?;
    be::ok!(pages::favorites::set(pool, m, *d, true).await, "D is marked")?;
    be::ok!(pages::restore(pool, *b).await, "B is restored")?;
    let row = be::ok!(favorite_ids(pool, m).await, "the list answers")?;
    be::eq!(row.as_slice(), [*a, *c, *b, *d], "C before B's seat, D at the end")?;

    // D trashed while it stands last: a new mark goes past its seat, not past the last favourite that shows.
    be::ok!(pages::trash(pool, *d, m).await, "D, now last, goes to the trash")?;
    sqlx::query("UPDATE favorite_pages SET position = 'b10' WHERE user_id = $1 AND page_id = $2")
        .bind(m.0)
        .bind(d.0)
        .execute(pool)
        .await?;
    be::ok!(pages::favorites::set(pool, m, *e, true).await, "E is marked")?;
    be::ok!(pages::restore(pool, *d).await, "D is restored")?;
    let row = be::ok!(favorite_ids(pool, m).await, "the list answers again")?;
    be::eq!(row.as_slice(), [*a, *c, *b, *d, *e], "E past D's seat")?;
    Ok(())
}

/// The refusals, each by its own name: a page the table never saw, a page the trash holds marked, a page the
/// trash holds unmarked (which answers `Ok`, its row gone), a move of a page that is no favourite of this
/// member, and a move named after one that is none either.
///
/// Mutation this catches: the standing check skipped on `set(on)` (a trashed page would take a row); the
/// existence check skipped on `set(off)` (unmarking an unknown page would answer as if it had a row); the
/// member's own rows read as the workspace's (a non-favourite would move).
#[tokio::test]
#[ignore = "database"]
async fn the_refusals_answer_by_their_own_names() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let m = be::ok!(member(pool, "Ana").await, "a member")?;

    let a = be::ok!(pages::create(pool, m, None, None).await, "a page")?;
    let gone = PageId::generate();
    let outcome = pages::favorites::set(pool, m, gone, true).await.into_std();
    let report = be::err!(outcome, "marking an unknown page is refused")?;
    be::sure!(refused_as(&report, |err| matches!(err, pages::Error::NotFound(id) if *id == gone)), "naming the page")?;

    let t = be::ok!(pages::create(pool, m, None, None).await, "a page to trash")?;
    be::ok!(pages::trash(pool, t.id, m).await, "it goes to the trash")?;
    let outcome = pages::favorites::set(pool, m, t.id, true).await.into_std();
    let report = be::err!(outcome, "marking a trashed page is refused")?;
    be::sure!(
        refused_as(&report, |err| matches!(err, pages::Error::Trashed(id) if *id == t.id)),
        "naming the page and the trash"
    )?;
    be::ok!(pages::favorites::set(pool, m, t.id, false).await, "unmarking the trashed answers")?;
    let rows: i64 = sqlx::query_scalar("SELECT count(*) FROM favorite_pages WHERE user_id = $1 AND page_id = $2")
        .bind(m.0)
        .bind(t.id.0)
        .fetch_one(pool)
        .await?;
    be::eq!(rows, 0, "and its row is gone, if one ever stood")?;

    be::ok!(pages::favorites::set(pool, m, a.id, true).await, "A is marked")?;
    let outcome = pages::favorites::set_place(pool, m, t.id, None).await.into_std();
    let report = be::err!(outcome, "moving a page that is no favourite is refused")?;
    be::sure!(refused_as(&report, |err| matches!(err, pages::Error::NotFound(id) if *id == t.id)), "naming the page")?;
    let outcome = pages::favorites::set_place(pool, m, a.id, Some(t.id)).await.into_std();
    let report = be::err!(outcome, "moving after a page that is no favourite is refused")?;
    be::sure!(
        refused_as(&report, |err| matches!(err, pages::Error::NotFound(id) if *id == t.id)),
        "naming the `after` page"
    )?;
    Ok(())
}

/// Two members mark: each sees exactly their own marks, and one member cannot move the other's favourite —
/// it is not among their own rows, and no other member's rows are readable here.
///
/// Mutation this catches: the `user_id` filter dropped — either list would answer the workspace's marks, and
/// the cross-member move would work.
#[tokio::test]
#[ignore = "database"]
async fn each_member_marks_only_their_own() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = be::ok!(member(pool, "Ann").await, "the first member")?;
    let bob = be::ok!(member(pool, "Bob").await, "the second member")?;

    let a = be::ok!(pages::create(pool, ann, None, None).await, "a page")?;
    let b = be::ok!(pages::create(pool, ann, None, None).await, "another page")?;
    be::ok!(pages::favorites::set(pool, ann, a.id, true).await, "Ann marks A")?;
    be::ok!(pages::favorites::set(pool, bob, b.id, true).await, "Bob marks B")?;

    let row = be::ok!(favorite_ids(pool, ann).await, "Ann's list answers")?;
    be::eq!(row.as_slice(), [a.id], "Ann sees only her mark")?;
    let row = be::ok!(favorite_ids(pool, bob).await, "Bob's list answers")?;
    be::eq!(row.as_slice(), [b.id], "Bob sees only his")?;

    let outcome = pages::favorites::set_place(pool, bob, a.id, None).await.into_std();
    let report = be::err!(outcome, "moving Ann's favourite as Bob is refused")?;
    be::sure!(
        refused_as(&report, |err| matches!(err, pages::Error::NotFound(id) if *id == a.id)),
        "the page is not among Bob's rows"
    )?;
    Ok(())
}
