//! The pages service's pure parts: the timestamp told to the wire, and the mapping from a domain refusal to
//! the code an operation answers; the blocks checked and turned into the room's shape. These tests need no
//! database and run in the ordinary `cargo test` pass.

use crate::pages::{InvalidDate, answered, blocks_of, civil_from_days, classify, epoch_ms, iso_utc};
use erris::be;
use erris::prelude::*;
use generated_api::generated::{
    ErrorCode,
    PageBlockInput,
    PageTableCellInput,
    PageTableColumnInput,
    PageTableInput,
    PageTableRowInput,
    PagesServiceGetCodes,
    PagesServiceRestoreCodes,
};
use model::id::PageId;
use treat::rpc::WireEnum as _;

/// The epoch tells as ISO-8601 UTC to the millisecond: the epoch itself, the contract's own example, and
/// the instant before the epoch, where the date walks back across the year on a negative number.
///
/// Mutation this catches: a division that truncates toward zero instead of flooring — the negative vector
/// would land on the wrong day or hour; a milliseconds remainder rendered with the wrong width would print
/// `.1` where the contract promises `.123`.
#[test]
fn iso_utc_tells_the_epoch_vectors() -> erris::Result<()> {
    be::eq!(be::ok!(iso_utc(0), "the epoch")?.as_str(), "1970-01-01T00:00:00.000Z", "the epoch itself")?;
    be::eq!(
        be::ok!(iso_utc(1_797_494_400_123), "the contract's example")?.as_str(),
        "2026-12-17T08:00:00.123Z",
        "the example the SDL documents, to the millisecond"
    )?;
    be::eq!(
        be::ok!(iso_utc(-1), "one step before the epoch")?.as_str(),
        "1969-12-31T23:59:59.999Z",
        "one step before the epoch, on the floor, not the truncation"
    )?;
    be::eq!(
        be::ok!(iso_utc(1_709_251_199_999), "the last instant of a leap day")?.as_str(),
        "2024-02-29T23:59:59.999Z",
        "the last instant of a leap day"
    )?;
    Ok(())
}

/// The calendar arithmetic keeps the Gregorian leap rules across the centuries it is asked to walk: 2000 is
/// a leap year (divisible by 400), 1900 and 2100 are not (divisible by 100) — and the day before 1 March is
/// February's last day in each.
///
/// Mutation this catches: the era or century skip dropped or sign-flipped — February answers a 29th in a
/// common century, and every date after the turn drifts by a day.
#[test]
fn civil_from_days_keeps_the_leap_rules() -> erris::Result<()> {
    be::eq!(be::ok!(civil_from_days(11_016), "2000-02-29")?, (2000, 2, 29), "the 2000 leap day stands")?;
    be::eq!(be::ok!(civil_from_days(11_017), "the day after")?, (2000, 3, 1), "and ends on schedule")?;
    be::eq!(be::ok!(civil_from_days(-25_509), "1900-02-28")?, (1900, 2, 28), "1900 keeps February at 28 days")?;
    be::eq!(be::ok!(civil_from_days(-25_508), "1900-03-01")?, (1900, 3, 1), "and turns the page on the first")?;
    be::eq!(be::ok!(civil_from_days(47_540), "2100-02-28")?, (2100, 2, 28), "2100 does too")?;
    be::eq!(be::ok!(civil_from_days(0), "the epoch day")?, (1970, 1, 1), "1970-01-01 stands where the count starts")?;
    be::eq!(be::ok!(civil_from_days(-1), "the day before")?, (1969, 12, 31), "and the day before is December's last")?;
    Ok(())
}

/// A moment read from the wire lands on the epoch milliseconds the API means, and every answer writes back
/// as the text it was read from: the epoch, a March first across the century skips, the last instant of a
/// leap day, the contract's own example, and one step before the epoch.
///
/// Mutation this catches: the March shift in `days_from_civil` dropped (2000-03-01 and the leap day drift);
/// a field read at the wrong position.
#[test]
fn epoch_ms_reads_the_wire_form() -> erris::Result<()> {
    let cases = [
        ("1970-01-01T00:00:00.000Z", 0),
        ("2000-03-01T00:00:00.000Z", 951_868_800_000),
        ("2024-02-29T23:59:59.999Z", 1_709_251_199_999),
        ("2026-12-17T08:00:00.123Z", 1_797_494_400_123),
        ("1969-12-31T23:59:59.999Z", -1),
    ];
    for (text, wanted) in cases {
        let ms = be::ok!(epoch_ms(text), "the moment is read")?;
        be::eq!(ms, wanted, "`{text}` reads as the epoch milliseconds it names")?;
        be::eq!(be::ok!(iso_utc(ms), "the answer writes back")?.as_str(), text, "and writes back as it was written")?;
    }
    Ok(())
}

