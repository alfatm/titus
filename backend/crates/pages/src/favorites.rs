//! Each member's Favorites (D-015): the pages they marked, in the member's own order, kept on the server so
//! every device shows the same list. [`list`] is read by the API; [`set`] marks and unmarks, [`set_place`]
//! reorders by moving one row. A page in the trash, or hidden under a trashed ancestor, is left out of the
//! list, never deleted from it: the row and its seat stay, and a restore brings the page back where it stood.
//! A page purged for good by the maintainer's tool takes its rows with it (`ON DELETE CASCADE`).

use erris::prelude::*;
use model::id::{PageId, UserId};
use sqlx::{PgConnection, PgPool, Row as _};

/// The advisory-lock key of the Favorites writes: `$1` of `pg_advisory_xact_lock($1, hashtext($2::text))`,
/// `$2` the member's id hashed to the second key — so one member's writes serialize against each other and
/// two members' writes proceed in parallel. Named so a `pg_locks` read shows exactly who holds a member's
/// list.
const FAVORITES_LOCK_KEY: i32 = 0x66_61_76_6f; // ASCII `favo`, a value no other advisory key here uses.

/// The transaction-scoped advisory lock over the member's own list: one member's mark and reorder never draw
/// one key against another of the same member's writes; the unique index on `(user_id, position)` is the
/// backstop. The isolation is set to READ COMMITTED here, as [`super::lock_tree`] explains: each statement
/// after the lock must see what the transaction that held it before committed. No tree lock is taken: a page
/// trashed while it is being marked only ends up a hidden row, which [`list`] already leaves out.
async fn lock_member(conn: &mut PgConnection, member: UserId) -> erris::Result<()> {
    sqlx::query("SET TRANSACTION ISOLATION LEVEL READ COMMITTED").execute(&mut *conn).await?;
    sqlx::query("SELECT pg_advisory_xact_lock($1, hashtext($2::text))")
        .bind(FAVORITES_LOCK_KEY)
        .bind(member.0)
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// The pages `member` marked, in their order (ties by page id), the trashed and the hidden left out. A left-out
/// page keeps its row and its seat, so a restore brings it back where it stood.
pub async fn list(pool: &PgPool, member: UserId) -> erris::Result<Vec<crate::Page>> {
    let rows = sqlx::query(
        "WITH RECURSIVE visible AS (
             SELECT id FROM pages WHERE parent_id IS NULL AND trashed_at IS NULL AND NOT template
             UNION ALL
             SELECT p.id FROM pages p JOIN visible v ON p.parent_id = v.id WHERE p.trashed_at IS NULL
         )
         SELECT p.id, p.parent_id, p.position, p.title, p.icon, p.template, p.template_of, p.database, p.created_by,
                c.name AS created_by_name,
                (floor(extract(epoch FROM p.created_at) * 1000))::bigint AS created_at_ms,
                (floor(extract(epoch FROM coalesce(sp.edited_at, p.created_at)) * 1000))::bigint AS edited_at_ms,
                coalesce(sp.edited_by, p.created_by) AS edited_by, e.name AS edited_by_name
         FROM favorite_pages f
         JOIN visible v ON v.id = f.page_id
         JOIN pages p ON p.id = f.page_id
         LEFT JOIN search_pages sp ON sp.page_id = p.id
         JOIN users c ON c.id = p.created_by
         JOIN users e ON e.id = coalesce(sp.edited_by, p.created_by)
         WHERE f.user_id = $1
         ORDER BY f.position, f.page_id",
    )
    .bind(member.0)
    .fetch_all(pool)
    .await?;
    Ok(rows.iter().map(super::page_of).collect())
}

