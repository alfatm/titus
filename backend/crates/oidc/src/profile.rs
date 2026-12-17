//! The member's fields a sign-in takes from a verified ID token's claims: the subject that links the account and
//! the profile the workspace shows.
//!
//! Only a verified token's claims belong here: the signature and the registered claims are [`crate::token`]'s
//! decision, taken before any of this reads a claim. The claim names are the standard OIDC ones, fixed: one
//! provider, no claim mapping.
//!
//! An optional claim of the wrong type is `None`, not a refusal, and an empty string is `None` as well: a provider
//! that sends `email_verified` as a string, or a blank `name`, must not refuse a sign-in whose identity verified
//! over a cosmetic field.

use erris::prelude::*;

/// The member's fields read from a verified ID token's claims.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Profile {
    /// The `sub` claim: with the issuer, the stable link the account is keyed by.
    pub subject: String,
    /// The standard `email` claim, when the token carries a non-empty one.
    pub email: Option<String>,
    /// `email_verified` when the token carries it as a bool; `None` when absent or of another type.
    pub email_verified: Option<bool>,
    /// The `name` claim, when the token carries a non-empty one.
    pub name: Option<String>,
    /// The `picture` claim — an avatar URL — when the token carries a non-empty one.
    pub picture: Option<String>,
}

/// Why a claim set names no member.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum ProfileError {
    /// `sub` is absent, empty or not a string. The verification refuses such a token already; this is the same
    /// refusal kept here so no profile can be built from claims that never carried one.
    #[error("profile: no `sub` claim that is a non-empty string")]
    NoSubject,
}

impl Profile {
    /// Reads the member's fields from a verified token's claim object ([`crate::token::VerifiedClaims::claims`]).
    /// A missing or non-string `sub` is the error; an optional claim never refuses — the wrong type or an empty
    /// string reads as `None`.
    pub fn from_claims(claims: &serde_json::Map<String, serde_json::Value>) -> erris::Result<Self> {
        let subject = string_claim(claims, "sub").ok_or(ProfileError::NoSubject)?;
        Ok(Self {
            subject,
            email: string_claim(claims, "email"),
            email_verified: claims.get("email_verified").and_then(serde_json::Value::as_bool),
            name: string_claim(claims, "name"),
            picture: string_claim(claims, "picture"),
        })
    }
}

/// A claim that counts as a value only when it is a non-empty string; absent, empty or of another type is `None`.
fn string_claim(claims: &serde_json::Map<String, serde_json::Value>, name: &str) -> Option<String> {
    claims.get(name).and_then(serde_json::Value::as_str).filter(|value| !value.is_empty()).map(String::from)
}
