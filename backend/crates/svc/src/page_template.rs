//! Templates: ordinary pages that carry a mark, standing outside the tree. A template is made by copying a page (or
//! empty), a page is made from one by copying it back into the tree, and a template is written into an empty page as
//! one edit through the page's room — every copy as *Duplicate* makes one (D-030), but unlocked, since a lock guards a
//! finished page (D-039) and these copies are made to be written in.
//!
//! Writing a template into a page copies the pages under the template under the page first, in one transaction, then
//! asks the page's room to write the template's own content; the room reads again whether the page is still empty and
//! unlocked. When the room refuses, the copies just made go to the trash: never deleted, never left standing. When it
//! cannot tell whether the edit was stored, they stay, since they may be what the stored edit's sub-page blocks open.

use crate::page_copy::{COPY_LIMITS, CopyAs, Made, prepare, store_first_edits};
use erris::prelude::*;
use model::id::{PageId, UserId};
use model::journal::{EditMeta, Journal};
use pages::copy::TopAt;
use sqlx::PgPool;

/// Why a template was not written into a page.
#[derive(Debug, thiserror::Error)]
pub(crate) enum TemplateRefused {
    /// The page holds more than one empty paragraph.
    #[error(
        "page {0} holds content: a template is written only into a page that holds nothing but one empty paragraph"
    )]
    NotEmpty(PageId),
    /// The page is locked (D-039).
    #[error("page {0} is locked; unlock it first")]
    Locked(PageId),
}

/// A new template created by `by`, last among the pages of the top level: a copy of `from` with the pages under it,
/// unlocked, titled `title` when one is given; with no `from`, an empty one, titled `title` when one is given.
pub(crate) async fn create_template<J: Journal>(
    pool: &PgPool,
    journal: &J,
    by: UserId,
    from: Option<PageId>,
    title: Option<&str>,
) -> erris::Result<PageId> {
    if let Some(original) = from {
        let copy = CopyAs { title, top: TopAt::Template, keep_lock: false };
        return crate::page_copy::copy_page(pool, journal, by, original, copy).await;
    }
    // An empty template: its row, and its title when one is given, as one first edit in the same transaction.
    let id = PageId::generate();
    let title = title.map(crate::pages::one_line).unwrap_or_default();
    let filled = collab::Filled { title, ..collab::Filled::default() };
    let built = tokio::task::spawn_blocking(move || collab::filled_update(&filled).map(|edit| (filled, edit)))
        .await
        .wrap_report(format_args!("template {id}: the building of its title did not finish"))?;
    let (filled, edit) = built?;
    let mut tx = pool.begin().await?;
    pages::copy::place_template(&mut tx, by, id).await?;
    if let Some(edit) = edit {
        let title = model::title::title_copy(&filled.title);
        let meta = EditMeta {
            title: Some(&title),
            icon: Some(None),
            values: None,
            restored_from: None,
            forwards: &[],
            comment: None,
        };
        journal::append_in(&mut tx, id, by, &edit.update, meta).await?;
    }
    tx.commit().await?;
    Ok(id)
}

/// A new ordinary page created by `by` from the template `template`, under `parent` after the sibling `after`: a copy
/// of the template with the pages under it, unlocked, titled as the template. An id naming no template is
/// [`pages::Error::NotFound`], read first and again under the tree's lock.
pub(crate) async fn create_from_template<J: Journal>(
    pool: &PgPool,
    journal: &J,
    by: UserId,
    template: PageId,
    parent: Option<PageId>,
    after: Option<PageId>,
) -> erris::Result<PageId> {
    ensure_template(pool, template).await?;
    let copy = CopyAs { title: None, top: TopAt::FromTemplate { parent, after }, keep_lock: false };
    crate::page_copy::copy_page(pool, journal, by, template, copy).await
}

/// Writes the template `template` into the page `page`, by `by`: the pages under the template copied under the page,
/// then the template's own content written through the page's room. See the module's comment for the order and for
/// what a refusal leaves.
pub(crate) async fn fill_from_template(
    pool: &PgPool,
    rooms: &collab::Rooms<journal::PgJournal<s3store::S3Store>>,
    by: UserId,
    page: PageId,
    template: PageId,
) -> erris::Result<()> {
    // 1. The checks: the page stands, the template is one and stands, and the page as stored takes a template.
    let standing = pages::standing(pool, page).await?;
    match standing {
        pages::Standing::Open => {}
        pages::Standing::Missing => return Err(pages::Error::NotFound(page).into()),
        pages::Standing::Trashed => return Err(pages::Error::Trashed(page).into()),
    }
    ensure_template(pool, template).await?;
    // A database's page shows no blocks (D-052): nothing is written into one, and a database's template brings
    // properties and rows no ordinary page can hold.
    let databases = pages::databases::databases_among(pool, &[page, template]).await?;
    let database = [page, template].into_iter().find(|id| databases.contains(id));
    if let Some(database) = database {
        return Err(pages::Error::IsDatabase(database).into());
    }
    let journal = rooms.journal();
    let updates = journal.load(page).await?;
    let read = tokio::task::spawn_blocking(move || {
        let state = collab::state_at(page, &updates)?;
        collab::template_fits(&state)
    })
    .await
    .wrap_report(format_args!("page {page}: the reading of its document did not finish"))?;
    let fits = read?;
    match fits {
        collab::TemplateFits::Empty => {}
        collab::TemplateFits::NotEmpty => return Err(TemplateRefused::NotEmpty(page).into()),
        collab::TemplateFits::Locked => return Err(TemplateRefused::Locked(page).into()),
    }

    // 2. The copies: the template's own as this page, the pages under it under fresh ids, every link among them
    // re-pointed; those below stand under the page, with their first edits, in one transaction.
    let prepared = prepare(pool, journal.as_ref(), template, page, None, false, COPY_LIMITS).await?;
    let mut content: Option<Vec<u8>> = None;
    let mut below_copies: Vec<Made> = Vec::with_capacity(prepared.copies.len());
    for made in prepared.copies {
        if made.id == page {
            content = made.copied.update;
        } else {
            below_copies.push(made);
        }
    }
    let made: Vec<PageId> = prepared.below.iter().filter(|copy| copy.parent == page).map(|copy| copy.id).collect();
    if !prepared.below.is_empty() {
        let mut tx = pool.begin().await?;
        pages::copy::place_below(&mut tx, by, page, &prepared.below).await?;
        store_first_edits(&mut tx, by, &below_copies).await?;
        tx.commit().await?;
    }

    // 3. The template's own content, through the page's room, which reads again whether the page takes it.
    let Some(content) = content else {
        return Ok(());
    };
    let filled = rooms.fill_template(page, by, content).await?;
    let refused = match filled {
        collab::TemplateFilled::Written | collab::TemplateFilled::Unchanged => return Ok(()),
        collab::TemplateFilled::NotEmpty => TemplateRefused::NotEmpty(page),
        collab::TemplateFilled::Locked => TemplateRefused::Locked(page),
    };
    // Refused, nothing written into the page: the copies made for it go to the trash.
    pages::copy::trash_copies(pool, by, &made).await?;
    Err(refused.into())
}

/// Refuses unless `id` names a template: no page, or an ordinary one, is [`pages::Error::NotFound`].
async fn ensure_template(pool: &PgPool, id: PageId) -> erris::Result<()> {
    let page = pages::get(pool, id).await?;
    if !page.template {
        return Err(pages::Error::NotFound(id).into());
    }
    Ok(())
}
