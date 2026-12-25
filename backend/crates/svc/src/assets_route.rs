//! `GET /v1/assets/{id}`: an uploaded file's bytes (D-025), for `<img>` and download links. A plain route, not an
//! RPC operation, because a browser reads it by GET with the session cookie; the answers to refuse are the API's
//! envelope, so a client reads every failure the same way.
//!
//! An asset's bytes never change under its id — the id is their hash and the store writes once — so the browser
//! may keep an answer for good and never ask again: no `If-None-Match`/304 handling, no ranges. The headers on
//! the 200 also make sure no uploaded file runs as a page on the install's origin: an HTML file or an SVG opened
//! in a tab runs no script.

use crate::collab_route::resolve_member;
use crate::{State, asset_store, caller};
use axum::Router;
use axum::body::Body;
use axum::extract::{Path, State as StateExtractor};
use axum::http::header::{self, HeaderMap, HeaderValue};
use axum::http::{HeaderName, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use journal::ObjectStore;
use std::sync::Arc;

/// How long a browser may keep an asset: its bytes never change under their id, so for a year, marked
/// immutable — the browser will not even ask whether it still stands.
const IMMUTABLE: &str = "private, max-age=31536000, immutable";

/// The policy every answer's bytes carry: nothing runs, nothing loads, the file shows as itself. Only a
/// picture or a file served as markup could run anything, and a `<style>` inside a shown SVG is style, not
/// script.
const NOTHING_RUNS: &str = "default-src 'none'; style-src 'unsafe-inline'; sandbox";

/// The policy header, which `http` has no constant for.
const CONTENT_SECURITY_POLICY: HeaderName = HeaderName::from_static("content-security-policy");

/// The asset route over `state` (the session check) and `store` (the S3 store in the app, an in-memory one in tests).
pub(crate) fn router<S: ObjectStore>(state: State, store: Arc<S>) -> Router {
    Router::new().route("/v1/assets/{id}", get(asset::<S>)).with_state((state, store))
}

/// One asset: the session first, then the id's shape, then the store — a signed-out caller and a malformed id
/// must never reach the store, so they are refused in front of it.
async fn asset<S: ObjectStore>(
    StateExtractor((state, store)): StateExtractor<(State, Arc<S>)>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Response {
    let resolved = resolve_member(&state, &headers).await;
    match resolved {
        Err(refusal) => return refusal.into_response(),
        // Any signed-in member may read any asset: a page's picture shows to everyone who can open the page,
        // and the standing of one asset is not this route's to know.
        Ok((_member, _token)) => {}
    }
    if !asset_store::is_asset_id(&id) {
        return caller::refusal(StatusCode::NOT_FOUND, "not_found", "no asset answers to that id").into_response();
    }
    let read = asset_store::read(&state.pool, store.as_ref(), &id).await.into_std();
    let found = match read {
        Ok(Some(found)) => found,
        Ok(None) => {
            return caller::refusal(StatusCode::NOT_FOUND, "not_found", "no asset answers to that id").into_response();
        }
        // The store failed, or a row names bytes it does not hold whole: a fault the operator must see, never the
        // calm 404 of an asset that was never uploaded.
        Err(report) => {
            tracing::error!(asset = %id, error = ?report, "assets: the bytes behind this id could not be read");
            return caller::refusal(StatusCode::SERVICE_UNAVAILABLE, "internal_error", "the asset could not be read")
                .into_response();
        }
    };
    let (row, bytes) = found;
    // A row recorded outside `keep` can name a type that is no header value; bytes that cannot say what
    // they are are not served as a guess — the same fault line as a row without its object.
    let served_type = HeaderValue::from_str(&row.media_type);
    let served_type = match served_type {
        Ok(value) => value,
        Err(err) => {
            tracing::error!(asset = %id, error = ?err, "assets: the row's media type is no header value");
            return caller::refusal(StatusCode::SERVICE_UNAVAILABLE, "internal_error", "the asset could not be read")
                .into_response();
        }
    };
    let shows_inline = asset_store::IMAGE_TYPES.contains(&row.media_type.as_str());
    let disposition = if shows_inline { "inline" } else { "attachment" };
    let length = HeaderValue::from(bytes.len());
    let mut response = Response::new(Body::from(bytes));
    let response_headers = response.headers_mut();
    response_headers.insert(header::CONTENT_TYPE, served_type);
    response_headers.insert(header::CONTENT_LENGTH, length);
    response_headers.insert(header::CACHE_CONTROL, HeaderValue::from_static(IMMUTABLE));
    response_headers.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    response_headers.insert(CONTENT_SECURITY_POLICY, HeaderValue::from_static(NOTHING_RUNS));
    response_headers.insert(header::CONTENT_DISPOSITION, HeaderValue::from_static(disposition));
    response
}
