//! [`crate::sign_in`] against a real PostgreSQL: what the one statement actually does to `users`. Every test
//! takes a database of its own from `testkit`, so they carry `#[ignore = "database"]` and run under
//! `just test-db`.

use crate::sign_in::sign_in;
use erris::be;
use erris::prelude::*;
use oidc::Profile;
use sqlx::Row as _;
use testkit::Database;

/// The issuer these sign-ins stand for; the account is keyed by the pair of it and the subject.
const ISSUER: &str = "http://issuer.test";

/// A profile with exactly the fields the sign-in reads; the provider's other claims are irrelevant here.
fn profile(subject: &str, name: Option<&str>, email: Option<&str>, picture: Option<&str>) -> Profile {
    Profile {
        subject: subject.to_string(),
        email: email.map(str::to_string),
        email_verified: None,
        name: name.map(str::to_string),
        picture: picture.map(str::to_string),
    }
}

/// The stored `name`, `email` and `picture_url` of one account.
async fn stored(pool: &sqlx::PgPool, id: model::id::UserId) -> erris::Result<(String, Option<String>, Option<String>)> {
    let row =
        sqlx::query("SELECT name, email, picture_url FROM users WHERE id = $1").bind(id.0).fetch_one(pool).await?;
    Ok((row.get("name"), row.get("email"), row.get("picture_url")))
}

/// How many accounts the table holds.
async fn user_count(pool: &sqlx::PgPool) -> erris::Result<i64> {
    Ok(sqlx::query_scalar("SELECT count(*) FROM users").fetch_one(pool).await?)
}

/// The first sign-in creates the account; the second answers the same id, refreshes name, e-mail and picture
/// from the new profile, and opens no second row.
///
/// Mutation this catches: a sign-in that inserts again instead of `ON CONFLICT … DO UPDATE` — the second id
/// differs, or the stored name stays the first one's.
#[tokio::test]
#[ignore = "database"]
async fn the_first_sign_in_creates_and_the_second_refreshes_the_same_account() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();

    let first = be::ok!(
        sign_in(pool, ISSUER, &profile("subject-a", Some("Ada"), Some("ada@x"), Some("p1"))).await,
        "first sign-in"
    )?;
    let (name, email, picture) = be::ok!(stored(pool, first).await, "the created row")?;
    be::eq!(&name, "Ada")?;
    be::eq!(email.as_deref(), Some("ada@x"))?;
    be::eq!(picture.as_deref(), Some("p1"))?;
    be::eq!(be::ok!(user_count(pool).await, "one account")?, 1)?;

    let second = be::ok!(
        sign_in(pool, ISSUER, &profile("subject-a", Some("Ada L."), Some("ada@y"), Some("p2"))).await,
        "the second sign-in of the same subject"
    )?;
    be::eq!(second, first, "the same subject is the same account")?;
    let (name, email, picture) = be::ok!(stored(pool, first).await, "the refreshed row")?;
    be::eq!(&name, "Ada L.", "the name is refreshed")?;
    be::eq!(email.as_deref(), Some("ada@y"), "the email is refreshed")?;
    be::eq!(picture.as_deref(), Some("p2"), "the picture is refreshed")?;
    be::eq!(be::ok!(user_count(pool).await, "still one account")?, 1, "and no second row was opened")?;
    Ok(())
}

/// A sign-in whose provider sends no name is stored under the e-mail, then the subject: name → e-mail →
/// subject, in that order.
///
/// Mutation this catches: the fallback order swapped or shortened — the person is shown a bare subject while
/// the token named an e-mail.
#[tokio::test]
#[ignore = "database"]
async fn a_name_falls_back_to_the_email_then_to_the_subject() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();

    let by_name = be::ok!(sign_in(pool, ISSUER, &profile("s1", Some("Name"), Some("e@x"), None)).await, "name given")?;
    let (name, _, _) = be::ok!(stored(pool, by_name).await, "the named row")?;
    be::eq!(&name, "Name")?;

    let by_email = be::ok!(sign_in(pool, ISSUER, &profile("s2", None, Some("e@x"), None)).await, "name absent")?;
    let (name, _, _) = be::ok!(stored(pool, by_email).await, "the email-named row")?;
    be::eq!(&name, "e@x", "the fallback name is the email")?;

    let by_subject = be::ok!(sign_in(pool, ISSUER, &profile("s3", None, None, None)).await, "both absent")?;
    let (name, _, _) = be::ok!(stored(pool, by_subject).await, "the subject-named row")?;
    be::eq!(&name, "s3", "the last fallback is the subject")?;
    Ok(())
}

/// A refreshed sign-in that loses its optional fields stores `NULL` again — the row shows the provider's
/// current state, not a stale avatar from two years back.
///
/// Mutation this catches: a `DO UPDATE` guarded by `COALESCE(EXCLUDED.x, users.x)` — a removed avatar or
/// e-mail would outlive its removal.
#[tokio::test]
#[ignore = "database"]
async fn a_refresh_clears_the_fields_the_provider_stopped_sending() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();

    let full =
        be::ok!(sign_in(pool, ISSUER, &profile("s4", Some("N"), Some("e@x"), Some("p"))).await, "the first sign-in")?;
    let refreshed = be::ok!(sign_in(pool, ISSUER, &profile("s4", Some("N"), None, None)).await, "the sparse second")?;
    be::eq!(refreshed, full)?;
    let (_, email, picture) = be::ok!(stored(pool, full).await, "the cleared row")?;
    be::none!(&email, "the email the provider stopped sending is gone")?;
    be::none!(&picture, "and so is the picture")?;
    Ok(())
}

/// The same `sub` from two issuers makes two members: the account is keyed by the pair, so a provider that
/// mints a matching subject opens its own account and never refreshes the other issuer's.
///
/// Mutation this catches: upserting on the bare `oidc_subject` — the second issuer's sign-in would answer
/// the first issuer's id and overwrite its name, which is an account takeover by subject collision.
#[tokio::test]
#[ignore = "database"]
async fn the_same_subject_from_two_issuers_makes_two_members() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();

    let first = be::ok!(
        sign_in(pool, "http://issuer-a.test", &profile("shared-sub", Some("From A"), Some("a@x"), None)).await,
        "the first issuer's sign-in"
    )?;
    let second = be::ok!(
        sign_in(pool, "http://issuer-b.test", &profile("shared-sub", Some("From B"), Some("b@x"), None)).await,
        "the second issuer's sign-in of the same subject"
    )?;
    be::sure!(first != second, "two issuers, two accounts")?;
    be::eq!(be::ok!(user_count(pool).await, "two accounts")?, 2, "the pair opened a second row")?;

    let (name_a, email_a, _) = be::ok!(stored(pool, first).await, "the first issuer's row")?;
    be::eq!(&name_a, "From A", "the second sign-in refreshed its own account, not the first")?;
    be::eq!(email_a.as_deref(), Some("a@x"), "and the first account kept its own email")?;

    let again = be::ok!(
        sign_in(pool, "http://issuer-b.test", &profile("shared-sub", Some("From B."), None, None)).await,
        "the second issuer again"
    )?;
    be::eq!(again, second, "the same issuer and subject is the same account")?;
    be::eq!(be::ok!(user_count(pool).await, "still two accounts")?, 2, "and still no third row")?;
    Ok(())
}
