//! The tree's half of a page's copy (D-030): the pages to copy, read without the lock, and the copies' rows,
//! inserted under it inside the caller's transaction — beside the original, as a template at the top level, as a page
//! made from a template, under a page a template's content is written into, as a row template of a database, or as a
//! row made from one (D-060).

use crate::filled::Placed;
use crate::{
    Error,
    Standing,
    databases,
    ensure_standing,
    key_between,
    lock_tree,
    parent_of,
    position_for,
    standing_on,
};
use erris::prelude::*;
use model::id::{PageId, UserId};
use sqlx::{PgConnection, PgPool};
use std::collections::HashSet;

/// A page of the subtree being copied, as the tree holds it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Original {
    pub id: PageId,
    pub parent_id: Option<PageId>,
    /// Its key among its siblings.
    pub position: String,
    /// It is a database (D-052): its copy is one too.
    pub database: bool,
    /// It is a row template of a database of the set (D-060), standing at the top level: the database it names.
    pub template_of: Option<PageId>,
}

/// A copy to insert below the top copy.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CopyBelow {
    /// The copy's new id.
    pub id: PageId,
    /// The copy of its original's parent: the top copy, or another copy inserted before it; for a row template, the
    /// copy of the database it names.
    pub parent: PageId,
    /// Its original's key: the copies keep their originals' order.
    pub position: String,
    /// Its original is a database (D-052): the copy is one too.
    pub database: bool,
    /// Its original is a row template of a database of the set (D-060): the copy is a template of `parent`, standing at
    /// the top level, last among the pages there.
    pub template_of: bool,
}

/// One page of [`standing_subtree`] as the query reads it: id, parent, position, database mark, the database it is a
/// row template of.
type SubtreeRow = (uuid::Uuid, Option<uuid::Uuid>, String, bool, Option<uuid::Uuid>);

/// The page `id` and every page under it that stands, excluding trash and everything hidden under it, with the row
/// templates of every database among them that stand and the pages under those (D-060): a database copied takes its
/// templates with it. Ordered by depth, parent, then position: every parent, and every database, comes before the pages
/// under it and its templates.
/// Refuses [`crate::Error::NotFound`] for no page and [`crate::Error::Trashed`] for a hidden page.
/// Reads without the tree lock, with the standing check and walk sharing one snapshot.
pub async fn standing_subtree(pool: &PgPool, id: PageId) -> erris::Result<Vec<Original>> {
    let mut tx = pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY").execute(&mut *tx).await?;
    ensure_standing(&mut tx, id).await?;
    let rows: Vec<SubtreeRow> = sqlx::query_as(
        "WITH RECURSIVE subtree AS (
             SELECT id, parent_id, position, database, NULL::uuid AS template_of, 0 AS depth
             FROM pages WHERE id = $1 AND trashed_at IS NULL
             UNION ALL
             SELECT p.id, p.parent_id, p.position, p.database, p.template_of, s.depth + 1
             FROM pages p JOIN subtree s ON p.parent_id = s.id OR (s.database AND p.template_of = s.id)
             WHERE p.trashed_at IS NULL
         )
         SELECT id, parent_id, position, database, template_of FROM subtree
         ORDER BY depth, parent_id NULLS FIRST, position",
    )
    .bind(id.0)
    .fetch_all(&mut *tx)
    .await?;
    let starts_at_id = rows.first().is_some_and(|row| row.0 == id.0);
    if !starts_at_id {
        return Err(Error::Trashed(id).into());
    }
    tx.commit().await?;
    Ok(rows
        .into_iter()
        .map(|(id, parent, position, database, template_of)| {
            Original {
                id: PageId(id),
                parent_id: parent.map(PageId),
                position,
                database,
                template_of: template_of.map(PageId),
            }
        })
        .collect())
}

