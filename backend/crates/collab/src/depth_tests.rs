//! Unit tests for [`crate::depth`]: how deep an update's plain values nest, read without recursion before yrs decodes
//! it. Every test names the mutation it exists to catch. Updates are built with `yrs` where yrs can write them, and by
//! hand, byte for byte, where it cannot (a subdocument's options, the legacy JSON content, bytes nested past what yrs
//! itself can encode without overflowing).

use crate::depth::{NESTING_MAX, Nesting, SHARED_MAX, holds_shared_type, live, nesting, too_deep};
use crate::room::{Limits, Refusal, Rooms};
use crate::test_journal::TestJournal;
use erris::be;
use erris::prelude::*;
use model::id::{PageId, UserId};
use std::collections::HashMap;
use std::sync::Arc;
use yrs::types::Attrs;
use yrs::updates::decoder::Decode;
use yrs::updates::encoder::Encode;
use yrs::{
    Any,
    Array,
    ArrayPrelim,
    ArrayRef,
    Doc,
    GetString,
    Map,
    MapPrelim,
    MapRef,
    ReadTxn,
    StateVector,
    Text,
    TextPrelim,
    Transact,
    TransactionMut,
    Update,
    WriteTxn,
    Xml,
    XmlElementPrelim,
    XmlFragment,
    XmlTextPrelim,
};

/// How each level of a nested value is built.
#[derive(Clone, Copy)]
enum Shape {
    Arrays,
    Maps,
    /// An array at odd levels, a map at even ones.
    Mixed,
}

/// A plain value nesting `levels` arrays or maps, a string innermost; at every level the deeper value comes last,
/// after a number and a string of the bytes lib0 tags an array and a map with.
fn deep(levels: usize, shape: Shape) -> Any {
    let mut value = Any::from("innermost");
    for level in 0..levels {
        let array = match shape {
            Shape::Arrays => true,
            Shape::Maps => false,
            Shape::Mixed => level % 2 == 1,
        };
        value = if array {
            Any::Array(Arc::from(vec![Any::from(7_i64), Any::from("uvuv"), value]))
        } else {
            let mut map = HashMap::new();
            map.insert("n".to_owned(), Any::from(7_i64));
            map.insert("uv".to_owned(), Any::from("vvuu"));
            map.insert("z".to_owned(), value);
            Any::Map(Arc::new(map))
        };
    }
    value
}

/// An update yrs writes for an array holding, as one item, two plain values and then `value`.
fn array_update(value: Any) -> Vec<u8> {
    let doc = Doc::with_client_id(1);
    let array = doc.get_or_insert_array("list");
    let mut txn = doc.transact_mut();
    array.insert_range(&mut txn, 0, vec![Any::from(1_i64), Any::from("uuu"), value]);
    txn.encode_update_v1()
}

/// An update yrs writes for a map holding plain values under two keys, then `value` under a third.
fn map_update(value: Any) -> Vec<u8> {
    let doc = Doc::with_client_id(1);
    let map = doc.get_or_insert_map("values");
    let mut txn = doc.transact_mut();
    map.insert(&mut txn, "a", Any::from(2.5_f64));
    map.insert(&mut txn, "b", Any::from(true));
    map.insert(&mut txn, "c", value);
    txn.encode_update_v1()
}

/// An update by hand: one item by client 1 at clock 0 in the root map `r` under the key `k`, its content `kind`
/// followed by `body`, then an empty delete set.
fn item(kind: u8, body: &[u8]) -> Vec<u8> {
    let mut bytes = vec![1, 1, 1, 0, 0b0010_0000 | kind, 1, 1, b'r', 1, b'k'];
    bytes.extend_from_slice(body);
    bytes.push(0);
    bytes
}

/// The bytes of a plain value nesting `levels` arrays of one entry each around a null, written by hand: yrs's own
/// encoder recurses too.
fn deep_bytes(levels: usize) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(levels.saturating_mul(2).saturating_add(1));
    for _ in 0..levels {
        bytes.extend_from_slice(&[117, 1]);
    }
    bytes.push(126);
    bytes
}

/// A subdocument item whose options are `options` (a plain value's bytes).
fn subdoc(options: &[u8]) -> Vec<u8> {
    let mut body = vec![4, b'g', b'u', b'i', b'd'];
    body.extend_from_slice(options);
    item(9, &body)
}

fn yrs_decodes(update: &[u8]) -> bool {
    Update::decode_v1(update).is_ok()
}

/// A value inside 64 arrays is taken and one inside 65 is refused, the deep value last after others in its item
/// and at every level, and yrs itself decodes both. Catches the limit off by one either way, an array not counted as
/// a level, and a walk that reads only an item's first value or a container's first entry.
#[test]
fn arrays_nest_sixty_four_levels_and_no_more() -> erris::Result<()> {
    let within = array_update(deep(NESTING_MAX, Shape::Arrays));
    let past = array_update(deep(NESTING_MAX + 1, Shape::Arrays));
    be::sure!(yrs_decodes(&within) && yrs_decodes(&past), "yrs decodes both updates")?;
    be::eq!(nesting(&within), Nesting::Within, "64 levels of arrays are taken")?;
    be::eq!(nesting(&past), Nesting::TooDeep, "65 levels of arrays are refused as too deep")?;
    be::sure!(!too_deep(&within) && too_deep(&past), "too_deep says the same")?;
    Ok(())
}

