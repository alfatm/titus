//! The session lifecycle: a minted random token, its hash in the database, and nothing else.
//!
//! The token is 32 random bytes as unpadded base64url — 43 characters from the unreserved set, so it rides a
//! cookie with no encoding. The database only ever sees [`blake3`] of it (D-010): a copy of `sessions` hands
//! out no live credential. Expiry is computed and checked on the database's clock (`now()`), never the
//! server's, so one row agrees with itself whatever the server's clock did.

use crate::Member;
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use erris::prelude::*;
use model::id::UserId;
use sqlx::{PgPool, Row as _};

/// The randomness behind a session token: 32 bytes, 43 base64url characters.
const TOKEN_BYTES: usize = 32;

/// The number of characters [`TOKEN_BYTES`] encode to; the length [`token_hash`] demands before it queries.
const TOKEN_CHARS: usize = 43;

/// A minted session token: the raw value for the cookie. Hand-written `Debug` because a log line must never
/// print a live credential.
pub struct SessionToken(String);

impl SessionToken {
    /// The token exactly as it goes into the cookie.
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl std::fmt::Debug for SessionToken {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("<redacted>")
    }
}

/// Mints a session for `user` living `lifetime_hours`: the row holds only the token's hash, and the same
/// transaction deletes every session whose expiry has passed — the sweep rides the sign-ins that prove
/// somebody is still signing in, so no timed task is needed for a table that only grows at sign-in.
pub async fn issue(pool: &PgPool, user: UserId, lifetime_hours: u32) -> erris::Result<SessionToken> {
    let mut bytes = [0u8; TOKEN_BYTES];
    getrandom::fill(&mut bytes)?;
    let token = SessionToken(URL_SAFE_NO_PAD.encode(bytes));
    let hash = token_hash(&token.0).ok_or_report("the minted token fails its own shape check")?;

    let mut tx = pool.begin().await?;
    sqlx::query("DELETE FROM sessions WHERE expires_at <= now()").execute(&mut *tx).await?;
    // `make_interval` takes `int`; the hours arrive as the widest signed type so no value can wrap,
    // and PostgreSQL narrows them.
    sqlx::query(
        "INSERT INTO sessions (token_hash, user_id, expires_at)
         VALUES ($1, $2, now() + make_interval(hours => $3::int))",
    )
    .bind(hash.to_vec())
    .bind(user.0)
    .bind(i64::from(lifetime_hours))
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(token)
}

/// The member behind a token, or `None` for a token that is unknown, expired, or of no shape a minted token
/// can have — checked before any query, so a forged cookie of the wrong shape costs no round trip.
pub async fn resolve(pool: &PgPool, token: &str) -> erris::Result<Option<Member>> {
    let Some(hash) = token_hash(token) else {
        return Ok(None);
    };
    let row = sqlx::query(
        "SELECT u.id, u.name, u.email, u.picture_url
         FROM sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = $1 AND s.expires_at > now()",
    )
    .bind(hash.to_vec())
    .fetch_optional(pool)
    .await?;
    let Some(row) = row else {
        return Ok(None);
    };
    Ok(Some(Member {
        id: UserId(row.get::<uuid::Uuid, _>("id")),
        name: row.get("name"),
        email: row.get("email"),
        picture_url: row.get("picture_url"),
    }))
}

/// Deletes the session behind a token. An unknown token — or one of no shape a token can have — is `Ok`:
/// there is nothing to delete, which is exactly what signing out means for it.
pub async fn revoke(pool: &PgPool, token: &str) -> erris::Result<()> {
    let Some(hash) = token_hash(token) else {
        return Ok(());
    };
    sqlx::query("DELETE FROM sessions WHERE token_hash = $1").bind(hash.to_vec()).execute(pool).await?;
    Ok(())
}

/// What `sessions.token_hash` holds for `token`: BLAKE3 of its exact characters, `None` before any query
/// for anything that is not 43 unpadded base64url characters. A cookie is client state; a value of the wrong
/// shape is a refusal, not a database question.
fn token_hash(token: &str) -> Option<[u8; 32]> {
    if token.len() != TOKEN_CHARS {
        return None;
    }
    // Decoding also decides the alphabet and the trailing bits: a padded or off-alphabet value never
    // resolves, whatever it hashes to.
    URL_SAFE_NO_PAD.decode(token).ok()?;
    Some(*blake3::hash(token.as_bytes()).as_bytes())
}
