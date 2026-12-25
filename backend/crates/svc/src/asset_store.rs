//! The uploaded files (D-025): their bytes in the S3 store under `assets/<id>`, written once; their rows in
//! `pages::assets`, written after the bytes. No HTTP here: the upload and the download routes call these.

use erris::prelude::*;
use futures_util::StreamExt;
use futures_util::stream::{self, BoxStream};
use model::id::UserId;
use sqlx::PgPool;
use std::fmt;

/// How long one store call on an asset may take: a put carries a whole upload.
pub const STORE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(300);
/// The picture types the server serves inline.
pub const IMAGE_TYPES: [&str; 8] =
    ["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif", "image/bmp", "image/x-icon", "image/svg+xml"];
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

/// What the server serves `bytes` as, told by their first bytes whatever `claimed` says:
///
/// - pictures: PNG (`89 50 4E 47 0D 0A 1A 0A`), JPEG (`FF D8 FF`), GIF (`GIF87a`, `GIF89a`), WebP (`RIFF` at 0 and
///   `WEBP` at 8), AVIF (`ftypavif` or `ftypavis` at 4), BMP (`BM`) and ICO (`00 00 01 00` and 1 to 255
///   images, a site's icon); SVG only when `claimed` is `image/svg+xml`
///   and `<svg` appears in the first 1024 bytes;
/// - sound and video a player reads (D-025): MP4 and M4A (`ftyp` at 4 and a brand in use, [`iso_media`]), WebM and
///   Matroska ([`matroska`]), Ogg ([`ogg`]), MP3 (`ID3`, or a valid MPEG layer III frame header: [`mp3`]), WAV
///   (`RIFF` at 0 and `WAVE` at 8), FLAC (`fLaC`) and AAC in ADTS frames (a valid header: [`adts`]);
///
/// anything else, and anything doubtful, [`OCTET_STREAM`]. The claimed type is the browser's guess, and a caller's
/// choice.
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
    // An icon directory: reserved 0, type 1, and a count of images from 1 to 255. An MP4 whose first box is 256 bytes
    // long starts with the same four bytes, and its `ftyp` would read as a count past them.
    let images = matches!(bytes.get(4..6), Some([1..=255, 0]));
    if bytes.starts_with(&[0, 0, 1, 0]) && images {
        return "image/x-icon";
    }
    // WebP, WAV and AVIF name themselves in a box: `RIFF`…`WEBP` or `WAVE`, and `ftyp` avif/avis. The `get`s are
    // the bounds checks the indexing lint wants named.
    let riff = bytes.get(0..4);
    let form = bytes.get(8..12);
    if riff == Some(&b"RIFF"[..]) && form == Some(&b"WEBP"[..]) {
        return "image/webp";
    }
    if riff == Some(&b"RIFF"[..]) && form == Some(&b"WAVE"[..]) {
        return "audio/wav";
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
    if bytes.starts_with(b"fLaC") {
        return "audio/flac";
    }
    let told = iso_media(bytes).or_else(|| matroska(bytes)).or_else(|| ogg(bytes));
    if let Some(told) = told {
        return told;
    }
    if mp3(bytes) {
        return "audio/mpeg";
    }
    if adts(bytes) {
        return "audio/aac";
    }
    OCTET_STREAM
}

/// An ISO base media file (`ftyp` at 4, its box at least 8 bytes long) by its major brand: an audio brand (`M4A `,
/// `M4B `) is `audio/mp4`, QuickTime's (`qt  `) `video/quicktime`, the brands MP4 video is written under
/// `video/mp4`. A picture's brand (AVIF is told before, HEIC and its kin here) and a brand nobody plays are none.
fn iso_media(bytes: &[u8]) -> Option<&'static str> {
    /// The major brands MP4 video is written under: ISO's own, MP4 v1 and v2, H.264's, Apple's M4V, DASH's, Adobe's
    /// F4V and Sony's.
    const VIDEO: [&[u8; 4]; 15] = [
        b"isom", b"iso2", b"iso3", b"iso4", b"iso5", b"iso6", b"mp41", b"mp42", b"avc1", b"M4V ", b"M4VH", b"M4VP",
        b"dash", b"f4v ", b"MSNV",
    ];
    let head: [u8; 4] = bytes.get(0..4)?.try_into().ok()?;
    let sized = u32::from_be_bytes(head) >= 8;
    let boxed = bytes.get(4..8) == Some(&b"ftyp"[..]);
    if !sized || !boxed {
        return None;
    }
    let brand = bytes.get(8..12)?;
    match brand {
        b"M4A " | b"M4B " => Some("audio/mp4"),
        b"qt  " => Some("video/quicktime"),
        other if VIDEO.iter().any(|known| &known[..] == other) => Some("video/mp4"),
        _other => None,
    }
}

