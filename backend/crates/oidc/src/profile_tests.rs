//! Unit tests for [`crate::profile`].

use crate::profile::*;
use crate::token::VerifiedClaims;
use erris::prelude::*;

/// A verified token's claims from `sub` and the other `(name, value)` pairs, as the verifier hands them over.
fn verified(sub: &str, pairs: &[(&str, serde_json::Value)]) -> VerifiedClaims {
    let mut claims: serde_json::Map<String, serde_json::Value> =
        pairs.iter().map(|(name, value)| ((*name).to_string(), value.clone())).collect();
    claims.insert("sub".into(), sub.into());
    VerifiedClaims { sub: sub.into(), claims }
}

#[test]
fn a_profile_reads_every_field_the_token_carries() -> erris::Result<()> {
    let profile = Profile::from_verified(&verified(
        "user-1",
        &[
            ("email", "u@example.com".into()),
            ("email_verified", true.into()),
            ("name", "Una Example".into()),
            ("picture", "https://idp.example.com/avatar/1".into()),
        ],
    ))?;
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
    let profile = Profile::from_verified(&verified("user-1", &[]))?;
    assert_eq!(
        profile,
        Profile { subject: "user-1".into(), email: None, email_verified: None, name: None, picture: None }
    );
    Ok(())
}

/// An optional claim of the wrong type or a blank string reads as absent, never as a refusal and never as a value;
/// a padded one is kept trimmed. Mutation: passing the raw `Value` through, reading `"  "` as a name, or keeping
/// the padding.
#[test]
fn a_wrong_typed_or_blank_optional_claim_reads_as_none() -> erris::Result<()> {
    let profile = Profile::from_verified(&verified(
        "user-1",
        &[
            ("email", 42.into()),
            ("email_verified", "true".into()),
            ("name", "   ".into()),
            ("picture", serde_json::json!(["https://a", "https://b"])),
        ],
    ))?;
    assert_eq!(
        profile,
        Profile { subject: "user-1".into(), email: None, email_verified: None, name: None, picture: None }
    );
    let padded = Profile::from_verified(&verified("user-1", &[("name", " Una ".into()), ("email", "".into())]))?;
    assert_eq!(padded.name.as_deref(), Some("Una"));
    assert_eq!(padded.email, None);
    Ok(())
}

/// The `sub` is the account key: 255 bytes is the most a conforming provider sends, one more is refused.
/// Mutation: dropping the bound, or making it `>=`.
#[test]
fn a_subject_over_255_bytes_is_refused() -> erris::Result<()> {
    let longest = "s".repeat(MAX_SUBJECT_BYTES);
    assert_eq!(Profile::from_verified(&verified(&longest, &[]))?.subject, longest);

    let over = "s".repeat(MAX_SUBJECT_BYTES + 1);
    let err = Profile::from_verified(&verified(&over, &[])).err().ok_or_report("an over-long sub must be refused")?;
    assert_eq!(err.unwrap_ref::<ProfileError>().cloned(), Some(ProfileError::SubjectTooLong));
    Ok(())
}
