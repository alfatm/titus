//! `DatabasesService` (`api/databases.graphql`): databases and their rows made, read and written (D-052). A database is
//! made as a page made with its content is (`page_fill`): its row, its mark and its first edit in one transaction,
//! under an id the caller drew. Rows are made so too, many at once, all or none, under the tree lock that counts them
//! against the database's limit. A row's values are set through its room, as one edit by the caller, as a to-do is
//! ticked (D-046). The rows are read from the tree and the copies of their values the journal keeps, in one query; what
//! a gallery's cards show of them (D-062) is read from their documents, as the index reads their text.
//!
//! What the browser sends is checked against the stored shape before anything is written, and written exactly as the
//! web editor writes it: what the server writes into a document is what [`model::values::read`] admits, and what the
//! client's reader reads.

use crate::Caller;
use crate::page_fill::FillRefused;
use crate::pages::{answered, iso_utc, to_wire};
use async_trait::async_trait;
use erris::{OkOrReport, WrapReport};
use futures_util::StreamExt;
use generated_api::generated::{
    ApiError,
    ApiResponse,
    DatabaseCreateInput,
    DatabaseRow,
    DatabaseRowsCreateInput,
    DatabaseRowsInput,
    DatabasesServiceCreateCodes,
    DatabasesServiceCreateRowFromTemplateCodes,
    DatabasesServiceCreateRowTemplateCodes,
    DatabasesServiceCreateRowsCodes,
    DatabasesServiceRowPreviewsCodes,
    DatabasesServiceRowTemplatesCodes,
    DatabasesServiceRowsCodes,
    DatabasesServiceService,
    DatabasesServiceSetValuesCodes,
    ErrorCode,
    Page as WirePage,
    PropertyType,
    RowFile,
    RowFileInput,
    RowFromTemplateCreateInput,
    RowPreview,
    RowPreviewsInput,
    RowTemplateCreateInput,
    RowTemplatesInput,
    RowValue,
    RowValueInput,
    RowValuesSetInput,
    error_and_message,
    success,
};
use model::id::{PageId, UserId};
use model::journal::{EditMeta, Journal};
use model::values::{
    FILE_LINK_MAX_CHARS,
    FILE_NAME_MAX_CHARS,
    FILE_TYPE_MAX_CHARS,
    FILES_MAX,
    FileRef,
    OPTIONS_MAX,
    PEOPLE_MAX,
    ROWS_MAX as RELATED_MAX,
    TEXT_MAX_CHARS,
    TITLE_ID,
    VALUES_MAX,
    Value,
    asset_of,
    file_size,
    is_file_link,
    is_file_name,
    is_file_type,
    is_id,
    read,
};
use pages::databases::ROWS_MAX;
use pages::filled::{Drawn, Placed};
use serde_json::Value as Json;
use sqlx::PgPool;
use std::collections::HashSet;
use std::sync::Arc;
use treat::rpc::Narrow;

/// The most rows one request makes.
pub(crate) const ROWS_MADE_MAX: usize = 200;
/// The most previews one request reads (D-062).
const PREVIEWS_MAX: usize = 100;
/// How many rows' documents one request of previews reads at once.
const PREVIEWS_AT_ONCE: usize = 8;
/// The most properties a database holds.
const PROPERTIES_MAX: usize = 100;
/// The most views a database holds.
const VIEWS_MAX: usize = 50;
/// The most options a property holds.
const PROPERTY_OPTIONS_MAX: usize = 500;
/// The longest name of a property, an option or a view, in characters.
const NAME_MAX_CHARS: usize = 200;
/// The longest prefix of a row number, in characters (D-058).
const PREFIX_MAX_CHARS: usize = 20;
/// The editor's colour names an option may wear, without `_bg` (`schema.ts`, `COLOR_NAMES`).
const OPTION_COLORS: [&str; 9] = ["gray", "brown", "orange", "yellow", "green", "blue", "purple", "pink", "red"];

/// Why a database or its rows were refused before anything was written.
#[derive(Debug, thiserror::Error)]
pub(crate) enum DatabaseRefused {
    /// A property or a view that does not fit the stored shape: what is wrong, and where.
    #[error("{0}")]
    Invalid(String),
    /// A value that does not fit the stored shape: the property, and what is wrong.
    #[error("{0}")]
    ValueInvalid(String),
    /// A request naming one row's id twice.
    #[error("row {0} is named twice")]
    RowTwice(PageId),
}

/// The databases service: the pool the tree lives on, and the rooms that write a row's values as one edit.
#[derive(Clone)]
pub struct Databases {
    pool: PgPool,
    rooms: Arc<collab::Rooms<journal::PgJournal<s3store::S3Store>>>,
}

impl Databases {
    pub fn new(pool: PgPool, rooms: Arc<collab::Rooms<journal::PgJournal<s3store::S3Store>>>) -> Self {
        Self { pool, rooms }
    }
}

#[async_trait]
impl DatabasesServiceService for Databases {
    type Ctx = Caller;

