//! When [`TtlCache`] fetches and when it serves without one: within the TTL never, past it once per
//! [`MIN_REFRESH_SECS`] while a value is held, and always while the cache is still empty. An attempt is stamped
//! where it is decided, so a caller arriving during a fetch is served the held value, and a stamp later than `now`
//! (a clock stepped back) counts as elapsed. `now` is a parameter of every cache call, so no clock is involved and
//! the tests wait on nothing.

use crate::cache::{MIN_REFRESH_SECS, TtlCache, TtlCacheError, TtlCacheParts, elapsed};
use erris::prelude::*;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

/// A TTL past the refresh interval, so an expired value also sits past a recent attempt's interval.
const TTL: u64 = 100;

/// Stores `"v1"` at `t=0` through a successful fetch, sharing one call counter with the test.
async fn store(cache: &TtlCache<String>, calls: &Arc<AtomicUsize>) -> erris::Result<()> {
    let value = cache.get(0, fetch_ok("v1", calls), parse_body).await?;
    assert_eq!(value.as_str(), "v1", "the fetch stores its body");
    Ok(())
}

/// The fetched body, kept as the value: the cache's own policy, not a parse, is what these tests question.
fn parse_body(body: &str) -> erris::Result<String> {
    Ok(body.to_owned())
}

/// A fetch that counts its calls and hands out `body`; `AsyncFnOnce`, so every cache call needs a fresh one.
fn fetch_ok(body: &'static str, calls: &Arc<AtomicUsize>) -> impl AsyncFnOnce() -> erris::Result<String> + Send {
    async move || {
        calls.fetch_add(1, Ordering::SeqCst);
        Ok(body.to_owned())
    }
}

/// A fetch that counts its calls and fails, as a provider whose endpoint is down answers.
fn fetch_down(calls: &Arc<AtomicUsize>) -> impl AsyncFnOnce() -> erris::Result<String> + Send {
    async move || {
        calls.fetch_add(1, Ordering::SeqCst);
        Err(erris::report!("the provider endpoint is down"))
    }
}

/// A value past its TTL is served without a fetch while the last attempt is recent: the failing `get` at `t=150`
/// stamps the interval, and the `get` at `t=160` serves the old value with the fetch left alone — no sign-in waits
/// on the down endpoint again inside the interval.
///
/// Mutation: `get` deciding on the TTL alone, ignoring `last_refresh_at` — the `t=160` call would fetch again.
#[tokio::test]
async fn an_expired_value_is_served_without_a_fetch_while_the_last_attempt_is_recent() -> erris::Result<()> {
    let calls = Arc::new(AtomicUsize::new(0));
    let cache = TtlCache::from(TtlCacheParts { name: "fixture", ttl_secs: TTL });
    store(&cache, &calls).await?;

    let value = cache.get(150, fetch_down(&calls), parse_body).await?;
    assert_eq!(value.as_str(), "v1", "the old value covers the failed fetch");
    assert_eq!(calls.load(Ordering::SeqCst), 2, "the expired value earned the one fetch");

    let value = cache.get(160, fetch_down(&calls), parse_body).await?;
    assert_eq!(value.as_str(), "v1", "the old value is served again");
    assert_eq!(calls.load(Ordering::SeqCst), 2, "the recent attempt throttles the next fetch");
    Ok(())
}

/// The throttle lifts: once `MIN_REFRESH_SECS` have passed since the last attempt, an expired value fetches again,
/// so a provider that came back is picked up without a forced refresh.
///
/// Mutation: the expired arm never lifting the throttle — `t = 150 + MIN_REFRESH_SECS` would serve without a fetch.
#[tokio::test]
async fn an_expired_value_is_fetched_again_once_the_interval_passed() -> erris::Result<()> {
    let calls = Arc::new(AtomicUsize::new(0));
    let cache = TtlCache::from(TtlCacheParts { name: "fixture", ttl_secs: TTL });
    store(&cache, &calls).await?;

    let value = cache.get(150, fetch_down(&calls), parse_body).await?;
    assert_eq!(value.as_str(), "v1", "the failing fetch still serves the old value");

    let value = cache.get(150 + MIN_REFRESH_SECS, fetch_down(&calls), parse_body).await?;
    assert_eq!(value.as_str(), "v1", "the fetch failed again, the old value stands");
    assert_eq!(calls.load(Ordering::SeqCst), 3, "past the interval the expired value fetches again");
    Ok(())
}

