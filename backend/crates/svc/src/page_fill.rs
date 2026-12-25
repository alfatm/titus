//! A page made with its content (`createFilled`): its row and its first edit in one transaction, as a copy's are
//! (D-030), so no half page ever stands. The page's id is drawn by the caller: pages made together can link to each
//! other before they stand, and a request sent again after a lost answer finds the page it made and makes nothing.
//! No room can hold the page before its row commits, so the transaction is its only writer. A member named in the
//! blocks, or a date's reminder, tells nobody, as in a copy (D-036, D-045).

use erris::prelude::*;
use generated_api::generated::PageBlockInput;
use model::id::{PageId, UserId};
use model::journal::EditMeta;
use pages::filled::Placed;
use sqlx::PgPool;

/// Why a page with its content was refused before anything was written.
#[derive(Debug, thiserror::Error)]
pub(crate) enum FillRefused {
    /// The title holds more than the tree's 500 characters.
    #[error("a title holds at most {} characters", model::title::TITLE_MAX_CHARS)]
    TitleTooLong,
    /// The icon is not one the editor stores.
    #[error("an icon holds at most 64 bytes and no control character")]
    IconInvalid,
    /// More tags than a page wears.
    #[error("a page wears at most {} tags", model::tag::TAGS_PER_PAGE)]
    TooManyTags,
    /// A block the editor could not show, or one naming where it stood before: what is wrong, and where.
    #[error("{0}")]
    BlockInvalid(String),
    /// The first edit passes the limit on one edit from a browser.
    #[error("the page's content passes the limit of {limit} bytes on one edit")]
    TooLarge { limit: usize },
}

/// The page to make, as the wire asked it.
pub(crate) struct Fill<'a> {
    pub(crate) id: PageId,
    pub(crate) parent: Option<PageId>,
    pub(crate) after: Option<PageId>,
    pub(crate) title: &'a str,
    pub(crate) icon: Option<&'a str>,
    pub(crate) tags: &'a [String],
    pub(crate) blocks: &'a [PageBlockInput],
}

/// Makes the page `fill` names, created by `by`, with its content as one first edit by them no larger than
/// `max_edit` bytes; a page of theirs already standing under its id is left as it is. Answers the page's id either
/// way. Everything is checked and the edit built before the transaction opens: a refusal writes nothing.
pub(crate) async fn fill_page(pool: &PgPool, by: UserId, fill: &Fill<'_>, max_edit: usize) -> erris::Result<PageId> {
    let filled = filled_of(fill)?;
    let built = tokio::task::spawn_blocking(move || collab::filled_update(&filled).map(|edit| (filled, edit)))
        .await
        .wrap_report(format_args!("page {}: the building of its first edit did not finish", fill.id))?;
    let (filled, edit) = built?;
    let update = edit.map(|edit| edit.update);
    let past = update.as_ref().is_some_and(|update| update.len() > max_edit);
    if past {
        return Err(FillRefused::TooLarge { limit: max_edit }.into());
    }

    // The row and the first edit in one transaction: any `?` before the commit drops `tx`, which rolls back.
    let mut tx = pool.begin().await?;
    let drawn = pages::filled::Drawn::PAGE;
    let placed = pages::filled::place_drawn(&mut tx, by, fill.id, fill.parent, fill.after, drawn).await?;
    if placed == Placed::Standing {
        return Ok(fill.id);
    }
    if let Some(update) = update.as_deref() {
        let title = model::title::title_copy(&filled.title);
        let icon = filled.icon.as_deref().and_then(model::icon::icon_copy);
        let meta = EditMeta {
            title: Some(&title),
            icon: Some(icon.as_deref()),
            values: None,
            restored_from: None,
            forwards: &[],
            comment: None,
        };
        journal::append_in(&mut tx, fill.id, by, update, meta).await?;
    }
    tx.commit().await?;
    Ok(fill.id)
}

/// The wire's page as the document is to hold it, each part checked as the operation that writes it alone checks
/// it: the title one line, as `setHeader` writes one, at most 500 characters; the icon as the tree keeps it, blank
/// meaning none; the tags cleaned as the page's header cleans them (D-047), a name that cleans to nothing no tag and
/// the first of one key standing, at most fifty; the blocks as `createBlocks` checks them, none naming `from`.
fn filled_of(fill: &Fill<'_>) -> erris::Result<collab::Filled> {
    let title = crate::pages::one_line(fill.title);
    let long = title.chars().count() > model::title::TITLE_MAX_CHARS;
    if long {
        return Err(FillRefused::TitleTooLong.into());
    }
    let icon = match fill.icon {
        None => None,
        Some(raw) => {
            let kept = model::icon::icon_copy(raw);
            let blank = crate::pages::editor_trim(raw).is_empty();
            match (kept, blank) {
                (Some(icon), _) => Some(icon),
                (None, true) => None,
                (None, false) => return Err(FillRefused::IconInvalid.into()),
            }
        }
    };
    let mut tags: Vec<String> = Vec::new();
    let mut keys: Vec<String> = Vec::new();
    for raw in fill.tags {
        let name = model::tag::clean(raw);
        let key = name.to_lowercase();
        let fresh = !key.is_empty() && !keys.contains(&key);
        if fresh {
            keys.push(key);
            tags.push(name);
        }
    }
    if tags.len() > model::tag::TAGS_PER_PAGE {
        return Err(FillRefused::TooManyTags.into());
    }
    let moved = fill.blocks.iter().position(|block| block.from.is_some());
    if let Some(place) = moved {
        let position = place.saturating_add(1);
        let message = format!("block {position}: a new page holds no block moved from elsewhere; `from` is refused");
        return Err(FillRefused::BlockInvalid(message).into());
    }
    let checked = crate::pages::blocks_of(fill.blocks);
    let blocks = match checked {
        std::result::Result::Ok(blocks) => blocks,
        std::result::Result::Err(message) => return Err(FillRefused::BlockInvalid(message).into()),
    };
    Ok(collab::Filled { title, icon, tags, blocks })
}
