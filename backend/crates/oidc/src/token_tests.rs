//! Unit tests for [`crate::token`].

use super::jwks::{Jwk, JwksSet};
use crate::token::*;
use aws_lc_rs::signature::KeyPair as _;
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use erris::prelude::*;

fn rsa_set() -> erris::Result<JwksSet> {
    JwksSet::from_json(r#"{ "keys": [ { "kty": "RSA", "kid": "a", "n": "AQAB", "e": "AQAB" } ] }"#).track()
}

fn two_key_set() -> erris::Result<JwksSet> {
    // 43 'A's decode to 32 zero bytes — a valid P-256 coordinate length.
    let point = "A".repeat(43);
    let json = format!(
        "{{ \"keys\": [ {{ \"kty\": \"RSA\", \"kid\": \"a\", \"n\": \"AQAB\", \"e\": \"AQAB\" }}, {{ \"kty\": \
         \"EC\", \"crv\": \"P-256\", \"kid\": \"b\", \"x\": \"{point}\", \"y\": \"{point}\" }} ] }}"
    );
    JwksSet::from_json(&json).track()
}

#[test]
fn key_resolution_is_by_kid_or_the_sole_key() -> erris::Result<()> {
    let one = rsa_set()?;
    assert!(resolve_key(&one, Some("a")).is_ok(), "a known kid resolves");
    assert!(resolve_key(&one, Some("nope")).is_err(), "an unknown kid is refused");
    assert!(resolve_key(&one, None).is_ok(), "a single key covers a header without kid");

    let two = two_key_set()?;
    assert!(resolve_key(&two, Some("a")).is_ok());
    assert!(resolve_key(&two, None).is_err(), "no kid, several keys: ambiguous, refused");
    Ok(())
}

#[test]
fn the_header_alg_only_rejects_it_never_selects() -> erris::Result<()> {
    let one = rsa_set()?;
    let key = resolve_key(&one, Some("a"))?;
    assert_eq!(check_header_alg(key, Some("RS256")).ok(), Some(()), "the key's own algorithm passes");
    assert_eq!(
        check_header_alg(key, Some("none")).err(),
        Some(IdTokenError::AlgorithmMismatch),
        "`none` contradicts the key"
    );
    assert_eq!(
        check_header_alg(key, Some("HS256")).err(),
        Some(IdTokenError::AlgorithmMismatch),
        "a symmetric algorithm contradicts the key"
    );
    assert_eq!(
        check_header_alg(key, Some("ES256")).err(),
        Some(IdTokenError::AlgorithmMismatch),
        "another key's algorithm contradicts this key"
    );
    assert_eq!(check_header_alg(key, None).ok(), Some(()), "an absent alg is not a contradiction");

    let two = two_key_set()?;
    let ec = resolve_key(&two, Some("b"))?;
    assert_eq!(check_header_alg(ec, Some("ES256")).ok(), Some(()));
    assert_eq!(
        check_header_alg(ec, Some("RS256")).err(),
        Some(IdTokenError::AlgorithmMismatch),
        "RSA claims against an EC key are refused"
    );
    Ok(())
}

fn base_pairs() -> Vec<(&'static str, serde_json::Value)> {
    vec![
        ("iss", "https://idp.example.com".into()),
        ("aud", "titus-client".into()),
        ("sub", "sub-1".into()),
        ("nonce", "n-1".into()),
        ("iat", 900u64.into()),
        ("exp", 2000u64.into()),
    ]
}

fn claims_with(pairs: &[(&str, serde_json::Value)]) -> serde_json::Value {
    let mut map = serde_json::Map::new();
    for (key, value) in pairs {
        map.insert((*key).to_string(), value.clone());
    }
    map.into()
}

fn set_claim(pairs: &mut Vec<(&str, serde_json::Value)>, name: &str, value: serde_json::Value) {
    if let Some((_, v)) = pairs.iter_mut().find(|(k, _)| *k == name) {
        *v = value;
    }
}

fn expected() -> Expected {
    Expected { issuer: "https://idp.example.com".into(), client_id: "titus-client".into(), nonce: Some("n-1".into()) }
}

#[test]
fn valid_claims_pass_and_carry_sub_and_the_whole_claim_set() -> erris::Result<()> {
    let pairs: Vec<(&str, serde_json::Value)> =
        base_pairs().into_iter().chain(std::iter::once(("email", "u@example.com".into()))).collect();
    let payload = claims_with(&pairs);
    let claims = check_claims(&payload, &expected(), 1000)?;
    assert_eq!(claims.sub, "sub-1");
    assert_eq!(
        claims.claims,
        payload.as_object().cloned().unwrap_or_default(),
        "the accepted token's full claim set is carried for the profile"
    );
    Ok(())
}

#[test]
fn the_clock_checks_run_at_the_leeway_edges() -> erris::Result<()> {
    let now = 1000u64;
    // `exp` exactly one leeway old is expired; one second newer passes.
    let mut expired = base_pairs();
    set_claim(&mut expired, "exp", (now - CLOCK_LEEWAY_SECS).into());
    assert!(
        matches!(check_claims(&claims_with(&expired), &expected(), now).err(), Some(IdTokenError::Expired)),
        "exp at the leeway edge is expired"
    );
    let mut fresh = base_pairs();
    set_claim(&mut fresh, "exp", (now - CLOCK_LEEWAY_SECS + 1).into());
    assert!(check_claims(&claims_with(&fresh), &expected(), now).is_ok());

    // `iat` beyond the leeway into the future is refused; the edge is not.
    let mut far_iat = base_pairs();
    set_claim(&mut far_iat, "iat", (now + CLOCK_LEEWAY_SECS + 1).into());
    assert!(matches!(check_claims(&claims_with(&far_iat), &expected(), now).err(), Some(IdTokenError::IssuedInFuture)));
    let mut edge_iat = base_pairs();
    set_claim(&mut edge_iat, "iat", (now + CLOCK_LEEWAY_SECS).into());
    assert!(check_claims(&claims_with(&edge_iat), &expected(), now).is_ok());

    // `nbf` beyond the leeway into the future is refused; the edge is not.
    let mut nbf = base_pairs();
    nbf.push(("nbf", (now + CLOCK_LEEWAY_SECS + 1).into()));
    assert!(matches!(check_claims(&claims_with(&nbf), &expected(), now).err(), Some(IdTokenError::NotYetValid)));
    let mut nbf_ok = base_pairs();
    nbf_ok.push(("nbf", (now + CLOCK_LEEWAY_SECS).into()));
    assert!(check_claims(&claims_with(&nbf_ok), &expected(), now).is_ok());
    Ok(())
}

#[test]
fn the_audience_is_a_string_or_an_array_exact_match_only() -> erris::Result<()> {
    assert_eq!(check_audience(&serde_json::json!("titus-client"), "titus-client").ok(), Some(()));
    assert_eq!(check_audience(&serde_json::json!(["other", "titus-client"]), "titus-client").ok(), Some(()));
    assert_eq!(
        check_audience(&serde_json::json!(["other"]), "titus-client").err(),
        Some(IdTokenError::AudienceMismatch)
    );
    assert_eq!(
        check_audience(&serde_json::json!("titus"), "titus-client").err(),
        Some(IdTokenError::AudienceMismatch),
        "not a prefix"
    );
    assert_eq!(
        check_audience(&serde_json::json!(42), "42").err(),
        Some(IdTokenError::AudienceMismatch),
        "a numeric aud is not ours"
    );
    Ok(())
}

#[test]
fn the_issuer_matches_exactly_not_by_prefix() -> erris::Result<()> {
    let mut pairs = base_pairs();
    set_claim(&mut pairs, "iss", "https://idp.example.com.evil".into());
    assert!(matches!(check_claims(&claims_with(&pairs), &expected(), 1000).err(), Some(IdTokenError::IssuerMismatch)));
    Ok(())
}

#[test]
fn the_nonce_is_checked_only_when_expected() -> erris::Result<()> {
    let mut pairs = base_pairs();
    set_claim(&mut pairs, "nonce", "n-other".into());
    let claims = claims_with(&pairs);
    let open = Expected { nonce: None, ..expected() };
    assert!(check_claims(&claims, &open, 1000).is_ok(), "no expected nonce: unchecked");
    assert!(matches!(check_claims(&claims, &expected(), 1000).err(), Some(IdTokenError::NonceMismatch)));
    Ok(())
}

#[test]
fn missing_required_claims_are_named_in_the_error() -> erris::Result<()> {
    for name in ["iss", "aud", "exp", "sub"] {
        let pairs: Vec<(&str, serde_json::Value)> = base_pairs().into_iter().filter(|(k, _)| *k != name).collect();
        assert!(
            matches!(
                check_claims(&claims_with(&pairs), &expected(), 1000).err(),
                Some(IdTokenError::MalformedClaim(claim)) if claim == name
            ),
            "`{name}` must be refused as a missing required claim"
        );
    }
    Ok(())
}

/// The account is keyed by the issuer and `sub`, so an empty `sub` is no identity: refused as a missing one;
/// a present one passes.
#[test]
fn an_empty_sub_is_refused_as_a_missing_one() -> erris::Result<()> {
    let mut pairs = base_pairs();
    set_claim(&mut pairs, "sub", "".into());
    assert_eq!(check_claims(&claims_with(&pairs), &expected(), 1000).err(), Some(IdTokenError::MalformedClaim("sub")));
    let present = check_claims(&claims_with(&base_pairs()), &expected(), 1000).ok().map(|claims| claims.sub);
    assert_eq!(present.as_deref(), Some("sub-1"));
    Ok(())
}

#[test]
fn the_jws_shape_is_three_dot_separated_parts() -> erris::Result<()> {
    assert_eq!(split_jws("a.b.c").ok(), Some(("a", "b", "c")));
    assert_eq!(split_jws("a.b").err(), Some(IdTokenError::Malformed));
    assert_eq!(split_jws("a.b.c.d").err(), Some(IdTokenError::Malformed));
    assert_eq!(split_jws("").err(), Some(IdTokenError::Malformed));
    Ok(())
}

/// The signing input of a JWS, `base64url(header).base64url(payload)`; its content does not matter here.
const SIGNED_INPUT: &[u8] = b"eyJhbGciOiJSUzI1NiIsImtpZCI6ImEifQ.eyJzdWIiOiJzdWItMSJ9";

/// Catches a verifier that always says "no", and pins the key encoding: a JWKS carries `n` and `e` as big-endian
/// integers with no leading zero, not a DER-wrapped key.
#[test]
fn an_rsa_signature_from_a_real_key_verifies_and_a_tampered_one_does_not() -> erris::Result<()> {
    use aws_lc_rs::signature::KeyPair as _;

    let pair = aws_lc_rs::signature::RsaKeyPair::generate(aws_lc_rs::rsa::KeySize::Rsa2048)?;
    let mut signature = vec![0u8; pair.public_modulus_len()];
    pair.sign(
        &aws_lc_rs::signature::RSA_PKCS1_SHA256,
        &aws_lc_rs::rand::SystemRandom::new(),
        SIGNED_INPUT,
        &mut signature,
    )?;

    let public = pair.public_key();
    let key = Jwk::Rsa {
        kid: Some("a".into()),
        n: public.modulus().big_endian_without_leading_zero().to_vec(),
        e: public.exponent().big_endian_without_leading_zero().to_vec(),
    };

    assert_eq!(verify_signature(&key, SIGNED_INPUT, &signature).ok(), Some(()));

    assert_eq!(verify_signature(&key, b"not what was signed", &signature).err(), Some(IdTokenError::BadSignature));
    let mut tampered = signature.clone();
    if let Some(last) = tampered.last_mut() {
        *last ^= 0x01;
    }
    assert_eq!(verify_signature(&key, SIGNED_INPUT, &tampered).err(), Some(IdTokenError::BadSignature));
    Ok(())
}

/// JWS carries the raw `r ‖ s` pair, so the verifier must use `_FIXED`; a DER signature (what OpenSSL hands out)
/// must be refused.
#[test]
fn an_ecdsa_p256_signature_from_a_real_key_verifies_in_the_fixed_encoding() -> erris::Result<()> {
    use aws_lc_rs::signature::KeyPair as _;

    let rng = aws_lc_rs::rand::SystemRandom::new();
    // Kept as PKCS#8 so the DER check below can sign with the same key under the other encoding.
    let pkcs8 = aws_lc_rs::signature::EcdsaKeyPair::generate_pkcs8(
        &aws_lc_rs::signature::ECDSA_P256_SHA256_FIXED_SIGNING,
        &rng,
    )?;
    let pair = aws_lc_rs::signature::EcdsaKeyPair::from_pkcs8(
        &aws_lc_rs::signature::ECDSA_P256_SHA256_FIXED_SIGNING,
        pkcs8.as_ref(),
    )?;
    let signature = pair.sign(&rng, SIGNED_INPUT)?;

    // The public key is the uncompressed point `0x04 ‖ x ‖ y`; a JWKS publishes `x` and `y`.
    let point = pair.public_key().as_ref();
    let coordinates = point
        .split_first()
        .filter(|(tag, rest)| **tag == 0x04 && rest.len() == 64)
        .map(|(_, rest)| rest.split_at(32))
        .ok_or_report("a P-256 public key must be 0x04 followed by two 32-byte coordinates")?;
    let key = Jwk::EcP256 { kid: Some("b".into()), x: coordinates.0.to_vec(), y: coordinates.1.to_vec() };

    assert_eq!(signature.as_ref().len(), 64, "JWS carries r ‖ s, never DER");
    assert_eq!(verify_signature(&key, SIGNED_INPUT, signature.as_ref()).ok(), Some(()));

    assert_eq!(
        verify_signature(&key, b"not what was signed", signature.as_ref()).err(),
        Some(IdTokenError::BadSignature)
    );

    // Passes only if the verifier were on an `_ASN1` algorithm, under which every real provider would fail.
    let der_pair = aws_lc_rs::signature::EcdsaKeyPair::from_pkcs8(
        &aws_lc_rs::signature::ECDSA_P256_SHA256_ASN1_SIGNING,
        pkcs8.as_ref(),
    )?;
    let der = der_pair.sign(&rng, SIGNED_INPUT)?;
    assert_eq!(verify_signature(&key, SIGNED_INPUT, der.as_ref()).err(), Some(IdTokenError::BadSignature));
    Ok(())
}

/// A stand-in provider's signing key; a second pair signs as one that never reaches the key set.
fn signing_pair() -> erris::Result<aws_lc_rs::signature::RsaKeyPair> {
    let pair = aws_lc_rs::signature::RsaKeyPair::generate(aws_lc_rs::rsa::KeySize::Rsa2048)?;
    Ok(pair)
}

/// The key set a provider would publish: this public key under `kid`, in the JWKS shape it is parsed from.
fn jwks_with(kid: &str, pair: &aws_lc_rs::signature::RsaKeyPair) -> erris::Result<JwksSet> {
    let public = pair.public_key();
    let n = URL_SAFE_NO_PAD.encode(public.modulus().big_endian_without_leading_zero());
    let e = URL_SAFE_NO_PAD.encode(public.exponent().big_endian_without_leading_zero());
    JwksSet::from_json(&format!(r#"{{ "keys": [ {{ "kty": "RSA", "kid": "{kid}", "n": "{n}", "e": "{e}" }} ] }}"#))
}

/// A token header naming an algorithm, and the key it claims selects, as a provider would send it.
fn header(alg: &str, kid: &str) -> serde_json::Value {
    serde_json::json!({ "alg": alg, "kid": kid })
}

/// An RS256 token over `header`.`payload` signed by `pair`: what a real provider answers with, byte for byte.
fn signed_token(
    header: &serde_json::Value,
    payload: &serde_json::Value,
    pair: &aws_lc_rs::signature::RsaKeyPair,
) -> erris::Result<String> {
    let header_b64 = URL_SAFE_NO_PAD.encode(header.to_string());
    let payload_b64 = URL_SAFE_NO_PAD.encode(payload.to_string());
    let message = format!("{header_b64}.{payload_b64}");
    let mut signature = vec![0u8; pair.public_modulus_len()];
    let rng = aws_lc_rs::rand::SystemRandom::new();
    pair.sign(&aws_lc_rs::signature::RSA_PKCS1_SHA256, &rng, message.as_bytes(), &mut signature)?;
    Ok(format!("{message}.{}", URL_SAFE_NO_PAD.encode(&signature)))
}

/// The whole check, end to end, on real RSA signatures over the key set a provider would publish: one accepted
/// token, then one row per security property — a key outside the set, an `alg: none` header signed and unsigned,
/// an `HS256` header over an RSA key, an expired token, a foreign `aud`, a wrong `nonce`.
///
/// Mutation: removing any check from `check_token` / `check_claims`, or letting the header decide the algorithm,
/// lets its row through.
#[test]
fn the_whole_check_accepts_one_token_and_refuses_every_forgery_aimed_at_it() -> erris::Result<()> {
    let published = signing_pair()?;
    let outsider = signing_pair()?;
    let set = jwks_with("a", &published)?;
    let now = 1000u64;
    let good = claims_with(&base_pairs());

    let token = signed_token(&header("RS256", "a"), &good, &published)?;
    let verdict = verify_id_token_at(&set, &expected(), &token, now);
    assert!(matches!(verdict, TokenVerdict::Valid(_)), "a token signed by the published key must be accepted");

    // Signed by a key the set never carried; the header still names the published `kid`, and the signature answers.
    let token = signed_token(&header("RS256", "a"), &good, &outsider)?;
    let verdict = verify_id_token_at(&set, &expected(), &token, now);
    assert_eq!(
        verdict,
        TokenVerdict::Refused(IdTokenError::BadSignature),
        "a key outside the set must not sign anyone in"
    );

    // `alg: none`, signed anyway: the key decides the algorithm, and `none` contradicts it.
    let token = signed_token(&header("none", "a"), &good, &published)?;
    let verdict = verify_id_token_at(&set, &expected(), &token, now);
    assert_eq!(verdict, TokenVerdict::Refused(IdTokenError::AlgorithmMismatch), "`none` contradicts the key");

    // The same header with the signature dropped: refused for the same reason, never accepted unsigned.
    let signed = signed_token(&header("none", "a"), &good, &published)?;
    let (message, _signature) = signed.rsplit_once('.').ok_or_report("a signed token carries its signature")?;
    let verdict = verify_id_token_at(&set, &expected(), &format!("{message}."), now);
    assert_eq!(
        verdict,
        TokenVerdict::Refused(IdTokenError::AlgorithmMismatch),
        "`none` is refused whether it signs or not"
    );

    // Algorithm confusion the other way: a header naming the symmetric `HS256` while the key is RSA.
    let token = signed_token(&header("HS256", "a"), &good, &published)?;
    let verdict = verify_id_token_at(&set, &expected(), &token, now);
    assert_eq!(
        verdict,
        TokenVerdict::Refused(IdTokenError::AlgorithmMismatch),
        "the header never selects the algorithm"
    );

    // Expired: `exp` exactly one leeway old is past.
    let mut stale = base_pairs();
    set_claim(&mut stale, "exp", (now - CLOCK_LEEWAY_SECS).into());
    let token = signed_token(&header("RS256", "a"), &claims_with(&stale), &published)?;
    let verdict = verify_id_token_at(&set, &expected(), &token, now);
    assert_eq!(verdict, TokenVerdict::Refused(IdTokenError::Expired), "an expired token is refused past the leeway");

    // A foreign audience: another client's token is not ours.
    let mut foreign = base_pairs();
    set_claim(&mut foreign, "aud", "other-client".into());
    let token = signed_token(&header("RS256", "a"), &claims_with(&foreign), &published)?;
    let verdict = verify_id_token_at(&set, &expected(), &token, now);
    assert_eq!(verdict, TokenVerdict::Refused(IdTokenError::AudienceMismatch), "`aud` must carry our client id");

    // A replayed nonce: signed by the real key, for a different login.
    let mut replayed = base_pairs();
    set_claim(&mut replayed, "nonce", "n-evil".into());
    let token = signed_token(&header("RS256", "a"), &claims_with(&replayed), &published)?;
    let verdict = verify_id_token_at(&set, &expected(), &token, now);
    assert_eq!(verdict, TokenVerdict::Refused(IdTokenError::NonceMismatch), "the nonce guard holds end to end");
    Ok(())
}
