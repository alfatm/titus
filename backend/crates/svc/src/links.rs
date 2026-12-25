//! `LinksService` (`api/links.graphql`): a web page's preview for a bookmark (D-042). The page is read by
//! [`linkpreview`]; its pictures are kept here, through [`crate::asset_store::keep`], when the bytes are a picture.

use crate::{Caller, asset_store};
use async_trait::async_trait;
use generated_api::generated::{
    ApiError,
    ApiResponse,
    ErrorCode,
    LinkPreview,
    LinkPreviewInput,
    LinksServicePreviewCodes,
    LinksServiceService,
    error_and_message,
    success,
};
use journal::ObjectStore;
use sqlx::PgPool;
use std::sync::Arc;
use treat::rpc::Narrow;

/// The links service over `store` (the S3 store in the app, an in-memory one in the tests). `reader` is `None`
/// when the install turned previews off (`TITUS_LINK_PREVIEWS=false`).
pub struct Links<S> {
    pool: PgPool,
    store: Arc<S>,
    reader: Option<Arc<linkpreview::Reader>>,
    /// The install's upload bound: no picture larger is kept.
    max_bytes: u64,
}

impl<S> Clone for Links<S> {
    fn clone(&self) -> Self {
        Self {
            pool: self.pool.clone(),
            store: Arc::clone(&self.store),
            reader: self.reader.clone(),
            max_bytes: self.max_bytes,
        }
    }
}

impl<S: ObjectStore> Links<S> {
    pub fn new(pool: PgPool, store: Arc<S>, reader: Option<Arc<linkpreview::Reader>>, max_bytes: u64) -> Self {
        Self { pool, store, reader, max_bytes }
    }

    /// `picture` kept as an asset the caller uploaded, as `asset:<id>`; `None` when its bytes are no picture the
    /// server serves as one, whatever the site claimed, or are more than an upload may hold; and when it could not
    /// be kept, which the log says: the page's texts stand without it.
    async fn keep(&self, ctx: &Caller, picture: Option<linkpreview::Picture>) -> Option<String> {
        let picture = picture?;
        let media = asset_store::media_type(&picture.claimed, &picture.bytes);
        let is_picture = asset_store::IMAGE_TYPES.contains(&media);
        let fits = u64::try_from(picture.bytes.len()).is_ok_and(|len| len <= self.max_bytes);
        if !is_picture || !fits {
            return None;
        }
        let kept = asset_store::keep(&self.pool, &*self.store, ctx.member.id, &picture.claimed, picture.bytes).await;
        match kept.into_std() {
            Ok(row) => Some(format!("asset:{}", row.id)),
            Err(report) => {
                tracing::warn!(error = ?report, "links: a page's picture could not be kept");
                None
            }
        }
    }
}

#[async_trait]
impl<S: ObjectStore> LinksServiceService for Links<S> {
    type Ctx = Caller;

    async fn preview(
        &self,
        ctx: &Caller,
        input: LinkPreviewInput,
    ) -> Result<ApiResponse<LinkPreview>, ApiError<LinksServicePreviewCodes>> {
        let Some(reader) = &self.reader else {
            return Err(refused("link previews are turned off on this install")).narrow();
        };
        let read = reader.read(ctx.member.id.0, &input.url).await;
        let found = match read {
            Ok(found) => found,
            // The same words whichever address refused or failed: nothing tells what a network inside answered.
            Err(linkpreview::Error::Refused) => return Err(refused("this address cannot be read")).narrow(),
            Err(linkpreview::Error::Unreadable) => {
                let message = "the page gave no answer, or nothing to preview";
                return Err(error_and_message(ErrorCode::link_unreadable, message)).narrow();
            }
        };
        let thumb = self.keep(ctx, found.thumb).await;
        let icon = self.keep(ctx, found.icon).await;
        let preview = LinkPreview { url: input.url, title: found.title, description: found.description, thumb, icon };
        Ok(success(preview))
    }
}

/// The `link_refused` answer with `message`.
fn refused(message: &'static str) -> ApiError<ErrorCode> {
    error_and_message(ErrorCode::link_refused, message)
}
