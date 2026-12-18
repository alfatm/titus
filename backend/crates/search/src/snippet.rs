//! The marked text a search answer carries: a window into a block, and the whole of a title, each split
//! into parts with the words found marked. The marks land where the database's `search_fold` would find
//! the words: the same fold, run here over the same text, with a per-byte map back to the character that
//! produced each byte (a character can lowercase into more than one).

/// Characters a snippet shows before the first word found.
pub const BEFORE: usize = 24;
/// Characters a snippet shows from the first word found on.
pub const AFTER: usize = 90;

/// One part of a snippet: a word found, or the text between.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Part {
    pub text: String,
    pub hit: bool,
}

/// The fold the database's `search_fold` makes, in Rust: each character's full lowercase
/// (`char::to_lowercase`), then `ё` as `е`.
pub fn fold(text: &str) -> String {
    text.chars().flat_map(char::to_lowercase).map(fold_yo).collect()
}

/// The snippet of `body` for words already folded.
pub fn snippet(body: &str, folded_words: &[String]) -> Vec<Part> {
    let chars: Vec<char> = body.chars().collect();
    if chars.is_empty() {
        return Vec::new();
    }
    let found = hits(&chars, folded_words);
    // The window opens at the first hit, or at the start when nothing hit; `saturating_` at both ends
    // because the hit can stand nearer the start than `BEFORE` and nearer the end than `AFTER`.
    let at = found.first().map_or(0, |(first, _last)| *first);
    let from = at.saturating_sub(BEFORE);
    let to = chars.len().min(at.saturating_add(AFTER));
    let mut parts = parts_of(&chars, &found, from, to, true);
    if from > 0 {
        // A cut reads as an ellipsis: joined to the text before it, unless that text is a word found and
        // must stay one marked part.
        match parts.first_mut() {
            Some(part) if !part.hit => part.text.insert(0, '…'),
            _ => parts.insert(0, Part { text: "…".to_owned(), hit: false }),
        }
    }
    if to < chars.len() {
        match parts.last_mut() {
            Some(part) if !part.hit => part.text.push('…'),
            _ => parts.push(Part { text: "…".to_owned(), hit: false }),
        }
    }
    parts
}

/// The whole of `text` in parts, the words found marked: steps 1, 2 and 4 of [`snippet`] over every
/// character, with no whitespace folded and no ellipsis. For a title, which a result shows whole (offidia
/// and AFFiNE mark the title too).
pub fn mark(text: &str, folded_words: &[String]) -> Vec<Part> {
    let chars: Vec<char> = text.chars().collect();
    if chars.is_empty() {
        return Vec::new();
    }
    let found = hits(&chars, folded_words);
    parts_of(&chars, &found, 0, chars.len(), false)
}

/// `ё` read as `е`; every other character as it is.
fn fold_yo(c: char) -> char {
    if c == 'ё' { 'е' } else { c }
}

/// The fold of `chars` and, for every byte of it, the index of the character that produced that byte —
/// bytes, because a match speaks in bytes and one character's lowercase can hold more than one (an `İ`
/// lowers to an `i` and a combining dot: three bytes, one character).
fn fold_owner(chars: &[char]) -> (String, Vec<usize>) {
    let mut folded = String::new();
    let mut owner: Vec<usize> = Vec::new();
    for (index, c) in chars.iter().enumerate() {
        for low in c.to_lowercase().map(fold_yo) {
            folded.push(low);
            for _ in 0..low.len_utf8() {
                owner.push(index);
            }
        }
    }
    (folded, owner)
}

/// The character ranges the folded words hit in `chars`: sorted, overlapping ones merged into one span.
fn hits(chars: &[char], folded_words: &[String]) -> Vec<(usize, usize)> {
    let (folded, owner) = fold_owner(chars);
    let mut found: Vec<(usize, usize)> = Vec::new();
    for word in folded_words {
        if word.is_empty() {
            continue;
        }
        for (start, text) in folded.match_indices(word.as_str()) {
            let last_byte = start.saturating_add(text.len()).saturating_sub(1);
            let first = owner.get(start);
            let last = owner.get(last_byte);
            let (Some(&first), Some(&last)) = (first, last) else {
                continue;
            };
            found.push((first, last));
        }
    }
    found.sort_unstable();
    let mut merged: Vec<(usize, usize)> = Vec::new();
    for range in found {
        let overlap = merged.last().is_some_and(|last: &(usize, usize)| range.0 <= last.1);
        if overlap {
            if let Some(last) = merged.last_mut() {
                last.1 = last.1.max(range.1);
            }
        } else {
            merged.push(range);
        }
    }
    merged
}

/// Whether `index` stands inside one of the (sorted, merged) hit ranges.
fn inside(hits: &[(usize, usize)], index: usize) -> bool {
    hits.iter().any(|(first, last)| *first <= index && index <= *last)
}

/// The parts `chars[from .. to]` falls into: one for each run of characters inside a hit, one for each
/// run outside; with `collapse`, every run of whitespace inside a part becomes one space.
fn parts_of(chars: &[char], hits: &[(usize, usize)], from: usize, to: usize, collapse: bool) -> Vec<Part> {
    let mut parts: Vec<Part> = Vec::new();
    for (offset, c) in chars.iter().skip(from).take(to.saturating_sub(from)).enumerate() {
        let index = from.saturating_add(offset);
        let hit = inside(hits, index);
        let same_run = parts.last().is_some_and(|part: &Part| part.hit == hit);
        if !same_run {
            parts.push(Part { text: String::new(), hit });
        }
        if let Some(part) = parts.last_mut() {
            add(part, *c, collapse);
        }
    }
    parts
}

/// One character into the part: with `collapse`, a whitespace character joins the part only as the one
/// space its whole run stands for — a space already at the part's end is that space.
fn add(part: &mut Part, c: char, collapse: bool) {
    let folded_space = collapse && c.is_whitespace();
    if folded_space {
        if !part.text.ends_with(' ') {
            part.text.push(' ');
        }
    } else {
        part.text.push(c);
    }
}
