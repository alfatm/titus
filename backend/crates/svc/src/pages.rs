//! `PagesService` (`api/pages.graphql`): the page tree carried to members. The service holds the pool and the
//! rooms; blocks are written into a page through its room, as one edit by the caller. The member behind the
//! session arrives as the [`Caller`], and every operation runs as them — there are no permissions, everyone may
//! do everything (D-002). The creator recorded at creation is the one thing an operation never takes from the
//! caller's word: it is read off the session (D-012). The search reads the tree's titles and the search index,
//! and answers pages in the same shape as the tree. A page's title and icon are set through its room
//! (`setHeader`), as typing sets them (D-014). A page is copied with the pages under it in one transaction
//! (`page_copy`), and made with its content in one transaction too (`page_fill`); templates are made and used by copies
//! too (`page_template`). Backlinks and where a block
//! reference lands are read from the links index the search indexer keeps (D-034).
//!
//! One wire shape for every `pages` failure: [`classify`] reads the typed [`pages::Error`] out of the report
//! and names the registry code for it; anything underneath that no domain error explains is the server's own
//! failure, `internal_error`, said on the log where a maintainer can find it.

use crate::Caller;
use crate::page_copy::CopyAs;
use async_trait::async_trait;
use erris::{OkOrReport, WrapReport};
use generated_api::generated::{
    ApiError,
    ApiResponse,
    BlockHit,
    BlockRefsInput,
    BlockResolved,
    BlockState,
    ErrorCode,
    Page as WirePage,
    PageAuthor,
    PageBacklink,
    PageBacklinks,
    PageBacklinksInput,
    PageBlockInput,
    PageBlocksCreateInput,
    PageBlocksCreated,
    PageCopyCreateInput,
    PageCreateInput,
    PageDateField,
    PageDeleteInput,
    PageFilledCreateInput,
    PageFromTemplateCreateInput,
    PageGetInput,
    PageHeaderSetInput,
    PageHit,
    PagePlace,
    PagePlacesInput,
    PageRestoreInput,
    PageSearchInput,
    PageSearchResult,
    PageSearchSort,
    PageSetPlaceInput,
    PageTag,
    PageTemplateCreateInput,
    PageTemplateFillInput,
    PageUnderInput,
    PagesServiceBacklinksCodes,
    PagesServiceCreateBlocksCodes,
    PagesServiceCreateCodes,
    PagesServiceCreateCopyCodes,
    PagesServiceCreateFilledCodes,
    PagesServiceCreateFromTemplateCodes,
    PagesServiceCreateTemplateCodes,
    PagesServiceDeleteCodes,
    PagesServiceFillFromTemplateCodes,
    PagesServiceGetCodes,
    PagesServicePlacesCodes,
    PagesServiceResolveBlocksCodes,
    PagesServiceRestoreCodes,
    PagesServiceSearchCodes,
    PagesServiceService,
    PagesServiceSetHeaderCodes,
    PagesServiceSetPlaceCodes,
    PagesServiceTagsCodes,
    PagesServiceTemplatesCodes,
    PagesServiceTrashCodes,
    PagesServiceTreeCodes,
    PagesServiceUnderCodes,
    PagesUnder,
    SnippetPart,
    TrashedPage as WireTrashedPage,
    error,
    error_and_message,
    success,
};
use model::id::{PageId, UserId};
use pages::Standing;
use sqlx::PgPool;
use std::collections::HashSet;
use std::sync::Arc;
use treat::ApiErrorCode;
use treat::rpc::{Narrow, Undeclared, WireEnum};

/// The pages service: the pool the tree lives on, and the rooms that write blocks into a page as one edit;
/// the caller rides every guarded operation as `Ctx`.
#[derive(Clone)]
pub struct Pages {
    pool: PgPool,
    rooms: Arc<collab::Rooms<journal::PgJournal<s3store::S3Store>>>,
}

impl Pages {
    pub fn new(pool: PgPool, rooms: Arc<collab::Rooms<journal::PgJournal<s3store::S3Store>>>) -> Self {
        Self { pool, rooms }
    }

    /// Tells those who have a database open that rows of it came, went or moved (D-052): see [`tell_rows`].
    async fn tell_rows(&self, moved: &[(Option<PageId>, PageId)]) {
        tell_rows(&self.pool, &self.rooms, moved).await;
    }

    /// Page `id` went to the trash or came back: everyone with an entry on it or under it hears that their Inbox
    /// changed, for its entries hide or show with it.
    async fn inbox_moved(&self, id: PageId) {
        let told = pages::inbox::told_under(&self.pool, id).await;
        self.rooms.inbox_changed(&crate::comments::told_or_none(told, "a page trashed or restored"));
    }
}

#[async_trait]
impl PagesServiceService for Pages {
    type Ctx = Caller;

    async fn tree(&self, _ctx: &Caller) -> Result<ApiResponse<Vec<WirePage>>, ApiError<PagesServiceTreeCodes>> {
        let standing = answered(pages::tree(&self.pool).await)?;
        let wire = answered(wire_all(standing))?;
        Ok(success(wire))
    }

    async fn get(
        &self,
        _ctx: &Caller,
        input: PageGetInput,
    ) -> Result<ApiResponse<WirePage>, ApiError<PagesServiceGetCodes>> {
        let page = answered(pages::get(&self.pool, PageId(input.id)).await)?;
        Ok(success(answered(to_wire(page))?))
    }

    async fn create(
        &self,
        ctx: &Caller,
        input: PageCreateInput,
    ) -> Result<ApiResponse<WirePage>, ApiError<PagesServiceCreateCodes>> {
        let created = answered(
            pages::create(&self.pool, ctx.member.id, input.parent_id.map(PageId), input.after_id.map(PageId)).await,
        )?;
        self.tell_rows(&[(created.parent_id, created.id)]).await;
        Ok(success(answered(to_wire(created))?))
    }

    async fn set_place(
        &self,
        _ctx: &Caller,
        input: PageSetPlaceInput,
    ) -> Result<ApiResponse<WirePage>, ApiError<PagesServiceSetPlaceCodes>> {
        let id = PageId(input.id);
        let parent = input.parent_id.map(PageId);
        let moved = pages::move_within(&self.pool, id, parent, input.after_id.map(PageId), pages::databases::ROWS_MAX);
        let left = answered(moved.await)?;
        // The database it left and the one it entered, or the one it moved in.
        self.tell_rows(&[(left, id), (parent, id)]).await;
        let page = answered(pages::get(&self.pool, id).await)?;
        Ok(success(answered(to_wire(page))?))
    }

    async fn delete(
        &self,
        ctx: &Caller,
        input: PageDeleteInput,
    ) -> Result<ApiResponse<WirePage>, ApiError<PagesServiceDeleteCodes>> {
        let id = PageId(input.id);
        answered(pages::trash(&self.pool, id, ctx.member.id).await)?;
        self.inbox_moved(id).await;
        let page = answered(pages::get(&self.pool, id).await)?;
        // A row trashed is told by its id: the database's reader asks for it and finds it gone.
        self.tell_rows(&[(page.parent_id, id)]).await;
        Ok(success(answered(to_wire(page))?))
    }

