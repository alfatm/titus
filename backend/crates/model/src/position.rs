//! Order keys for siblings: a port of the `fractional-indexing` algorithm (rocicorp, CC0, base-62 digits) that
//! gives every sibling a key sorting between its neighbours, so an insert never renumbers what stands beside it.
//!
//! A key is an integer part and a fractional part, both over the base-62 alphabet `0-9A-Za-z`, and keys order
//! as plain strings. The integer part opens with a head — `a`–`z` for positive, `A`–`Z` for negative — whose
//! distance from the middle of the alphabet says how many characters the integer part has; the first key is
//! `a0`, the key before it is `Zz`. A key between two siblings exists wherever two keys differ as strings, so
//! between any two there is always a third, and a fresh page between neighbours needs no lock on them.
//!
//! Port of `generateKeyBetween(a, b)` from <https://github.com/rocicorp/fractional-indexing> (CC0 1.0): the
//! fixed base-62 alphabet with `A-Z`/`a-z` heads, which is the library's default form. The port differs in one
//! way: where the library swaps bounds passed out of order, [`key_between`] refuses them.

/// The base-62 alphabet, ascending: its index in this string is a character's value.
const DIGITS: &[u8; 62] = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/// The heads that open an integer part: `A`–`Z` for negative lengths, `a`–`z` for positive. A head's distance
/// from the middle of this alphabet says how long the integer part is: `Z` and `a` open the shortest, two
/// characters, `A` and `z` the longest, twenty-seven.
const HEADS: &[u8; 52] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/// The digit of value zero.
const ZERO: u8 = b'0';

/// The digit of greatest value.
const LAST: u8 = b'z';

/// The head of the first key: the shortest positive head, the middle of [`HEADS`].
const FIRST_HEAD: u8 = b'a';

/// Half of [`HEADS`]: the count of negative heads, and of positive.
const HEAD_HALF: usize = 26;

/// The length of an integer part whose head carries the greatest magnitude — the smallest key's integer, and
/// the largest key's.
const MAX_INTEGER_LEN: usize = 27;

/// Why [`key_between`] made no key.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PositionError {
    /// `before` is not below `after`: no key sorts between a pair out of order.
    WrongOrder {
        /// The lower bound given.
        before: String,
        /// The upper bound given.
        after: String,
    },
    /// A bound is not a key this scheme generated: a character outside the alphabet, a head that does not
    /// match its integer part's length, a fractional part with a trailing zero, or the smallest integer,
    /// which no key descends below.
    Malformed(String),
    /// There is no key on the open side, the integer part spent. Valid bounds never reach this — the one key
    /// with nothing below it is refused as a bound in the same stroke — and it names the exhaustion honestly
    /// where a caller hands something the scheme does not admit.
    Exhausted,
}

impl std::fmt::Display for PositionError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            PositionError::WrongOrder { before, after } => {
                write!(f, "position `{before}` is not below position `{after}`")
            }
            PositionError::Malformed(key) => write!(f, "`{key}` is not an order key"),
            PositionError::Exhausted => write!(f, "no key exists beyond the bound: the integer part is spent"),
        }
    }
}

impl std::error::Error for PositionError {}

/// A key sorting strictly between `before` and `after`: after `before` when only `before` is given, before
/// `after` when only it is, the first key when neither.
///
/// Refuses [`PositionError::WrongOrder`] when both bounds are given and `before >= after`, and
/// [`PositionError::Malformed`] for a bound that is not a key of this scheme.
pub fn key_between(before: Option<&str>, after: Option<&str>) -> Result<String, PositionError> {
    let before = before.map(check).transpose()?;
    let after = after.map(check).transpose()?;
    if let (Some(before), Some(after)) = (before.as_deref(), after.as_deref())
        && before >= after
    {
        return Err(PositionError::WrongOrder {
            before: String::from_utf8_lossy(before).into_owned(),
            after: String::from_utf8_lossy(after).into_owned(),
        });
    }
    let key = between(before.as_deref(), after.as_deref())?;
    // Every byte of a generated key comes from `DIGITS` or `HEADS`, both ASCII; the refusal stands as the
    // guard against a future alphabet reaching outside them, never as an expected answer.
    match String::from_utf8(key) {
        Ok(text) => Ok(text),
        Err(_) => Err(PositionError::Malformed("the generated key is not text".to_owned())),
    }
}

