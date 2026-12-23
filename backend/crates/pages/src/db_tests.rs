//! The page tree against a real PostgreSQL: placement and order, the hiding and the restore, the cycle
//! refusal, and what two members writing at once may and may not do to the tree. Every test takes a database
//! of its own from `testkit` and inserts the `users` rows it acts with; they carry `#[ignore = "database"]`
//! and run under `just test-db`. Concurrency tests order by joins and locks — none depends on a sleep.

use crate as pages;
use erris::be;
use erris::prelude::*;
use model::id::{PageId, UserId};
use sqlx::PgPool;
use testkit::Database;

/// A member to create and trash pages: every test inserts its own `users` rows, because the tree demands one.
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

/// The tree's page ids, in the order [`pages::tree`] answers them. These tests make pages that are all
/// untitled — a title is typed in the page's document now, not at creation (D-014) — so a row can only be
/// named by its id.
async fn tree_ids(pool: &PgPool) -> erris::Result<Vec<PageId>> {
    let tree = pages::tree(pool).await?;
    Ok(tree.into_iter().map(|page| page.id).collect())
}

/// The whole tree's pages, by id.
async fn by_id(pool: &PgPool) -> erris::Result<std::collections::HashMap<PageId, pages::Page>> {
    let tree = pages::tree(pool).await?;
    Ok(tree.into_iter().map(|page| (page.id, page)).collect())
}

/// A report is the typed refusal `wanted`: the pages crate answers failures as reports with the typed
/// [`pages::Error`] inside, and this is the one reading every refusal test needs.
fn refused_as(report: &erris::Report, wanted: impl FnOnce(&pages::Error) -> bool) -> bool {
    report.unwrap_ref::<pages::Error>().is_some_and(wanted)
}

/// Creating at the top level and inside a page, behind a sibling and at the head: each fresh page takes a
/// position of its own and the tree answers parent first (the top level before any child's row), each row's
/// siblings in position order. An unknown parent or `after` sibling is refused by name.
///
/// Mutation this catches: `create` ignoring `after` — both pages would take one position and the sibling
/// order would stop existing; `create` ignoring the head case — the "first" page lands last instead.
#[tokio::test]
#[ignore = "database"]
async fn create_places_pages_and_tree_orders_them() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = be::ok!(member(pool, "author").await, "a member")?;

    let first = be::ok!(pages::create(pool, author, None, None).await, "a top-level page")?;
    let second = be::ok!(pages::create(pool, author, None, Some(first.id)).await, "a page after a sibling")?;
    let head = be::ok!(pages::create(pool, author, None, None).await, "a page at the head")?;
    let child = be::ok!(pages::create(pool, author, Some(first.id), None).await, "a nested page")?;
    be::eq!(child.parent_id, Some(first.id), "the nested page hangs under its parent")?;
    be::eq!(second.parent_id, None, "a top-level page hangs under nothing")?;
    be::sure!(first.position < second.position, "the sibling stands after the page it followed")?;
    be::sure!(head.position < first.position, "the head page stands before the whole row")?;
    be::ne!(first.position, second.position, "siblings never share a position")?;

    let row = be::ok!(tree_ids(pool).await, "the tree answers")?;
    be::eq!(
        row.as_slice(),
        [head.id, first.id, second.id, child.id],
        "the top level first, in position order, then each parent's children"
    )?;

    let gone = PageId::generate();
    let outcome = pages::create(pool, author, Some(gone), None).await.into_std();
    let report = be::err!(outcome, "creating under an unknown parent is refused")?;
    be::sure!(
        refused_as(&report, |err| matches!(err, pages::Error::NotFound(id) if *id == gone)),
        "the refusal names the parent"
    )?;
    let outcome = pages::create(pool, author, None, Some(gone)).await.into_std();
    let report = be::err!(outcome, "creating after an unknown sibling is refused")?;
    be::sure!(
        refused_as(&report, |err| matches!(err, pages::Error::NotFound(id) if *id == gone)),
        "and names the sibling"
    )?;
    Ok(())
}

/// A trashed page hides, and with it its whole subtree: the tree answers neither, while `get` still finds
/// both and the trash lists exactly the one page that carries the mark.
///
/// Mutation this catches: the tree's ancestor walk filtering the page itself but not the pages under it —
/// the grandchild would keep standing under a parent nobody sees.
#[tokio::test]
#[ignore = "database"]
async fn tree_hides_a_trashed_page_and_its_whole_subtree() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = be::ok!(member(pool, "author").await, "a member")?;

    let top = be::ok!(pages::create(pool, author, None, None).await, "a page")?;
    let mid = be::ok!(pages::create(pool, author, Some(top.id), None).await, "a child")?;
    let leaf = be::ok!(pages::create(pool, author, Some(mid.id), None).await, "a grandchild")?;

    be::ok!(pages::trash(pool, mid.id, author).await, "the child goes to the trash")?;
    let row = be::ok!(tree_ids(pool).await, "the tree answers")?;
    be::eq!(row.as_slice(), [top.id], "the marked page and everything under it drop out")?;
    let marked = be::ok!(pages::get(pool, leaf.id).await, "a hidden page still reads by id")?;
    be::eq!(marked.id, leaf.id, "and it is itself")?;
    let list = be::ok!(pages::trashed(pool).await, "the trash answers")?;
    be::eq!(list.len(), 1, "the trash holds only the page that carries the mark")?;
    let marked = be::some!(list.first(), "the trash entry")?;
    be::eq!(marked.page.id, mid.id, "the marked page is the one trashed")?;
    Ok(())
}