/// Where the top copy of [`place_copies`] stands, and whether it is a template.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TopAt {
    /// Immediately after the original under its current parent, counting trashed siblings: *Duplicate* (D-030). A
    /// template's copy is a template too, standing where templates stand, and a row template's names its database.
    Beside,
    /// Last among the pages of the top level, the trashed counted, as a page template.
    Template,
    /// Under `parent`, which must stand, after the sibling `after`, as [`crate::create`] places a page: an ordinary
    /// page made from a template. The original must be a page template, or it is [`Error::NotFound`].
    FromTemplate { parent: Option<PageId>, after: Option<PageId> },
    /// Last among the pages of the top level, the trashed counted, as a row template of `database` (D-060), which must
    /// stand and be one. The original must be a row of it, or it is [`Error::NotFound`].
    RowTemplate { database: PageId },
    /// Under `database`, which must stand and be one, after its row `after`, as [`databases::place_rows`] places a row:
    /// a row made from a row template (D-060), numbered. The original must be a template of that database, or it is
    /// [`Error::NotFound`].
    Row { database: PageId, after: Option<PageId> },
}

/// As the first operation in the caller's transaction, locks the tree and refuses unless `original`
/// stands. Inserts `root` where `top` says, then inserts `below` in order. Every row is untitled and created by `by`,
/// as [`crate::create`] makes one; none but `root` and the row templates among `below` is a template. A copy keeps its
/// original's mark of a database (D-052), the top one read from `original` under the lock. A top copy landing under a
/// database that already holds `rows_max` rows is [`Error::Full`]; those below land under copies, never under a
/// database of the tree, and a row template below names the copy of its database. A copy whose parent is not `root` or
/// a copy placed before it is refused, before anything is inserted: a copy never lands under a page of the tree that is
/// not its own set's.
///
/// Where `top` is a [`TopAt::RowTemplate`] or a [`TopAt::Row`], `root` is an id its caller drew: a page of `by`'s
/// already standing under it as that template or that row is [`Placed::Standing`] and nothing is inserted; one of
/// theirs in the trash is [`Error::Trashed`], one of theirs anything else [`Error::Elsewhere`], and one another member
/// made [`Error::Taken`]. Every other `top` draws `root` afresh.
/// Nothing commits here: the caller's commit or rollback makes all rows stand or leaves none.
pub async fn place_copies(
    conn: &mut PgConnection,
    by: UserId,
    original: PageId,
    root: PageId,
    top: TopAt,
    below: &[CopyBelow],
    rows_max: usize,
) -> erris::Result<Placed> {
    ensure_parents_placed(root, below)?;
    lock_tree(conn).await?;
    let drawn = match top {
        TopAt::RowTemplate { database } => Some(Drawn { parent: None, template_of: Some(database) }),
        TopAt::Row { database, .. } => Some(Drawn { parent: Some(database), template_of: None }),
        TopAt::Beside | TopAt::Template | TopAt::FromTemplate { .. } => None,
    };
    if let Some(drawn) = drawn {
        let held = held_as(conn, by, root, drawn).await?;
        if held == Some(Placed::Standing) {
            return Ok(Placed::Standing);
        }
    }
    ensure_standing(conn, original).await?;
    let (parent, position, template, template_of) = match top {
        TopAt::Beside => {
            let parent = parent_of(conn, original).await?;
            let position = position_for(conn, parent, Some(original), root).await?;
            let (template, template_of) = template_marks(conn, original).await?;
            (parent, position, template, template_of)
        }
        TopAt::Template => {
            let position = last_position_after(conn, None).await?;
            (None, position, true, None)
        }
        TopAt::FromTemplate { parent, after } => {
            let marks = template_marks(conn, original).await?;
            if marks != (true, None) {
                return Err(Error::NotFound(original).into());
            }
            if let Some(parent_id) = parent {
                ensure_standing(conn, parent_id).await?;
            }
            let position = position_for(conn, parent, after, root).await?;
            (parent, position, false, None)
        }
        TopAt::RowTemplate { database } => {
            ensure_database(conn, database).await?;
            let parent = parent_of(conn, original).await?;
            if parent != Some(database) {
                return Err(Error::NotFound(original).into());
            }
            let position = last_position_after(conn, None).await?;
            (None, position, true, Some(database))
        }
        TopAt::Row { database, after } => {
            ensure_database(conn, database).await?;
            let marks = template_marks(conn, original).await?;
            if marks != (true, Some(database)) {
                return Err(Error::NotFound(original).into());
            }
            let position = position_for(conn, Some(database), after, root).await?;
            (Some(database), position, false, None)
        }
    };
    databases::ensure_room(conn, parent, 1, rows_max).await?;
    let database = is_database(conn, original).await?;
    insert_copy(conn, by, root, parent, &position, Mark { template, template_of, database }).await?;
    insert_below(conn, by, None, below).await?;
    databases::number_rows(conn, parent, &[root]).await?;
    number_copies(conn, database.then_some(root), below).await?;
    Ok(Placed::Made)
}