/// The bytes of a valid key, or [`PositionError::Malformed`].
fn check(key: &str) -> Result<Vec<u8>, PositionError> {
    let malformed = || PositionError::Malformed(key.to_owned());
    let bytes = key.as_bytes();
    let Some(head) = bytes.first().copied() else {
        return Err(malformed());
    };
    if !bytes.iter().all(|byte| digit_value(*byte).is_some()) {
        return Err(malformed());
    }
    if is_smallest_integer(bytes) {
        return Err(malformed());
    }
    let Some(integer_len) = integer_length(head) else {
        return Err(malformed());
    };
    if integer_len > bytes.len() {
        return Err(malformed());
    }
    let stands = bytes.get(integer_len..).ok_or_else(malformed)?;
    if stands.ends_with(&[ZERO]) {
        return Err(malformed());
    }
    Ok(bytes.to_vec())
}

/// The key between the checked bounds, in bytes: the shape of `generateKeyBetween`'s four cases.
fn between(before: Option<&[u8]>, after: Option<&[u8]>) -> Result<Vec<u8>, PositionError> {
    match (before, after) {
        (None, None) => Ok(vec![FIRST_HEAD, ZERO]),
        (None, Some(after)) => {
            let integer = integer_part(after)?;
            let fraction = after.get(integer.len()..).unwrap_or_default();
            if is_smallest_integer(integer) {
                let middle = midpoint(&[], Some(fraction))?;
                return Ok(join(integer, &middle));
            }
            if integer < after {
                return Ok(integer.to_vec());
            }
            decrement(integer).ok_or(PositionError::Exhausted)
        }
        (Some(before), None) => {
            let integer = integer_part(before)?;
            let fraction = before.get(integer.len()..).unwrap_or_default();
            match increment(integer) {
                Some(next) => Ok(next),
                None => {
                    let middle = midpoint(fraction, None)?;
                    Ok(join(integer, &middle))
                }
            }
        }
        (Some(before), Some(after)) => {
            let ia = integer_part(before)?;
            let fa = before.get(ia.len()..).unwrap_or_default();
            let ib = integer_part(after)?;
            if ia == ib {
                let fb = after.get(ib.len()..).unwrap_or_default();
                let middle = midpoint(fa, Some(fb))?;
                return Ok(join(ia, &middle));
            }
            let next = increment(ia).ok_or(PositionError::Exhausted)?;
            if next.as_slice() < after {
                Ok(next)
            } else {
                let middle = midpoint(fa, None)?;
                Ok(join(ia, &middle))
            }
        }
    }
}

/// The value of `digit`, its index in [`DIGITS`].
fn digit_value(digit: u8) -> Option<usize> {
    DIGITS.iter().position(|candidate| *candidate == digit)
}

/// The index of `head` in [`HEADS`].
fn head_index(head: u8) -> Option<usize> {
    HEADS.iter().position(|candidate| *candidate == head)
}

/// The length of an integer part opening with `head`; `None` for a byte that is no head.
fn integer_length(head: u8) -> Option<usize> {
    let index = head_index(head)?;
    if index < HEAD_HALF {
        HEAD_HALF.checked_sub(index)?.checked_add(1)
    } else {
        index.checked_sub(HEAD_HALF)?.checked_add(2)
    }
}

/// The integer part of the checked `key`: as many characters as its head declares. A refusal means the key
/// slipped past the check that should have refused it.
fn integer_part(key: &[u8]) -> Result<&[u8], PositionError> {
    let malformed = || PositionError::Malformed(String::from_utf8_lossy(key).into_owned());
    let length = key.first().copied().and_then(integer_length).ok_or_else(malformed)?;
    key.get(..length).ok_or_else(malformed)
}

/// Whether `integer` is the smallest integer: the most-negative head over twenty-six zeros. No key sorts
/// below it, and it is refused as a bound.
fn is_smallest_integer(integer: &[u8]) -> bool {
    let tail_zeros = integer
        .get(1..)
        .is_some_and(|tail| tail.len() == MAX_INTEGER_LEN - 1 && tail.iter().all(|digit| *digit == ZERO));
    integer.first() == HEADS.first() && tail_zeros
}