    async fn create(
        &self,
        ctx: &Caller,
        input: DatabaseCreateInput,
    ) -> Result<ApiResponse<WirePage>, ApiError<DatabasesServiceCreateCodes>> {
        // The limit on one edit from a browser binds: these are the client's bytes, as `createFilled` writes them.
        let max_edit = self.rooms.limits().max_update_bytes;
        let made = create_database(&self.pool, ctx.member.id, &input, max_edit, Drawn::DATABASE).await;
        let made = answered(made)?;
        crate::pages::tell_rows(&self.pool, &self.rooms, &[(input.parent_id.map(PageId), made)]).await;
        let page = answered(pages::get(&self.pool, made).await)?;
        Ok(success(answered(to_wire(page))?))
    }

    async fn rows(
        &self,
        _ctx: &Caller,
        input: DatabaseRowsInput,
    ) -> Result<ApiResponse<Vec<DatabaseRow>>, ApiError<DatabasesServiceRowsCodes>> {
        let ids: Option<Vec<PageId>> = input.ids.map(|ids| ids.into_iter().map(PageId).collect());
        let found = answered(pages::databases::rows(&self.pool, PageId(input.database_id), ids.as_deref()).await)?;
        Ok(success(answered(rows_to_wire(found))?))
    }

    async fn row_previews(
        &self,
        _ctx: &Caller,
        input: RowPreviewsInput,
    ) -> Result<ApiResponse<Vec<RowPreview>>, ApiError<DatabasesServiceRowPreviewsCodes>> {
        let count = input.ids.len();
        let fits = (1..=PREVIEWS_MAX).contains(&count);
        if !fits {
            let message = format!("a request reads 1 to {PREVIEWS_MAX} previews, not {count}");
            return Err(error_and_message(ErrorCode::limit_out_of_range, message)).narrow();
        }
        let mut asked: Vec<PageId> = Vec::with_capacity(count);
        for id in input.ids {
            let id = PageId(id);
            if !asked.contains(&id) {
                asked.push(id);
            }
        }
        // The rows that stand, as `rows` answers them: a database in the trash answers its own.
        let found = answered(pages::databases::rows_in_order(&self.pool, PageId(input.database_id), &asked).await)?;
        let journal = self.rooms.journal();
        let read = futures_util::stream::iter(found.into_iter().map(|row| row.id))
            .map(|id| async move { (id, preview_of(journal.as_ref(), id).await) })
            .buffered(PREVIEWS_AT_ONCE)
            .collect::<Vec<_>>()
            .await;
        let mut previews = Vec::with_capacity(read.len());
        for (id, outcome) in read {
            match outcome.into_std() {
                Ok(preview) => previews.push(preview_to_wire(id, preview)),
                Err(report) => tracing::warn!(page = %id, error = ?report, "a row's preview could not be read"),
            }
        }
        Ok(success(previews))
    }

    async fn create_rows(
        &self,
        ctx: &Caller,
        input: DatabaseRowsCreateInput,
    ) -> Result<ApiResponse<Vec<DatabaseRow>>, ApiError<DatabasesServiceCreateRowsCodes>> {
        let count = input.rows.len();
        let fits = (1..=ROWS_MADE_MAX).contains(&count);
        if !fits {
            let message = format!("a request makes 1 to {ROWS_MADE_MAX} rows, not {count}");
            return Err(error_and_message(ErrorCode::limit_out_of_range, message)).narrow();
        }
        let database = PageId(input.database_id);
        let max_edit = self.rooms.limits().max_update_bytes;
        let made = create_rows(&self.pool, ctx.member.id, &input, max_edit, ROWS_MAX).await;
        let made = answered(made)?;
        if !made.is_empty() {
            self.rooms.rows_changed(database, &made);
        }
        let ids: Vec<PageId> = input.rows.iter().map(|row| PageId(row.id)).collect();
        let rows = answered(pages::databases::rows_in_order(&self.pool, database, &ids).await)?;
        Ok(success(answered(rows_to_wire(rows))?))
    }

