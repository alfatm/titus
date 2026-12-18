//! `AssetService` (`api/assets.graphql`): the upload (D-025). The body arrives as a stream and is bounded here,
//! while it is read — nothing else bounds a streamed body — then kept through [`crate::asset_store::keep`].

use crate::pages::answered;
use crate::{Caller, asset_store};
use async_trait::async_trait;
use erris::WrapReport;
use generated_api::generated::{
    ApiError,
    ApiResponse,
    Asset,
    AssetCreateInput,
    AssetServiceCreateCodes,
    AssetServiceService,
    ErrorCode,
    error,
    error_and_message,
    success,
};
use journal::ObjectStore;
use sqlx::PgPool;
use std::sync::Arc;
use treat::rpc::Narrow;
use treat::rpc::futures_util::AsyncReadExt;
use treat::rpc::server::RawRequest;

/// The upload service over `store` (the S3 store in the app, an in-memory one in the tests).
pub struct AssetsApi<S> {
    pool: PgPool,
    store: Arc<S>,
    max_bytes: u64,
}

impl<S> Clone for AssetsApi<S> {
    fn clone(&self) -> Self {
        Self { pool: self.pool.clone(), store: Arc::clone(&self.store), max_bytes: self.max_bytes }
    }
}

impl<S: ObjectStore> AssetsApi<S> {
    pub fn new(pool: PgPool, store: Arc<S>, max_bytes: u64) -> Self {
        Self { pool, store, max_bytes }
    }
}

#[async_trait]
impl<S: ObjectStore> AssetServiceService for AssetsApi<S> {
    type Ctx = Caller;

    async fn create(
        &self,
        ctx: &Caller,
        input: AssetCreateInput,
        body: RawRequest,
    ) -> Result<ApiResponse<Asset>, ApiError<AssetServiceCreateCodes>> {
        // The declared length is the first bound: a body that declares itself past the limit is refused
        // before a byte is read. A chunked request declares none, and the read bounds it there.
        let declared = body.content_length();
        let over_declared = declared.is_some_and(|length| length > self.max_bytes);
        if over_declared {
            return Err(too_large(self.max_bytes)).narrow();
        }
        // The read takes one byte past the limit, so a body over the limit reads one byte too many and is
        // refused; nothing else bounds a streamed body.
        let bound = self.max_bytes.checked_add(1);
        let Some(bound) = bound else {
            return Err(error(ErrorCode::internal_error)).narrow();
        };
        let mut reader = body.into_reader().take(bound);
        let mut bytes = Vec::new();
        let read = reader.read_to_end(&mut bytes).await.wrap_report("the upload's body did not arrive");
        let read = answered(read)?;
        let max = usize::try_from(self.max_bytes).wrap_report("the upload limit is past `usize`");
        let max = answered(max)?;
        let over_read = read > max;
        if over_read {
            return Err(too_large(self.max_bytes)).narrow();
        }
        let row = answered(asset_store::keep(&self.pool, &*self.store, ctx.member.id, &input.r#type, bytes).await)?;
        let size = u32::try_from(row.size).map(f64::from).wrap_report("the upload is past `u32`");
        let size = answered(size)?;
        let asset = Asset { id: row.id, size, media_type: row.media_type };
        Ok(success(asset))
    }
}

/// The refusal of a body over the limit: the message names the limit in bytes.
fn too_large(max: u64) -> ApiError<ErrorCode> {
    let message = format!("the file is larger than {max} bytes, the largest upload this install takes");
    error_and_message(ErrorCode::asset_too_large, message)
}