/// Restoring the marked page brings its subtree back with it: nothing under it was ever moved, so the whole
/// branch reappears exactly where it stood.
///
/// Mutation this catches: restore marking children — the subtree would stand again but the children stay
/// hidden; restore clearing nothing — the page never comes back.
#[tokio::test]
#[ignore = "database"]
async fn restore_brings_the_subtree_back() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = be::ok!(member(pool, "author").await, "a member")?;

    let top = be::ok!(pages::create(pool, author, None, None).await, "a page")?;
    let mid = be::ok!(pages::create(pool, author, Some(top.id), None).await, "a child")?;
    let leaf = be::ok!(pages::create(pool, author, Some(mid.id), None).await, "a grandchild")?;
    be::ok!(pages::trash(pool, mid.id, author).await, "the child goes to the trash")?;

    be::ok!(pages::restore(pool, mid.id).await, "any member may restore it")?;
    let row = be::ok!(by_id(pool).await, "the tree answers")?;
    be::eq!(row.len(), 3, "the whole branch stands again")?;
    let mid = be::some!(row.get(&mid.id), "the restored page stands")?;
    be::eq!(mid.parent_id, Some(top.id), "the child under its parent")?;
    let leaf = be::some!(row.get(&leaf.id), "the grandchild stands")?;
    be::eq!(leaf.parent_id, Some(mid.id), "under the child, where it always was")?;
    Ok(())
}

/// Restoring a page whose parent is still in the trash lands it at the top level — under the trashed parent
/// it would hide again at once, invisible to the very list the member restored it from.
///
/// Mutation this catches: restore clearing the mark without moving the page — it stands "restored" under a
/// hidden parent and no tree ever shows it.
#[tokio::test]
#[ignore = "database"]
async fn restore_under_a_trashed_parent_lands_at_the_top_level() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = be::ok!(member(pool, "author").await, "a member")?;

    let parent = be::ok!(pages::create(pool, author, None, None).await, "a page")?;
    let child = be::ok!(pages::create(pool, author, Some(parent.id), None).await, "its child")?;
    be::ok!(pages::trash(pool, parent.id, author).await, "the parent goes to the trash")?;
    be::ok!(pages::trash(pool, child.id, author).await, "the child is marked too")?;

    be::ok!(pages::restore(pool, child.id).await, "restore the child while the parent stays trashed")?;
    let restored = be::ok!(by_id(pool).await, "the tree answers")?;
    let child = be::some!(restored.get(&child.id).cloned(), "the restored child stands in the tree")?;
    be::eq!(child.parent_id, None, "at the top level, not under its still-trashed parent")?;
    let row = be::ok!(tree_ids(pool).await, "the whole tree")?;
    be::eq!(row.as_slice(), [child.id], "and it is the only page standing")?;
    let still = be::ok!(pages::get(pool, child.id).await, "the child reads by id")?;
    be::eq!(still.parent_id, None, "the move is the stored row, not a view's trick")?;
    Ok(())
}

/// A trashed sibling keeps its seat: a page created beside the gap does not take the hidden sibling's key,
/// and the restore comes back between the same neighbours. Under P stand A, X, B; X goes to the trash; Y
/// joins after A; X is restored — four siblings, four distinct keys, the row ordered A first and B last.
///
/// Mutation this catches: the neighbour queries skipping the trashed — Y would draw X's key, and either
/// the unique index refuses the create or, without it, X's restore lands two siblings on one position.
#[tokio::test]
#[ignore = "database"]
async fn a_trashed_sibling_keeps_its_seat() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = be::ok!(member(pool, "author").await, "a member")?;

    let parent = be::ok!(pages::create(pool, author, None, None).await, "a parent")?;
    let a = be::ok!(pages::create(pool, author, Some(parent.id), None).await, "a child")?;
    let x = be::ok!(pages::create(pool, author, Some(parent.id), Some(a.id)).await, "a child after A")?;
    let b = be::ok!(pages::create(pool, author, Some(parent.id), Some(x.id)).await, "a child after X")?;

    be::ok!(pages::trash(pool, x.id, author).await, "X goes to the trash")?;
    let y = be::ok!(pages::create(pool, author, Some(parent.id), Some(a.id)).await, "Y joins after A")?;
    be::ok!(pages::restore(pool, x.id).await, "X comes back")?;

    let seats: std::collections::HashSet<&str> = [&a, &x, &b, &y].iter().map(|page| page.position.as_str()).collect();
    be::eq!(seats.len(), 4, "four siblings, four distinct keys — X kept its seat")?;
    let tree = be::ok!(pages::tree(pool).await, "the tree answers")?;
    let row: Vec<PageId> = tree.iter().filter(|page| page.parent_id == Some(parent.id)).map(|page| page.id).collect();
    be::eq!(
        row.as_slice(),
        [a.id, y.id, x.id, b.id],
        "the row stands in a fixed order: A first, B last, X back between Y and B"
    )?;
    Ok(())
}

