//! `InstanceService` (`api/instance.graphql`): what the install is.

use async_trait::async_trait;
use generated_api::generated::{
    ApiError,
    ApiResponse,
    InstanceInfo,
    InstanceServiceInfoCodes,
    InstanceServiceService,
    success,
};

/// The service behind `/v1/api/instance/info`. It holds nothing: the answer comes from the build itself.
#[derive(Clone, Copy)]
pub struct Instance;

#[async_trait]
impl InstanceServiceService for Instance {
    async fn info(&self) -> Result<ApiResponse<InstanceInfo>, ApiError<InstanceServiceInfoCodes>> {
        Ok(success(InstanceInfo { version: env!("CARGO_PKG_VERSION").to_string() }))
    }
}
