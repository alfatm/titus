//! Each member's Recent pages (D-015): the pages they opened, kept on the server so every device shows the
//! same list. [`note_opened`] is called by the co-editing handshake — the connection that says the member
//! opened the page — and [`list`] by the API. A page in the trash, or hidden under a trashed ancestor, is
//! left out of the list, never deleted from it: a restore brings it back at its place.

use erris::prelude::*;
use model::id::{PageId, UserId};
use sqlx::{PgPool, Row as _};

/// A page the member opened, and when they last did.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Opened {
    pub page: crate::Page,
    /// When the member last opened it, in milliseconds since the Unix epoch.
    pub opened_at_ms: i64,
}

/// Note that `member` opened `page` now: the page goes to the front of their list, one row per member and page.
pub async fn note_opened(pool: &PgPool, member: UserId, page: PageId) -> erris::Result<()> {
    sqlx::query(
        "INSERT INTO recent_pages (user_id, page_id, opened_at) VALUES ($1, $2, clock_timestamp())
         ON CONFLICT (user_id, page_id) DO UPDATE SET opened_at = EXCLUDED.opened_at",
    )
    .bind(member.0)
    .bind(page.0)
    .execute(pool)
    .await?;
    Ok(())
}

/// The pages `member` opened, the latest open first (ties by page id), at most `limit`. A page in the trash, or
/// hidden under a trashed ancestor, is left out; its row stays, so a restore brings it back at its place.
/// The limit is the caller's to check; `list` passes it through.
pub async fn list(pool: &PgPool, member: UserId, limit: i64) -> erris::Result<Vec<Opened>> {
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
                coalesce(sp.edited_by, p.created_by) AS edited_by, e.name AS edited_by_name,
                (floor(extract(epoch FROM r.opened_at) * 1000))::bigint AS opened_at_ms
         FROM recent_pages r
         JOIN visible v ON v.id = r.page_id
         JOIN pages p ON p.id = r.page_id
         LEFT JOIN search_pages sp ON sp.page_id = p.id
         JOIN users c ON c.id = p.created_by
         JOIN users e ON e.id = coalesce(sp.edited_by, p.created_by)
         WHERE r.user_id = $1
         ORDER BY r.opened_at DESC, r.page_id
         LIMIT $2",
    )
    .bind(member.0)
    .bind(limit)
    .fetch_all(pool)
    .await?;
    Ok(rows.iter().map(|row| Opened { page: super::page_of(row), opened_at_ms: row.get("opened_at_ms") }).collect())
}
