//! [`S3Store`] against a real S3 server: the write-once rule and the absence-versus-failure rule,
//! each test naming in its doc comment the mutation it is written to catch.
//!
//! They carry `#[ignore = "s3"]` — except the two that need no server — and run under `just test-s3`,
//! which starts Silo, creates the bucket and exports the variables read here. Every write goes under a
//! random prefix of the test's own, so no two tests, and no two runs, collide on the shared server.

use crate::{OPERATION_TIMEOUT, S3Config, S3Store};
use erris::be;
use erris::prelude::*;
use journal::ObjectStore;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

/// The store under test, on the server `just test-s3` started, as the operator's values name it.
fn store() -> erris::Result<S3Store> {
    S3Store::new(&test_config(None, None)?)
}

/// A key prefix no other test, and no other run of this one, will use: the tests share one server and
/// one bucket, and a prefix of their own keeps every object, refusal and leftover inside one test.
fn key_prefix() -> String {
    format!("titus-tests/{}/", uuid::Uuid::new_v4().simple())
}

/// The test store's config as the environment gives it, with `secret` and `bucket` replaced where
/// given; the region is the one every S3-compatible server accepts for an endpoint of its own.
fn test_config(secret: Option<&str>, bucket: Option<&str>) -> erris::Result<S3Config> {
    let secret = match secret {
        Some(secret) => secret.to_owned(),
        None => read("TITUS_TEST_S3_SECRET_KEY")?,
    };
    let bucket = match bucket {
        Some(bucket) => bucket.to_owned(),
        None => read("TITUS_TEST_S3_BUCKET")?,
    };
    Ok(S3Config {
        endpoint: Some(read("TITUS_TEST_S3_ENDPOINT")?),
        region: "us-east-1".to_owned(),
        bucket,
        access_key_id: read("TITUS_TEST_S3_ACCESS_KEY")?,
        secret_access_key: secret,
        force_path_style: true,
    })
}

/// One environment variable, refusing to run a test against no server at all. As in `testkit`: a test
/// process owns no config module, and which server the tests run on is only ever given from outside.
#[expect(
    clippy::disallowed_methods,
    reason = "the environment is read once, by the server's config module; a test process owns no \
              config module, and the test server is only ever given from outside"
)]
fn read(name: &str) -> erris::Result<String> {
    let value = std::env::var(name).ok();
    let value = value.unwrap_or_default();
    let named = !value.trim().is_empty();
    if !named {
        return Err(erris::report!(
            "`{name}` is unset or blank: the S3 tests run against a server of their own; run them \
             with `just test-s3`, which starts one and exports the variable"
        ));
    }
    Ok(value)
}

/// A put makes the bytes readable exactly as written, and a key nothing was ever written under is
/// absence: `Ok(None)`, not an error, not empty bytes. Catches: a get that fails on an absent key,
/// invents an empty object for it, or a put that answers `Ok` without storing.
#[tokio::test]
#[ignore = "s3"]
async fn put_then_get_returns_the_same_bytes() -> erris::Result<()> {
    let store = store()?;
    let key = format!("{}roundtrip", key_prefix());
    let payload = b"the bytes of one sealed segment".to_vec();
    be::ok!(store.put(&key, payload.clone()).await)?;
    let kept = be::some!(store.get(&key).await?)?;
    be::eq!(&kept, &payload)?;
    let absent = store.get(&format!("{}never-written", key_prefix())).await;
    be::none!(be::ok!(absent)?)?;
    Ok(())
}

/// The same bytes put twice under one key: both puts answer `Ok` — that is what lets a seal that never
/// learned its outcome retry its write — and the object holds them. Catches: a put that refuses a
/// retry of identical bytes, which would strand every seal whose answer was lost.
#[tokio::test]
#[ignore = "s3"]
async fn the_same_bytes_put_twice_are_ok() -> erris::Result<()> {
    let store = store()?;
    let key = format!("{}retry", key_prefix());
    let payload = b"a seal retrying its own write".to_vec();
    be::ok!(store.put(&key, payload.clone()).await)?;
    be::ok!(store.put(&key, payload.clone()).await)?;
    let kept = be::some!(store.get(&key).await?)?;
    be::eq!(&kept, &payload)?;
    Ok(())
}

/// Different bytes under a key that already stands: the second put refuses, naming the key, and the
/// object still holds the first bytes. Catches: an unconditional put — one that overwrites the first
/// run's only copy of its edits and calls that success.
#[tokio::test]
#[ignore = "s3"]
async fn different_bytes_over_an_existing_object_are_refused() -> erris::Result<()> {
    let store = store()?;
    let key = format!("{}overwrite", key_prefix());
    let first = b"the run that was sealed first".to_vec();
    let second = b"a different run, offered too late".to_vec();
    be::ok!(store.put(&key, first.clone()).await)?;
    let refused = be::err!(store.put(&key, second).await)?;
    let names_key = refused.to_string().contains(&key);
    be::sure!(names_key, "the refusal does not name the key: {refused}")?;
    let kept = be::some!(store.get(&key).await?)?;
    be::eq!(&kept, &first)?;
    Ok(())
}

