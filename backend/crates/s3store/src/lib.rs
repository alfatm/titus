//! The journal's object store on S3 — and on the self-hosted servers that speak S3.
//!
//! A sealed segment is the journal's only copy of the edits it moved out of PostgreSQL: from the moment a
//! seal indexes it, the object holds them or they are gone. Every rule here follows from that one of the
//! product's ("never lose an edit"):
//!
//! - **an object is written once and never rewritten.** Every put carries the condition `If-None-Match: *`,
//!   so the store itself refuses a put that would replace a standing object. Where it refuses, the key is
//!   read back: the very bytes this put offered are a seal retrying a write whose outcome it never learned,
//!   and the put is `Ok`; other bytes, no bytes, or no read-back is an `Err` naming the key. Never
//!   overwriting an object is never overwriting an edit's only copy, and no answer here is allowed to.
//! - **absence and failure never wear one face.** `get` answers `None` only to the store's own "no such
//!   object" (`NoSuchKey`). A refused signature, a missing bucket, a timeout, a body that stops mid-read:
//!   an `Err`, because the journal reads an absent object as lost edits and would rather refuse a page
//!   than trust a guess about bytes it cannot see.
//!
//! Every call is bounded — a get's body included — because a seal holds a PostgreSQL connection for its
//! whole run (its advisory lock lives on it): a store that stops answering, or answers a byte at a time,
//! must cost the pool a bounded wait, never an unbounded one. One seal makes at most three calls (the put,
//! the read-back after a refused put, the seal's own verifying get), so its wait is bounded by three
//! [`OPERATION_TIMEOUT`]s. The SDK's own retry keeps its default — its attempts live inside the bound. An opened
//! object (a download) holds no connection of the pool and lasts as long as its reader takes, so only its headers
//! fall under that bound, and each wait for the next piece of its body under one of its own.
//!
//! The server must honour `If-None-Match: *` on a put. One that ignores it (MinIO before late 2024, older
//! Ceph RGW) would overwrite silently; today that would rewrite an object with the same bytes, since a key
//! names its run, but the write-once rule then rests on the journal alone.
//!
//! The credentials are the operator's, given in [`S3Config`]: there is deliberately no AWS credential
//! chain, so no environment variable, profile file or instance metadata ever decides where an edit is
//! written. Building an [`S3Store`] asks the server nothing, so a store that is down cannot stop the
//! server's boot; the first put or get finds it out.

#![cfg_attr(not(test), deny(clippy::arithmetic_side_effects))]

use aws_credential_types::Credentials;
use aws_sdk_s3::Client;
use aws_sdk_s3::config::BehaviorVersion;
use aws_sdk_s3::config::timeout::TimeoutConfig;
use aws_sdk_s3::error::{ProvideErrorMetadata, SdkError};
use aws_sdk_s3::primitives::ByteStream;
use aws_smithy_http_client::tls::Provider;
use aws_smithy_http_client::tls::rustls_provider::CryptoMode;
use aws_types::region::Region;
use erris::prelude::*;
use futures_util::StreamExt;
use futures_util::stream::{self, BoxStream};
use std::fmt;
use std::time::Duration;

#[cfg(test)]
mod s3_tests;

/// Where the sealed segments live: an S3 server, named by address, bucket and the operator's keys.
///
/// The hand-written [`Debug`](fmt::Debug) prints `<redacted>` for the secret, so the value can appear in
/// a log line or a failure message without printing an edit's destination away.
#[derive(Clone, PartialEq, Eq)]
pub struct S3Config {
    /// `None`: AWS's own endpoint for the region. `Some`: an S3-compatible server, e.g.
    /// `http://127.0.0.1:9005`.
    pub endpoint: Option<String>,
    /// The region to sign with. A server on this machine still demands a signature in some region's
    /// name; `us-east-1` is the one they all accept.
    pub region: String,
    /// The bucket the sealed segments live in. This crate never creates it: keeping a bucket is the
    /// operator's decision, not a store's excuse to write somewhere new.
    pub bucket: String,
    pub access_key_id: String,
    pub secret_access_key: String,
    /// Path-style addressing (`<endpoint>/<bucket>/<key>`), which most self-hosted servers need: they
    /// have no wildcard DNS to answer virtual-host names with.
    pub force_path_style: bool,
}

