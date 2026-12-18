//! `RecentService` (`api/recent.graphql`): each member's Recent pages (D-015). The list is read as the
//! caller — it is their own list, and no operation names another member. The open itself is not noted here:
//! the co-editing handshake ([`crate::collab_route`]) notes it when the member's editor connects to a page.

use crate::Caller;
use crate::pages::{answered, iso_utc, to_wire};
use async_trait::async_trait;
use generated_api::generated::{
    ApiError,
    ApiResponse,
    ErrorCode,
    RecentListInput,
    RecentPage,
    RecentServiceListCodes,
    RecentServiceService,
    error_and_message,
    success,
};
use sqlx::PgPool;
use treat::rpc::Narrow;

/// The Recent service: the pool the list lives on; the caller rides every operation as `Ctx`.
#[derive(Clone)]
pub struct Recent {
    pool: PgPool,
}

impl Recent {
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }
}

/// The pages one answer carries when the input names no limit: offidia's Recent holds thirty.
const DEFAULT_LIMIT: i32 = 30;

/// The most pages one answer carries, as a search's.
const MAX_LIMIT: i32 = 50;

#[async_trait]
impl RecentServiceService for Recent {
    type Ctx = Caller;

    async fn list(
        &self,
        ctx: &Caller,
        input: RecentListInput,
    ) -> Result<ApiResponse<Vec<RecentPage>>, ApiError<RecentServiceListCodes>> {
        let limit = input.limit.unwrap_or(DEFAULT_LIMIT);
        let in_range = (1..=MAX_LIMIT).contains(&limit);
        if !in_range {
            let message = format!("Recent answers 1 to 50 pages, not {limit}");
            return Err(error_and_message(ErrorCode::limit_out_of_range, message)).narrow();
        }
        let found = answered(pages::recent::list(&self.pool, ctx.member.id, i64::from(limit)).await)?;
        let wire = answered(wire_all(found))?;
        Ok(success(wire))
    }
}

/// The domain Recent rows into their wire shapes, one refusal anywhere answering the operation: every page
/// through the tree's own wire shape, every open time told as the ISO-8601 moment the contract names.
fn wire_all(found: Vec<pages::recent::Opened>) -> erris::Result<Vec<RecentPage>> {
    let mut wire = Vec::with_capacity(found.len());
    for opened in found {
        let one = RecentPage { page: to_wire(opened.page)?, opened_at: iso_utc(opened.opened_at_ms)? };
        wire.push(one);
    }
    erris::Result::Ok(wire)
}
