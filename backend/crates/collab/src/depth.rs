//! How deep an update nests, read before yrs decodes it: its plain values, and its shared types.
//!
//! yrs recurses once a level, with no limit, in two places a hostile update reaches. It decodes a plain value (an array
//! or a map of plain values) by recursing: one update of a few KB, every level an array of one, overflows the decoding
//! thread's stack. And it deletes a shared type (`TransactionMut::delete`) and collects a deleted one at a
//! transaction's end (`Item::gc`) by recursing through the types nested in it: a chain of 1 000–2 000 maps, each in the
//! one before, overflows the 2 MiB stack of a tokio worker. Either aborts the whole server, for everybody; as edits are
//! journalled, every later opening of the page aborts it again. Nothing Titus writes nests plain values more than a few
//! levels, nor shared types more than about four, so an update nesting either deeper than its limit is refused before
//! yrs sees it, as an update yrs cannot decode is.
//!
//! | Limit | Counts | Checked |
//! |---|---|---|
//! | [`NESTING_MAX`] = 64 | arrays and maps of plain values around a value | in an update's bytes |
//! | [`SHARED_MAX`] = 64 | shared types in one another (a root 0, a block's map 1) | in the bytes; in the document |
//!
//! A shared type's place runs through ids: an item names its parent (a root by name, or the id of the item holding
//! the type) only when it has neither origin, and otherwise stands where its left origin stands, or its right origin
//! when it has no left one, as yrs's repair takes it. These bytes tell the depth only within the update: a parent or an
//! origin the update does not hold counts as level 0. The room's document tells the rest: after an update holding a
//! shared type is applied and before it is stored, the room walks the document's live shared types ([`live`]). Before
//! the update the document is at most [`SHARED_MAX`] deep and the update adds at most [`SHARED_MAX`], so no deletion
//! and no collection yrs makes while applying it recurses past twice that. A chain grown under types already deleted
//! never stands live (each edit's transaction collects it), and replays apply a transaction per stored update for that
//! reason ([`crate::state_at`]).
//!
//! The reader here walks the update's v1 bytes block by block, in the order and with the reads yrs's decoder makes,
//! with an explicit stack instead of recursion, and keeps nothing a length in the bytes merely claims. Where it cannot
//! read on (the bytes end, a varint runs past yrs's limit, a tag yrs does not know, a string that is no UTF-8), yrs
//! fails at that same read: such bytes are refused as [`Nesting::Unreadable`] and no edit yrs would take is lost. Two
//! refusals go further than yrs's decoder, for bytes no lib0 writer emits: a signed varint of more than ten bytes, on
//! which yrs's reader shifts past 64 bits (a panic in a debug build), and parents or origins that run in a cycle, which
//! yrs leaves pending or collects as garbage. It does not check an empty skip or GC, or the delete set; yrs refuses
//! those itself.
//!
//! | Content | Read as |
//! |---|---|
//! | a plain value (`ContentAny`), a subdocument's options | counted, level by level |
//! | an embed's and a format's JSON text | skipped: yrs's JSON reader (serde_json) refuses past its own 128 levels |
//! | a shared type | its place noted, counted once every block is read |
//! | strings, binary, the legacy JSON strings, a deletion | skipped, their length noted |
//!
//! The depth of the shared types is worked out without recursion and in near-linear time, whatever the bytes claim: a
//! client listed twice or ranges that overlap are read as one run of ids, which answers for every id in it with the
//! deepest of its items, and every run is visited once, on an explicit stack.

pub(crate) mod live;

/// The deepest nesting of plain values an update may hold: an array or a map is one level, so a value inside 64 of them
/// is taken and one inside 65 is refused.
pub(crate) const NESTING_MAX: usize = 64;

/// The most shared types nested in one another below a root, in an update or in a document: the root itself is level
/// 0 and a block's map level 1, so a type at level 64 is taken and one at level 65 refused.
pub(crate) const SHARED_MAX: usize = 64;

/// What [`nesting`] found in an update's bytes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Nesting {
    /// Every plain value nests at most [`NESTING_MAX`] levels deep, and every shared type at most [`SHARED_MAX`]
    /// within the update.
    Within,
    /// A plain value nests deeper than [`NESTING_MAX`], or a shared type deeper than [`SHARED_MAX`] within the update.
    TooDeep,
    /// The bytes stop being an update at a read where yrs's decoder stops too, or claim what no writer emits.
    Unreadable,
}

/// Whether the update must be refused before yrs decodes it: it nests too deep, or the bytes are no update.
pub(crate) fn too_deep(update: &[u8]) -> bool {
    nesting(update) != Nesting::Within
}

/// How deep the plain values and the shared types of the update (Yjs v1) nest.
pub(crate) fn nesting(update: &[u8]) -> Nesting {
    read(update).nesting
}