/// The same for maps, their keys read past: catches a map not counted as a level, and a map's key not skipped (the
/// walk would read the key's bytes as values and stop at a tag it does not know).
#[test]
fn maps_nest_sixty_four_levels_and_no_more() -> erris::Result<()> {
    let within = map_update(deep(NESTING_MAX, Shape::Maps));
    let past = map_update(deep(NESTING_MAX + 1, Shape::Maps));
    be::sure!(yrs_decodes(&within) && yrs_decodes(&past), "yrs decodes both updates")?;
    be::eq!(nesting(&within), Nesting::Within, "64 levels of maps are taken")?;
    be::eq!(nesting(&past), Nesting::TooDeep, "65 levels of maps are refused as too deep")?;
    Ok(())
}

/// Arrays and maps mixed, in an array and in a map: catches a depth counted per kind of container rather than for
/// all of them together.
#[test]
fn mixed_arrays_and_maps_nest_sixty_four_levels_and_no_more() -> erris::Result<()> {
    for update in [array_update, map_update] {
        let within = update(deep(NESTING_MAX, Shape::Mixed));
        let past = update(deep(NESTING_MAX + 1, Shape::Mixed));
        be::eq!(nesting(&within), Nesting::Within, "64 mixed levels are taken")?;
        be::eq!(nesting(&past), Nesting::TooDeep, "65 mixed levels are refused as too deep")?;
    }
    Ok(())
}

/// A second value of one item, nested too deep after a shallow one, is refused: catches a walk that forgets the
/// depth or the open containers between the values of one item.
#[test]
fn every_value_of_an_item_is_counted() -> erris::Result<()> {
    let mut body = vec![2, 117, 1, 126];
    body.extend_from_slice(&deep_bytes(NESTING_MAX + 1));
    let update = item(8, &body);
    be::sure!(yrs_decodes(&update), "yrs decodes the hand-built item")?;
    be::eq!(nesting(&update), Nesting::TooDeep, "the deep second value is refused")?;
    Ok(())
}

/// A subdocument's options are a plain value too: 64 levels are taken, 65 refused. Catches options skipped or read
/// as a string.
#[test]
fn a_subdocument_s_options_are_counted() -> erris::Result<()> {
    let within = subdoc(&deep_bytes(NESTING_MAX));
    let past = subdoc(&deep_bytes(NESTING_MAX + 1));
    be::sure!(yrs_decodes(&within) && yrs_decodes(&past), "yrs decodes both subdocuments")?;
    be::eq!(nesting(&within), Nesting::Within, "options 64 levels deep are taken")?;
    be::eq!(nesting(&past), Nesting::TooDeep, "options 65 levels deep are refused")?;
    Ok(())
}

/// 100 000 levels in 200 KB answer at once, with no recursion to overflow: catches a walk that recurses.
#[test]
fn a_hundred_thousand_levels_are_refused_without_recursing() -> erris::Result<()> {
    let mut body = vec![1];
    body.extend_from_slice(&deep_bytes(100_000));
    let update = item(8, &body);
    be::eq!(nesting(&update), Nesting::TooDeep, "the deep value is refused")?;
    Ok(())
}

/// An array claiming 2^62 entries in a few bytes is unreadable at its end, and nothing is reserved for the claim:
/// catches a walk that reserves room by a count the bytes only claim (it would abort on the allocation).
#[test]
fn a_count_the_bytes_only_claim_reserves_nothing() -> erris::Result<()> {
    let body = [1, 117, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x40, 126];
    let update = item(8, &body);
    be::eq!(nesting(&update), Nesting::Unreadable, "the claimed entries are not there")?;
    Ok(())
}

/// yrs's JSON reader (an embed's, a format's) refuses on its own past its limit: an embed nested 1000 deep does not
/// decode, while 100 levels do, and neither is counted here. Pins the assumption this module skips that JSON on:
/// catches serde_json's `unbounded_depth` turned on (or a yrs whose JSON reader recurses without a limit). The decode
/// runs on a thread with 256 MiB of stack, which 1000 levels cannot overflow even unbounded.
#[test]
fn yrs_refuses_an_embed_nested_past_its_json_limit() -> erris::Result<()> {
    let embed = |levels: usize| {
        let json = format!("{}{}", "[".repeat(levels), "]".repeat(levels));
        let mut body = Vec::new();
        let mut len = json.len();
        while len >= 0x80 {
            body.push(u8::try_from(len & 0x7f).unwrap_or(0) | 0x80);
            len >>= 7;
        }
        body.push(u8::try_from(len).unwrap_or(0));
        body.extend_from_slice(json.as_bytes());
        item(5, &body)
    };
    let shallow = embed(100);
    let deep = embed(1000);
    let decoded = std::thread::Builder::new()
        .stack_size(256 << 20)
        .spawn(move || (yrs_decodes(&shallow), yrs_decodes(&deep), nesting(&shallow), nesting(&deep)));
    let decoded = be::ok!(decoded, "the decoding thread starts")?.join().ok();
    let (shallow_ok, deep_ok, shallow_seen, deep_seen) = be::some!(decoded, "the decoding thread ends")?;
    be::sure!(shallow_ok, "yrs decodes an embed 100 levels deep")?;
    be::sure!(!deep_ok, "yrs refuses an embed 1000 levels deep itself")?;
    be::eq!(shallow_seen, Nesting::Within, "an embed's JSON is not counted")?;
    be::eq!(deep_seen, Nesting::Within, "nor is a deep one: yrs refuses it")?;
    Ok(())
}