/// Restoring walks every ancestor, not just the direct parent's mark: A hides under a trashed grandparent
/// would read as lost data, so a page whose parent is hidden comes back at the top level. A > B > C: C is
/// marked, then A is marked — B stands but hides under A; restoring C lifts it to the top level.
///
/// Mutation this catches: restore checking only the direct parent's mark — B is unmarked, so C "comes back"
/// under B and hides under the trashed A, answering `get` but standing in no tree.
#[tokio::test]
#[ignore = "database"]
async fn restore_under_a_hidden_ancestor_lands_at_the_top_level() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = be::ok!(member(pool, "author").await, "a member")?;

    let a = be::ok!(pages::create(pool, author, None, None).await, "a top-level page")?;
    let b = be::ok!(pages::create(pool, author, Some(a.id), None).await, "its child")?;
    let c = be::ok!(pages::create(pool, author, Some(b.id), None).await, "its grandchild")?;
    be::ok!(pages::trash(pool, c.id, author).await, "C is marked")?;
    be::ok!(pages::trash(pool, a.id, author).await, "A is marked too, hiding B and what stands under it")?;

    be::ok!(pages::restore(pool, c.id).await, "restore C while its parent B stands under the trashed A")?;
    let risen = be::ok!(pages::get(pool, c.id).await, "C reads back")?;
    be::eq!(risen.parent_id, None, "C comes back at the top level, not under a parent nobody can see")?;
    let row = be::ok!(by_id(pool).await, "the tree answers")?;
    be::sure!(row.contains_key(&c.id), "and C stands in the tree")?;
    be::sure!(!row.contains_key(&b.id), "B still hides under the trashed A")?;
    Ok(())
}

/// A page that is not in the trash itself but hides under a trashed ancestor is what a `page_trashed` refusal
/// tells the caller to restore: the restore brings it to the top level, while the ancestor stays in the trash.
///
/// Mutation this catches: the restore answering early for any unmarked page — it would report success and
/// leave the page hidden, in neither the tree nor the trash list.
#[tokio::test]
#[ignore = "database"]
async fn restore_of_a_page_hidden_without_its_own_mark_lifts_it_to_the_top_level() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = be::ok!(member(pool, "author").await, "a member")?;

    let a = be::ok!(pages::create(pool, author, None, None).await, "a top-level page")?;
    let b = be::ok!(pages::create(pool, author, Some(a.id), None).await, "its child")?;
    let c = be::ok!(pages::create(pool, author, Some(b.id), None).await, "its grandchild")?;
    be::ok!(pages::trash(pool, a.id, author).await, "A is marked; B and C hide under it unmarked")?;

    be::ok!(pages::restore(pool, c.id).await, "restore C, which carries no mark of its own")?;
    let risen = be::ok!(pages::get(pool, c.id).await, "C reads back")?;
    be::eq!(risen.parent_id, None, "C comes back at the top level")?;
    let row = be::ok!(by_id(pool).await, "the tree answers")?;
    be::sure!(row.contains_key(&c.id), "and C stands in the tree")?;
    be::sure!(!row.contains_key(&a.id), "A stays in the trash")?;
    Ok(())
}

/// A parent the tree never shows is no place to hang a page: `standing` walks every ancestor, so a parent
/// that stands unmarked while its own parent is trashed is refused as trashed too — for a create and for a
/// move alike.
///
/// Mutation this catches: the standing check reading only the direct parent's mark — the page would hang
/// under a parent that shows nowhere, data that exists and is invisible.
#[tokio::test]
#[ignore = "database"]
async fn reaching_under_a_hidden_parent_is_refused_as_trashed() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = be::ok!(member(pool, "author").await, "a member")?;

    let a = be::ok!(pages::create(pool, author, None, None).await, "a top-level page")?;
    let b = be::ok!(pages::create(pool, author, Some(a.id), None).await, "its child")?;
    let c = be::ok!(pages::create(pool, author, None, None).await, "a top-level page to move")?;
    be::ok!(pages::trash(pool, a.id, author).await, "A is marked; B stands but hides")?;

    let outcome = pages::create(pool, author, Some(b.id), None).await.into_std();
    let report = be::err!(outcome, "creating under the hidden B is refused")?;
    be::sure!(
        refused_as(&report, |err| matches!(err, pages::Error::Trashed(id) if *id == b.id)),
        "as trashed, naming the parent"
    )?;
    let outcome = pages::move_to(pool, c.id, Some(b.id), None).await.into_std();
    let report = be::err!(outcome, "moving under the hidden B is refused too")?;
    be::sure!(refused_as(&report, |err| matches!(err, pages::Error::Trashed(id) if *id == b.id)), "the same way")?;
    Ok(())
}