/// WebM or Matroska: the EBML magic (`1A 45 DF A3`), then a `DocType` element (`42 82`) in the header naming `webm`
/// (`video/webm`) or `matroska` (`video/x-matroska`). A header that names neither is none.
fn matroska(bytes: &[u8]) -> Option<&'static str> {
    if !bytes.starts_with(&[0x1A, 0x45, 0xDF, 0xA3]) {
        return None;
    }
    // The EBML header is a few dozen bytes; its `DocType` stands within them.
    let head = bytes.get(..64).unwrap_or(bytes);
    let at = head.windows(2).position(|pair| pair == [0x42, 0x82])?;
    // The element's size is one byte with its top bit set: a name up to 127 bytes.
    let size = *head.get(at.checked_add(2)?)?;
    let len = usize::from(size.checked_sub(0x80)?);
    let from = at.checked_add(3)?;
    let name = bytes.get(from..from.checked_add(len)?)?;
    match name {
        b"webm" => Some("video/webm"),
        b"matroska" => Some("video/x-matroska"),
        _other => None,
    }
}

/// Ogg (`OggS`, stream structure version 0): `video/ogg` when a stream that begins on the leading pages (each marked
/// as a stream's first) is Theora, Daala or Dirac video, `audio/ogg` otherwise.
fn ogg(bytes: &[u8]) -> Option<&'static str> {
    /// How a video stream's first packet starts: Theora's, Daala's and Dirac's identification headers.
    const VIDEO: [&[u8]; 3] = [b"\x80theora", b"\x80daala", b"BBCD\x00"];
    if !bytes.starts_with(b"OggS") || bytes.get(4) != Some(&0) {
        return None;
    }
    let mut at = 0usize;
    // The leading pages are the streams' first pages, one per stream; a file holds a handful.
    for _page in 0..16 {
        let page = bytes.get(at..)?;
        let begins = page.starts_with(b"OggS") && page.get(5).is_some_and(|flags| flags & 0x02 != 0);
        if !begins {
            break;
        }
        let segments = usize::from(*page.get(26)?);
        let table = page.get(27..27usize.checked_add(segments)?)?;
        let body_len: usize = table.iter().map(|lacing| usize::from(*lacing)).sum();
        let body_from = 27usize.checked_add(segments)?;
        let body = page.get(body_from..).unwrap_or_default();
        let body = body.get(..body_len).unwrap_or(body);
        if VIDEO.iter().any(|magic| body.starts_with(magic)) {
            return Some("video/ogg");
        }
        at = at.checked_add(body_from)?.checked_add(body_len)?;
    }
    Some("audio/ogg")
}

/// MP3: an ID3v2 tag (`ID3`, a version 2 to 4, a size of four 7-bit bytes), or a valid MPEG audio layer III frame
/// header: eleven sync bits, a version that is not the reserved one, layer III, a bitrate that is neither free nor
/// the forbidden one, a sampling rate that is not the reserved one, an emphasis that is not the reserved one.
fn mp3(bytes: &[u8]) -> bool {
    if bytes.starts_with(b"ID3") {
        let version = bytes.get(3).is_some_and(|major| (2..=4).contains(major));
        let size = bytes.get(6..10).is_some_and(|size| size.iter().all(|byte| *byte < 0x80));
        return version && size;
    }
    let Some(&[first, second, third, fourth]) = bytes.get(0..4) else {
        return false;
    };
    let sync = first == 0xFF && second & 0xE0 == 0xE0;
    let version = (second >> 3) & 0b11;
    let layer = (second >> 1) & 0b11;
    let bitrate = third >> 4;
    let rate = (third >> 2) & 0b11;
    let emphasis = fourth & 0b11;
    sync && version != 0b01 && layer == 0b01 && bitrate != 0 && bitrate != 0b1111 && rate != 0b11 && emphasis != 0b10
}

