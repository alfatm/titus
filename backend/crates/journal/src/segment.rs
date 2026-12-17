//! The format of one sealed segment object, version 1.
//!
//! ```text
//! TSEG                      magic, 4 bytes
//! 01                        version
//! then per edit, oldest first:
//!   seq                     u64, big-endian
//!   author                  16 bytes, the UUID's own bytes
//!   at                      i64, big-endian, microseconds since the Unix epoch
//!   len                     u32, big-endian, payload length
//!   payload                 len bytes of the Yjs update
//! ```
//!
//! The whole object — header and records — is what the index's `bytes` counts and its `checksum` names
//! (hex BLAKE3), so any difference between what was sealed and what is read back shows in one of them.
//!
//! Version 1 is the only version Titus has ever written: [`decode`] refuses anything else rather than guess
//! at a format nothing here produced ("simple before complete": no compatibility code before the first
//! install). A reader for a later version arrives with the writer that makes it, in the same build.

use crate::pg::Error;
use erris::prelude::*;
use model::id::PageId;
use uuid::Uuid;

/// The magic every segment object starts with.
const MAGIC: &[u8] = b"TSEG";
/// The only format version.
const VERSION: u8 = 1;

/// One edit as the segment format holds it: what [`crate::PgJournal::seal`] reads out of `edits` and what
/// [`decode`] reads back.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Record {
    /// The edit's place in its page's history, 1-based.
    pub seq: i64,
    /// Who made the edit.
    pub author: Uuid,
    /// When it was stored, as microseconds since the Unix epoch.
    pub at_us: i64,
    /// The Yjs update itself.
    pub payload: Vec<u8>,
}

/// Encodes one sealed run in the format documented at the head of this module.
pub(crate) fn encode(records: &[Record]) -> erris::Result<Vec<u8>> {
    let mut object = Vec::new();
    object.extend_from_slice(MAGIC);
    object.push(VERSION);
    for record in records {
        let seq = u64::try_from(record.seq).wrap_report(format_args!("encoding the edit at seq {}", record.seq))?;
        object.extend_from_slice(&seq.to_be_bytes());
        object.extend_from_slice(record.author.as_bytes());
        object.extend_from_slice(&record.at_us.to_be_bytes());
        let len = u32::try_from(record.payload.len())
            .wrap_report(format_args!("encoding the payload of the edit at seq {}", record.seq))?;
        object.extend_from_slice(&len.to_be_bytes());
        object.extend_from_slice(&record.payload);
    }
    Ok(object)
}

/// Decodes an object whose index row claims the page's edits `first_seq..=last_seq`, refusing anything the
/// sealing could not have written: another magic or version, a cut-off record, bytes left over after the
/// records, and any run of numbers that is not `first_seq..=last_seq` in order, one record per number.
///
/// Every refusal is [`Error::SegmentCorrupt`] naming the object: no kind of damage may be skipped, so a
/// caller is never handed a partial history.
pub(crate) fn decode(
    bytes: &[u8],
    page: PageId,
    object_key: &str,
    first_seq: i64,
    last_seq: i64,
) -> erris::Result<Vec<Record>> {
    let mut reader = Reader::new(bytes);
    let magic = reader.take(MAGIC.len());
    let known_magic = magic == Some(MAGIC);
    if !known_magic {
        return Err(corrupt(page, object_key, "it does not start with the segment magic"));
    }
    let version = reader.take(1);
    let known_version = version == Some(&[VERSION][..]);
    if !known_version {
        return Err(corrupt(page, object_key, "its version byte is not 1"));
    }

    let mut records = Vec::new();
    let total = bytes.len();
    let mut expected = first_seq;
    while reader.taken < total {
        // The draining loop: every round consumes exactly one record, and a short read is damage.
        let raw = need(reader.take(8), page, object_key, "its last record is cut off")?;
        let raw = need(eight_bytes(raw), page, object_key, "its last record is cut off")?;
        let seq = need(
            i64::try_from(u64::from_be_bytes(raw)).ok(),
            page,
            object_key,
            "a record carries a number no sequence is",
        )?;
        // The record must carry the number the run expects, and the numbers must not run away from `i64`.
        let after = match expected.checked_add(1) {
            Some(after) if seq == expected => after,
            _ => return Err(corrupt(page, object_key, "its records do not run first_seq..=last_seq in order")),
        };
        expected = after;
        let author = need(reader.take(16), page, object_key, "its last record has no author")?;
        let author = Uuid::from_bytes(*author_bytes(author, page, object_key)?);
        // `at` is any i64 — including a pre-epoch timestamp — read straight, never through `u64`.
        let raw = need(reader.take(8), page, object_key, "its last record is cut off")?;
        let raw = need(eight_bytes(raw), page, object_key, "its last record is cut off")?;
        let at_us = i64::from_be_bytes(raw);
        let raw = need(reader.take(4), page, object_key, "its last record is cut off")?;
        let len = u32::from_be_bytes(*four_bytes(raw, page, object_key)?);
        let len = usize::try_from(len).unwrap_or(usize::MAX);
        let payload = need(reader.take(len), page, object_key, "its last record's payload is cut off")?.to_vec();
        records.push(Record { seq, author, at_us, payload });
    }

    // And the records must have run to the end of the claimed range: an object holding fewer edits than its
    // index names would leave the history with a hole nobody sealed.
    let covers = last_seq.checked_add(1).is_some_and(|after_last| expected == after_last);
    let whole = covers && last_seq >= first_seq;
    if !whole {
        return Err(corrupt(page, object_key, "it does not hold every edit of the run its index names"));
    }
    Ok(records)
}