/// Everything that is not the API's own form is refused with `InvalidDate`: a day the calendar does not
/// have, an hour or minute out of range, a missing or misplaced separator, an offset, a sign.
///
/// Mutation this catches: the write-back check removed (a 29th of February in a common year, an hour 24
/// accepted); a separator unchecked.
#[test]
fn epoch_ms_refuses_anything_else() -> erris::Result<()> {
    for bad in [
        "2026-02-29T00:00:00.000Z",
        "1900-02-29T00:00:00.000Z",
        "2026-04-31T00:00:00.000Z",
        "2026-12-17T24:00:00.000Z",
        "2026-12-17T08:60:00.000Z",
        "2026-13-01T00:00:00.000Z",
        "2026-12-00T00:00:00.000Z",
        "2026-12-17T08:00:00Z",
        "2026-12-17T08:00:00.123+00:00",
        "2026-12-17 08:00:00.123Z",
        "+026-12-17T08:00:00.123Z",
        "",
    ] {
        let outcome = epoch_ms(bad).into_std();
        let report = be::err!(outcome, "`{bad}` is refused")?;
        be::sure!(report.unwrap_ref::<InvalidDate>().is_some(), "and the report holds InvalidDate: {bad}")?;
    }
    Ok(())
}

/// A domain refusal answers the registry code its variant names, with a message that repeats the id or the
/// limit — the part a web client branches on and the parts it shows a member.
///
/// Mutation this catches: a variant mapped to the wrong code (the web would branch wrong) or the message
/// losing the id (a maintainer reading the envelope learns nothing).
#[test]
fn classify_names_the_code_each_refusal_earns() -> erris::Result<()> {
    let id = PageId::generate();
    let thread = model::id::ThreadId::generate();
    let comment = model::id::CommentId::generate();
    let thread_named = format!("comment thread {thread}");
    let member = model::id::UserId::generate();
    let member_named = format!("member {member} does not exist");
    let comment_named = format!("comment {comment} does not exist");
    let comment_owned = format!("comment {comment} belongs to another member");
    let cases: Vec<(pages::Error, ErrorCode, &str)> = vec![
        (pages::Error::NotFound(id), ErrorCode::not_found, "does not exist"),
        (pages::Error::Cycle, ErrorCode::page_cycle, "descendant"),
        (pages::Error::Trashed(id), ErrorCode::page_trashed, "trash"),
        (pages::Error::NotASibling(id), ErrorCode::not_found, "not a child of the parent named"),
        (pages::Error::NoThread(thread), ErrorCode::not_found, &thread_named),
        (pages::Error::NoComment(comment), ErrorCode::not_found, &comment_named),
        (pages::Error::NoMember(member), ErrorCode::not_found, &member_named),
        (pages::Error::CommentInvalid("that is no block id"), ErrorCode::comment_invalid, "no block id"),
        (pages::Error::NotYourComment(comment), ErrorCode::comment_not_yours, &comment_owned),
    ];
    for (domain, code, needle) in cases {
        let failure = classify(domain.into());
        be::eq!(*failure.code(), code, "a refusal answers its code")?;
        let message = match failure.message() {
            Some(message) => message.to_string(),
            None => String::new(),
        };
        be::contains!(&message, needle, "and the message carries `{needle}`")?;
    }
    let failure = classify(InvalidDate("x".into()).into());
    be::eq!(*failure.code(), ErrorCode::invalid_date, "a moment written wrong answers its own code")?;
    let message = match failure.message() {
        Some(message) => message.to_string(),
        None => String::new(),
    };
    be::contains!(&message, "\"x\"", "and the message repeats the text it refused")?;
    Ok(())
}

