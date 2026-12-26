//! The tree's half of databases (D-052): a database is a page carrying a mark, and its rows are the pages right under
//! it. Here stand the limit on its rows, counted under the tree lock wherever a page comes to stand under a database,
//! the rows made at once under ids their caller drew, and the read that answers a database's rows with the copies of
//! their values in one query.

use crate::{Error, ensure_standing, key_between, lock_tree, neighbours};
use erris::prelude::*;
use model::id::{PageId, UserId};
use sqlx::{PgConnection, PgPool, Row as _};
use std::collections::{HashMap, HashSet};

/// The most rows a database holds outside the trash (D-052). A restore never counts against it: a page nobody can
/// bring back is worse than a row too many.
pub const ROWS_MAX: usize = 10_000;

/// The most rows one read names by id.
pub const ROWS_READ_MAX: usize = 500;

/// Refuses [`Error::Full`] when `parent` is a database whose rows outside the trash, with `adding` more, pass
/// `rows_max`; any other parent, or none, takes any number. Asked inside the caller's transaction, under the tree lock
/// it already holds: the count and the insert that follows see one moment.
pub(crate) async fn ensure_room(
    conn: &mut PgConnection,
    parent: Option<PageId>,
    adding: usize,
    rows_max: usize,
) -> erris::Result<()> {
    let Some(parent) = parent else {
        return Ok(());
    };
    let row = sqlx::query(
        "SELECT p.database, (SELECT count(*) FROM pages r WHERE r.parent_id = p.id AND r.trashed_at IS NULL) AS rows
         FROM pages p WHERE p.id = $1",
    )
    .bind(parent.0)
    .fetch_optional(&mut *conn)
    .await?;
    let Some(row) = row else {
        return Ok(());
    };
    let database: bool = row.get("database");
    if !database {
        return Ok(());
    }
    let held: i64 = row.get("rows");
    let held = usize::try_from(held).wrap_report(format_args!("database {parent}: a count of rows below zero"))?;
    let past = held.saturating_add(adding) > rows_max;
    if past {
        return Err(Error::Full(parent).into());
    }
    Ok(())
}