/// `head` moved one step toward `LAST`, `integer` one larger than what `head` opens; `None` when the integer
/// part is already the largest, so nothing follows it.
fn increment(integer: &[u8]) -> Option<Vec<u8>> {
    let head = *integer.first()?;
    // Walk the digit run from the end, carrying: spent digits become zeros for the new integer part.
    let mut trailing = Vec::new();
    let mut index = integer.len();
    while index > 1 {
        index -= 1;
        let value = digit_value(*integer.get(index)?)?.checked_add(1)?;
        if value == DIGITS.len() {
            trailing.insert(0, ZERO);
        } else {
            let mut key = vec![head];
            key.extend_from_slice(integer.get(1..index)?);
            key.push(*DIGITS.get(value)?);
            key.extend(trailing);
            return Some(key);
        }
    }
    let next_head = *HEADS.get(head_index(head)?.checked_add(1)?)?;
    let delta = integer_length(next_head)
        .and_then(|next| integer_length(head).map(|previous| next as isize - previous as isize))?;
    let mut key = vec![next_head];
    if delta > 0 {
        key.extend(trailing);
        key.push(ZERO);
    } else if delta < 0 {
        key.extend(trailing.get(1..).unwrap_or_default());
    } else {
        key.extend(trailing);
    }
    Some(key)
}

/// `head` moved one step toward the most negative, `integer` one smaller than what `head` opens; `None` when
/// the integer part is already the smallest, so nothing precedes it.
fn decrement(integer: &[u8]) -> Option<Vec<u8>> {
    let head = *integer.first()?;
    // Walk the digit run from the end, borrowing: underflowed digits become the greatest digit.
    let mut trailing = Vec::new();
    let mut index = integer.len();
    while index > 1 {
        index -= 1;
        // `wrapping_sub` is the borrow itself: `0 - 1` reads as the sentinel below.
        let value = digit_value(*integer.get(index)?)?.wrapping_sub(1);
        if value == usize::MAX {
            trailing.insert(0, LAST);
        } else {
            let mut key = vec![head];
            key.extend_from_slice(integer.get(1..index)?);
            key.push(*DIGITS.get(value)?);
            key.extend(trailing);
            return Some(key);
        }
    }
    let next_head = *HEADS.get(head_index(head)?.checked_sub(1)?)?;
    let delta = integer_length(next_head)
        .and_then(|next| integer_length(head).map(|previous| next as isize - previous as isize))?;
    let mut key = vec![next_head];
    if delta > 0 {
        key.extend(trailing);
        key.push(LAST);
    } else if delta < 0 {
        key.extend(trailing.get(1..).unwrap_or_default());
    } else {
        key.extend(trailing);
    }
    Some(key)
}

/// A digit string sorting strictly between `a` (which may be empty, reading as the smallest) and `b` (which
/// may be `None`, reading as past every digit string). Neither may end in the zero digit: a trailing zero
/// spells the same position shorter, and two spellings of one spot would order siblings ambiguously. Every
/// call comes from validated bounds, so the refusals below stand for exhaustion, never for bad caller input.
fn midpoint(a: &[u8], b: Option<&[u8]>) -> Result<Vec<u8>, PositionError> {
    if b.is_some_and(|bound| a >= bound || bound.ends_with(&[ZERO])) || a.ends_with(&[ZERO]) {
        return Err(PositionError::Exhausted);
    }
    if let Some(b) = b {
        // Drop the longest common prefix, reading past `a`'s end as zeros; what follows starts over.
        // The loop runs while `common` stands inside `b`, so `b`'s byte is always there to read.
        let mut common = 0;
        while common < b.len() && a.get(common).copied().unwrap_or(ZERO) == b.get(common).copied().unwrap_or(ZERO) {
            common += 1;
        }
        if common > 0 {
            let mut out = b.get(..common).ok_or(PositionError::Exhausted)?.to_vec();
            let tail_a = a.get(common..).unwrap_or(&[]);
            let tail_b = b.get(common..).ok_or(PositionError::Exhausted)?;
            out.extend(midpoint(tail_a, Some(tail_b))?);
            return Ok(out);
        }
    }
    let digit_a = a.first().map_or(0, |digit| digit_value(*digit).unwrap_or_default());
    let digit_b =
        b.and_then(|bound| bound.first()).map_or(DIGITS.len(), |digit| digit_value(*digit).unwrap_or_default());
    if digit_b > digit_a && digit_b - digit_a > 1 {
        // The halfway digit; rounding up, as the original's `Math.round(0.5 * (a + b))` does.
        let sum = digit_a.checked_add(digit_b).and_then(|sum| sum.checked_add(1)).and_then(|sum| sum.checked_div(2));
        let middle = sum.ok_or(PositionError::Exhausted)?;
        let digit = DIGITS.get(middle).ok_or(PositionError::Exhausted)?;
        return Ok(vec![*digit]);
    }
    if let Some(bound) = b
        && bound.len() > 1
    {
        // `bound` is longer than one digit, so its first byte stands there to take.
        return Ok(bound.get(..1).unwrap_or_default().to_vec());
    }
    // The first digits are consecutive (or `b` runs out at one digit, or is none): stay below `b` by
    // lengthening `a`'s side instead, `a0V`-style, one digit at a time.
    let digit = DIGITS.get(digit_a).ok_or(PositionError::Exhausted)?;
    let mut out = vec![*digit];
    out.extend(midpoint(a.get(1..).unwrap_or(&[]), None)?);
    Ok(out)
}