/// AAC in ADTS frames: a valid header — twelve sync bits, layer 0, a sampling rate index of a rate (0 to 12), and a
/// frame length that holds at least the header's seven bytes.
fn adts(bytes: &[u8]) -> bool {
    let Some(&[first, second, third, fourth, fifth, sixth]) = bytes.get(0..6) else {
        return false;
    };
    let sync = first == 0xFF && second & 0xF0 == 0xF0;
    let layer = (second >> 1) & 0b11;
    let rate = (third >> 2) & 0b1111;
    let length = (u16::from(fourth & 0b11) << 11) | (u16::from(fifth) << 3) | u16::from(sixth >> 5);
    sync && layer == 0 && rate <= 12 && length >= 7
}

/// One byte range a `Range` header asks for (RFC 9110), before it is set against the file's size.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ByteRange {
    /// `bytes=a-b`: from `a` through `b`, `a <= b`.
    FromTo(u64, u64),
    /// `bytes=a-`: from `a` to the end.
    From(u64),
    /// `bytes=-n`: the last `n`.
    Last(u64),
}

impl ByteRange {
    /// The one range `header` asks for; `None` for anything that is not exactly one byte range — several ranges,
    /// another unit, a malformed value, a range that ends before it starts — which is answered with the whole file.
    pub fn parse(header: &str) -> Option<Self> {
        let (unit, spec) = header.trim().split_once('=')?;
        if !unit.eq_ignore_ascii_case("bytes") {
            return None;
        }
        let (first, last) = spec.trim().split_once('-')?;
        let number = |digits: &str| -> Option<u64> {
            let plain = !digits.is_empty() && digits.bytes().all(|c| c.is_ascii_digit());
            if !plain {
                return None;
            }
            digits.parse().ok()
        };
        match (first.is_empty(), last.is_empty()) {
            (true, true) => None,
            (true, false) => Some(Self::Last(number(last)?)),
            (false, true) => Some(Self::From(number(first)?)),
            (false, false) => {
                let (from, to) = (number(first)?, number(last)?);
                (from <= to).then_some(Self::FromTo(from, to))
            }
        }
    }

    /// The range set against a file of `size` bytes: its first byte and its length, the end cut at the file's; `None`
    /// when it asks for nothing the file holds — a start at or past the end, the last zero bytes, any range of an
    /// empty file.
    pub fn within(self, size: u64) -> Option<(u64, u64)> {
        let (start, end) = match self {
            Self::FromTo(from, to) => (from, to.min(size.checked_sub(1)?)),
            Self::From(from) => (from, size.checked_sub(1)?),
            Self::Last(count) => (size.checked_sub(count.min(size))?, size.checked_sub(1)?),
        };
        // The last zero bytes start at the end, as any start past it does.
        if start >= size {
            return None;
        }
        Some((start, end.checked_sub(start)?.checked_add(1)?))
    }
}

/// Asset `id`'s row and its bytes as the store reads them: `len` of them from `start` on. The pieces are held to
/// `len`: pieces that end sooner end in an `Err`, and a piece that would run past it is an `Err` and is not handed on.
pub struct Reading {
    pub row: pages::assets::AssetRow,
    pub start: u64,
    pub len: u64,
    pub chunks: BoxStream<'static, erris::Result<Vec<u8>>>,
}

impl fmt::Debug for Reading {
    /// Every field but the pieces, which are no value to print.
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Reading")
            .field("row", &self.row)
            .field("start", &self.start)
            .field("len", &self.len)
            .finish_non_exhaustive()
    }
}

