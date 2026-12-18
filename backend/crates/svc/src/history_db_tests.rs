//! `HistoryService` over a real PostgreSQL, through the same router a browser hits: the session guard, the
//! JSON envelope, the declared codes. The edits are appended straight through the journal, the way the page's
//! room appends them, so the list and the read see exactly what a co-edited page leaves behind. They carry
//! `#[ignore = "database"]` and run under `just test-db`.

use crate::pages_db_tests::{call, code_of, data_of, member, state_on};
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use erris::be;
use erris::prelude::*;
use model::id::PageId;
use model::journal::{EditMeta, Journal};
use serde_json::{Value, json};
use sqlx::PgPool;
use testkit::Database;
use yrs::updates::decoder::Decode;
use yrs::{Doc, GetString, Text, Transact, Update};

/// A real `yrs` update (v1) of client `client` replacing the whole root `title` with `title`: the update a
/// member's browser sends when they retype the page's title, over a document that already holds `prior`.
/// The root is taken before the write transaction opens — `Doc::get_or_insert_text` takes a transaction of
/// its own and would deadlock beside a live one.
fn retitled(client: u64, prior: &[Vec<u8>], title: &str) -> erris::Result<Vec<u8>> {
    let doc = Doc::with_client_id(client);
    let text = doc.get_or_insert_text("title");
    for update in prior {
        let decoded = be::ok!(Update::decode_v1(update), "the earlier update decodes")?;
        let applied = doc.transact_mut().apply_update(decoded);
        be::ok!(applied, "the earlier update applies")?;
    }
    let mut txn = doc.transact_mut();
    let held = text.len(&txn);
    text.remove_range(&mut txn, 0, held);
    text.push(&mut txn, title);
    Ok(txn.encode_update_v1())
}

/// The root `title` one answered update holds once applied to an empty document.
fn title_of(update: &[u8]) -> erris::Result<String> {
    let doc = Doc::new();
    let text = doc.get_or_insert_text("title");
    let decoded = be::ok!(Update::decode_v1(update), "the answered update decodes")?;
    let applied = doc.transact_mut().apply_update(decoded);
    be::ok!(applied, "the answered update applies")?;
    Ok(text.get_string(&doc.transact()))
}

/// Ages the page's newest version — both bounds of its times `mins` minutes back. The pause that closes a
/// version reads the database's clock, so a test moves the times instead of sleeping.
async fn age(pool: &PgPool, page: PageId, mins: i32) -> erris::Result<()> {
    sqlx::query(
        "UPDATE versions SET first_at = first_at - make_interval(mins => $2), \
         last_at = last_at - make_interval(mins => $3) \
         WHERE page_id = $1 AND last_seq = (SELECT max(last_seq) FROM versions WHERE page_id = $1)",
    )
    .bind(page.0)
    .bind(mins)
    .bind(mins)
    .execute(pool)
    .await?;
    Ok(())
}

/// Appends one edit of `author` to the page's journal, with its title copy — the way the page's room does.
async fn edit(
    state: &crate::State,
    page: PageId,
    author: model::id::UserId,
    update: &[u8],
    title: &str,
) -> erris::Result<()> {
    state.rooms.journal().append(page, author, update, EditMeta { title: Some(title), ..EditMeta::default() }).await
}

/// A number the answer carries under `field`, or a refusal naming what it carried instead.
fn number(value: &Value, field: &str) -> erris::Result<i64> {
    let found = value.get(field).and_then(Value::as_i64);
    be::some!(found, "the answer carries `{field}` as a number: {value}")
}

/// The authors of one answered version, by display name, in the order the answer gave them.
fn author_names(version: &Value) -> erris::Result<Vec<String>> {
    let authors =
        be::some!(version.get("authors").and_then(Value::as_array), "a version answers its authors: {version}")?;
    let mut names: Vec<String> = Vec::new();
    for author in authors {
        let name = be::some!(author.get("name").and_then(Value::as_str), "an author answers a name: {author}")?;
        names.push(name.to_owned());
    }
    Ok(names)
}

/// The `versions` of one list answer, newest first as the answer gave them.
fn versions_of(data: &Value) -> erris::Result<Vec<Value>> {
    let versions =
        be::some!(data.get("versions").and_then(Value::as_array), "the answer carries its versions: {data}")?;
    Ok(versions.clone())
}

/// The list and the get both refuse a browser that came without a session — `401` and the guard's
/// `unauthorized` code — before either reads the body.
///
/// Mutation this catches: `@auth` dropped from the service — a signed-out stranger would read any page's
/// whole history.
#[tokio::test]
#[ignore = "database"]
async fn history_refuses_a_browser_without_a_session() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let no_page = PageId::generate().0.to_string();
    for (path, body) in [
        ("/v1/api/pages/page/version/list", json!({"id": no_page})),
        ("/v1/api/pages/page/version/get", json!({"id": no_page, "seq": 1})),
    ] {
        let (status, envelope) = be::ok!(call(&state, path, None, body).await, "the guard answers")?;
        be::eq!(status, axum::http::StatusCode::UNAUTHORIZED, "`{path}` refuses the anonymous")?;
        be::eq!(code_of(&envelope)?.as_str(), "unauthorized", "and names the guard's code")?;
    }
    Ok(())
}

