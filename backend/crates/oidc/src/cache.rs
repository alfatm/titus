//! A value behind a TTL, fetched through a caller-supplied async closure; the cache itself does no I/O.
//!
//! The state lock is a `parking_lot::Mutex`, whose guard is not `Send`: it is dropped before the fetch and re-taken
//! to store the result, or the future would be non-`Send` and axum would reject the handler.
//!
//! The policy lives here so no caller can drop it: a value is trusted for its TTL, any fetch, forced or by the TTL,
//! is throttled to one per [`MIN_REFRESH_SECS`] while a value is held, and a failed refresh still hands out the old
//! value. A fetch is stamped where it is decided, under the state lock, so a caller arriving while it runs is
//! served the held value instead of fetching again. Ages follow `elapsed` below: a stamp later than `now`
//! (a wall clock stepped back past it) counts as elapsed, so the step freezes neither a value nor a throttle.
//!
//! A fetch or parse failure the cache cannot cover with an old value is returned as the cause beneath
//! [`TtlCacheError::Unavailable`]; one it covers is logged here, since no caller sees it.

use erris::prelude::*;
use parking_lot::Mutex;
use std::sync::Arc;

/// The minimum interval between forced refreshes (the unknown-`kid` path), so stale or forged tokens cannot hammer
/// the provider. Any fetch, forced or not, re-arms it when it is decided, not when its fetch answers. A stamp later
/// than `now` counts as elapsed: a clock stepped back lets one fetch through rather than freezing the throttle for
/// the step's length.
pub const MIN_REFRESH_SECS: u64 = 60;

/// Whether `span` seconds have passed from `stamp` to `now`. A stamp later than `now` (a clock stepped back past
/// it) counts as passed: its true age is unknown, and a value or a throttle frozen for the step's length is worse
/// than one fetch more.
pub(crate) fn elapsed(stamp: u64, now: u64, span: u64) -> bool {
    now.checked_sub(stamp).is_none_or(|age| age >= span)
}

/// A value behind a TTL; `T` is what the parse step yields from the fetched body.
pub struct TtlCache<T> {
    name: &'static str,
    ttl_secs: u64,
    state: Arc<Mutex<TtlState<T>>>,
}

/// Cloning shares the state, so no `T: Clone` bound is needed.
impl<T> Clone for TtlCache<T> {
    fn clone(&self) -> Self {
        Self { name: self.name, ttl_secs: self.ttl_secs, state: Arc::clone(&self.state) }
    }
}

struct TtlState<T> {
    value: Option<Arc<T>>,
    fetched_at: Option<u64>,
    last_refresh_at: Option<u64>,
}

/// Why a cache call cannot hand out a value; it rides in the report, above the fetch's own failure.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum TtlCacheError {
    /// No value was ever stored and the last attempt failed, here or within the refresh interval; even an expired
    /// value is preferred over this. Carries the cache's name.
    #[error("{0}: no cached value and the last fetch failed")]
    Unavailable(&'static str),
}

/// What a [`TtlCache`] is built from: its name for the refusals, and how long a value stays trusted.
pub struct TtlCacheParts {
    pub name: &'static str,
    pub ttl_secs: u64,
}

/// Builds a cache that keeps its value trusted for `ttl_secs`.
impl<T> From<TtlCacheParts> for TtlCache<T> {
    fn from(parts: TtlCacheParts) -> Self {
        let TtlCacheParts { name, ttl_secs } = parts;
        Self {
            name,
            ttl_secs,
            state: Arc::new(Mutex::new(TtlState { value: None, fetched_at: None, last_refresh_at: None })),
        }
    }
}

impl<T> TtlCache<T> {
    /// The value to use: fetched when the cache is empty or past its TTL and no attempt stands within
    /// [`MIN_REFRESH_SECS`]; while a value is held, a throttled fetch still hands it out. Only an empty cache
    /// errors. The fetch is stamped at this decision, so a sign-in arriving while a fetch runs is served the held
    /// value; an empty cache fetches on every call. Ages follow `elapsed`, a stamp past `now` included.
    pub async fn get<F, P>(&self, now: u64, fetch: F, parse: P) -> erris::Result<Arc<T>>
    where
        F: AsyncFnOnce() -> erris::Result<String> + Send,
        P: FnOnce(&str) -> erris::Result<T> + Send,
    {
        let need_fetch = {
            let mut state = self.state.lock();
            let need_fetch = match state.fetched_at {
                Some(fetched) if !elapsed(fetched, now, self.ttl_secs) => false,
                // Past the TTL: an attempt of any kind within the interval throttles the next fetch, so a provider
                // down past the TTL does not make every sign-in wait on a fresh failing fetch; the old value holds.
                Some(_) => state.last_refresh_at.is_none_or(|last| elapsed(last, now, MIN_REFRESH_SECS)),
                None => true,
            };
            if need_fetch {
                state.last_refresh_at = Some(now);
            }
            need_fetch
        };
        let fetch = if need_fetch { Some(fetch) } else { None };
        self.attempt(now, fetch, parse).await.track()
    }

    /// The forced refresh: re-fetches unless an attempt stands within [`MIN_REFRESH_SECS`]. Like [`TtlCache::get`],
    /// it stamps the attempt at this decision, and a stamp later than `now` counts as elapsed.
    pub async fn refresh<F, P>(&self, now: u64, fetch: F, parse: P) -> erris::Result<Arc<T>>
    where
        F: AsyncFnOnce() -> erris::Result<String> + Send,
        P: FnOnce(&str) -> erris::Result<T> + Send,
    {
        let within_interval = {
            let mut state = self.state.lock();
            let within_interval = state.last_refresh_at.is_some_and(|last| !elapsed(last, now, MIN_REFRESH_SECS));
            if !within_interval {
                state.last_refresh_at = Some(now);
            }
            within_interval
        };
        self.attempt(now, if within_interval { None } else { Some(fetch) }, parse).await.track()
    }

    /// Runs the fetch and the parse with no lock held, then stores the outcome under the lock. The throttle's stamp
    /// is the decider's: [`TtlCache::get`] and [`TtlCache::refresh`] set `last_refresh_at` where they decide, so a
    /// caller arriving during this fetch is throttled; `now` here only dates the value the fetch stored.
    async fn attempt<F, P>(&self, now: u64, fetch: Option<F>, parse: P) -> erris::Result<Arc<T>>
    where
        F: AsyncFnOnce() -> erris::Result<String> + Send,
        P: FnOnce(&str) -> erris::Result<T> + Send,
    {
        let outcome = match fetch {
            Some(f) => Some(f().await.and_then(|json| parse(&json))),
            None => None,
        };

        let mut state = self.state.lock();
        let failure = match outcome {
            Some(Ok(value)) => {
                state.value = Some(Arc::new(value));
                state.fetched_at = Some(now);
                None
            }
            Some(Err(report)) => Some(report),
            None => None,
        };
        let unavailable = TtlCacheError::Unavailable(self.name);
        match (state.value.clone(), failure) {
            (Some(value), Some(report)) => {
                erris::warn!(report, cache = self.name, "refetch failed; keeping the cached value");
                Ok(value)
            }
            (Some(value), None) => Ok(value),
            (None, Some(report)) => Err(report.with_err(unavailable)),
            (None, None) => Err(Report::from_error(unavailable)),
        }
    }
}