/// Every kind of content Titus and yrs write: texts with formats and embeds, long texts of the bytes `u` and `v`
/// (lib0's array and map tags), maps and arrays of every plain value, nested shared maps, XML, a subdocument, binary,
/// deletions, GC and skip blocks. Each update yrs decodes is within the limit, and so is every whole state.
fn updates_of_every_kind() -> erris::Result<Vec<Vec<u8>>> {
    let mut updates = Vec::new();
    let doc = Doc::with_client_id(1_234_567_890_123);
    let text = doc.get_or_insert_text("title");
    let map = doc.get_or_insert_map("page");
    let array = doc.get_or_insert_array("list");
    let xml = doc.get_or_insert_xml_fragment("xml");
    {
        let mut txn = doc.transact_mut();
        text.push(&mut txn, &"u".repeat(5_000));
        text.push(&mut txn, &"v".repeat(5_000));
        let mut bold: Attrs = HashMap::new();
        bold.insert(Arc::from("bold"), Any::from(true));
        text.insert_with_attributes(&mut txn, 3, "bold uv", bold);
        let mut link: Attrs = HashMap::new();
        link.insert(Arc::from("link"), deep(5, Shape::Mixed));
        text.format(&mut txn, 0, 4, link);
        text.insert_embed(&mut txn, 2, deep(6, Shape::Maps));
        updates.push(txn.encode_update_v1());
    }
    {
        let mut txn = doc.transact_mut();
        map.insert(&mut txn, "null", Any::Null);
        map.insert(&mut txn, "undefined", Any::Undefined);
        map.insert(&mut txn, "small", Any::from(-5_i64));
        map.insert(&mut txn, "big", Any::from(i64::MAX));
        map.insert(&mut txn, "negative", Any::from(i64::MIN));
        map.insert(&mut txn, "float", Any::from(0.1_f64));
        map.insert(&mut txn, "half", Any::from(-0.5_f64));
        map.insert(&mut txn, "u".repeat(300), Any::from("v".repeat(300)));
        map.insert(&mut txn, "buffer", Any::Buffer(Arc::from(vec![117_u8; 300])));
        map.insert(&mut txn, "nested", deep(NESTING_MAX, Shape::Mixed));
        let rows = map.insert(&mut txn, "rows", MapPrelim::default());
        let row = rows.insert(&mut txn, "r1", MapPrelim::default());
        let cells = row.insert(&mut txn, "cells", MapPrelim::default());
        cells.insert(&mut txn, "c1", TextPrelim::new("uvuvuv"));
        cells.insert(&mut txn, "deleted", Any::from(false));
        map.insert(&mut txn, "sub", Doc::new());
        updates.push(txn.encode_update_v1());
    }
    {
        let mut txn = doc.transact_mut();
        array.insert_range(&mut txn, 0, vec![Any::from(1_i64), Any::from("u"), deep(3, Shape::Arrays)]);
        let inner = array.push_back(&mut txn, ArrayPrelim::default());
        inner.push_back(&mut txn, Any::from("vv"));
        array.push_back(&mut txn, MapPrelim::default());
        let p = xml.push_back(&mut txn, XmlElementPrelim::empty("paragraph"));
        p.insert_attribute(&mut txn, "class", "uv");
        p.push_back(&mut txn, XmlTextPrelim::new("u text in xml"));
        updates.push(txn.encode_update_v1());
    }
    {
        let mut txn = doc.transact_mut();
        text.remove_range(&mut txn, 10, 4_000);
        map.remove(&mut txn, "rows");
        map.insert(&mut txn, "small", Any::from(6_i64));
        array.remove_range(&mut txn, 0, 2);
        updates.push(txn.encode_update_v1());
    }
    let state = doc.transact().encode_state_as_update_v1(&StateVector::default());
    updates.push(state);

    // A gap in one client's clocks: merging the first and third updates of a second client writes a skip block.
    let other = Doc::with_client_id(7);
    let other_text = other.get_or_insert_text("title");
    let mut steps = Vec::new();
    for word in ["uu", "vv", "ww"] {
        let mut txn = other.transact_mut();
        other_text.push(&mut txn, word);
        steps.push(txn.encode_update_v1());
    }
    let first = be::some!(steps.first(), "the second client's first update")?;
    let third = be::some!(steps.get(2), "the second client's third update")?;
    let merged = yrs::merge_updates_v1([first.as_slice(), third.as_slice()]);
    updates.push(be::ok!(merged, "the first and third updates merge")?);
    updates.extend(steps);

    // The legacy JSON content (yrs reads one string more than its count), binary content, and a shared type of every
    // tag, by hand.
    updates.push(item(2, &[1, 2, b'"', b'"', 4, b'n', b'u', b'l', b'l']));
    updates.push(item(3, &[3, 117, 118, 117]));
    for tag in [0_u8, 1, 2, 4, 5, 6, 9, 15] {
        updates.push(item(7, &[tag]));
    }
    updates.push(item(7, &[3, 1, b'p']));
    Ok(updates)
}

/// Nothing yrs writes is refused, and whatever yrs decodes reads here as within the limit: catches a walk stricter
/// than yrs anywhere (a content kind, a shared type's tag, a skip or GC block, the legacy JSON count, a varint), which
/// would refuse a member's edit and lose it.
#[test]
fn nothing_yrs_writes_is_refused() -> erris::Result<()> {
    let updates = updates_of_every_kind()?;
    be::sure!(updates.len() > 15, "every kind of update was built")?;
    for (number, update) in updates.iter().enumerate() {
        be::sure!(yrs_decodes(update), "yrs decodes update #{number}")?;
        be::eq!(nesting(update), Nesting::Within, "update #{number} is within the limit")?;
    }
    let doc = Doc::new();
    let read_back = {
        let mut txn = doc.transact_mut();
        for update in &updates {
            let decoded = Update::decode_v1(update);
            let decoded = be::ok!(decoded, "an update decodes")?;
            let applied = txn.apply_update(decoded);
            be::ok!(applied, "an update applies")?;
        }
        txn.get_or_insert_text("title").get_string(&txn)
    };
    be::sure!(read_back.contains("uu"), "the updates built a real document")?;
    Ok(())
}