/// Gives the rows `ids`, which have just come to stand under `parent`, their numbers there (D-058), when `parent` is a
/// database: the next ones it has not given, in the order of `ids`. A row that already has a number in this database,
/// from before it left and came back, keeps it and takes none. Any other parent, or none, numbers nothing. Asked inside
/// the caller's transaction, under the tree lock it already holds, so two transactions never draw one number.
pub(crate) async fn number_rows(conn: &mut PgConnection, parent: Option<PageId>, ids: &[PageId]) -> erris::Result<()> {
    let Some(database) = parent else {
        return Ok(());
    };
    if ids.is_empty() {
        return Ok(());
    }
    let uuids: Vec<uuid::Uuid> = ids.iter().map(|id| id.0).collect();
    let numbered: Vec<uuid::Uuid> =
        sqlx::query_scalar("SELECT page_id FROM row_numbers WHERE database_id = $1 AND page_id = ANY($2)")
            .bind(database.0)
            .bind(&uuids)
            .fetch_all(&mut *conn)
            .await?;
    let numbered: HashSet<uuid::Uuid> = numbered.into_iter().collect();
    let fresh: Vec<uuid::Uuid> = uuids.into_iter().filter(|id| !numbered.contains(id)).collect();
    if fresh.is_empty() {
        return Ok(());
    }
    let count = i64::try_from(fresh.len()).wrap_report(format_args!("database {database}: too many rows to number"))?;
    let last: Option<i64> = sqlx::query_scalar(
        "UPDATE pages SET last_row_number = last_row_number + $2 WHERE id = $1 AND database RETURNING last_row_number",
    )
    .bind(database.0)
    .bind(count)
    .fetch_optional(&mut *conn)
    .await?;
    let Some(last) = last else {
        return Ok(());
    };
    sqlx::query(
        "INSERT INTO row_numbers (database_id, page_id, number)
         SELECT $1, f.id, $3 - $4 + f.ord FROM unnest($2::uuid[]) WITH ORDINALITY AS f(id, ord)",
    )
    .bind(database.0)
    .bind(&fresh)
    .bind(last)
    .bind(count)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Which of `ids` are databases; an id no page answers to is none.
pub async fn databases_among(pool: &PgPool, ids: &[PageId]) -> erris::Result<HashSet<PageId>> {
    let uuids: Vec<uuid::Uuid> = ids.iter().map(|id| id.0).collect();
    let found: Vec<uuid::Uuid> =
        sqlx::query_scalar("SELECT id FROM pages WHERE id = ANY($1) AND database").bind(uuids).fetch_all(pool).await?;
    Ok(found.into_iter().map(PageId).collect())
}

/// The database `page` is a row of: its parent, when that parent is a database; `None` for any other page and for an
/// id no page answers to.
pub async fn database_of(pool: &PgPool, page: PageId) -> erris::Result<Option<PageId>> {
    let database: Option<uuid::Uuid> = sqlx::query_scalar(
        "SELECT parent.id FROM pages page JOIN pages parent ON parent.id = page.parent_id
         WHERE page.id = $1 AND parent.database",
    )
    .bind(page.0)
    .fetch_optional(pool)
    .await?;
    Ok(database.map(PageId))
}

/// As the first operation in the caller's transaction, locks the tree and places the rows `ids` under `database`,
/// which must stand and be one, after its row `after` (none: first), in the order given, each untitled and created by
/// `by`. A row of `by`'s already standing under its id in this database is left as it is, so a request sent again
/// makes nothing; one of theirs in the trash is [`Error::Trashed`], one of theirs anywhere else [`Error::Elsewhere`],
/// and an id another member's page holds [`Error::Taken`]. The new rows, with those standing, may not pass
/// `rows_max` ([`Error::Full`]). Answers the ids it inserted, in order; the caller stores their first edits and
/// commits. `ids` names each row once: the caller has seen to it.
pub async fn place_rows(
    conn: &mut PgConnection,
    by: UserId,
    database: PageId,
    after: Option<PageId>,
    ids: &[PageId],
    rows_max: usize,
) -> erris::Result<Vec<PageId>> {
    lock_tree(conn).await?;
    ensure_standing(conn, database).await?;
    let marked: Option<bool> = sqlx::query_scalar("SELECT database FROM pages WHERE id = $1")
        .bind(database.0)
        .fetch_optional(&mut *conn)
        .await?;
    if marked != Some(true) {
        return Err(Error::NotADatabase(database).into());
    }
    let uuids: Vec<uuid::Uuid> = ids.iter().map(|id| id.0).collect();
    let held = sqlx::query(
        "SELECT id, created_by, parent_id, trashed_at IS NOT NULL AS trashed FROM pages WHERE id = ANY($1)",
    )
    .bind(uuids)
    .fetch_all(&mut *conn)
    .await?;
    let mut standing: HashSet<PageId> = HashSet::with_capacity(held.len());
    for row in &held {
        let id = PageId(row.get("id"));
        let maker: uuid::Uuid = row.get("created_by");
        if maker != by.0 {
            return Err(Error::Taken(id).into());
        }
        let parent: Option<uuid::Uuid> = row.get("parent_id");
        if parent != Some(database.0) {
            return Err(Error::Elsewhere(id).into());
        }
        let trashed: bool = row.get("trashed");
        if trashed {
            return Err(Error::Trashed(id).into());
        }
        standing.insert(id);
    }
    let fresh: Vec<PageId> = ids.iter().copied().filter(|id| !standing.contains(id)).collect();
    let Some(first) = fresh.first().copied() else {
        return Ok(fresh);
    };
    ensure_room(conn, Some(database), fresh.len(), rows_max).await?;
    let (before, next) = neighbours(conn, Some(database), after, first).await?;
    let mut previous = before;
    for id in &fresh {
        let position = key_between(previous.as_deref(), next.as_deref())?;
        sqlx::query("INSERT INTO pages (id, parent_id, position, title, created_by) VALUES ($1, $2, $3, '', $4)")
            .bind(id.0)
            .bind(database.0)
            .bind(&position)
            .bind(by.0)
            .execute(&mut *conn)
            .await?;
        previous = Some(position);
    }
    number_rows(conn, Some(database), &fresh).await?;
    Ok(fresh)
}

/// One row of a database, as [`rows`] answers it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Row {
    pub id: PageId,
    /// The tree's copy of its title (D-014).
    pub title: String,
    pub icon: Option<String>,
    /// Its key among the database's rows: the rows' own order.
    pub position: String,
    pub created_by: UserId,
    pub created_at_ms: i64,
    pub edited_by: UserId,
    pub edited_at_ms: i64,
    /// The copy of its values (`model::values::copy`) as JSON text; `None` when it holds none.
    pub values: Option<String>,
    /// Its number in the database (D-058), given when it came to stand there.
    pub number: i64,
}