    async fn set_values(
        &self,
        ctx: &Caller,
        input: RowValuesSetInput,
    ) -> Result<ApiResponse<DatabaseRow>, ApiError<DatabasesServiceSetValuesCodes>> {
        let id = PageId(input.id);
        let checked = values_of(&input.values);
        let values = match checked {
            Ok(values) => values,
            Err(message) => return Err(error_and_message(ErrorCode::value_invalid, message)).narrow(),
        };
        // A write into the page, refused as a tick is: a page in the trash, or in a database there (restore it
        // first), and a page the tree never knew; then a page that is no row.
        let standing = answered(pages::standing(&self.pool, id).await)?;
        match standing {
            pages::Standing::Missing => {
                return Err(error_and_message(ErrorCode::not_found, format!("page {id} does not exist"))).narrow();
            }
            pages::Standing::Trashed => {
                let message = format!("page {id} is in the trash; restore it first");
                return Err(error_and_message(ErrorCode::page_trashed, message)).narrow();
            }
            pages::Standing::Open => {}
        }
        let database = answered(pages::databases::database_of(&self.pool, id).await)?;
        let Some(database) = database else {
            return Err(error_and_message(ErrorCode::not_found, format!("page {id} is no row of a database"))).narrow();
        };
        // The row's room writes them as one edit by the caller, deciding from the document it holds.
        let set = answered(self.rooms.set_values(id, ctx.member.id, values).await)?;
        match set {
            collab::ValuesSet::Written | collab::ValuesSet::Unchanged => {}
            collab::ValuesSet::Locked => {
                let message = format!("page {id} is locked; unlock it in the page first");
                return Err(error_and_message(ErrorCode::page_locked, message)).narrow();
            }
            collab::ValuesSet::TooLarge { limit } => {
                let message = format!("the values pass the limit of {limit} bytes on one edit");
                return Err(error_and_message(ErrorCode::value_invalid, message)).narrow();
            }
            collab::ValuesSet::TooMany => {
                let message = format!("page {id} would hold more than {VALUES_MAX} values");
                return Err(error_and_message(ErrorCode::value_invalid, message)).narrow();
            }
        }
        // The copy rode with the edit, in its own transaction: the row read now already holds it.
        let rows = answered(pages::databases::rows_in_order(&self.pool, database, &[id]).await)?;
        let row = rows.into_iter().next();
        let Some(row) = row else {
            let message = format!("page {id} left its database meanwhile");
            return Err(error_and_message(ErrorCode::not_found, message)).narrow();
        };
        Ok(success(answered(row_to_wire(row))?))
    }

    async fn row_templates(
        &self,
        _ctx: &Caller,
        input: RowTemplatesInput,
    ) -> Result<ApiResponse<Vec<WirePage>>, ApiError<DatabasesServiceRowTemplatesCodes>> {
        let kept = answered(pages::databases::row_templates(&self.pool, PageId(input.database_id)).await)?;
        let wire = kept.into_iter().map(to_wire).collect::<erris::Result<Vec<WirePage>>>();
        Ok(success(answered(wire)?))
    }

    async fn create_row_template(
        &self,
        ctx: &Caller,
        input: RowTemplateCreateInput,
    ) -> Result<ApiResponse<WirePage>, ApiError<DatabasesServiceCreateRowTemplateCodes>> {
        let id = PageId(input.id);
        let journal = self.rooms.journal();
        let made = crate::page_template::create_row_template(
            &self.pool,
            journal.as_ref(),
            ctx.member.id,
            id,
            PageId(input.database_id),
            input.from.map(PageId),
            input.title.as_deref(),
        )
        .await;
        answered(made)?;
        let page = answered(pages::get(&self.pool, id).await)?;
        Ok(success(answered(to_wire(page))?))
    }

    async fn create_row_from_template(
        &self,
        ctx: &Caller,
        input: RowFromTemplateCreateInput,
    ) -> Result<ApiResponse<DatabaseRow>, ApiError<DatabasesServiceCreateRowFromTemplateCodes>> {
        let checked = values_of(input.values.as_deref().unwrap_or_default());
        let values = match checked {
            Ok(values) => values,
            Err(message) => return Err(error_and_message(ErrorCode::value_invalid, message)).narrow(),
        };
        // A value that clears is none: the template's stands.
        let values: Vec<(String, Value)> =
            values.into_iter().filter_map(|(key, value)| value.map(|value| (key, value))).collect();
        let id = PageId(input.id);
        let database = PageId(input.database_id);
        let row = crate::page_template::RowFromTemplate {
            id,
            database,
            template: PageId(input.template_id),
            after: input.after_id.map(PageId),
            values: &values,
        };
        let journal = self.rooms.journal();
        answered(
            crate::page_template::create_row_from_template(&self.pool, journal.as_ref(), ctx.member.id, row).await,
        )?;
        self.rooms.rows_changed(database, &[id]);
        let rows = answered(pages::databases::rows_in_order(&self.pool, database, &[id]).await)?;
        let row = rows.into_iter().next();
        let Some(row) = row else {
            let message = format!("row {id} left its database meanwhile");
            return Err(error_and_message(ErrorCode::not_found, message)).narrow();
        };
        Ok(success(answered(row_to_wire(row))?))
    }
}