/// The list of a page the tree does not know answers the registry's `not_found` — not an empty list, which
/// would tell a caller a vanished page still has an empty history.
///
/// Mutation this catches: the page check dropped from `list`, so a missing page answered an empty list and a
/// caller could not tell "gone" from "untouched".
#[tokio::test]
#[ignore = "database"]
async fn the_list_names_a_missing_page() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = be::ok!(member(pool, "missing-list").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, author, 1).await, "a live session")?;
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let nowhere = PageId::generate().0.to_string();
    let (status, envelope) = be::ok!(
        call(&state, "/v1/api/pages/page/version/list", Some(token.as_str()), json!({"id": nowhere})).await,
        "the list answers",
    )?;
    be::eq!(status, axum::http::StatusCode::OK, "a refusal the logic reached answers 200")?;
    be::eq!(code_of(&envelope)?.as_str(), "not_found", "and names the page's absence")?;
    Ok(())
}

/// The list reads newest first, one entry per version: the numbers name the run's last and first edit, the
/// authors ride along by name in the order they entered the run, the times arrive ISO-8601 UTC to the
/// millisecond, and everything a plain run carries nothing of — a name, a restore, a `next` — is absent.
///
/// Mutation this catches: the list ordering oldest first; the authors' names not joined from the users row;
/// `seq` taken from `first_seq` instead of the run's last edit.
#[tokio::test]
#[ignore = "database"]
async fn the_list_reads_newest_first() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = be::ok!(member(pool, "Ann").await, "the first member")?;
    let bob = be::ok!(member(pool, "Bob").await, "the second member")?;
    let token = be::ok!(auth::session::issue(pool, ann, 1).await, "a live session")?;
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let page = be::ok!(pages::create(pool, ann, None, None).await, "a page")?;

    // Ann and Bob type in one run; the run is aged past the two-minute pause; Ann's next edit opens a second.
    let one = be::ok!(retitled(1, &[], "One"), "Ann's edit")?;
    be::ok!(edit(&state, page.id, ann, &one, "One").await, "the first edit is stored")?;
    let two = be::ok!(retitled(2, std::slice::from_ref(&one), "Two"), "Bob's edit")?;
    be::ok!(edit(&state, page.id, bob, &two, "Two").await, "the second edit is stored")?;
    be::ok!(age(pool, page.id, 3).await, "the run is aged past the pause")?;
    let prior = vec![one, two];
    let three = be::ok!(retitled(3, &prior, "Three"), "Ann's edit after the pause")?;
    be::ok!(edit(&state, page.id, ann, &three, "Three").await, "the third edit is stored")?;

    let (_, answer) = be::ok!(
        call(&state, "/v1/api/pages/page/version/list", Some(token.as_str()), json!({"id": page.id.0.to_string()}))
            .await,
        "the list answers",
    )?;
    let data = be::ok!(data_of(&answer), "and its versions")?;
    let versions = be::ok!(versions_of(&data), "two of them")?;
    be::eq!(versions.len(), 2, "the pause cut the three edits into two versions")?;
    let newest = be::some!(versions.first(), "the newest version stands")?;
    let older = be::some!(versions.get(1), "the older version stands")?;

    be::eq!(number(newest, "seq")?, 3, "the newest version is named by its last edit")?;
    be::eq!(number(newest, "first_seq")?, 3, "and its one edit is also its first")?;
    be::eq!(author_names(newest)?.as_slice(), ["Member Ann"], "the newest run has one author")?;
    be::eq!(number(older, "seq")?, 2, "the older run ends where the pause fell")?;
    be::eq!(number(older, "first_seq")?, 1, "and starts at the page's first edit")?;
    be::eq!(author_names(older)?.as_slice(), ["Member Ann", "Member Bob"], "both names, in the order they entered")?;

    for field in ["started_at", "ended_at"] {
        let told = be::some!(older.get(field).and_then(Value::as_str), "the version answers `{field}`: {older}")?;
        be::sure!(told.ends_with('Z') && told.contains('.'), "`{told}` is ISO-8601 UTC to the millisecond")?;
    }
    for field in ["restored_from", "name", "named_by", "named_at", "next"] {
        be::sure!(data.get(field).is_none() && newest.get(field).is_none(), "`{field}` is absent on a plain run")?;
    }
    Ok(())
}