/// Moving a page after itself, under the parent it already hangs from, asks it to stand where it stands: a
/// no-op that succeeds and changes nothing — no refusal, no fresh key, no moved row.
///
/// Mutation this catches: treating after-itself as the old self-reference refusal — the "no change" reorder
/// a web client sends would fail; or letting it draw a fresh key — the stored position moves although the
/// call promised nothing moves.
#[tokio::test]
#[ignore = "database"]
async fn move_after_itself_under_its_parent_is_a_no_op() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = be::ok!(member(pool, "author").await, "a member")?;

    let a = be::ok!(pages::create(pool, author, None, None).await, "a page")?;
    let b = be::ok!(pages::create(pool, author, None, Some(a.id)).await, "a page after it")?;

    be::ok!(pages::move_to(pool, b.id, None, Some(b.id)).await, "standing after itself answers success")?;
    let kept = be::ok!(pages::get(pool, b.id).await, "B reads back")?;
    be::eq!(kept.position, b.position, "its key is the key it had — nothing was redrawn")?;
    be::eq!(kept.parent_id, None, "and it hangs where it hung")?;
    let row = be::ok!(tree_ids(pool).await, "the tree answers")?;
    be::eq!(row.as_slice(), [a.id, b.id], "the row stands as it stood")?;

    let child = be::ok!(pages::create(pool, author, Some(a.id), None).await, "a child of A")?;
    be::ok!(pages::move_to(pool, child.id, Some(a.id), Some(child.id)).await, "under a parent, the same no-op")?;
    let kept = be::ok!(pages::get(pool, child.id).await, "the child reads back")?;
    be::eq!(kept.position, child.position, "its key stands")?;
    Ok(())
}

/// An `after` page that exists but stands in another parent's row is refused as not a sibling — including
/// the page itself offered as its own neighbour under a different parent. The id is there; what is wrong is
/// where it stands, and the refusal says so.
///
/// Mutation this catches: folding the parent check into the id lookup — a real page under another parent
/// would answer the plain "does not exist" and send the web hunting for an id that stands fine.
#[tokio::test]
#[ignore = "database"]
async fn an_after_under_another_parent_is_refused_as_not_a_sibling() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = be::ok!(member(pool, "author").await, "a member")?;

    let parent = be::ok!(pages::create(pool, author, None, None).await, "a parent")?;
    let child = be::ok!(pages::create(pool, author, Some(parent.id), None).await, "its child")?;

    let outcome = pages::create(pool, author, None, Some(child.id)).await.into_std();
    let report = be::err!(outcome, "creating at the top level after a parent's child is refused")?;
    be::sure!(
        refused_as(&report, |err| matches!(err, pages::Error::NotASibling(id) if *id == child.id)),
        "as not a sibling, naming the after page"
    )?;

    let mover = be::ok!(pages::create(pool, author, None, None).await, "a top-level page")?;
    let outcome = pages::move_to(pool, mover.id, Some(parent.id), Some(mover.id)).await.into_std();
    let report = be::err!(outcome, "moving into Parent after itself is refused")?;
    be::sure!(
        refused_as(&report, |err| matches!(err, pages::Error::NotASibling(id) if *id == mover.id)),
        "like any after that is no child of the new parent"
    )?;
    Ok(())
}

/// A move under the page's own descendant is refused as a cycle — and as one is a move under itself — with
/// the tree left exactly as it stood: a page cannot be its own grandparent.
///
/// Mutation this catches: the ancestor walk starting one level above the new parent — the direct child case
/// of "under my own descendant" would commit; or the walk running while the row is already updated — the
/// refusal would come after the change.
#[tokio::test]
#[ignore = "database"]
async fn move_under_its_own_descendant_is_refused_as_a_cycle() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = be::ok!(member(pool, "author").await, "a member")?;

    let a = be::ok!(pages::create(pool, author, None, None).await, "a page")?;
    let b = be::ok!(pages::create(pool, author, Some(a.id), None).await, "its child")?;
    let c = be::ok!(pages::create(pool, author, Some(b.id), None).await, "its grandchild")?;

    let outcome = pages::move_to(pool, a.id, Some(c.id), None).await.into_std();
    let report = be::err!(outcome, "moving A under its grandchild is refused")?;
    be::sure!(refused_as(&report, |err| matches!(err, pages::Error::Cycle)), "as a cycle")?;
    let outcome = pages::move_to(pool, b.id, Some(b.id), None).await.into_std();
    let report = be::err!(outcome, "moving a page under itself is refused")?;
    be::sure!(refused_as(&report, |err| matches!(err, pages::Error::Cycle)), "as a cycle too")?;

    let row = be::ok!(by_id(pool).await, "nothing changed")?;
    be::eq!(be::some!(row.get(&a.id), "A stands")?.parent_id, None, "A keeps its place at the top")?;
    be::eq!(be::some!(row.get(&b.id), "B stands")?.parent_id, Some(a.id), "B keeps its parent")?;
    be::eq!(be::some!(row.get(&c.id), "C stands")?.parent_id, Some(b.id), "C keeps its parent")?;
    Ok(())
}