impl fmt::Debug for S3Config {
    /// Every field as it stands except the secret, which prints `<redacted>`: a `{:?}` of the
    /// configuration must never be a way for the secret to reach the logs.
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("S3Config")
            .field("endpoint", &self.endpoint)
            .field("region", &self.region)
            .field("bucket", &self.bucket)
            .field("access_key_id", &self.access_key_id)
            .field("secret_access_key", &"<redacted>")
            .field("force_path_style", &self.force_path_style)
            .finish()
    }
}

/// The whole of one store operation — every attempt and every wait between them included — may take no
/// longer than this.
///
/// A seal holds a database connection while it waits on the store (its advisory lock lives on that
/// connection), so an operation that never answers lets a stalled store drain the pool and stop edits
/// being acknowledged. Thirty seconds is generous for one sealed segment over a slow line and short
/// enough that whoever schedules seals notices a store that costs it.
const OPERATION_TIMEOUT: Duration = Duration::from_secs(30);

/// One connection attempt may take no longer than this; the rest of [`OPERATION_TIMEOUT`] belongs to
/// the exchange. A server that cannot be dialled is known in seconds, and a seal should spend them,
/// not the whole bound, finding that out.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);

/// How long an opened body may keep the reader waiting for its next piece. The whole of a long download is no
/// bound to hold it to, but a server that stops sending must still be found out: a store that has gone silent
/// mid-body ends the reader's download within this, rather than holding it open for good. Under a shorter operation
/// bound (a test's), that one applies.
const CHUNK_TIMEOUT: Duration = Duration::from_secs(30);

/// The [`journal::ObjectStore`] that keeps sealed segments in one bucket of an S3 server.
pub struct S3Store {
    client: Client,
    bucket: String,
    /// [`OPERATION_TIMEOUT`], except where a test needs a bound it can wait out.
    operation_timeout: Duration,
}

impl S3Store {
    /// Builds the client for `config`; makes no request — a store that is down must not stop the
    /// server's boot. Only a config that cannot name a destination at all (no bucket, no region, an
    /// empty key) is refused here, because that is a missing setting and not doubt about the store;
    /// everything else is what the first put or get answers.
    pub fn new(config: &S3Config) -> erris::Result<Self> {
        Self::with_timeout(config, OPERATION_TIMEOUT)
    }

    /// The same store with every call bounded by `operation_timeout`. The uploaded files use a longer bound
    /// than a seal, since one put carries a whole upload.
    pub fn with_timeout(config: &S3Config, operation_timeout: Duration) -> erris::Result<Self> {
        let named = !config.bucket.is_empty()
            && !config.region.is_empty()
            && !config.access_key_id.is_empty()
            && !config.secret_access_key.is_empty();
        if !named {
            return Err(erris::report!(
                "s3: the bucket, the region and both keys must be named: the store is configured by \
                 the operator, and there is no credential chain to fall back on"
            ));
        }
        // One aws-lc-rs TLS stack, matching the rest of the server's crypto; the SDK's legacy default
        // connector is not compiled in.
        let http_client =
            aws_smithy_http_client::Builder::new().tls_provider(Provider::Rustls(CryptoMode::AwsLc)).build_https();
        let mut sdk = aws_sdk_s3::config::Builder::new()
            .behavior_version(BehaviorVersion::latest())
            .region(Region::new(config.region.clone()))
            .credentials_provider(Credentials::new(
                config.access_key_id.clone(),
                config.secret_access_key.clone(),
                None,
                None,
                "titus",
            ))
            .http_client(http_client)
            .force_path_style(config.force_path_style)
            .timeout_config(
                TimeoutConfig::builder().operation_timeout(operation_timeout).connect_timeout(CONNECT_TIMEOUT).build(),
            );
        if let Some(endpoint) = &config.endpoint {
            sdk = sdk.endpoint_url(endpoint);
        }
        Ok(Self { client: Client::from_conf(sdk.build()), bucket: config.bucket.clone(), operation_timeout })
    }
}