/// Whether the update holds a shared type at all: only such an update can deepen a document, and only then does the
/// room walk its document ([`live`]). Bytes that cannot be read to their end count as holding one.
pub(crate) fn holds_shared_type(update: &[u8]) -> bool {
    let read = read(update);
    read.shared || read.nesting != Nesting::Within
}

/// What one reading of an update found.
struct Read {
    nesting: Nesting,
    /// Whether an item of the update holds a shared type.
    shared: bool,
}

fn read(update: &[u8]) -> Read {
    let mut walk = Walk { rest: update, open: Vec::with_capacity(NESTING_MAX), items: Vec::new() };
    let walked = walk.update();
    let shared = walk.items.iter().any(|item| item.shared);
    // An update holding no shared type cannot nest one: a keystroke pays for no count.
    let counted = match walked {
        Ok(()) if shared => shared_depth(walk.items),
        other => other,
    };
    let nesting = match counted {
        Ok(()) => Nesting::Within,
        Err(Stop::TooDeep) => Nesting::TooDeep,
        Err(Stop::Unreadable) => Nesting::Unreadable,
    };
    Read { nesting, shared }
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

/// The longest signed varint lib0 writes: six bits in the first byte and seven in each of nine more hold any `i64`.
/// yrs reads an eleventh byte by shifting it 69 bits, past the width of an `i64`.
const SIGNED_VARINT_BYTES: u32 = 10;

/// An array or a map of plain values still being read: whether it is a map, and how many entries it has left.
#[derive(Debug, Clone, Copy)]
struct Open {
    map: bool,
    left: u64,
}

/// An item's id: its client and its clock.
#[derive(Debug, Clone, Copy)]
struct Id {
    client: u64,
    clock: u32,
}

/// Where an item hangs, as its bytes say.
#[derive(Debug, Clone, Copy)]
enum Place {
    /// In a root type, named.
    Root,
    /// In the shared type the item at this id holds.
    In(Id),
    /// Beside the items at its left and its right origin, in the type they stand in.
    Beside(Option<Id>, Option<Id>),
}

/// An item the update holds: the ids it covers (`start..end` of its client), whether it holds a shared type, and
/// where it hangs.
#[derive(Debug, Clone, Copy)]
struct Noted {
    client: u64,
    start: u32,
    end: u32,
    shared: bool,
    place: Place,
}

/// The bytes not read yet, the plain values open around the next one (innermost last, never more than
/// [`NESTING_MAX`] of them), and the items read so far.
struct Walk<'a> {
    rest: &'a [u8],
    open: Vec<Open>,
    items: Vec<Noted>,
}

impl<'a> Walk<'a> {
    /// The blocks, client by client, as `Update::decode` reads them. The delete set after them holds no plain value
    /// and no shared type.
    fn update(&mut self) -> Result<(), Stop> {
        let clients = self.var_u32()?;
        for _ in 0..clients {
            let blocks = self.var_u32()?;
            let client = self.var_u64()?;
            let mut clock = self.var_u32()?;
            for _ in 0..blocks {
                let len = self.block(Id { client, clock })?;
                // yrs adds a block's length to the clock with a plain `+=`, a panic in a debug build past `u32::MAX`;
                // no writer gets there.
                clock = clock.checked_add(len).ok_or(Stop::Unreadable)?;
            }
        }
        Ok(())
    }

    /// One block at `id`, as `Update::decode_block` reads it; answers how many ids it covers (none for an item yrs
    /// drops as empty), and notes an item.
    fn block(&mut self, id: Id) -> Result<u32, Stop> {
        let info = self.byte()?;
        if info == BLOCK_GC || info == BLOCK_SKIP {
            return self.var_u32();
        }
        let left = if info & HAS_ORIGIN != 0 { Some(self.id()?) } else { None };
        let right = if info & HAS_RIGHT_ORIGIN != 0 { Some(self.id()?) } else { None };
        let place = if info & (HAS_ORIGIN | HAS_RIGHT_ORIGIN) == 0 {
            let named = self.var_u32()?;
            let place = if named == 1 {
                self.buf()?;
                Place::Root
            } else {
                Place::In(self.id()?)
            };
            if info & HAS_PARENT_SUB != 0 {
                self.buf()?;
            }
            place
        } else {
            Place::Beside(left, right)
        };
        let (len, shared) = self.content(info & 0b1111)?;
        if len > 0 {
            let end = id.clock.checked_add(len).ok_or(Stop::Unreadable)?;
            self.items.push(Noted { client: id.client, start: id.clock, end, shared, place });
        }
        Ok(len)
    }