/// A move reorders its new parent's row and can reparent at the same time: after a sibling means between
/// that sibling and whoever followed it, no sibling means the head of the new row, and a page moved under a
/// parent stands among that parent's children in the tree.
///
/// Mutation this catches: `move_to` placing after `after` without a following sibling by reusing the
/// sibling's position instead of a key above it — two siblings land on one position; a move dropping the
/// parent update — the page changes row but not branch.
#[tokio::test]
#[ignore = "database"]
async fn move_reorders_and_reparents() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = be::ok!(member(pool, "author").await, "a member")?;

    let one = be::ok!(pages::create(pool, author, None, None).await, "a page")?;
    let two = be::ok!(pages::create(pool, author, None, Some(one.id)).await, "a page after it")?;
    let three = be::ok!(pages::create(pool, author, None, Some(two.id)).await, "a page after that")?;
    let box_ = be::ok!(pages::create(pool, author, None, None).await, "a page to move into")?;

    be::ok!(pages::move_to(pool, one.id, None, Some(three.id)).await, "One moves after Three")?;
    let row = be::ok!(tree_ids(pool).await, "the tree answers")?;
    be::eq!(row.as_slice(), [box_.id, two.id, three.id, one.id], "the top level holds the rest in order, One last")?;

    be::ok!(pages::move_to(pool, two.id, Some(box_.id), None).await, "Two moves into Box")?;
    let row = be::ok!(by_id(pool).await, "the tree answers")?;
    be::eq!(be::some!(row.get(&two.id), "Two stands")?.parent_id, Some(box_.id), "under Box")?;
    be::eq!(
        row.values().filter(|page| page.parent_id == Some(box_.id)).count(),
        1,
        "as its only child, first of a row that was empty"
    )?;
    Ok(())
}

/// Twenty members dropping a page each after the very same sibling, all at once: every one of them stands,
/// every one takes a position of its own, and the tree shows all twenty-one in order behind the sibling —
/// the sibling's row listed in position order. The tree's advisory lock is what serialises the twenty reads
/// of "who follows my sibling here".
///
/// Mutation this catches: dropping the advisory lock — concurrent creates all read the same following
/// sibling, generate the same key between the same pair, and the positions collide; a lock too weak (a row
/// lock where a gap is read) fails the same way; dropping the tree's `ORDER BY position` — the twenty
/// answer in some order that is not the row's.
#[tokio::test]
#[ignore = "database"]
async fn twenty_concurrent_creates_after_one_sibling_take_twenty_positions() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = be::ok!(member(pool, "author").await, "a member")?;
    let sibling = be::ok!(pages::create(pool, author, None, None).await, "the sibling they all follow")?;

    let mut tasks = Vec::new();
    for _ in 0..20 {
        let pool = pool.clone();
        tasks.push(tokio::spawn(async move { pages::create(&pool, author, None, Some(sibling.id)).await }));
    }
    let mut created = Vec::new();
    for task in tasks {
        let outcome = be::ok!(task.await, "a create task answered")?;
        let page = be::ok!(outcome, "its create stands — the tree serialises them, none is refused")?;
        created.push(page);
    }

    let positions: std::collections::HashSet<&str> = created.iter().map(|page| page.position.as_str()).collect();
    be::eq!(positions.len(), created.len(), "twenty creates, twenty distinct positions")?;
    let row = be::ok!(tree_ids(pool).await, "the tree answers")?;
    be::eq!(row.len(), 21, "every created page appears")?;
    let head_of_row = be::some!(row.first(), "the head of the row")?;
    be::eq!(head_of_row, &sibling.id, "the sibling keeps the head of the row")?;
    let late: Vec<PageId> = row.iter().skip(1).copied().collect();
    be::eq!(late.len(), 20, "all twenty stand behind it")?;
    let mut ordered: Vec<&pages::Page> = created.iter().collect();
    ordered.sort_by_key(|page| page.position.as_str());
    let expected: Vec<PageId> = ordered.iter().map(|page| page.id).collect();
    be::eq!(late.as_slice(), expected.as_slice(), "the tree lists the twenty in position order")?;
    for page in &created {
        be::sure!(page.position > sibling.position, "each late page sorts after the sibling it followed")?;
    }
    Ok(())
}

/// Two members crossing moves at the same moment — A under B while B goes under A — close no cycle: exactly
/// one of them commits and the other reads the committed move and refuses itself a cycle.
///
/// Mutation this catches: no tree lock across the ancestor walk — both walks run before either move commits,
/// both pass, and the two updates commit a real ring: A under B and B under A in the table.
#[tokio::test]
#[ignore = "database"]
async fn crossing_moves_at_once_leave_no_cycle() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = be::ok!(member(pool, "author").await, "a member")?;
    let a = be::ok!(pages::create(pool, author, None, None).await, "a page")?;
    let b = be::ok!(pages::create(pool, author, None, None).await, "another page")?;

    let one = {
        let pool = pool.clone();
        let (a_id, b_id) = (a.id, b.id);
        tokio::spawn(async move { pages::move_to(&pool, a_id, Some(b_id), None).await })
    };
    let other = {
        let pool = pool.clone();
        let (a_id, b_id) = (a.id, b.id);
        tokio::spawn(async move { pages::move_to(&pool, b_id, Some(a_id), None).await })
    };
    let first = be::ok!(one.await, "the first move answered")?;
    let second = be::ok!(other.await, "the second move answered")?;
    let outcomes = [first, second];
    let committed = outcomes.iter().filter(|outcome| outcome.is_ok()).count();
    let cycles = outcomes
        .iter()
        .filter(|outcome| {
            match outcome {
                Err(report) => refused_as(report, |err| matches!(err, pages::Error::Cycle)),
                Ok(()) => false,
            }
        })
        .count();
    be::eq!(committed, 1, "exactly one of the crossing moves commits")?;
    be::eq!(cycles, 1, "the other is refused as a cycle")?;

    let row = be::ok!(by_id(pool).await, "the tree answers")?;
    let a = be::some!(row.get(&a.id), "A stands")?;
    let b = be::some!(row.get(&b.id), "B stands")?;
    be::sure!(a.parent_id != Some(b.id) || b.parent_id != Some(a.id), "the two never hang from each other at once")?;
    Ok(())
}

