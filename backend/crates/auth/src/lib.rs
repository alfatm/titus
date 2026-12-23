//! Accounts and sessions: what a verified sign-in writes, and the bearer token that carries a signed-in member
//! from request to request. No HTTP here — the routes that mint and read the cookie live above, in `svc`.
//!
//! The account is keyed by the pair of issuer and subject — the issuer being the configured one, which the
//! ID token's `iss` was verified against — and nothing else: no account exists before its first sign-in, so
//! there is nothing to link an e-mail to ([`sign_in`]). A matching `sub` from another issuer is another
//! account, never a takeover. The session's token is random and the database holds only its BLAKE3 hash, so
//! a copy of the database replays no session (D-010).

#![cfg_attr(not(test), deny(clippy::arithmetic_side_effects))]

pub mod members;
pub mod session;
#[cfg(test)]
mod session_db_tests;
pub mod sign_in;
#[cfg(test)]
mod sign_in_db_tests;

use model::id::UserId;

/// The signed-in member as the API shows them: the `users` row, which every sign-in refreshes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Member {
    pub id: UserId,
    pub name: String,
    pub email: Option<String>,
    pub picture_url: Option<String>,
}
