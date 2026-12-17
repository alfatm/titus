//! Where sealed segments are kept: a write-once store of immutable objects.
//!
//! The journal's demands on an implementation are exactly what its sealing relies on: a `put` that answers
//! `Ok` has made the bytes durable, and storing the same bytes under the same key again changes nothing —
//! which is what lets a seal that could not learn its outcome retry its write without a second object.

/// Where sealed segments are kept. An object is written once and never changed.
pub trait ObjectStore: Send + Sync + 'static {
    /// Stores `bytes` under `key`; `Ok` only once durable. Storing the same bytes under the same key again is `Ok`.
    fn put(&self, key: &str, bytes: Vec<u8>) -> impl Future<Output = erris::Result<()>> + Send;

    /// The object's bytes; `None` when there is no such object.
    fn get(&self, key: &str) -> impl Future<Output = erris::Result<Option<Vec<u8>>>> + Send;
}