/// A page made by `create` arrives untitled: the title is typed in the page's document and reaches the tree
/// only as the copy the journal writes with the edit (D-014) — nothing in `pages` names a page any more.
///
/// Mutation this catches: `create` inventing a title (the tree shows a page nobody named); a rename path
/// surviving here (two writers of one title, the drift D-014 exists to end).
#[tokio::test]
#[ignore = "database"]
async fn a_created_page_stands_untitled() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = be::ok!(member(pool, "author").await, "a member")?;
    let page = be::ok!(pages::create(pool, author, None, None).await, "a page")?;
    be::eq!(page.title.as_str(), "", "the answer carries an empty title")?;
    let read = be::ok!(pages::get(pool, page.id).await, "the page reads back")?;
    be::eq!(read.title.as_str(), "", "and the row stands untitled")?;
    Ok(())
}

/// A trashed page reads by id — the trash links straight to it — and every operation on an id the table has
/// never seen answers NotFound by that id's name.
///
/// Mutation this catches: `get` filtering trashed rows — the trash could not open what it lists; an
/// operation inventing a row (say, an update returning success on zero affected rows) — a typo'd id would
/// silently "succeed".
#[tokio::test]
#[ignore = "database"]
async fn a_trashed_page_reads_and_unknown_ids_answer_not_found() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = be::ok!(member(pool, "author").await, "a member")?;
    let page = be::ok!(pages::create(pool, author, None, None).await, "a page")?;
    be::ok!(pages::trash(pool, page.id, author).await, "it goes to the trash")?;

    let marked = be::ok!(pages::get(pool, page.id).await, "the trashed page still reads by id")?;
    be::eq!(marked.id, page.id, "and reads as itself")?;

    let gone = PageId::generate();
    let report = be::err!(pages::get(pool, gone).await.into_std(), "getting an unknown id is refused")?;
    be::sure!(refused_as(&report, |err| matches!(err, pages::Error::NotFound(id) if *id == gone)), "naming the id")?;
    let report = be::err!(pages::move_to(pool, gone, None, None).await.into_std(), "so is moving it")?;
    be::sure!(refused_as(&report, |err| matches!(err, pages::Error::NotFound(_))), "as absent")?;
    let report = be::err!(pages::trash(pool, gone, author).await.into_std(), "so is trashing it")?;
    be::sure!(refused_as(&report, |err| matches!(err, pages::Error::NotFound(_))), "as absent")?;
    let report = be::err!(pages::restore(pool, gone).await.into_std(), "so is restoring it")?;
    be::sure!(refused_as(&report, |err| matches!(err, pages::Error::NotFound(_))), "as absent")?;
    Ok(())
}

/// The creator is recorded for good and shown by name: the page carries the member who made it and the name
/// their account holds, and trashing records who sent it to the trash.
///
/// Mutation this catches: the creator join dropping the name (or joining the trasher into `created_by_name`)
/// — the tree would credit the wrong person; `created_at` answered in another unit — the epoch reading would
/// be nonsense against the clock.
#[tokio::test]
#[ignore = "database"]
async fn the_creator_is_recorded_and_shown_by_name() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ana = be::ok!(member(pool, "Ana Author").await, "a member with a name")?;
    let boris = be::ok!(member(pool, "Boris Trasher").await, "another member")?;

    let page = be::ok!(pages::create(pool, ana, None, None).await, "a page")?;
    be::eq!(page.created_by, ana, "the page carries its creator")?;
    be::eq!(page.created_by_name, "Ana Author", "and shows the name the account holds")?;
    be::sure!(page.created_at_ms > 1_700_000_000_000, "the time is epoch milliseconds, sane against the clock")?;

    be::ok!(pages::trash(pool, page.id, boris).await, "the other member trashes it")?;
    let list = be::ok!(pages::trashed(pool).await, "the trash answers")?;
    be::eq!(list.len(), 1, "one page in it")?;
    let entry = be::some!(list.first(), "the trash entry")?;
    be::eq!(entry.page.created_by_name, "Ana Author", "still made by Ana")?;
    be::eq!(entry.trashed_by, boris, "sent by Boris")?;
    be::eq!(entry.trashed_by_name, "Boris Trasher", "named")?;
    be::sure!(entry.trashed_at_ms >= page.created_at_ms, "trashed after it was made")?;
    Ok(())
}