impl journal::ObjectStore for S3Store {
    /// Stores `bytes` under `key` only where the key is free; an object that stands there is never
    /// replaced, and the only standing bytes this put answers `Ok` to are its own.
    async fn put(&self, key: &str, bytes: Vec<u8>) -> erris::Result<()> {
        // The body takes the bytes by value; the branch below must still be able to say what was offered.
        let offered = bytes.clone();
        let answer = self
            .client
            .put_object()
            .bucket(self.bucket.as_str())
            .key(key)
            // The write-once rule carried by the request itself: the store refuses to replace an object
            // that already stands at the key.
            .if_none_match("*")
            .body(ByteStream::from(bytes))
            .send()
            .await;
        let std::result::Result::Err(err) = answer else {
            return Ok(());
        };
        let taken = answered_with(&err, "PreconditionFailed");
        if !taken {
            return Err(failed(err, format!("s3: put of `{key}` into bucket `{}` failed", self.bucket)));
        }
        // Something stands at the key, and the put itself cannot tell what. Only what this put offered
        // answers for it: the same bytes are the seal retrying its own write, and the retry changes
        // nothing; anything else is a doubt about an edit's only copy, and is refused unread.
        let kept = self.get(key).await?;
        let same = kept.as_ref() == Some(&offered);
        if same {
            return Ok(());
        }
        let state = match &kept {
            None => "found no object there either — the store contradicts itself".to_owned(),
            Some(other) => {
                format!("holds {} bytes, not the {} this put offered", other.len(), offered.len())
            }
        };
        Err(erris::report!(
            "s3: put of `{key}` into bucket `{}` refused: an object already stands there, and reading \
             it back {state}; nothing was written",
            self.bucket
        ))
    }

    /// The object's bytes; `None` only where the store itself says the object is not there, and an
    /// `Err` for every other no.
    async fn get(&self, key: &str) -> erris::Result<Option<Vec<u8>>> {
        // The SDK's operation timeout ends once the headers arrive; this bound covers the body too.
        let bounded = tokio::time::timeout(self.operation_timeout, self.get_unbounded(key)).await;
        bounded.wrap_report(format_args!(
            "s3: get of `{key}` from bucket `{}` did not finish within {:?}",
            self.bucket, self.operation_timeout
        ))?
    }

    /// The object, or exactly `len` of its bytes from `start` on, asked of the server alone and handed on as the
    /// server sends it; `None` only where the store says the object is not there. The wait for the headers is bounded
    /// by the operation's bound; an answer that names no length, or a range answered with another length than asked,
    /// is an `Err` before any piece is handed out. Each wait for the next piece is bounded on its own
    /// ([`CHUNK_TIMEOUT`]), and only while a piece is being waited for: a reader who takes its time never trips it,
    /// and the SDK's stall protection counts a stretch nobody reads as the reader's, never the server's.
    async fn open(&self, key: &str, range: Option<(u64, u64)>) -> erris::Result<Option<journal::Opened>> {
        let bounded = tokio::time::timeout(self.operation_timeout, self.open_unbounded(key, range)).await;
        bounded.wrap_report(format_args!(
            "s3: get of `{key}` from bucket `{}` did not answer within {:?}",
            self.bucket, self.operation_timeout
        ))?
    }
}