/// A failure no domain error explains is the server's own: `internal_error`, whatever operation asked — and
/// a code the operation did not declare narrows to `internal_error` too, with the raised code kept in its
/// `meta` for whoever reads the envelope.
///
/// Mutation this catches: narrowing that answers the raised code anyway (the operation would break its
/// declared `@throws` to the web) or that loses the meta entry (the gap becomes invisible).
#[test]
fn a_code_beyond_the_declaration_narrows_to_internal() -> erris::Result<()> {
    let reported: erris::Result<i64> = erris::Result::Err(erris::report!("a failure with no domain error"));
    let plain = answered::<i64, PagesServiceGetCodes>(reported);
    let failure = be::some!(plain.err(), "a plain report is still a failure")?;
    be::eq!(failure.code().as_str(), "internal_error", "what no domain explains is the server's own")?;

    let cycle: erris::Result<i64> = erris::Result::Err(pages::Error::Cycle.into());
    let undeclared = answered::<i64, PagesServiceRestoreCodes>(cycle);
    let failure = be::some!(undeclared.err(), "a cycle is still a failure")?;
    be::eq!(
        failure.code().as_str(),
        "internal_error",
        "restore declares no cycle, so the answer is the undeclared code"
    )?;
    let meta = be::some!(failure.meta().cloned(), "the raised code rides the meta")?;
    let told = serde_json::to_string(&serde_json::Value::Object(meta)).unwrap_or_default();
    be::contains!(&told, "page_cycle", "and it says what was actually raised")?;
    Ok(())
}

/// A `table` block carrying `grid`, every other field absent, as the wire delivers one.
fn table_block(grid: PageTableInput) -> PageBlockInput {
    PageBlockInput {
        r#type: "table".to_owned(),
        indent: 0,
        html: String::new(),
        checked: None,
        open: None,
        toggle: None,
        wrap: None,
        mview: None,
        set: None,
        lang: None,
        icon: None,
        color: None,
        src: None,
        name: None,
        align: None,
        page: None,
        size: None,
        width: None,
        height: None,
        desc: None,
        thumb: None,
        col: None,
        colw: None,
        table: Some(grid),
        from: None,
    }
}

/// A grid of `cols` and `rows`, with no header row or column.
fn grid_of(cols: Vec<PageTableColumnInput>, rows: Vec<PageTableRowInput>) -> PageTableInput {
    PageTableInput { hrow: None, hcol: None, cols, rows }
}

/// A column of `width` and `color`.
fn column(width: Option<f64>, color: Option<&str>) -> PageTableColumnInput {
    PageTableColumnInput { width, color: color.map(str::to_owned) }
}

/// A row of `color` and `cells`.
fn row(color: Option<&str>, cells: Vec<PageTableCellInput>) -> PageTableRowInput {
    PageTableRowInput { color: color.map(str::to_owned), cells }
}

/// A cell of `html` and `color`.
fn cell(html: &str, color: Option<&str>) -> PageTableCellInput {
    PageTableCellInput { html: html.to_owned(), color: color.map(str::to_owned) }
}

/// The blocks `blocks_of` makes of the one table carrying `grid`, or its refusal as a report.
fn converted(grid: PageTableInput) -> erris::Result<Vec<collab::NewBlock>> {
    match blocks_of(&[table_block(grid)]) {
        std::result::Result::Ok(blocks) => erris::Result::Ok(blocks),
        std::result::Result::Err(refusal) => erris::Result::Err(erris::report!(refusal)),
    }
}

/// The API's grid reaches the room whole: `blocks_of` turns a table block into the `collab::NewTable` the room
/// writes, every cell's html, every colour (column, row, cell), the width set and the one left automatic, `hrow`
/// true and `hcol` false, the rows in their order.
///
/// Mutation this catches: a cell's html emptied or a cell dropped; a colour (column, row, cell) dropped; a width
/// dropped; `hrow` or `hcol` read wrong; a row dropped or reordered. Any of them lets *Move to* remove a source
/// whose target holds an emptied grid.
#[test]
fn a_table_converts_to_the_grid_the_room_writes() -> erris::Result<()> {
    let grid = PageTableInput {
        hrow: Some(true),
        hcol: None,
        cols: vec![column(Some(240.0), Some("blue")), column(None, None)],
        rows: vec![
            row(Some("red"), vec![cell("<b>a</b>", Some("green")), cell("b", None)]),
            row(None, vec![cell("c", None), cell("", None)]),
        ],
    };
    let blocks = converted(grid)?;
    be::eq!(blocks.len(), 1, "one block in, one block out")?;
    let block = be::some!(blocks.first(), "the table block")?;
    let wanted = collab::NewTable {
        hrow: true,
        hcol: false,
        cols: vec![
            collab::NewColumn { width: Some(240.0), color: Some("blue".to_owned()) },
            collab::NewColumn { width: None, color: None },
        ],
        rows: vec![
            collab::NewRow {
                color: Some("red".to_owned()),
                cells: vec![
                    collab::NewCell { html: "<b>a</b>".to_owned(), color: Some("green".to_owned()) },
                    collab::NewCell { html: "b".to_owned(), color: None },
                ],
            },
            collab::NewRow {
                color: None,
                cells: vec![
                    collab::NewCell { html: "c".to_owned(), color: None },
                    collab::NewCell { html: String::new(), color: None },
                ],
            },
        ],
    };
    be::eq!(&block.table, &Some(wanted), "the grid the room writes is the grid the API sent")?;
    Ok(())
}

