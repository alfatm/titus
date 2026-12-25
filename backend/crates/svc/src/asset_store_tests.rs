//! The asset id, its key and the sniffing: told by the bytes, never by the claim, SVG only with both its claim and
//! its tag in the head, sound and video only by a header whose fields hold; the one byte range a `Range` header asks
//! for, the store's default opening, and pieces held to their length.

use crate::asset_store::{ByteRange, OCTET_STREAM, asset_id, held_to, is_asset_id, media_type, object_key};
use crate::asset_store_db_tests::MemStore;
use erris::be;
use erris::prelude::*;
use futures_util::StreamExt;
use futures_util::stream::{self, BoxStream};
use journal::ObjectStore;

/// The pictures are told by their own magic bytes, whatever the browser claimed: each of the six signatures
/// answers its image type under a `text/plain` claim, and a claim alone over non-pictures is nothing.
///
/// Mutation this catches: the claim trusted (every upload would answer `text/plain` as claimed, and the png
/// sniffed over `hello` would answer `image/png` — a file served as a picture is a hole in the download).
#[test]
fn pictures_are_told_by_their_bytes_not_the_claim() -> erris::Result<()> {
    let png = [0x89u8, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
    let jpeg = [0xFFu8, 0xD8, 0xFF];
    let gif87: [u8; 6] = *b"GIF87a";
    let gif89: [u8; 6] = *b"GIF89a";
    let webp: [u8; 12] = *b"RIFF\0\0\0\0WEBP";
    let avif: [u8; 12] = *b"\0\0\0\0ftypavif";
    let avis: [u8; 12] = *b"\0\0\0\0ftypavis";
    let bmp: [u8; 2] = *b"BM";
    for (bytes, want) in [
        (&png[..], "image/png"),
        (&jpeg[..], "image/jpeg"),
        (&gif87[..], "image/gif"),
        (&gif89[..], "image/gif"),
        (&webp[..], "image/webp"),
        (&avif[..], "image/avif"),
        (&avis[..], "image/avif"),
        (&bmp[..], "image/bmp"),
    ] {
        be::eq!(media_type("text/plain", bytes), want, "{want:?} is told by its bytes")?;
    }
    be::eq!(media_type("image/png", b"hello"), OCTET_STREAM, "a claim over non-pictures is nothing")?;
    Ok(())
}

/// An icon is told by its directory's header, a site's icon kept for a bookmark (D-042) shows as a picture: reserved
/// 0, type 1 and at least one image; a header counting none, and a cursor (type 2), are no icon.
///
/// Mutation this catches: any count but 0 taken (an MP4 whose first box is 256 bytes long served as a picture); the
/// count left unread (four bytes of `00 00 01 00` before nothing served as a picture); the icon type left out of the
/// pictures served inline (a kept icon would download instead of showing).
#[test]
fn an_icon_is_told_by_its_header() -> erris::Result<()> {
    be::eq!(media_type("text/plain", b"\0\0\x01\0\x01\0\x10\x10"), "image/x-icon", "one image")?;
    be::eq!(media_type("image/x-icon", b"\0\0\x01\0\0\0"), OCTET_STREAM, "no image")?;
    be::eq!(media_type("video/mp4", b"\0\0\x01\0ftypisom"), "video/mp4", "an MP4 whose first box is 256 bytes long")?;
    be::eq!(media_type("image/x-icon", b"\0\0\x02\0\x01\0"), OCTET_STREAM, "a cursor")?;
    be::sure!(crate::asset_store::IMAGE_TYPES.contains(&"image/x-icon"), "an icon shows inline")?;
    Ok(())
}

/// SVG is the one type only a claimed one is: with `image/svg+xml` claimed and `<svg` in the first KiB it is
/// served as svg; past the head, or unclaimed, it is octet-stream.
///
/// Mutation this catches: SVG sniffed without the claim (any upload with `<svg` inside would be served as
/// markup); the tag read past the first KiB (a deep tag would name the whole file an svg).
#[test]
fn an_svg_needs_its_claim_and_its_tag() -> erris::Result<()> {
    let mut claimed = vec![0u8; 10];
    claimed.extend_from_slice(b"<svg");
    claimed.resize(2048, 0);
    be::eq!(media_type("image/svg+xml", &claimed), "image/svg+xml", "the claim and the head tag are svg")?;

    let deep = vec![0u8; 1024];
    let mut late = deep.clone();
    late.extend_from_slice(b"<svg");
    be::eq!(media_type("image/svg+xml", &late), OCTET_STREAM, "a tag past the first KiB is not a head")?;

    let mut unclaimed = vec![0u8; 10];
    unclaimed.extend_from_slice(b"<svg");
    be::eq!(media_type("text/plain", &unclaimed), OCTET_STREAM, "the claim alone is asked for")?;
    Ok(())
}

/// The id is the BLAKE3 hash — the empty bytes' own hash, lower-case, and nothing else is one: not its upper
/// case, not 63 characters, not a path padded to 64. The key carries the `assets/` prefix.
///
/// Mutation this catches: upper case accepted (two ids would name one object with two spellings); the key
/// without its `assets/` prefix (uploads would land among the sealed segments).
#[test]
fn an_id_is_64_lowercase_hex() -> erris::Result<()> {
    let empty = "af1349b9f5f9a1a6a0404dea36dcc9499bcb25c9adc112b7cc9a93cae41f3262";
    be::eq!(asset_id(b""), empty, "the empty bytes' hash is the id")?;
    be::sure!(is_asset_id(empty), "the hash is a valid id")?;
    be::sure!(!is_asset_id(&empty.to_uppercase()), "upper case is no id")?;
    be::sure!(!is_asset_id(empty.get(..63).unwrap_or_default()), "63 characters are no id")?;
    be::sure!(!is_asset_id(&format!("{:<64}", "../etc/passwd")), "a path padded to 64 is no id")?;
    be::eq!(object_key(empty), format!("assets/{empty}"), "the key is `assets/<id>`")?;
    Ok(())
}

/// An ISO media file's first twelve bytes: a box of 24 bytes, `ftyp`, and `brand`.
fn ftyp(brand: &[u8; 4]) -> Vec<u8> {
    [&[0u8, 0, 0, 24][..], b"ftyp", brand].concat()
}

/// An Ogg page that begins a stream (version 0, first-page flag), its one packet `packet`.
fn ogg_page(packet: &[u8]) -> Vec<u8> {
    let mut page = b"OggS".to_vec();
    page.extend_from_slice(&[0, 0x02]);
    page.extend_from_slice(&[0u8; 20]);
    page.push(1);
    page.push(u8::try_from(packet.len()).unwrap_or(u8::MAX));
    page.extend_from_slice(packet);
    page
}

/// The sound and video a player reads are told by their bytes under a claim that says otherwise: MP4 under its
/// brands, M4A and M4B as audio, QuickTime, WebM and Matroska by their doctype, Ogg as video when a stream that
/// begins it is Theora (behind a first audio page too) and as audio otherwise, MP3 by its tag or a valid frame
/// header, WAV, FLAC and an AAC ADTS header; AVIF stays a picture.
///
/// Mutation this catches: a brand mapped to the wrong type (an M4A served as video, QuickTime as MP4); AVIF read as
/// video; the doctype not read (Matroska served as WebM); only the first Ogg page read for video, or Ogg always
/// audio; an MP3 frame or ADTS header not told; WAV taken for WebP or missed.
#[test]
fn sound_and_video_are_told_by_their_bytes() -> erris::Result<()> {
    let webm = [&[0x1A, 0x45, 0xDF, 0xA3, 0x9F, 0x42, 0x86, 0x81, 0x01, 0x42, 0x82, 0x84][..], b"webm"].concat();
    let mkv = [&[0x1A, 0x45, 0xDF, 0xA3, 0x93, 0x42, 0x82, 0x88][..], b"matroska"].concat();
    let theora = ogg_page(b"\x80theora\x03\x02");
    let vorbis = ogg_page(b"\x01vorbis\x00\x00");
    let behind = [vorbis.clone(), theora.clone()].concat();
    let id3 = b"ID3\x04\x00\x00\x00\x00\x01\x7f".to_vec();
    let frame = vec![0xFF, 0xFB, 0x90, 0x64];
    let wav = b"RIFF\x24\x00\x00\x00WAVEfmt ".to_vec();
    let flac = b"fLaC\x00\x00\x00\x22".to_vec();
    let aac = vec![0xFF, 0xF1, 0x50, 0x80, 0x02, 0x1F, 0xFC];
    for (bytes, want) in [
        (ftyp(b"isom"), "video/mp4"),
        (ftyp(b"mp42"), "video/mp4"),
        (ftyp(b"M4A "), "audio/mp4"),
        (ftyp(b"M4B "), "audio/mp4"),
        (ftyp(b"qt  "), "video/quicktime"),
        (ftyp(b"avif"), "image/avif"),
        (webm, "video/webm"),
        (mkv, "video/x-matroska"),
        (theora, "video/ogg"),
        (vorbis, "audio/ogg"),
        (behind, "video/ogg"),
        (id3, "audio/mpeg"),
        (frame, "audio/mpeg"),
        (wav, "audio/wav"),
        (flac, "audio/flac"),
        (aac, "audio/aac"),
    ] {
        be::eq!(media_type("text/plain", &bytes), want, "{want:?} is told by its bytes")?;
    }
    Ok(())
}

/// Anything doubtful stays octet-stream: HEIC and a brand nobody plays, a box too short, an EBML file naming
/// another doctype, an Ogg of another version, an ID3 tag of no version, the two bytes an MP3 frame starts with, a
/// frame of the wrong layer, the free or the forbidden bitrate, the reserved rate or emphasis, an ADTS header with a
/// reserved rate or too short a frame.
///
/// Mutation this catches: any field check of the MP3 or ADTS header dropped (a stray `FF Fx` pair served as sound);
/// HEIC served as a video; an unknown brand served as MP4; the box size or the doctype unchecked; the Ogg version
/// unchecked; the ID3 version unchecked.
#[test]
fn doubtful_sound_and_video_stay_octet_stream() -> erris::Result<()> {
    let short_box = [&[0u8, 0, 0, 4][..], b"ftypisom"].concat();
    let other_doc = [&[0x1A, 0x45, 0xDF, 0xA3, 0x8F, 0x42, 0x82, 0x84][..], b"mkvx"].concat();
    let mut other_ogg = ogg_page(b"\x01vorbis");
    if let Some(version) = other_ogg.get_mut(4) {
        *version = 1;
    }
    for (bytes, what) in [
        (ftyp(b"heic"), "HEIC"),
        (ftyp(b"mif1"), "a still-picture brand"),
        (ftyp(b"zzzz"), "an unknown brand"),
        (short_box, "a box shorter than its header"),
        (other_doc, "another doctype"),
        (other_ogg, "an Ogg of another version"),
        (b"ID3\x09\x00\x00\x00\x00\x00\x00".to_vec(), "an ID3 tag of no version"),
        (b"ID3\x03\x00\x00\x80\x00\x00\x00".to_vec(), "an ID3 size that is no 7-bit number"),
        (vec![0xFF, 0xFB], "the two bytes alone"),
        (vec![0xFF, 0xFD, 0x90, 0x64], "layer II"),
        (vec![0xFF, 0xEB, 0x90, 0x64], "the reserved version"),
        (vec![0xFF, 0xFB, 0x00, 0x64], "the free bitrate"),
        (vec![0xFF, 0xFB, 0xF0, 0x64], "the forbidden bitrate"),
        (vec![0xFF, 0xFB, 0x9C, 0x64], "the reserved rate"),
        (vec![0xFF, 0xFB, 0x90, 0x66], "the reserved emphasis"),
        (vec![0xFF, 0xF1, 0x74, 0x80, 0x02, 0x1F, 0xFC], "an ADTS rate index of 13"),
        (vec![0xFF, 0xF1, 0x50, 0x80, 0x00, 0xDF, 0xFC], "an ADTS frame of six bytes"),
        (vec![0xFF, 0xF5, 0x50, 0x80, 0x02, 0x1F, 0xFC], "an ADTS header of another layer"),
    ] {
        be::eq!(media_type("audio/mpeg", &bytes), OCTET_STREAM, "{what} is no sound or video")?;
    }
    Ok(())
}

/// One byte range is read from a `Range` header in each of its three forms; anything else is no range — several,
/// another unit, a malformed number, a sign, a range that ends before it starts, a number past `u64`.
///
/// Mutation this catches: a comma list read as its first range (the answer would be a 206 for part of what was
/// asked); the unit unchecked; `a > b` admitted; a suffix read as a start.
#[test]
fn a_range_header_names_one_byte_range_or_none() -> erris::Result<()> {
    be::eq!(ByteRange::parse("bytes=0-99"), Some(ByteRange::FromTo(0, 99)), "from-to")?;
    be::eq!(ByteRange::parse("bytes=100-"), Some(ByteRange::From(100)), "from")?;
    be::eq!(ByteRange::parse("bytes=-500"), Some(ByteRange::Last(500)), "the last")?;
    be::eq!(ByteRange::parse("Bytes=5-5"), Some(ByteRange::FromTo(5, 5)), "the unit in any case")?;
    for header in [
        "bytes=0-1,4-5",
        "items=0-1",
        "bytes=a-1",
        "bytes=-",
        "bytes=+1-2",
        "bytes=5-4",
        "bytes=0-99999999999999999999",
        "bytes 0-1",
    ] {
        be::eq!(ByteRange::parse(header), None, "{header:?} is no single range")?;
    }
    Ok(())
}

/// A range is set against the file's size: its end cut at the file's, a suffix longer than the file the whole file;
/// a start at the end, the last zero bytes, and any range of an empty file ask for nothing.
///
/// Mutation this catches: the end not cut (a read past the object); a start at the end admitted (an empty 206); a
/// suffix of zero admitted; the length off by one.
#[test]
fn a_range_is_set_against_the_size() -> erris::Result<()> {
    be::eq!(ByteRange::FromTo(2, 4).within(10), Some((2, 3)), "inside")?;
    be::eq!(ByteRange::FromTo(8, 99).within(10), Some((8, 2)), "the end cut at the file's")?;
    be::eq!(ByteRange::From(9).within(10), Some((9, 1)), "the last byte")?;
    be::eq!(ByteRange::Last(3).within(10), Some((7, 3)), "the last three")?;
    be::eq!(ByteRange::Last(30).within(10), Some((0, 10)), "a suffix past the start is the whole file")?;
    be::eq!(ByteRange::From(10).within(10), None, "a start at the end")?;
    be::eq!(ByteRange::FromTo(10, 12).within(10), None, "a range past the end")?;
    be::eq!(ByteRange::Last(0).within(10), None, "the last zero bytes")?;
    be::eq!(ByteRange::From(0).within(0), None, "an empty file")?;
    Ok(())
}

/// The store's default opening reads `get` whole: the whole object, the asked bytes, the tail where the object ends
/// sooner (its length says so), nothing past the end, and absence for no object.
///
/// Mutation this catches: the range ignored or its start or length off; a read past the end panicking or inventing
/// bytes; `len` not the count of bytes handed out; absence answered as an empty object.
#[tokio::test]
async fn the_default_open_reads_the_object_whole() -> erris::Result<()> {
    let store = MemStore::new();
    be::ok!(store.put("k", b"0123456789".to_vec()).await, "the object")?;
    for (range, want) in
        [(None, &b"0123456789"[..]), (Some((2, 3)), &b"234"[..]), (Some((8, 5)), &b"89"[..]), (Some((12, 1)), &b""[..])]
    {
        let opened = be::some!(store.open("k", range).await?, "{range:?}: the object stands")?;
        be::eq!(opened.len, want.len() as u64, "{range:?}: the length it says")?;
        be::eq!(drained(opened.chunks).await?, want.to_vec(), "{range:?}: the bytes")?;
    }
    let absent = store.open("absent", None).await?;
    be::sure!(absent.is_none(), "no object")?;
    Ok(())
}

/// Pieces made of `items`, as a store would hand them out.
fn pieces(items: Vec<erris::Result<Vec<u8>>>) -> BoxStream<'static, erris::Result<Vec<u8>>> {
    stream::iter(items).boxed()
}