impl S3Store {
    /// [`open`](journal::ObjectStore::open) up to its headers, without their bound: the server is asked for the
    /// range alone, and an answer of another length than the range's (an object that ends sooner, a server that
    /// ignored the range) is an `Err`, never pieces the caller would take for that range.
    async fn open_unbounded(&self, key: &str, range: Option<(u64, u64)>) -> erris::Result<Option<journal::Opened>> {
        let mut request = self.client.get_object().bucket(self.bucket.as_str()).key(key);
        let mut asked = None;
        let what = match range {
            None => format!("`{key}`"),
            Some((start, len)) => {
                let Some(last) = start.checked_add(len).and_then(|end| end.checked_sub(1)) else {
                    return Err(erris::report!("s3: get of `{key}`: an empty range or one past the largest offset"));
                };
                request = request.range(format!("bytes={start}-{last}"));
                asked = Some(len);
                format!("bytes {start}-{last} of `{key}`")
            }
        };
        let answer = request.send().await;
        let response = match answer {
            std::result::Result::Ok(response) => response,
            std::result::Result::Err(err) => {
                // As in a whole get: the store's own name for an absent object, and nothing else, is absence.
                let absent = answered_with(&err, "NoSuchKey");
                if absent {
                    return Ok(None);
                }
                return Err(failed(err, format!("s3: get of {what} from bucket `{}` failed", self.bucket)));
            }
        };
        let told = response.content_length();
        let Some(found) = told.and_then(|told| u64::try_from(told).ok()) else {
            return Err(erris::report!(
                "s3: get of {what} from bucket `{}` answered no length: its bytes could not be told whole",
                self.bucket
            ));
        };
        if let Some(len) = asked
            && found != len
        {
            return Err(erris::report!(
                "s3: get of {what} from bucket `{}` answered {found} bytes, not {len}",
                self.bucket
            ));
        }
        let bound = self.operation_timeout.min(CHUNK_TIMEOUT);
        Ok(Some(journal::Opened { len: found, chunks: pieces(response.body, bound, what) }))
    }

    /// [`get`](journal::ObjectStore::get) without its overall bound.
    async fn get_unbounded(&self, key: &str) -> erris::Result<Option<Vec<u8>>> {
        let answer = self.client.get_object().bucket(self.bucket.as_str()).key(key).send().await;
        let response = match answer {
            std::result::Result::Ok(response) => response,
            std::result::Result::Err(err) => {
                // The store's own name for an absent object — and not any 404: a bucket that does not
                // exist answers 404 as well, and a wrong destination is a failure, never an absence.
                let absent = answered_with(&err, "NoSuchKey");
                if absent {
                    return Ok(None);
                }
                return Err(failed(err, format!("s3: get of `{key}` from bucket `{}` failed", self.bucket)));
            }
        };
        // The body in full or nothing: bytes cut short would reach the journal as a segment that is
        // shorter than what was sealed, so a read that stops half-way is an `Err`, not the prefix.
        let body = response.body.collect().await;
        let kept = body.wrap_report(format_args!("s3: get of `{key}`: its body was not read whole"))?;
        Ok(Some(kept.into_bytes().to_vec()))
    }
}

/// The body's pieces as the server sends them, each wait for the next bounded by `bound` alone; a wait that runs out,
/// or a body that fails, is one `Err` naming `what`, and the pieces end there.
fn pieces(body: ByteStream, bound: Duration, what: String) -> BoxStream<'static, erris::Result<Vec<u8>>> {
    stream::unfold(Some(body), move |body| {
        let what = what.clone();
        async move {
            let mut body = body?;
            let next = tokio::time::timeout(bound, body.try_next()).await;
            match next {
                std::result::Result::Err(_elapsed) => {
                    Some((Err(erris::report!("s3: get of {what}: no more of its body came within {bound:?}")), None))
                }
                std::result::Result::Ok(std::result::Result::Err(err)) => {
                    Some((Err(failed(err, format!("s3: get of {what}: its body broke off"))), None))
                }
                std::result::Result::Ok(std::result::Result::Ok(None)) => None,
                std::result::Result::Ok(std::result::Result::Ok(Some(piece))) => {
                    Some((Ok(Vec::from(piece)), Some(body)))
                }
            }
        }
    })
    .boxed()
}

/// Whether the service answered this call with the error code `code` — as opposed to the call failing
/// before any answer came back, which no code can describe. Read through the SDK's error metadata, so
/// a code the modelled error type does not name still matches.
fn answered_with<E, R>(err: &SdkError<E, R>, code: &str) -> bool
where
    E: std::error::Error + ProvideErrorMetadata,
{
    let SdkError::ServiceError(context) = err else {
        return false;
    };
    context.err().code() == Some(code)
}

/// A failed SDK call as a report: `what` names the call that failed; the SDK's own error — code, status
/// and raw response, chain intact — rides below as the cause.
fn failed<E: std::error::Error + Send + Sync + 'static>(err: E, what: String) -> erris::Report {
    erris::report!(err).with_message(what)
}