    async fn restore(
        &self,
        _ctx: &Caller,
        input: PageRestoreInput,
    ) -> Result<ApiResponse<WirePage>, ApiError<PagesServiceRestoreCodes>> {
        let id = PageId(input.id);
        // Where it stood: a row whose database is hidden comes back at the top level instead.
        let before = answered(pages::get(&self.pool, id).await)?;
        answered(pages::restore(&self.pool, id).await)?;
        self.inbox_moved(id).await;
        let page = answered(pages::get(&self.pool, id).await)?;
        self.tell_rows(&[(before.parent_id, id), (page.parent_id, id)]).await;
        Ok(success(answered(to_wire(page))?))
    }

    async fn create_blocks(
        &self,
        ctx: &Caller,
        input: PageBlocksCreateInput,
    ) -> Result<ApiResponse<PageBlocksCreated>, ApiError<PagesServiceCreateBlocksCodes>> {
        let id = PageId(input.id);
        // A write into the page: a page in the trash refuses it (restore it first), as a restore does, and a
        // page the tree never knew is `not_found`.
        let standing = answered(pages::standing(&self.pool, id).await)?;
        match standing {
            Standing::Missing => {
                return Err(error_and_message(ErrorCode::not_found, format!("page {id} does not exist"))).narrow();
            }
            Standing::Trashed => {
                let message = format!("page {id} is in the trash; restore it first");
                return Err(error_and_message(ErrorCode::page_trashed, message)).narrow();
            }
            Standing::Open => {}
        }
        // A database's page shows no blocks (D-052): what were written there would vanish. The mark never changes, so
        // reading it here holds.
        let databases = answered(pages::databases::databases_among(&self.pool, &[id]).await)?;
        if databases.contains(&id) {
            let message = format!("page {id} is a database: it shows no blocks");
            return Err(error_and_message(ErrorCode::page_is_database, message)).narrow();
        }
        // The blocks as the editor stores them, each checked against what the editor knows; a block it could
        // not show refuses the whole write, `block_invalid`, nothing written.
        let checked = blocks_of(&input.blocks);
        let blocks = match checked {
            Ok(blocks) => blocks,
            Err(message) => return Err(error_and_message(ErrorCode::block_invalid, message)).narrow(),
        };
        let count = blocks.len();
        // The page's room writes them as one edit by the caller, at the end of the page (D-022).
        let append = collab::Append { title: input.title, blocks };
        let appended = answered(self.rooms.append(id, ctx.member.id, append).await)?;
        match appended {
            collab::Appended::Written => {
                // The count answers the wire's `Int`; a count past it is the server's own failure, never a wrap.
                let counted = i32::try_from(count);
                match counted {
                    Ok(count) => Ok(success(PageBlocksCreated { count })),
                    Err(_) => Err(error(ErrorCode::internal_error)).narrow(),
                }
            }
            collab::Appended::Unchanged => Ok(success(PageBlocksCreated { count: 0 })),
            collab::Appended::TooLarge { limit } => {
                Err(error_and_message(
                    ErrorCode::blocks_too_large,
                    format!("the blocks pass the limit of {limit} bytes on one edit"),
                ))
                .narrow()
            }
        }
    }

    async fn set_header(
        &self,
        ctx: &Caller,
        input: PageHeaderSetInput,
    ) -> Result<ApiResponse<WirePage>, ApiError<PagesServiceSetHeaderCodes>> {
        let id = PageId(input.id);
        // A write into the page, refused as `createBlocks` refuses one: a page in the trash (restore it first),
        // and a page the tree never knew.
        let standing = answered(pages::standing(&self.pool, id).await)?;
        match standing {
            Standing::Missing => {
                return Err(error_and_message(ErrorCode::not_found, format!("page {id} does not exist"))).narrow();
            }
            Standing::Trashed => {
                let message = format!("page {id} is in the trash; restore it first");
                return Err(error_and_message(ErrorCode::page_trashed, message)).narrow();
            }
            Standing::Open => {}
        }
        // The editor's title is one line: each run of control characters becomes one space, as in the tree's copy
        // (D-014). Past the 500 characters the tree's copy shows, it is refused rather than cut.
        let title = input.title.map(|raw| one_line(&raw));
        let long = title.as_ref().is_some_and(|title| title.chars().count() > model::title::TITLE_MAX_CHARS);
        if long {
            return Err(error_and_message(ErrorCode::title_too_long, "a title holds at most 500 characters")).narrow();
        }
        // The icon as the tree would keep it (trimmed as the editor trims); blank removes it, and one the tree could
        // not keep — the editor would not store it either — is refused.
        let icon = match input.icon {
            None => None,
            Some(raw) => {
                let kept = model::icon::icon_copy(&raw);
                match kept {
                    Some(icon) => Some(Some(icon)),
                    None => {
                        let blank = editor_trim(&raw).is_empty();
                        if !blank {
                            let message = "an icon holds at most 64 bytes and no control character";
                            return Err(error_and_message(ErrorCode::icon_invalid, message)).narrow();
                        }
                        Some(None)
                    }
                }
            }
        };
        // The page's room writes them as one edit by the caller, as it writes blocks moved in (D-014, D-022).
        let header = collab::Header { title, icon };
        let set = answered(self.rooms.set_header(id, ctx.member.id, header).await)?;
        if let collab::Appended::TooLarge { limit } = set {
            let message = format!("the header passes the limit of {limit} bytes on one edit");
            return Err(error_and_message(ErrorCode::title_too_long, message)).narrow();
        }
        // The tree's copies rode with the edit, in its own transaction: the page read now already holds them.
        let page = answered(pages::get(&self.pool, id).await)?;
        Ok(success(answered(to_wire(page))?))
    }

    async fn create_copy(
        &self,
        ctx: &Caller,
        input: PageCopyCreateInput,
    ) -> Result<ApiResponse<WirePage>, ApiError<PagesServiceCreateCopyCodes>> {
        let journal = self.rooms.journal();
        let title = input.title.as_deref();
        let copied = crate::page_copy::copy_page(
            &self.pool,
            journal.as_ref(),
            ctx.member.id,
            PageId(input.id),
            CopyAs::duplicate(title),
        )
        .await;
        let copy = answered(copied)?;
        let page = answered(pages::get(&self.pool, copy).await)?;
        self.tell_rows(&[(page.parent_id, copy)]).await;
        Ok(success(answered(to_wire(page))?))
    }

    async fn create_filled(
        &self,
        ctx: &Caller,
        input: PageFilledCreateInput,
    ) -> Result<ApiResponse<WirePage>, ApiError<PagesServiceCreateFilledCodes>> {
        let fill = crate::page_fill::Fill {
            id: PageId(input.id),
            parent: input.parent_id.map(PageId),
            after: input.after_id.map(PageId),
            title: &input.title,
            icon: input.icon.as_deref(),
            tags: input.tags.as_deref().unwrap_or_default(),
            blocks: &input.blocks,
        };
        // The limit on one edit from a browser binds: these are the client's bytes, as `createBlocks` writes them.
        let max_edit = self.rooms.limits().max_update_bytes;
        let made = answered(crate::page_fill::fill_page(&self.pool, ctx.member.id, &fill, max_edit).await)?;
        let page = answered(pages::get(&self.pool, made).await)?;
        self.tell_rows(&[(page.parent_id, made)]).await;
        Ok(success(answered(to_wire(page))?))
    }