/// An empty cache fetches on every call, however soon after a failed one: there is no value to serve, so throttling
/// a cold cache would refuse every sign-in while the provider stays down, not just cut the calls.
///
/// Mutation: the interval applied to an empty cache too — the `t=1` call would answer `Unavailable` without a fetch.
#[tokio::test]
async fn an_empty_cache_always_fetches() -> erris::Result<()> {
    let calls = Arc::new(AtomicUsize::new(0));
    let cache = TtlCache::from(TtlCacheParts { name: "fixture", ttl_secs: TTL });

    let report = cache.get(0, fetch_down(&calls), parse_body).await.err();
    assert_eq!(
        report.as_ref().and_then(|report| report.unwrap_ref::<TtlCacheError>()),
        Some(&TtlCacheError::Unavailable("fixture")),
        "an empty cache whose fetch failed has no value to hand out"
    );

    let report = cache.get(1, fetch_down(&calls), parse_body).await.err();
    assert!(report.is_some(), "one second after a failed fetch the cold cache tries again");
    assert_eq!(calls.load(Ordering::SeqCst), 2, "a failed attempt throttles only a cache that holds a value");
    Ok(())
}

/// A sign-in that arrives while a fetch past the TTL is in flight is served the held value: the attempt was stamped
/// at its decision, before the fetch began, so it throttles this caller too — one fetch per lapse, not one per
/// sign-in that finds the key set expired.
///
/// Mutation: the stamp moved back into `attempt` — the sign-in during the fetch fetches too (calls reach 3).
#[tokio::test]
async fn a_sign_in_during_a_fetch_past_the_ttl_serves_the_held_value() -> erris::Result<()> {
    let calls = Arc::new(AtomicUsize::new(0));
    let cache = TtlCache::from(TtlCacheParts { name: "fixture", ttl_secs: TTL });
    store(&cache, &calls).await?;

    let (started_tx, started_rx) = tokio::sync::oneshot::channel();
    let (release_tx, release_rx) = tokio::sync::oneshot::channel();
    let fetching = {
        let cache = cache.clone();
        let calls = Arc::clone(&calls);
        // The fetch is inline, as `provider` passes its own: a spawned `get` must see the fetch's `Send`.
        tokio::spawn(async move {
            cache
                .get(
                    150,
                    async move || {
                        calls.fetch_add(1, Ordering::SeqCst);
                        started_tx.send(()).ok().ok_or_report("nobody heard the fetch start")?;
                        release_rx.await.track()?;
                        Ok("v2".to_owned())
                    },
                    parse_body,
                )
                .await
        })
    };
    started_rx.await.track()?;

    let value = cache.get(151, fetch_ok("v3", &calls), parse_body).await?;
    assert_eq!(value.as_str(), "v1", "the sign-in during the fetch is served the held value");
    assert_eq!(calls.load(Ordering::SeqCst), 2, "the in-flight fetch's decision stamp throttles the new sign-in");

    release_tx.send(()).ok().ok_or_report("the held-up fetch stopped waiting to be released")?;
    let fetched = fetching.await.track()?;
    let value = fetched?;
    assert_eq!(value.as_str(), "v2", "the held-up fetch lands");

    let value = cache.get(152, fetch_ok("v3", &calls), parse_body).await?;
    assert_eq!(value.as_str(), "v2", "the value the fetch stored is fresh at once");
    assert_eq!(calls.load(Ordering::SeqCst), 2, "within the TTL nobody fetches");
    Ok(())
}

