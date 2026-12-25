//! `svc::asset_store::keep`, `open` and `open_range` against a real PostgreSQL and an in-memory [`ObjectStore`]: the
//! bytes and the row together, a refused put leaving no row, a row without its bytes an error, and the same
//! bytes twice being one asset. They take a database of their own from `testkit` and carry
//! `#[ignore = "database"]`, running under `just test-db`.

use crate::asset_store;
use crate::asset_store_tests::drained;
use erris::be;
use erris::prelude::*;
use journal::ObjectStore;
use model::id::UserId;
use sqlx::PgPool;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use testkit::Database;
use tokio::sync::Mutex;

/// The store the tests control: objects in a map, the next put refused on command. It honours the trait's
/// write-once contract: the same bytes under a standing key answer `Ok`; other bytes are refused. The upload and
/// download routes' tests use it too.
#[derive(Default)]
pub(crate) struct MemStore {
    objects: Mutex<HashMap<String, Vec<u8>>>,
    /// Set once: the next put is refused, and only it.
    fail_next_put: AtomicBool,
}

impl MemStore {
    pub(crate) fn new() -> Self {
        Self::default()
    }

    pub(crate) fn refuse_next_put(&self) {
        self.fail_next_put.store(true, Ordering::Release);
    }

    pub(crate) async fn holds(&self, key: &str) -> Option<Vec<u8>> {
        self.objects.lock().await.get(key).cloned()
    }

    pub(crate) async fn len(&self) -> usize {
        self.objects.lock().await.len()
    }
}

impl ObjectStore for MemStore {
    async fn put(&self, key: &str, bytes: Vec<u8>) -> erris::Result<()> {
        let refusing = self.fail_next_put.swap(false, Ordering::Acquire);
        if refusing {
            return Err(erris::report!("the test store refuses the put"));
        }
        let mut objects = self.objects.lock().await;
        let retry = objects.get(key).is_some_and(|kept| *kept == bytes);
        let keeps = retry || !objects.contains_key(key);
        if !keeps {
            return Err(erris::report!("the test store refuses to overwrite a standing object"));
        }
        objects.insert(key.to_owned(), bytes);
        Ok(())
    }

    async fn get(&self, key: &str) -> erris::Result<Option<Vec<u8>>> {
        Ok(self.holds(key).await)
    }
}

/// A member to upload an asset: `assets` demands a `users` row.
async fn member(pool: &PgPool) -> erris::Result<UserId> {
    let member = UserId::generate();
    sqlx::query("INSERT INTO users (id, oidc_issuer, oidc_subject, name) VALUES ($1, $2, $3, $4)")
        .bind(member.0)
        .bind("http://issuer.test")
        .bind(format!("subject-{member}"))
        .bind("A member")
        .execute(pool)
        .await?;
    Ok(member)
}

/// Bytes that are a PNG by their first eight: the sniff must answer `image/png` whatever the claim said.
fn png() -> Vec<u8> {
    [vec![0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A], b"\x00\x00\x00\rIHDR".to_vec()].concat()
}

/// A valid asset id no row names: 64 lowercase hex digits, which the table's check accepts.
const UNUSED_ID: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

