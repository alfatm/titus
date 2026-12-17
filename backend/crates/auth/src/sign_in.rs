//! The account behind a verified sign-in: created on the first one, refreshed on every one, keyed by the
//! profile's subject alone.
//!
//! Keyed by `sub` because no account exists before its first sign-in — there is nothing an e-mail could be
//! linked to (D-010). The refresh is what keeps the workspace's names in step with the identity provider
//! without ever touching the id: the same subject answers the same `UserId` for the life of the install.

use erris::prelude::*;
use model::id::UserId;
use sqlx::PgPool;

/// Creates the account on its first sign-in and refreshes name, e-mail and picture on every one; answers
/// its id.
///
/// One statement, so two sign-ins of the same new subject cannot both see "first": `INSERT … ON CONFLICT
/// (oidc_subject) DO UPDATE … RETURNING id` answers the id either way it went. The name falls back to the
/// e-mail, then to the subject: the provider need not send either, but the column holds a name, and a person
/// is better known by their own subject than by a blank.
pub async fn sign_in(pool: &PgPool, profile: &oidc::Profile) -> erris::Result<UserId> {
    let name = profile.name.clone().or_else(|| profile.email.clone()).unwrap_or_else(|| profile.subject.clone());
    // The id is minted here and used only if the insert wins the conflict; the conflict path keeps the
    // stored id and answers it.
    let id = UserId::generate();
    let stored: uuid::Uuid = sqlx::query_scalar(
        "INSERT INTO users (id, oidc_subject, name, email, picture_url)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (oidc_subject) DO UPDATE
             SET name = EXCLUDED.name, email = EXCLUDED.email, picture_url = EXCLUDED.picture_url
         RETURNING id",
    )
    .bind(id.0)
    .bind(&profile.subject)
    .bind(&name)
    .bind(profile.email.as_deref())
    .bind(profile.picture.as_deref())
    .fetch_one(pool)
    .await
    .wrap_report(format_args!("signing in the subject {}", profile.subject))?;
    Ok(UserId(stored))
}