/// A forced refresh that arrives while a fetch past the TTL is in flight is throttled by that fetch's decision
/// stamp and serves the held value: the unknown-`kid` path cannot stack a second fetch onto one already running.
///
/// Mutation: the stamp moved back into `attempt` — the forced refresh during the fetch fetches too (calls 3).
#[tokio::test]
async fn a_forced_refresh_during_a_fetch_does_not_fetch_again() -> erris::Result<()> {
    let calls = Arc::new(AtomicUsize::new(0));
    let cache = TtlCache::from(TtlCacheParts { name: "fixture", ttl_secs: TTL });
    store(&cache, &calls).await?;

    let (started_tx, started_rx) = tokio::sync::oneshot::channel();
    let (release_tx, release_rx) = tokio::sync::oneshot::channel();
    let fetching = {
        let cache = cache.clone();
        let calls = Arc::clone(&calls);
        // The fetch is inline, as `provider` passes its own: a spawned `get` must see the fetch's `Send`.
        tokio::spawn(async move {
            cache
                .get(
                    150,
                    async move || {
                        calls.fetch_add(1, Ordering::SeqCst);
                        started_tx.send(()).ok().ok_or_report("nobody heard the fetch start")?;
                        release_rx.await.track()?;
                        Ok("v2".to_owned())
                    },
                    parse_body,
                )
                .await
        })
    };
    started_rx.await.track()?;

    let value = cache.refresh(151, fetch_ok("v3", &calls), parse_body).await?;
    assert_eq!(value.as_str(), "v1", "the forced refresh during the fetch is served the held value");
    assert_eq!(calls.load(Ordering::SeqCst), 2, "the running fetch's decision stamp throttles the forced refresh");

    release_tx.send(()).ok().ok_or_report("the held-up fetch stopped waiting to be released")?;
    let fetched = fetching.await.track()?;
    let value = fetched?;
    assert_eq!(value.as_str(), "v2", "the held-up fetch lands");

    let value = cache.get(152, fetch_ok("v3", &calls), parse_body).await?;
    assert_eq!(value.as_str(), "v2", "the value the fetch stored is fresh at once");
    assert_eq!(calls.load(Ordering::SeqCst), 2, "the forced refresh added no fetch");
    Ok(())
}

/// A sign-in arriving while a forced refresh fetches is served the held value: the refresh stamped its attempt where
/// it decided, so the expired value at `t=151` sits within the interval of an attempt already running.
///
/// Mutation: `refresh` not stamping at its decision (the stamp left for the fetch's end) — the sign-in during the
/// fetch fetches too (count 3).
#[tokio::test]
async fn a_sign_in_during_a_forced_refresh_serves_the_held_value() -> erris::Result<()> {
    let calls = Arc::new(AtomicUsize::new(0));
    let cache = TtlCache::from(TtlCacheParts { name: "fixture", ttl_secs: TTL });
    store(&cache, &calls).await?;

    let (started_tx, started_rx) = tokio::sync::oneshot::channel();
    let (release_tx, release_rx) = tokio::sync::oneshot::channel();
    let refreshing = {
        let cache = cache.clone();
        let calls = Arc::clone(&calls);
        tokio::spawn(async move {
            cache
                .refresh(
                    150,
                    async move || {
                        calls.fetch_add(1, Ordering::SeqCst);
                        started_tx.send(()).ok().ok_or_report("nobody heard the fetch start")?;
                        release_rx.await.track()?;
                        Ok("v2".to_owned())
                    },
                    parse_body,
                )
                .await
        })
    };
    started_rx.await.track()?;

    let value = cache.get(151, fetch_ok("v3", &calls), parse_body).await?;
    assert_eq!(value.as_str(), "v1", "the sign-in during the forced refresh is served the held value");
    assert_eq!(calls.load(Ordering::SeqCst), 2, "the refresh's decision stamp throttles the sign-in");

    release_tx.send(()).ok().ok_or_report("the held-up refresh stopped waiting to be released")?;
    let refreshed = refreshing.await.track()?;
    let value = refreshed?;
    assert_eq!(value.as_str(), "v2", "the held-up refresh lands");
    Ok(())
}

/// A value stamped after `now` — the wall clock stepped back below the stamp — counts as expired: its true age is
/// unknown, and one fetch more is better than a value frozen fresh for the step's length.
///
/// Mutation: the TTL's age read with `saturating_sub` — at `now=500` the future stamp would read as age 0, fresh,
/// and serve without a fetch.
#[tokio::test]
async fn a_value_stamped_after_now_counts_as_expired() -> erris::Result<()> {
    let calls = Arc::new(AtomicUsize::new(0));
    let cache = TtlCache::from(TtlCacheParts { name: "fixture", ttl_secs: TTL });
    let value = cache.get(1000, fetch_ok("v1", &calls), parse_body).await?;
    assert_eq!(value.as_str(), "v1", "the fetch stores at its decision's now");

    let value = cache.get(1000, fetch_ok("v2", &calls), parse_body).await?;
    assert_eq!(value.as_str(), "v1", "at its own stamp the value is fresh");
    assert_eq!(calls.load(Ordering::SeqCst), 1, "a fresh stamp is served without a fetch");

    let value = cache.get(500, fetch_ok("v2", &calls), parse_body).await?;
    assert_eq!(value.as_str(), "v2", "the clock stepped back below the stamp: the value counts as expired");
    assert_eq!(calls.load(Ordering::SeqCst), 2, "a future stamp is no reason to hold the value");
    Ok(())
}

