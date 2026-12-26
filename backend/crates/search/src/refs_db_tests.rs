//! The two reads of the links index over a real PostgreSQL: pages written through a `PgJournal` with a store that
//! refuses everything and read into the index by `index::reindex`, as the server's indexer reads them. Every
//! database test takes a database of its own from `testkit` and carries `#[ignore = "database"]`; they run under
//! `just test-db -p search`.

use crate::index;
use crate::refs::{self, BlockRef, Resolved, State};
use erris::be;
use erris::prelude::*;
use journal::{ObjectStore, PgJournal, SealLimits};
use model::id::{PageId, UserId};
use model::journal::{EditMeta, Journal};
use sqlx::PgPool;
use std::sync::Arc;
use testkit::Database;
use yrs::{Doc, Map, MapPrelim, MapRef, ReadTxn, StateVector, TextPrelim, Transact, TransactionMut};

/// The store that keeps nothing: pages here are small and unsealed, and the journal never asks it for anything.
#[derive(Debug)]
struct RefusingStore;

impl ObjectStore for RefusingStore {
    async fn put(&self, _key: &str, _bytes: Vec<u8>) -> erris::Result<()> {
        Err(erris::report!("the test store refuses to keep anything"))
    }

    async fn get(&self, _key: &str) -> erris::Result<Option<Vec<u8>>> {
        Err(erris::report!("the test store keeps nothing to read"))
    }
}

/// A journal on this pool: sealed runs would need the store, and nothing here ever seals.
fn journal(pool: &PgPool) -> PgJournal<RefusingStore> {
    PgJournal::new(pool.clone(), Arc::new(RefusingStore), SealLimits::default())
}

/// A member to author edits and pages: `edits` and `pages` demand a `users` row.
async fn member(pool: &PgPool) -> erris::Result<UserId> {
    let author = UserId::generate();
    sqlx::query("INSERT INTO users (id, oidc_issuer, oidc_subject, name) VALUES ($1, $2, $3, $4)")
        .bind(author.0)
        .bind("http://issuer.test")
        .bind(format!("subject-{author}"))
        .bind("A member")
        .execute(pool)
        .await?;
    Ok(author)
}

/// A page of the tree under `parent`, or at the top, titled `title`.
async fn tree_page(pool: &PgPool, author: UserId, parent: Option<PageId>, title: &str) -> erris::Result<PageId> {
    let page = PageId::generate();
    sqlx::query("INSERT INTO pages (id, parent_id, position, title, created_by) VALUES ($1, $2, $3, $4, $5)")
        .bind(page.0)
        .bind(parent.map(|parent| parent.0))
        .bind(page.to_string())
        .bind(title)
        .bind(author.0)
        .execute(pool)
        .await?;
    Ok(page)
}

/// Sends the page to the trash, as `delete` marks it.
async fn trash(pool: &PgPool, page: PageId, author: UserId) -> erris::Result<()> {
    sqlx::query("UPDATE pages SET trashed_at = now(), trashed_by = $2 WHERE id = $1")
        .bind(page.0)
        .bind(author.0)
        .execute(pool)
        .await?;
    Ok(())
}

/// The page's last edit as the index read it, set by hand `hours` back: the order backlinks answer in.
async fn edited_hours_ago(pool: &PgPool, page: PageId, hours: i32) -> erris::Result<()> {
    sqlx::query("UPDATE search_pages SET edited_at = now() - make_interval(hours => $2) WHERE page_id = $1")
        .bind(page.0)
        .bind(hours)
        .execute(pool)
        .await?;
    Ok(())
}

/// One block as the editor writes it: `pos`, `type` and the shared `html`.
fn block(root: &MapRef, txn: &mut TransactionMut<'_>, id: &str, pos: &str, kind: &str, html: &str) -> MapRef {
    let entry = root.insert(txn, id, MapPrelim::default());
    entry.insert(txn, "pos", pos);
    entry.insert(txn, "type", kind);
    entry.insert(txn, "html", TextPrelim::new(html));
    entry
}