/// Makes the database `input` names, created by `by`, with its title, icon, properties and views as one first edit by
/// them no larger than `max_edit` bytes; a database of theirs already standing under its id is left as it is. `drawn`
/// says it is a database and how many rows a database it lands in may hold. Answers its id either way. Everything is
/// checked and the edit built before the transaction opens: a refusal writes nothing.
pub(crate) async fn create_database(
    pool: &PgPool,
    by: UserId,
    input: &DatabaseCreateInput,
    max_edit: usize,
    drawn: Drawn,
) -> erris::Result<PageId> {
    let id = PageId(input.id);
    let spec = new_database(input)?;
    let built = tokio::task::spawn_blocking(move || collab::database_update(&spec).map(|update| (spec, update)))
        .await
        .wrap_report(format_args!("database {id}: the building of its first edit did not finish"))?;
    let (spec, update) = built?;
    let past = update.as_ref().is_some_and(|update| update.len() > max_edit);
    if past {
        let message = format!("the properties and views pass the limit of {max_edit} bytes on one edit");
        return erris::Result::Err(DatabaseRefused::Invalid(message).into());
    }

    // The row and the first edit in one transaction: any `?` before the commit drops `tx`, which rolls back.
    let mut tx = pool.begin().await?;
    let parent = input.parent_id.map(PageId);
    let after = input.after_id.map(PageId);
    let placed = pages::filled::place_drawn(&mut tx, by, id, parent, after, drawn).await?;
    if placed == Placed::Standing {
        return erris::Result::Ok(id);
    }
    if let Some(update) = update.as_deref() {
        let title = model::title::title_copy(&spec.title);
        let icon = spec.icon.as_deref().and_then(model::icon::icon_copy);
        let meta = EditMeta {
            title: Some(&title),
            icon: Some(icon.as_deref()),
            values: None,
            restored_from: None,
            forwards: &[],
            comment: None,
        };
        journal::append_in(&mut tx, id, by, update, meta).await?;
    }
    tx.commit().await?;
    erris::Result::Ok(id)
}

/// One row to make, built: its first edit and the copy of its values that edit files.
struct BuiltRow {
    id: PageId,
    title: String,
    icon: Option<String>,
    update: Option<Vec<u8>>,
    values: Option<Json>,
}

/// Makes the rows `input` names under its database, created by `by`, each with its first edit no larger than
/// `max_edit` bytes, the database held to `rows_max` rows: all in one transaction, or none. A row of theirs already
/// standing under its id in the database is left as it is. Answers the ids it made, in order. Everything is checked and
/// every edit built before the transaction opens: a refusal writes nothing.
pub(crate) async fn create_rows(
    pool: &PgPool,
    by: UserId,
    input: &DatabaseRowsCreateInput,
    max_edit: usize,
    rows_max: usize,
) -> erris::Result<Vec<PageId>> {
    let database = PageId(input.database_id);
    let mut named: HashSet<PageId> = HashSet::with_capacity(input.rows.len());
    let mut specs: Vec<(PageId, collab::NewRowPage)> = Vec::with_capacity(input.rows.len());
    for (place, row) in input.rows.iter().enumerate() {
        let id = PageId(row.id);
        let fresh = named.insert(id);
        if !fresh {
            return erris::Result::Err(DatabaseRefused::RowTwice(id).into());
        }
        let title = title_of(row.title.as_deref().unwrap_or_default())?;
        let icon = icon_of(row.icon.as_deref())?;
        let checked = values_of(row.values.as_deref().unwrap_or_default());
        let values = match checked {
            std::result::Result::Ok(values) => values,
            std::result::Result::Err(message) => {
                let at = place.saturating_add(1);
                return erris::Result::Err(DatabaseRefused::ValueInvalid(format!("row {at}: {message}")).into());
            }
        };
        let values: Vec<(String, Value)> =
            values.into_iter().filter_map(|(key, value)| value.map(|value| (key, value))).collect();
        specs.push((id, collab::NewRowPage { title, icon, values }));
    }
    let built = tokio::task::spawn_blocking(move || {
        specs
            .into_iter()
            .map(|(id, spec)| {
                let update = collab::row_update(&spec);
                let values = match update.as_deref() {
                    Some(update) => collab::values_of(update)?,
                    None => None,
                };
                erris::Result::Ok(BuiltRow { id, title: spec.title, icon: spec.icon, update, values })
            })
            .collect::<erris::Result<Vec<BuiltRow>>>()
    })
    .await
    .wrap_report(format_args!("database {database}: the building of its rows' first edits did not finish"))?;
    let built = built?;
    let large = built.iter().position(|row| row.update.as_ref().is_some_and(|update| update.len() > max_edit));
    if let Some(place) = large {
        let at = place.saturating_add(1);
        let message = format!("row {at}: its first edit passes the limit of {max_edit} bytes on one edit");
        return erris::Result::Err(DatabaseRefused::ValueInvalid(message).into());
    }

    // The rows and their first edits in one transaction: any `?` before the commit drops `tx`, which rolls back.
    let ids: Vec<PageId> = built.iter().map(|row| row.id).collect();
    let after = input.after_id.map(PageId);
    let mut tx = pool.begin().await?;
    let made = pages::databases::place_rows(&mut tx, by, database, after, &ids, rows_max).await?;
    let made_set: HashSet<PageId> = made.iter().copied().collect();
    for row in &built {
        let fresh = made_set.contains(&row.id);
        let Some(update) = row.update.as_deref().filter(|_| fresh) else {
            continue;
        };
        let title = model::title::title_copy(&row.title);
        let icon = row.icon.as_deref().and_then(model::icon::icon_copy);
        let meta = EditMeta {
            title: Some(&title),
            icon: Some(icon.as_deref()),
            values: Some(row.values.as_ref()),
            restored_from: None,
            forwards: &[],
            comment: None,
        };
        journal::append_in(&mut tx, row.id, by, update, meta).await?;
    }
    tx.commit().await?;
    erris::Result::Ok(made)
}

