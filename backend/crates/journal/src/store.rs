//! Where sealed segments are kept: a write-once store of immutable objects.
//!
//! The journal's demands on an implementation are exactly what its sealing relies on: a `put` that answers
//! `Ok` has made the bytes durable, and storing the same bytes under the same key again changes nothing —
//! which is what lets a seal that could not learn its outcome retry its write without a second object.

use erris::prelude::*;

/// Where sealed segments are kept. An object is written once and never changed.
pub trait ObjectStore: Send + Sync + 'static {
    /// Stores `bytes` under `key`; `Ok` only once durable. Storing the same bytes under the same key again is `Ok`.
    fn put(&self, key: &str, bytes: Vec<u8>) -> impl Future<Output = erris::Result<()>> + Send;

    /// The object's bytes; `None` when there is no such object.
    fn get(&self, key: &str) -> impl Future<Output = erris::Result<Option<Vec<u8>>>> + Send;

    /// At most `len` of the object's bytes from `start` on; `None` when there is no such object. A store may answer
    /// fewer bytes where the object ends sooner: the caller knows the length it expects and checks it. The default
    /// cuts what [`get`](Self::get) answers, as a store holding its objects in memory would; a store that can ask
    /// for the range alone asks for it.
    fn get_range(
        &self,
        key: &str,
        start: u64,
        len: u64,
    ) -> impl Future<Output = erris::Result<Option<Vec<u8>>>> + Send {
        cut(self, key, start, len)
    }
}

/// [`ObjectStore::get_range`]'s default: what `get` answers, cut to the range, as far as the object reaches.
async fn cut<S: ObjectStore + ?Sized>(store: &S, key: &str, start: u64, len: u64) -> erris::Result<Option<Vec<u8>>> {
    let whole = store.get(key).await?;
    let Some(whole) = whole else {
        return Ok(None);
    };
    let from = usize::try_from(start).unwrap_or(usize::MAX).min(whole.len());
    let to = usize::try_from(start.saturating_add(len)).unwrap_or(usize::MAX).min(whole.len());
    Ok(Some(whole.get(from..to).unwrap_or_default().to_vec()))
}