/// A page document of paragraphs `(id, html)`, each at the position of its id.
fn paragraphs(blocks: &[(&str, &str)]) -> Doc {
    let doc = Doc::new();
    // The root before the transaction: `get_or_insert_map` takes a write transaction of its own.
    let root = doc.get_or_insert_map("blocks");
    {
        let mut txn = doc.transact_mut();
        for (id, html) in blocks {
            block(&root, &mut txn, id, id, "p", html);
        }
    }
    doc
}

/// Appends the whole state of `doc` as one edit of `page` and reads the page into the index.
async fn write(pool: &PgPool, page: PageId, author: UserId, doc: &Doc) -> erris::Result<()> {
    let journal = journal(pool);
    let update = doc.transact().encode_state_as_update_v1(&StateVector::default());
    journal.append(page, author, &update, EditMeta::default()).await?;
    index::reindex(pool, &journal, page).await?;
    Ok(())
}

/// A mention of `page`, as the editor stores one.
fn mention(page: PageId) -> String {
    format!(r##"<a href="#p/{page}" data-page="{page}">@</a>"##)
}

/// What a backlinks answer says of each entry: the page, the block, the block named.
fn entries(found: &refs::Backlinks) -> Vec<(PageId, String, Option<String>)> {
    found.links.iter().map(|link| (link.page.id, link.block_id.clone(), link.target_block.clone())).collect()
}

/// A report is [`pages::Error::NotFound`] for `id`.
fn refused_not_found(report: &erris::Report, id: PageId) -> bool {
    report.unwrap_ref::<pages::Error>().is_some_and(|err| matches!(err, pages::Error::NotFound(one) if *one == id))
}

/// A forward as a move files it: block `from_block` of `from` went to `to_block` of `to`.
async fn forward(pool: &PgPool, from: PageId, from_block: &str, to: PageId, to_block: &str) -> erris::Result<()> {
    sqlx::query("INSERT INTO block_forwards (from_page, from_block, to_page, to_block) VALUES ($1, $2, $3, $4)")
        .bind(from.0)
        .bind(from_block)
        .bind(to.0)
        .bind(to_block)
        .execute(pool)
        .await?;
    Ok(())
}

/// What one resolve answers of `asked`: its state, where it stands now and its text.
async fn landed(pool: &PgPool, asked: BlockRef) -> erris::Result<(State, BlockRef, String)> {
    let answers = refs::resolve(pool, &[asked]).await?;
    let answer = be::some!(answers.into_iter().next(), "one answer")?;
    Ok((answer.state, answer.current, answer.text))
}

/// What a resolve answers, without the page and block it echoes.
fn states(answers: &[Resolved]) -> Vec<(State, String)> {
    answers.iter().map(|answer| (answer.state, answer.text.clone())).collect()
}

/// Mutation this catches: the parent's page block counted; the parent's mention dropped with it (the filter on the
/// parent reading every kind); a trashed or hidden source answered; a self link answered; one entry per kind instead
/// of one per block named (the block mention and the address of `tb` are one entry).
#[tokio::test]
#[ignore = "database"]
async fn backlinks_answer_every_block_linking_here() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let x = tree_page(pool, author, None, "X").await?;
    let t = tree_page(pool, author, Some(x), "Target").await?;
    let a = tree_page(pool, author, None, "A").await?;
    let s = tree_page(pool, author, None, "S").await?;
    let bin = tree_page(pool, author, None, "Bin").await?;
    let h = tree_page(pool, author, Some(bin), "H").await?;

    // X: the parent, its page block opening T and a paragraph mentioning it.
    let doc = Doc::new();
    let root = doc.get_or_insert_map("blocks");
    {
        let mut txn = doc.transact_mut();
        let opens = block(&root, &mut txn, "xs", "a0", "page", "");
        opens.insert(&mut txn, "page", t.to_string());
        block(&root, &mut txn, "xp", "a1", "p", &format!("see {}", mention(t)));
    }
    write(pool, x, author, &doc).await?;

    // A: one paragraph with a mention, a block mention and the address of the same block; a table whose cell
    // mentions T.
    let doc = Doc::new();
    let root = doc.get_or_insert_map("blocks");
    {
        let mut txn = doc.transact_mut();
        let html = format!(r##"{} <a href="#p/{t}/b/tb">b</a> <a href="/p/{t}#tb">u</a>"##, mention(t));
        block(&root, &mut txn, "a1", "a0", "p", &html);
        let table = block(&root, &mut txn, "at", "a1", "table", "");
        let cols = table.insert(&mut txn, "cols", MapPrelim::default());
        let col = cols.insert(&mut txn, "c1", MapPrelim::default());
        col.insert(&mut txn, "pos", "a0");
        let rows = table.insert(&mut txn, "rows", MapPrelim::default());
        let row = rows.insert(&mut txn, "r1", MapPrelim::default());
        row.insert(&mut txn, "pos", "a0");
        let cells = row.insert(&mut txn, "cells", MapPrelim::default());
        cells.insert(&mut txn, "c1", TextPrelim::new(mention(t)));
    }
    write(pool, a, author, &doc).await?;

    write(pool, s, author, &paragraphs(&[("s1", &mention(t))])).await?;
    write(pool, h, author, &paragraphs(&[("h1", &mention(t))])).await?;
    write(pool, t, author, &paragraphs(&[("t1", &mention(t))])).await?;
    trash(pool, s, author).await?;
    trash(pool, bin, author).await?;
    edited_hours_ago(pool, x, 1).await?;
    edited_hours_ago(pool, a, 2).await?;

    let found = refs::backlinks(pool, t).await?;
    let tb = Some("tb".to_owned());
    let wanted = vec![
        (x, "xp".to_owned(), None),
        (a, "a1".to_owned(), None),
        (a, "a1".to_owned(), tb),
        (a, "at".to_owned(), None),
    ];
    be::eq!(entries(&found), wanted, "the parent's mention, A's block per block named and its cell; nothing else")?;
    be::eq!((found.total, found.pages), (4, 2), "four entries in all, standing in two pages")?;
    let body: String = sqlx::query_scalar("SELECT body FROM search_blocks WHERE page_id = $1 AND block_id = 'xp'")
        .bind(x.0)
        .fetch_one(pool)
        .await?;
    let first = be::some!(found.links.first(), "an entry answers")?;
    be::eq!(first.text.as_str(), body.as_str(), "an entry carries its block's text as the index read it")?;
    Ok(())
}

/// Mutation this catches: the order reversed or by id; `total` or `pages` counted after the limit; `pages`
/// counting entries instead of distinct pages; an unknown id answering an empty list instead of `NotFound`.
#[tokio::test]
#[ignore = "database"]
async fn backlinks_cut_at_the_limit_newest_page_first() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let t = tree_page(pool, author, None, "Target").await?;
    let old = tree_page(pool, author, None, "Old").await?;
    let newest = tree_page(pool, author, None, "Newest").await?;
    let middle = tree_page(pool, author, None, "Middle").await?;
    write(pool, old, author, &paragraphs(&[("o1", &mention(t))])).await?;
    write(pool, newest, author, &paragraphs(&[("n1", &mention(t)), ("n2", &mention(t))])).await?;
    write(pool, middle, author, &paragraphs(&[("m1", &mention(t))])).await?;
    edited_hours_ago(pool, old, 3).await?;
    edited_hours_ago(pool, newest, 1).await?;
    edited_hours_ago(pool, middle, 2).await?;

    let found = refs::backlinks_up_to(pool, t, 3).await?;
    let wanted =
        vec![(newest, "n1".to_owned(), None), (newest, "n2".to_owned(), None), (middle, "m1".to_owned(), None)];
    be::eq!(entries(&found), wanted, "the newest page first, in page order, cut at the limit")?;
    be::eq!((found.total, found.pages), (4, 3), "the counts are of everything, before the cut")?;

    let gone = PageId::generate();
    let outcome = refs::backlinks(pool, gone).await.into_std();
    let report = be::err!(outcome, "an id that is no page is refused")?;
    be::sure!(refused_not_found(&report, gone), "as NotFound, naming the id")?;
    Ok(())
}