/// A title as the document is to hold it: one line, as `setHeader` writes one, at most 500 characters.
fn title_of(raw: &str) -> erris::Result<String> {
    let title = crate::pages::one_line(raw);
    let long = title.chars().count() > model::title::TITLE_MAX_CHARS;
    if long {
        return erris::Result::Err(FillRefused::TitleTooLong.into());
    }
    erris::Result::Ok(title)
}

/// An icon as the tree keeps it, blank meaning none; one the editor would not store is refused.
fn icon_of(raw: Option<&str>) -> erris::Result<Option<String>> {
    let Some(raw) = raw else {
        return erris::Result::Ok(None);
    };
    let kept = model::icon::icon_copy(raw);
    let blank = crate::pages::editor_trim(raw).is_empty();
    match (kept, blank) {
        (Some(icon), _) => erris::Result::Ok(Some(icon)),
        (None, true) => erris::Result::Ok(None),
        (None, false) => erris::Result::Err(FillRefused::IconInvalid.into()),
    }
}

/// A name of a property, an option or a view: one line, at most [`NAME_MAX_CHARS`] characters; `what` names it in the
/// refusal.
fn name_of(raw: &str, what: &str) -> Result<String, String> {
    let name = crate::pages::one_line(raw);
    let long = name.chars().count() > NAME_MAX_CHARS;
    if long {
        return Err(format!("{what}: a name holds at most {NAME_MAX_CHARS} characters"));
    }
    Ok(name)
}

/// An id of a property, an option or a view, new among `taken`; `what` names it in the refusal.
fn id_of(id: &str, taken: &mut HashSet<String>, what: &str) -> Result<String, String> {
    if !is_id(id) {
        return Err(format!("{what} {id:?}: an id is 1 to 64 letters, digits, `_` or `-`"));
    }
    let fresh = taken.insert(id.to_owned());
    if !fresh {
        return Err(format!("{what} {id:?}: the id is given twice"));
    }
    Ok(id.to_owned())
}

/// The wire's database as its first edit is to write it, each part checked against the stored shape.
fn new_database(input: &DatabaseCreateInput) -> erris::Result<collab::NewDatabase> {
    let title = title_of(&input.title)?;
    let icon = icon_of(input.icon.as_deref())?;
    let checked = name_of(input.title_name.as_deref().unwrap_or_default(), "the title's column")
        .and_then(|title_name| shape_of(input).map(|(properties, views)| (title_name, properties, views)));
    match checked {
        std::result::Result::Ok((title_name, properties, views)) => {
            erris::Result::Ok(collab::NewDatabase { title, icon, title_name, properties, views })
        }
        std::result::Result::Err(message) => erris::Result::Err(DatabaseRefused::Invalid(message).into()),
    }
}

