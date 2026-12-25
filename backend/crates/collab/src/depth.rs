//! How deep the plain values of an update nest, read before yrs decodes it.
//!
//! yrs decodes a plain value (an array or a map of plain values) by recursing once a level, with no limit: one update
//! of a few KB, every level an array of one, overflows the decoding thread's stack and aborts the whole server, for
//! everybody, before anything is stored. Nothing Titus writes nests plain values more than a few levels, so an update
//! nesting one deeper than [`NESTING_MAX`] is refused before yrs sees it, as an update yrs cannot decode is.
//!
//! The reader here walks the update's v1 bytes block by block, in the order and with the reads yrs's decoder makes,
//! with an explicit stack instead of recursion, and keeps nothing a length in the bytes merely claims. Where it cannot
//! read on (the bytes end, a varint runs past yrs's limit, a tag yrs does not know), yrs fails at that same read: such
//! bytes are refused as [`Nesting::Unreadable`] and no edit yrs would take is lost. It is never stricter than yrs: it
//! does not check UTF-8, an empty skip or GC, or the delete set, which hold no plain value; yrs refuses those itself.
//!
//! | Content | Read as |
//! |---|---|
//! | a plain value (`ContentAny`), a subdocument's options | counted, level by level |
//! | an embed's and a format's JSON text | skipped: yrs's JSON reader (serde_json) refuses past its own 128 levels |
//! | strings, binary, the legacy JSON strings, a deletion, a shared type | skipped |
//!
//! Shared types nested in shared types (a map in a map) are not counted here: their nesting runs through parent ids
//! across updates and the document, which these bytes alone cannot tell.

/// The deepest nesting of plain values an update may hold: an array or a map is one level, so a value inside 64 of them
/// is taken and one inside 65 is refused.
pub(crate) const NESTING_MAX: usize = 64;

/// What [`nesting`] found in an update's bytes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Nesting {
    /// Every plain value nests at most [`NESTING_MAX`] levels deep.
    Within,
    /// A plain value nests deeper than [`NESTING_MAX`].
    TooDeep,
    /// The bytes stop being an update at a read where yrs's decoder stops too.
    Unreadable,
}

/// Whether the update must be refused before yrs decodes it: a plain value nests too deep, or the bytes are no update.
pub(crate) fn too_deep(update: &[u8]) -> bool {
    nesting(update) != Nesting::Within
}

/// How deep the plain values of the update (Yjs v1) nest.
pub(crate) fn nesting(update: &[u8]) -> Nesting {
    let mut walk = Walk { rest: update, open: Vec::with_capacity(NESTING_MAX) };
    let walked = walk.update();
    match walked {
        Ok(()) => Nesting::Within,
        Err(Stop::TooDeep) => Nesting::TooDeep,
        Err(Stop::Unreadable) => Nesting::Unreadable,
    }
}

/// Why a walk stopped before the end of the blocks.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Stop {
    TooDeep,
    Unreadable,
}

// A block's first byte, as yrs 0.28 reads it (`block.rs`): a GC or a skip by the whole byte, else an item whose low
// four bits name its content and whose high three say which ids and keys precede it.
const BLOCK_GC: u8 = 0;
const BLOCK_SKIP: u8 = 10;
const HAS_ORIGIN: u8 = 0b1000_0000;
const HAS_RIGHT_ORIGIN: u8 = 0b0100_0000;
const HAS_PARENT_SUB: u8 = 0b0010_0000;
const CONTENT_DELETED: u8 = 1;
const CONTENT_JSON: u8 = 2;
const CONTENT_BINARY: u8 = 3;
const CONTENT_STRING: u8 = 4;
const CONTENT_EMBED: u8 = 5;
const CONTENT_FORMAT: u8 = 6;
const CONTENT_TYPE: u8 = 7;
const CONTENT_ANY: u8 = 8;
const CONTENT_DOC: u8 = 9;

// A shared type's tag; only an XML element carries anything after it (its name). The weak link (7) needs a yrs feature
// Titus does not build, and without it yrs refuses the tag.
const TYPE_ARRAY: u8 = 0;
const TYPE_MAP: u8 = 1;
const TYPE_TEXT: u8 = 2;
const TYPE_XML_ELEMENT: u8 = 3;
const TYPE_XML_FRAGMENT: u8 = 4;
const TYPE_XML_HOOK: u8 = 5;
const TYPE_XML_TEXT: u8 = 6;
const TYPE_DOC: u8 = 9;
const TYPE_UNDEFINED: u8 = 15;