/// Mutation this catches: the order lost or duplicates collapsed; a page under a trashed one read as live; a page
/// block labelled by its empty body instead of the title of the page it opens; a block without text read as gone;
/// a deleted block of an up-to-date page answered `Pending`; the limit off by one.
#[tokio::test]
#[ignore = "database"]
async fn resolve_tells_live_gone_and_trashed_in_the_order_asked() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let a = tree_page(pool, author, None, "A").await?;
    let s = tree_page(pool, author, None, "S").await?;
    let bin = tree_page(pool, author, None, "Bin").await?;
    let h = tree_page(pool, author, Some(bin), "H").await?;
    let x = tree_page(pool, author, None, "X").await?;
    let t = tree_page(pool, author, Some(x), "Target title").await?;

    let doc = Doc::new();
    let root = doc.get_or_insert_map("blocks");
    {
        let mut txn = doc.transact_mut();
        block(&root, &mut txn, "a1", "a0", "p", "hello there");
        let deleted = block(&root, &mut txn, "ad", "a1", "p", "gone text");
        deleted.insert(&mut txn, "deleted", true);
        block(&root, &mut txn, "adiv", "a2", "divider", "");
    }
    write(pool, a, author, &doc).await?;
    write(pool, s, author, &paragraphs(&[("s1", "in the bin")])).await?;
    write(pool, h, author, &paragraphs(&[("h1", "under the bin")])).await?;
    let doc = Doc::new();
    let root = doc.get_or_insert_map("blocks");
    {
        let mut txn = doc.transact_mut();
        let opens = block(&root, &mut txn, "xs", "a0", "page", "");
        opens.insert(&mut txn, "page", t.to_string());
    }
    write(pool, x, author, &doc).await?;
    trash(pool, s, author).await?;
    trash(pool, bin, author).await?;

    let named = |page: PageId, block: &str| BlockRef { page, block: block.to_owned() };
    let asked = vec![
        named(a, "a1"),
        named(a, "ad"),
        named(PageId::generate(), "b1"),
        named(s, "s1"),
        named(h, "h1"),
        named(x, "xs"),
        named(a, "a1"),
        named(a, "adiv"),
    ];
    let answers = refs::resolve(pool, &asked).await?;
    let wanted = vec![
        (State::Live, "hello there".to_owned()),
        (State::Gone, String::new()),
        (State::Gone, String::new()),
        (State::Trashed, "in the bin".to_owned()),
        (State::Trashed, "under the bin".to_owned()),
        (State::Live, "Target title".to_owned()),
        (State::Live, "hello there".to_owned()),
        (State::Live, String::new()),
    ];
    be::eq!(states(&answers), wanted, "each reference lands where it stands, in the order asked")?;
    let echoed: Vec<BlockRef> =
        answers.iter().map(|answer| BlockRef { page: answer.page, block: answer.block.clone() }).collect();
    be::eq!(echoed, asked, "each answer names the reference it answers")?;
    let current: Vec<BlockRef> = answers.iter().map(|answer| answer.current.clone()).collect();
    be::eq!(current, asked, "a block no move took stands where it was asked, gone ones too")?;

    let many: Vec<BlockRef> = (0..101).map(|_| named(a, "a1")).collect();
    let outcome = refs::resolve(pool, &many).await.into_std();
    let report = be::err!(outcome, "101 references are refused")?;
    let refused = report.unwrap_ref::<refs::Error>();
    be::sure!(matches!(refused, Some(refs::Error::TooManyRefs(101))), "as TooManyRefs naming the count")?;
    let hundred = many.get(..100).unwrap_or_default();
    let answered = refs::resolve(pool, hundred).await?;
    be::eq!(answered.len(), 100, "a hundred are answered")?;
    Ok(())
}