/// A named version carries its name on the wire: the text, who gave it, and when — the three the index
/// stores together.
///
/// Mutation this catches: the name fields not mapped — the panel would show every version as unnamed.
#[tokio::test]
#[ignore = "database"]
async fn the_list_carries_names() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = be::ok!(member(pool, "Ann").await, "the author")?;
    let bob = be::ok!(member(pool, "Bob").await, "the namer")?;
    let token = be::ok!(auth::session::issue(pool, ann, 1).await, "a live session")?;
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let page = be::ok!(pages::create(pool, ann, None, None).await, "a page")?;
    let one = be::ok!(retitled(1, &[], "Draft"), "the one edit")?;
    be::ok!(edit(&state, page.id, ann, &one, "Draft").await, "and it is stored")?;
    sqlx::query(
        "UPDATE versions SET name = 'Draft', named_by = $2, named_at = now(), closed = true WHERE page_id = $1",
    )
    .bind(page.id.0)
    .bind(bob.0)
    .execute(pool)
    .await?;

    let (_, answer) = be::ok!(
        call(&state, "/v1/api/pages/page/version/list", Some(token.as_str()), json!({"id": page.id.0.to_string()}))
            .await,
        "the list answers",
    )?;
    let data = be::ok!(data_of(&answer), "and its versions")?;
    let versions = be::ok!(versions_of(&data), "one of them")?;
    be::eq!(versions.len(), 1, "the page's edits stand as one version")?;
    let only = be::some!(versions.first(), "the version stands")?;
    let named = be::some!(only.get("name").and_then(Value::as_str), "the version answers its name: {only}")?;
    be::eq!(named, "Draft", "and the name is the one it was given")?;
    let by = be::some!(only.get("named_by"), "the version answers who named it: {only}")?;
    let by_name = be::some!(by.get("name").and_then(Value::as_str), "and by name: {by}")?;
    be::eq!(by_name, "Member Bob", "the namer is the member the index names")?;
    let at = be::some!(only.get("named_at").and_then(Value::as_str), "and when: {only}")?;
    be::sure!(at.ends_with('Z'), "`{at}` is told in UTC")?;
    Ok(())
}

/// Fifty to an answer, no more: a history of fifty-two versions answers the newest fifty and a `next` to
/// read on from; the older rest answer with the last two and no `next` — the walk ends where the page's
/// first edit stands. A cut that leaves exactly fifty answers them all, and no `next`.
///
/// Mutation this catches: `next` off by one; the fifty-first version leaking into the answer; `next` set on
/// the last page, or on a full answer that is the last (`>` read as `>=`).
#[tokio::test]
#[ignore = "database"]
async fn the_list_pages_by_fifty() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = be::ok!(member(pool, "Paged-Ann").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, ann, 1).await, "a live session")?;
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let page = be::ok!(pages::create(pool, ann, None, None).await, "a page")?;
    // Fifty-two one-edit versions stand straight in the index: the list reads the index, not the edits.
    sqlx::query(
        "INSERT INTO versions (page_id, first_seq, last_seq, first_at, last_at, authors) \
         SELECT $1, n, n, now(), now(), ARRAY[$2::uuid] FROM generate_series(1, 52) n",
    )
    .bind(page.id.0)
    .bind(ann.0)
    .execute(pool)
    .await?;
    let id = page.id.0.to_string();

    let (_, answer) = be::ok!(
        call(&state, "/v1/api/pages/page/version/list", Some(token.as_str()), json!({"id": id.clone()})).await,
        "the first answer arrives",
    )?;
    let data = be::ok!(data_of(&answer), "and its versions")?;
    let versions = be::ok!(versions_of(&data), "of them")?;
    be::eq!(versions.len(), 50, "an answer carries fifty at most")?;
    let mut seqs: Vec<i64> = Vec::new();
    for version in &versions {
        seqs.push(be::ok!(number(version, "seq"), "a version answers its number")?);
    }
    let newest: Vec<i64> = (3..=52).rev().collect();
    be::eq!(seqs.as_slice(), newest.as_slice(), "the first answer holds 52 down to 3, newest first")?;
    be::eq!(number(&data, "next")?, 3, "and hands the `before` that reads on from 3")?;

    let (_, answer) = be::ok!(
        call(&state, "/v1/api/pages/page/version/list", Some(token.as_str()), json!({"id": id.clone(), "before": 3}))
            .await,
        "the older page arrives",
    )?;
    let data = be::ok!(data_of(&answer), "and its versions")?;
    let versions = be::ok!(versions_of(&data), "of them")?;
    let mut rest: Vec<i64> = Vec::new();
    for version in &versions {
        rest.push(be::ok!(number(version, "seq"), "a version answers its number")?);
    }
    be::eq!(rest.as_slice(), [2, 1].as_slice(), "the rest answer 2 and 1")?;
    be::sure!(data.get("next").is_none(), "the last page carries no `next`")?;

    // Exactly fifty older than the cut: a full answer that is also the last one.
    let (_, answer) = be::ok!(
        call(&state, "/v1/api/pages/page/version/list", Some(token.as_str()), json!({"id": id, "before": 51})).await,
        "the page of exactly fifty arrives",
    )?;
    let data = be::ok!(data_of(&answer), "and its versions")?;
    let versions = be::ok!(versions_of(&data), "of them")?;
    be::eq!(versions.len(), 50, "fifty versions stand before 51")?;
    be::sure!(data.get("next").is_none(), "and a full last page carries no `next` either")?;
    Ok(())
}

