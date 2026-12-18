//! `InstanceService` (`api/instance.graphql`): what the install is — its version, and the upload limit (D-025)
//! the browser reads to refuse a too-big file before sending it.

use async_trait::async_trait;
use generated_api::generated::{
    ApiError,
    ApiResponse,
    ErrorCode,
    InstanceInfo,
    InstanceServiceInfoCodes,
    InstanceServiceService,
    error,
    success,
};
use treat::rpc::Narrow;

/// The service behind `/v1/api/instance/info`: the build's own version and the install's upload limit.
#[derive(Clone, Copy)]
pub struct Instance {
    upload_max_bytes: u64,
}

impl Instance {
    pub fn new(upload_max_bytes: u64) -> Self {
        Self { upload_max_bytes }
    }
}

#[async_trait]
impl InstanceServiceService for Instance {
    async fn info(&self) -> Result<ApiResponse<InstanceInfo>, ApiError<InstanceServiceInfoCodes>> {
        // A u64 up to 1 GiB is exact in `f64`; the conversion goes through `u32` without a lossy cast, and a
        // limit past `u32` is the server's own failure, never a wrong number on the wire.
        let size = u32::try_from(self.upload_max_bytes);
        let Ok(size) = size else {
            return Err(error(ErrorCode::internal_error)).narrow();
        };
        let info = InstanceInfo { version: env!("CARGO_PKG_VERSION").to_string(), upload_max_bytes: f64::from(size) };
        Ok(success(info))
    }
}
