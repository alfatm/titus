//! Databases in the tree against PostgreSQL (D-052): the tree and the templates stop at a database, while the walks
//! that keep every page (Recent here) keep its rows; `places` answers where a page the tree leaves out stands, and
//! `under` what stands below a page. Every test takes a database of its own from `testkit` and carries
//! `#[ignore = "database"]`; they run under `just test-db -p pages databases`.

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

/// `under` answers a page, the pages above it, and every page that stands under it: a database's rows and the pages
/// under them, level by level, siblings in their order, a trashed row and what is under it left out; a template's page
/// as any; a page that does not stand, or never was, is not found.
///
/// Mutations: the walk stopping at a database as the tree's does (its rows left out); a trashed page's subtree kept
/// (the trash checked only on the page itself); the pages depth first (a row's page before the database's sibling, so
/// a page's own sub-pages could fall past the limit), or ordered by parent id as the tree's; the page itself or a page
/// above it among those under it; `above` bottom up; a page under a trashed one, or one never made, answered.
#[tokio::test]
#[ignore = "database"]
async fn under_answers_every_page_standing_below_rows_included() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = member(pool, "Ann").await?;
    let top = pages::create(pool, ann, None, None).await?.id;
    let base = pages::create(pool, ann, Some(top), None).await?.id;
    make_database(pool, base).await?;
    let first = pages::create(pool, ann, Some(base), None).await?.id;
    let under_first = pages::create(pool, ann, Some(first), None).await?.id;
    let doomed = pages::create(pool, ann, Some(base), Some(first)).await?.id;
    let under_doomed = pages::create(pool, ann, Some(doomed), None).await?.id;
    let last = pages::create(pool, ann, Some(base), Some(doomed)).await?.id;
    let beside = pages::create(pool, ann, Some(top), Some(base)).await?.id;
    pages::trash(pool, doomed, ann).await?;

    let read = pages::under(pool, top).await?;
    be::eq!(read.page.id, top, "the page asked")?;
    be::eq!(ids(&read.above), Vec::<PageId>::new(), "nothing above a page at the top")?;
    be::eq!(
        ids(&read.pages),
        vec![base, beside, first, last, under_first],
        "the rows and what is under them, level by level, siblings in their order"
    )?;
    be::eq!(read.total, 5, "and all counted")?;

    let row = pages::under(pool, first).await?;
    be::eq!(ids(&row.above), vec![top, base], "above a row: from the top down to its database")?;
    be::eq!(ids(&row.pages), vec![under_first], "under it, its page")?;

    let kept = PageId::generate();
    let mut tx = pool.begin().await?;
    place_template(&mut tx, ann, kept).await?;
    tx.commit().await?;
    let in_template = pages::create(pool, ann, Some(kept), None).await?.id;
    let below_template = pages::create(pool, ann, Some(in_template), None).await?.id;
    let templated = pages::under(pool, in_template).await?;
    be::eq!(ids(&templated.above), vec![kept], "a template's page answers with its template above it")?;
    be::eq!(ids(&templated.pages), vec![below_template], "and the page under it")?;

    let not_found = |id: PageId| move |error: &Error| matches!(error, Error::NotFound(gone) if *gone == id);
    be::sure!(refused_as(pages::under(pool, under_doomed).await, not_found(under_doomed)), "under a trashed row")?;
    be::sure!(refused_as(pages::under(pool, doomed).await, not_found(doomed)), "a trashed row")?;
    let never = PageId::generate();
    be::sure!(refused_as(pages::under(pool, never).await, not_found(never)), "a page never made")?;
    Ok(())
}