/// A block id no block can have (a NUL, which PostgreSQL refuses, a space, one past the length an address takes) is
/// `Gone` for that reference alone, and the call's other references are answered.
///
/// Mutation this catches: the ids sent to the query unchecked (the NUL fails the whole call); the impossible ones
/// dropped from the answer or answered out of order.
#[tokio::test]
#[ignore = "database"]
async fn an_impossible_block_id_is_gone_and_the_others_are_answered() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let a = tree_page(pool, author, None, "A").await?;
    write(pool, a, author, &paragraphs(&[("a1", "hello there")])).await?;

    let named = |block: &str| BlockRef { page: a, block: block.to_owned() };
    let asked = vec![named("a\0"), named("a1"), named("a 1"), named(&"b".repeat(65)), named("a1")];
    let answers = refs::resolve(pool, &asked).await?;
    let wanted = vec![
        (State::Gone, String::new()),
        (State::Live, "hello there".to_owned()),
        (State::Gone, String::new()),
        (State::Gone, String::new()),
        (State::Live, "hello there".to_owned()),
    ];
    be::eq!(states(&answers), wanted, "each impossible id is gone, the others land, in the order asked")?;
    let current: Vec<BlockRef> = answers.iter().map(|answer| answer.current.clone()).collect();
    be::eq!(current, asked, "every answer stands where it was asked")?;
    let only_impossible = refs::resolve(pool, &[named("\0")]).await?;
    be::eq!(states(&only_impossible), vec![(State::Gone, String::new())], "a call of impossible ids alone answers")?;
    Ok(())
}

