//! The asset id, its key and the picture sniffing: told by the bytes, never by the claim, and SVG only with
//! both its claim and its tag in the head.

use crate::asset_store::{OCTET_STREAM, asset_id, is_asset_id, media_type, object_key};
use erris::be;
use erris::prelude::*;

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