    /// An item's content, as `ItemContent::decode` reads it; answers its length in ids, as yrs counts it (a string
    /// by its UTF-16 units), and whether it is a shared type.
    fn content(&mut self, kind: u8) -> Result<(u32, bool), Stop> {
        let len = match kind {
            CONTENT_DELETED => self.var_u32()?,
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
                claimed.saturating_add(1)
            }
            CONTENT_BINARY | CONTENT_EMBED => {
                self.buf()?;
                1
            }
            CONTENT_STRING => {
                let bytes = self.bytes()?;
                // yrs reads the string as UTF-8, and counts it in UTF-16 units.
                let Ok(string) = std::str::from_utf8(bytes) else {
                    return Err(Stop::Unreadable);
                };
                let Ok(units) = u32::try_from(string.encode_utf16().count()) else {
                    return Err(Stop::Unreadable);
                };
                units
            }
            CONTENT_FORMAT => {
                self.buf()?;
                self.buf()?;
                1
            }
            CONTENT_TYPE => {
                let tag = self.byte()?;
                match tag {
                    TYPE_XML_ELEMENT => self.buf()?,
                    TYPE_ARRAY | TYPE_MAP | TYPE_TEXT | TYPE_XML_FRAGMENT | TYPE_XML_HOOK | TYPE_XML_TEXT
                    | TYPE_DOC | TYPE_UNDEFINED => {}
                    _ => return Err(Stop::Unreadable),
                }
                return Ok((1, true));
            }
            CONTENT_ANY => {
                let values = self.var_u32()?;
                for _ in 0..values {
                    self.any()?;
                }
                values
            }
            CONTENT_DOC => {
                // The guid, then the options: one plain value.
                self.buf()?;
                self.any()?;
                1
            }
            _ => return Err(Stop::Unreadable),
        };
        Ok((len, false))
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
            ANY_FLOAT32 => {
                self.skip(4)?;
            }
            ANY_FLOAT64 | ANY_BIGINT => {
                self.skip(8)?;
            }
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
    fn id(&mut self) -> Result<Id, Stop> {
        let client = self.var_u64()?;
        let clock = self.var_u32()?;
        Ok(Id { client, clock })
    }

    /// A string's or a buffer's bytes after their `u32` length, as `Read::read_buf` reads them, skipped.
    fn buf(&mut self) -> Result<(), Stop> {
        self.bytes()?;
        Ok(())
    }

    /// A string's or a buffer's bytes after their `u32` length, as `Read::read_buf` reads them.
    fn bytes(&mut self) -> Result<&'a [u8], Stop> {
        let len = self.var_u32()?;
        let Ok(len) = usize::try_from(len) else {
            return Err(Stop::Unreadable);
        };
        self.skip(len)
    }

    /// The next `len` bytes.
    fn skip(&mut self, len: usize) -> Result<&'a [u8], Stop> {
        let (taken, rest) = self.rest.split_at_checked(len).ok_or(Stop::Unreadable)?;
        self.rest = rest;
        Ok(taken)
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

    /// A signed varint, skipped: six bits in the first byte, seven in each after, and no more than
    /// [`SIGNED_VARINT_BYTES`] bytes, where yrs's `read_var_i64` would shift past 64 bits.
    fn var_i64(&mut self) -> Result<(), Stop> {
        let first = self.byte()?;
        let mut more = first >= 0b1000_0000;
        let mut read = 1u32;
        while more {
            let byte = self.byte()?;
            read = read.saturating_add(1);
            if read > SIGNED_VARINT_BYTES {
                return Err(Stop::Unreadable);
            }
            more = byte >= 0b1000_0000;
        }
        Ok(())
    }
}

/// The ids of one client that items of the update cover, items whose ids overlap merged into one run: whatever id in
/// it a reference names, the run answers with the deepest of its items. `members` are the run's items, in the sorted
/// order.
struct Run {
    client: u64,
    start: u32,
    end: u32,
    members: std::ops::Range<usize>,
}

/// What an item's level depends on: the run whose shared type it hangs in, or the runs beside which it stands.
#[derive(Debug, Clone, Copy)]
enum Needs {
    /// Nothing of the update: a root, or an id the update does not hold (level 0).
    Nothing,
    TypeAt(usize),
    Beside(Option<usize>, Option<usize>),
}

/// How far the count of a run has gone.
#[derive(Debug, Clone, Copy)]
enum Visit {
    New,
    /// On the stack now: met again, it closes a cycle.
    Open,
    /// The level of the type its items stand in, and the level of the deepest type they hold, if they hold one.
    Done {
        stands: usize,
        holds: Option<usize>,
    },
}

