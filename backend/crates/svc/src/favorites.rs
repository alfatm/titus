//! `FavoritesService` (`api/favorites.graphql`): each member's Favorites (D-015). Everything is read and
//! written as the caller — it is their own list, and no operation names another member. Each write answers
//! the caller's list after the change, as `list` answers it.

use crate::Caller;
use crate::pages::{answered, to_wire};
use async_trait::async_trait;
use generated_api::generated::{
    ApiError,
    ApiResponse,
    FavoriteSetInput,
    FavoriteSetPlaceInput,
    FavoritesServiceListCodes,
    FavoritesServiceService,
    FavoritesServiceSetCodes,
    FavoritesServiceSetPlaceCodes,
    Page as WirePage,
    success,
};
use model::id::PageId;
use sqlx::PgPool;

/// The Favorites service: the pool the list lives on; the caller rides every operation as `Ctx`.
#[derive(Clone)]
pub struct Favorites {
    pool: PgPool,
}

impl Favorites {
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }
}

#[async_trait]
impl FavoritesServiceService for Favorites {
    type Ctx = Caller;

    async fn list(&self, ctx: &Caller) -> Result<ApiResponse<Vec<WirePage>>, ApiError<FavoritesServiceListCodes>> {
        let found = answered(pages::favorites::list(&self.pool, ctx.member.id).await)?;
        let wire = answered(wire_all(found))?;
        Ok(success(wire))
    }

    async fn set(
        &self,
        ctx: &Caller,
        input: FavoriteSetInput,
    ) -> Result<ApiResponse<Vec<WirePage>>, ApiError<FavoritesServiceSetCodes>> {
        answered(pages::favorites::set(&self.pool, ctx.member.id, PageId(input.page_id), input.favorite).await)?;
        let found = answered(pages::favorites::list(&self.pool, ctx.member.id).await)?;
        let wire = answered(wire_all(found))?;
        Ok(success(wire))
    }

    async fn set_place(
        &self,
        ctx: &Caller,
        input: FavoriteSetPlaceInput,
    ) -> Result<ApiResponse<Vec<WirePage>>, ApiError<FavoritesServiceSetPlaceCodes>> {
        answered(
            pages::favorites::set_place(&self.pool, ctx.member.id, PageId(input.page_id), input.after_id.map(PageId))
                .await,
        )?;
        let found = answered(pages::favorites::list(&self.pool, ctx.member.id).await)?;
        let wire = answered(wire_all(found))?;
        Ok(success(wire))
    }
}

/// The domain pages into their wire shapes, one refusal anywhere answering the operation: every page through
/// the tree's own wire shape.
fn wire_all(found: Vec<pages::Page>) -> erris::Result<Vec<WirePage>> {
    let mut wire = Vec::with_capacity(found.len());
    for page in found {
        wire.push(to_wire(page)?);
    }
    erris::Result::Ok(wire)
}
