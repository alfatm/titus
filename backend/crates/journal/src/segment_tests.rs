//! The segment format's own tests: what the encoder and decoder promise each other, with no database and
//! no store in between. Every refusal the sealing can rely on must be seen here, because a decoder that
//! accepts damage turns a silent store defect into a history that lies.

use crate::pg::Error;
use crate::segment::{self, Record};
use erris::be;
use erris::prelude::*;
use model::id::PageId;
use uuid::Uuid;

/// The object key the refusal messages name.
const KEY: &str = "pages/00000000000000000000-00000000000000000000.seg";

/// One record with its own author and payload.
fn record(seq: i64, payload: &[u8]) -> Record {
    Record { seq, author: Uuid::new_v4(), at_us: 1_700_000_000_123_456, payload: payload.to_vec() }
}

/// Encodes `records` and hands back the object.
fn sealed(records: &[Record]) -> erris::Result<Vec<u8>> {
    be::ok!(segment::encode(records), "encoding the test run")
}

/// Decodes expecting the run `first_seq..=last_seq` of one page.
fn opened(bytes: &[u8], first_seq: i64, last_seq: i64) -> erris::Result<Vec<Record>> {
    segment::decode(bytes, PageId::generate(), KEY, first_seq, last_seq)
}

/// The bytes of a well-formed object holding two edits, for bending in one way each test names.
fn a_sound_object() -> erris::Result<Vec<u8>> {
    sealed(&[record(1, b"first update"), record(2, b"second update")])
}

/// The decoder must refuse these bytes as the named run, and name the object while doing it.
fn refused(bytes: &[u8], first_seq: i64, last_seq: i64, why: &str) -> erris::Result<()> {
    let broken = be::err!(opened(bytes, first_seq, last_seq), "the decoder refuses {why}")?;
    be::sure!(
        matches!(broken.unwrap_ref::<Error>(), Some(Error::SegmentCorrupt { object_key, .. })
            if object_key == KEY),
        "…and names the object it could not read, got {broken:?}"
    )?;
    Ok(())
}

#[test]
fn a_sealed_run_round_trips_field_for_field() -> erris::Result<()> {
    let records = vec![
        record(1, b"first update"),
        record(2, &[]), // an empty update — a header-only Yjs update, for instance
        Record { seq: 3, author: Uuid::new_v4(), at_us: -86_400_000_000, payload: vec![0u8; 40] },
        record(4, &[0xFF; 9]),
    ];
    let object = sealed(&records)?;
    let back = be::ok!(opened(&object, 1, 4), "decoding what was sealed")?;
    be::eq!(&back, &records, "every field comes back as it went in")?;
    Ok(())
}

#[test]
fn a_run_sealed_from_another_number_round_trips_too() -> erris::Result<()> {
    // Seals carry runs that start past 1; the format must know no other first number.
    let records = vec![record(11, b"eleven"), record(12, b"twelve")];
    let object = sealed(&records)?;
    let back = be::ok!(opened(&object, 11, 12), "decoding the run 11..=12")?;
    be::eq!(&back, &records)?;
    Ok(())
}

#[test]
fn a_bad_magic_is_refused() -> erris::Result<()> {
    let mut bytes = a_sound_object()?;
    let first = be::some!(bytes.first_mut(), "the object has a header")?;
    *first ^= 0xFF;
    refused(&bytes, 1, 2, "an object that is no segment at all")
}

#[test]
fn an_unknown_version_is_refused() -> erris::Result<()> {
    let mut bytes = a_sound_object()?;
    // The format version is the only version there is: anything else came from elsewhere or from damage.
    let version = be::some!(bytes.get_mut(4), "the object has a version byte")?;
    *version = 2;
    refused(&bytes, 1, 2, "an object of a version nothing here wrote")
}

#[test]
fn a_record_cut_in_the_middle_is_refused() -> erris::Result<()> {
    let object = a_sound_object()?;
    // One byte short of a whole second record: no padding could stand in for the missing byte.
    let cut_len = object.len().saturating_sub(1);
    let cut = be::some!(object.get(..cut_len), "the object is longer than one byte")?;
    refused(cut, 1, 2, "an object cut off inside its last record")
}

#[test]
fn a_header_cut_in_the_middle_is_refused() -> erris::Result<()> {
    let object = a_sound_object()?;
    let cut = be::some!(object.get(..3), "the object is longer than three bytes")?;
    refused(cut, 1, 2, "an object cut off inside its header")
}

#[test]
fn bytes_left_after_the_records_are_refused() -> erris::Result<()> {
    let mut bytes = a_sound_object()?;
    bytes.extend_from_slice(b"junk");
    refused(&bytes, 1, 2, "an object with bytes past its last record")
}

#[test]
fn records_out_of_order_are_refused() -> erris::Result<()> {
    // Written 2 before 1: the run says 1..=2, and history does not run backwards.
    let object = sealed(&[record(2, b"second"), record(1, b"first")])?;
    refused(&object, 1, 2, "an object whose records are out of order")
}

#[test]
fn a_record_outside_the_named_range_is_refused() -> erris::Result<()> {
    // The index names 1..=2; the object's first record numbers itself 7.
    let object = sealed(&[record(7, b"seven"), record(2, b"second")])?;
    refused(&object, 1, 2, "an object with a number the index does not name")
}

#[test]
fn fewer_records_than_the_named_range_are_refused() -> erris::Result<()> {
    // The index names 1..=3, the object holds one edit: accepting it would hide a hole.
    let object = sealed(&[record(1, b"only")])?;
    refused(&object, 1, 3, "an object that stopped short of its run")
}
