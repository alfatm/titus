//! Where sealed segments are kept: a write-once store of immutable objects.
//!
//! The journal's demands on an implementation are exactly what its sealing relies on: a `put` that answers
//! `Ok` has made the bytes durable, and storing the same bytes under the same key again changes nothing —
//! which is what lets a seal that could not learn its outcome retry its write without a second object.

use erris::prelude::*;
use futures_util::StreamExt;
use futures_util::stream::{self, BoxStream};

/// Where sealed segments are kept. An object is written once and never changed.
pub trait ObjectStore: Send + Sync + 'static {
    /// Stores `bytes` under `key`; `Ok` only once durable. Storing the same bytes under the same key again is `Ok`.
    fn put(&self, key: &str, bytes: Vec<u8>) -> impl Future<Output = erris::Result<()>> + Send;

    /// The object's bytes; `None` when there is no such object.
    fn get(&self, key: &str) -> impl Future<Output = erris::Result<Option<Vec<u8>>>> + Send;

    /// The object, or `len` of its bytes from `start` on (`range`), as it is read; `None` when there is no such
    /// object. A store may answer fewer bytes where the object ends sooner, and says so in [`Opened::len`]: the
    /// caller checks it. The default reads the object whole with [`get`](Self::get) and hands it on as one piece, as
    /// a store holding its objects in memory would; a store that can send the object as it reads it does so.
    fn open(&self, key: &str, range: Option<(u64, u64)>) -> impl Future<Output = erris::Result<Option<Opened>>> + Send {
        opened_whole(self, key, range)
    }
}

/// An object being read: its bytes come in pieces, in order.
pub struct Opened {
    /// How many bytes the store says it will send: the object's length, or the range's.
    pub len: u64,
    /// The pieces. An `Err` ends them: what came before it is not the whole.
    pub chunks: BoxStream<'static, erris::Result<Vec<u8>>>,
}

/// [`ObjectStore::open`]'s default: what `get` answers, cut to the range as far as the object reaches, in one piece.
async fn opened_whole<S: ObjectStore + ?Sized>(
    store: &S,
    key: &str,
    range: Option<(u64, u64)>,
) -> erris::Result<Option<Opened>> {
    let whole = store.get(key).await?;
    let Some(whole) = whole else {
        return Ok(None);
    };
    let bytes = match range {
        None => whole,
        Some((start, len)) => {
            let from = usize::try_from(start).unwrap_or(usize::MAX).min(whole.len());
            let to = usize::try_from(start.saturating_add(len)).unwrap_or(usize::MAX).min(whole.len());
            whole.get(from..to).unwrap_or_default().to_vec()
        }
    };
    let len = u64::try_from(bytes.len()).unwrap_or(u64::MAX);
    Ok(Some(Opened { len, chunks: stream::once(std::future::ready(Ok(bytes))).boxed() }))
}
