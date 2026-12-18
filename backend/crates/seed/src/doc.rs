//! One page's document as a Yjs update: the same shape the editor's `createBlock` writes, so the seeded
//! page is indistinguishable from one a person made by hand — the same nested `Map`s under `blocks`, the
//! same `Text`es, the same fractional `pos` keys, and the code block's text escaped exactly the way
//! `sanitize.ts`'s `textToHtml` escapes it.

use crate::dataset::BlockSpec;
use erris::prelude::*;
use yrs::{Any, Doc, Map, MapPrelim, Number, Text, TextPrelim, Transact};

/// The icon the editor gives a callout that was made without one.
const CALLOUT_DEFAULT_ICON: &str = "💡";

/// The whole page document as one Yjs update, v1 encoding.
pub fn page_update(title: &str, blocks: &[BlockSpec]) -> erris::Result<Vec<u8>> {
    // The roots are taken before the transaction opens: `Doc::get_or_insert_*` takes its own write
    // transaction and would deadlock beside a live one.
    let doc = Doc::new();
    let title_text = doc.get_or_insert_text("title");
    let blocks_map = doc.get_or_insert_map("blocks");
    let mut txn = doc.transact_mut();
    title_text.push(&mut txn, title);
    let mut prev: Option<String> = None;
    for spec in blocks {
        let pos = next_pos(prev.as_deref())?;
        let id = uuid::Uuid::new_v4().to_string();
        let block = blocks_map.insert(&mut txn, id.as_str(), MapPrelim::default());
        block.insert(&mut txn, "type", spec.kind.as_str());
        block.insert(&mut txn, "pos", pos.as_str());
        if spec.indent > 0 {
            // A JS number, never `Number::Int`: Yjs encodes an integer as a bigint, which the
            // editor's `typeof v === 'number'` refuses.
            block.insert(&mut txn, "indent", Any::Number(Number::Float(f64::from(spec.indent))));
        }
        let html = block_html(spec);
        block.insert(&mut txn, "html", TextPrelim::new(html));
        if spec.checked {
            block.insert(&mut txn, "checked", true);
        }
        if spec.open {
            block.insert(&mut txn, "open", true);
        }
        if let Some(lang) = &spec.lang {
            block.insert(&mut txn, "lang", lang.as_str());
        }
        if let Some(color) = &spec.color {
            block.insert(&mut txn, "color", color.as_str());
        }
        if spec.kind == "callout" {
            // What `createBlock` does: a callout with no icon, or one of blanks, gets the light bulb.
            let icon = spec.icon.as_deref().filter(|icon| !icon.trim().is_empty()).unwrap_or(CALLOUT_DEFAULT_ICON);
            block.insert(&mut txn, "icon", icon);
        }
        prev = Some(pos);
    }
    Ok(txn.encode_update_v1())
}

/// The key the block at `prev`'s place is followed by: the dataset's order, chained from the first key.
fn next_pos(prev: Option<&str>) -> erris::Result<String> {
    model::position::key_between(prev, None).wrap_report(format_args!("drawing the block order key after {prev:?}"))
}

/// The block's `html` text: the inline HTML for the rich types, the escaped plain text for a code block,
/// and nothing at all for a divider — which carries its shared text empty, as `createBlock` does.
fn block_html(spec: &BlockSpec) -> String {
    match spec.kind.as_str() {
        "code" => text_to_html(spec.text.as_deref().unwrap_or_default()),
        "divider" => String::new(),
        _ => spec.html.clone().unwrap_or_default(),
    }
}

/// The HTML of a plain string, as `sanitize.ts`'s `textToHtml` gives it: the serializer's escapes —
/// `&`, `<`, `>` and U+00A0 — and every newline standing as the break the editor writes for one.
pub(crate) fn text_to_html(text: &str) -> String {
    let mut html = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '&' => html.push_str("&amp;"),
            '<' => html.push_str("&lt;"),
            '>' => html.push_str("&gt;"),
            '\u{00a0}' => html.push_str("&nbsp;"),
            '\n' => html.push_str("<br>"),
            other => html.push(other),
        }
    }
    html
}
