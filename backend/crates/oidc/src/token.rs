//! ID-token verification: the compact JWS shape, the signature check, and the claims.
//!
//! The algorithm is decided by the key, never by the token header: an RSA key verifies only as RS256, an EC P-256
//! key only as ES256, and there is no path for `none` or `HS*`. The header's `alg` is read only to reject a token
//! that contradicts the key. The `kid` selects the key; without one, only a set with a single key is usable.
//!
//! The check is a pure decision: a refused token is a [`TokenVerdict::Refused`], an outcome every caller branches on
//! (an unknown `kid` earns a key-set refresh), not a failure. Inside this module the steps compose with `?` over
//! `Result<_, IdTokenError>`; only the verdict leaves it.

use super::jwks::{Jwk, JwksSet};

/// The clock skew tolerated on the `exp` / `iat` / `nbf` checks, in seconds.
pub(crate) const CLOCK_LEEWAY_SECS: u64 = 60;

/// What the verifier expects the token to carry.
#[derive(Debug, Clone)]
pub struct Expected {
    /// The exact `iss` value — matched verbatim, never by prefix.
    pub issuer: String,
    /// Our `client_id`; the token's `aud` must carry it.
    pub client_id: String,
    /// When `Some`, the token's `nonce` must match it (the replay guard); `None` leaves it unchecked.
    pub nonce: Option<String>,
}

/// The claims the caller takes from an accepted token.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VerifiedClaims {
    /// The `sub` claim, never empty: with the issuer, the identity an account is linked to.
    pub sub: String,
    /// The token's full claim object: [`crate::profile::Profile`] reads the member's fields from it.
    pub claims: serde_json::Map<String, serde_json::Value>,
}

/// What the check decided about a token.
#[derive(Debug, Clone, PartialEq, Eq)]
#[must_use]
pub enum TokenVerdict {
    /// Every check passed.
    Valid(VerifiedClaims),
    /// One check refused the token.
    Refused(IdTokenError),
}

/// Why a token was refused. The variants are for the log; the user is never told which check refused.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum IdTokenError {
    /// Not three base64url segments, or a header or payload that is not a JSON object.
    #[error("id_token: malformed JWS")]
    Malformed,
    /// The header's `kid` names no key in the set — the caller's cue to refresh the set once.
    #[error("id_token: unknown kid")]
    UnknownKid,
    /// The header carries no `kid` and the set holds none or several keys.
    #[error("id_token: no usable key for the token")]
    NoUsableKey,
    /// The header's `alg` contradicts the key's verification algorithm.
    #[error("id_token: header alg contradicts the key")]
    AlgorithmMismatch,
    /// The signature does not verify under the key's algorithm.
    #[error("id_token: bad signature")]
    BadSignature,
    /// `iss` is not the expected issuer, exactly.
    #[error("id_token: bad issuer")]
    IssuerMismatch,
    /// `aud` does not carry our `client_id`.
    #[error("id_token: bad audience")]
    AudienceMismatch,
    /// `exp` is in the past beyond [`CLOCK_LEEWAY_SECS`].
    #[error("id_token: expired")]
    Expired,
    /// `iat` is in the future beyond [`CLOCK_LEEWAY_SECS`].
    #[error("id_token: issued in the future")]
    IssuedInFuture,
    /// `nbf` is in the future beyond [`CLOCK_LEEWAY_SECS`].
    #[error("id_token: not yet valid")]
    NotYetValid,
    /// `nonce` differs from the expected one.
    #[error("id_token: bad nonce")]
    NonceMismatch,
    /// A required claim is absent or not of the expected type.
    #[error("id_token: malformed claim `{0}`")]
    MalformedClaim(&'static str),
}

/// Verifies an ID token against the provider's key set at `now`, in unix seconds: the caller's clock, so fixtures
/// whose `iat`/`exp` are fixed can name theirs.
pub fn verify_id_token_at(set: &JwksSet, expected: &Expected, token: &str, now: u64) -> TokenVerdict {
    match check_token(set, expected, token, now) {
        Ok(claims) => TokenVerdict::Valid(claims),
        Err(refused) => TokenVerdict::Refused(refused),
    }
}

/// The checks in order: shape, key, header, signature, claims; the first refusal ends them.
fn check_token(set: &JwksSet, expected: &Expected, token: &str, now: u64) -> Result<VerifiedClaims, IdTokenError> {
    let (header_b64, payload_b64, signature_b64) = split_jws(token)?;
    let header = decode_json_part(header_b64)?;
    let payload = decode_json_part(payload_b64)?;
    let signature = super::decode_b64(signature_b64).ok_or(IdTokenError::Malformed)?;

    let key = resolve_key(set, header.get("kid").and_then(serde_json::Value::as_str))?;
    check_header_alg(key, header.get("alg").and_then(serde_json::Value::as_str))?;

    // The signed message is `header.payload` as it arrived; re-encoding the header would break the check.
    let message = format!("{header_b64}.{payload_b64}");
    verify_signature(key, message.as_bytes(), &signature)?;

    check_claims(&payload, expected, now)
}

/// Split a compact JWS into exactly three parts; base64url validity is checked at decode time.
pub(super) fn split_jws(token: &str) -> Result<(&str, &str, &str), IdTokenError> {
    let mut pieces = token.split('.');
    let (Some(header), Some(payload), Some(signature)) = (pieces.next(), pieces.next(), pieces.next()) else {
        return Err(IdTokenError::Malformed);
    };
    let fourth = pieces.next();
    if fourth.is_some() {
        return Err(IdTokenError::Malformed);
    }
    Ok((header, payload, signature))
}

