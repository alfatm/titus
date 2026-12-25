//! The uploaded files (D-025): their bytes in the S3 store under `assets/<id>`, written once; their rows in
//! `pages::assets`, written after the bytes. No HTTP here: the upload and the download routes call these.

use erris::prelude::*;
use model::id::UserId;
use sqlx::PgPool;

/// How long one store call on an asset may take: a put carries a whole upload.
pub const STORE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(300);
/// The picture types the server serves inline.
pub const IMAGE_TYPES: [&str; 7] =
    ["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif", "image/bmp", "image/svg+xml"];
/// What every other upload is served as.
pub const OCTET_STREAM: &str = "application/octet-stream";

/// The id of `bytes`: their BLAKE3 hash, 64 lowercase hex digits.
pub fn asset_id(bytes: &[u8]) -> String {
    blake3::hash(bytes).to_hex().to_string()
}

/// Whether `s` can be an asset id: exactly 64 characters of `0-9a-f`.
pub fn is_asset_id(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// The store key of asset `id`: `assets/<id>`.
pub fn object_key(id: &str) -> String {
    format!("assets/{id}")
}

/// What the server serves `bytes` as. PNG (`89 50 4E 47 0D 0A 1A 0A`), JPEG (`FF D8 FF`), GIF (`GIF87a`, `GIF89a`),
/// WebP (`RIFF` at 0 and `WEBP` at 8), AVIF (`ftypavif` or `ftypavis` at 4) and BMP (`BM`) by their first bytes,
/// whatever `claimed` says; SVG only when `claimed` is `image/svg+xml` and `<svg` appears in the first 1024 bytes;
/// anything else [`OCTET_STREAM`]. The claimed type is the browser's guess, and a caller's choice.
pub fn media_type(claimed: &str, bytes: &[u8]) -> &'static str {
    // PNG, JPEG and GIF start with their magic bytes; BMP with `BM`.
    if bytes.starts_with(&[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]) {
        return "image/png";
    }
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return "image/jpeg";
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return "image/gif";
    }
    if bytes.starts_with(b"BM") {
        return "image/bmp";
    }
    // WebP and AVIF name themselves in an ISO base media box: `RIFF`…`WEBP`, and `ftyp` avif/avis. The
    // `get`s are the bounds checks the indexing lint wants named.
    let riff = bytes.get(0..4);
    let webp = bytes.get(8..12);
    if riff == Some(&b"RIFF"[..]) && webp == Some(&b"WEBP"[..]) {
        return "image/webp";
    }
    let ftyp = bytes.get(4..8);
    let brand = bytes.get(8..12);
    if ftyp == Some(&b"ftyp"[..]) && (brand == Some(&b"avif"[..]) || brand == Some(&b"avis"[..])) {
        return "image/avif";
    }
    // SVG is text, so it is told only when the browser claimed it and its own tag is in the head — a claim
    // alone would let any upload ride it, and the tag past the first KiB is not a head.
    if claimed == "image/svg+xml" {
        let head = bytes.get(..1024).unwrap_or(bytes);
        if head.windows(4).any(|window| window == *b"<svg") {
            return "image/svg+xml";
        }
    }
    OCTET_STREAM
}

/// Keep `bytes`, uploaded by `member` and claimed as `claimed`: the object is put under [`object_key`] (the same
/// bytes again are `Ok`, by the store's write-once rule), then the row is recorded. Answers the row that stands.
/// A failed put records no row — the order is the one that keeps a row never naming missing bytes.
pub async fn keep<S: journal::ObjectStore>(
    pool: &PgPool,
    store: &S,
    member: UserId,
    claimed: &str,
    bytes: Vec<u8>,
) -> erris::Result<pages::assets::AssetRow> {
    // The hash reads the whole upload: it goes off the runtime, where a large file cannot stall the
    // server's other work.
    let claimed = claimed.to_owned();
    let hashed = tokio::task::spawn_blocking(move || {
        let id = asset_id(&bytes);
        let media = media_type(&claimed, &bytes);
        (id, media, bytes)
    })
    .await
    .wrap_report("the hash of the upload did not finish")?;
    let (id, media, bytes) = hashed;
    let size = i64::try_from(bytes.len()).wrap_report("the upload is too large to note")?;
    let row = pages::assets::AssetRow { id, size, media_type: media.to_owned() };
    store.put(&object_key(&row.id), bytes).await?;
    pages::assets::record(pool, &row, member).await
}

/// Asset `id`'s row and bytes; `None` when no row names it. A row whose object the store does not have, or whose
/// object's length is not the row's `size`, is an `Err` naming the id — a fault the operator must see, never a calm
/// `None` the download would answer as "no such asset", nor a damaged file served as whole.
pub async fn read<S: journal::ObjectStore>(
    pool: &PgPool,
    store: &S,
    id: &str,
) -> erris::Result<Option<(pages::assets::AssetRow, Vec<u8>)>> {
    let row = pages::assets::find(pool, id).await?;
    let Some(row) = row else {
        return Ok(None);
    };
    let bytes = store.get(&object_key(id)).await?;
    let Some(bytes) = bytes else {
        return Err(erris::report!("the store holds no object for asset {id}, but a row names it"));
    };
    // Write-once and content-addressed: an object of another length than its row is damage, not a newer file.
    let found = i64::try_from(bytes.len()).unwrap_or(i64::MAX);
    if found != row.size {
        let expected = row.size;
        return Err(erris::report!("the store holds {found} bytes for asset {id}, but its row says {expected}"));
    }
    Ok(Some((row, bytes)))
}