/// Mutation this catches: `Pending` answered for an up-to-date page (a deleted block read as maybe new); `Gone`
/// answered for a page whose journal head is ahead of the index, or that has edits and no mark yet; `Pending`
/// answered for a page with no edit at all.
#[tokio::test]
#[ignore = "database"]
async fn resolve_answers_pending_while_the_index_has_not_read_the_page() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let a = tree_page(pool, author, None, "A").await?;
    let unread = tree_page(pool, author, None, "Unread").await?;
    let blank = tree_page(pool, author, None, "Blank").await?;
    let journal = journal(pool);

    // A read once with `a1`; then `a2` is made and only the journal holds it: the head stands past the mark.
    let doc = paragraphs(&[("a1", "first")]);
    write(pool, a, author, &doc).await?;
    {
        let root = doc.get_or_insert_map("blocks");
        let mut txn = doc.transact_mut();
        block(&root, &mut txn, "a2", "a2", "p", "second");
    }
    let update = doc.transact().encode_state_as_update_v1(&StateVector::default());
    journal.append(a, author, &update, EditMeta::default()).await?;
    // Unread: edits, and no mark at all.
    let first = paragraphs(&[("u1", "never read")]);
    let update = first.transact().encode_state_as_update_v1(&StateVector::default());
    journal.append(unread, author, &update, EditMeta::default()).await?;

    let named = |page: PageId, block: &str| BlockRef { page, block: block.to_owned() };
    let asked = vec![named(a, "a1"), named(a, "a2"), named(a, "never"), named(unread, "u1"), named(blank, "k1")];
    let answers = refs::resolve(pool, &asked).await?;
    let wanted = vec![
        (State::Live, "first".to_owned()),
        (State::Pending, String::new()),
        (State::Pending, String::new()),
        (State::Pending, String::new()),
        (State::Gone, String::new()),
    ];
    be::eq!(states(&answers), wanted, "a block the index has not read yet is pending, never gone")?;

    index::reindex(pool, &journal, a).await?;
    let answers = refs::resolve(pool, &asked).await?;
    let wanted = vec![
        (State::Live, "first".to_owned()),
        (State::Live, "second".to_owned()),
        (State::Gone, String::new()),
        (State::Pending, String::new()),
        (State::Gone, String::new()),
    ];
    be::eq!(states(&answers), wanted, "once read, the new block is live and a block never made is gone")?;
    Ok(())
}

/// Mutation this catches: bytes counted for characters (Cyrillic is two bytes each); the mark put on a text that
/// was not cut.
#[test]
fn cut_keeps_200_characters_and_marks_the_cut() {
    let whole = "я".repeat(200);
    assert_eq!(refs::cut(&whole), whole, "200 characters stay whole, unmarked");
    let long = "я".repeat(201);
    assert_eq!(refs::cut(&long), format!("{whole}…"), "201 keep the first 200 and the mark");
}

