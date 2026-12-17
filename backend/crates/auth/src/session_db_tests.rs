//! [`crate::session`] against a real PostgreSQL: mint, resolve, expire, revoke — and what the row actually
//! holds. They carry `#[ignore = "database"]` and run under `just test-db`, except the one that needs a
//! store that cannot be reached at all: the shape guard says a malformed token never asks a question, and
//! that is only observable against a database that could never answer one.

use crate::session::{self};
use crate::sign_in::sign_in;
use erris::be;
use erris::prelude::*;
use model::id::UserId;
use oidc::Profile;
use sqlx::PgPool;
use testkit::Database;

/// The issuer the test accounts are signed in under; the account is keyed by the pair of it and the subject.
const ISSUER: &str = "http://issuer.test";

/// A signed-in test account with a known name.
async fn member(pool: &PgPool, subject: &str) -> erris::Result<UserId> {
    let profile = Profile {
        subject: subject.to_string(),
        email: Some(format!("{subject}@example")),
        email_verified: None,
        name: Some(format!("Member {subject}")),
        picture: None,
    };
    Ok(sign_in(pool, ISSUER, &profile).await?)
}

/// The raw rows of `sessions`: hash bytes and expiry, for the tests that read the table itself.
async fn token_hashes(pool: &PgPool) -> erris::Result<Vec<Vec<u8>>> {
    Ok(sqlx::query_scalar("SELECT token_hash FROM sessions").fetch_all(pool).await?)
}

/// A minted token resolves to exactly its member; a token nobody minted resolves to nobody.
///
/// Mutation this catches: resolve joining the wrong user, or answering `Some` for a token the table never
/// saw (a hash computed from something other than the token's characters).
#[tokio::test]
#[ignore = "database"]
async fn a_minted_token_resolves_to_its_member_and_no_other_token_resolves() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let user = be::ok!(member(pool, "resolve-a").await, "a signed-in member")?;

    let token = be::ok!(session::issue(pool, user, 1).await, "a minted session")?;
    be::eq!(token.as_str().len(), 43, "the token is 43 base64url characters")?;

    let resolved = be::ok!(session::resolve(pool, token.as_str()).await, "the resolve")?;
    let member = be::some!(resolved, "the minted token resolves")?;
    be::eq!(member.id, user)?;
    be::eq!(&member.name, "Member resolve-a")?;
    be::eq!(member.email.as_deref(), Some("resolve-a@example"))?;
    be::none!(&member.picture_url, "the profile carried no picture")?;

    let other = be::ok!(session::issue(pool, user, 1).await, "a second mint")?;
    let foreign = be::ok!(session::resolve(pool, other.as_str()).await, "resolving a token of another session")?;
    be::some!(foreign, "a second live session of the same user also resolves")?;

    // A token from a session that was revoked resolves to nobody.
    be::ok!(session::revoke(pool, other.as_str()).await, "revoking it")?;
    let gone = be::ok!(session::resolve(pool, other.as_str()).await, "resolving after the revoke")?;
    be::none!(gone, "a revoked token resolves to nobody")?;
    Ok(())
}

/// The stored row holds BLAKE3 of the token and nowhere the token itself: a database copy cannot replay a
/// session (D-010).
///
/// Mutation this catches: storing the raw token, or hashing the decoded bytes instead of the cookie's exact
/// characters — the stored hash then matches neither the token nor its own hash.
#[tokio::test]
#[ignore = "database"]
async fn the_row_holds_the_hash_and_nowhere_the_token() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let user = be::ok!(member(pool, "hash-a").await, "a signed-in member")?;

    let token = be::ok!(session::issue(pool, user, 1).await, "a minted session")?;
    let hashes = be::ok!(token_hashes(pool).await, "the table's hashes")?;
    let stored = be::some!(hashes.first(), "the mint wrote its row")?;
    let want = blake3::hash(token.as_str().as_bytes());
    be::eq!(stored.as_slice(), want.as_bytes(), "the stored hash is BLAKE3 of the token's characters")?;
    be::sure!(stored.len() == 32, "and it is 32 bytes")?;
    // A 32-byte hash cannot hold the 43-byte token: `windows` stands empty and the answer is "nowhere" —
    // which is exactly what a row storing the raw token would fail.
    be::sure!(
        !stored.windows(token.as_str().len()).any(|window| window == token.as_str().as_bytes()),
        "the token's own bytes appear nowhere in the row"
    )?;
    Ok(())
}

/// A session whose expiry has passed resolves to nobody, though its row stands until the next mint sweeps
/// it.
///
/// Mutation this catches: dropping the `expires_at > now()` from the resolve — an expired cookie would
/// keep its member forever.
#[tokio::test]
#[ignore = "database"]
async fn an_expired_session_resolves_to_nobody() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let user = be::ok!(member(pool, "expire-a").await, "a signed-in member")?;

    let token = be::ok!(session::issue(pool, user, 1).await, "a minted session")?;
    let moved = sqlx::query("UPDATE sessions SET expires_at = now() - interval '1 hour'").execute(pool).await;
    be::ok!(moved, "moving the expiry into the past")?;

    let resolved = be::ok!(session::resolve(pool, token.as_str()).await, "the resolve")?;
    be::none!(resolved, "the expired token resolves to nobody")?;
    Ok(())
}