/// A second trash of the same page is refused as trashed, a restore of a standing page answers the calm
/// `Ok` — it stands, which is what a restore promises — and the trash lists the marked pages newest first:
/// the page trashed later leads the list, asserted by id, always.
///
/// Mutation this catches: trash overwriting the first mark's trasher — the member who sent it would vanish
/// from the trash; the trash listing every page hidden by an ancestor rather than the marked ones — the
/// list would show pages nobody ever trashed; an `ASC` order — the oldest trashing would lead the list.
#[tokio::test]
#[ignore = "database"]
async fn the_trash_marks_once_and_lists_marked_pages_newest_first() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ana = be::ok!(member(pool, "Ana").await, "a member")?;
    let boris = be::ok!(member(pool, "Boris").await, "another member")?;
    let first = be::ok!(pages::create(pool, ana, None, None).await, "a page")?;
    let second = be::ok!(pages::create(pool, boris, None, None).await, "another page")?;

    let outcome = pages::restore(pool, first.id).await.into_std();
    be::ok!(outcome, "restoring a standing page answers Ok — it stands")?;

    be::ok!(pages::trash(pool, first.id, ana).await, "the first page goes to the trash")?;
    be::ok!(pages::trash(pool, second.id, boris).await, "the second follows it")?;
    let outcome = pages::trash(pool, first.id, boris).await.into_std();
    let report = be::err!(outcome, "a second trash of one page is refused")?;
    be::sure!(refused_as(&report, |err| matches!(err, pages::Error::Trashed(id) if *id == first.id)), "as trashed")?;

    let list = be::ok!(pages::trashed(pool).await, "the trash answers")?;
    be::eq!(list.len(), 2, "both marked pages")?;
    let ids: Vec<PageId> = list.iter().map(|entry| entry.page.id).collect();
    be::eq!(ids.as_slice(), [second.id, first.id], "newest first: the later trashing leads the list")?;
    Ok(())
}

/// `standing` answers the three standings the socket's handshake branches on: a page that stands is
/// `Open`, one marked itself or hidden under a marked parent is `Trashed`, and an id with no row is
/// `Missing`.
///
/// Mutation this catches: `standing` asking only the page's own `trashed_at` (a child of a marked parent
/// would answer `Open` and the socket would open on a page no tree shows), or reading absence as `Trashed`
/// (a browser would tell a purged page from a trashed one wrong).
#[tokio::test]
#[ignore = "database"]
async fn standing_answers_open_trashed_and_missing() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = be::ok!(member(pool, "standing").await, "a member")?;
    let standing_page = be::ok!(pages::create(pool, author, None, None).await, "a page")?;
    let parent = be::ok!(pages::create(pool, author, None, None).await, "a parent")?;
    let child = be::ok!(pages::create(pool, author, Some(parent.id), None).await, "a child under it")?;

    let open = be::ok!(pages::standing(pool, standing_page.id).await, "the standing page answers")?;
    be::eq!(open, pages::Standing::Open, "a page that stands is Open")?;

    be::ok!(pages::trash(pool, standing_page.id, author).await, "the page is marked itself")?;
    let trashed = be::ok!(pages::standing(pool, standing_page.id).await, "and answers again")?;
    be::eq!(trashed, pages::Standing::Trashed, "a marked page is Trashed")?;
    be::ok!(pages::restore(pool, standing_page.id).await, "and it stands again after a restore")?;
    let open = be::ok!(pages::standing(pool, standing_page.id).await, "answered again")?;
    be::eq!(open, pages::Standing::Open, "restored means Open again")?;

    be::ok!(pages::trash(pool, parent.id, author).await, "the parent is marked")?;
    let hidden = be::ok!(pages::standing(pool, child.id).await, "the child answers")?;
    be::eq!(hidden, pages::Standing::Trashed, "a child hidden under a marked parent is Trashed too")?;

    let nowhere = PageId::generate();
    let missing = be::ok!(pages::standing(pool, nowhere).await, "an id with no row answers")?;
    be::eq!(missing, pages::Standing::Missing, "no row is Missing, not Trashed")?;
    Ok(())
}

/// Mutation this catches: a trash filter (what the tree hides would also vanish from `by_ids`, which the
/// search reads back ids through); an error on an unknown id (a page purged between two reads would
/// fail the whole read instead of being left out).
#[tokio::test]
#[ignore = "database"]
async fn by_ids_answers_the_named_pages_trashed_included() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ana = be::ok!(member(pool, "Ana by_ids").await, "a member with a name")?;
    let standing = be::ok!(pages::create(pool, ana, None, None).await, "a page")?;
    let marked = be::ok!(pages::create(pool, ana, None, Some(standing.id)).await, "a second page")?;
    be::ok!(pages::trash(pool, marked.id, ana).await, "the second goes to the trash")?;

    let gone = PageId::generate();
    let ids = vec![standing.id, marked.id, gone];
    let read = be::ok!(pages::by_ids(pool, &ids).await, "an id no page answers to is no error")?;
    let mut read_ids: Vec<String> = read.iter().map(|page| page.id.to_string()).collect();
    read_ids.sort_unstable();
    let mut wanted = vec![standing.id.to_string(), marked.id.to_string()];
    wanted.sort_unstable();
    be::eq!(
        read_ids.as_slice(),
        wanted.as_slice(),
        "both pages answer, in no particular order, the trashed one included"
    )?;
    let names: Vec<&str> = read.iter().map(|page| page.created_by_name.as_str()).collect();
    be::sure!(names.iter().all(|name| *name == "Ana by_ids"), "each carries its author's name")?;
    Ok(())
}