/// A page in the trash reads its history whole — the list answers its versions, and the get answers the page
/// at an edit — because the trash links straight to what it holds (D-012).
///
/// Mutation this catches: a standing check copied onto the reads — a trashed page's panel would answer
/// `page_trashed` while the trash itself still links to it.
#[tokio::test]
#[ignore = "database"]
async fn a_trashed_page_reads_its_history() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = be::ok!(member(pool, "Trashed-Ann").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, ann, 1).await, "a live session")?;
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let page = be::ok!(pages::create(pool, ann, None, None).await, "a page")?;
    let one = be::ok!(retitled(1, &[], "Kept"), "its one edit")?;
    be::ok!(edit(&state, page.id, ann, &one, "Kept").await, "and it is stored")?;
    be::ok!(pages::trash(pool, page.id, ann).await, "the page goes to the trash")?;

    let (_, answer) = be::ok!(
        call(&state, "/v1/api/pages/page/version/list", Some(token.as_str()), json!({"id": page.id.0.to_string()}))
            .await,
        "the list reads the trashed page",
    )?;
    let data = be::ok!(data_of(&answer), "and its versions")?;
    let versions = be::ok!(versions_of(&data), "of them")?;
    be::eq!(versions.len(), 1, "the trashed page answers its one version")?;
    let only = be::some!(versions.first(), "the version stands")?;
    be::eq!(number(only, "seq")?, 1, "standing at the page's first edit")?;

    let (_, answer) = be::ok!(
        call(
            &state,
            "/v1/api/pages/page/version/get",
            Some(token.as_str()),
            json!({"id": page.id.0.to_string(), "seq": 1}),
        )
        .await,
        "the get reads the trashed page",
    )?;
    let data = be::ok!(data_of(&answer), "and its document")?;
    let update = be::some!(data.get("update").and_then(Value::as_str), "the answer carries the page: {data}")?;
    let bytes = be::ok!(STANDARD.decode(update), "the update is base64 (standard)")?;
    let title = be::ok!(title_of(&bytes), "and the update holds the page")?;
    be::eq!(title.as_str(), "Kept", "the trashed page reads as it stood")?;
    Ok(())
}

/// The page at an edit is the page right after that edit — not before it, not at the head: edits "One" and
/// "Two" answer their own titles at one and two, and the answer echoes the number it read at. The update
/// is base64 with the standard alphabet and padding.
///
/// Mutation this catches: the page read through `seq - 1` (every version shows its predecessor) or at the
/// head (every version shows the newest page); a non-standard base64 alphabet the browser could not load.
#[tokio::test]
#[ignore = "database"]
async fn get_answers_the_page_at_each_edit() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = be::ok!(member(pool, "At-Ann").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, ann, 1).await, "a live session")?;
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let page = be::ok!(pages::create(pool, ann, None, None).await, "a page")?;
    let one = be::ok!(retitled(1, &[], "One"), "the first edit")?;
    be::ok!(edit(&state, page.id, ann, &one, "One").await, "and it is stored")?;
    let two = be::ok!(retitled(2, std::slice::from_ref(&one), "Two"), "the second edit")?;
    be::ok!(edit(&state, page.id, ann, &two, "Two").await, "and it is stored")?;

    for (seq, want) in [(1, "One"), (2, "Two")] {
        let (_, answer) = be::ok!(
            call(
                &state,
                "/v1/api/pages/page/version/get",
                Some(token.as_str()),
                json!({"id": page.id.0.to_string(), "seq": seq}),
            )
            .await,
            "the get answers at {seq}",
        )?;
        let data = be::ok!(data_of(&answer), "and its document")?;
        be::eq!(number(&data, "seq")?, seq, "the answer echoes the edit it read at")?;
        let update = be::some!(data.get("update").and_then(Value::as_str), "the answer carries the page: {data}")?;
        let bytes = be::ok!(STANDARD.decode(update), "the update is base64 (standard) at {seq}")?;
        let title = be::ok!(title_of(&bytes), "and the update holds a page at {seq}")?;
        be::eq!(title.as_str(), want, "the page reads right after edit {seq}")?;
    }
    Ok(())
}

/// Edit numbers the page's history does not hold — below its first edit, past its newest — and a page that
/// does not exist at all are all `not_found`; none of them answers an empty document a panel would open
/// blank.
///
/// Mutation this catches: the `None` from `load_through` answered as an empty document — a blank page where
/// the history says there should be one.
#[tokio::test]
#[ignore = "database"]
async fn get_names_numbers_the_history_lacks() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = be::ok!(member(pool, "Lack-Ann").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, ann, 1).await, "a live session")?;
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let page = be::ok!(pages::create(pool, ann, None, None).await, "a page")?;
    let one = be::ok!(retitled(1, &[], "One"), "its one edit")?;
    be::ok!(edit(&state, page.id, ann, &one, "One").await, "and it is stored")?;
    let two = be::ok!(retitled(2, std::slice::from_ref(&one), "Two"), "a second edit")?;
    be::ok!(edit(&state, page.id, ann, &two, "Two").await, "and it is stored")?;

    let id = page.id.0.to_string();
    let nowhere = PageId::generate().0.to_string();
    for (who, seq) in [(id.as_str(), 0), (id.as_str(), 3), (nowhere.as_str(), 1)] {
        let (_, envelope) = be::ok!(
            call(&state, "/v1/api/pages/page/version/get", Some(token.as_str()), json!({"id": who, "seq": seq})).await,
            "the get answers",
        )?;
        be::eq!(code_of(&envelope)?.as_str(), "not_found", "edit {seq} of {who} is no page the history holds")?;
    }
    Ok(())
}