    async fn templates(
        &self,
        _ctx: &Caller,
    ) -> Result<ApiResponse<Vec<WirePage>>, ApiError<PagesServiceTemplatesCodes>> {
        let kept = answered(pages::templates(&self.pool).await)?;
        let wire = answered(wire_all(kept))?;
        Ok(success(wire))
    }

    async fn create_template(
        &self,
        ctx: &Caller,
        input: PageTemplateCreateInput,
    ) -> Result<ApiResponse<WirePage>, ApiError<PagesServiceCreateTemplateCodes>> {
        let journal = self.rooms.journal();
        let from = input.from.map(PageId);
        let made = crate::page_template::create_template(
            &self.pool,
            journal.as_ref(),
            ctx.member.id,
            from,
            input.title.as_deref(),
        )
        .await;
        let template = answered(made)?;
        let page = answered(pages::get(&self.pool, template).await)?;
        Ok(success(answered(to_wire(page))?))
    }

    async fn create_from_template(
        &self,
        ctx: &Caller,
        input: PageFromTemplateCreateInput,
    ) -> Result<ApiResponse<WirePage>, ApiError<PagesServiceCreateFromTemplateCodes>> {
        let journal = self.rooms.journal();
        let made = crate::page_template::create_from_template(
            &self.pool,
            journal.as_ref(),
            ctx.member.id,
            PageId(input.id),
            input.parent_id.map(PageId),
            input.after_id.map(PageId),
        )
        .await;
        let made = answered(made)?;
        let page = answered(pages::get(&self.pool, made).await)?;
        self.tell_rows(&[(page.parent_id, made)]).await;
        Ok(success(answered(to_wire(page))?))
    }

    async fn fill_from_template(
        &self,
        ctx: &Caller,
        input: PageTemplateFillInput,
    ) -> Result<ApiResponse<WirePage>, ApiError<PagesServiceFillFromTemplateCodes>> {
        let id = PageId(input.id);
        let filled = crate::page_template::fill_from_template(
            &self.pool,
            &self.rooms,
            ctx.member.id,
            id,
            PageId(input.template_id),
        )
        .await;
        answered(filled)?;
        // The tree's copies of the title and the icon rode with the edit, in its own transaction.
        let page = answered(pages::get(&self.pool, id).await)?;
        Ok(success(answered(to_wire(page))?))
    }

    async fn trash(
        &self,
        _ctx: &Caller,
    ) -> Result<ApiResponse<Vec<WireTrashedPage>>, ApiError<PagesServiceTrashCodes>> {
        let marked = answered(pages::trashed(&self.pool).await)?;
        let wire = marked
            .into_iter()
            .map(|entry| answered(to_wire_trashed(entry)))
            .collect::<Result<Vec<WireTrashedPage>, ApiError<PagesServiceTrashCodes>>>()?;
        Ok(success(wire))
    }

    async fn search(
        &self,
        _ctx: &Caller,
        input: PageSearchInput,
    ) -> Result<ApiResponse<PageSearchResult>, ApiError<PagesServiceSearchCodes>> {
        let since_ms = answered(instant_of(input.since.as_deref()))?;
        let until_ms = answered(instant_of(input.until.as_deref()))?;
        let date_field = match input.date_field {
            Some(PageDateField::Created) => search::query::DateField::Created,
            Some(PageDateField::Edited) | None => search::query::DateField::Edited,
        };
        let order = match input.sort {
            None => search::query::Order::Relevance,
            Some(PageSearchSort::Relevance) => search::query::Order::Relevance,
            Some(PageSearchSort::Edited) => search::query::Order::Edited,
            Some(PageSearchSort::Created) => search::query::Order::Created,
            Some(PageSearchSort::Title) => search::query::Order::Title,
        };
        let ask = search::query::Ask {
            query: &input.query,
            titles_only: input.titles_only.unwrap_or(false),
            under: input.under_id.map(PageId),
            limit: input.limit.map(i64::from),
            created_by: input.created_by.clone().unwrap_or_default().into_iter().map(UserId).collect(),
            date_field,
            since_ms,
            until_ms,
            order,
            reverse: input.reverse.unwrap_or(false),
            tags: input.tags.clone().unwrap_or_default(),
            without_tags: input.without_tags.clone().unwrap_or_default(),
        };
        let found = answered(search::query::search(&self.pool, &ask).await)?;
        Ok(success(answered(found_to_wire(found))?))
    }

    async fn tags(&self, _ctx: &Caller) -> Result<ApiResponse<Vec<PageTag>>, ApiError<PagesServiceTagsCodes>> {
        let worn = answered(search::tags::workspace(&self.pool).await)?;
        let wire = worn
            .into_iter()
            .map(|tag| {
                let count = i32::try_from(tag.count).wrap_report("a tag's count does not fit the wire's Int")?;
                erris::Result::Ok(PageTag { name: tag.name, count })
            })
            .collect::<erris::Result<Vec<PageTag>>>();
        Ok(success(answered(wire)?))
    }

    async fn backlinks(
        &self,
        _ctx: &Caller,
        input: PageBacklinksInput,
    ) -> Result<ApiResponse<PageBacklinks>, ApiError<PagesServiceBacklinksCodes>> {
        let found = answered(search::refs::backlinks(&self.pool, PageId(input.id)).await)?;
        Ok(success(answered(backlinks_to_wire(found))?))
    }

    async fn resolve_blocks(
        &self,
        _ctx: &Caller,
        input: BlockRefsInput,
    ) -> Result<ApiResponse<Vec<BlockResolved>>, ApiError<PagesServiceResolveBlocksCodes>> {
        let refs: Vec<search::refs::BlockRef> = input
            .refs
            .into_iter()
            .map(|asked| search::refs::BlockRef { page: PageId(asked.page_id), block: asked.block_id })
            .collect();
        let resolved = answered(search::refs::resolve(&self.pool, &refs).await)?;
        Ok(success(resolved.into_iter().map(resolved_to_wire).collect()))
    }

    async fn places(
        &self,
        _ctx: &Caller,
        input: PagePlacesInput,
    ) -> Result<ApiResponse<Vec<PagePlace>>, ApiError<PagesServicePlacesCodes>> {
        let ids: Vec<PageId> = input.ids.into_iter().map(PageId).collect();
        let placed = answered(pages::places(&self.pool, &ids).await)?;
        let wire = placed
            .into_iter()
            .map(|place| {
                erris::Result::Ok(PagePlace {
                    page: to_wire(place.page)?,
                    standing: place.standing,
                    above: wire_all(place.above)?,
                })
            })
            .collect::<erris::Result<Vec<PagePlace>>>();
        Ok(success(answered(wire)?))
    }

    async fn under(
        &self,
        _ctx: &Caller,
        input: PageUnderInput,
    ) -> Result<ApiResponse<PagesUnder>, ApiError<PagesServiceUnderCodes>> {
        let read = answered(pages::under(&self.pool, PageId(input.id)).await)?;
        let total = i32::try_from(read.total).unwrap_or(i32::MAX);
        let wire = PagesUnder {
            page: answered(to_wire(read.page))?,
            above: answered(wire_all(read.above))?,
            pages: answered(wire_all(read.pages))?,
            total,
        };
        Ok(success(wire))
    }
}