/// As the first operation in the caller's transaction, locks the tree and refuses unless `page` stands, then inserts
/// `below` in order: a copy whose parent is `page` stands after the pages already under it, the trashed counted, in the
/// order `below` lists them; a row template stands last at the top level, naming its database's copy; every other keeps
/// its original's key under its own copied parent. Every row is untitled, created by `by` and, but for a row template,
/// no template, and keeps its original's mark of a database. `page` itself is never a database: nothing is written
/// into one. A copy whose parent is not `page` or a copy placed before it is refused, before anything is inserted.
/// Nothing commits here.
pub async fn place_below(conn: &mut PgConnection, by: UserId, page: PageId, below: &[CopyBelow]) -> erris::Result<()> {
    ensure_parents_placed(page, below)?;
    lock_tree(conn).await?;
    ensure_standing(conn, page).await?;
    insert_below(conn, by, Some(page), below).await?;
    number_copies(conn, None, below).await
}

/// Inserts the copies `below` in order, as [`place_copies`] and [`place_below`] say: under `appended`, when it is
/// given, a copy whose parent it is stands after the pages already there.
async fn insert_below(
    conn: &mut PgConnection,
    by: UserId,
    appended: Option<PageId>,
    below: &[CopyBelow],
) -> erris::Result<()> {
    let mut last_under: Option<String> = None;
    let mut last_top: Option<String> = None;
    for copy in below {
        if copy.template_of {
            let position = match last_top.as_deref() {
                Some(last) => key_between(Some(last), None)?,
                None => last_position_after(conn, None).await?,
            };
            let mark = Mark { template: true, template_of: Some(copy.parent), database: copy.database };
            insert_copy(conn, by, copy.id, None, &position, mark).await?;
            last_top = Some(position);
            continue;
        }
        let mark = Mark { template: false, template_of: None, database: copy.database };
        let Some(page) = appended.filter(|page| *page == copy.parent) else {
            insert_copy(conn, by, copy.id, Some(copy.parent), &copy.position, mark).await?;
            continue;
        };
        let position = match last_under.as_deref() {
            Some(last) => key_between(Some(last), None)?,
            None => last_position_after(conn, Some(page)).await?,
        };
        insert_copy(conn, by, copy.id, Some(page), &position, mark).await?;
        last_under = Some(position);
    }
    Ok(())
}

/// Where a page drawn under an id its caller chose is to stand: under `parent`, or as a row template of `template_of`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Drawn {
    parent: Option<PageId>,
    template_of: Option<PageId>,
}