/// Every prefix of every update yrs writes, and every update with one byte changed, is read without a panic and to
/// an end; a prefix read here as unreadable is refused by yrs too. Catches a walk that reads past what yrs reads (it
/// would call unreadable an update yrs takes), indexes past the end, or loops on a count.
#[test]
fn truncated_and_corrupted_bytes_never_panic_and_unreadable_is_what_yrs_refuses() -> erris::Result<()> {
    for update in updates_of_every_kind()?.iter().filter(|update| update.len() <= 4_096) {
        for cut in 0..update.len() {
            let prefix = update.get(..cut).unwrap_or_default();
            let seen = nesting(prefix);
            if seen == Nesting::Unreadable {
                be::sure!(!yrs_decodes(prefix), "a prefix of {cut} bytes read as unreadable is one yrs refuses")?;
            }
            if yrs_decodes(prefix) {
                be::eq!(seen, Nesting::Within, "a prefix yrs decodes is within the limit")?;
            }
        }
        for at in 0..update.len() {
            for byte in [0x00_u8, 0x01, 0x7f, 0x80, 0xff, 116, 117, 118] {
                let mut changed = update.clone();
                if let Some(slot) = changed.get_mut(at) {
                    *slot = byte;
                }
                let _seen = nesting(&changed);
            }
        }
    }
    Ok(())
}

/// Bytes yrs refuses at a read this walk makes too are unreadable here, at that read: a content kind and a
/// shared-type tag yrs does not know, a varint past yrs's limit, a legacy JSON count past `i32::MAX`, and bytes that
/// end mid-value. Catches a walk that reads on where yrs stops, and so could step over a nesting yrs would recurse
/// into after a byte it misread.
#[test]
fn what_yrs_cannot_read_is_unreadable() -> erris::Result<()> {
    let cases: Vec<(&str, Vec<u8>)> = vec![
        ("content kind 0 on an item", item(0, &[0])),
        ("content kind 10 on an item", item(10, &[0])),
        ("content kind 15", item(15, &[0])),
        ("the weak link's tag", item(7, &[7])),
        ("an unknown shared type's tag", item(7, &[12])),
        ("an unknown plain value's tag", item(8, &[1, 100])),
        (
            "an unsigned varint past 70 bits",
            item(8, &[0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 1]),
        ),
        ("a legacy JSON count past i32::MAX", item(2, &[0x80, 0x80, 0x80, 0x80, 0x08, 0])),
        ("a string longer than the bytes", item(4, &[9, b'u'])),
        ("an array that ends early", item(8, &[1, 117, 3, 126])),
    ];
    for (what, update) in cases {
        be::eq!(nesting(&update), Nesting::Unreadable, "{what} is unreadable")?;
        be::sure!(!yrs_decodes(&update), "{what} is refused by yrs too")?;
    }
    Ok(())
}

/// A signed varint of eleven bytes is unreadable and one of ten is read: lib0 writes any `i64` in ten, and yrs reads an
/// eleventh by shifting it 69 bits, a panic in a debug build. Catches the walk taking an eleventh byte (yrs would panic
/// in `check_update`), and a cap one byte short (a legal integer refused).
#[test]
fn a_signed_varint_of_eleven_bytes_is_unreadable_and_one_of_ten_is_read() -> erris::Result<()> {
    let mut eleven = vec![1, 125];
    eleven.extend_from_slice(&[0x80; 10]);
    eleven.push(0);
    be::eq!(nesting(&item(8, &eleven)), Nesting::Unreadable, "eleven bytes of signed varint are unreadable")?;
    let mut ten = vec![1, 125];
    ten.extend_from_slice(&[0x80; 9]);
    ten.push(0x3f);
    let longest = item(8, &ten);
    be::eq!(nesting(&longest), Nesting::Within, "ten bytes of signed varint are read")?;
    be::sure!(yrs_decodes(&longest), "yrs reads ten bytes too")?;
    Ok(())
}

/// A room given an update nesting 100 000 levels (200 KB, under the room's limit) answers `Malformed`, stores
/// nothing, stays open, and the page reopens with what was stored before. Catches `check_update` decoding with yrs
/// before the depth is checked. The room runs on a thread with 1 GiB of stack: were the check gone, yrs would decode
/// the update there without overflowing, and the test would fail on the answer instead of aborting the run.
#[test]
fn a_room_refuses_a_hundred_thousand_levels_and_keeps_what_it_stored() -> erris::Result<()> {
    let ran = std::thread::Builder::new().stack_size(1 << 30).spawn(|| {
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().start_paused(true).build();
        let runtime = be::ok!(runtime, "a runtime starts")?;
        runtime.block_on(room_refuses_deep_update())
    });
    let ran = be::ok!(ran, "the room's thread starts")?.join().ok();
    be::some!(ran, "the room's thread ends")?
}