/// A page of the tree as `pages::by_ids` answers one.
fn source_page(id: uuid::Uuid) -> pages::Page {
    let author = UserId::generate();
    pages::Page {
        id: PageId(id),
        parent_id: None,
        position: "a0".to_owned(),
        title: "Source".to_owned(),
        icon: None,
        template: false,
        template_of: None,
        database: false,
        created_by: author,
        created_by_name: "A member".to_owned(),
        created_at_ms: 0,
        edited_at_ms: 0,
        edited_by: author,
        edited_by_name: "A member".to_owned(),
    }
}

/// A source purged between the two reads leaves the answer whole: its entries go, and so do they from `total` (its
/// entries past the limit too) and from `pages`, once however many rows it has.
///
/// Mutation this catches: `total` and `pages` kept from the first read (a count naming entries nobody can open);
/// the purged page subtracted once per row instead of once (`pages` below the truth); only the rows shown
/// subtracted from `total`.
#[test]
fn a_source_purged_between_the_reads_is_not_counted() -> erris::Result<()> {
    let (kept, purged) = (uuid::Uuid::new_v4(), uuid::Uuid::new_v4());
    // Five entries in all from two pages, cut at four: the purged page holds three, two of them shown.
    let row = |source: uuid::Uuid, block: &str, from_source: i64| -> refs::BacklinkRow {
        (source, block.to_owned(), None, "text".to_owned(), 5, 2, from_source)
    };
    let rows = vec![row(kept, "k1", 2), row(purged, "p1", 3), row(kept, "k2", 2), row(purged, "p2", 3)];
    let answer = refs::tally(rows, vec![source_page(kept)]);
    let blocks: Vec<&str> = answer.links.iter().map(|link| link.block_id.as_str()).collect();
    be::eq!(blocks, vec!["k1", "k2"], "only the standing page's entries are answered")?;
    be::eq!(answer.total, 2, "the purged page's three entries are out of the total")?;
    be::eq!(answer.pages, 1, "the purged page is out of the pages, once")?;
    Ok(())
}

/// Mutation this catches: the walk stopping after one hop (`Gone` or the middle block answered); a forward followed
/// from a block that stands (the undo that brought `a1` back answered as moved).
#[tokio::test]
#[ignore = "database"]
async fn resolve_follows_a_moved_block_to_where_it_stands() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let a = tree_page(pool, author, None, "A").await?;
    let b = tree_page(pool, author, None, "B").await?;
    let c = tree_page(pool, author, None, "C").await?;
    write(pool, a, author, &paragraphs(&[("a0", "stays")])).await?;
    write(pool, b, author, &paragraphs(&[("b0", "stays too")])).await?;
    write(pool, c, author, &paragraphs(&[("c1", "moved twice")])).await?;
    forward(pool, a, "a1", b, "b1").await?;
    forward(pool, b, "b1", c, "c1").await?;

    let named = |page: PageId, block: &str| BlockRef { page, block: block.to_owned() };
    let answer = landed(pool, named(a, "a1")).await?;
    be::eq!(answer, (State::Moved, named(c, "c1"), "moved twice".to_owned()), "two moves are followed to the end")?;

    // The undo: `a1` stands in A again, and its forward is still filed.
    write(pool, a, author, &paragraphs(&[("a0", "stays"), ("a1", "back again")])).await?;
    let answer = landed(pool, named(a, "a1")).await?;
    be::eq!(answer, (State::Live, named(a, "a1"), "back again".to_owned()), "a block that stands is not followed")?;
    Ok(())
}

