//! Templates in the tree against PostgreSQL: which lists leave a template and the pages under it out, how the mark goes
//! with a move, comes back with a restore, and where the copies of a template stand. Every test takes a database of its
//! own from `testkit` and carries `#[ignore = "database"]`; they run under `just test-db -p pages templates`.

use crate::copy::{CopyBelow, TopAt, place_below, place_copies, place_template, trash_copies};
use crate::{self as pages, Error, favorites, inbox, recent};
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

/// An empty template made by `by`, committed.
async fn template(pool: &PgPool, by: UserId) -> erris::Result<PageId> {
    let id = PageId::generate();
    let mut tx = pool.begin().await?;
    place_template(&mut tx, by, id).await?;
    tx.commit().await?;
    Ok(id)
}

/// The ids of `pages`, in their order.
fn ids(pages: &[pages::Page]) -> Vec<PageId> {
    pages.iter().map(|page| page.id).collect()
}

/// A plain page, a template, and a page under the template, by `by`.
async fn three(pool: &PgPool, by: UserId) -> erris::Result<(PageId, PageId, PageId)> {
    let plain = pages::create(pool, by, None, None).await?.id;
    let kept = template(pool, by).await?;
    let under = pages::create(pool, by, Some(kept), None).await?.id;
    Ok((plain, kept, under))
}

/// The index's row of block `b` of `page`, naming `member` and reminding them tomorrow.
async fn indexed(pool: &PgPool, page: PageId, member: UserId) -> erris::Result<()> {
    sqlx::query("INSERT INTO search_pages (page_id, indexed_seq) VALUES ($1, 1)").bind(page.0).execute(pool).await?;
    sqlx::query("INSERT INTO search_blocks (page_id, block_id, pos, body) VALUES ($1, 'b', 'a0', 'hello')")
        .bind(page.0)
        .execute(pool)
        .await?;
    sqlx::query("INSERT INTO block_people (page_id, block_id, member_id) VALUES ($1, 'b', $2)")
        .bind(page.0)
        .bind(member.0)
        .execute(pool)
        .await?;
    sqlx::query(
        "INSERT INTO block_reminders (page_id, block_id, member_id, at, date, pending)
         VALUES ($1, 'b', $2, now() + interval '1 day', '2027-01-01', true)",
    )
    .bind(page.0)
    .bind(member.0)
    .execute(pool)
    .await?;
    Ok(())
}

// Mutation caught: `AND NOT template` taken off the tree's walk; the templates' walk starting at every top-level page,
// or stopping at the templates themselves; the mark not read into the page.
#[tokio::test]
#[ignore = "database"]
async fn the_tree_leaves_templates_out_and_the_templates_list_holds_them() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let by = member(pool, "author").await?;
    let (plain, kept, under) = three(pool, by).await?;
    be::eq!(ids(&pages::tree(pool).await?), vec![plain], "the tree holds the ordinary page alone")?;
    let listed = pages::templates(pool).await?;
    be::eq!(ids(&listed), vec![kept, under], "the template, then the page under it")?;
    let marks: Vec<bool> = listed.iter().map(|page| page.template).collect();
    be::eq!(marks, vec![true, false], "the template carries the mark, the page under it does not")?;
    Ok(())
}

// Mutation caught: `AND NOT template` taken off the walk of Recent or of the favourites.
#[tokio::test]
#[ignore = "database"]
async fn recent_and_favourites_leave_templates_out() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let by = member(pool, "author").await?;
    let (plain, kept, under) = three(pool, by).await?;
    for page in [plain, kept, under] {
        recent::note_opened(pool, by, page).await?;
        favorites::set(pool, by, page, true).await?;
    }
    let opened: Vec<PageId> = recent::list(pool, by, 50).await?.iter().map(|one| one.page.id).collect();
    be::eq!(opened, vec![plain], "Recent holds the ordinary page alone")?;
    be::eq!(ids(&favorites::list(pool, by).await?), vec![plain], "the favourites hold the ordinary page alone")?;
    Ok(())
}

// Mutation caught: `AND NOT template` taken off the Inbox's walk or off the walk of the reminders to come.
#[tokio::test]
#[ignore = "database"]
async fn the_inbox_and_the_reminders_to_come_leave_templates_out() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let by = member(pool, "author").await?;
    let told = member(pool, "told").await?;
    let (plain, kept, under) = three(pool, by).await?;
    for page in [plain, kept, under] {
        indexed(pool, page, told).await?;
        inbox::tell_on_block(pool, by, page, "b", told).await?;
    }
    let listed = inbox::list(pool, told).await?;
    let pages: Vec<PageId> = listed.entries.iter().map(|entry| entry.page).collect();
    be::eq!(pages, vec![plain], "the entry on the ordinary page alone")?;
    be::eq!(listed.unread, 1, "counted alike")?;
    let coming: Vec<PageId> = inbox::upcoming(pool, told).await?.iter().map(|one| one.page).collect();
    be::eq!(coming, vec![plain], "the reminder on the ordinary page alone")?;
    Ok(())
}

// Mutation caught: a move under a page keeping the mark (the database refuses it), a move within the top level dropping
// it, or an ordinary page moved to the top level taking it.
#[tokio::test]
#[ignore = "database"]
async fn a_move_under_a_page_takes_the_mark_off() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let by = member(pool, "author").await?;
    let (plain, kept, under) = three(pool, by).await?;
    let second = template(pool, by).await?;
    pages::move_to(pool, second, None, Some(plain)).await?;
    be::sure!(pages::get(pool, second).await?.template, "moved within the top level, it stays a template")?;
    pages::move_to(pool, under, None, None).await?;
    be::sure!(!pages::get(pool, under).await?.template, "an ordinary page at the top level stays ordinary")?;
    pages::move_to(pool, kept, Some(plain), None).await?;
    let moved = pages::get(pool, kept).await?;
    be::sure!(!moved.template, "under a page, the template is an ordinary page")?;
    be::eq!(ids(&pages::tree(pool).await?), vec![under, plain, kept], "and stands in the tree")?;
    Ok(())
}

