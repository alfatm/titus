//! What a card of a gallery (D-062) shows of a page: its cover, else its first picture, else its first texts, read
//! from the page's document as the index reads its text ([`crate::text`]). A picture's address is answered only when it
//! is an upload's or an `http(s)` one, as a files value's (`model::values`); a pasted `data:` picture or anything
//! else is none.

use crate::text::{BlockText, block_kind, blocks, is_live};
use yrs::{Any, Doc, Map, Out, ReadTxn, Transact};

/// How many of the page's first texts a preview holds.
pub const PREVIEW_TEXTS: usize = 4;

/// The longest preview text, in characters.
pub const PREVIEW_MAX_CHARS: usize = 300;

/// The longest name of a preset cover (`preset:<name>`); the browser knows which names stand.
const PRESET_MAX_CHARS: usize = 32;

/// What a card shows of a page, each part as the page's document calls it.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Preview {
    /// The page's `cover`: an upload's `asset:`, an `http(s)` address, or a preset (`preset:<name>`); `None` when it
    /// holds none of these.
    pub cover: Option<String>,
    /// Where a picture cover stands (`coverPos`, 0 at its top to 100 at its bottom), as stored; only beside a cover
    /// that is a picture, and only a finite number.
    pub cover_pos: Option<f64>,
    /// The `src` of the page's first picture block, in the page's order, among those whose source is an upload's or an
    /// `http(s)` one.
    pub image: Option<String>,
    /// The page's first [`PREVIEW_TEXTS`] blocks that show text, as [`blocks`] reads them, joined by line breaks and
    /// cut at [`PREVIEW_MAX_CHARS`] characters; empty when none shows any.
    pub text: String,
}

/// The preview of the page `doc` holds. The roots are read, never created.
pub fn preview(doc: &Doc) -> Preview {
    let (cover, cover_pos) = cover_of(doc);
    let image = first_image(doc);
    let texts: Vec<BlockText> = blocks(doc).into_iter().filter(|block| !block.body.is_empty()).collect();
    let joined = texts.into_iter().take(PREVIEW_TEXTS).map(|block| block.body).collect::<Vec<_>>().join("\n");
    let text: String = joined.chars().take(PREVIEW_MAX_CHARS).collect();
    Preview { cover, cover_pos, image, text }
}

/// Whether `src` names a picture a card may load: an upload's `asset:` and 64 hex digits, or an `http(s)` address as a
/// files value may name one.
#[must_use]
pub fn is_source(src: &str) -> bool {
    model::values::asset_of(src).is_some() || model::values::is_file_link(src)
}

/// Whether `cover` is a preset: `preset:` and a name of 1 to [`PRESET_MAX_CHARS`] lower-case letters.
fn is_preset(cover: &str) -> bool {
    let Some(name) = cover.strip_prefix("preset:") else {
        return false;
    };
    let fits = (1..=PRESET_MAX_CHARS).contains(&name.len());
    fits && name.bytes().all(|c| c.is_ascii_lowercase())
}

/// The page-wide `cover`, and its `coverPos` beside a picture.
fn cover_of(doc: &Doc) -> (Option<String>, Option<f64>) {
    let txn = doc.transact();
    let Some(page) = txn.get_map("page") else {
        return (None, None);
    };
    let held = match page.get(&txn, "cover") {
        Some(Out::Any(Any::String(cover))) => cover.to_string(),
        _other => return (None, None),
    };
    let picture = is_source(&held);
    if !picture {
        let preset = is_preset(&held);
        return (preset.then_some(held), None);
    }
    let pos = match page.get(&txn, "coverPos") {
        Some(Out::Any(Any::Number(pos))) => pos.as_f64().filter(|pos| pos.is_finite()),
        _other => None,
    };
    (Some(held), pos)
}

/// The `src` of the first live picture block, in `(pos, id)` order, whose source [`is_source`].
fn first_image(doc: &Doc) -> Option<String> {
    let txn = doc.transact();
    let root = txn.get_map("blocks")?;
    let mut found: Vec<(String, String, String)> = Vec::new();
    for (key, value) in root.iter(&txn) {
        let Out::YMap(map) = value else {
            continue;
        };
        if !is_live(&map, &txn) || block_kind(&map, &txn) != "image" {
            continue;
        }
        let Some(Out::Any(Any::String(src))) = map.get(&txn, "src") else {
            continue;
        };
        if !is_source(&src) {
            continue;
        }
        let pos = match map.get(&txn, "pos") {
            Some(Out::Any(Any::String(pos))) => pos.to_string(),
            _other => String::new(),
        };
        found.push((pos, key.to_owned(), src.to_string()));
    }
    found.into_iter().min().map(|(_pos, _id, src)| src)
}