// A plain value's tag, as lib0 writes it (`any.rs`).
const ANY_UNDEFINED: u8 = 127;
const ANY_NULL: u8 = 126;
const ANY_INT: u8 = 125;
const ANY_FLOAT32: u8 = 124;
const ANY_FLOAT64: u8 = 123;
const ANY_BIGINT: u8 = 122;
const ANY_FALSE: u8 = 121;
const ANY_TRUE: u8 = 120;
const ANY_STRING: u8 = 119;
const ANY_MAP: u8 = 118;
const ANY_ARRAY: u8 = 117;
const ANY_BUFFER: u8 = 116;

/// The longest run of varint bits yrs reads before it refuses the varint (`encoding/varint.rs`).
const VARINT_BITS: u32 = 70;

/// An array or a map of plain values still being read: whether it is a map, and how many entries it has left.
#[derive(Debug, Clone, Copy)]
struct Open {
    map: bool,
    left: u64,
}

/// The bytes not read yet, and the plain values open around the next one, innermost last; never more than
/// [`NESTING_MAX`] of them.
struct Walk<'a> {
    rest: &'a [u8],
    open: Vec<Open>,
}

impl Walk<'_> {
    /// The blocks, client by client, as `Update::decode` reads them. The delete set after them holds no plain value.
    fn update(&mut self) -> Result<(), Stop> {
        let clients = self.var_u32()?;
        for _ in 0..clients {
            let blocks = self.var_u32()?;
            let _client = self.var_u64()?;
            let _clock = self.var_u32()?;
            for _ in 0..blocks {
                self.block()?;
            }
        }
        Ok(())
    }

    /// One block, as `Update::decode_block` reads it.
    fn block(&mut self) -> Result<(), Stop> {
        let info = self.byte()?;
        if info == BLOCK_GC || info == BLOCK_SKIP {
            let _len = self.var_u32()?;
            return Ok(());
        }
        if info & HAS_ORIGIN != 0 {
            self.id()?;
        }
        if info & HAS_RIGHT_ORIGIN != 0 {
            self.id()?;
        }
        if info & (HAS_ORIGIN | HAS_RIGHT_ORIGIN) == 0 {
            let named = self.var_u32()?;
            if named == 1 {
                self.buf()?;
            } else {
                self.id()?;
            }
            if info & HAS_PARENT_SUB != 0 {
                self.buf()?;
            }
        }
        self.content(info & 0b1111)
    }

    /// An item's content, as `ItemContent::decode` reads it.
    fn content(&mut self, kind: u8) -> Result<(), Stop> {
        match kind {
            CONTENT_DELETED => {
                let _len = self.var_u32()?;
            }
            CONTENT_JSON => {
                // yrs reads one string more than the count, and refuses a count past `i32::MAX` (it reserves room
                // for that many strings, sign-extended, and the reservation fails).
                let claimed = self.var_u32()?;
                let Ok(last) = i32::try_from(claimed) else {
                    return Err(Stop::Unreadable);
                };
                for _ in 0..=last {
                    self.buf()?;
                }
            }
            CONTENT_BINARY | CONTENT_STRING | CONTENT_EMBED => self.buf()?,
            CONTENT_FORMAT => {
                self.buf()?;
                self.buf()?;
            }
            CONTENT_TYPE => {
                let tag = self.byte()?;
                match tag {
                    TYPE_XML_ELEMENT => self.buf()?,
                    TYPE_ARRAY | TYPE_MAP | TYPE_TEXT | TYPE_XML_FRAGMENT | TYPE_XML_HOOK | TYPE_XML_TEXT
                    | TYPE_DOC | TYPE_UNDEFINED => {}
                    _ => return Err(Stop::Unreadable),
                }
            }
            CONTENT_ANY => {
                let values = self.var_u32()?;
                for _ in 0..values {
                    self.any()?;
                }
            }
            CONTENT_DOC => {
                // The guid, then the options: one plain value.
                self.buf()?;
                self.any()?;
            }
            _ => return Err(Stop::Unreadable),
        }
        Ok(())
    }

    /// One plain value, as `Any::decode` reads it, without recursion: every array or map read pushes its count of
    /// entries, and each entry is read when its container is the innermost still holding one.
    fn any(&mut self) -> Result<(), Stop> {
        self.open.clear();
        self.scalar_or_open()?;
        while let Some(innermost) = self.open.pop() {
            if innermost.left == 0 {
                continue;
            }
            self.open.push(Open { map: innermost.map, left: innermost.left.saturating_sub(1) });
            if innermost.map {
                // The entry's key.
                self.buf()?;
            }
            self.scalar_or_open()?;
        }
        Ok(())
    }

    /// A plain value's tag and what follows it, up to the entries of an array or a map, which it opens one level
    /// deeper than those open now.
    fn scalar_or_open(&mut self) -> Result<(), Stop> {
        let tag = self.byte()?;
        match tag {
            ANY_UNDEFINED | ANY_NULL | ANY_FALSE | ANY_TRUE => {}
            ANY_INT => self.var_i64()?,
            ANY_FLOAT32 => self.skip(4)?,
            ANY_FLOAT64 | ANY_BIGINT => self.skip(8)?,
            ANY_STRING | ANY_BUFFER => self.buf()?,
            ANY_MAP | ANY_ARRAY => {
                let left = self.var_u64()?;
                if self.open.len() >= NESTING_MAX {
                    return Err(Stop::TooDeep);
                }
                self.open.push(Open { map: tag == ANY_MAP, left });
            }
            _ => return Err(Stop::Unreadable),
        }
        Ok(())
    }

    /// An id: a client (`u64`) and a clock (`u32`), as `DecoderV1::read_id` reads them.
    fn id(&mut self) -> Result<(), Stop> {
        let _client = self.var_u64()?;
        let _clock = self.var_u32()?;
        Ok(())
    }

    /// A string's or a buffer's bytes after their `u32` length, as `Read::read_buf` reads them.
    fn buf(&mut self) -> Result<(), Stop> {
        let len = self.var_u32()?;
        let Ok(len) = usize::try_from(len) else {
            return Err(Stop::Unreadable);
        };
        self.skip(len)
    }

    fn skip(&mut self, len: usize) -> Result<(), Stop> {
        let (_, rest) = self.rest.split_at_checked(len).ok_or(Stop::Unreadable)?;
        self.rest = rest;
        Ok(())
    }

    fn byte(&mut self) -> Result<u8, Stop> {
        let (&byte, rest) = self.rest.split_first().ok_or(Stop::Unreadable)?;
        self.rest = rest;
        Ok(byte)
    }

    /// An unsigned varint read into a `u64`, bit for bit as yrs's `read_var_u64` reads it.
    fn var_u64(&mut self) -> Result<u64, Stop> {
        let mut value = 0u64;
        let mut bits = 0u32;
        let mut more = true;
        while more {
            let byte = self.byte()?;
            value |= u64::from(byte & 0b0111_1111).wrapping_shl(bits);
            bits = bits.saturating_add(7);
            more = byte >= 0b1000_0000;
            if more && bits > VARINT_BITS {
                return Err(Stop::Unreadable);
            }
        }
        Ok(value)
    }

    /// An unsigned varint read into a `u32`, bit for bit as yrs's `read_var_u32` reads it: the shift wraps at 32
    /// bits, not at 64, so an over-long length reads as yrs reads it.
    fn var_u32(&mut self) -> Result<u32, Stop> {
        let mut value = 0u32;
        let mut bits = 0u32;
        let mut more = true;
        while more {
            let byte = self.byte()?;
            value |= u32::from(byte & 0b0111_1111).wrapping_shl(bits);
            bits = bits.saturating_add(7);
            more = byte >= 0b1000_0000;
            if more && bits > VARINT_BITS {
                return Err(Stop::Unreadable);
            }
        }
        Ok(value)
    }

    /// A signed varint, skipped as yrs's `read_var_i64` reads it: six bits in the first byte, seven in each after.
    fn var_i64(&mut self) -> Result<(), Stop> {
        let first = self.byte()?;
        let mut more = first >= 0b1000_0000;
        let mut bits = 6u32;
        while more {
            let byte = self.byte()?;
            bits = bits.saturating_add(7);
            more = byte >= 0b1000_0000;
            if more && bits > VARINT_BITS {
                return Err(Stop::Unreadable);
            }
        }
        Ok(())
    }
}
