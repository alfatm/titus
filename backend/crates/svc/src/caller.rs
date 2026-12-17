//! The caller: the type the generated `SessionService::Ctx` binds to, resolved from the session cookie
//! before any guarded operation runs.
//!
//! Two answers and no third: the cookie resolves to a member, or the request is refused before the
//! operation's logic is reached. A database that cannot answer is *not* refused as a sign-out — the caller
//! with a live cookie must not be sent through sign-in because a query timed out (D-010).

use crate::State;
use axum::extract::FromRequestParts;
use axum::http::{StatusCode, header};
use axum::response::IntoResponse;
use generated_api::generated::{ErrorMessage, FromRequestContext, Refusal, ResolveContext};

/// The signed-in member behind a request's session cookie.
#[derive(Debug, Clone)]
pub struct Caller {
    pub member: auth::Member,
}

impl ResolveContext for Caller {
    async fn from_parts(parts: &mut axum::http::request::Parts) -> Result<Self, Refusal> {
        // A missing state is a wiring mistake (`inject_state` not mounted), not the caller's fault.
        let Some(state) = parts.extensions.get::<State>().cloned() else {
            return Err(refusal(
                StatusCode::INTERNAL_SERVER_ERROR,
                "internal_error",
                "the request state is missing; the state layer is not mounted",
            ));
        };
        let Some(token) = state.cookies.session_value(&parts.headers) else {
            return Err(unauthorized());
        };
        match auth::session::resolve(&state.pool, &token).await.into_std() {
            Ok(Some(member)) => Ok(Self { member }),
            // Unknown, expired, revoked or of no shape a token can have — one answer for all, so an
            // anonymous caller learns nothing about which.
            Ok(None) => Err(unauthorized()),
            Err(err) => {
                tracing::warn!(error = %err, "session resolve: the database could not answer");
                Err(refusal(StatusCode::SERVICE_UNAVAILABLE, "internal_error", "the session store could not be read"))
            }
        }
    }
}

impl FromRequestContext for Caller {}

/// The same door for a manual axum route — the sign-out reads its own cookie through it.
impl<S: Send + Sync> FromRequestParts<S> for Caller {
    type Rejection = Refusal;

    async fn from_request_parts(parts: &mut axum::http::request::Parts, _state: &S) -> Result<Self, Refusal> {
        <Self as ResolveContext>::from_parts(parts).await
    }
}

/// The caller who presented no usable session: the envelope at `401`, the code the API-STYLE's guard
/// answers with. The HTTP status is the point for a browser; the envelope keeps the shape every other
/// failure has.
pub(crate) fn unauthorized() -> Refusal {
    refusal(StatusCode::UNAUTHORIZED, "unauthorized", "not authenticated")
}

/// The refusal with `status` and the envelope `{errors: [{code, message}]}` — the shape every other failure
/// has, so a browser or client parses the guard's answer like any other.
pub(crate) fn refusal(status: StatusCode, code: &str, message: &str) -> Refusal {
    let body = serde_json::json!({ "errors": [ErrorMessage {
        code: code.to_string(),
        message: Some(message.to_string()),
        ..ErrorMessage::default()
    }] });
    let response = (status, [(header::CONTENT_TYPE, "application/json")], axum::Json(body)).into_response();
    Refusal::from(response)
}