// Mutation caught: the trash leaving a template out or losing its mark; a restore bringing it back as an ordinary page.
#[tokio::test]
#[ignore = "database"]
async fn a_template_goes_to_the_trash_and_comes_back_a_template() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let by = member(pool, "author").await?;
    let (_plain, kept, under) = three(pool, by).await?;
    pages::trash(pool, kept, by).await?;
    let trashed = pages::trashed(pool).await?;
    let marks: Vec<(PageId, bool)> = trashed.iter().map(|entry| (entry.page.id, entry.page.template)).collect();
    be::eq!(marks, vec![(kept, true)], "the trash lists it as a template")?;
    be::empty!(pages::templates(pool).await?, "the templates list holds nothing in the trash")?;
    pages::restore(pool, kept).await?;
    let back = pages::get(pool, kept).await?;
    be::sure!(back.template && back.parent_id.is_none(), "back as a template, at no parent")?;
    be::eq!(ids(&pages::templates(pool).await?), vec![kept, under], "with the page under it")?;
    Ok(())
}

// Mutation caught: a template's copy standing first, or unmarked; a duplicate of a template losing the mark; a copy
// out of a page that is no template made as if it were one; a copy out placed outside the place asked.
#[tokio::test]
#[ignore = "database"]
async fn the_copies_of_a_template_stand_where_asked() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let by = member(pool, "author").await?;
    let (plain, kept, _under) = three(pool, by).await?;

    let made = PageId::generate();
    let mut tx = pool.begin().await?;
    place_copies(&mut tx, by, plain, made, TopAt::Template, &[], crate::databases::ROWS_MAX).await?;
    tx.commit().await?;
    let copy = pages::get(pool, made).await?;
    let last = pages::get(pool, kept).await?.position;
    be::sure!(copy.template && copy.parent_id.is_none(), "a copy in is a template at no parent")?;
    be::sure!(copy.position > last, "last among the pages of the top level")?;

    let twin = PageId::generate();
    let mut tx = pool.begin().await?;
    place_copies(&mut tx, by, kept, twin, TopAt::Beside, &[], crate::databases::ROWS_MAX).await?;
    tx.commit().await?;
    be::sure!(pages::get(pool, twin).await?.template, "a template's duplicate is a template")?;

    let out = PageId::generate();
    let mut tx = pool.begin().await?;
    let refused = place_copies(
        &mut tx,
        by,
        plain,
        out,
        TopAt::FromTemplate { parent: None, after: None },
        &[],
        crate::databases::ROWS_MAX,
    )
    .await;
    let report = be::err!(refused, "a page that is no template")?;
    be::sure!(
        report.unwrap_ref::<Error>().is_some_and(|error| matches!(error, Error::NotFound(id) if *id == plain)),
        "refused as no page"
    )?;
    drop(tx);
    let mut tx = pool.begin().await?;
    place_copies(
        &mut tx,
        by,
        kept,
        out,
        TopAt::FromTemplate { parent: Some(plain), after: None },
        &[],
        crate::databases::ROWS_MAX,
    )
    .await?;
    tx.commit().await?;
    let page = pages::get(pool, out).await?;
    be::sure!(!page.template && page.parent_id == Some(plain), "a copy out is an ordinary page where asked")?;
    Ok(())
}

// Mutation caught: the copies under a page taking their originals' keys among the page's own children (two siblings on
// one key, refused by the database) or standing before them; a copy deeper down losing its parent; the trash of the
// copies deleting them, or marking pages it was not given.
#[tokio::test]
#[ignore = "database"]
async fn copies_land_after_the_pages_under_a_page_and_go_to_the_trash_whole() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let by = member(pool, "author").await?;
    let page = pages::create(pool, by, None, None).await?;
    let own = pages::create(pool, by, Some(page.id), None).await?;
    let (first, second, deeper) = (PageId::generate(), PageId::generate(), PageId::generate());
    let below = [
        CopyBelow { id: first, parent: page.id, position: own.position.clone(), database: false, template_of: false },
        CopyBelow { id: second, parent: page.id, position: own.position.clone(), database: false, template_of: false },
        CopyBelow { id: deeper, parent: first, position: own.position.clone(), database: false, template_of: false },
    ];
    let mut tx = pool.begin().await?;
    place_below(&mut tx, by, page.id, &below).await?;
    tx.commit().await?;
    let tree = pages::tree(pool).await?;
    let children: Vec<PageId> = tree.iter().filter(|one| one.parent_id == Some(page.id)).map(|one| one.id).collect();
    be::eq!(children, vec![own.id, first, second], "the page's own child first, then the copies in their order")?;
    be::eq!(pages::get(pool, deeper).await?.parent_id, Some(first), "a deeper copy under its own copied parent")?;

    trash_copies(pool, by, &[first, second]).await?;
    be::eq!(ids(&pages::tree(pool).await?), vec![page.id, own.id], "the copies hide, the page's own child stays")?;
    let trashed: Vec<PageId> = pages::trashed(pool).await?.iter().map(|entry| entry.page.id).collect();
    be::eq!(trashed.len(), 2, "both copies wait in the trash")?;
    be::sure!(trashed.contains(&first) && trashed.contains(&second), "the two copies, nothing else")?;
    Ok(())
}
