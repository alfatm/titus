//! The provider's key set (JWKS, RFC 7517).
//!
//! Only RSA and EC P-256 signing keys survive parsing. Any other entry is skipped, not an error: providers publish
//! encryption keys beside signing keys, and one key we cannot read must not reject the set.

use erris::prelude::*;

/// How long a fetched set stays trusted: providers rotate keys, but a fetch per login is too many.
pub const JWKS_TTL_SECS: u64 = 15 * 60;

pub use super::cache::MIN_REFRESH_SECS;

/// A signing key we can verify with. The variant alone decides the signature algorithm, never the token header.
#[derive(Debug)]
pub enum Jwk {
    /// `kty: "RSA"` — modulus and exponent, big-endian, no leading zeros.
    Rsa { kid: Option<String>, n: Vec<u8>, e: Vec<u8> },
    /// `kty: "EC", crv: "P-256"` — point coordinates, 32 bytes each.
    EcP256 { kid: Option<String>, x: Vec<u8>, y: Vec<u8> },
}

impl Jwk {
    /// The `kid` that selects this key in a token header, if the provider published one.
    pub(crate) fn kid(&self) -> Option<&str> {
        match self {
            Self::Rsa { kid, .. } | Self::EcP256 { kid, .. } => kid.as_deref(),
        }
    }
}

/// The provider's key set, narrowed to the keys we can verify with.
#[derive(Debug)]
pub struct JwksSet {
    keys: Vec<Jwk>,
}

/// A JWKS document we cannot read at all; why rides beneath it in the report.
#[derive(Debug, thiserror::Error)]
pub enum JwksError {
    /// Not a JSON object with a `keys` array.
    #[error("JWKS: not a parsable key set")]
    Malformed,
}

impl JwksSet {
    /// Parses a `{"keys": [...]}` document. Invalid JSON is an error; an unusable entry is skipped.
    pub fn from_json(json: &str) -> erris::Result<Self> {
        let value: serde_json::Value = serde_json::from_str(json).ok_or_report_with(|| JwksError::Malformed)?;
        Self::from_value(&value).track()
    }

    fn from_value(value: &serde_json::Value) -> erris::Result<Self> {
        let keys = value
            .get("keys")
            .and_then(serde_json::Value::as_array)
            .ok_or_report("`keys` is not an array")
            .wrap_report_with(|| JwksError::Malformed)?;
        Ok(Self { keys: keys.iter().filter_map(Self::parse_key).collect() })
    }

    fn parse_key(entry: &serde_json::Value) -> Option<Jwk> {
        let obj = entry.as_object()?;
        let kid = obj.get("kid").and_then(|v| v.as_str()).map(String::from);
        if obj.get("use").and_then(|v| v.as_str()) == Some("enc") {
            return None;
        }
        match obj.get("kty")?.as_str()? {
            "RSA" => {
                Some(Jwk::Rsa {
                    kid,
                    n: super::decode_b64(obj.get("n")?.as_str()?)?,
                    e: super::decode_b64(obj.get("e")?.as_str()?)?,
                })
            }
            "EC" => {
                let crv = obj.get("crv")?.as_str()?;
                if crv != "P-256" {
                    return None;
                }
                let x = super::decode_b64(obj.get("x")?.as_str()?)?;
                let y = super::decode_b64(obj.get("y")?.as_str()?)?;
                // P-256 coordinates are exactly 32 bytes; anything else is an unusable key, not an unreadable set.
                if x.len() == 32 && y.len() == 32 { Some(Jwk::EcP256 { kid, x, y }) } else { None }
            }
            _ => None,
        }
    }

    /// The key a token's `kid` selects, `None` when the set does not carry it.
    pub fn by_kid(&self, kid: &str) -> Option<&Jwk> {
        self.keys.iter().find(|k| k.kid() == Some(kid))
    }

    /// The sole key in the set, `None` for zero or several: a header without `kid` is unambiguous only then.
    pub(crate) fn sole_key(&self) -> Option<&Jwk> {
        self.keys.first().filter(|_| self.keys.len() == 1)
    }

    /// How many keys we can verify with.
    pub fn usable_keys(&self) -> usize {
        self.keys.len()
    }
}