/// Kept bytes read back whole: the row says png and its size, the store holds the object under `assets/<id>`,
/// `open` answers the row and the very bytes, and an unknown valid id is nothing.
///
/// Mutation this catches: the key without its `assets/` prefix (the store would hold the object somewhere
/// `open` never looks, and the read-back would fail on the kept bytes).
#[tokio::test]
#[ignore = "database"]
async fn kept_bytes_read_back_whole() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let member = be::ok!(member(pool).await, "a member")?;
    let store = MemStore::new();

    let bytes = png();
    let row = be::ok!(asset_store::keep(pool, &store, member, "text/plain", bytes.clone()).await, "the keep answers")?;
    let want_id = asset_store::asset_id(&bytes);
    be::eq!(&row.id, &want_id, "the id is the bytes' hash")?;
    be::eq!(&row.media_type, "image/png", "the bytes tell the type")?;
    be::eq!(row.size, bytes.len() as i64, "the size is the byte count")?;
    let held = be::some!(store.holds(&format!("assets/{want_id}")).await, "the store holds the object")?;
    be::eq!(held, bytes, "under `assets/<id>` — the prefix written here, not read off `object_key`")?;

    let read = be::ok!(asset_store::open(pool, &store, &want_id).await, "the read answers")?;
    let reading = be::some!(read, "the row names the asset")?;
    be::eq!(&reading.row, &want_row(&want_id, &bytes), "the read answers the standing row")?;
    be::eq!((reading.start, reading.len), (0, bytes.len() as u64), "the whole file")?;
    be::eq!(drained(reading.chunks).await?, bytes, "and the very bytes kept")?;

    let read = be::ok!(asset_store::open(pool, &store, UNUSED_ID).await, "the read answers")?;
    be::sure!(read.is_none(), "an unknown valid id is nothing")?;
    Ok(())
}

/// The row the keep above must stand: the same shape [`kept_bytes_read_back_whole`] compares against.
fn want_row(id: &str, bytes: &[u8]) -> pages::assets::AssetRow {
    pages::assets::AssetRow { id: id.to_owned(), size: bytes.len() as i64, media_type: "image/png".to_owned() }
}

/// A refused put writes no row: the keep is an error and no row names the id — the object-first order is what
/// keeps a row never naming missing bytes.
///
/// Mutation this catches: the row recorded before the put (a refused put would leave a row naming an object
/// that never landed, and `open` would answer an error where the caller offered bytes).
#[tokio::test]
#[ignore = "database"]
async fn a_refused_put_writes_no_row() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let member = be::ok!(member(pool).await, "a member")?;
    let store = MemStore::new();

    let bytes = png();
    let id = asset_store::asset_id(&bytes);
    store.refuse_next_put();
    let _refusal = be::err!(asset_store::keep(pool, &store, member, "text/plain", bytes).await, "the put is refused")?;

    let row = be::ok!(pages::assets::find(pool, &id).await, "the find answers")?;
    be::eq!(row, None, "the refused put left no row behind")?;
    Ok(())
}

/// A row without its bytes is an error: the row stands but the store holds no object, so `open` must refuse
/// with the id named — a fault the operator must see, never a calm "no such asset".
///
/// Mutation this catches: `None` answered for a lost object (a block naming the asset would answer "gone"
/// where the truth is a store failure).
#[tokio::test]
#[ignore = "database"]
async fn a_row_without_its_bytes_is_an_error() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let member = be::ok!(member(pool).await, "a member")?;
    let store = MemStore::new();

    let row = be::ok!(
        pages::assets::record(pool, &want_row(UNUSED_ID, b"never put"), member).await,
        "the row is recorded by hand"
    )?;
    let report = be::err!(
        asset_store::open(pool, &store, &row.id).await.map(|read| read.map(|reading| reading.len)),
        "a row without its bytes is a fault"
    )?;
    be::contains!(&report.to_string(), UNUSED_ID, "the error names the id")?;
    Ok(())
}

/// An object whose length is not its row's `size` is an error naming the asset and both lengths: a damaged
/// file is a fault the operator must see, never bytes served as if whole.
///
/// Mutation this catches: the length check dropped from `open` (the short object would be answered as the asset).
#[tokio::test]
#[ignore = "database"]
async fn an_object_of_another_length_than_its_row_is_an_error() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let member = be::ok!(member(pool).await, "a member")?;
    let store = MemStore::new();

    let row = be::ok!(
        pages::assets::record(pool, &want_row(UNUSED_ID, b"twelve bytes"), member).await,
        "the row is recorded by hand"
    )?;
    be::ok!(store.put(&asset_store::object_key(UNUSED_ID), b"cut".to_vec()).await, "a shorter object")?;
    let report = be::err!(
        asset_store::open(pool, &store, &row.id).await.map(|read| read.map(|reading| reading.len)),
        "a damaged object is a fault"
    )?;
    let told = report.to_string();
    be::contains!(&told, UNUSED_ID, "the error names the asset")?;
    be::contains!(&told, "12", "the error names the expected length")?;
    be::contains!(&told, "3 bytes", "the error names the found length")?;
    Ok(())
}