/// The one version's name field of an answer, or a refusal naming what the answer carried instead.
fn field_text(value: &Value, field: &str) -> erris::Result<String> {
    let found = value.get(field).and_then(Value::as_str);
    be::some!(found.map(str::to_owned), "the answer carries `{field}` as text: {value}")
}

/// `version/name/set` answers the named version whole: the padded, broken name arrives folded and trimmed
/// as a title's copy is, with the caller as its namer and the moment told in UTC — and `version/list` shows
/// the same version carrying the same name.
///
/// Mutation this catches: the fold skipped — the panel shows a name with padding or a break in it; the list
/// not reading the name — the named version reads unnamed everywhere else.
#[tokio::test]
#[ignore = "database"]
async fn set_name_answers_the_named_version() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = be::ok!(member(pool, "Named-Ann").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, ann, 1).await, "a live session")?;
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let page = be::ok!(pages::create(pool, ann, None, None).await, "a page")?;
    let one = be::ok!(retitled(1, &[], "One"), "its one edit")?;
    be::ok!(edit(&state, page.id, ann, &one, "One").await, "and it is stored")?;
    let id = page.id.0.to_string();

    let (_, answer) = be::ok!(
        call(
            &state,
            "/v1/api/pages/page/version/name/set",
            Some(token.as_str()),
            json!({"id": id.clone(), "seq": 1, "name": " Sent\nto client "}),
        )
        .await,
        "the name answers",
    )?;
    let data = be::ok!(data_of(&answer), "and the named version")?;
    be::eq!(field_text(&data, "name")?.as_str(), "Sent to client", "the name arrives folded and trimmed")?;
    let by = be::some!(data.get("named_by"), "the version answers who named it: {data}")?;
    be::eq!(field_text(by, "name")?.as_str(), "Member Named-Ann", "the namer is the caller")?;
    let at = field_text(&data, "named_at")?;
    be::sure!(at.ends_with('Z'), "`{at}` is told in UTC")?;

    let (_, answer) = be::ok!(
        call(&state, "/v1/api/pages/page/version/list", Some(token.as_str()), json!({"id": id})).await,
        "the list answers",
    )?;
    let data = be::ok!(data_of(&answer), "and its versions")?;
    let versions = be::ok!(versions_of(&data), "one of them")?;
    let only = be::some!(versions.first(), "the version stands")?;
    be::eq!(field_text(only, "name")?.as_str(), "Sent to client", "the list reads the name the call gave")?;
    Ok(())
}

/// A blank name clears the version's: after "Draft" comes three spaces, and the answer — and the list —
/// carry no name, no namer and no time.
///
/// Mutation this catches: a blank stored — the version keeps a name no member can see.
#[tokio::test]
#[ignore = "database"]
async fn a_blank_name_clears() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = be::ok!(member(pool, "Cleared-Ann").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, ann, 1).await, "a live session")?;
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let page = be::ok!(pages::create(pool, ann, None, None).await, "a page")?;
    let one = be::ok!(retitled(1, &[], "One"), "its one edit")?;
    be::ok!(edit(&state, page.id, ann, &one, "One").await, "and it is stored")?;
    let id = page.id.0.to_string();

    let (_, answer) = be::ok!(
        call(
            &state,
            "/v1/api/pages/page/version/name/set",
            Some(token.as_str()),
            json!({"id": id.clone(), "seq": 1, "name": "Draft"}),
        )
        .await,
        "the name answers",
    )?;
    let data = be::ok!(data_of(&answer), "and the named version")?;
    be::eq!(field_text(&data, "name")?.as_str(), "Draft", "the version stands named")?;

    let (_, answer) = be::ok!(
        call(
            &state,
            "/v1/api/pages/page/version/name/set",
            Some(token.as_str()),
            json!({"id": id.clone(), "seq": 1, "name": "   "}),
        )
        .await,
        "the blank name answers",
    )?;
    let data = be::ok!(data_of(&answer), "and the cleared version")?;
    be::sure!(data.get("name").is_none(), "the answer carries no name: {data}")?;
    be::sure!(data.get("named_by").is_none(), "and no namer: {data}")?;

    let (_, answer) = be::ok!(
        call(&state, "/v1/api/pages/page/version/list", Some(token.as_str()), json!({"id": id})).await,
        "the list answers",
    )?;
    let data = be::ok!(data_of(&answer), "and its versions")?;
    let versions = be::ok!(versions_of(&data), "one of them")?;
    let only = be::some!(versions.first(), "the version stands")?;
    be::sure!(only.get("name").is_none(), "the list reads the version unnamed: {only}")?;
    Ok(())
}