/// Revoking deletes the row; resolving after it answers nobody; revoking a token the table never saw is
/// `Ok` — signing out of nothing is not an error.
///
/// Mutation this catches: `revoke` updating instead of deleting — the row would stand, resolvable, behind
/// a cleared cookie. That a database failure is not swallowed as `Ok` is caught on the closed pool, in
/// [`a_malformed_token_never_reaches_the_database`].
#[tokio::test]
#[ignore = "database"]
async fn revoke_deletes_the_session_and_an_unknown_token_revokes_nothing() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let user = be::ok!(member(pool, "revoke-a").await, "a signed-in member")?;

    let token = be::ok!(session::issue(pool, user, 1).await, "a minted session")?;
    be::ok!(session::revoke(pool, token.as_str()).await, "revoking it")?;
    let hashes = be::ok!(token_hashes(pool).await, "the table after the revoke")?;
    be::empty!(&hashes, "the revoked session's row is gone")?;

    be::ok!(session::revoke(pool, token.as_str()).await, "revoking it again is Ok")?;
    be::ok!(session::revoke(pool, &"A".repeat(43)).await, "an unknown-but-well-shaped token is Ok")?;
    Ok(())
}

/// Minting sweeps: the `issue` of any live sign-in deletes every session of every user whose expiry passed.
///
/// Mutation this catches: sweeping only the minting user's rows — another user's expired sessions would
/// pile up forever.
#[tokio::test]
#[ignore = "database"]
async fn issuing_a_session_sweeps_everyone_s_expired_rows() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let first = be::ok!(member(pool, "sweep-a").await, "member a")?;
    let second = be::ok!(member(pool, "sweep-b").await, "member b")?;

    let doomed = be::ok!(session::issue(pool, second, 1).await, "a session for b")?;
    let moved = sqlx::query("UPDATE sessions SET expires_at = now() - interval '1 hour' WHERE user_id = $1")
        .bind(second.0)
        .execute(pool)
        .await;
    be::ok!(moved, "expiring b's session")?;

    let fresh = be::ok!(session::issue(pool, first, 1).await, "a sign-in for a mints and sweeps")?;
    let hashes = be::ok!(token_hashes(pool).await, "the table after the sweep")?;
    be::eq!(hashes.len(), 1, "only the fresh session stands")?;
    let keep = be::ok!(session::resolve(pool, fresh.as_str()).await, "the fresh one resolves")?;
    be::some!(keep, "the fresh session survives its own sweep")?;
    let swept = be::ok!(session::resolve(pool, doomed.as_str()).await, "the swept one is gone")?;
    be::none!(swept, "the expired row was deleted, not just unresolvable")?;
    Ok(())
}

/// A well-shaped token nobody ever minted resolves to nobody. The shape guard's own promise — that a
/// malformed cookie never becomes a query — needs a store that cannot answer, so it lives in
/// [`a_malformed_token_never_reaches_the_database`]; what the real store proves here is the join: a
/// hash the table has never seen matches no row.
///
/// Mutation this catches: a `resolve` that answers somebody when the hash matches no row — an unknown
/// cookie would sign in whoever the query happens to return.
#[tokio::test]
#[ignore = "database"]
async fn a_well_shaped_token_the_table_never_saw_resolves_to_nobody() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();

    let resolved = be::ok!(session::resolve(pool, &"A".repeat(43)).await, "the well-shaped unknown token")?;
    be::none!(resolved, "an unknown well-shaped token resolves to nobody")?;
    Ok(())
}

/// The shape guard, pinned on a store that cannot answer: a token that is not 43 base64url characters is
/// refused without a database question — against this pool (a closed port, a three-second acquire budget)
/// `resolve` may answer `None` and `revoke` may answer `Ok` only by never asking, whatever the shape —
/// while the same closed pool shows the guard is not a blanket silence: the well-shaped `revoke` does
/// reach the store, and a store that cannot answer returns its error rather than a swallowed `Ok`.
///
/// Mutation this catches: dropping the shape check — the right-length, off-alphabet token would reach
/// the closed pool and answer an error where `None` is asserted; swallowing a failed `DELETE` as `Ok` —
/// the last assertion fails; and a shape check that refused well-shaped tokens — the last `revoke` would
/// answer `Ok` without a database, and fail there too.
#[tokio::test]
async fn a_malformed_token_never_reaches_the_database() -> erris::Result<()> {
    // A lazy pool aimed at a closed port: it opens without a database and never reaches one. The short
    // acquire budget is the pool's own patience, not a connect knob — sqlx retries a failed connect until
    // it runs out — and three seconds is patience enough to fail the way the guard demands.
    let pool = sqlx::postgres::PgPoolOptions::new()
        .max_connections(1)
        .acquire_timeout(std::time::Duration::from_secs(3))
        .connect_lazy("postgres://titus:titus_dev_password@127.0.0.1:1/titus")?;

    // A 43-character value with one character off the base64url alphabet: right length, wrong shape —
    // exactly the value that would sail past a length-only check and reach the query.
    let off_alphabet = format!("{}*", "A".repeat(42));
    for bad in ["", "short", &"A".repeat(42), &"A".repeat(44), &"*".repeat(43), off_alphabet.as_str()] {
        let resolved = be::ok!(session::resolve(&pool, bad).await, "`{bad}` is answered without a database")?;
        be::none!(resolved, "`{bad}` is no token shape and must not become a database question")?;
        be::ok!(session::revoke(&pool, bad).await, "and revoking it revokes nothing, again without a database")?;
    }

    // The well-shaped one is a store question: the closed port must answer with its failure, not with `Ok`.
    let failed = session::revoke(&pool, &"A".repeat(43)).await;
    be::sure!(failed.is_err(), "a well-shaped revoke on a store that cannot answer returns its error, never `Ok`")?;
    Ok(())
}