/// With the secret key wrong, both calls fail: the put is an `Err`, and so is a get — never `Ok(None)`.
/// Catches: a get that maps every failure to absence, which the journal would read as a lost segment
/// where the store in fact only refused the signature.
#[tokio::test]
#[ignore = "s3"]
async fn a_refused_signature_fails_both_ways() -> erris::Result<()> {
    let config = test_config(Some("not-the-server's-secret"), None)?;
    let store = S3Store::new(&config)?;
    let key = format!("{}wrong-secret", key_prefix());
    let refused_put = be::err!(store.put(&key, b"never stored".to_vec()).await)?;
    let named = refused_put.to_string().contains(&key);
    be::sure!(named, "the put failure does not name the key: {refused_put}")?;
    let refused_get = be::err!(store.get(&key).await)?;
    let named = refused_get.to_string().contains(&key);
    be::sure!(named, "the get failure does not name the key: {refused_get}")?;
    Ok(())
}

/// A get from a bucket that does not exist is an `Err`, not `Ok(None)`: the destination is wrong, and
/// the journal must never read that as "that segment simply is not there". Catches: reading the
/// store's 404 for a bucket as the absence of an object.
#[tokio::test]
#[ignore = "s3"]
async fn get_from_a_bucket_that_does_not_exist_is_err() -> erris::Result<()> {
    let config = test_config(None, Some("titus-test-no-such-bucket"))?;
    let store = S3Store::new(&config)?;
    let key = format!("{}missing-bucket", key_prefix());
    let refused_get = be::err!(store.get(&key).await)?;
    let named = refused_get.to_string().contains(&key);
    be::sure!(named, "the refusal does not name the key: {refused_get}")?;
    Ok(())
}

/// An endpoint nobody listens on answers both calls `Err`: a refused port is known at once. Needs no
/// server, so it runs everywhere. Catches: a transport failure swallowed into `Ok` or `None`. (The bound
/// itself is pinned by the two tests after it: a refused port fails fast with or without one.)
#[tokio::test]
async fn a_store_nobody_listens_on_fails_within_the_bound() -> erris::Result<()> {
    let config = S3Config {
        endpoint: Some("http://127.0.0.1:1".to_owned()),
        region: "us-east-1".to_owned(),
        bucket: "titus-test".to_owned(),
        access_key_id: "titus".to_owned(),
        secret_access_key: "titus_test_password".to_owned(),
        force_path_style: true,
    };
    let store = S3Store::new(&config)?;
    let key = "segments/probe.seg";
    let get = tokio::time::timeout(OPERATION_TIMEOUT, store.get(key)).await;
    let refused_get = be::ok!(get, "the get never answered within the operation timeout")?;
    let refused = be::err!(refused_get)?;
    let named = refused.to_string().contains(key);
    be::sure!(named, "the get failure does not name the key: {refused}")?;
    let put = tokio::time::timeout(OPERATION_TIMEOUT, store.put(key, b"probe".to_vec())).await;
    let refused_put = be::ok!(put, "the put never answered within the operation timeout")?;
    let refused = be::err!(refused_put)?;
    let named = refused.to_string().contains(key);
    be::sure!(named, "the put failure does not name the key: {refused}")?;
    Ok(())
}

/// The config's `Debug` prints `<redacted>` for the secret and never the secret itself: the value
/// reaches log lines and failure output, and printing it there would hand out the destination's keys.
/// Catches: a derived `Debug`.
#[test]
fn config_debug_redacts_the_secret() -> erris::Result<()> {
    let config = S3Config {
        endpoint: Some("http://127.0.0.1:9005".to_owned()),
        region: "us-east-1".to_owned(),
        bucket: "titus".to_owned(),
        access_key_id: "titus".to_owned(),
        secret_access_key: "the operator's secret".to_owned(),
        force_path_style: true,
    };
    let shown = format!("{config:?}");
    let hidden = !shown.contains("the operator's secret");
    be::sure!(hidden, "S3Config's Debug printed the secret: {shown}")?;
    let marked = shown.contains("<redacted>");
    be::sure!(marked, "S3Config's Debug does not mark the secret redacted: {shown}")?;
    Ok(())
}

/// A range is asked of the server alone and answers exactly its bytes; a range running past the object's end is an
/// `Err`, never the shorter tail; a key nothing was written under is absence. Catches: the range not sent (the whole
/// object answered); the length check dropped (a short tail answered as the range); an absent key read as a failure.
#[tokio::test]
#[ignore = "s3"]
async fn a_range_answers_exactly_its_bytes() -> erris::Result<()> {
    let store = store()?;
    let key = format!("{}ranged", key_prefix());
    let payload = b"0123456789".to_vec();
    be::ok!(store.put(&key, payload.clone()).await)?;
    let part = be::some!(store.get_range(&key, 2, 3).await?, "the object stands")?;
    be::eq!(&part, &b"234".to_vec(), "exactly the asked bytes")?;
    let tail = be::some!(store.get_range(&key, 9, 1).await?, "the last byte")?;
    be::eq!(&tail, &b"9".to_vec(), "the last byte alone")?;
    let _refusal = be::err!(store.get_range(&key, 8, 5).await, "a range past the end is no answer")?;
    let absent = store.get_range(&format!("{}never-written", key_prefix()), 0, 1).await?;
    be::sure!(absent.is_none(), "an absent key is absence")?;
    Ok(())
}

