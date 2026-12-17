//! Unit tests for [`crate::profile`].

use crate::profile::*;
use erris::prelude::*;

/// A claim object from `(name, value)` pairs, as a decoded ID-token payload would be.
fn claims(pairs: &[(&str, serde_json::Value)]) -> serde_json::Map<String, serde_json::Value> {
    pairs.iter().map(|(name, value)| ((*name).to_string(), value.clone())).collect()
}

/// The refusal a claim set drew, read back from the report; `None` when the profile built.
fn refusal(pairs: &[(&str, serde_json::Value)]) -> Option<ProfileError> {
    Profile::from_claims(&claims(pairs)).err()?.unwrap_ref::<ProfileError>().cloned()
}

#[test]
fn a_profile_reads_every_field_the_token_carries() -> erris::Result<()> {
    let profile = Profile::from_claims(&claims(&[
        ("sub", "user-1".into()),
        ("email", "u@example.com".into()),
        ("email_verified", true.into()),
        ("name", "Una Example".into()),
        ("picture", "https://idp.example.com/avatar/1".into()),
    ]))?;
    assert_eq!(
        profile,
        Profile {
            subject: "user-1".into(),
            email: Some("u@example.com".into()),
            email_verified: Some(true),
            name: Some("Una Example".into()),
            picture: Some("https://idp.example.com/avatar/1".into()),
        }
    );
    Ok(())
}

#[test]
fn a_token_with_only_sub_still_names_a_member() -> erris::Result<()> {
    let profile = Profile::from_claims(&claims(&[("sub", "user-1".into())]))?;
    assert_eq!(
        profile,
        Profile { subject: "user-1".into(), email: None, email_verified: None, name: None, picture: None }
    );
    Ok(())
}

/// An optional claim of the wrong type or an empty string reads as absent, never as a refusal and never as a
/// value. Mutation: passing the raw `Value` through, or reading `""` as a name.
#[test]
fn a_wrong_typed_or_empty_optional_claim_reads_as_none() -> erris::Result<()> {
    let profile = Profile::from_claims(&claims(&[
        ("sub", "user-1".into()),
        ("email", 42.into()),
        ("email_verified", "true".into()),
        ("name", "".into()),
        ("picture", serde_json::json!(["https://a", "https://b"])),
    ]))?;
    assert_eq!(
        profile,
        Profile { subject: "user-1".into(), email: None, email_verified: None, name: None, picture: None }
    );
    Ok(())
}

/// The `sub` is what an account is linked by: absent, a number, or empty is the error, in every other case a
/// profile from unchecked claims.
#[test]
fn a_claim_set_without_a_string_sub_is_the_error() {
    assert_eq!(refusal(&[("email", "u@example.com".into())]), Some(ProfileError::NoSubject), "no `sub` at all");
    assert_eq!(refusal(&[("sub", 7.into())]), Some(ProfileError::NoSubject), "a `sub` that is not a string");
    assert_eq!(refusal(&[("sub", "".into())]), Some(ProfileError::NoSubject), "an empty `sub` is no identity");
}