/// A hundred characters fit a version's name and a hundred and one are refused — counting characters, not
/// bytes: the refused name is 202 bytes of `ё`. The version keeps the name it already had.
///
/// Mutation this catches: bytes counted instead of characters — a hundred `ё` refused; the limit off by one
/// (`>=`) — a hundred refused or a hundred and one stored.
#[tokio::test]
#[ignore = "database"]
async fn a_name_past_a_hundred_characters_is_refused() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = be::ok!(member(pool, "Long-Ann").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, ann, 1).await, "a live session")?;
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let page = be::ok!(pages::create(pool, ann, None, None).await, "a page")?;
    let one = be::ok!(retitled(1, &[], "One"), "its one edit")?;
    be::ok!(edit(&state, page.id, ann, &one, "One").await, "and it is stored")?;
    let id = page.id.0.to_string();

    let hundred = "ё".repeat(100);
    let (_, answer) = be::ok!(
        call(
            &state,
            "/v1/api/pages/page/version/name/set",
            Some(token.as_str()),
            json!({"id": id.clone(), "seq": 1, "name": hundred}),
        )
        .await,
        "the hundred-character name answers",
    )?;
    let data = be::ok!(data_of(&answer), "and the named version")?;
    be::eq!(field_text(&data, "name")?.as_str(), hundred.as_str(), "a hundred characters fit")?;

    let past = "ё".repeat(101);
    let (_, envelope) = be::ok!(
        call(
            &state,
            "/v1/api/pages/page/version/name/set",
            Some(token.as_str()),
            json!({"id": id.clone(), "seq": 1, "name": past}),
        )
        .await,
        "the hundred-and-first character answers",
    )?;
    be::eq!(code_of(&envelope)?.as_str(), "version_name_too_long", "the long name is refused by name")?;

    let (_, answer) = be::ok!(
        call(&state, "/v1/api/pages/page/version/list", Some(token.as_str()), json!({"id": id})).await,
        "the list answers",
    )?;
    let data = be::ok!(data_of(&answer), "and its versions")?;
    let versions = be::ok!(versions_of(&data), "one of them")?;
    let only = be::some!(versions.first(), "the version stands")?;
    be::eq!(field_text(only, "name")?.as_str(), hundred.as_str(), "and the version kept its name")?;
    Ok(())
}

/// A name is a write: a page in the trash refuses it with `page_trashed` — not `not_found`, and not the
/// calm answer of a page that stands — while its history still reads. A page the tree never knew, and an
/// edit number its history lacks, are both `not_found`.
///
/// Mutation this catches: the standing check skipped (3a) — the trashed page named; a trashed page answered
/// `not_found` — the caller told the page is gone while the trash still links to it.
#[tokio::test]
#[ignore = "database"]
async fn naming_refuses_a_trashed_page_and_missing_numbers() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = be::ok!(member(pool, "Refused-Ann").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, ann, 1).await, "a live session")?;
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let page = be::ok!(pages::create(pool, ann, None, None).await, "a page")?;
    let one = be::ok!(retitled(1, &[], "One"), "its one edit")?;
    be::ok!(edit(&state, page.id, ann, &one, "One").await, "and it is stored")?;
    let id = page.id.0.to_string();

    let set = "/v1/api/pages/page/version/name/set";
    let (_, envelope) = be::ok!(
        call(&state, set, Some(token.as_str()), json!({"id": id.clone(), "seq": 9, "name": "Draft"})).await,
        "the number the history lacks answers",
    )?;
    be::eq!(code_of(&envelope)?.as_str(), "not_found", "edit 9 of a one-edit page names nothing")?;

    be::ok!(pages::trash(pool, page.id, ann).await, "the page goes to the trash")?;
    let (_, envelope) = be::ok!(
        call(&state, set, Some(token.as_str()), json!({"id": id.clone(), "seq": 1, "name": "Draft"})).await,
        "the trashed page answers",
    )?;
    be::eq!(code_of(&envelope)?.as_str(), "page_trashed", "a trashed page refuses the name")?;

    let (_, answer) = be::ok!(
        call(&state, "/v1/api/pages/page/version/list", Some(token.as_str()), json!({"id": id})).await,
        "the list still reads the trashed page",
    )?;
    let data = be::ok!(data_of(&answer), "and its versions")?;
    let versions = be::ok!(versions_of(&data), "one of them")?;
    be::eq!(versions.len(), 1, "the refused name changed nothing")?;

    let nowhere = PageId::generate().0.to_string();
    let (_, envelope) = be::ok!(
        call(&state, set, Some(token.as_str()), json!({"id": nowhere, "seq": 1, "name": "Draft"})).await,
        "the page the tree lacks answers",
    )?;
    be::eq!(code_of(&envelope)?.as_str(), "not_found", "a missing page names nothing")?;
    Ok(())
}

