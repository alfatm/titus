//! The hand-written services behind the generated API: one module per SDL service under `api/`, and [`router`],
//! the API half of the app's router. A service holds what it needs to answer; the generated router mounts it.

#![cfg_attr(not(test), deny(clippy::arithmetic_side_effects))]

mod instance;
#[cfg(test)]
mod instance_tests;

use axum::Router;
use generated_api::generated::instance_service_router;

/// The services' routes, for the app to merge beside its own.
pub fn router() -> Router {
    Router::new().merge(instance_service_router(instance::Instance))
}
