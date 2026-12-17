//! The OIDC client: discovery, the key set, the ID-token check, the profile the sign-in reads from a verified
//! token, the authorization flow's values and the [`Provider`] that fetches them and exchanges a code. No database
//! and no routes: what a verified sign-in does to an account and to the browser belongs to the lane above.
//!
//! A token's signature algorithm is always decided by the key, never by the token header; the verification is this
//! crate's own, on the crypto library already in the tree, not a JWT library's.

#![cfg_attr(not(test), deny(clippy::arithmetic_side_effects))]

pub mod cache;
#[cfg(test)]
mod cache_tests;
pub mod discovery;
#[cfg(test)]
mod discovery_tests;

pub mod flow;
#[cfg(test)]
mod flow_tests;

pub mod jwks;
pub mod profile;
#[cfg(test)]
mod profile_tests;
pub mod provider;
#[cfg(test)]
mod provider_tests;

pub mod token;
#[cfg(test)]
mod token_tests;

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
pub use cache::{TtlCache, TtlCacheError, TtlCacheParts};
pub use discovery::Discovery;
pub use flow::FlowState;
pub use jwks::{JWKS_TTL_SECS, JwksSet, MIN_REFRESH_SECS};
pub use profile::{Profile, ProfileError};
pub use provider::{ClientAuth, OidcConfig, Provider};

/// Strict unpadded base64url (RFC 7515 §2): padded or off-alphabet input is `None`. `pub` so a caller reading a
/// token's parts does it with the same strictness as the verifier.
pub fn decode_b64(input: &str) -> Option<Vec<u8>> {
    URL_SAFE_NO_PAD.decode(input).ok()
}