/// Decode one base64url JWS part that must be a JSON object.
fn decode_json_part(part: &str) -> Result<serde_json::Value, IdTokenError> {
    let bytes = super::decode_b64(part).ok_or(IdTokenError::Malformed)?;
    // Unparseable JSON is the same refusal as a bad segment: a verdict, which carries no cause by design.
    let value: serde_json::Value = match serde_json::from_slice(&bytes) {
        Ok(value) => value,
        Err(_unparseable) => return Err(IdTokenError::Malformed),
    };
    if value.is_object() { Ok(value) } else { Err(IdTokenError::Malformed) }
}

/// Pick the key a token is verified with: by `kid`, or without one the set's only key — several keys and no `kid`
/// is ambiguous, not guessable.
pub(super) fn resolve_key<'a>(set: &'a JwksSet, kid: Option<&'a str>) -> Result<&'a Jwk, IdTokenError> {
    match kid {
        Some(kid) => set.by_kid(kid).ok_or(IdTokenError::UnknownKid),
        None => set.sole_key().ok_or(IdTokenError::NoUsableKey),
    }
}

/// Reject a header `alg` that contradicts the key's algorithm; an absent `alg` passes. It never selects one.
pub(super) fn check_header_alg(key: &Jwk, alg: Option<&str>) -> Result<(), IdTokenError> {
    let expected = match key {
        Jwk::Rsa { .. } => "RS256",
        Jwk::EcP256 { .. } => "ES256",
    };
    match alg {
        Some(alg) if alg != expected => Err(IdTokenError::AlgorithmMismatch),
        Some(_) | None => Ok(()),
    }
}

/// Verify the JWS signature under the key's own algorithm.
pub(super) fn verify_signature(key: &Jwk, message: &[u8], signature: &[u8]) -> Result<(), IdTokenError> {
    let verified = match key {
        Jwk::Rsa { n, e, .. } => {
            aws_lc_rs::signature::RsaPublicKeyComponents { n: n.as_slice(), e: e.as_slice() }
                .verify(&aws_lc_rs::signature::RSA_PKCS1_2048_8192_SHA256, message, signature)
                .is_ok()
        }
        Jwk::EcP256 { x, y, .. } => {
            // The key is the uncompressed point 0x04 ‖ x ‖ y; `_FIXED` matches JWS's raw r‖s signature, not DER.
            let mut point = Vec::with_capacity(65);
            point.push(0x04);
            point.extend_from_slice(x);
            point.extend_from_slice(y);
            aws_lc_rs::signature::UnparsedPublicKey::new(&aws_lc_rs::signature::ECDSA_P256_SHA256_FIXED, &point)
                .verify(message, signature)
                .is_ok()
        }
    };
    if verified { Ok(()) } else { Err(IdTokenError::BadSignature) }
}

/// The claim checks, run after the signature: issuer, audience, the time window, and the nonce.
pub(super) fn check_claims(
    payload: &serde_json::Value,
    expected: &Expected,
    now: u64,
) -> Result<VerifiedClaims, IdTokenError> {
    let issuer = claim_str(payload, "iss").ok_or(IdTokenError::MalformedClaim("iss"))?;
    if issuer != expected.issuer {
        return Err(IdTokenError::IssuerMismatch);
    }
    check_audience(payload.get("aud").ok_or(IdTokenError::MalformedClaim("aud"))?, &expected.client_id)?;
    let exp = claim_num(payload, "exp").ok_or(IdTokenError::MalformedClaim("exp"))?;
    if exp <= now.saturating_sub(CLOCK_LEEWAY_SECS) {
        return Err(IdTokenError::Expired);
    }
    if claim_num(payload, "iat").is_some_and(|iat| iat > now.saturating_add(CLOCK_LEEWAY_SECS)) {
        return Err(IdTokenError::IssuedInFuture);
    }
    if claim_num(payload, "nbf").is_some_and(|nbf| nbf > now.saturating_add(CLOCK_LEEWAY_SECS)) {
        return Err(IdTokenError::NotYetValid);
    }
    if let Some(expected_nonce) = &expected.nonce {
        let nonce = claim_str(payload, "nonce").ok_or(IdTokenError::MalformedClaim("nonce"))?;
        if nonce != expected_nonce {
            return Err(IdTokenError::NonceMismatch);
        }
    }
    // The account is keyed by the issuer and `sub`: an empty `sub` would be one identity shared by every such
    // token.
    let sub = claim_str(payload, "sub").filter(|sub| !sub.is_empty()).ok_or(IdTokenError::MalformedClaim("sub"))?;
    Ok(VerifiedClaims { sub: sub.to_owned(), claims: payload.as_object().cloned().unwrap_or_default() })
}

/// `aud` is a string or an array of strings (RFC 7519); our `client_id` must be among them, exactly.
pub(super) fn check_audience(aud: &serde_json::Value, client_id: &str) -> Result<(), IdTokenError> {
    let carries = match aud {
        serde_json::Value::String(aud) => aud == client_id,
        serde_json::Value::Array(auds) => auds.iter().any(|a| a.as_str() == Some(client_id)),
        _ => false,
    };
    if carries { Ok(()) } else { Err(IdTokenError::AudienceMismatch) }
}

fn claim_str<'a>(payload: &'a serde_json::Value, name: &str) -> Option<&'a str> {
    payload.get(name).and_then(serde_json::Value::as_str)
}

fn claim_num(payload: &serde_json::Value, name: &str) -> Option<u64> {
    payload.get(name).and_then(serde_json::Value::as_u64)
}

/// Current time in unix seconds; a pre-epoch clock reads as zero.
pub fn now_seconds() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs())
}