/// The key with the integer part `integer` in front of the fractional part `fraction`.
fn join(integer: &[u8], fraction: &[u8]) -> Vec<u8> {
    let mut key = integer.to_vec();
    key.extend(fraction);
    key
}

#[cfg(test)]
mod tests {
    use super::{MAX_INTEGER_LEN, PositionError, ZERO, key_between};
    use erris::be;

    /// The first key of an empty list is `a0`, and appending walks `a1`, `a2`: the alphabet's own order, one
    /// integer step at a time.
    ///
    /// Mutation this catches: an integer head or length table off by one — `a0` becoming `a` or `b0` puts
    /// every tree on the wrong foot, and the sibling after it lands where another sibling sorts.
    #[test]
    fn first_and_next_keys() -> std::result::Result<(), erris::Report> {
        be::eq!(key_between(None, None).as_deref(), Ok("a0"), "the first key")?;
        be::eq!(key_between(Some("a0"), None).as_deref(), Ok("a1"), "the key after it")?;
        be::eq!(key_between(Some("a1"), None).as_deref(), Ok("a2"), "and after that")?;
        be::eq!(key_between(None, Some("a0")).as_deref(), Ok("Zz"), "the key before it borrows the negative head")?;
        be::eq!(key_between(None, Some("Zz")).as_deref(), Ok("Zy"), "and keeps walking below")?;
        Ok(())
    }

    /// A key between two given keys sorts strictly between them, and the shortest such key: `a1` between
    /// `a0` and `a2`, `a1V` between neighbours with no digit left between their last digits.
    ///
    /// Mutation this catches: a midpoint rounding down (or up) where the original does not — the key lands
    /// on a bound or one digit wider than it must, and inserts between neighbours either collide or bloat.
    #[test]
    fn between_two_keys() -> std::result::Result<(), erris::Report> {
        be::eq!(key_between(Some("a0"), Some("a2")).as_deref(), Ok("a1"), "the free digit between neighbours")?;
        be::eq!(key_between(Some("a1"), Some("a2")).as_deref(), Ok("a1V"), "the midpoint digit when none is free")?;
        be::eq!(key_between(Some("a0"), Some("a0V")).as_deref(), Ok("a0G"), "the midpoint inside one integer part")?;
        let tight = be::ok!(key_between(Some("aV"), Some("aW")), "a key between neighbours")?;
        be::sure!(tight.as_str() > "aV" && tight.as_str() < "aW", "and it sorts between them: {tight}")?;
        let after_max = be::ok!(key_between(Some("Zz"), None), "the key after the last negative integer")?;
        be::eq!(after_max, "a0", "crosses into the positive heads")?;
        Ok(())
    }