/// `under` answers the first 200 pages under a page and counts them all.
///
/// Mutations: the limit off by one, the total counted over the pages answered (200, not 201), the first 200 taken in
/// another order than the pages'.
#[tokio::test]
#[ignore = "database"]
async fn under_answers_the_first_200_and_counts_them_all() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = member(pool, "Ann").await?;
    let base = pages::create(pool, ann, None, None).await?.id;
    make_database(pool, base).await?;
    for _ in 0..201 {
        pages::create(pool, ann, Some(base), None).await?;
    }
    let read = pages::under(pool, base).await?;
    be::eq!(read.total, 201, "every row counted")?;
    let mut first: Vec<PageId> = children(pool, base).await?;
    first.truncate(200);
    be::eq!(ids(&read.pages), first, "the first 200 in their order answered")?;
    Ok(())
}

/// Whether `outcome` failed with the pages error `want` names.
fn refused_as<T>(outcome: erris::Result<T>, want: impl Fn(&Error) -> bool) -> bool {
    match outcome.into_std() {
        std::result::Result::Ok(_) => false,
        std::result::Result::Err(report) => report.unwrap_ref::<Error>().is_some_and(want),
    }
}

/// The ids of the pages right under `parent`, the trashed among them, by position.
async fn children(pool: &PgPool, parent: PageId) -> erris::Result<Vec<PageId>> {
    let ids: Vec<uuid::Uuid> = sqlx::query_scalar("SELECT id FROM pages WHERE parent_id = $1 ORDER BY position")
        .bind(parent.0)
        .fetch_all(pool)
        .await?;
    Ok(ids.into_iter().map(PageId).collect())
}

/// A database holds as many rows outside the trash as it may, and no page comes to stand under it past that: made,
/// moved in, made with its content, copied beside a row, made as rows; a row in the trash does not count, a row moved
/// within it takes no new place, rows already standing ask no room, and a restore brings a row back past the limit.
///
/// Mutations: the trashed counted, the limit off by one, the count left out of one of the ways in, a move within the
/// database refused, a request sent again refused for the rows it already made, a restore refused.
#[tokio::test]
#[ignore = "database"]
async fn the_limit_holds_where_a_page_comes_to_stand_and_never_at_a_restore() -> erris::Result<()> {
    use crate::copy::{TopAt, place_copies};
    use crate::databases::place_rows;
    use crate::filled::{Drawn, place_drawn};

    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = member(pool, "Ann").await?;
    let base = pages::create(pool, ann, None, None).await?.id;
    make_database(pool, base).await?;
    let limit = 2;
    let full = |id: PageId| move |error: &Error| matches!(error, Error::Full(full) if *full == id);

    let first = pages::create_within(pool, ann, Some(base), None, limit).await?.id;
    let second = pages::create_within(pool, ann, Some(base), Some(first), limit).await?.id;
    let third = pages::create_within(pool, ann, Some(base), None, limit).await;
    be::sure!(refused_as(third, full(base)), "a third row is refused")?;

    pages::trash(pool, second, ann).await?;
    let again = pages::create_within(pool, ann, Some(base), None, limit).await?.id;
    pages::restore(pool, second).await?;
    be::eq!(children(pool, base).await?.len(), 3, "a restore brings a row back past the limit")?;

    let moved = pages::move_within(pool, first, Some(base), Some(again), limit).await?;
    be::eq!(moved, Some(base), "a row moves within its full database, and says where it stood")?;
    let outside = pages::create(pool, ann, None, None).await?.id;
    let moved_in = pages::move_within(pool, outside, Some(base), None, limit).await;
    be::sure!(refused_as(moved_in, full(base)), "a page moved in is refused")?;

    let mut tx = pool.begin().await?;
    let drawn =
        place_drawn(&mut tx, ann, PageId::generate(), Some(base), None, Drawn { database: false, rows_max: limit });
    be::sure!(refused_as(drawn.await, full(base)), "a page made with its content is refused")?;
    drop(tx);
    let mut tx = pool.begin().await?;
    let copied = place_copies(&mut tx, ann, first, PageId::generate(), TopAt::Beside, &[], limit);
    be::sure!(refused_as(copied.await, full(base)), "a row's copy beside it is refused")?;
    drop(tx);
    let mut tx = pool.begin().await?;
    let fresh = [PageId::generate()];
    let rows = place_rows(&mut tx, ann, base, None, &fresh, limit);
    be::sure!(refused_as(rows.await, full(base)), "a row made as a row is refused")?;
    drop(tx);
    let mut tx = pool.begin().await?;
    let standing = place_rows(&mut tx, ann, base, None, &[first, again], limit).await?;
    be::eq!(standing, Vec::<PageId>::new(), "rows already standing ask no room")?;
    drop(tx);
    be::eq!(children(pool, base).await?.len(), 3, "and nothing refused was written")?;
    Ok(())
}

