//! The instance service over its real router: the mounted path answers `POST` with the build's own version, and no
//! other method reaches the handler.

use crate::router;
use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use erris::be;
use erris::prelude::*;
use tower::ServiceExt;

/// `POST` the path with `{}`, the body that always works, and read the answer.
async fn post_info() -> erris::Result<(StatusCode, serde_json::Value)> {
    let request = be::ok!(
        Request::builder()
            .method("POST")
            .uri("/v1/api/instance/info")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from("{}")),
        "the request builds"
    )?;
    let answer = router().oneshot(request).await;
    let response = be::some!(answer.ok(), "the router answers")?;
    let status = response.status();
    let bytes = be::ok!(axum::body::to_bytes(response.into_body(), usize::MAX).await, "the body arrives")?;
    let value = be::ok!(serde_json::from_slice(&bytes), "the body is JSON")?;
    Ok((status, value))
}

/// The path the SDL states is the path the router mounts — a wrong `@rpc(path:)` or a lost `@version` lands here —
/// and the version is the build's, never a string typed beside the handler.
#[tokio::test]
async fn post_answers_the_build_version() -> erris::Result<()> {
    let (status, value) = post_info().await?;
    be::eq!(status, StatusCode::OK, "the operation answers")?;
    let version = be::some!(
        value.get("data").and_then(|data| data.get("version")).and_then(|v| v.as_str()),
        "the answer names a version"
    )?;
    be::eq!(version, env!("CARGO_PKG_VERSION"), "the workspace's own version")?;
    Ok(())
}

/// Every operation is a POST: a `GET` on the path is refused by the route, not answered by the handler.
#[tokio::test]
async fn get_on_the_operation_path_is_refused() -> erris::Result<()> {
    let request = be::ok!(Request::builder().uri("/v1/api/instance/info").body(Body::empty()), "the request builds")?;
    let answer = router().oneshot(request).await;
    let response = be::some!(answer.ok(), "the router answers")?;
    be::eq!(response.status(), StatusCode::METHOD_NOT_ALLOWED, "the route serves POST alone")?;
    Ok(())
}