async fn room_refuses_deep_update() -> erris::Result<()> {
    let journal = Arc::new(TestJournal::new());
    let rooms = Rooms::new(Arc::clone(&journal), Limits::default());
    let page = PageId::generate();
    let a = rooms.join(page, UserId::generate()).await?;

    let writer = Doc::with_client_id(11);
    let typed = writer.get_or_insert_text("t");
    let kept = {
        let mut txn = writer.transact_mut();
        typed.push(&mut txn, "kept");
        txn.encode_update_v1()
    };
    let took = a.edit(kept).await;
    be::sure!(took.is_ok(), "the room takes a clean edit")?;

    let mut body = vec![1];
    body.extend_from_slice(&deep_bytes(100_000));
    let deep = item(8, &body);
    let refused = a.edit(deep).await.err();
    let malformed = matches!(refused, Some(Refusal::Malformed));
    be::sure!(malformed, "an update nested 100 000 levels deep is refused Malformed")?;
    be::eq!(journal.appends(page).len(), 1, "only the clean edit is stored")?;

    let more = {
        let mut txn = writer.transact_mut();
        typed.push(&mut txn, ", more");
        txn.encode_update_v1()
    };
    let took = a.edit(more).await;
    be::sure!(took.is_ok(), "the room stays open and takes the next edit")?;
    drop(a);

    let b = rooms.join(page, UserId::generate()).await?;
    be::eq!(journal.loads(page), 2, "the page reopened from the journal")?;
    let synced = b.sync(&StateVector::default().encode_v1()).await;
    let reply = be::ok!(synced, "the reopened page syncs")?;
    let reader = Doc::new();
    let decoded = Update::decode_v1(&reply.update);
    let decoded = be::ok!(decoded, "the page's state decodes")?;
    let applied = reader.transact_mut().apply_update(decoded);
    be::ok!(applied, "the page's state applies")?;
    let text = reader.get_or_insert_text("t");
    be::eq!(text.get_string(&reader.transact()), "kept, more".to_owned(), "the page holds what was stored")?;
    Ok(())
}

/// How each level of a chain of shared types is built.
#[derive(Clone, Copy, Debug)]
enum Kind {
    Maps,
    Arrays,
    /// A map at odd levels, an array at even ones.
    Mixed,
}

/// A shared type already in the chain, which the next level goes into.
enum Holder {
    Map(MapRef),
    Array(ArrayRef),
}

impl Holder {
    /// Puts a map (or an array, `array`) into this type: under the key `k` of a map, first in an array.
    fn nest(&self, txn: &mut TransactionMut<'_>, array: bool) -> Holder {
        match (self, array) {
            (Holder::Map(map), false) => Holder::Map(map.insert(txn, "k", MapPrelim::default())),
            (Holder::Map(map), true) => Holder::Array(map.insert(txn, "k", ArrayPrelim::default())),
            (Holder::Array(list), false) => Holder::Map(list.insert(txn, 0, MapPrelim::default())),
            (Holder::Array(list), true) => Holder::Array(list.insert(txn, 0, ArrayPrelim::default())),
        }
    }
}

/// Whether level `level` (1 the first under the root) of a chain of `kind` is an array.
fn is_array(kind: Kind, level: usize) -> bool {
    match kind {
        Kind::Maps => false,
        Kind::Arrays => true,
        Kind::Mixed => level % 2 == 0,
    }
}

/// An update yrs writes, in one transaction, for a chain of `levels` shared types of `kind`, each in the one before,
/// the first in the root map `root`.
fn chain_update(levels: usize, kind: Kind) -> Vec<u8> {
    let doc = Doc::with_client_id(1);
    let root = doc.get_or_insert_map("root");
    let mut txn = doc.transact_mut();
    let mut holder = Holder::Map(root);
    for level in 1..=levels {
        holder = holder.nest(&mut txn, is_array(kind, level));
    }
    txn.encode_update_v1()
}

/// A varint as lib0 writes it, onto `bytes`.
fn varint(bytes: &mut Vec<u8>, mut value: u64) {
    while value > 0x7f {
        bytes.push(u8::try_from(value & 0x7f).unwrap_or_default() | 0x80);
        value >>= 7;
    }
    bytes.push(u8::try_from(value).unwrap_or_default());
}

/// How a hand-built item hangs.
#[derive(Clone, Copy)]
enum Hang {
    /// Under the key `k` of the root map `r`.
    Root,
    /// In the sequence of the root text `t`.
    Text,
    /// Under the key `k` of the type at this id (client, clock).
    In(u64, u32),
    /// Beside the item at this id, its left origin.
    Left(u64, u32),
    /// Beside the item at this id, its right origin and no left one.
    Right(u64, u32),
}

/// A hand-built item hanging as `hang`, its content `kind` followed by `body`.
fn hand_item(hang: Hang, kind: u8, body: &[u8]) -> Vec<u8> {
    let mut bytes = Vec::new();
    match hang {
        Hang::Root => bytes.extend_from_slice(&[0b0010_0000 | kind, 1, 1, b'r', 1, b'k']),
        Hang::Text => bytes.extend_from_slice(&[kind, 1, 1, b't']),
        Hang::In(client, clock) => {
            bytes.extend_from_slice(&[0b0010_0000 | kind, 0]);
            varint(&mut bytes, client);
            varint(&mut bytes, u64::from(clock));
            bytes.extend_from_slice(&[1, b'k']);
        }
        Hang::Left(client, clock) | Hang::Right(client, clock) => {
            let flag = if matches!(hang, Hang::Left(..)) { 0b1000_0000 } else { 0b0100_0000 };
            bytes.push(flag | kind);
            varint(&mut bytes, client);
            varint(&mut bytes, u64::from(clock));
        }
    }
    bytes.extend_from_slice(body);
    bytes
}