/// Rows are placed under their database once, in the order given, between the row named and the one after it; a
/// request sent again places nothing; an id another member holds, one of the caller's elsewhere or in the trash, a page
/// that is no database each refuse by name. `rows` answers the rows outside the trash in their order, those asked by
/// id, and refuses more than 500 ids.
///
/// Mutations: the keys drawn all between the same two rows (the order lost), the next row ignored, a row standing
/// placed again, the maker or the parent of a standing id unread, a trashed row answered by `rows` or the order of
/// `rows` lost, the ids unread, the limit of ids off by one.
#[tokio::test]
#[ignore = "database"]
async fn rows_are_placed_once_in_order_and_read_back_in_theirs() -> erris::Result<()> {
    use crate::databases::{ROWS_MAX, place_rows, rows};

    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = member(pool, "Ann").await?;
    let bob = member(pool, "Bob").await?;
    let base = pages::create(pool, ann, None, None).await?.id;
    make_database(pool, base).await?;
    let x = pages::create(pool, ann, Some(base), None).await?.id;
    let y = pages::create(pool, ann, Some(base), Some(x)).await?.id;

    let made: Vec<PageId> = (0..3).map(|_| PageId::generate()).collect();
    let mut tx = pool.begin().await?;
    let placed = place_rows(&mut tx, ann, base, Some(x), &made, ROWS_MAX).await?;
    tx.commit().await?;
    be::eq!(placed, made.clone(), "every fresh row is placed")?;
    let mut want = vec![x];
    want.extend(made.iter().copied());
    want.push(y);
    be::eq!(children(pool, base).await?, want.clone(), "in the order given, between the row named and the next")?;

    let mut tx = pool.begin().await?;
    let again = place_rows(&mut tx, ann, base, Some(x), &made, ROWS_MAX).await?;
    tx.commit().await?;
    be::eq!(again, Vec::<PageId>::new(), "sent again, nothing is placed")?;
    be::eq!(children(pool, base).await?, want.clone(), "and the rows stand as they stood")?;

    let theirs = pages::create(pool, bob, None, None).await?.id;
    let elsewhere = pages::create(pool, ann, None, None).await?.id;
    let binned = pages::create(pool, ann, Some(base), None).await?.id;
    pages::trash(pool, binned, ann).await?;
    let cases: [(PageId, PageId, &str); 4] = [
        (base, theirs, "an id another member holds"),
        (base, elsewhere, "an id of the caller's elsewhere"),
        (base, binned, "a row of the caller's in the trash"),
        (x, PageId::generate(), "a parent that is no database"),
    ];
    for (parent, id, what) in cases {
        let mut tx = pool.begin().await?;
        let fresh = PageId::generate();
        let refused = place_rows(&mut tx, ann, parent, None, &[fresh, id], ROWS_MAX).await;
        let named = refused_as(refused, |error| {
            matches!(
                (error, what),
                (Error::Taken(_), "an id another member holds")
                    | (Error::Elsewhere(_), "an id of the caller's elsewhere")
                    | (Error::Trashed(_), "a row of the caller's in the trash")
                    | (Error::NotADatabase(_), "a parent that is no database")
            )
        });
        be::sure!(named, "{what} is refused by name")?;
    }

    let read: Vec<PageId> = rows(pool, base, None).await?.iter().map(|row| row.id).collect();
    be::eq!(read, want, "`rows` answers the rows outside the trash, in their order")?;
    let asked = [y, binned, PageId::generate(), x];
    let read: Vec<PageId> = rows(pool, base, Some(&asked)).await?.iter().map(|row| row.id).collect();
    be::eq!(read, vec![x, y], "only the rows asked that are such rows, in their order")?;
    let five_hundred: Vec<PageId> = std::iter::repeat_n(x, 500).collect();
    be::eq!(rows(pool, base, Some(&five_hundred)).await?.len(), 1, "500 ids are read")?;
    let more: Vec<PageId> = std::iter::repeat_n(x, 501).collect();
    let refused = rows(pool, base, Some(&more)).await;
    be::sure!(refused_as(refused, |error| matches!(error, Error::TooManyRows(501))), "501 are refused")?;
    let refused = rows(pool, x, None).await;
    be::sure!(refused_as(refused, |error| matches!(error, Error::NotADatabase(_))), "a page that is no database")?;
    Ok(())
}