/// What the id `id`, drawn by `by`, already holds, read under the tree lock: `None` when it is free; a page of `by`'s
/// standing where `drawn` says is [`Placed::Standing`]; one of theirs in the trash is [`Error::Trashed`], one of
/// theirs anything else [`Error::Elsewhere`], one another member made [`Error::Taken`].
async fn held_as(conn: &mut PgConnection, by: UserId, id: PageId, drawn: Drawn) -> erris::Result<Option<Placed>> {
    let held: Option<(uuid::Uuid, Option<uuid::Uuid>, Option<uuid::Uuid>)> =
        sqlx::query_as("SELECT created_by, parent_id, template_of FROM pages WHERE id = $1")
            .bind(id.0)
            .fetch_optional(&mut *conn)
            .await?;
    let Some((maker, parent, template_of)) = held else {
        return Ok(None);
    };
    if maker != by.0 {
        return Err(Error::Taken(id).into());
    }
    let there = parent.map(PageId) == drawn.parent && template_of.map(PageId) == drawn.template_of;
    if !there {
        return Err(Error::Elsewhere(id).into());
    }
    let standing = standing_on(conn, id).await?;
    match standing {
        Standing::Open => Ok(Some(Placed::Standing)),
        Standing::Trashed => Err(Error::Trashed(id).into()),
        Standing::Missing => Err(erris::report!("page {id}: the row just read does not answer to its id")),
    }
}

/// Refuses unless `database` stands and is a database: no page is [`Error::NotFound`], one in the trash
/// [`Error::Trashed`], any other [`Error::NotADatabase`].
async fn ensure_database(conn: &mut PgConnection, database: PageId) -> erris::Result<()> {
    ensure_standing(conn, database).await?;
    let marked = is_database(conn, database).await?;
    if !marked {
        return Err(Error::NotADatabase(database).into());
    }
    Ok(())
}

/// Numbers the rows of every database among the copies (D-058): `root`, when it is one, and each copy of `below` that
/// is one. A copied database's rows are numbered anew from 1, in the order `below` lists them, which is their
/// originals' order; its row templates are no rows and take none.
async fn number_copies(conn: &mut PgConnection, root: Option<PageId>, below: &[CopyBelow]) -> erris::Result<()> {
    let marked: HashSet<PageId> =
        root.into_iter().chain(below.iter().filter(|copy| copy.database).map(|copy| copy.id)).collect();
    let mut rows: Vec<(PageId, Vec<PageId>)> = Vec::new();
    for copy in below.iter().filter(|copy| !copy.template_of && marked.contains(&copy.parent)) {
        let held = rows.iter_mut().find(|(database, _)| *database == copy.parent);
        match held {
            Some((_, ids)) => ids.push(copy.id),
            None => rows.push((copy.parent, vec![copy.id])),
        }
    }
    for (database, ids) in rows {
        databases::number_rows(conn, Some(database), &ids).await?;
    }
    Ok(())
}

/// Refuses, naming it, a copy of `below` whose parent is neither `root` nor a copy listed before it.
fn ensure_parents_placed(root: PageId, below: &[CopyBelow]) -> erris::Result<()> {
    let mut placed: HashSet<PageId> = HashSet::from([root]);
    for copy in below {
        if !placed.contains(&copy.parent) {
            let (id, parent) = (copy.id, copy.parent);
            return Err(erris::report!("copy {id} names {parent} as its parent, which is no copy placed before it"));
        }
        placed.insert(copy.id);
    }
    Ok(())
}

/// Whether the page `id` carries the template's mark, and the database it is a row template of (D-060); a page the
/// table never saw carries neither.
async fn template_marks(conn: &mut PgConnection, id: PageId) -> erris::Result<(bool, Option<PageId>)> {
    let marks: Option<(bool, Option<uuid::Uuid>)> =
        sqlx::query_as("SELECT template, template_of FROM pages WHERE id = $1")
            .bind(id.0)
            .fetch_optional(&mut *conn)
            .await?;
    Ok(marks.map_or((false, None), |(template, of)| (template, of.map(PageId))))
}

/// Whether the page `id` carries the mark of a database; a page the table never saw carries none.
async fn is_database(conn: &mut PgConnection, id: PageId) -> erris::Result<bool> {
    let database: Option<bool> =
        sqlx::query_scalar("SELECT database FROM pages WHERE id = $1").bind(id.0).fetch_optional(&mut *conn).await?;
    Ok(database.unwrap_or(false))
}