/// A hand-built map hanging as `hang`.
fn hand_map(hang: Hang) -> Vec<u8> {
    hand_item(hang, 7, &[1])
}

/// The blocks of one client, the first at `clock`.
fn listing(client: u64, clock: u32, blocks: &[Vec<u8>]) -> Vec<u8> {
    let mut bytes = Vec::new();
    varint(&mut bytes, u64::try_from(blocks.len()).unwrap_or_default());
    varint(&mut bytes, client);
    varint(&mut bytes, u64::from(clock));
    for block in blocks {
        bytes.extend_from_slice(block);
    }
    bytes
}

/// An update of `listings`, in this order, and an empty delete set.
fn hand_update(listings: &[Vec<u8>]) -> Vec<u8> {
    let mut bytes = Vec::new();
    varint(&mut bytes, u64::try_from(listings.len()).unwrap_or_default());
    for listing in listings {
        bytes.extend_from_slice(listing);
    }
    bytes.push(0);
    bytes
}

/// `levels` maps by `client` from clock `from`, the first hanging as `first`, each next in the one before.
fn hand_chain(client: u64, from: u32, first: Hang, levels: u32) -> Vec<Vec<u8>> {
    (0..levels)
        .map(|level| {
            match level.checked_sub(1) {
                None => hand_map(first),
                Some(before) => hand_map(Hang::In(client, from.saturating_add(before))),
            }
        })
        .collect()
}

/// Whether yrs takes the update into an empty document whole, nothing left pending.
fn yrs_applies(update: &[u8]) -> bool {
    let doc = Doc::new();
    let decoded = Update::decode_v1(update);
    let std::result::Result::Ok(decoded) = decoded else {
        return false;
    };
    let mut txn = doc.transact_mut();
    let applied = txn.apply_update(decoded);
    applied.is_ok() && !txn.has_missing_updates()
}

/// 64 shared types in one another in one update are taken and 65 refused, for maps, for arrays and for both mixed,
/// as yrs writes them. Catches the shared types not counted, the limit off by one either way, and a level counted
/// per kind of type.
#[test]
fn shared_types_nest_sixty_four_levels_in_one_update_and_no_more() -> erris::Result<()> {
    for kind in [Kind::Maps, Kind::Arrays, Kind::Mixed] {
        let within = chain_update(SHARED_MAX, kind);
        let past = chain_update(SHARED_MAX + 1, kind);
        be::sure!(yrs_applies(&within) && yrs_applies(&past), "yrs takes both chains of {kind:?}")?;
        be::eq!(nesting(&within), Nesting::Within, "64 levels of {kind:?} are taken")?;
        be::eq!(nesting(&past), Nesting::TooDeep, "65 levels of {kind:?} are refused")?;
        be::sure!(holds_shared_type(&within), "a chain holds a shared type")?;
    }
    Ok(())
}

/// A chain whose deeper half is listed first, by another client, so that children come before their parents in the
/// bytes: 64 levels taken, 65 refused. Catches a count that follows the order of the bytes, or reads a parent not yet
/// seen as outside the update.
#[test]
fn children_listed_before_their_parents_are_counted() -> erris::Result<()> {
    for levels in [64_u32, 65] {
        let upper = hand_chain(2, 0, Hang::Root, 32);
        let lower = hand_chain(1, 0, Hang::In(2, 31), levels - 32);
        let update = hand_update(&[listing(1, 0, &lower), listing(2, 0, &upper)]);
        be::sure!(yrs_applies(&update), "yrs takes the chain of {levels}")?;
        let expected = if levels == 64 { Nesting::Within } else { Nesting::TooDeep };
        be::eq!(nesting(&update), expected, "a chain of {levels} listed children first")?;
    }
    Ok(())
}

/// A level placed by its left origin alone, and one placed by its right origin alone, stands where that origin stands:
/// a chain of 65 through either is refused, of 64 taken. Catches an item with an origin read as outside the update
/// (the chain would count from it again), and the right origin ignored.
#[test]
fn an_item_stands_where_its_origin_stands() -> erris::Result<()> {
    for levels in [64_u32, 65] {
        for left in [true, false] {
            // Levels 1–10 by parent (clocks 0–9), a plain value under the key of level 10 (clock 10), level 11 beside
            // it by an origin (clock 11), then the rest by parent from it.
            let mut blocks = hand_chain(1, 0, Hang::Root, 10);
            blocks.push(hand_item(Hang::In(1, 9), 8, &[1, 126]));
            blocks.push(hand_map(if left { Hang::Left(1, 10) } else { Hang::Right(1, 10) }));
            blocks.extend(hand_chain(1, 12, Hang::In(1, 11), levels - 11));
            let update = hand_update(&[listing(1, 0, &blocks)]);
            be::sure!(yrs_decodes(&update), "yrs decodes the chain")?;
            let expected = if levels == 64 { Nesting::Within } else { Nesting::TooDeep };
            be::eq!(
                nesting(&update),
                expected,
                "{levels} levels through a {} origin",
                if left { "left" } else { "right" }
            )?;
        }
    }
    Ok(())
}

