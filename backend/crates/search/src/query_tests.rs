//! The query's words and the `LIKE` escaping — plain `#[test]`s: nothing here needs a database.

use crate::query;
use crate::query::{QUERY_MAX_CHARS, QUERY_MAX_WORDS};
use erris::be;
use erris::prelude::*;

/// A report is the typed refusal `wanted`: the search answers failures as reports with the typed
/// [`query::Error`] inside, and this is the one reading every refusal test needs.
fn refused_as(report: &erris::Report, wanted: impl FnOnce(&query::Error) -> bool) -> bool {
    report.unwrap_ref::<query::Error>().is_some_and(wanted)
}

/// Mutation this catches: no dedupe; a limit missing; a control character kept in a word (PostgreSQL
/// refuses a NUL).
#[test]
fn words_split_dedupe_and_refuse_long_queries() -> erris::Result<()> {
    let kept = be::ok!(query::words("  Foo   bar ").into_std(), "a plain query passes")?;
    be::eq!(kept, vec!["Foo".to_owned(), "bar".to_owned()], "words split at whitespace, the spelling kept")?;
    let kept = be::ok!(query::words("").into_std(), "an empty query passes")?;
    be::empty!(&kept, "and answers no words")?;
    let kept = be::ok!(query::words(" \t ").into_std(), "a blank query passes")?;
    be::empty!(&kept, "and answers no words")?;

    let kept = be::ok!(query::words("a\u{0}b").into_std(), "a control character splits like whitespace")?;
    be::eq!(kept, vec!["a".to_owned(), "b".to_owned()], "and nothing of it is kept in a word")?;

    let kept = be::ok!(query::words("Ёлка ёлка елка").into_std(), "a folded query passes")?;
    be::eq!(kept, vec!["Ёлка".to_owned()], "words equal after folding count once, the first kept")?;

    let ten: Vec<String> = (1..=QUERY_MAX_WORDS).map(|n| format!("w{n}")).collect();
    let ten = ten.join(" ");
    let kept = be::ok!(query::words(&ten).into_std(), "ten distinct words pass")?;
    be::eq!(kept.len(), QUERY_MAX_WORDS, "ten stay ten")?;
    let eleven: Vec<String> = (1..=QUERY_MAX_WORDS + 1).map(|n| format!("w{n}")).collect();
    let eleven = eleven.join(" ");
    let outcome = query::words(&eleven).into_std();
    let report = be::err!(outcome, "eleven distinct words are refused")?;
    be::sure!(refused_as(&report, |err| matches!(err, query::Error::QueryTooLong)), "as QueryTooLong")?;

    let at_max = "a".repeat(QUERY_MAX_CHARS);
    let kept = be::ok!(query::words(&at_max).into_std(), "two hundred characters pass")?;
    be::eq!(kept.len(), 1, "as one word")?;
    let over = "a".repeat(QUERY_MAX_CHARS + 1);
    let outcome = query::words(&over).into_std();
    let report = be::err!(outcome, "two hundred and one characters are refused")?;
    be::sure!(refused_as(&report, |err| matches!(err, query::Error::QueryTooLong)), "as QueryTooLong")?;
    Ok(())
}

/// Mutation this catches: an escape dropped — a wildcard would survive into the `LIKE`.
#[test]
fn like_escape_makes_wildcards_literal() {
    assert_eq!(query::like_escape(r"100%_a\b"), r"100\%\_a\\b");
}

/// A comment's text as a hit shows it: each mention of a member named becomes `@` and the name, every time it stands;
/// a mention of a member not named, and text merely like a mention, stay as written.
///
/// Mutation this catches: only the first mention replaced; a mention of an unknown member dropped or blanked; the `@`
/// left out of the name.
#[test]
fn a_comment_shows_its_mentions_by_name() -> erris::Result<()> {
    let ann = model::id::UserId::generate();
    let ghost = model::id::UserId::generate();
    let names = std::collections::HashMap::from([(ann, "Ann".to_owned())]);
    let body = format!("@[{ann}] and @[{ghost}] and @[{ann}] and @[nobody]");
    let shown = query::with_names(&body, &names);
    be::eq!(shown, format!("@Ann and @[{ghost}] and @Ann and @[nobody]"), "each known mention by name")?;
    Ok(())
}
