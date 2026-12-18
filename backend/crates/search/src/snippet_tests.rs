//! The window, the fold, the marks and the ellipses of a snippet, and the whole-title marks — plain
//! `#[test]`s: nothing here needs a database.

use crate::snippet::{self, Part, fold};

/// Mutation this catches: the window counted in bytes; the ellipses missing; the window not opening at
/// the hit.
#[test]
fn the_window_opens_at_the_first_hit_and_marks_it() {
    let body = format!("{} needle {}", "x".repeat(100), "y".repeat(200));
    let words = vec![fold("needle")];
    let parts = snippet::snippet(&body, &words);
    let expected = vec![
        Part { text: format!("…{} ", "x".repeat(23)), hit: false },
        Part { text: "needle".to_owned(), hit: true },
        Part { text: format!(" {}…", "y".repeat(83)), hit: false },
    ];
    assert_eq!(parts, expected);
}

/// Mutation this catches: the fold missing in the snippet.
#[test]
fn case_and_yo_do_not_hide_a_hit() {
    let words = vec![fold("елка")];
    let parts = snippet::snippet("Ёлка и ЁЛКА", &words);
    let expected = vec![
        Part { text: "Ёлка".to_owned(), hit: true },
        Part { text: " и ".to_owned(), hit: false },
        Part { text: "ЁЛКА".to_owned(), hit: true },
    ];
    assert_eq!(parts, expected);
}

/// Mutation this catches: overlaps not merged; whitespace kept.
#[test]
fn overlapping_words_mark_one_span_and_whitespace_collapses() {
    let words = vec![fold("ab"), fold("bc")];
    let parts = snippet::snippet("abc\n\n  def", &words);
    let expected = vec![Part { text: "abc".to_owned(), hit: true }, Part { text: " def".to_owned(), hit: false }];
    assert_eq!(parts, expected);
}

/// Mutation this catches: no hit spinning the window, or an empty body answering a part of its own.
#[test]
fn no_hit_shows_the_start() {
    let body = "z".repeat(120);
    let words = vec![fold("q")];
    let parts = snippet::snippet(&body, &words);
    let expected = vec![Part { text: format!("{}…", "z".repeat(90)), hit: false }];
    assert_eq!(parts, expected);
    assert_eq!(snippet::snippet("", &words), Vec::<Part>::new());
}

/// Mutation this catches: `owner` built per character instead of per byte.
#[test]
fn a_character_that_lowercases_to_two_maps_back_whole() {
    let words = vec![fold("İs")];
    let parts = snippet::snippet("İstanbul", &words);
    let expected = vec![Part { text: "İs".to_owned(), hit: true }, Part { text: "tanbul".to_owned(), hit: false }];
    assert_eq!(parts, expected);
}

/// Mutation this catches: the title cut or its whitespace folded like a snippet.
#[test]
fn mark_splits_a_whole_title() {
    let words = vec![fold("елк")];
    let parts = snippet::mark("Ёлка и  ёлки", &words);
    let expected = vec![
        Part { text: "Ёлк".to_owned(), hit: true },
        Part { text: "а и  ".to_owned(), hit: false },
        Part { text: "ёлк".to_owned(), hit: true },
        Part { text: "и".to_owned(), hit: false },
    ];
    assert_eq!(parts, expected);
    let whole = snippet::mark("Ёлка и  ёлки", &[]);
    assert_eq!(whole, vec![Part { text: "Ёлка и  ёлки".to_owned(), hit: false }]);
    assert_eq!(snippet::mark("", &words), Vec::<Part>::new());
}