/// A table of contents reaches the room with its type alone: `blocks_of` takes a `toc` with no grid and no field,
/// and refuses a type one letter past it.
///
/// Mutation this catches: `toc` left out of the editor's types — *Move to* and a block dropped on a page fail
/// with "failed" for a page holding a table of contents; the type check loosened to a prefix.
#[test]
fn a_table_of_contents_converts_with_its_type_alone() -> erris::Result<()> {
    let toc = PageBlockInput { r#type: "toc".to_owned(), table: None, ..table_block(grid_of(Vec::new(), Vec::new())) };
    let blocks = match blocks_of(&[toc]) {
        std::result::Result::Ok(blocks) => blocks,
        std::result::Result::Err(refusal) => return Err(erris::report!(refusal)),
    };
    let block = be::some!(blocks.first(), "the table of contents")?;
    be::eq!(block.kind.as_str(), "toc", "its type")?;
    be::sure!(block.fields.is_empty(), "no field")?;
    be::sure!(block.table.is_none(), "no grid")?;
    let tocx =
        PageBlockInput { r#type: "tocx".to_owned(), table: None, ..table_block(grid_of(Vec::new(), Vec::new())) };
    be::sure!(blocks_of(&[tocx]).is_err(), "an unknown type is refused")?;
    Ok(())
}

/// A breadcrumb reaches the room with its type alone: `blocks_of` takes a `breadcrumb` with no grid and no field,
/// and refuses a type one letter short of it.
///
/// Mutation this catches: `breadcrumb` left out of the editor's types — *Move to* and a block dropped on a page fail
/// with "failed" for a page holding a breadcrumb; the type check loosened to a prefix.
#[test]
fn a_breadcrumb_converts_with_its_type_alone() -> erris::Result<()> {
    let crumb =
        PageBlockInput { r#type: "breadcrumb".to_owned(), table: None, ..table_block(grid_of(Vec::new(), Vec::new())) };
    let blocks = match blocks_of(&[crumb]) {
        std::result::Result::Ok(blocks) => blocks,
        std::result::Result::Err(refusal) => return Err(erris::report!(refusal)),
    };
    let block = be::some!(blocks.first(), "the breadcrumb")?;
    be::eq!(block.kind.as_str(), "breadcrumb", "its type")?;
    be::sure!(block.fields.is_empty(), "no field")?;
    be::sure!(block.table.is_none(), "no grid")?;
    let short =
        PageBlockInput { r#type: "breadcrum".to_owned(), table: None, ..table_block(grid_of(Vec::new(), Vec::new())) };
    be::sure!(blocks_of(&[short]).is_err(), "an unknown type is refused")?;
    Ok(())
}

/// A block of `kind` with no grid and every field absent, as the wire delivers one.
fn plain_block(kind: &str) -> PageBlockInput {
    PageBlockInput { r#type: kind.to_owned(), table: None, ..table_block(grid_of(Vec::new(), Vec::new())) }
}

/// The one block `blocks_of` makes of `block`, or its refusal as a report.
fn one_block(block: PageBlockInput) -> erris::Result<collab::NewBlock> {
    let blocks = match blocks_of(&[block]) {
        std::result::Result::Ok(blocks) => blocks,
        std::result::Result::Err(refusal) => return Err(erris::report!(refusal)),
    };
    let first = be::some!(blocks.into_iter().next(), "one block out")?;
    Ok(first)
}

/// The six new types reach the room, a bookmark with its address, title, description, picture and small icon, a PDF
/// with its height, each field under the editor's name and with its value as sent.
///
/// Mutation this catches: one of `equation`, `video`, `audio`, `pdf`, `bookmark`, `embed` left out of the editor's
/// types (a page holding it cannot be moved or copied to); `desc`, `thumb` or `height` not passed on.
#[test]
fn the_new_blocks_convert_with_their_fields() -> erris::Result<()> {
    for kind in ["equation", "video", "audio", "pdf", "bookmark", "embed"] {
        let block = one_block(plain_block(kind))?;
        be::eq!(block.kind.as_str(), kind, "{kind} is a type the editor knows")?;
    }
    let thumb = format!("asset:{}", "0a".repeat(32));
    let bookmark = PageBlockInput {
        src: Some("https://example.com".to_owned()),
        name: Some("Example".to_owned()),
        desc: Some("A page".to_owned()),
        thumb: Some(thumb.clone()),
        icon: Some(format!("asset:{}", "b".repeat(64))),
        ..plain_block("bookmark")
    };
    let written = one_block(bookmark)?;
    let field = |name: &str| written.fields.iter().find(|(key, _)| key == name).map(|(_, value)| value.clone());
    be::eq!(field("desc"), Some(collab::Field::Text("A page".to_owned())), "the description")?;
    be::eq!(field("thumb"), Some(collab::Field::Text(thumb)), "the picture")?;
    be::eq!(field("src"), Some(collab::Field::Text("https://example.com".to_owned())), "the address")?;
    let pdf = one_block(PageBlockInput { height: Some(640.0), ..plain_block("pdf") })?;
    let height = pdf.fields.iter().find(|(key, _)| key == "height").map(|(_, value)| value.clone());
    be::eq!(height, Some(collab::Field::Number(640.0)), "the height")?;
    Ok(())
}

/// `blocks_of` refuses a card field the editor could not keep, each beside its edge admitted, and names the block's
/// place: a height of 119 and 2001 refused, 120 and 2000 kept, 300.5 and a non-finite one refused; a description of
/// 2001 characters refused and 2000 kept (counted in characters, not bytes); a picture of another shape refused (63
/// digits, an upper-case digit, a web address) and an uploaded file's address kept.
///
/// Mutation this catches: a limit off by one or deleted; the whole-number check dropped; the description counted in
/// bytes; the picture's shape left unchecked, its length or its case.
#[test]
fn a_card_field_out_of_its_bounds_is_refused() -> erris::Result<()> {
    for height in [120.0, 2000.0] {
        be::ok!(one_block(PageBlockInput { height: Some(height), ..plain_block("embed") }), "{height} is kept")?;
    }
    for height in [119.0, 2001.0, 300.5, f64::NAN, f64::INFINITY] {
        let refused = blocks_of(&[plain_block("p"), PageBlockInput { height: Some(height), ..plain_block("embed") }]);
        let refusal = be::err!(refused, "{height} is refused")?;
        be::contains!(&refusal, "block 2", "the refusal names the block's place")?;
    }
    let long = "é".repeat(2000);
    be::ok!(one_block(PageBlockInput { desc: Some(long.clone()), ..plain_block("bookmark") }), "2000 characters")?;
    let longer = format!("{long}x");
    let refused = blocks_of(&[PageBlockInput { desc: Some(longer), ..plain_block("bookmark") }]);
    be::contains!(&be::err!(refused, "2001 characters")?, "block 1", "the place")?;
    let digits = "c".repeat(64);
    be::ok!(one_block(PageBlockInput { thumb: Some(format!("asset:{digits}")), ..plain_block("bookmark") }), "kept")?;
    for thumb in
        [format!("asset:{}", "c".repeat(63)), format!("asset:{}C", "c".repeat(63)), "https://x/y.png".to_owned()]
    {
        let refused = blocks_of(&[PageBlockInput { thumb: Some(thumb.clone()), ..plain_block("bookmark") }]);
        be::contains!(&be::err!(refused, "{thumb} is refused")?, "block 1", "the place")?;
    }
    Ok(())
}

/// `blocks_of` refuses a table the editor could not hold, each limit beside its edge admitted: 1001 rows
/// refused and 1000 kept; a column 1200.5 px wide refused and 1200 kept; 59.5 px refused and 60 kept; a column
/// colour and a row colour the editor does not know refused.
///
/// Mutation this catches: each limit off by one or deleted (the row count, the widest and the narrowest width);
/// a column or row colour left unchecked.
#[test]
fn table_of_refuses_what_the_editor_cannot_hold() -> erris::Result<()> {
    let rows = |count: usize| (0..count).map(|_| row(None, Vec::new())).collect::<Vec<_>>();
    let refused = [
        ("1001 rows", grid_of(Vec::new(), rows(1001))),
        ("a column 1200.5 px wide", grid_of(vec![column(Some(1200.5), None)], Vec::new())),
        ("a column 59.5 px wide", grid_of(vec![column(Some(59.5), None)], Vec::new())),
        ("a column coloured teal", grid_of(vec![column(None, Some("teal"))], Vec::new())),
        ("a row coloured teal", grid_of(Vec::new(), vec![row(Some("teal"), Vec::new())])),
    ];
    for (case, grid) in refused {
        let outcome = converted(grid);
        be::sure!(outcome.is_err(), "{case} is refused")?;
    }
    let admitted = [
        ("1000 rows", grid_of(Vec::new(), rows(1000))),
        ("a column 1200 px wide", grid_of(vec![column(Some(1200.0), None)], Vec::new())),
        ("a column 60 px wide", grid_of(vec![column(Some(60.0), None)], Vec::new())),
    ];
    for (case, grid) in admitted {
        be::ok!(converted(grid), "{case} is kept")?;
    }
    Ok(())
}

/// A diagram's view reaches the room under the editor's name, each of the three kept as sent, and any other refused
/// with the block's place; absent, no field is written.
///
/// Mutation this catches: `mview` not passed on (a diagram moved to another page shown as it was never chosen); the
/// value left unchecked (a peer's `loose` stored); one of the three refused; an absent view written as a field.
#[test]
fn a_diagram_view_is_kept_and_an_unknown_one_refused() -> erris::Result<()> {
    for shown in ["code", "split", "preview"] {
        let block = one_block(PageBlockInput { mview: Some(shown.to_owned()), ..plain_block("code") })?;
        let field = block.fields.iter().find(|(key, _)| key == "mview").map(|(_, value)| value.clone());
        be::eq!(field, Some(collab::Field::Text(shown.to_owned())), "{shown} is kept")?;
    }
    let plain = one_block(plain_block("code"))?;
    be::sure!(!plain.fields.iter().any(|(key, _)| key == "mview"), "an absent view writes no field")?;
    for shown in ["both", "Preview", ""] {
        let refused =
            blocks_of(&[plain_block("p"), PageBlockInput { mview: Some(shown.to_owned()), ..plain_block("code") }]);
        be::contains!(&be::err!(refused, "`{shown}` is refused")?, "block 2", "the refusal names the block's place")?;
    }
    Ok(())
}

/// A block's column and share reach the room under the editor's names as sent, a share of 1 as no field; a column
/// that is not `<row>/<column>` of 1 to 16 `a-z0-9` each, and a share outside 0.1 to 10 or finer than a thousandth, are
/// refused with the block's place.
///
/// Mutation this catches: `col` or `colw` not passed on (a row moved to another page landing as one column under
/// another); either left unchecked (a peer's `R/A` or `x/` stored, a share of 0 or 1e9 stored); the bounds made
/// exclusive (0.1 or 10 refused); a share of 1 written as a field.
#[test]
fn a_column_and_its_share_are_kept_and_malformed_ones_refused() -> erris::Result<()> {
    let block = one_block(PageBlockInput { col: Some("r1/a".to_owned()), colw: Some(2.5), ..plain_block("p") })?;
    let field = |key: &str| block.fields.iter().find(|(name, _)| name == key).map(|(_, value)| value.clone());
    be::eq!(field("col"), Some(collab::Field::Text("r1/a".to_owned())), "the column is kept")?;
    be::eq!(field("colw"), Some(collab::Field::Number(2.5)), "the share is kept")?;
    for share in [0.1, 10.0, 1.234] {
        let kept = one_block(PageBlockInput { col: Some("r/a".to_owned()), colw: Some(share), ..plain_block("p") });
        be::ok!(kept, "a share of {share} is kept")?;
    }
    let even = one_block(PageBlockInput { col: Some("r/a".to_owned()), colw: Some(1.0), ..plain_block("p") })?;
    be::sure!(!even.fields.iter().any(|(key, _)| key == "colw"), "a share of 1 writes no field")?;
    let longest = format!("{}/{}", "a".repeat(16), "0".repeat(16));
    be::ok!(one_block(PageBlockInput { col: Some(longest), ..plain_block("p") }), "16 characters each are kept")?;
    let too_long = format!("{}/a", "a".repeat(17));
    for col in ["R/a", "r/", "/a", "ra", "r/a/b", "r-1/a", too_long.as_str()] {
        let refused = blocks_of(&[plain_block("p"), PageBlockInput { col: Some(col.to_owned()), ..plain_block("p") }]);
        be::contains!(&be::err!(refused, "`{col}` is refused")?, "block 2", "the refusal names the block's place")?;
    }
    for share in [0.0, 0.09, 10.001, 1.0005, f64::NAN, f64::INFINITY] {
        let refused = blocks_of(&[plain_block("p"), PageBlockInput { colw: Some(share), ..plain_block("p") }]);
        be::contains!(&be::err!(refused, "a share of {share} is refused")?, "block 2", "the refusal names the place")?;
    }
    Ok(())
}

/// A database block (D-052) reaches the room with the database it opens, and one naming none is refused with its
/// place, while a sub-page block keeps what it was admitted with.
///
/// Mutation this catches: `database` left out of the editor's types (a page holding one could not be moved or copied
/// to); its `page` not passed on; a database block with no `page` admitted (it would show nothing).
#[test]
fn a_database_block_converts_with_its_database_and_needs_one() -> erris::Result<()> {
    let database = uuid::Uuid::from_u128(0xdb);
    let block = one_block(PageBlockInput { page: Some(database), ..plain_block("database") })?;
    be::eq!(block.kind.as_str(), "database", "database is a type the editor knows")?;
    let page = block.fields.iter().find(|(key, _)| key == "page").map(|(_, value)| value.clone());
    be::eq!(page, Some(collab::Field::Text(database.to_string())), "the database it opens")?;
    let refused = blocks_of(&[plain_block("p"), plain_block("database")]);
    let refusal = be::some!(refused.err(), "a database block naming no database is refused")?;
    be::contains!(&refusal, "block 2", "naming its place")?;
    be::ok!(one_block(plain_block("page")), "a sub-page block is admitted as before")?;
    Ok(())
}

/// A database block's place among its database's views (D-056) reaches the room under the editor's name as sent; one
/// that is no id's shape, or on another type, is refused with the block's place; absent, no field is written.
///
/// Mutation this catches: `set` not passed on (a block moved to another page shows the database's own views instead of
/// its own); the shape left unchecked (a peer's `a b` stored); a `set` admitted on a paragraph; an absent one written.
#[test]
fn a_database_blocks_place_is_kept_and_a_wrong_one_refused() -> erris::Result<()> {
    let database = Some(uuid::Uuid::from_u128(0xdb));
    let set = "Ab3_-xYz09Qw";
    let block = one_block(PageBlockInput { page: database, set: Some(set.to_owned()), ..plain_block("database") })?;
    let field = block.fields.iter().find(|(key, _)| key == "set").map(|(_, value)| value.clone());
    be::eq!(field, Some(collab::Field::Text(set.to_owned())), "the place is kept")?;
    let plain = one_block(PageBlockInput { page: database, ..plain_block("database") })?;
    be::sure!(!plain.fields.iter().any(|(key, _)| key == "set"), "an absent place writes no field")?;
    be::ok!(one_block(PageBlockInput { page: database, set: Some("a".repeat(64)), ..plain_block("database") }), "64")?;
    for wrong in [String::new(), "a b".to_owned(), "a".repeat(65), "é".to_owned()] {
        let refused = blocks_of(&[
            plain_block("p"),
            PageBlockInput { page: database, set: Some(wrong.clone()), ..plain_block("database") },
        ]);
        be::contains!(&be::err!(refused, "`{wrong}` is refused")?, "block 2", "the refusal names the block's place")?;
    }
    let on_text = blocks_of(&[PageBlockInput { set: Some(set.to_owned()), ..plain_block("p") }]);
    be::contains!(&be::err!(on_text, "a place on a paragraph is refused")?, "block 1", "naming it")?;
    Ok(())
}