/// Tells those who have a database open that rows of it came, went or moved (D-052): each `(parent, page)` names a page
/// and a parent it stands or stood under, and a parent that is a database hears of the page, once. A failure to read
/// which parents are databases is logged and tells nobody: the operation it follows has already happened, and its
/// answer never waits on it.
pub(crate) async fn tell_rows(
    pool: &PgPool,
    rooms: &collab::Rooms<journal::PgJournal<s3store::S3Store>>,
    moved: &[(Option<PageId>, PageId)],
) {
    let parents: Vec<PageId> = moved.iter().filter_map(|(parent, _)| *parent).collect();
    if parents.is_empty() {
        return;
    }
    let found = pages::databases::databases_among(pool, &parents).await;
    let databases = match found.into_std() {
        Ok(databases) => databases,
        Err(report) => {
            tracing::warn!(error = %report, "which pages are databases could not be read; nobody was told of rows");
            return;
        }
    };
    let mut told: Vec<(PageId, Vec<PageId>)> = Vec::new();
    for (parent, page) in moved {
        let Some(parent) = parent.filter(|parent| databases.contains(parent)) else {
            continue;
        };
        let at = told.iter().position(|(database, _)| *database == parent);
        match at.and_then(|at| told.get_mut(at)) {
            Some((_, rows)) => {
                if !rows.contains(page) {
                    rows.push(*page);
                }
            }
            None => told.push((parent, vec![*page])),
        }
    }
    for (database, rows) in told {
        rooms.rows_changed(database, &rows);
    }
}

/// The editor's block types.
const BLOCK_TYPES: [&str; 25] = [
    "p",
    "h1",
    "h2",
    "h3",
    "bullet",
    "number",
    "todo",
    "toggle",
    "quote",
    "callout",
    "code",
    "divider",
    "table",
    "image",
    "file",
    "page",
    "database",
    "toc",
    "breadcrumb",
    "equation",
    "video",
    "audio",
    "pdf",
    "bookmark",
    "embed",
];

/// The block that shows a database inside a page (D-052): it opens the database named in its `page`, which stands
/// under the page as a sub-page does, so a block naming none would show nothing.
const DATABASE_BLOCK: &str = "database";

/// The longest place a database block names among its database's views (D-056): a view's own id's shape (`types.ts`).
const VIEW_SET_MAX: usize = 64;

/// Whether `set` names a database block's place as the editor's `viewSetOf` reads it: 1 to 64 of `A-Za-z0-9_-`.
fn view_set_named(set: &str) -> bool {
    (1..=VIEW_SET_MAX).contains(&set.len()) && set.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
}

/// The lowest and highest height in px a PDF or an embed is shown at: the editor's `BLOCK_MIN_HEIGHT` and
/// `BLOCK_MAX_HEIGHT` (`schema.ts`).
const BLOCK_MIN_HEIGHT: f64 = 120.0;
const BLOCK_MAX_HEIGHT: f64 = 2000.0;

/// The longest description a bookmark keeps, in characters: the editor's `BLOCK_DESC_MAX` (`schema.ts`).
const BLOCK_DESC_MAX: usize = 2000;

/// The editor's colour names, each with its background twin.
const BLOCK_COLORS: [&str; 18] = [
    "gray",
    "brown",
    "orange",
    "yellow",
    "green",
    "blue",
    "purple",
    "pink",
    "red",
    "gray_bg",
    "brown_bg",
    "orange_bg",
    "yellow_bg",
    "green_bg",
    "blue_bg",
    "purple_bg",
    "pink_bg",
    "red_bg",
];

/// How a Mermaid diagram's code block may be shown: the editor's `DiagramView` (`schema.ts`).
const DIAGRAM_VIEWS: [&str; 3] = ["code", "split", "preview"];

/// The deepest a block stands, of the depths 0 to 8 the editor keeps.
const BLOCK_MAX_INDENT: u8 = 8;

/// The longest name of a row or of a column in a block's `col`: the editor's `validCol` (`columns.ts`).
const COLUMN_NAME_MAX: usize = 16;

/// The smallest and largest share of the width a column takes: the editor's `SHARE_MIN` and `SHARE_MAX` (`columns.ts`).
const SHARE_MIN: f64 = 0.1;
const SHARE_MAX: f64 = 10.0;

/// Whether `col` is a column the editor reads (D-049): `<row>/<column>`, each 1 to 16 characters of `a-z0-9`.
fn column_named(col: &str) -> bool {
    let name = |part: &str| {
        (1..=COLUMN_NAME_MAX).contains(&part.len())
            && part.bytes().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
    };
    col.split_once('/').is_some_and(|(row, column)| name(row) && name(column))
}

/// Whether `share` is a column's share the editor keeps: finite, 0.1 to 10, a whole number of thousandths.
fn share_kept(share: f64) -> bool {
    let thousandths = share * 1000.0;
    share.is_finite() && (SHARE_MIN..=SHARE_MAX).contains(&share) && (thousandths - thousandths.round()).abs() < 1e-6
}

/// `raw` with each run of control characters (a line break, `\r\n`, a tab) one space, as the tree's copy folds them.
pub(crate) fn one_line(raw: &str) -> String {
    let mut line = String::with_capacity(raw.len());
    let mut in_break = false;
    for c in raw.chars() {
        let control = c.is_control();
        if control && !in_break {
            line.push(' ');
        }
        if !control {
            line.push(c);
        }
        in_break = control;
    }
    line
}

