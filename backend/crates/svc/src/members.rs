//! `MembersService`: the workspace's read-only member list (D-029).

use crate::Caller;
use crate::pages::answered;
use async_trait::async_trait;
use generated_api::generated::{
    ApiError,
    ApiResponse,
    Member,
    MembersServiceListCodes,
    MembersServiceService,
    success,
};
use sqlx::PgPool;

#[derive(Clone)]
pub struct Members {
    pool: PgPool,
}

impl Members {
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }
}

#[async_trait]
impl MembersServiceService for Members {
    type Ctx = Caller;

    async fn list(&self, _ctx: &Caller) -> Result<ApiResponse<Vec<Member>>, ApiError<MembersServiceListCodes>> {
        let members = answered(auth::members::list(&self.pool).await)?;
        Ok(success(
            members
                .into_iter()
                .map(|member| {
                    Member { id: member.id.0, name: member.name, email: member.email, picture_url: member.picture_url }
                })
                .collect(),
        ))
    }
}
