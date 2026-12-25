//! `GET /v1/assets/{id}`: an uploaded file's bytes (D-025), for `<img>` and download links. A plain route, not an
//! RPC operation, because a browser reads it by GET with the session cookie; the answers to refuse are the API's
//! envelope, so a client reads every failure the same way.
//!
//! An asset's bytes never change under its id — the id is their hash and the store writes once — so the browser
//! may keep an answer for good and never ask again: no `If-None-Match`/304 handling. One byte range is answered
//! (a 206), so that a player can seek in a long sound or video; anything else a `Range` header asks — several
//! ranges, another unit, a malformed one, or one under `If-Range` — gets the whole file. The headers on every answer
//! with bytes also make sure no uploaded file runs as a page on the install's origin: an HTML file or an SVG opened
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
use futures_util::StreamExt;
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
        return not_found();
    }
    let asked = range_asked(&headers);
    match asked {
        Some(range) => part(&state, store.as_ref(), &id, range).await,
        None => whole(&state, store.as_ref(), &id).await,
    }
}

/// The one range `headers` ask for: `None` without a `Range`, under an `If-Range` (the whole file is the safe
/// answer to a condition this route never weighs), and for a `Range` that is not exactly one byte range.
fn range_asked(headers: &HeaderMap) -> Option<asset_store::ByteRange> {
    if headers.contains_key(header::IF_RANGE) {
        return None;
    }
    let mut ranges = headers.get_all(header::RANGE).iter();
    let first = ranges.next()?;
    // Two `Range` headers are two ranges.
    let second = ranges.next();
    if second.is_some() {
        return None;
    }
    asset_store::ByteRange::parse(first.to_str().ok()?)
}

/// The refusal of an asset whose bytes could not be read: a fault the operator must see, never the calm 404 of an
/// asset that was never uploaded.
fn unreadable() -> Response {
    caller::refusal(StatusCode::SERVICE_UNAVAILABLE, "internal_error", "the asset could not be read").into_response()
}

/// The refusal of an id no row names.
fn not_found() -> Response {
    caller::refusal(StatusCode::NOT_FOUND, "not_found", "no asset answers to that id").into_response()
}

/// The whole file, `200`.
async fn whole<S: ObjectStore>(state: &State, store: &S, id: &str) -> Response {
    let read = asset_store::open(&state.pool, store, id).await.into_std();
    let reading = match read {
        Ok(Some(reading)) => reading,
        Ok(None) => return not_found(),
        // The store failed, or a row names bytes it does not hold whole.
        Err(report) => {
            tracing::error!(asset = %id, error = ?report, "assets: the bytes behind this id could not be read");
            return unreadable();
        }
    };
    served(id, StatusCode::OK, None, reading)
}

/// The bytes `range` asks for, `206`; `416` when the file holds none of them.
async fn part<S: ObjectStore>(state: &State, store: &S, id: &str, range: asset_store::ByteRange) -> Response {
    let read = asset_store::open_range(&state.pool, store, id, range).await.into_std();
    let ranged = match read {
        Ok(Some(ranged)) => ranged,
        Ok(None) => return not_found(),
        Err(report) => {
            tracing::error!(asset = %id, error = ?report, "assets: the bytes behind this id could not be read");
            return unreadable();
        }
    };
    match ranged {
        asset_store::Ranged::Part(reading) => {
            let last = reading.start.saturating_add(reading.len).saturating_sub(1);
            let content_range = format!("bytes {}-{last}/{}", reading.start, reading.row.size);
            served(id, StatusCode::PARTIAL_CONTENT, Some(content_range), reading)
        }
        asset_store::Ranged::Unsatisfiable { row } => {
            // The registry's own code for a thing named that does not stand: here, the bytes of the range.
            let mut response =
                caller::refusal(StatusCode::RANGE_NOT_SATISFIABLE, "not_found", "the file holds no byte of that range")
                    .into_response();
            let content_range = HeaderValue::from_str(&format!("bytes */{}", row.size));
            let response_headers = response.headers_mut();
            if let Ok(value) = content_range {
                response_headers.insert(header::CONTENT_RANGE, value);
            }
            response_headers.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
            response
        }
    }
}

/// The reading of asset `id` answered with `status`, the `Content-Range` given for a part, and every header the
/// contract promises: the row's type, the byte count, a year of `immutable`, `nosniff`, the policy, the disposition,
/// and that ranges are answered. The bytes flow as the store reads them; a store that fails once they flow is logged
/// once and ends the body as an error, which cuts the connection short of its `Content-Length`: the reader sees a cut
/// download, never a file that looks whole.
fn served(id: &str, status: StatusCode, content_range: Option<String>, reading: asset_store::Reading) -> Response {
    let asset_store::Reading { row, len, chunks, .. } = reading;
    // A row recorded outside `keep` can name a type that is no header value; bytes that cannot say what
    // they are are not served as a guess — the same fault line as a row without its object.
    let served_type = HeaderValue::from_str(&row.media_type);
    let served_type = match served_type {
        Ok(value) => value,
        Err(err) => {
            tracing::error!(asset = %id, error = ?err, "assets: the row's media type is no header value");
            return unreadable();
        }
    };
    let content_range = content_range.map(|range| HeaderValue::from_str(&range));
    let content_range = match content_range {
        None => None,
        Some(Ok(value)) => Some(value),
        Some(Err(err)) => {
            tracing::error!(asset = %id, error = ?err, "assets: the range is no header value");
            return unreadable();
        }
    };
    let shows_inline = asset_store::IMAGE_TYPES.contains(&row.media_type.as_str());
    let disposition = if shows_inline { "inline" } else { "attachment" };
    let length = HeaderValue::from(len);
    let logged_id = id.to_owned();
    let pieces = chunks.map(move |piece| match piece {
        erris::TrackedResult::Ok(bytes) => std::result::Result::Ok(bytes),
        erris::TrackedResult::Err(report) => {
            tracing::error!(asset = %logged_id, error = ?report, "assets: the store failed while the bytes were sent");
            std::result::Result::Err(report)
        }
    });
    let mut response = Response::new(Body::from_stream(pieces));
    *response.status_mut() = status;
    let response_headers = response.headers_mut();
    response_headers.insert(header::CONTENT_TYPE, served_type);
    response_headers.insert(header::CONTENT_LENGTH, length);
    response_headers.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    if let Some(value) = content_range {
        response_headers.insert(header::CONTENT_RANGE, value);
    }
    response_headers.insert(header::CACHE_CONTROL, HeaderValue::from_static(IMMUTABLE));
    response_headers.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    response_headers.insert(CONTENT_SECURITY_POLICY, HeaderValue::from_static(NOTHING_RUNS));
    response_headers.insert(header::CONTENT_DISPOSITION, HeaderValue::from_static(disposition));
    response
}