/// The properties and views of `input` as the stored shape holds them, or what is wrong with them.
fn shape_of(input: &DatabaseCreateInput) -> Result<(Vec<collab::NewProperty>, Vec<collab::NewView>), String> {
    if input.properties.len() > PROPERTIES_MAX {
        return Err(format!("a database holds at most {PROPERTIES_MAX} properties"));
    }
    if input.views.len() > VIEWS_MAX {
        return Err(format!("a database holds at most {VIEWS_MAX} views"));
    }
    // The title column's id is no property's: its entry only renames the column, and carries no type.
    let mut property_ids: HashSet<String> = HashSet::from([TITLE_ID.to_owned()]);
    let mut properties: Vec<collab::NewProperty> = Vec::with_capacity(input.properties.len());
    for property in &input.properties {
        let id = id_of(&property.id, &mut property_ids, "property")?;
        let what = format!("property {id:?}");
        let name = name_of(&property.name, &what)?;
        let kind = property.r#type;
        let format = match property.format {
            None => None,
            Some(format) if kind == PropertyType::Number => Some(treat::rpc::WireEnum::as_str(format).to_owned()),
            Some(_) => return Err(format!("{what}: only a number has a format")),
        };
        let prefix = prefix_of(property.prefix.as_deref(), kind, &what)?;
        let given = property.options.as_deref().unwrap_or_default();
        let keeps_options = matches!(kind, PropertyType::Select | PropertyType::MultiSelect | PropertyType::Status);
        if !given.is_empty() && !keeps_options {
            return Err(format!("{what}: only a select, a multi-select or a status has options"));
        }
        if given.len() > PROPERTY_OPTIONS_MAX {
            return Err(format!("{what}: a property holds at most {PROPERTY_OPTIONS_MAX} options"));
        }
        let status = kind == PropertyType::Status;
        let mut option_ids: HashSet<String> = HashSet::with_capacity(given.len());
        let mut options: Vec<collab::NewOption> = Vec::with_capacity(given.len());
        for option in given {
            let option_id = id_of(&option.id, &mut option_ids, &format!("{what}: option"))?;
            let option_what = format!("{what}: option {option_id:?}");
            let option_name = name_of(&option.name, &option_what)?;
            let color = match option.color.as_deref() {
                None => None,
                Some(color) if OPTION_COLORS.contains(&color) => Some(color.to_owned()),
                Some(color) => return Err(format!("{option_what}: {color:?} is none of the editor's colours")),
            };
            let group = match (option.group, status) {
                (None, false) => None,
                (None, true) => Some("todo".to_owned()),
                (Some(group), true) => Some(treat::rpc::WireEnum::as_str(group).to_owned()),
                (Some(_), false) => return Err(format!("{option_what}: only a status's option has a group")),
            };
            options.push(collab::NewOption { id: option_id, name: option_name, color, group });
        }
        let kind = treat::rpc::WireEnum::as_str(kind).to_owned();
        properties.push(collab::NewProperty { id, name, kind, format, prefix, options });
    }
    let mut view_ids: HashSet<String> = HashSet::with_capacity(input.views.len());
    let mut views: Vec<collab::NewView> = Vec::with_capacity(input.views.len());
    for view in &input.views {
        let id = id_of(&view.id, &mut view_ids, "view")?;
        let what = format!("view {id:?}");
        let name = name_of(&view.name, &what)?;
        let group = match view.group.as_deref() {
            None => None,
            Some(group) => {
                let given = group != TITLE_ID && property_ids.contains(group);
                if !given {
                    return Err(format!("{what}: it is grouped by {group:?}, which is no property given"));
                }
                Some(group.to_owned())
            }
        };
        let kind = treat::rpc::WireEnum::as_str(view.kind).to_owned();
        views.push(collab::NewView { id, name, kind, group });
    }
    Ok((properties, views))
}

/// A row number's prefix (D-058) as the document is to hold it: absent or empty is none; only a row number has one, of
/// at most [`PREFIX_MAX_CHARS`] characters, with no blank at either end and no control character.
fn prefix_of(prefix: Option<&str>, kind: PropertyType, what: &str) -> Result<Option<String>, String> {
    let Some(prefix) = prefix.filter(|prefix| !prefix.is_empty()) else {
        return Ok(None);
    };
    if kind != PropertyType::RowNumber {
        return Err(format!("{what}: only a row number has a prefix"));
    }
    if prefix.chars().count() > PREFIX_MAX_CHARS {
        return Err(format!("{what}: a prefix holds at most {PREFIX_MAX_CHARS} characters"));
    }
    if prefix.trim() != prefix {
        return Err(format!("{what}: a prefix has no blank at either end"));
    }
    if prefix.chars().any(char::is_control) {
        return Err(format!("{what}: a prefix holds no control character"));
    }
    Ok(Some(prefix.to_owned()))
}

/// The wire's values as the document is to hold them, each set to its value or cleared (`None`), in the order given,
/// or what is wrong with them: at most [`VALUES_MAX`], each property once, each value as [`value_of`] checks it.
pub(crate) fn values_of(input: &[RowValueInput]) -> Result<Vec<(String, Option<Value>)>, String> {
    if input.len() > VALUES_MAX {
        return Err(format!("a row holds at most {VALUES_MAX} values, not {}", input.len()));
    }
    let mut named: HashSet<&str> = HashSet::with_capacity(input.len());
    let mut values: Vec<(String, Option<Value>)> = Vec::with_capacity(input.len());
    for value in input {
        let key = value.property_id.as_str();
        let fresh = named.insert(key);
        if !fresh {
            return Err(format!("property {key:?}: named twice"));
        }
        let checked = value_of(value);
        match checked {
            Ok(read) => values.push((key.to_owned(), read)),
            Err(why) => return Err(format!("property {key:?}: {why}")),
        }
    }
    Ok(values)
}