/// The marks a copy's row carries.
#[derive(Debug, Clone, Copy)]
struct Mark {
    template: bool,
    /// The database it is a row template of (D-060).
    template_of: Option<PageId>,
    database: bool,
}

/// A key after the last child of `parent` (none: the top level), the trashed counted, for they keep their seats; the
/// first key when the row is empty.
async fn last_position_after(conn: &mut PgConnection, parent: Option<PageId>) -> erris::Result<String> {
    let last: Option<String> = sqlx::query_scalar(
        "SELECT position FROM pages
         WHERE (($1::uuid IS NULL AND parent_id IS NULL) OR parent_id = $1)
         ORDER BY position DESC LIMIT 1",
    )
    .bind(parent.map(|parent_id| parent_id.0))
    .fetch_optional(&mut *conn)
    .await?;
    key_between(last.as_deref(), None)
}

async fn insert_copy(
    conn: &mut PgConnection,
    by: UserId,
    id: PageId,
    parent: Option<PageId>,
    position: &str,
    mark: Mark,
) -> erris::Result<()> {
    sqlx::query(
        "INSERT INTO pages (id, parent_id, position, title, created_by, template, template_of, database)
         VALUES ($1, $2, $3, '', $4, $5, $6, $7)",
    )
    .bind(id.0)
    .bind(parent.map(|parent_id| parent_id.0))
    .bind(position)
    .bind(by.0)
    .bind(mark.template)
    .bind(mark.template_of.map(|database| database.0))
    .bind(mark.database)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// As the first operation in the caller's transaction, locks the tree and inserts the empty template `id`, created by
/// `by`, untitled, last among the pages of the top level, the trashed counted. Nothing commits here.
pub async fn place_template(conn: &mut PgConnection, by: UserId, id: PageId) -> erris::Result<()> {
    lock_tree(conn).await?;
    let position = last_position_after(conn, None).await?;
    insert_copy(conn, by, id, None, &position, Mark { template: true, template_of: None, database: false }).await
}

/// As the first operation in the caller's transaction, locks the tree and inserts the empty row template `id` of
/// `database` (D-060), created by `by`, untitled, last among the pages of the top level, the trashed counted.
/// `database` must stand and be a database. `id` is drawn by the caller, read as [`place_copies`] reads a drawn id: a
/// template of `by`'s already standing under it for this database is [`Placed::Standing`], and nothing is inserted.
/// Nothing commits here.
pub async fn place_row_template(
    conn: &mut PgConnection,
    by: UserId,
    id: PageId,
    database: PageId,
) -> erris::Result<Placed> {
    lock_tree(conn).await?;
    let held = held_as(conn, by, id, Drawn { parent: None, template_of: Some(database) }).await?;
    if held == Some(Placed::Standing) {
        return Ok(Placed::Standing);
    }
    ensure_database(conn, database).await?;
    let position = last_position_after(conn, None).await?;
    let mark = Mark { template: true, template_of: Some(database), database: false };
    insert_copy(conn, by, id, None, &position, mark).await?;
    Ok(Placed::Made)
}

/// Sends the copies `ids` to the trash, marked by `by`, in one transaction under the tree lock: copies made for a
/// write into a page that was then refused. One already in the trash keeps its mark; one the table never saw is passed
/// over. Nothing is deleted.
pub async fn trash_copies(pool: &PgPool, by: UserId, ids: &[PageId]) -> erris::Result<()> {
    let uuids: Vec<uuid::Uuid> = ids.iter().map(|id| id.0).collect();
    let mut tx = pool.begin().await?;
    lock_tree(&mut tx).await?;
    sqlx::query(
        "UPDATE pages SET trashed_at = clock_timestamp(), trashed_by = $2 WHERE id = ANY($1) AND trashed_at IS NULL",
    )
    .bind(uuids)
    .bind(by.0)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(())
}