/// `raw` trimmed as the editor trims (JavaScript's `trim`), the way [`model::icon::icon_copy`] trims an icon:
/// the byte-order mark goes, U+0085 stays.
pub(crate) fn editor_trim(raw: &str) -> &str {
    raw.trim_matches(|c: char| (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}')
}

/// The input blocks into the room's shape, each checked against what the editor knows — its type, its depth
/// 0 to 8, its colour if it holds one, the view a diagram is shown in, its column and share (D-049), the grid a table
/// carries, the database a database block opens and its place among the database's views, the place it stood
/// before a move (never one another block names) — naming the block's place in the refusal. The first refusal stops
/// the walk: nothing is written when one block is one the editor could not show. The fields the block holds ride in
/// the order of the input type; the author is never one of them.
pub(crate) fn blocks_of(input: &[PageBlockInput]) -> Result<Vec<collab::NewBlock>, String> {
    let mut blocks: Vec<collab::NewBlock> = Vec::with_capacity(input.len());
    // The places the blocks name in `from`: two blocks cannot both have stood in one place.
    let mut moved_from: HashSet<(PageId, &str)> = HashSet::new();
    for (place, block) in input.iter().enumerate() {
        let position = place.saturating_add(1);
        let known_type = BLOCK_TYPES.contains(&block.r#type.as_str());
        if !known_type {
            return Err(format!("block {position}: the editor knows no type `{}`", block.r#type));
        }
        let depth = u8::try_from(block.indent);
        let depth = match depth {
            Ok(depth) if depth <= BLOCK_MAX_INDENT => depth,
            _ => {
                return Err(format!(
                    "block {position}: the depth is {}, not a depth between 0 and {BLOCK_MAX_INDENT}",
                    block.indent
                ));
            }
        };
        let chosen = block.color.as_deref();
        let known_colour = match chosen {
            Some(colour) => BLOCK_COLORS.contains(&colour),
            None => true,
        };
        if !known_colour {
            let colour = chosen.unwrap_or_default();
            return Err(format!("block {position}: the editor knows no colour `{colour}`"));
        }
        card_fields_of(position, block)?;
        let opens_nothing = block.r#type == DATABASE_BLOCK && block.page.is_none();
        if opens_nothing {
            return Err(format!("block {position}: a database block names no database in `page`"));
        }
        if let Some(set) = block.set.as_deref() {
            if block.r#type != DATABASE_BLOCK {
                return Err(format!("block {position}: only a database block names a place among a database's views"));
            }
            if !view_set_named(set) {
                return Err(format!("block {position}: `{set}` names no place, 1 to 64 of A-Z, a-z, 0-9, `_` and `-`"));
            }
        }
        if let Some(shown) = block.mview.as_deref().filter(|shown| !DIAGRAM_VIEWS.contains(shown)) {
            return Err(format!("block {position}: the editor shows no diagram as `{shown}`"));
        }
        if let Some(col) = block.col.as_deref().filter(|col| !column_named(col)) {
            return Err(format!(
                "block {position}: `{col}` names no column, `<row>/<column>` of 1 to 16 a-z and 0-9 each"
            ));
        }
        if let Some(share) = block.colw.filter(|share| !share_kept(*share)) {
            return Err(format!("block {position}: a column's share of {share}, not 0.1 to 10 in thousandths"));
        }
        let table = table_of(position, block)?;
        let from = from_of(position, block, &mut moved_from)?;
        let mut fields: Vec<(String, collab::Field)> = Vec::new();
        for (key, value) in
            [("checked", block.checked), ("open", block.open), ("toggle", block.toggle), ("wrap", block.wrap)]
        {
            if let Some(flag) = value {
                fields.push((key.to_owned(), collab::Field::Flag(flag)));
            }
        }
        for (key, value) in [
            ("lang", block.lang.as_deref()),
            ("icon", block.icon.as_deref()),
            ("color", block.color.as_deref()),
            ("src", block.src.as_deref()),
            ("name", block.name.as_deref()),
            ("align", block.align.as_deref()),
            ("mview", block.mview.as_deref()),
            ("set", block.set.as_deref()),
            ("col", block.col.as_deref()),
            ("desc", block.desc.as_deref()),
            ("thumb", block.thumb.as_deref()),
        ] {
            if let Some(text) = value {
                fields.push((key.to_owned(), collab::Field::Text(text.to_owned())));
            }
        }
        if let Some(page) = block.page {
            fields.push(("page".to_owned(), collab::Field::Text(page.to_string())));
        }
        // a share of 1 is what no share reads as, and the editor stores none
        let share = block.colw.filter(|share| (share - 1.0).abs() > f64::EPSILON);
        for (key, value) in [("size", block.size), ("width", block.width), ("height", block.height), ("colw", share)] {
            if let Some(number) = value {
                fields.push((key.to_owned(), collab::Field::Number(number)));
            }
        }
        blocks.push(collab::NewBlock {
            kind: block.r#type.clone(),
            indent: depth,
            html: block.html.clone(),
            fields,
            table,
            from,
        });
    }
    Ok(blocks)
}

/// The fields a card holds, checked against what the editor keeps, naming the block's place in the refusal: a `height`
/// a whole number from 120 to 2000, a `desc` of at most 2000 characters, a `thumb` an uploaded file's address
/// (`asset:` and 64 lower-case hex digits) and nothing else.
fn card_fields_of(position: usize, block: &PageBlockInput) -> Result<(), String> {
    if let Some(height) = block.height {
        let fits =
            height.is_finite() && height.fract() == 0.0 && (BLOCK_MIN_HEIGHT..=BLOCK_MAX_HEIGHT).contains(&height);
        if !fits {
            return Err(format!("block {position}: the height is {height} px, not a whole 120 to 2000"));
        }
    }
    if let Some(desc) = &block.desc {
        let held = desc.chars().count();
        if held > BLOCK_DESC_MAX {
            return Err(format!("block {position}: a description of {held} characters, past the {BLOCK_DESC_MAX}"));
        }
    }
    if let Some(thumb) = &block.thumb {
        let digits = thumb.strip_prefix("asset:").unwrap_or_default();
        let uploaded = digits.len() == 64 && digits.bytes().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c));
        if !uploaded {
            return Err(format!("block {position}: a picture `{thumb}` that names no uploaded file"));
        }
    }
    Ok(())
}

/// Where a moved block stood (D-022), for the room to file a forward from: the page and id it names in `from`.
/// `None` for a block written fresh, and for a `from` whose block id no address could name (no link can name that
/// block, so there is nothing to forward, and a move refused for it would only get in the member's way). Two blocks
/// naming the same place are refused, naming the second block's place: one place forwards to one block.
fn from_of<'a>(
    position: usize,
    block: &'a PageBlockInput,
    seen: &mut HashSet<(PageId, &'a str)>,
) -> Result<Option<(PageId, String)>, String> {
    let Some(from) = &block.from else {
        return Ok(None);
    };
    let named = model::link::is_block_id(&from.block_id);
    if !named {
        return Ok(None);
    }
    let place = (PageId(from.page_id), from.block_id.as_str());
    let fresh = seen.insert(place);
    if !fresh {
        return Err(format!("block {position}: another block names the same `from`"));
    }
    Ok(Some((PageId(from.page_id), from.block_id.clone())))
}

/// The table a block carries, checked against what the editor keeps (D-031): required for a `table` and refused for
/// any other type; at most 60 columns and 1000 rows; each row exactly one cell per column; a width finite and from 60
/// to 1200; every colour one of `BLOCK_COLORS`. Each refusal names the block's place (and the row or column, 1-based).
fn table_of(position: usize, block: &PageBlockInput) -> Result<Option<collab::NewTable>, String> {
    /// The most columns and rows a table holds, and a column's narrowest and widest width in px: the editor's
    /// `TABLE_MAX_COLS`, `TABLE_MAX_ROWS`, `TABLE_MIN_WIDTH` and `TABLE_MAX_WIDTH` (`schema.ts`).
    const MAX_COLS: usize = 60;
    const MAX_ROWS: usize = 1000;
    const MIN_WIDTH: f64 = 60.0;
    const MAX_WIDTH: f64 = 1200.0;

    /// The colour as given when the editor knows it (or none is given), else the refusal naming it.
    fn colour_of(position: usize, colour: Option<&String>) -> Result<Option<String>, String> {
        match colour {
            Some(name) if !BLOCK_COLORS.contains(&name.as_str()) => {
                Err(format!("block {position}: the editor knows no colour `{name}`"))
            }
            other => Ok(other.cloned()),
        }
    }

    let is_table = block.r#type == "table";
    let grid = match (&block.table, is_table) {
        (None, false) => return Ok(None),
        (None, true) => return Err(format!("block {position}: a table carries no grid")),
        (Some(_), false) => return Err(format!("block {position}: a `{}` carries no table", block.r#type)),
        (Some(grid), true) => grid,
    };
    let columns = grid.cols.len();
    if columns > MAX_COLS {
        return Err(format!("block {position}: {columns} columns, past the {MAX_COLS} a table holds"));
    }
    let rows = grid.rows.len();
    if rows > MAX_ROWS {
        return Err(format!("block {position}: {rows} rows, past the {MAX_ROWS} a table holds"));
    }
    let mut cols: Vec<collab::NewColumn> = Vec::with_capacity(columns);
    for (place, column) in grid.cols.iter().enumerate() {
        let number = place.saturating_add(1);
        if let Some(width) = column.width {
            let fits = width.is_finite() && (MIN_WIDTH..=MAX_WIDTH).contains(&width);
            if !fits {
                return Err(format!("block {position}: column {number} is {width} px wide, not 60 to 1200"));
            }
        }
        let color = colour_of(position, column.color.as_ref())?;
        cols.push(collab::NewColumn { width: column.width, color });
    }
    let mut written: Vec<collab::NewRow> = Vec::with_capacity(rows);
    for (place, row) in grid.rows.iter().enumerate() {
        let number = place.saturating_add(1);
        let held = row.cells.len();
        if held != columns {
            return Err(format!("block {position}: row {number} holds {held} cells for {columns} columns"));
        }
        let color = colour_of(position, row.color.as_ref())?;
        let mut cells: Vec<collab::NewCell> = Vec::with_capacity(held);
        for cell in &row.cells {
            let color = colour_of(position, cell.color.as_ref())?;
            cells.push(collab::NewCell { html: cell.html.clone(), color });
        }
        written.push(collab::NewRow { color, cells });
    }
    Ok(Some(collab::NewTable { hrow: grid.hrow == Some(true), hcol: grid.hcol == Some(true), cols, rows: written }))
}

/// The outcome of a `pages` call, told through the code set one operation declares: the domain refusal
/// answers its code, anything else the server's own.
pub(crate) fn answered<T, C>(outcome: erris::Result<T>) -> Result<T, ApiError<C>>
where
    C: ApiErrorCode + WireEnum + Undeclared,
{
    match outcome.into_std() {
        Ok(value) => Ok(value),
        Err(report) => Err(classify(report)).narrow(),
    }
}

/// The registry failure a report of `pages` answers with: the code its typed domain error names, or
/// `internal_error` for everything no domain error explains — with the report said on the log, since an
/// `internal_error` the maintainer cannot find is worse than the failure itself.
pub(crate) fn classify(report: erris::Report) -> ApiError<ErrorCode> {
    // A search refusal first: its own typed error, named before the tree's is even read.
    let refused = report.unwrap_ref::<search::query::Error>();
    match refused {
        Some(search::query::Error::QueryTooLong) => {
            return error_and_message(
                ErrorCode::query_too_long,
                "a search may hold at most 200 characters and 10 words",
            );
        }
        Some(search::query::Error::LimitOutOfRange(limit)) => {
            return error_and_message(
                ErrorCode::limit_out_of_range,
                format!("a search answers 1 to 50 pages, not {limit}"),
            );
        }
        Some(search::query::Error::TooManyTags) => {
            return error_and_message(
                ErrorCode::too_many_tags,
                "a search names at most 10 tags to wear and 10 not to wear",
            );
        }
        None => {}
    }
    // A read of the links index naming too many blocks answers the same limit code.
    let too_many = report.unwrap_ref::<search::refs::Error>();
    if let Some(search::refs::Error::TooManyRefs(count)) = too_many {
        return error_and_message(
            ErrorCode::limit_out_of_range,
            format!("a read names at most {} blocks, not {count}", search::refs::REFS_MAX),
        );
    }
    // A moment from the wire that was not written as the API writes moments answers its own code.
    let invalid = report.unwrap_ref::<InvalidDate>();
    if let Some(InvalidDate(text)) = invalid {
        return error_and_message(
            ErrorCode::invalid_date,
            format!("{text:?} is not a moment written as 2026-12-17T08:00:00.123Z"),
        );
    }
    // A copy past its limits answers its own code.
    let too_large = report.unwrap_ref::<crate::page_copy::CopyTooLarge>();
    if too_large.is_some() {
        return error_and_message(ErrorCode::copy_too_large, "a copy holds at most 200 pages and 64 MiB of documents");
    }
    // A page with its content refused before anything was written answers the code of what was wrong.
    let unfilled = report.unwrap_ref::<crate::page_fill::FillRefused>();
    match unfilled {
        Some(refused @ crate::page_fill::FillRefused::TitleTooLong) => {
            return error_and_message(ErrorCode::title_too_long, refused.to_string());
        }
        Some(refused @ crate::page_fill::FillRefused::IconInvalid) => {
            return error_and_message(ErrorCode::icon_invalid, refused.to_string());
        }
        Some(refused @ crate::page_fill::FillRefused::TooManyTags) => {
            return error_and_message(ErrorCode::too_many_tags, refused.to_string());
        }
        Some(crate::page_fill::FillRefused::BlockInvalid(message)) => {
            return error_and_message(ErrorCode::block_invalid, message.clone());
        }
        Some(refused @ crate::page_fill::FillRefused::TooLarge { .. }) => {
            return error_and_message(ErrorCode::blocks_too_large, refused.to_string());
        }
        None => {}
    }
    // A database or its rows refused before anything was written answer the code of what was wrong.
    let refused = report.unwrap_ref::<crate::databases::DatabaseRefused>();
    match refused {
        Some(crate::databases::DatabaseRefused::Invalid(message)) => {
            return error_and_message(ErrorCode::database_invalid, message.clone());
        }
        Some(crate::databases::DatabaseRefused::ValueInvalid(message)) => {
            return error_and_message(ErrorCode::value_invalid, message.clone());
        }
        Some(refused @ crate::databases::DatabaseRefused::RowTwice(_)) => {
            return error_and_message(ErrorCode::page_exists, refused.to_string());
        }
        None => {}
    }
    // A template the page would not take answers the code of why.
    let declined = report.unwrap_ref::<crate::page_template::TemplateRefused>();
    match declined {
        Some(refused @ crate::page_template::TemplateRefused::NotEmpty(_)) => {
            return error_and_message(ErrorCode::page_not_empty, refused.to_string());
        }
        Some(refused @ crate::page_template::TemplateRefused::Locked(_)) => {
            return error_and_message(ErrorCode::page_locked, refused.to_string());
        }
        None => {}
    }
    let domain = report.unwrap_ref::<pages::Error>();
    match domain {
        Some(pages::Error::NotFound(id)) => {
            error_and_message(ErrorCode::not_found, format!("page {id} does not exist"))
        }
        Some(pages::Error::Cycle) => {
            error_and_message(ErrorCode::page_cycle, "a page cannot be moved under itself or under its own descendant")
        }
        Some(pages::Error::Trashed(id)) => {
            error_and_message(ErrorCode::page_trashed, format!("page {id} is in the trash; restore it first"))
        }
        Some(pages::Error::NotASibling(id)) => {
            error_and_message(ErrorCode::not_found, format!("page {id} is not a child of the parent named"))
        }
        Some(pages::Error::NoThread(id)) => {
            error_and_message(ErrorCode::not_found, format!("comment thread {id} does not exist"))
        }
        Some(pages::Error::NoComment(id)) => {
            error_and_message(ErrorCode::not_found, format!("comment {id} does not exist"))
        }
        Some(pages::Error::NoMember(id)) => {
            error_and_message(ErrorCode::not_found, format!("member {id} does not exist"))
        }
        Some(pages::Error::CommentInvalid(why)) => error_and_message(ErrorCode::comment_invalid, *why),
        Some(pages::Error::NotYourComment(id)) => {
            error_and_message(ErrorCode::comment_not_yours, format!("comment {id} belongs to another member"))
        }
        Some(pages::Error::Taken(id)) => {
            error_and_message(ErrorCode::page_exists, format!("page {id} is held by a page another member made"))
        }
        Some(pages::Error::TooMany(count)) => {
            error_and_message(
                ErrorCode::limit_out_of_range,
                format!("a read names at most {} pages, not {count}", pages::PLACES_MAX),
            )
        }
        Some(refused @ pages::Error::TooManyRows(_)) => {
            error_and_message(ErrorCode::limit_out_of_range, refused.to_string())
        }
        Some(refused @ pages::Error::Elsewhere(_)) => error_and_message(ErrorCode::page_exists, refused.to_string()),
        Some(pages::Error::Full(id)) => {
            error_and_message(
                ErrorCode::database_full,
                format!("database {id} holds {} rows, as many as a database may", pages::databases::ROWS_MAX),
            )
        }
        Some(refused @ pages::Error::NotADatabase(_)) => error_and_message(ErrorCode::not_found, refused.to_string()),
        Some(refused @ pages::Error::IsDatabase(_)) => {
            error_and_message(ErrorCode::page_is_database, refused.to_string())
        }
        None => {
            tracing::warn!(error = %report, "pages: a failure no operation's code explains");
            error(ErrorCode::internal_error)
        }
    }
}

/// The domain pages into their wire shapes, one refusal anywhere answering the operation.
fn wire_all(standing: Vec<pages::Page>) -> erris::Result<Vec<WirePage>> {
    let mut wire = Vec::with_capacity(standing.len());
    for page in standing {
        let one = to_wire(page)?;
        wire.push(one);
    }
    erris::Result::Ok(wire)
}

/// One page, from the tree's own shape to the wire's: ids unwrapped, the author gathered, the time told.
pub(crate) fn to_wire(page: pages::Page) -> erris::Result<WirePage> {
    erris::Result::Ok(WirePage {
        id: page.id.0,
        parent_id: page.parent_id.map(|parent_id| parent_id.0),
        position: page.position,
        title: page.title,
        icon: page.icon,
        template: page.template,
        template_of: page.template_of.map(|database| database.0),
        database: page.database,
        created_by: PageAuthor { id: page.created_by.0, name: page.created_by_name },
        created_at: iso_utc(page.created_at_ms)?,
        edited_at: iso_utc(page.edited_at_ms)?,
        edited_by: PageAuthor { id: page.edited_by.0, name: page.edited_by_name },
    })
}

/// One search answer, from the search's own shape to the wire's: every page through [`to_wire`], its
/// title and block snippets as marked parts, and the total told as the wire's `Int`.
fn found_to_wire(found: search::query::Found) -> erris::Result<PageSearchResult> {
    let mut pages = Vec::with_capacity(found.pages.len());
    for hit in found.pages {
        let blocks = hit
            .blocks
            .into_iter()
            .map(|block| {
                BlockHit {
                    block_id: block.block_id,
                    thread_id: block.thread_id.map(|thread| thread.0),
                    snippet: block.snippet.into_iter().map(part_to_wire).collect(),
                }
            })
            .collect();
        pages.push(PageHit {
            page: to_wire(hit.page)?,
            title_parts: hit.title_parts.into_iter().map(part_to_wire).collect(),
            blocks,
            edited_at: iso_utc(hit.edited_at_ms)?,
            tags: hit.tags,
        });
    }
    let total = i32::try_from(found.total).wrap_report("the total does not fit the wire's Int")?;
    erris::Result::Ok(PageSearchResult { pages, total })
}

/// A page's backlinks, from the index's own shape to the wire's: every source page through [`to_wire`], the
/// counts told as the wire's `Int`.
fn backlinks_to_wire(found: search::refs::Backlinks) -> erris::Result<PageBacklinks> {
    let mut links = Vec::with_capacity(found.links.len());
    for link in found.links {
        links.push(PageBacklink {
            page: to_wire(link.page)?,
            block_id: link.block_id,
            text: link.text,
            target_block_id: link.target_block,
        });
    }
    let total = i32::try_from(found.total).wrap_report("the total does not fit the wire's Int")?;
    let pages = i32::try_from(found.pages).wrap_report("the page count does not fit the wire's Int")?;
    erris::Result::Ok(PageBacklinks { links, total, pages })
}

/// Where one block reference lands, from the index's own shape to the wire's.
fn resolved_to_wire(resolved: search::refs::Resolved) -> BlockResolved {
    let state = match resolved.state {
        search::refs::State::Live => BlockState::Live,
        search::refs::State::Moved => BlockState::Moved,
        search::refs::State::Gone => BlockState::Gone,
        search::refs::State::Trashed => BlockState::Trashed,
        search::refs::State::Pending => BlockState::Pending,
    };
    BlockResolved {
        page_id: resolved.page.0,
        block_id: resolved.block,
        current_page_id: resolved.current.page.0,
        current_block_id: resolved.current.block,
        state,
        text: resolved.text,
    }
}

/// One snippet part, from the snippet's own shape to the wire's.
fn part_to_wire(part: search::snippet::Part) -> SnippetPart {
    SnippetPart { text: part.text, hit: part.hit }
}

/// One trash entry, from the tree's own shape to the wire's.
fn to_wire_trashed(entry: pages::TrashedPage) -> erris::Result<WireTrashedPage> {
    erris::Result::Ok(WireTrashedPage {
        page: to_wire(entry.page)?,
        trashed_by: PageAuthor { id: entry.trashed_by.0, name: entry.trashed_by_name },
        trashed_at: iso_utc(entry.trashed_at_ms)?,
    })
}

/// The epoch milliseconds as the API tells a moment: an ISO-8601 UTC timestamp to the millisecond,
/// `2026-12-17T08:00:00.123Z`. The pages layer answers times as epoch milliseconds and the contract names no
/// date type on the wire, so the wire says ISO-8601 — and this is the one place that reads the number, with
/// no date crate behind it.
///
/// The range is the database's own: `timestamptz` runs 4713 BC to year 5,874,898, whose milliseconds fit an
/// `i64` with room to spare, so every value this service can be handed computes without reaching a wrap —
/// the refusals below stand for a number that came from somewhere else, never for a page's own time.
pub(crate) fn iso_utc(ms: i64) -> erris::Result<String> {
    let seconds = ms.checked_div_euclid(1000).ok_or_report("epoch milliseconds beyond counting")?;
    let millis = ms.checked_rem_euclid(1000).ok_or_report("epoch milliseconds beyond counting")?;
    let seconds_per_day: i64 = 86_400;
    let days = seconds.div_euclid(seconds_per_day);
    let second_of_day = seconds.rem_euclid(seconds_per_day);
    let (year, month, day) = civil_from_days(days)?;
    let hours = second_of_day.div_euclid(3600);
    let minutes = second_of_day.rem_euclid(3600).div_euclid(60);
    let second = second_of_day.rem_euclid(60);
    erris::Result::Ok(format!("{year:04}-{month:02}-{day:02}T{hours:02}:{minutes:02}:{second:02}.{millis:03}Z"))
}

/// Why a moment from the wire was refused: it is not written as the API writes moments.
#[derive(Debug, thiserror::Error)]
#[error("{0:?} is not a moment written as 2026-12-17T08:00:00.123Z")]
pub(crate) struct InvalidDate(pub(crate) String);

/// A moment as the API writes it — `2026-12-17T08:00:00.123Z`, exactly — as epoch milliseconds: the inverse of
/// [`iso_utc`]. Anything else is [`InvalidDate`], a 30th of February or an hour 24 included: the digits are read
/// by position, and the answer is written back through `iso_utc` and must give the same text.
pub(crate) fn epoch_ms(text: &str) -> erris::Result<i64> {
    // The tracked `Err`: this function answers an `erris::Result`, not the wire's std one.
    use erris::tracked::Err;
    let Some(ms) = epoch_ms_of(text) else {
        return Err(InvalidDate(text.to_owned()).into());
    };
    let written = iso_utc(ms)?;
    if written != text {
        return Err(InvalidDate(text.to_owned()).into());
    }
    erris::Result::Ok(ms)
}

/// The digits of `YYYY-MM-DDTHH:MM:SS.mmmZ` read by position into epoch milliseconds; `None` when a separator is
/// not where the form puts it or a digit is not an ASCII digit. Ranges are not checked here: [`epoch_ms`] checks
/// them by writing the answer back.
fn epoch_ms_of(text: &str) -> Option<i64> {
    let bytes = text.as_bytes();
    if bytes.len() != 24 {
        return None;
    }
    let separators = [(4, b'-'), (7, b'-'), (10, b'T'), (13, b':'), (16, b':'), (19, b'.'), (23, b'Z')];
    for (at, want) in separators {
        if bytes.get(at) != Some(&want) {
            return None;
        }
    }
    let number = |from: usize, to: usize| -> Option<i64> {
        let digits = bytes.get(from..to)?;
        let mut value: i64 = 0;
        for byte in digits {
            if !byte.is_ascii_digit() {
                return None;
            }
            value = value.checked_mul(10)?.checked_add(i64::from(byte.checked_sub(b'0')?))?;
        }
        Some(value)
    };
    let (year, month, day) = (number(0, 4)?, number(5, 7)?, number(8, 10)?);
    let (hour, minute, second, milli) = (number(11, 13)?, number(14, 16)?, number(17, 19)?, number(20, 23)?);
    let days = days_from_civil(year, month, day)?;
    days.checked_mul(86_400_000)?
        .checked_add(hour.checked_mul(3_600_000)?)?
        .checked_add(minute.checked_mul(60_000)?)?
        .checked_add(second.checked_mul(1000)?)?
        .checked_add(milli)
}

/// The days from 1970-01-01 to a UTC calendar day: Howard Hinnant's `days_from_civil`, the inverse of
/// [`civil_from_days`] from the same source; `None` on an overflow. A month or a day out of range is not refused
/// here: it lands on some other day, which [`epoch_ms`]'s write-back catches.
pub(crate) fn days_from_civil(year: i64, month: i64, day: i64) -> Option<i64> {
    // The year counts from March, so that February's leap day ends it.
    let year = if month <= 2 { year.checked_sub(1)? } else { year };
    let era = year.div_euclid(400);
    let year_of_era = year.rem_euclid(400);
    let month_from_march = if month > 2 { month.checked_sub(3)? } else { month.checked_add(9)? };
    let day_of_year =
        month_from_march.checked_mul(153)?.checked_add(2)?.div_euclid(5).checked_add(day)?.checked_sub(1)?;
    let day_of_era = year_of_era
        .checked_mul(365)?
        .checked_add(year_of_era.div_euclid(4))?
        .checked_sub(year_of_era.div_euclid(100))?
        .checked_add(day_of_year)?;
    era.checked_mul(146_097)?.checked_add(day_of_era)?.checked_sub(719_468)
}

/// An optional moment from the wire, read.
fn instant_of(text: Option<&str>) -> erris::Result<Option<i64>> {
    match text {
        None => erris::Result::Ok(None),
        Some(text) => erris::Result::Ok(Some(epoch_ms(text)?)),
    }
}

/// The UTC calendar day `days` steps from 1970-01-01 — negative steps included — as year, month and day:
/// Howard Hinnant's `civil_from_days`, the division into 400-year eras that calendar implementations run on
/// (dated under CC0 at <https://howardhinnant.github.io/date_algorithms.html>). Every intermediate value
/// this reaches from a database `timestamptz` is checked, so a number from anywhere else answers a refusal
/// rather than a wrap; the ranges the algorithm itself guarantees are noted where they hold.
pub(crate) fn civil_from_days(days: i64) -> erris::Result<(i64, i64, i64)> {
    // The algorithm counts from 0000-03-01, whose distance from 1970-01-01 is 719_468 days; an era is the
    // 146_097 days of a 400-year cycle. Euclidean division floors where the original's truncation shifts
    // negatives by one era first — the two land on the same `era`, and `day_of_era` stands in [0, 146_096].
    let shifted = days.checked_add(719_468).ok_or_report("days beyond any era")?;
    let era = shifted.div_euclid(146_097);
    let day_of_era = shifted.rem_euclid(146_097);
    // The year within the era, [0, 399], from the century skips: `doe - doe/1460 + doe/36524 - doe/146096`
    // over 365, all terms bounded by the era's length.
    let year_of_era = day_of_era
        .checked_sub(day_of_era.div_euclid(1460))
        .and_then(|walked| walked.checked_add(day_of_era.div_euclid(36_524)))
        .and_then(|walked| walked.checked_sub(day_of_era.div_euclid(146_096)))
        .ok_or_report("days beyond any era")?
        .div_euclid(365);
    // The day within that year, [0, 365]: the era's day less the years beneath it, leap days included.
    let day_of_year = day_of_era
        .checked_sub(
            year_of_era
                .checked_mul(365)
                .and_then(|plain| plain.checked_add(year_of_era.div_euclid(4)))
                .and_then(|leapt| leapt.checked_sub(year_of_era.div_euclid(100)))
                .ok_or_report("days beyond any era")?,
        )
        .ok_or_report("days beyond any era")?;
    // The March-based month, [0, 11], and the day, [1, 31]: `mp = (5*doy + 2)/153` walks a five-month
    // calendar whose months run 31, 30, 31, 30, 31 days; `(153*mp + 2)/5` is the days beneath it.
    let month_of_march = day_of_year
        .checked_mul(5)
        .and_then(|scaled| scaled.checked_add(2))
        .ok_or_report("days beyond any month")?
        .div_euclid(153);
    let day = day_of_year
        .checked_sub(
            month_of_march
                .checked_mul(153)
                .and_then(|span| span.checked_add(2))
                .ok_or_report("days beyond any month")?
                .div_euclid(5),
        )
        .and_then(|below| below.checked_add(1))
        .ok_or_report("days beyond any day")?;
    // March-based month to calendar month: 3..12 stay, January and February wrap from -9.
    let month =
        month_of_march.checked_add(if month_of_march < 10 { 3 } else { -9 }).ok_or_report("days beyond any month")?;
    let year = year_of_era
        .checked_add(era.checked_mul(400).ok_or_report("year beyond counting")?)
        .ok_or_report("year beyond counting")?;
    // The calendar year turns in March: January and February stand at the previous year's end.
    let year = if month <= 2 { year.checked_add(1).ok_or_report("year beyond counting")? } else { year };
    erris::Result::Ok((year, month, day))
}