/// One wire value as the document is to hold it: `None` clears (no field set, an empty text or list, `checked:
/// false`); otherwise exactly a value [`read`] admits under its property's id, or what is wrong with it.
fn value_of(input: &RowValueInput) -> Result<Option<Value>, String> {
    let key = input.property_id.as_str();
    if !is_id(key) || key == TITLE_ID {
        return Err("no property's id: 1 to 64 letters, digits, `_` or `-`, and never `title`".to_owned());
    }
    let dated = input.date.is_some() || input.date_end.is_some();
    let kinds = [
        input.text.is_some(),
        input.number.is_some(),
        input.checked.is_some(),
        input.options.is_some(),
        dated,
        input.people.is_some(),
        input.rows.is_some(),
        input.files.is_some(),
    ];
    let set = kinds.iter().filter(|set| **set).count();
    if set > 1 {
        return Err("fields of two kinds".to_owned());
    }
    let value = if let Some(text) = &input.text {
        text_of(text)?
    } else if let Some(number) = input.number {
        if !number.is_finite() {
            return Err("a number that is not finite".to_owned());
        }
        Some(Value::Number(number))
    } else if let Some(checked) = input.checked {
        checked.then_some(Value::Check)
    } else if let Some(options) = &input.options {
        options_of(options)?
    } else if dated {
        let Some(date) = input.date.clone() else {
            return Err("`dateEnd` without a `date`".to_owned());
        };
        Some(Value::Date { date, end: input.date_end.clone() })
    } else if let Some(people) = &input.people {
        people_of(people)?
    } else if let Some(rows) = &input.rows {
        rows_of(rows)?
    } else if let Some(files) = &input.files {
        files_of(files)?
    } else {
        None
    };
    // What is written is exactly what the reader admits: a value it would not read back is refused here, never written.
    let Some(value) = value else {
        return Ok(None);
    };
    let admitted = read(key, &value.to_json());
    if admitted.as_ref() != Some(&value) {
        let why = match value {
            Value::Date { .. } => "a date is a wall clock that exists: `2026-12-25` or `2026-12-25T09:30`",
            _ => "a value the stored shape does not allow",
        };
        return Err(why.to_owned());
    }
    Ok(Some(value))
}

/// A text value: empty clears; at most [`TEXT_MAX_CHARS`] characters, no control character but a line break or a tab.
fn text_of(text: &str) -> Result<Option<Value>, String> {
    if text.is_empty() {
        return Ok(None);
    }
    let control = text.chars().any(|c| c.is_control() && c != '\n' && c != '\t');
    if control {
        return Err("a text holds no control character but a line break or a tab".to_owned());
    }
    let long = text.chars().count() > TEXT_MAX_CHARS;
    if long {
        return Err(format!("a text holds at most {TEXT_MAX_CHARS} characters"));
    }
    Ok(Some(Value::Text(text.to_owned())))
}

/// An options value: none clears; at most [`OPTIONS_MAX`] ids, each an id and named once.
fn options_of(options: &[String]) -> Result<Option<Value>, String> {
    if options.is_empty() {
        return Ok(None);
    }
    if options.len() > OPTIONS_MAX {
        return Err(format!("at most {OPTIONS_MAX} options"));
    }
    let mut named: HashSet<&str> = HashSet::with_capacity(options.len());
    for option in options {
        if !is_id(option) {
            return Err(format!("option {option:?} is no id"));
        }
        let fresh = named.insert(option.as_str());
        if !fresh {
            return Err(format!("option {option:?} named twice"));
        }
    }
    Ok(Some(Value::Options(options.to_vec())))
}

/// A people value: none clears; at most [`PEOPLE_MAX`] members, each named once.
fn people_of(people: &[uuid::Uuid]) -> Result<Option<Value>, String> {
    if people.is_empty() {
        return Ok(None);
    }
    if people.len() > PEOPLE_MAX {
        return Err(format!("at most {PEOPLE_MAX} people"));
    }
    let mut named: HashSet<uuid::Uuid> = HashSet::with_capacity(people.len());
    for member in people {
        let fresh = named.insert(*member);
        if !fresh {
            return Err(format!("member {member} named twice"));
        }
    }
    Ok(Some(Value::People(people.iter().copied().map(UserId).collect())))
}

/// A relation's value (D-055): none clears; at most [`RELATED_MAX`] rows, each named once. Whether each stands, and in
/// which database, is not asked: a relation keeps a row in the trash, and the browser reads what it names.
fn rows_of(rows: &[uuid::Uuid]) -> Result<Option<Value>, String> {
    if rows.is_empty() {
        return Ok(None);
    }
    if rows.len() > RELATED_MAX {
        return Err(format!("at most {RELATED_MAX} rows"));
    }
    let mut named: HashSet<uuid::Uuid> = HashSet::with_capacity(rows.len());
    for row in rows {
        let fresh = named.insert(*row);
        if !fresh {
            return Err(format!("row {row} named twice"));
        }
    }
    Ok(Some(Value::Rows(rows.iter().copied().map(PageId).collect())))
}

/// A files value (D-059): none clears; at most [`FILES_MAX`] files, in order, each as [`file_of`] checks it. The same
/// `src` may stand twice, under two names. Whether an uploaded file stands is not asked: it is seen where it is read.
fn files_of(files: &[RowFileInput]) -> Result<Option<Value>, String> {
    if files.is_empty() {
        return Ok(None);
    }
    if files.len() > FILES_MAX {
        return Err(format!("at most {FILES_MAX} files"));
    }
    let mut read: Vec<FileRef> = Vec::with_capacity(files.len());
    for (at, file) in files.iter().enumerate() {
        let checked = file_of(file);
        match checked {
            Ok(file) => read.push(file),
            Err(why) => return Err(format!("file {}: {why}", at.saturating_add(1))),
        }
    }
    Ok(Some(Value::Files(read)))
}