/// A text of 100 000 one-character items, each beside the one before, a map embedded after the last and 63 maps in it:
/// 64 levels, taken. Catches a depth counted over items or origins instead of shared types, and a count that recurses
/// along the origins.
#[test]
fn a_long_text_chained_by_origins_is_one_level() -> erris::Result<()> {
    let mut blocks: Vec<Vec<u8>> = Vec::with_capacity(100_064);
    blocks.push(hand_item(Hang::Text, 4, &[1, b'a']));
    for clock in 0..99_999_u32 {
        blocks.push(hand_item(Hang::Left(1, clock), 4, &[1, b'a']));
    }
    blocks.push(hand_map(Hang::Left(1, 99_999)));
    blocks.extend(hand_chain(1, 100_001, Hang::In(1, 100_000), 63));
    let update = hand_update(&[listing(1, 0, &blocks)]);
    be::sure!(yrs_decodes(&update), "yrs decodes the text")?;
    be::eq!(nesting(&update), Nesting::Within, "the text and its 64 maps are taken")?;
    Ok(())
}

/// A string of two-, three- and four-byte characters (`é€😀`: 9 bytes, 3 characters, 4 UTF-16 units) covers four ids,
/// so the 65 maps after it are found where their references say: refused. Catches a string's length counted in bytes
/// or in characters (every reference would land beside the maps, and the chain read shallow).
#[test]
fn a_string_covers_as_many_ids_as_its_utf16_units() -> erris::Result<()> {
    let string = "é€😀";
    let mut body = vec![u8::try_from(string.len()).unwrap_or_default()];
    body.extend_from_slice(string.as_bytes());
    let mut blocks = vec![hand_item(Hang::Text, 4, &body)];
    blocks.extend(hand_chain(1, 4, Hang::Root, 65));
    let update = hand_update(&[listing(1, 0, &blocks)]);
    be::sure!(yrs_applies(&update), "yrs takes the string and the chain")?;
    be::eq!(nesting(&update), Nesting::TooDeep, "the chain after the string is counted whole")?;
    Ok(())
}

/// A chain of 64 under a parent the update does not hold is taken, and of 65 refused: the parent counts as level 0.
/// Catches a parent outside the update counted as a level, or a chain under it not counted at all.
#[test]
fn a_parent_outside_the_update_counts_as_level_zero() -> erris::Result<()> {
    let within = hand_update(&[listing(1, 0, &hand_chain(1, 0, Hang::In(9, 0), 64))]);
    let past = hand_update(&[listing(1, 0, &hand_chain(1, 0, Hang::In(9, 0), 65))]);
    be::sure!(yrs_decodes(&within) && yrs_decodes(&past), "yrs decodes both")?;
    be::eq!(nesting(&within), Nesting::Within, "64 under an outside parent are taken")?;
    be::eq!(nesting(&past), Nesting::TooDeep, "65 under an outside parent are refused")?;
    Ok(())
}

/// One client listed twice: a chain split across the two listings is counted whole, and an id two items answer (an
/// overlap) answers with the deeper. Catches a second listing replacing the first, and the shallower of two items
/// taken for an id.
#[test]
fn a_client_listed_twice_is_counted_whole_and_the_deeper_answers() -> erris::Result<()> {
    let first = hand_chain(1, 0, Hang::Root, 32);
    let second = hand_chain(1, 32, Hang::In(1, 31), 33);
    let split = hand_update(&[listing(1, 0, &first), listing(1, 32, &second)]);
    be::sure!(yrs_decodes(&split), "yrs decodes the split chain")?;
    be::eq!(nesting(&split), Nesting::TooDeep, "65 levels over two listings are refused")?;

    // Clock 63 is a map at level 64 in the first listing and a map in the root in the second; a map in it is at 65.
    let deep = hand_chain(1, 0, Hang::Root, 64);
    let shallow = vec![hand_map(Hang::Root)];
    let child = vec![hand_map(Hang::In(1, 63))];
    let overlap = hand_update(&[listing(1, 0, &deep), listing(1, 63, &shallow), listing(2, 0, &child)]);
    be::sure!(yrs_decodes(&overlap), "yrs decodes the overlap")?;
    be::eq!(nesting(&overlap), Nesting::TooDeep, "the deeper of the two items answers")?;
    let reversed = hand_update(&[listing(1, 63, &shallow), listing(1, 0, &deep), listing(2, 0, &child)]);
    be::eq!(nesting(&reversed), Nesting::TooDeep, "whichever is listed first")?;
    Ok(())
}

/// Parents in a cycle, and an item beside itself, are unreadable, at once. Catches a count that loops on a cycle or
/// overflows the stack on it, or takes it.
#[test]
fn a_cycle_of_parents_or_origins_is_unreadable() -> erris::Result<()> {
    let parents = hand_update(&[listing(1, 0, &[hand_map(Hang::In(1, 1)), hand_map(Hang::In(1, 0))])]);
    be::eq!(nesting(&parents), Nesting::Unreadable, "two maps each in the other")?;
    let beside_itself = hand_update(&[listing(1, 0, &[hand_map(Hang::Left(1, 0))])]);
    be::eq!(nesting(&beside_itself), Nesting::Unreadable, "a map beside itself")?;
    let across =
        hand_update(&[listing(1, 0, &[hand_map(Hang::In(2, 0))]), listing(2, 0, &[hand_map(Hang::Right(1, 0))])]);
    be::eq!(nesting(&across), Nesting::Unreadable, "a cycle across two clients")?;
    Ok(())
}

