//! The hand-written services behind the generated API: one module per SDL service under `api/`, and [`router`],
//! the API half of the app's router. A service holds what it needs to answer; the generated router mounts it.
//!
//! Beside the services stand the sign-in routes ([`auth_routes`]): plain axum handlers, not in the SDL, because
//! a browser navigation is not an RPC operation. Everything shares one [`State`], which reaches the caller
//! resolver through a request extension — the generated handlers take no state of their own.

#![cfg_attr(not(test), deny(clippy::arithmetic_side_effects))]

pub mod asset_store;
#[cfg(test)]
mod asset_store_db_tests;
#[cfg(test)]
mod asset_store_tests;
mod assets;
#[cfg(test)]
mod assets_db_tests;
mod assets_route;
#[cfg(test)]
mod assets_route_db_tests;
mod auth_routes;
#[cfg(test)]
mod auth_routes_db_tests;
#[cfg(test)]
mod auth_routes_tests;
mod caller;
#[cfg(test)]
mod caller_tests;
mod collab_route;
#[cfg(test)]
mod collab_route_db_tests;
mod comments;
#[cfg(test)]
mod comments_db_tests;
mod cookies;
mod databases;
#[cfg(test)]
mod databases_db_tests;
mod favorites;
#[cfg(test)]
mod favorites_db_tests;
mod history;
#[cfg(test)]
mod history_db_tests;
mod inbox;
#[cfg(test)]
mod inbox_db_tests;
mod instance;
#[cfg(test)]
mod instance_tests;
mod links;
#[cfg(test)]
mod links_db_tests;
mod members;
#[cfg(test)]
mod members_db_tests;
mod page_copy;
#[cfg(test)]
mod page_copy_db_tests;
mod page_fill;
#[cfg(test)]
mod page_fill_db_tests;
mod page_template;
#[cfg(test)]
mod page_template_db_tests;
mod pages;
#[cfg(test)]
mod pages_db_tests;
#[cfg(test)]
mod pages_tests;
mod recent;
#[cfg(test)]
mod recent_db_tests;
mod session;
#[cfg(test)]
mod session_db_tests;
mod tasks;
#[cfg(test)]
mod tasks_db_tests;

use axum::Router;
use axum::extract::{Request, State as StateExtractor};
use axum::middleware::Next;
use axum::response::Response;
pub use caller::Caller;
pub use collab_route::{SocketTimings, drain_sockets};
pub use cookies::Cookies;
use generated_api::generated::{
    asset_service_router,
    comments_service_router,
    databases_service_router,
    favorites_service_router,
    history_service_router,
    inbox_service_router,
    instance_service_router,
    links_service_router,
    members_service_router,
    pages_service_router,
    recent_service_router,
    session_service_router,
    tasks_service_router,
};
use sqlx::PgPool;
use std::sync::Arc;

/// The uploaded files' store and the largest upload it takes (D-025).
#[derive(Clone)]
pub struct Assets {
    /// The same bucket as the journal's, keys under `assets/`, every call bounded by `asset_store::STORE_TIMEOUT`.
    pub store: Arc<s3store::S3Store>,
    /// `TITUS_UPLOAD_MAX_MB` in bytes.
    pub max_bytes: u64,
}

/// Everything the services and the sign-in routes need. Built once at boot, cloned onto every request that
/// asks — it holds only shareable handles.
#[derive(Clone)]
pub struct State {
    pub pool: PgPool,
    pub provider: oidc::Provider,
    /// The cookie names and flags, decided once from the public URL.
    pub cookies: Cookies,
    /// How long a minted session lives, from `TITUS_SESSION_HOURS`.
    pub session_hours: u32,
    /// The install's public origin, no trailing slash: the sign-out compares a request's `Origin`
    /// against it, as everything else on the install is keyed to it.
    pub public_url: String,
    /// The co-editing rooms, one per page being edited, over the PostgreSQL journal that seals its
    /// older edits into the S3 store (D-009). The WebSocket lane joins sessions through it.
    pub rooms: Arc<collab::Rooms<journal::PgJournal<s3store::S3Store>>>,
    /// The uploaded files' store and the upload bound (D-025).
    pub assets: Assets,
    /// The reader of the pages members bookmark (D-042); `None` when the install turned previews off.
    pub links: Option<Arc<linkpreview::Reader>>,
    /// How the co-editing socket keeps time — pings, deafness, re-checks, and the join and close budgets.
    pub sockets: SocketTimings,
    /// Flips to `true` once the server is stopping: every co-editing socket then closes `1001`.
    pub stopping: tokio::sync::watch::Receiver<bool>,
    /// Every running co-editing socket driver, so a stop can wait for them to close.
    pub sockets_live: tokio_util::task::TaskTracker,
}

/// The services' routes and the sign-in routes, with [`State`] in every request's extensions so
/// [`Caller::from_parts`] can reach it.
pub fn router(state: State) -> Router {
    Router::new()
        .merge(instance_service_router(instance::Instance::new(state.assets.max_bytes)))
        .merge(pages_service_router(pages::Pages::new(state.pool.clone(), Arc::clone(&state.rooms))))
        .merge(databases_service_router(databases::Databases::new(state.pool.clone(), Arc::clone(&state.rooms))))
        .merge(history_service_router(history::History::new(state.pool.clone(), Arc::clone(&state.rooms))))
        .merge(recent_service_router(recent::Recent::new(state.pool.clone())))
        .merge(members_service_router(members::Members::new(state.pool.clone())))
        .merge(favorites_service_router(favorites::Favorites::new(state.pool.clone())))
        .merge(comments_service_router(comments::Comments::new(state.pool.clone(), Arc::clone(&state.rooms))))
        .merge(inbox_service_router(inbox::Inbox::new(state.pool.clone(), Arc::clone(&state.rooms))))
        .merge(tasks_service_router(tasks::Tasks::new(state.pool.clone(), Arc::clone(&state.rooms))))
        .merge(session_service_router(session::Session))
        .merge(asset_service_router(assets::AssetsApi::new(
            state.pool.clone(),
            Arc::clone(&state.assets.store),
            state.assets.max_bytes,
        )))
        .merge(links_service_router(links::Links::new(
            state.pool.clone(),
            Arc::clone(&state.assets.store),
            state.links.clone(),
            state.assets.max_bytes,
        )))
        .merge(assets_route::router(state.clone(), Arc::clone(&state.assets.store)))
        .merge(auth_routes::router(state.clone()))
        .merge(collab_route::router(state.clone()))
        .layer(axum::middleware::from_fn_with_state(state, inject_state))
}

/// Puts [`State`] into the request extensions for [`Caller`], which the generated context contract resolves
/// without a state of its own.
async fn inject_state(StateExtractor(state): StateExtractor<State>, mut req: Request, next: Next) -> Response {
    req.extensions_mut().insert(state);
    next.run(req).await
}
