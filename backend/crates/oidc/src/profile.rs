//! The member's fields a sign-in takes from a verified ID token's claims: the subject that links the account and
//! the profile the workspace shows.
//!
//! Only a verified token's claims reach here: [`Profile::from_verified`] takes the verifier's
//! [`crate::token::VerifiedClaims`], so no profile is built from a claim map nobody checked. The claim names are the
//! standard OIDC ones, fixed: one provider, no claim mapping.
//!
//! An optional claim of the wrong type is `None`, not a refusal, and a blank string (empty or whitespace) is `None`
//! as well: a provider that sends `email_verified` as a string, or a blank `name`, must not refuse a sign-in whose
//! identity verified over a cosmetic field.

use crate::token::VerifiedClaims;
use erris::prelude::*;

/// The longest `sub` an account is linked by: OpenID Connect Core §2 caps it at 255 ASCII characters.
pub const MAX_SUBJECT_BYTES: usize = 255;

/// The member's fields read from a verified ID token's claims.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Profile {
    /// The `sub` claim: with the issuer, the stable link the account is keyed by.
    pub subject: String,
    /// The standard `email` claim, when the token carries a non-blank one.
    pub email: Option<String>,
    /// `email_verified` when the token carries it as a bool; `None` when absent or of another type.
    pub email_verified: Option<bool>,
    /// The `name` claim, when the token carries a non-blank one.
    pub name: Option<String>,
    /// The `picture` claim — an avatar URL — when the token carries a non-blank one.
    pub picture: Option<String>,
}

/// Why a verified token names no member.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum ProfileError {
    /// `sub` is longer than [`MAX_SUBJECT_BYTES`]: no conforming provider sends one, and an account key that size
    /// is refused rather than stored.
    #[error("profile: the `sub` claim is longer than {MAX_SUBJECT_BYTES} bytes")]
    SubjectTooLong,
}

impl Profile {
    /// Reads the member's fields from a verified token. An over-long `sub` is the error; an optional claim never
    /// refuses — the wrong type or a blank string reads as `None`.
    pub fn from_verified(verified: &VerifiedClaims) -> erris::Result<Self> {
        if verified.sub.len() > MAX_SUBJECT_BYTES {
            return Err(Report::from_error(ProfileError::SubjectTooLong));
        }
        let claims = &verified.claims;
        Ok(Self {
            subject: verified.sub.clone(),
            email: string_claim(claims, "email"),
            email_verified: claims.get("email_verified").and_then(serde_json::Value::as_bool),
            name: string_claim(claims, "name"),
            picture: string_claim(claims, "picture"),
        })
    }
}

/// A claim that counts as a value only when it is a non-blank string, kept trimmed; absent, blank or of another
/// type is `None`.
fn string_claim(claims: &serde_json::Map<String, serde_json::Value>, name: &str) -> Option<String> {
    let value = claims.get(name).and_then(serde_json::Value::as_str)?.trim();
    (!value.is_empty()).then(|| value.to_string())
}