/// The taken bytes as a fixed array — `None` only when fewer than eight were taken, which [`Reader`]
/// already refuses; the shape keeps the caller honest about the length it asked for.
fn eight_bytes(raw: &[u8]) -> Option<[u8; 8]> {
    <[u8; 8]>::try_from(raw).ok()
}

/// The value, or the named damage: every refusal a caller can match on is built by [`corrupt`], so the
/// typed defect is the report's own error and never a message a caller would have to parse.
fn need<T>(value: Option<T>, page: PageId, object_key: &str, why: &str) -> erris::Result<T> {
    match value {
        Some(value) => Ok(value),
        None => Err(corrupt(page, object_key, why)),
    }
}

/// A taken slice as 16 bytes.
fn author_bytes<'a>(raw: &'a [u8], page: PageId, object_key: &str) -> erris::Result<&'a [u8; 16]> {
    need(raw.try_into().ok(), page, object_key, "its last record has an author of the wrong length")
}

/// A taken slice as 4 bytes.
fn four_bytes<'a>(raw: &'a [u8], page: PageId, object_key: &str) -> erris::Result<&'a [u8; 4]> {
    need(raw.try_into().ok(), page, object_key, "its last record is cut off")
}

/// The report naming the object and what is wrong with it: the typed [`Error::SegmentCorrupt`] underneath,
/// the saying message on top.
fn corrupt(page: PageId, object_key: &str, why: &str) -> erris::Report {
    let typed: erris::Report = Error::SegmentCorrupt { page, object_key: object_key.to_owned() }.into();
    typed.with_message(corrupt_message(page, object_key, why))
}

/// The message naming the object and the defect.
fn corrupt_message(page: PageId, object_key: &str, why: &str) -> String {
    format!("the segment object `{object_key}` of page {page} is not what was sealed: {why}")
}

/// A cursor over the object's bytes: [`Reader::take`] yields the next `n` bytes or nothing at all, so a
/// truncated object reads as a refusal — never past its end, and never with an index.
struct Reader<'a> {
    bytes: &'a [u8],
    taken: usize,
}

impl<'a> Reader<'a> {
    fn new(bytes: &'a [u8]) -> Self {
        Self { bytes, taken: 0 }
    }

    /// The next `n` bytes, or `None` when fewer than `n` remain — consuming nothing in that case.
    fn take(&mut self, n: usize) -> Option<&'a [u8]> {
        let end = self.taken.checked_add(n)?;
        let slice = self.bytes.get(self.taken..end)?;
        self.taken = end;
        Some(slice)
    }
}