/// The number of every row of `database` outside the trash, in the rows' own order.
async fn numbers(pool: &PgPool, database: PageId) -> erris::Result<Vec<(PageId, i64)>> {
    let rows = crate::databases::rows(pool, database, None).await?;
    Ok(rows.iter().map(|row| (row.id, row.number)).collect())
}

/// The number `row` has in `database`, wherever it stands now; none when it was never numbered there.
async fn number_in(pool: &PgPool, database: PageId, row: PageId) -> erris::Result<Option<i64>> {
    let number: Option<i64> =
        sqlx::query_scalar("SELECT number FROM row_numbers WHERE database_id = $1 AND page_id = $2")
            .bind(database.0)
            .bind(row.0)
            .fetch_optional(pool)
            .await?;
    Ok(number)
}

/// The rows of any database, outside the trash, that have no number in the database they stand in: the guard that no
/// way in is missed (D-058).
async fn unnumbered(pool: &PgPool) -> erris::Result<i64> {
    let count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM pages p JOIN pages d ON d.id = p.parent_id AND d.database
         WHERE p.trashed_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM row_numbers n WHERE n.database_id = d.id AND n.page_id = p.id)",
    )
    .fetch_one(pool)
    .await?;
    Ok(count)
}

/// Every way a row comes to stand in a database numbers it, the next number in the order the rows came: made, made as
/// rows (in the order given), made with its content, moved in, copied beside a row, made from a template; after each,
/// no row of any database is left without a number.
///
/// Mutations: `number_rows` left out of any one way in (the guard counts the row), the numbers drawn from 0 or all from
/// one, the order of the rows made at once lost, a move within the database numbering the row again.
#[tokio::test]
#[ignore = "database"]
async fn every_way_in_numbers_a_row_in_the_order_rows_came() -> erris::Result<()> {
    use crate::copy::{TopAt, place_copies, place_template};
    use crate::databases::{ROWS_MAX, place_rows};
    use crate::filled::{Drawn, place_drawn};

    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = member(pool, "Ann").await?;
    let base = pages::create(pool, ann, None, None).await?.id;
    make_database(pool, base).await?;

    let made = pages::create(pool, ann, Some(base), None).await?.id;
    be::eq!(unnumbered(pool).await?, 0, "made: numbered")?;
    let fresh: Vec<PageId> = (0..3).map(|_| PageId::generate()).collect();
    let mut tx = pool.begin().await?;
    place_rows(&mut tx, ann, base, Some(made), &fresh, ROWS_MAX).await?;
    tx.commit().await?;
    be::eq!(unnumbered(pool).await?, 0, "made as rows: numbered")?;
    let drawn = PageId::generate();
    let mut tx = pool.begin().await?;
    place_drawn(&mut tx, ann, drawn, Some(base), None, Drawn::PAGE).await?;
    tx.commit().await?;
    be::eq!(unnumbered(pool).await?, 0, "made with its content: numbered")?;
    let outside = pages::create(pool, ann, None, None).await?.id;
    pages::move_to(pool, outside, Some(base), None).await?;
    be::eq!(unnumbered(pool).await?, 0, "moved in: numbered")?;
    pages::move_to(pool, made, Some(base), None).await?;
    let copy = PageId::generate();
    let mut tx = pool.begin().await?;
    place_copies(&mut tx, ann, made, copy, TopAt::Beside, &[], ROWS_MAX).await?;
    tx.commit().await?;
    be::eq!(unnumbered(pool).await?, 0, "copied beside a row: numbered")?;
    let template = PageId::generate();
    let mut tx = pool.begin().await?;
    place_template(&mut tx, ann, template).await?;
    tx.commit().await?;
    let from_template = PageId::generate();
    let mut tx = pool.begin().await?;
    let at = TopAt::FromTemplate { parent: Some(base), after: None };
    place_copies(&mut tx, ann, template, from_template, at, &[], ROWS_MAX).await?;
    tx.commit().await?;
    be::eq!(unnumbered(pool).await?, 0, "made from a template: numbered")?;

    let mut want = vec![made];
    want.extend(fresh.iter().copied());
    want.extend([drawn, outside, copy, from_template]);
    let mut given = Vec::with_capacity(want.len());
    for row in &want {
        given.push(be::some!(number_in(pool, base, *row).await?, "a number")?);
    }
    be::eq!(given, vec![1, 2, 3, 4, 5, 6, 7, 8], "the next number each, in the order the rows came")?;
    Ok(())
}