/// `version/name/set` refuses a browser that came without a session — `401` and the guard's
/// `unauthorized` — before the handler reads the body.
///
/// Mutation this catches: the operation mounted outside the service's `@auth` — any stranger could rename
/// any page's versions.
#[tokio::test]
#[ignore = "database"]
async fn set_name_refuses_a_browser_without_a_session() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let no_page = PageId::generate().0.to_string();
    let (status, envelope) = be::ok!(
        call(&state, "/v1/api/pages/page/version/name/set", None, json!({"id": no_page, "seq": 1, "name": "Draft"}))
            .await,
        "the guard answers",
    )?;
    be::eq!(status, axum::http::StatusCode::UNAUTHORIZED, "the set refuses the anonymous")?;
    be::eq!(code_of(&envelope)?.as_str(), "unauthorized", "and names the guard's code")?;
    Ok(())
}

/// Bob restores Ann's page to its first edit through the wire: the page's room files it back as one new edit
/// authored by Bob — the caller's own session, never a field of the body — and the page reads as "One" again.
/// The restore is a version of its own, marked as the restore of edit 1, and the title copy follows it.
///
/// Mutation this catches: the author taken from anywhere but the session; the title copy not written; the
/// restore not filed as one.
#[tokio::test]
#[ignore = "database"]
async fn a_restore_through_the_wire_is_the_callers_own_version() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = be::ok!(member(pool, "Restore-Ann").await, "the page's author")?;
    let bob = be::ok!(member(pool, "Restore-Bob").await, "the member who restores")?;
    let bob_token = be::ok!(auth::session::issue(pool, bob, 1).await, "a live session")?;
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let page = be::ok!(pages::create(pool, ann, None, None).await, "a page")?;
    let one = be::ok!(retitled(1, &[], "One"), "the first edit")?;
    be::ok!(edit(&state, page.id, ann, &one, "One").await, "and it is stored")?;
    let two = be::ok!(retitled(2, std::slice::from_ref(&one), "Two"), "the second edit")?;
    be::ok!(edit(&state, page.id, ann, &two, "Two").await, "and it is stored")?;

    let (_, answer) = be::ok!(
        call(
            &state,
            "/v1/api/pages/page/version/restore",
            Some(bob_token.as_str()),
            json!({"id": page.id.0.to_string(), "seq": 1}),
        )
        .await,
        "the restore answers",
    )?;
    let data = be::ok!(data_of(&answer), "and what it did")?;
    let changed =
        be::some!(data.get("changed").and_then(Value::as_bool), "the answer says whether it changed: {data}")?;
    be::eq!(changed, true, "the page read as `Two`, so the restore stored an edit")?;

    let updates = be::ok!(state.rooms.journal().load(page.id).await, "the journal holds the edits")?;
    let replayed = collab::state_at(page.id, &updates)?;
    let title = be::ok!(title_of(&replayed), "and the replay holds the page")?;
    be::eq!(title.as_str(), "One", "the page reads as it did right after edit 1")?;

    let page_now = be::ok!(pages::get(pool, page.id).await, "the tree answers the page")?;
    be::eq!(page_now.title.as_str(), "One", "the title copy followed the restore")?;

    let (_, answer) = be::ok!(
        call(&state, "/v1/api/pages/page/version/list", Some(bob_token.as_str()), json!({"id": page.id.0.to_string()}))
            .await,
        "the list answers",
    )?;
    let data = be::ok!(data_of(&answer), "and its versions")?;
    let versions = be::ok!(versions_of(&data), "two of them")?;
    be::eq!(versions.len(), 2, "the restore is a version of its own beside the run")?;
    let newest = be::some!(versions.first(), "the newest version stands")?;
    be::eq!(number(newest, "seq")?, 3, "the restore is the page's third edit")?;
    be::eq!(number(newest, "first_seq")?, 3, "and opens its own version")?;
    be::eq!(number(newest, "restored_from")?, 1, "marked as the restore of edit 1")?;
    be::eq!(author_names(newest)?.as_slice(), ["Member Restore-Bob"], "and authored by the caller")?;
    Ok(())
}