/// One thing held pieces hand out: a piece, or a failure's text.
#[derive(Debug, PartialEq)]
enum Taken {
    Piece(Vec<u8>),
    Failed(String),
}

/// What the held pieces come to: every piece in order, until and with the first `Err`.
async fn taken(chunks: BoxStream<'static, erris::Result<Vec<u8>>>) -> Vec<Taken> {
    let all: Vec<erris::Result<Vec<u8>>> = chunks.collect().await;
    all.into_iter()
        .map(|piece| {
            match piece {
                Ok(bytes) => Taken::Piece(bytes),
                Err(report) => Taken::Failed(report.to_string()),
            }
        })
        .collect()
}

/// Pieces held to their length: exactly the length passes as it came; pieces that end sooner end in an `Err` naming
/// the asset and both counts; a piece that would run past is an `Err` and is not handed on; an `Err` in the middle is
/// passed on and ends the pieces.
///
/// Mutation this catches: the end of the pieces not checked against the length (a cut file served as whole); the
/// check against the length made after the piece is handed on, or not at all (bytes past the `Content-Length`); the
/// pieces going on after an `Err`; the count kept per piece instead of in sum.
#[tokio::test]
async fn pieces_are_held_to_their_length() -> erris::Result<()> {
    let exact = taken(held_to(pieces(vec![Ok(b"012".to_vec()), Ok(b"34".to_vec())]), "abc", 5)).await;
    be::eq!(exact, vec![Taken::Piece(b"012".to_vec()), Taken::Piece(b"34".to_vec())], "exactly the length")?;

    let short = taken(held_to(pieces(vec![Ok(b"012".to_vec())]), "abc", 5)).await;
    let [Taken::Piece(first), Taken::Failed(report)] = short.as_slice() else {
        return Err(erris::report!("short pieces: the piece, then one `Err`: {short:?}"));
    };
    be::eq!(first.as_slice(), b"012", "the piece that came")?;
    be::contains!(report, "abc", "the asset named")?;
    be::contains!(report, "after 3 of its 5", "both counts")?;

    let over =
        taken(held_to(pieces(vec![Ok(b"012".to_vec()), Ok(b"345".to_vec()), Ok(b"6".to_vec())]), "abc", 5)).await;
    let [Taken::Piece(first), Taken::Failed(report)] = over.as_slice() else {
        return Err(erris::report!("pieces past the length: the first, then one `Err`: {over:?}"));
    };
    be::eq!(first.as_slice(), b"012", "only what fits")?;
    be::contains!(report, "past the 5", "the length named")?;

    let broken = taken(held_to(
        pieces(vec![Ok(b"01".to_vec()), Err(erris::report!("the store broke")), Ok(b"234".to_vec())]),
        "abc",
        5,
    ))
    .await;
    let [Taken::Piece(first), Taken::Failed(report)] = broken.as_slice() else {
        return Err(erris::report!("an `Err` in the middle ends the pieces: {broken:?}"));
    };
    be::eq!(first.as_slice(), b"01", "what came before it")?;
    be::contains!(report, "the store broke", "the store's own report")?;
    Ok(())
}

/// Every byte the pieces hand out, in order; the first `Err` among them is the answer. The route and store tests read
/// an opening with it.
pub(crate) async fn drained(chunks: BoxStream<'static, erris::Result<Vec<u8>>>) -> erris::Result<Vec<u8>> {
    let all: Vec<erris::Result<Vec<u8>>> = chunks.collect().await;
    let mut bytes = Vec::new();
    for piece in all {
        bytes.extend(piece?);
    }
    Ok(bytes)
}