/// Rows made at the same moment by two members never draw one number: the numbers given are 1 to the count, each once.
///
/// Mutations: the last number read outside the tree lock, or before the insert that raises it.
#[tokio::test]
#[ignore = "database"]
async fn rows_made_at_once_never_share_a_number() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = member(pool, "Ann").await?;
    let bob = member(pool, "Bob").await?;
    let base = pages::create(pool, ann, None, None).await?.id;
    make_database(pool, base).await?;
    let mut tasks = Vec::new();
    for at in 0..20 {
        let pool = pool.clone();
        let by = if at % 2 == 0 { ann } else { bob };
        tasks.push(tokio::spawn(async move { pages::create(&pool, by, Some(base), None).await }));
    }
    for task in tasks {
        task.await.wrap_report("a creation finishes")??;
    }
    let mut given: Vec<i64> = numbers(pool, base).await?.into_iter().map(|(_, number)| number).collect();
    given.sort_unstable();
    be::eq!(given, (1..=20).collect::<Vec<i64>>(), "1 to 20, each once")?;
    Ok(())
}

/// A row keeps its number in the trash and when it leaves its database and comes back; another database gives it a
/// number of its own; a purged row's number is never given again; a row moved within its database keeps its number.
///
/// Mutations: the number taken off at a trash or a move out, a row coming back numbered anew, the other database's
/// number drawn from the first's, the last number read from the rows standing (a purged number given again).
#[tokio::test]
#[ignore = "database"]
async fn a_number_stays_through_the_trash_and_out_and_back_and_never_comes_again() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = member(pool, "Ann").await?;
    let base = pages::create(pool, ann, None, None).await?.id;
    make_database(pool, base).await?;
    let other = pages::create(pool, ann, None, Some(base)).await?.id;
    make_database(pool, other).await?;
    let first = pages::create(pool, ann, Some(base), None).await?.id;
    let second = pages::create(pool, ann, Some(base), Some(first)).await?.id;
    let third = pages::create(pool, ann, Some(base), Some(second)).await?.id;

    pages::trash(pool, second, ann).await?;
    pages::restore(pool, second).await?;
    pages::move_to(pool, first, Some(base), Some(third)).await?;
    be::eq!(
        numbers(pool, base).await?,
        vec![(second, 2), (third, 3), (first, 1)],
        "restored and moved within, each keeps its number"
    )?;

    pages::move_to(pool, second, None, None).await?;
    pages::move_to(pool, second, Some(other), None).await?;
    be::eq!(numbers(pool, other).await?, vec![(second, 1)], "another database gives its own")?;
    pages::move_to(pool, second, Some(base), None).await?;
    be::eq!(number_in(pool, base, second).await?, Some(2), "back, it has the number it had there")?;

    sqlx::query("DELETE FROM pages WHERE id = $1").bind(third.0).execute(pool).await?;
    let fourth = pages::create(pool, ann, Some(base), None).await?.id;
    be::eq!(number_in(pool, base, fourth).await?, Some(4), "a purged row's number is not given again")?;
    be::eq!(unnumbered(pool).await?, 0, "and every row has one")?;
    Ok(())
}