/// Restoring a page that already reads as the version stores nothing: the second answer says `changed: false`,
/// and the page's edits stand at the count the first restore left them.
///
/// Mutation this catches: an empty edit stored as a version — a no-op restore would grow the history.
#[tokio::test]
#[ignore = "database"]
async fn restoring_again_changes_nothing() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = be::ok!(member(pool, "Again-Ann").await, "the page's author")?;
    let bob = be::ok!(member(pool, "Again-Bob").await, "the member who restores")?;
    let bob_token = be::ok!(auth::session::issue(pool, bob, 1).await, "a live session")?;
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let page = be::ok!(pages::create(pool, ann, None, None).await, "a page")?;
    let one = be::ok!(retitled(1, &[], "One"), "the first edit")?;
    be::ok!(edit(&state, page.id, ann, &one, "One").await, "and it is stored")?;
    let two = be::ok!(retitled(2, std::slice::from_ref(&one), "Two"), "the second edit")?;
    be::ok!(edit(&state, page.id, ann, &two, "Two").await, "and it is stored")?;
    let restore = "/v1/api/pages/page/version/restore";
    let body = json!({"id": page.id.0.to_string(), "seq": 1});

    let (_, answer) =
        be::ok!(call(&state, restore, Some(bob_token.as_str()), body.clone()).await, "the first restore answers",)?;
    let data = be::ok!(data_of(&answer), "and what it did")?;
    let changed =
        be::some!(data.get("changed").and_then(Value::as_bool), "the first answer says whether it changed: {data}")?;
    be::eq!(changed, true, "the page read as `Two`, so the first restore stored an edit")?;
    let before: i64 =
        sqlx::query_scalar("SELECT count(*) FROM edits WHERE page_id = $1").bind(page.id.0).fetch_one(pool).await?;

    let (_, answer) =
        be::ok!(call(&state, restore, Some(bob_token.as_str()), body).await, "the second restore answers")?;
    let data = be::ok!(data_of(&answer), "and what it did")?;
    let changed =
        be::some!(data.get("changed").and_then(Value::as_bool), "the second answer says whether it changed: {data}")?;
    be::eq!(changed, false, "the page already reads as `One`, so nothing is stored")?;
    let after: i64 =
        sqlx::query_scalar("SELECT count(*) FROM edits WHERE page_id = $1").bind(page.id.0).fetch_one(pool).await?;
    be::eq!(after, before, "the edits row count is unchanged")?;
    Ok(())
}

/// A page in the trash is not written to: the restore answers `page_trashed`, and no edit is stored, so the
/// page's head stands where the trash left it.
///
/// Mutation this catches: the standing check dropped — a trashed page would take a restore the co-editing route
/// refuses.
#[tokio::test]
#[ignore = "database"]
async fn a_trashed_page_is_not_restored() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = be::ok!(member(pool, "Trash-Restore-Ann").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, ann, 1).await, "a live session")?;
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let page = be::ok!(pages::create(pool, ann, None, None).await, "a page")?;
    let one = be::ok!(retitled(1, &[], "One"), "its one edit")?;
    be::ok!(edit(&state, page.id, ann, &one, "One").await, "and it is stored")?;
    be::ok!(pages::trash(pool, page.id, ann).await, "the page goes to the trash")?;

    let (_, envelope) = be::ok!(
        call(
            &state,
            "/v1/api/pages/page/version/restore",
            Some(token.as_str()),
            json!({"id": page.id.0.to_string(), "seq": 1}),
        )
        .await,
        "the trashed page answers",
    )?;
    be::eq!(code_of(&envelope)?.as_str(), "page_trashed", "a trashed page refuses the restore")?;

    let last_seq: i64 = sqlx::query_scalar("SELECT last_seq FROM page_heads WHERE page_id = $1")
        .bind(page.id.0)
        .fetch_one(pool)
        .await?;
    be::eq!(last_seq, 1, "the refused restore stored no edit")?;
    Ok(())
}

/// An edit number the page's history lacks and a page the tree never knew are both `not_found`; a browser
/// without a session is refused `401` before the handler reads the body.
///
/// Mutation this catches: `NoSuchEdit` answered as success — a blank restore where the history says there is
/// none; `@auth` dropped — any stranger could restore any page.
#[tokio::test]
#[ignore = "database"]
async fn a_restore_names_what_does_not_exist() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ann = be::ok!(member(pool, "Missing-Restore-Ann").await, "a signed-in member")?;
    let token = be::ok!(auth::session::issue(pool, ann, 1).await, "a live session")?;
    let state = be::ok!(state_on(pool), "the state rides the test database")?;
    let page = be::ok!(pages::create(pool, ann, None, None).await, "a page")?;
    let one = be::ok!(retitled(1, &[], "One"), "its one edit")?;
    be::ok!(edit(&state, page.id, ann, &one, "One").await, "and it is stored")?;
    let restore = "/v1/api/pages/page/version/restore";
    let id = page.id.0.to_string();

    let (_, envelope) = be::ok!(
        call(&state, restore, Some(token.as_str()), json!({"id": id.clone(), "seq": 9})).await,
        "the number the history lacks answers",
    )?;
    be::eq!(code_of(&envelope)?.as_str(), "not_found", "edit 9 of a one-edit page names nothing")?;

    let nowhere = PageId::generate().0.to_string();
    let (_, envelope) = be::ok!(
        call(&state, restore, Some(token.as_str()), json!({"id": nowhere, "seq": 1})).await,
        "the page the tree lacks answers",
    )?;
    be::eq!(code_of(&envelope)?.as_str(), "not_found", "a missing page names nothing")?;

    let (status, envelope) =
        be::ok!(call(&state, restore, None, json!({"id": id, "seq": 1})).await, "the guard answers")?;
    be::eq!(status, axum::http::StatusCode::UNAUTHORIZED, "the restore refuses the anonymous")?;
    be::eq!(code_of(&envelope)?.as_str(), "unauthorized", "and names the guard's code")?;
    Ok(())
}