/// The refresh throttle armed by a stamp later than `now` does not freeze: the clock stepped back below the stamp
/// makes it count as elapsed, so one fetch goes through rather than the throttle holding for the step's length.
///
/// Mutation: `get`'s interval age read with `saturating_sub` — at `now=100` the future stamp 150 would read as
/// age 0, recent, and serve the old value with no fetch.
#[tokio::test]
async fn a_throttle_stamped_after_now_lets_the_fetch_through() -> erris::Result<()> {
    let calls = Arc::new(AtomicUsize::new(0));
    let cache = TtlCache::from(TtlCacheParts { name: "fixture", ttl_secs: TTL });
    store(&cache, &calls).await?;

    let value = cache.get(150, fetch_down(&calls), parse_body).await?;
    assert_eq!(value.as_str(), "v1", "the failed fetch is covered by the old value");
    assert_eq!(calls.load(Ordering::SeqCst), 2, "the expired value earned the fetch that armed the throttle");

    let value = cache.get(160, fetch_down(&calls), parse_body).await?;
    assert_eq!(value.as_str(), "v1", "the throttled call serves the old value");
    assert_eq!(calls.load(Ordering::SeqCst), 2, "the throttle holds against a clock stepping forward");

    let value = cache.get(100, fetch_down(&calls), parse_body).await?;
    assert_eq!(value.as_str(), "v1", "the failed fetch is covered by the old value again");
    assert_eq!(calls.load(Ordering::SeqCst), 3, "the clock stepped back below the stamp lets one fetch through");
    Ok(())
}

/// A forced refresh is not frozen by a clock stepped back below its stamp either: the future stamp counts as
/// elapsed, so the refresh fetches rather than waiting out the step.
///
/// Mutation: `refresh`'s interval age read with `saturating_sub` — at `now=500` the future stamp 1000 would read
/// as recent and serve the held value with no fetch.
#[tokio::test]
async fn a_forced_refresh_after_a_clock_step_back_fetches() -> erris::Result<()> {
    let calls = Arc::new(AtomicUsize::new(0));
    let cache = TtlCache::from(TtlCacheParts { name: "fixture", ttl_secs: TTL });
    let value = cache.get(1000, fetch_ok("v1", &calls), parse_body).await?;
    assert_eq!(value.as_str(), "v1", "the fetch stores at its decision's now");

    let value = cache.refresh(1010, fetch_ok("v2", &calls), parse_body).await?;
    assert_eq!(value.as_str(), "v1", "within the interval the forced refresh serves the held value");
    assert_eq!(calls.load(Ordering::SeqCst), 1, "the recent stamp throttles the forced refresh forward");

    let value = cache.refresh(500, fetch_ok("v2", &calls), parse_body).await?;
    assert_eq!(value.as_str(), "v2", "the clock stepped back below the stamp: the refresh fetches");
    assert_eq!(calls.load(Ordering::SeqCst), 2, "a future stamp is no reason to throttle the refresh");
    Ok(())
}

/// `elapsed` on the clock's edges: a future stamp counts as passed, a stamp at `now` does not, and the span's
/// exact end is already passed.
///
/// Mutations: `>=` to `>` — `elapsed(0, 60, 60)` would read as not passed; `is_none_or` to `is_some_and` — a
/// future stamp would read as not passed.
#[test]
fn elapsed_counts_a_future_stamp_as_passed() {
    assert!(elapsed(10, 5, 60), "a stamp later than now counts as passed");
    assert!(!elapsed(5, 5, 60), "a stamp at now is no age at all");
    assert!(elapsed(0, 60, 60), "the span exactly reached is passed");
    assert!(!elapsed(0, 59, 60), "one short of the span is not");
}
