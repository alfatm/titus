//! `SessionService` (`api/session.graphql`): who the caller is. The service holds nothing — the answer is
//! the member the request's cookie resolved to, and the guard is the resolver itself.

use crate::Caller;
use async_trait::async_trait;
use generated_api::generated::{
    ApiError,
    ApiResponse,
    Member,
    SessionServiceService,
    SessionServiceWhoamiCodes,
    success,
};

#[derive(Clone, Copy)]
pub struct Session;

#[async_trait]
impl SessionServiceService for Session {
    type Ctx = Caller;

    async fn whoami(&self, ctx: &Caller) -> Result<ApiResponse<Member>, ApiError<SessionServiceWhoamiCodes>> {
        let member = &ctx.member;
        Ok(success(Member {
            id: member.id.0,
            name: member.name.clone(),
            email: member.email.clone(),
            picture_url: member.picture_url.clone(),
        }))
    }
}