/// A range read answers the asked bytes against the row's size, the end cut at the file's; a range past the end is
/// unsatisfiable without asking the store; an object shorter than its row, which the range reaches past, is a fault
/// naming the asset, never a short part; an unknown id is nothing.
///
/// Mutation this catches: the range set against the object instead of the row (a short object answered as a short
/// part); the length check dropped from `open_range`; an unsatisfiable range read from the store.
#[tokio::test]
#[ignore = "database"]
async fn a_range_is_read_against_the_row() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let member = be::ok!(member(pool).await, "a member")?;
    let store = MemStore::new();
    let bytes = png();
    let row = be::ok!(asset_store::keep(pool, &store, member, "text/plain", bytes.clone()).await, "the keep")?;

    let read = asset_store::open_range(pool, &store, &row.id, asset_store::ByteRange::FromTo(1, 3)).await?;
    let Some(asset_store::Ranged::Part(reading)) = read else {
        return Err(erris::report!("a range inside the file is a part: {read:?}"));
    };
    be::eq!((reading.start, reading.len), (1, 3), "from the asked byte, its length")?;
    let part = drained(reading.chunks).await?;
    be::eq!(part.as_slice(), bytes.get(1..4).unwrap_or_default(), "the asked bytes")?;
    let past = asset_store::open_range(pool, &store, &row.id, asset_store::ByteRange::From(99)).await?;
    be::sure!(matches!(past, Some(asset_store::Ranged::Unsatisfiable { .. })), "past the end: {past:?}")?;
    let none = asset_store::open_range(pool, &store, UNUSED_ID, asset_store::ByteRange::From(0)).await?;
    be::sure!(none.is_none(), "an unknown id is nothing")?;

    let damaged = "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc";
    be::ok!(pages::assets::record(pool, &want_row(damaged, b"twelve bytes"), member).await, "a row by hand")?;
    be::ok!(store.put(&asset_store::object_key(damaged), b"cut".to_vec()).await, "a shorter object")?;
    let short = asset_store::open_range(pool, &store, damaged, asset_store::ByteRange::From(1)).await;
    let report = be::err!(short, "a short object is a fault")?;
    be::contains!(&report.to_string(), damaged, "the error names the asset")?;
    Ok(())
}

/// The same bytes twice are one asset: one id, one row and one object — the put's write-once rule carries the
/// second keep over the standing object, and the row's conflict rule over the standing row.
///
/// Mutation this catches: the id drawn at random instead of hashed (the second keep would name a second object
/// and a second row for the same content).
#[tokio::test]
#[ignore = "database"]
async fn the_same_bytes_twice_are_one_asset() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let member = be::ok!(member(pool).await, "a member")?;
    let store = MemStore::new();

    let bytes = png();
    let first = be::ok!(asset_store::keep(pool, &store, member, "text/plain", bytes.clone()).await, "the first keep")?;
    let second = be::ok!(asset_store::keep(pool, &store, member, "text/plain", bytes).await, "the second keep")?;
    be::eq!(&second, &first, "the second keep answers the same standing row")?;

    let count: i64 =
        sqlx::query_scalar("SELECT count(*) FROM assets WHERE id = $1").bind(&first.id).fetch_one(pool).await?;
    be::eq!(count, 1, "one row for the content")?;
    be::eq!(store.len().await, 1, "one object for the content")?;
    Ok(())
}