/// Whether every shared type of `items` nests at most [`SHARED_MAX`] levels deep within the update, counted without
/// recursion: runs sorted by id and found by binary search, each counted once on an explicit stack after the runs it
/// depends on. A cycle of parents or origins is refused as unreadable.
fn shared_depth(mut items: Vec<Noted>) -> Result<(), Stop> {
    items.sort_unstable_by_key(|item| (item.client, item.start));
    let mut runs: Vec<Run> = Vec::new();
    for (index, item) in items.iter().enumerate() {
        let after = index.saturating_add(1);
        let overlaps = runs.last().is_some_and(|run| run.client == item.client && item.start < run.end);
        match runs.last_mut() {
            Some(run) if overlaps => {
                run.end = run.end.max(item.end);
                run.members.end = after;
            }
            _ => runs.push(Run { client: item.client, start: item.start, end: item.end, members: index..after }),
        }
    }
    let needs: Vec<Needs> = items
        .iter()
        .map(|item| {
            match item.place {
                Place::Root => Needs::Nothing,
                Place::In(parent) => run_of(&runs, parent).map_or(Needs::Nothing, Needs::TypeAt),
                // yrs takes the left origin's type, or the right's when the left has none: two items that could answer,
                // and the deeper counts.
                Place::Beside(left, right) => {
                    Needs::Beside(left.and_then(|id| run_of(&runs, id)), right.and_then(|id| run_of(&runs, id)))
                }
            }
        })
        .collect();
    let mut deps: Vec<usize> = Vec::with_capacity(needs.len());
    let mut spans: Vec<std::ops::Range<usize>> = Vec::with_capacity(runs.len());
    for run in &runs {
        let from = deps.len();
        for need in needs.get(run.members.clone()).unwrap_or_default() {
            match *need {
                Needs::Nothing => {}
                Needs::TypeAt(at) => deps.push(at),
                Needs::Beside(left, right) => deps.extend(left.into_iter().chain(right)),
            }
        }
        spans.push(from..deps.len());
    }
    let mut visits = vec![Visit::New; runs.len()];
    let mut stack: Vec<(usize, usize)> = Vec::new();
    for first in 0..runs.len() {
        let fresh = matches!(visits.get(first), Some(Visit::New));
        if !fresh {
            continue;
        }
        mark(&mut visits, first, Visit::Open);
        stack.push((first, 0));
        while let Some((run, cursor)) = stack.pop() {
            let span = spans.get(run).cloned().unwrap_or_default();
            let next = span.start.saturating_add(cursor);
            let dep = if next < span.end { deps.get(next).copied() } else { None };
            match dep {
                Some(dep) => {
                    stack.push((run, cursor.saturating_add(1)));
                    let seen = visits.get(dep).copied();
                    match seen {
                        Some(Visit::New) => {
                            mark(&mut visits, dep, Visit::Open);
                            stack.push((dep, 0));
                        }
                        Some(Visit::Open) => return Err(Stop::Unreadable),
                        Some(Visit::Done { .. }) | None => {}
                    }
                }
                None => {
                    let members = runs.get(run).map(|run| run.members.clone()).unwrap_or_default();
                    let items = items.get(members.clone()).unwrap_or_default();
                    let needs = needs.get(members).unwrap_or_default();
                    let done = settle(items, needs, &visits)?;
                    mark(&mut visits, run, done);
                }
            }
        }
    }
    Ok(())
}

/// The run that answers for `id`, if the update holds it.
fn run_of(runs: &[Run], id: Id) -> Option<usize> {
    let after = runs.partition_point(|run| (run.client, run.start) <= (id.client, id.clock));
    let index = after.checked_sub(1)?;
    let run = runs.get(index)?;
    (run.client == id.client && id.clock < run.end).then_some(index)
}

/// The levels of a run whose dependencies are all counted, from its `items` and what each `needs`; a shared type
/// deeper than [`SHARED_MAX`] stops the count.
fn settle(items: &[Noted], needs: &[Needs], visits: &[Visit]) -> Result<Visit, Stop> {
    let stands_of = |run: Option<usize>| {
        match run.and_then(|run| visits.get(run)) {
            Some(Visit::Done { stands, .. }) => *stands,
            _ => 0,
        }
    };
    let mut stands = 0;
    let mut holds: Option<usize> = None;
    for (item, need) in items.iter().zip(needs) {
        let level = match *need {
            Needs::Nothing => 0,
            // An id that holds no shared type is no parent yrs takes: level 0.
            Needs::TypeAt(at) => {
                match visits.get(at) {
                    Some(Visit::Done { holds: Some(holds), .. }) => *holds,
                    _ => 0,
                }
            }
            Needs::Beside(left, right) => stands_of(left).max(stands_of(right)),
        };
        stands = stands.max(level);
        if item.shared {
            let own = level.saturating_add(1);
            if own > SHARED_MAX {
                return Err(Stop::TooDeep);
            }
            holds = Some(holds.map_or(own, |deepest| deepest.max(own)));
        }
    }
    Ok(Visit::Done { stands, holds })
}

fn mark(visits: &mut [Visit], run: usize, visit: Visit) {
    if let Some(slot) = visits.get_mut(run) {
        *slot = visit;
    }
}