/// Mark (`on`) or unmark `page` for `member`. Marking refuses [`crate::Error::NotFound`] for a page the table
/// never saw and [`crate::Error::Trashed`] for one the trash holds; marking a favourite again changes nothing —
/// the row keeps its seat. A new mark takes a key after the member's greatest position, the trashed rows
/// counted, for they keep their seats. Unmarking answers [`crate::Error::NotFound`] only for a page the table
/// never saw; any existing page, trashed or not, favourite or not, answers `Ok` with its row, if any, deleted.
pub async fn set(pool: &PgPool, member: UserId, page: PageId, on: bool) -> erris::Result<()> {
    let mut tx = pool.begin().await?;
    lock_member(&mut tx, member).await?;
    if on {
        super::ensure_standing(&mut tx, page).await?;
    } else {
        let found =
            sqlx::query("SELECT true AS found FROM pages WHERE id = $1").bind(page.0).fetch_optional(&mut *tx).await?;
        if found.is_none() {
            return Err(crate::Error::NotFound(page).into());
        }
    }
    if on {
        // The end of the member's list: a key after the greatest position they hold, trashed rows counted,
        // so a restored favourite does not leap over the list's end. `DO NOTHING` keeps a re-mark's row —
        // and its seat — untouched.
        let row = sqlx::query("SELECT position FROM favorite_pages WHERE user_id = $1 ORDER BY position DESC LIMIT 1")
            .bind(member.0)
            .fetch_optional(&mut *tx)
            .await?;
        let greatest: Option<String> = row.map(|row| row.get("position"));
        let position = super::key_between(greatest.as_deref(), None)?;
        sqlx::query(
            "INSERT INTO favorite_pages (user_id, page_id, position) VALUES ($1, $2, $3)
             ON CONFLICT (user_id, page_id) DO NOTHING",
        )
        .bind(member.0)
        .bind(page.0)
        .bind(&position)
        .execute(&mut *tx)
        .await?;
    } else {
        sqlx::query("DELETE FROM favorite_pages WHERE user_id = $1 AND page_id = $2")
            .bind(member.0)
            .bind(page.0)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(())
}

/// Move `member`'s favourite `page` to stand after their favourite `after`, or first when `after` is none.
/// The page must be among the member's rows and the named favourite too — both refusals are
/// [`crate::Error::NotFound`], for no other member's rows are readable here. Standing after itself changes
/// nothing. The new key is drawn between `after`'s position and the next position among the member's other
/// rows — the moved page's own row is no neighbour to itself, and trashed rows count as seats — or before the
/// member's first other position when `after` is none.
pub async fn set_place(pool: &PgPool, member: UserId, page: PageId, after: Option<PageId>) -> erris::Result<()> {
    let mut tx = pool.begin().await?;
    lock_member(&mut tx, member).await?;
    let own = sqlx::query("SELECT position FROM favorite_pages WHERE user_id = $1 AND page_id = $2")
        .bind(member.0)
        .bind(page.0)
        .fetch_optional(&mut *tx)
        .await?;
    if own.is_none() {
        return Err(crate::Error::NotFound(page).into());
    }
    if after == Some(page) {
        // Asked to stand after itself, where it already stands: the row does not change.
        tx.commit().await?;
        return Ok(());
    }
    let (before, next) = match after {
        Some(after_id) => {
            let row = sqlx::query("SELECT position FROM favorite_pages WHERE user_id = $1 AND page_id = $2")
                .bind(member.0)
                .bind(after_id.0)
                .fetch_optional(&mut *tx)
                .await?;
            let Some(row) = row else {
                return Err(crate::Error::NotFound(after_id).into());
            };
            let before: String = row.get("position");
            let next = sqlx::query(
                "SELECT position FROM favorite_pages
                 WHERE user_id = $1 AND page_id <> $2 AND position > $3
                 ORDER BY position LIMIT 1",
            )
            .bind(member.0)
            .bind(page.0)
            .bind(&before)
            .fetch_optional(&mut *tx)
            .await?;
            let next: Option<String> = next.map(|row| row.get("position"));
            (Some(before), next)
        }
        None => {
            let first = sqlx::query(
                "SELECT position FROM favorite_pages
                 WHERE user_id = $1 AND page_id <> $2
                 ORDER BY position LIMIT 1",
            )
            .bind(member.0)
            .bind(page.0)
            .fetch_optional(&mut *tx)
            .await?;
            let first: Option<String> = first.map(|row| row.get("position"));
            (None, first)
        }
    };
    let position = super::key_between(before.as_deref(), next.as_deref())?;
    sqlx::query("UPDATE favorite_pages SET position = $3 WHERE user_id = $1 AND page_id = $2")
        .bind(member.0)
        .bind(page.0)
        .bind(&position)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(())
}