/// What a range read of an asset came to.
#[derive(Debug)]
pub enum Ranged {
    /// The bytes asked for: `len` of them from `start` on, the whole file `row.size` long.
    Part(Reading),
    /// The range asks for nothing the file holds.
    Unsatisfiable { row: pages::assets::AssetRow },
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

/// Asset `id`'s row and its bytes as the store reads them, the whole file from 0; `None` when no row names it. A row
/// whose object the store does not have, or whose object's length is not the row's `size`, is an `Err` naming the id —
/// a fault the operator must see, never a calm `None` the download would answer as "no such asset", nor a damaged
/// file served as whole. What goes wrong once the pieces flow ends them in an `Err` ([`Reading`]).
pub async fn open<S: journal::ObjectStore>(pool: &PgPool, store: &S, id: &str) -> erris::Result<Option<Reading>> {
    let row = pages::assets::find(pool, id).await?;
    let Some(row) = row else {
        return Ok(None);
    };
    let opened = store.open(&object_key(id), None).await?;
    let Some(opened) = opened else {
        return Err(erris::report!("the store holds no object for asset {id}, but a row names it"));
    };
    // Write-once and content-addressed: an object of another length than its row is damage, not a newer file.
    let found = i64::try_from(opened.len).unwrap_or(i64::MAX);
    if found != row.size {
        let expected = row.size;
        return Err(erris::report!("the store holds {found} bytes for asset {id}, but its row says {expected}"));
    }
    let chunks = held_to(opened.chunks, id, opened.len);
    Ok(Some(Reading { row, start: 0, len: opened.len, chunks }))
}

/// Asset `id`'s row and the bytes `range` asks for, set against the row's `size`, as the store reads them; `None` when
/// no row names it. A range the file cannot answer is [`Ranged::Unsatisfiable`] and asks the store nothing. A store
/// that holds no object, or says it will send fewer or more bytes than the range holds, is an `Err` naming the id, as
/// in [`open`]: never a short part.
pub async fn open_range<S: journal::ObjectStore>(
    pool: &PgPool,
    store: &S,
    id: &str,
    range: ByteRange,
) -> erris::Result<Option<Ranged>> {
    let row = pages::assets::find(pool, id).await?;
    let Some(row) = row else {
        return Ok(None);
    };
    let size = u64::try_from(row.size).unwrap_or_default();
    let Some((start, len)) = range.within(size) else {
        return Ok(Some(Ranged::Unsatisfiable { row }));
    };
    let opened = store.open(&object_key(id), Some((start, len))).await?;
    let Some(opened) = opened else {
        return Err(erris::report!("the store holds no object for asset {id}, but a row names it"));
    };
    let found = opened.len;
    if found != len {
        let expected = row.size;
        return Err(erris::report!(
            "the store holds {found} bytes from {start} for asset {id}, not the {len} its row of {expected} bytes says"
        ));
    }
    let chunks = held_to(opened.chunks, id, len);
    Ok(Some(Ranged::Part(Reading { row, start, len, chunks })))
}

/// `chunks` held to exactly `len` bytes of asset `id`: pieces that end sooner end in an `Err` naming the id and both
/// counts, and a piece that would run past `len` is an `Err` and is not handed on. After an `Err` the pieces end.
pub(crate) fn held_to(
    chunks: BoxStream<'static, erris::Result<Vec<u8>>>,
    id: &str,
    len: u64,
) -> BoxStream<'static, erris::Result<Vec<u8>>> {
    let id = id.to_owned();
    stream::unfold((Some(chunks), 0u64), move |(chunks, seen)| {
        let id = id.clone();
        async move {
            let mut chunks = chunks?;
            let next = chunks.next().await;
            match next {
                None if seen == len => None,
                None => {
                    Some((
                        Err(erris::report!("the store's bytes for asset {id} ended after {seen} of its {len}")),
                        (None, seen),
                    ))
                }
                Some(Err(report)) => Some((Err(report), (None, seen))),
                Some(Ok(piece)) => {
                    let count = u64::try_from(piece.len()).unwrap_or(u64::MAX);
                    let total = seen.saturating_add(count);
                    if total > len {
                        return Some((
                            Err(erris::report!(
                                "the store sent {total} bytes or more for asset {id}, past the {len} it said"
                            )),
                            (None, seen),
                        ));
                    }
                    Some((Ok(piece), (Some(chunks), total)))
                }
            }
        }
    })
    .boxed()
}