/// One file of a files value: an upload's `asset:` or a link's address; its name one line, as a title's (each run of
/// control characters one space), never blank, at most [`FILE_NAME_MAX_CHARS`] characters; a type and a size for an
/// upload alone.
fn file_of(file: &RowFileInput) -> Result<FileRef, String> {
    let uploaded = asset_of(&file.src).is_some();
    if !uploaded && !is_file_link(&file.src) {
        return Err(format!(
            "a source is `asset:` and 64 lower-case hex digits, or an `http://` or `https://` address of at most \
             {FILE_LINK_MAX_CHARS} characters with no blank"
        ));
    }
    let name = crate::pages::one_line(&file.name);
    if !is_file_name(&name) {
        return Err(format!("a name holds 1 to {FILE_NAME_MAX_CHARS} characters and is not blank"));
    }
    let media_type = match &file.r#type {
        None => None,
        Some(_) if !uploaded => return Err("a link has no type".to_owned()),
        Some(media_type) if !is_file_type(media_type) => {
            return Err(format!("a type holds 1 to {FILE_TYPE_MAX_CHARS} characters and no control character"));
        }
        Some(media_type) => Some(media_type.clone()),
    };
    let size = match file.size {
        None => None,
        Some(_) if !uploaded => return Err("a link has no size".to_owned()),
        Some(bytes) => {
            match file_size(bytes) {
                Some(size) => Some(size),
                None => return Err("a size is a whole number of bytes from 0".to_owned()),
            }
        }
    };
    Ok(FileRef { src: file.src.clone(), name, media_type, size })
}

/// The rows into their wire shape, one refusal anywhere answering the operation.
fn rows_to_wire(rows: Vec<pages::databases::Row>) -> erris::Result<Vec<DatabaseRow>> {
    rows.into_iter().map(row_to_wire).collect()
}

/// One row into its wire shape: the times told, the copy of its values read value by value, by property id.
fn row_to_wire(row: pages::databases::Row) -> erris::Result<DatabaseRow> {
    let mut values: Vec<RowValue> = Vec::new();
    if let Some(text) = row.values.as_deref() {
        let copy: Json = serde_json::from_str(text).wrap_report(format_args!("row {}: its copy is no JSON", row.id))?;
        let object = copy.as_object().ok_or_report(format_args!("row {}: its copy is no object", row.id))?;
        let mut keys: Vec<&String> = object.keys().collect();
        keys.sort();
        for key in keys {
            let value = object.get(key.as_str()).and_then(|json| read(key, json));
            if let Some(value) = value {
                values.push(value_to_wire(key, value));
            }
        }
    }
    erris::Result::Ok(DatabaseRow {
        id: row.id.0,
        title: row.title,
        icon: row.icon,
        position: row.position,
        number: i32::try_from(row.number).wrap_report(format_args!("row {}: its number passes the wire's", row.id))?,
        created_by: row.created_by.0,
        created_at: iso_utc(row.created_at_ms)?,
        edited_by: row.edited_by.0,
        edited_at: iso_utc(row.edited_at_ms)?,
        values,
    })
}

/// One value into its wire shape: the fields of its kind set, every other absent.
fn value_to_wire(key: &str, value: Value) -> RowValue {
    let mut wire = RowValue {
        property_id: key.to_owned(),
        text: None,
        number: None,
        checked: None,
        options: None,
        date: None,
        date_end: None,
        people: None,
        rows: None,
        files: None,
    };
    match value {
        Value::Text(text) => wire.text = Some(text),
        Value::Number(number) => wire.number = Some(number),
        Value::Check => wire.checked = Some(true),
        Value::Options(options) => wire.options = Some(options),
        Value::Date { date, end } => {
            wire.date = Some(date);
            wire.date_end = end;
        }
        Value::People(people) => wire.people = Some(people.into_iter().map(|member| member.0).collect()),
        Value::Rows(rows) => wire.rows = Some(rows.into_iter().map(|row| row.0).collect()),
        Value::Files(files) => wire.files = Some(files.into_iter().map(file_to_wire).collect()),
    }
    wire
}

/// One file of a files value into its wire shape.
/// The preview of the page `id` (D-062), read from its stored edits as the index reads its text.
async fn preview_of<J: Journal>(journal: &J, id: PageId) -> erris::Result<search::preview::Preview> {
    let updates = journal.load(id).await?;
    let doc = search::text::document(&updates)?;
    erris::Result::Ok(search::preview::preview(&doc))
}

fn preview_to_wire(id: PageId, preview: search::preview::Preview) -> RowPreview {
    let search::preview::Preview { cover, cover_pos, image, text } = preview;
    RowPreview { id: id.0, cover, cover_pos, image, text }
}

fn file_to_wire(file: FileRef) -> RowFile {
    // A size is at most 2^53 - 1, which a float holds exactly.
    #[expect(clippy::cast_precision_loss, reason = "a size of at most 2^53 - 1, held exactly")]
    let size = file.size.map(|size| size as f64);
    RowFile { src: file.src, name: file.name, r#type: file.media_type, size }
}
