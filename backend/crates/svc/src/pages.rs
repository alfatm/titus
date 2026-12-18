//! `PagesService` (`api/pages.graphql`): the page tree carried to members. The service holds only the pool;
//! the member behind the session arrives as the [`Caller`], and every operation runs as them — there are no
//! permissions, everyone may do everything (D-002). The creator recorded at creation is the one thing an
//! operation never takes from the caller's word: it is read off the session (D-012). The search reads the
//! tree's titles and the search index, and answers pages in the same shape as the tree.
//!
//! One wire shape for every `pages` failure: [`classify`] reads the typed [`pages::Error`] out of the report
//! and names the registry code for it; anything underneath that no domain error explains is the server's own
//! failure, `internal_error`, said on the log where a maintainer can find it.

use crate::Caller;
use async_trait::async_trait;
use erris::{OkOrReport, WrapReport};
use generated_api::generated::{
    ApiError,
    ApiResponse,
    BlockHit,
    ErrorCode,
    Page as WirePage,
    PageAuthor,
    PageCreateInput,
    PageDeleteInput,
    PageGetInput,
    PageHit,
    PageRestoreInput,
    PageSearchInput,
    PageSearchResult,
    PageSetPlaceInput,
    PagesServiceCreateCodes,
    PagesServiceDeleteCodes,
    PagesServiceGetCodes,
    PagesServiceRestoreCodes,
    PagesServiceSearchCodes,
    PagesServiceService,
    PagesServiceSetPlaceCodes,
    PagesServiceTrashCodes,
    PagesServiceTreeCodes,
    SnippetPart,
    TrashedPage as WireTrashedPage,
    error,
    error_and_message,
    success,
};
use model::id::PageId;
use sqlx::PgPool;
use treat::ApiErrorCode;
use treat::rpc::{Narrow, Undeclared, WireEnum};

/// The pages service: the pool the tree lives on; the caller rides every guarded operation as `Ctx`.
#[derive(Clone)]
pub struct Pages {
    pool: PgPool,
}

impl Pages {
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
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
        Ok(success(answered(to_wire(created))?))
    }

    async fn set_place(
        &self,
        _ctx: &Caller,
        input: PageSetPlaceInput,
    ) -> Result<ApiResponse<WirePage>, ApiError<PagesServiceSetPlaceCodes>> {
        let id = PageId(input.id);
        answered(pages::move_to(&self.pool, id, input.parent_id.map(PageId), input.after_id.map(PageId)).await)?;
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
        let page = answered(pages::get(&self.pool, id).await)?;
        Ok(success(answered(to_wire(page))?))
    }

    async fn restore(
        &self,
        _ctx: &Caller,
        input: PageRestoreInput,
    ) -> Result<ApiResponse<WirePage>, ApiError<PagesServiceRestoreCodes>> {
        let id = PageId(input.id);
        answered(pages::restore(&self.pool, id).await)?;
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
        let ask = search::query::Ask {
            query: &input.query,
            titles_only: input.titles_only.unwrap_or(false),
            under: input.under_id.map(PageId),
            limit: input.limit.map(i64::from),
        };
        let found = answered(search::query::search(&self.pool, &ask).await)?;
        Ok(success(answered(found_to_wire(found))?))
    }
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
fn to_wire(page: pages::Page) -> erris::Result<WirePage> {
    erris::Result::Ok(WirePage {
        id: page.id.0,
        parent_id: page.parent_id.map(|parent_id| parent_id.0),
        position: page.position,
        title: page.title,
        icon: page.icon,
        created_by: PageAuthor { id: page.created_by.0, name: page.created_by_name },
        created_at: iso_utc(page.created_at_ms)?,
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
                BlockHit { block_id: block.block_id, snippet: block.snippet.into_iter().map(part_to_wire).collect() }
            })
            .collect();
        pages.push(PageHit {
            page: to_wire(hit.page)?,
            title_parts: hit.title_parts.into_iter().map(part_to_wire).collect(),
            blocks,
        });
    }
    let total = i32::try_from(found.total).wrap_report("the total does not fit the wire's Int")?;
    erris::Result::Ok(PageSearchResult { pages, total })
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