/// A database copied numbers its copies anew from 1 in its rows' own order, whatever numbers the originals had, and
/// the rows copied with a template's database likewise; the original keeps its own.
///
/// Mutations: the copies' rows left unnumbered, numbered in the originals' numbers or in the order of the ids, the
/// top copy of a database numbered as a row of its parent.
#[tokio::test]
#[ignore = "database"]
async fn a_database_copied_numbers_its_copies_from_one_in_their_order() -> erris::Result<()> {
    use crate::copy::{CopyBelow, TopAt, place_below, place_copies, standing_subtree};
    use crate::databases::ROWS_MAX;

    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = member(pool, "Ann").await?;
    let base = pages::create(pool, ann, None, None).await?.id;
    make_database(pool, base).await?;
    let late = pages::create(pool, ann, Some(base), None).await?.id;
    let early = pages::create(pool, ann, Some(base), None).await?.id;
    let under = pages::create(pool, ann, Some(early), None).await?.id;
    be::eq!(numbers(pool, base).await?, vec![(early, 2), (late, 1)], "the originals, in their order")?;

    let originals = standing_subtree(pool, base).await?;
    let copies: std::collections::HashMap<PageId, PageId> =
        originals.iter().map(|original| (original.id, PageId::generate())).collect();
    let copy_of = |id: PageId| copies.get(&id).copied().ok_or_report("each original has a copy");
    let root = copy_of(base)?;
    let mut below = Vec::new();
    for original in originals.iter().skip(1) {
        let parent = be::some!(original.parent_id, "a page below has a parent")?;
        below.push(CopyBelow {
            id: copy_of(original.id)?,
            parent: copy_of(parent)?,
            position: original.position.clone(),
            database: original.database,
            template_of: false,
        });
    }
    let mut tx = pool.begin().await?;
    place_copies(&mut tx, ann, base, root, TopAt::Beside, &below, ROWS_MAX).await?;
    tx.commit().await?;
    be::eq!(
        numbers(pool, root).await?,
        vec![(copy_of(early)?, 1), (copy_of(late)?, 2)],
        "the copies numbered from 1 in their order"
    )?;
    be::eq!(number_in(pool, root, copy_of(under)?).await?, None, "a page under a row is no row")?;
    be::eq!(numbers(pool, base).await?, vec![(early, 2), (late, 1)], "the originals keep theirs")?;

    let page = pages::create(pool, ann, None, None).await?.id;
    let (inner, row) = (PageId::generate(), PageId::generate());
    let written = [
        CopyBelow { id: inner, parent: page, position: "a0".to_owned(), database: true, template_of: false },
        CopyBelow { id: row, parent: inner, position: "a0".to_owned(), database: false, template_of: false },
    ];
    let mut tx = pool.begin().await?;
    place_below(&mut tx, ann, page, &written).await?;
    tx.commit().await?;
    be::eq!(numbers(pool, inner).await?, vec![(row, 1)], "a database written into a page numbers its rows")?;
    be::eq!(unnumbered(pool).await?, 0, "and no row is left without one")?;
    Ok(())
}