/// A keystroke holds no shared type, a new block does, and bytes that cannot be read count as holding one. Catches
/// the room walking its document for every edit, or for none.
#[test]
fn whether_an_update_holds_a_shared_type() -> erris::Result<()> {
    let doc = Doc::with_client_id(1);
    let text = doc.get_or_insert_text("title");
    let blocks = doc.get_or_insert_map("blocks");
    let keystroke = {
        let mut txn = doc.transact_mut();
        text.push(&mut txn, "a");
        txn.encode_update_v1()
    };
    let block = {
        let mut txn = doc.transact_mut();
        blocks.insert(&mut txn, "b1", MapPrelim::default());
        txn.encode_update_v1()
    };
    be::sure!(!holds_shared_type(&keystroke), "a keystroke holds none")?;
    be::sure!(holds_shared_type(&block), "a new block holds one")?;
    be::sure!(holds_shared_type(&[1, 1]), "unreadable bytes count as holding one")?;
    Ok(())
}

/// Where a room's chain of shared types grows, a level an edit.
#[derive(Clone, Copy, Debug)]
enum Grown {
    Maps,
    Arrays,
    /// A map embedded in a text, and maps in it.
    Embedded,
    /// Maps under a root no code of the server names.
    Unnamed,
}

/// A writer's edit putting the next level of the chain into `holder` (the root when `None`), and that level.
fn grow(writer: &Doc, grown: Grown, holder: Option<&Holder>) -> (Vec<u8>, Holder) {
    let root_text = writer.get_or_insert_text("body");
    let root_map = writer.get_or_insert_map(if matches!(grown, Grown::Unnamed) { "elsewhere" } else { "blocks" });
    let root_array = writer.get_or_insert_array("list");
    let mut txn = writer.transact_mut();
    let next = match (holder, grown) {
        (Some(holder), Grown::Arrays) => holder.nest(&mut txn, true),
        (Some(holder), _) => holder.nest(&mut txn, false),
        (None, Grown::Arrays) => Holder::Array(root_array.insert(&mut txn, 0, ArrayPrelim::default())),
        (None, Grown::Embedded) => {
            root_text.push(&mut txn, "before");
            Holder::Map(root_text.insert_embed(&mut txn, 3, MapPrelim::default()))
        }
        (None, Grown::Maps | Grown::Unnamed) => Holder::Map(root_map.insert(&mut txn, "k", MapPrelim::default())),
    };
    (txn.encode_update_v1(), next)
}

/// A chain grown a level an edit is taken to 64; the 65th edit is refused `Malformed`, closes the room, is journalled
/// nowhere, and the page opens again with the 64 levels; plain typing on that page is still taken. Under maps, arrays,
/// a text's embed and a root the server never names. Catches the room not walking its document after the apply, a walk
/// that misses a kind of type or a root, the limit off by one, and a refused edit stored.
#[tokio::test(start_paused = true)]
async fn a_room_takes_a_chain_to_sixty_four_levels_and_refuses_the_next() -> erris::Result<()> {
    for grown in [Grown::Maps, Grown::Arrays, Grown::Embedded, Grown::Unnamed] {
        let journal = Arc::new(TestJournal::new());
        let rooms = Rooms::new(Arc::clone(&journal), Limits::default());
        let page = PageId::generate();
        let a = rooms.join(page, UserId::generate()).await?;
        let writer = Doc::with_client_id(21);
        let mut holder: Option<Holder> = None;
        for level in 1..=SHARED_MAX {
            let (edit, next) = grow(&writer, grown, holder.as_ref());
            let took = a.edit(edit).await;
            be::sure!(took.is_ok(), "level {level} of {grown:?} is taken")?;
            holder = Some(next);
        }
        let stood = writer.transact().state_vector();
        let (edit, _) = grow(&writer, grown, holder.as_ref());
        let refused = a.edit(edit).await.err();
        be::sure!(matches!(refused, Some(Refusal::Malformed)), "level 65 of {grown:?} is refused Malformed")?;
        be::eq!(journal.appends(page).len(), SHARED_MAX, "the refused level of {grown:?} is journalled nowhere")?;
        let closed = a.edit(Vec::new()).await.err();
        be::sure!(matches!(closed, Some(Refusal::Closed)), "the refusal closed the room")?;
        drop(a);

        let b = rooms.join(page, UserId::generate()).await?;
        let synced = b.sync(&StateVector::default().encode_v1()).await;
        let reply = be::ok!(synced, "the reopened page of {grown:?} syncs")?;
        be::eq!(reply.state, stood.encode_v1(), "the page of {grown:?} opens with its 64 levels")?;

        let typist = Doc::with_client_id(22);
        let title = typist.get_or_insert_text("title");
        let typed = {
            let mut txn = typist.transact_mut();
            title.push(&mut txn, "typing");
            txn.encode_update_v1()
        };
        let took = b.edit(typed).await;
        be::sure!(took.is_ok(), "plain typing on the page of {grown:?} is taken")?;
    }
    Ok(())
}

/// The walk of a document reads 64 levels as within and 65 as too deep, whatever the kind of the types. Catches the
/// live walk's limit off by one.
#[test]
fn the_live_walk_reads_sixty_four_levels_as_within() -> erris::Result<()> {
    for kind in [Kind::Maps, Kind::Arrays, Kind::Mixed] {
        for (levels, deep) in [(SHARED_MAX, false), (SHARED_MAX + 1, true)] {
            let doc = Doc::new();
            let decoded = Update::decode_v1(&chain_update(levels, kind));
            let decoded = be::ok!(decoded, "the chain decodes")?;
            let mut txn = doc.transact_mut();
            let applied = txn.apply_update(decoded);
            be::ok!(applied, "the chain applies")?;
            be::eq!(live::too_deep(&txn), deep, "{levels} levels of {kind:?} in a document")?;
        }
    }
    Ok(())
}