/// Mutation this catches: `Gone` answered with the dead end as where the block stands; the trash not read at the
/// walk's end (a moved block in a trashed page answered `Moved`).
#[tokio::test]
#[ignore = "database"]
async fn a_forward_to_nothing_ends_gone_and_a_trashed_end_is_trashed() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let a = tree_page(pool, author, None, "A").await?;
    let b = tree_page(pool, author, None, "B").await?;
    let s = tree_page(pool, author, None, "S").await?;
    write(pool, a, author, &paragraphs(&[("a0", "stays")])).await?;
    write(pool, b, author, &paragraphs(&[("b0", "stays too")])).await?;
    write(pool, s, author, &paragraphs(&[("s1", "in the bin")])).await?;
    trash(pool, s, author).await?;
    forward(pool, a, "x", b, "gone").await?;
    forward(pool, a, "y", s, "s1").await?;

    let named = |page: PageId, block: &str| BlockRef { page, block: block.to_owned() };
    let answer = landed(pool, named(a, "x")).await?;
    be::eq!(answer, (State::Gone, named(a, "x"), String::new()), "a forward to nothing is gone, as asked")?;
    let answer = landed(pool, named(a, "y")).await?;
    be::eq!(answer, (State::Trashed, named(s, "s1"), "in the bin".to_owned()), "a trashed end is trashed")?;
    Ok(())
}

/// Mutation this catches: an unbounded walk (the cycle's statement never ends); the bound off by one (16 moves
/// refused, or 17 followed).
#[tokio::test]
#[ignore = "database"]
async fn a_cycle_and_a_chain_past_the_bound_answer_gone() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let a = tree_page(pool, author, None, "A").await?;
    let b = tree_page(pool, author, None, "B").await?;
    let long = tree_page(pool, author, None, "Seventeen").await?;
    let deep = tree_page(pool, author, None, "Sixteen").await?;
    write(pool, a, author, &paragraphs(&[("a0", "stays")])).await?;
    write(pool, b, author, &paragraphs(&[("b0", "stays too")])).await?;
    write(pool, long, author, &paragraphs(&[("k17", "seventeen moves away")])).await?;
    write(pool, deep, author, &paragraphs(&[("k16", "sixteen moves away")])).await?;
    forward(pool, a, "p", b, "q").await?;
    forward(pool, b, "q", a, "p").await?;
    for hop in 0..17 {
        forward(pool, long, &format!("k{hop}"), long, &format!("k{}", hop + 1)).await?;
    }
    for hop in 0..16 {
        forward(pool, deep, &format!("k{hop}"), deep, &format!("k{}", hop + 1)).await?;
    }

    let named = |page: PageId, block: &str| BlockRef { page, block: block.to_owned() };
    let answer = landed(pool, named(a, "p")).await?;
    be::eq!(answer, (State::Gone, named(a, "p"), String::new()), "a cycle ends gone")?;
    let answer = landed(pool, named(long, "k0")).await?;
    be::eq!(answer, (State::Gone, named(long, "k0"), String::new()), "seventeen moves are past the bound")?;
    let answer = landed(pool, named(deep, "k0")).await?;
    let wanted = (State::Moved, named(deep, "k16"), "sixteen moves away".to_owned());
    be::eq!(answer, wanted, "sixteen moves are followed")?;
    Ok(())
}

/// A database block (D-052) is a page block: a reference to it is labelled by its database's title, the parent's own
/// database block is no backlink of the database, and another page's is.
///
/// Mutation this catches: the database block indexed as no page block (its reference labelled by its empty body;
/// the parent's own block counted a backlink, or another page's block dropped from them).
#[tokio::test]
#[ignore = "database"]
async fn a_database_block_is_labelled_and_excluded_as_a_page_block() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let parent = tree_page(pool, author, None, "Parent").await?;
    let tasks = tree_page(pool, author, Some(parent), "Tasks").await?;
    let other = tree_page(pool, author, None, "Other").await?;
    for (page, key) in [(parent, "own"), (other, "shown")] {
        let doc = Doc::new();
        let root = doc.get_or_insert_map("blocks");
        {
            let mut txn = doc.transact_mut();
            let shows = block(&root, &mut txn, key, "a0", "database", "");
            shows.insert(&mut txn, "page", tasks.to_string());
        }
        write(pool, page, author, &doc).await?;
    }

    let (state, _current, text) = landed(pool, BlockRef { page: parent, block: "own".to_owned() }).await?;
    be::eq!((state, text.as_str()), (State::Live, "Tasks"), "labelled by its database's title")?;
    let found = refs::backlinks(pool, tasks).await?;
    be::eq!(entries(&found), vec![(other, "shown".to_owned(), None)], "another page's block alone")?;
    Ok(())
}