    /// A thousand inserts at the end, each after the whole row, and a thousand at the front, each before
    /// it: the keys stay strictly ordered, and short — a head's length buys 62 siblings per character, so a
    /// thousand of either stays in a handful of characters.
    ///
    /// Mutation this catches: increment/decrement losing the carry across the head boundary (`Z0` borrowing
    /// to `Yzz`) — the row stops being ordered after a few dozen inserts, or each insert starts adding
    /// characters without bound.
    #[test]
    fn thousand_inserts_at_each_end() -> std::result::Result<(), erris::Report> {
        let mut first = be::ok!(key_between(None, None), "the first key")?;
        let mut up = vec![first.clone()];
        for _ in 0..1000 {
            first = be::ok!(key_between(Some(&first), None), "the next key at the end")?;
            up.push(first.clone());
        }
        be::sure!(
            up.windows(2).all(|pair| matches!(pair, [low, high, ..] if low < high)),
            "the row appended to stays ascending"
        )?;
        let last_up = be::some!(up.last(), "the thousandth key at the end exists")?;
        be::sure!(up.iter().all(|key| key.len() <= 6), "keys stay short: the last is {last_up}")?;

        let mut last = be::ok!(key_between(None, None), "the first key")?;
        let mut down = vec![last.clone()];
        for _ in 0..1000 {
            last = be::ok!(key_between(None, Some(&last)), "the next key at the front")?;
            down.push(last.clone());
        }
        be::sure!(
            down.windows(2).all(|pair| matches!(pair, [low, high, ..] if low > high)),
            "the row prepended to stays descending"
        )?;
        let last_down = be::some!(down.last(), "the thousandth key at the front exists")?;
        be::sure!(down.iter().all(|key| key.len() <= 6), "keys stay short: the last is {last_down}")?;
        Ok(())
    }

    /// Refusals: bounds out of order or equal, and keys of no key — a character outside the alphabet, a head
    /// shorter than it declares, a fractional part trailing a zero, and the smallest integer, which stands at
    /// the bottom of the whole range.
    ///
    /// Mutation this catches: validation loosening — a malformed key accepted as a bound would order the
    /// whole sibling row around it unpredictably, and reversed bounds would insert a page at neither place.
    #[test]
    fn refuses_bad_bounds() -> std::result::Result<(), erris::Report> {
        be::sure!(
            matches!(key_between(Some("a2"), Some("a0")), Err(PositionError::WrongOrder { .. })),
            "reversed bounds"
        )?;
        be::sure!(
            matches!(key_between(Some("a1"), Some("a1")), Err(PositionError::WrongOrder { .. })),
            "equal bounds"
        )?;
        for bad in ["", "!", "a", "0a", "a00", "a 0", "a~", "b0", "b000"] {
            be::sure!(
                matches!(key_between(Some(bad), None), Err(PositionError::Malformed(_))),
                "`{bad}` reads as no key, after"
            )?;
            be::sure!(
                matches!(key_between(None, Some(bad)), Err(PositionError::Malformed(_))),
                "`{bad}` reads as no key, before"
            )?;
        }
        let smallest: String =
            std::iter::once('A').chain(std::iter::repeat_n(char::from(ZERO), MAX_INTEGER_LEN - 1)).collect();
        be::sure!(
            matches!(key_between(None, Some(&smallest)), Err(PositionError::Malformed(_))),
            "the smallest integer is refused as a bound — nothing stands below it"
        )?;
        let second_smallest: String = std::iter::once('A')
            .chain(std::iter::repeat_n(char::from(ZERO), MAX_INTEGER_LEN - 2))
            .chain(std::iter::once('1'))
            .collect();
        let below = be::ok!(key_between(None, Some(&second_smallest)), "the key below the second-smallest key")?;
        be::eq!(below, smallest, "and the smallest integer itself answers — generation reaches what no bound admits")?;
        Ok(())
    }

    /// Every key the generator answers is itself accepted as a bound: what the scheme makes, the scheme can
    /// read — generation and validation agree on the shape.
    ///
    /// Mutation this catches: a generated key in a shape validation refuses (say, a fractional part trailing
    /// a zero) — the next insert beside it would be refused, freezing the sibling row.
    #[test]
    fn generated_keys_are_valid_bounds() -> std::result::Result<(), erris::Report> {
        let mut keys = vec![be::ok!(key_between(None, None), "the first key")?];
        for _ in 0..200 {
            let last = be::some!(keys.last().cloned(), "the row has a last key")?;
            let next = be::ok!(key_between(Some(&last), None), "the next key")?;
            be::sure!(key_between(Some(&next), None).is_ok(), "`{next}` must read as a bound")?;
            be::sure!(key_between(None, Some(&next)).is_ok(), "and from the other side")?;
            keys.push(next);
        }
        let low = be::some!(keys.get(7).cloned(), "a key in the row")?;
        let high = be::some!(keys.get(8).cloned(), "its neighbour")?;
        let inserted = be::ok!(key_between(Some(&low), Some(&high)), "a key between neighbours")?;
        be::sure!(
            key_between(Some(&inserted), None).is_ok() && key_between(None, Some(&inserted)).is_ok(),
            "it reads as a bound both ways"
        )?;
        Ok(())
    }
}