/// A page's last edit rides on every answer the tree gives: a fresh page answers its creation, and once the
/// search index has read a later edit, `tree`, `get` and `recent::list` each answer the index's own moment.
///
/// Mutation this catches: the `search_pages` join missing from one of the three queries — that answer keeps
/// the creation while the index holds a later edit; `coalesce(sp.edited_at, p.created_at)` dropped — a page
/// the index has not read answers a NULL moment, and the row refuses on the read.
#[tokio::test]
#[ignore = "database"]
async fn every_answer_of_a_page_tells_its_last_edit() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = be::ok!(member(pool, "author").await, "a member")?;
    let page = be::ok!(pages::create(pool, author, None, None).await, "a page")?;

    let tree = be::ok!(pages::tree(pool).await, "the tree answers")?;
    let stood = be::some!(tree.iter().find(|one| one.id == page.id), "the fresh page stands in the tree")?;
    be::eq!(stood.edited_at_ms, stood.created_at_ms, "a page the index has not read answers its creation")?;

    let edited = stood.created_at_ms + 60_000;
    sqlx::query(
        "INSERT INTO search_pages (page_id, indexed_seq, edited_at) VALUES ($1, 0, to_timestamp($2::bigint / 1000.0))",
    )
    .bind(page.id.0)
    .bind(edited)
    .execute(pool)
    .await?;

    let tree = be::ok!(pages::tree(pool).await, "the tree answers")?;
    let stood = be::some!(tree.iter().find(|one| one.id == page.id), "the page stands")?;
    be::eq!(stood.edited_at_ms, edited, "the tree answers the index's moment")?;
    let read = be::ok!(pages::get(pool, page.id).await, "the page reads by id")?;
    be::eq!(read.edited_at_ms, edited, "and `get` answers the same moment")?;
    be::ok!(pages::recent::note_opened(pool, author, page.id).await, "the member opens the page")?;
    let recent = be::ok!(pages::recent::list(pool, author, 10).await, "Recent answers")?;
    let opened = be::some!(recent.iter().find(|one| one.page.id == page.id), "the opened page stands in Recent")?;
    be::eq!(opened.page.edited_at_ms, edited, "and Recent answers the same moment")?;
    Ok(())
}

/// Every select a page is answered from names who edited it last: its creator while the index has read
/// no edit, the edit's author once it has.
///
/// Mutation this catches: one of the six selects left without the editor's join (it would answer the
/// creator, or fail on the read); the creator's name under the editor's id.
#[tokio::test]
#[ignore = "database"]
async fn every_answer_of_a_page_tells_who_edited_it_last() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ana = be::ok!(member(pool, "Ana Author").await, "the creator")?;
    let ed = be::ok!(member(pool, "Ed Editor").await, "the editor")?;
    let page = be::ok!(pages::create(pool, ana, None, None).await, "a page")?;

    let tree = be::ok!(pages::tree(pool).await, "the tree answers")?;
    let stood = be::some!(tree.iter().find(|one| one.id == page.id), "the fresh page stands in the tree")?;
    be::eq!(
        (stood.edited_by, stood.edited_by_name.as_str()),
        (ana, "Ana Author"),
        "a page the index has not read answers its creator"
    )?;

    sqlx::query("INSERT INTO search_pages (page_id, indexed_seq, edited_at, edited_by) VALUES ($1, 1, now(), $2)")
        .bind(page.id.0)
        .bind(ed.0)
        .execute(pool)
        .await?;
    let want = (ed, "Ed Editor");

    let tree = be::ok!(pages::tree(pool).await, "the tree answers")?;
    let stood = be::some!(tree.iter().find(|one| one.id == page.id), "the page stands")?;
    be::eq!((stood.edited_by, stood.edited_by_name.as_str()), want, "the tree names the editor")?;
    let read = be::ok!(pages::get(pool, page.id).await, "the page reads by id")?;
    be::eq!((read.edited_by, read.edited_by_name.as_str()), want, "and `get` names the editor")?;
    let found = be::ok!(pages::by_ids(pool, &[page.id]).await, "the page reads by ids")?;
    let one = be::some!(found.first(), "`by_ids` answers the page")?;
    be::eq!((one.edited_by, one.edited_by_name.as_str()), want, "and `by_ids` names the editor")?;
    be::ok!(pages::recent::note_opened(pool, ana, page.id).await, "the creator opens the page")?;
    let recent = be::ok!(pages::recent::list(pool, ana, 10).await, "Recent answers")?;
    let opened = be::some!(recent.iter().find(|one| one.page.id == page.id), "the opened page stands in Recent")?;
    be::eq!((opened.page.edited_by, opened.page.edited_by_name.as_str()), want, "and Recent names the editor")?;
    be::ok!(pages::favorites::set(pool, ana, page.id, true).await, "the creator marks the page")?;
    let favorites = be::ok!(pages::favorites::list(pool, ana).await, "Favourites answer")?;
    let marked = be::some!(favorites.iter().find(|one| one.id == page.id), "the marked page stands in Favourites")?;
    be::eq!((marked.edited_by, marked.edited_by_name.as_str()), want, "and Favourites name the editor")?;
    be::ok!(pages::trash(pool, page.id, ana).await, "the creator trashes the page")?;
    let trashed = be::ok!(pages::trashed(pool).await, "the trash answers")?;
    let held = be::some!(trashed.iter().find(|one| one.page.id == page.id), "the page stands in the trash")?;
    be::eq!((held.page.edited_by, held.page.edited_by_name.as_str()), want, "and the trash names the editor")?;
    Ok(())
}