/// A server that answers a range with fewer bytes than asked, its body whole: the get is an `Err`, never the short
/// answer. Catches: the length check dropped from the range read.
#[tokio::test]
async fn a_range_answered_short_is_refused() -> erris::Result<()> {
    let endpoint = holding_server(
        b"HTTP/1.1 206 Partial Content\r\nContent-Type: application/octet-stream\r\nContent-Range: bytes 0-1/10\r\n\
          Content-Length: 2\r\n\r\n01",
    )
    .await?;
    let store = S3Store::with_timeout(&local_config(endpoint), SHORT_BOUND)?;
    let get = tokio::time::timeout(GRACE, store.get_range("assets/short", 0, 5)).await;
    let get = be::ok!(get, "the get hung past its bound")?;
    let refusal = be::err!(get, "two bytes for five asked are a failure")?;
    be::contains!(&refusal.to_string(), "answered 2 bytes, not 5", "the refusal says what came")?;
    Ok(())
}

/// A config for a stand-in server on this machine.
fn local_config(endpoint: String) -> S3Config {
    S3Config {
        endpoint: Some(endpoint),
        region: "us-east-1".to_owned(),
        bucket: "titus-test".to_owned(),
        access_key_id: "titus".to_owned(),
        secret_access_key: "titus_test_password".to_owned(),
        force_path_style: true,
    }
}

/// A stand-in that accepts every connection, reads the request, writes `answer` and then holds the
/// connection open forever without another byte.
async fn holding_server(answer: &'static [u8]) -> erris::Result<String> {
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let endpoint = format!("http://{}", listener.local_addr()?);
    tokio::spawn(async move {
        let mut held = Vec::new();
        while let std::result::Result::Ok((mut socket, _)) = listener.accept().await {
            let mut request = [0u8; 4096];
            let _read = socket.read(&mut request).await;
            let _written = socket.write_all(answer).await;
            held.push(socket);
        }
    });
    Ok(endpoint)
}

/// The bound a stand-in test waits out, and how long past it the call may take to give up.
const SHORT_BOUND: Duration = Duration::from_secs(1);
const GRACE: Duration = Duration::from_secs(10);

/// A server that accepts and never answers: both calls give up with `Err` once the bound passes.
/// Catches: dropping the operation timeout — the calls would hang, and the outer grace timer fails.
#[tokio::test]
async fn a_server_that_never_answers_fails_once_the_bound_passes() -> erris::Result<()> {
    let endpoint = holding_server(b"").await?;
    let store = S3Store::with_timeout(&local_config(endpoint), SHORT_BOUND)?;
    let get = tokio::time::timeout(GRACE, store.get("segments/silent.seg")).await;
    let get = be::ok!(get, "the get hung past its bound")?;
    let _refusal = be::err!(get, "a silent server's get is a failure, not an absence")?;
    let put = tokio::time::timeout(GRACE, store.put("segments/silent.seg", b"probe".to_vec())).await;
    let put = be::ok!(put, "the put hung past its bound")?;
    let _refusal = be::err!(put, "a silent server's put is a failure")?;
    Ok(())
}

/// A server that sends the headers and part of the body, then stalls: the get gives up with `Err`
/// once the bound passes, and never answers the bytes it got. Catches: a bound that ends at the headers
/// (the SDK's own), which leaves the body to the stall protection's own, longer clock.
#[tokio::test]
async fn a_body_that_stalls_half_way_fails_once_the_bound_passes() -> erris::Result<()> {
    let endpoint = holding_server(
        b"HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: 100\r\n\r\n0123456789",
    )
    .await?;
    let store = S3Store::with_timeout(&local_config(endpoint), SHORT_BOUND)?;
    let started = std::time::Instant::now();
    let get = tokio::time::timeout(GRACE, store.get("segments/stalled.seg")).await;
    let get = be::ok!(get, "the get hung past its bound")?;
    let _refusal = be::err!(get, "a body cut short is a failure, never the prefix")?;
    be::lt!(
        started.elapsed(),
        Duration::from_secs(5),
        "the get gave up near its own bound, not the SDK's stall clock"
    )?;
    Ok(())
}

/// A config that names no destination is refused at once, before any request: there is no credential
/// chain to fill the gap. Catches: dropping the check, which would let a blank setting reach the first seal.
#[test]
fn a_config_without_bucket_region_or_keys_is_refused() {
    let full = local_config("http://127.0.0.1:1".to_owned());
    let blanks = [
        S3Config { bucket: String::new(), ..full.clone() },
        S3Config { region: String::new(), ..full.clone() },
        S3Config { access_key_id: String::new(), ..full.clone() },
        S3Config { secret_access_key: String::new(), ..full.clone() },
    ];
    for config in &blanks {
        assert!(S3Store::new(config).is_err(), "a blank setting must be refused: {config:?}");
    }
    assert!(S3Store::new(&full).is_ok(), "the full config builds");
}