/// The rows of `database` outside the trash, in their own order (by position, ties by id); with `ids`, only those of
/// them that are such rows. The rows of a database in the trash answer too: it opens read-only (D-028). No page is
/// [`Error::NotFound`], a page that is no database [`Error::NotADatabase`], more than [`ROWS_READ_MAX`] ids
/// [`Error::TooManyRows`]. One snapshot, and one query for all the rows.
pub async fn rows(pool: &PgPool, database: PageId, ids: Option<&[PageId]>) -> erris::Result<Vec<Row>> {
    let asked = ids.map_or(0, <[PageId]>::len);
    if asked > ROWS_READ_MAX {
        return Err(Error::TooManyRows(asked).into());
    }
    let uuids: Option<Vec<uuid::Uuid>> = ids.map(|ids| ids.iter().map(|id| id.0).collect());
    let mut tx = pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY").execute(&mut *tx).await?;
    let marked: Option<bool> = sqlx::query_scalar("SELECT database FROM pages WHERE id = $1")
        .bind(database.0)
        .fetch_optional(&mut *tx)
        .await?;
    match marked {
        None => return Err(Error::NotFound(database).into()),
        Some(false) => return Err(Error::NotADatabase(database).into()),
        Some(true) => {}
    }
    let found = sqlx::query(
        "SELECT p.id, p.title, p.icon, p.position, p.created_by,
                (floor(extract(epoch FROM p.created_at) * 1000))::bigint AS created_at_ms,
                (floor(extract(epoch FROM coalesce(sp.edited_at, p.created_at)) * 1000))::bigint AS edited_at_ms,
                coalesce(sp.edited_by, p.created_by) AS edited_by,
                rv.\"values\"::text AS row_values, rn.number
         FROM pages p
         LEFT JOIN search_pages sp ON sp.page_id = p.id
         LEFT JOIN row_values rv ON rv.page_id = p.id
         LEFT JOIN row_numbers rn ON rn.database_id = p.parent_id AND rn.page_id = p.id
         WHERE p.parent_id = $1 AND p.trashed_at IS NULL AND ($2::uuid[] IS NULL OR p.id = ANY($2))
         ORDER BY p.position, p.id",
    )
    .bind(database.0)
    .bind(uuids)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    found
        .iter()
        .map(|row| {
            let id = PageId(row.get("id"));
            // Every way a row comes in numbers it (D-058): one without a number is a fault to show, not to guess past.
            let number: Option<i64> = row.get("number");
            let number = number.ok_or_report(format_args!("row {id} of database {database} has no number"))?;
            Ok(Row {
                id,
                title: row.get("title"),
                icon: row.get("icon"),
                position: row.get("position"),
                created_by: UserId(row.get("created_by")),
                created_at_ms: row.get("created_at_ms"),
                edited_by: UserId(row.get("edited_by")),
                edited_at_ms: row.get("edited_at_ms"),
                values: row.get("row_values"),
                number,
            })
        })
        .collect()
}

/// The rows `ids` of [`rows`], in the order asked, those that are no row of `database` left out.
pub async fn rows_in_order(pool: &PgPool, database: PageId, ids: &[PageId]) -> erris::Result<Vec<Row>> {
    let found = rows(pool, database, Some(ids)).await?;
    let mut by_id: HashMap<PageId, Row> = found.into_iter().map(|row| (row.id, row)).collect();
    Ok(ids.iter().filter_map(|id| by_id.remove(id)).collect())
}

/// The row templates of `database` that stand (D-060), in the order they were made (ties by id). While the database
/// itself does not stand, none: its templates come back with it. No page is [`Error::NotFound`], a page that is no
/// database [`Error::NotADatabase`]. One snapshot.
pub async fn row_templates(pool: &PgPool, database: PageId) -> erris::Result<Vec<crate::Page>> {
    let mut tx = pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY").execute(&mut *tx).await?;
    let marked: Option<bool> = sqlx::query_scalar("SELECT database FROM pages WHERE id = $1")
        .bind(database.0)
        .fetch_optional(&mut *tx)
        .await?;
    match marked {
        None => return Err(Error::NotFound(database).into()),
        Some(false) => return Err(Error::NotADatabase(database).into()),
        Some(true) => {}
    }
    let standing = crate::standing_on(&mut tx, database).await?;
    if standing != crate::Standing::Open {
        tx.commit().await?;
        return Ok(Vec::new());
    }
    let found = sqlx::query(
        "SELECT p.id, p.parent_id, p.position, p.title, p.icon, p.template, p.template_of, p.database, p.created_by,
                c.name AS created_by_name,
                (floor(extract(epoch FROM p.created_at) * 1000))::bigint AS created_at_ms,
                (floor(extract(epoch FROM coalesce(sp.edited_at, p.created_at)) * 1000))::bigint AS edited_at_ms,
                coalesce(sp.edited_by, p.created_by) AS edited_by, e.name AS edited_by_name
         FROM pages p
         LEFT JOIN search_pages sp ON sp.page_id = p.id
         JOIN users c ON c.id = p.created_by
         JOIN users e ON e.id = coalesce(sp.edited_by, p.created_by)
         WHERE p.template_of = $1 AND p.trashed_at IS NULL
         ORDER BY p.created_at, p.id",
    )
    .bind(database.0)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(found.iter().map(crate::page_of).collect())
}
