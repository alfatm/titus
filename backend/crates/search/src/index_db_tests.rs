//! The index over a real PostgreSQL and a store that refuses everything: what a reindex writes, what the
//! sweep calls stale, and what a rebuild does when a page cannot be read. Every test takes a database of
//! its own from `testkit` and carries `#[ignore = "database"]`; they run under `just test-db -p search`.
//! The store answers `Err` to `put` and `get` because neither must ever be reached: appends stay in
//! `edits` and loads read them back from there.

use crate::index;
use crate::index::Reindexed;
use erris::be;
use erris::prelude::*;
use journal::{ObjectStore, PgJournal, SealLimits};
use model::id::{CommentId, PageId, ThreadId, UserId};
use model::journal::{EditMeta, Journal, NewThread};
use sqlx::PgPool;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use testkit::Database;
use yrs::{Doc, Map, MapPrelim, Out, ReadTxn, StateVector, Text, TextPrelim, Transact};

/// The store that keeps nothing: a test that reaches it fails loudly, which is the point — pages here are
/// small and unsealed, and the journal should never ask this store for anything.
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

/// A member to author edits: `edits` demands a `users` row.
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

/// A page of the tree: `pages` needs a row for the sweep, and the index cascades from it.
async fn tree_page(pool: &PgPool, page: PageId, author: UserId) -> erris::Result<()> {
    sqlx::query("INSERT INTO pages (id, position, title, created_by) VALUES ($1, $2, $3, $4)")
        .bind(page.0)
        .bind(page.to_string())
        .bind("A page")
        .bind(author.0)
        .execute(pool)
        .await?;
    Ok(())
}

/// The whole current state of `doc` as the update to append: the journal's document read then applies
/// exactly what the page document holds now.
fn full_state(doc: &Doc) -> Vec<u8> {
    doc.transact().encode_state_as_update_v1(&StateVector::default())
}

/// A page document holding these blocks — `(id, body, deleted)`, every one a `p` whose `pos` is its id.
fn page_doc(blocks: &[(&str, &str, bool)]) -> Doc {
    let doc = Doc::new();
    // The root before the transaction: `get_or_insert_map` takes a write transaction of its own.
    let root = doc.get_or_insert_map("blocks");
    {
        let mut txn = doc.transact_mut();
        for (id, body, deleted) in blocks {
            let entry = root.insert(&mut txn, *id, MapPrelim::default());
            entry.insert(&mut txn, "type", "p");
            entry.insert(&mut txn, "pos", *id);
            entry.insert(&mut txn, "html", TextPrelim::new(*body));
            if *deleted {
                entry.insert(&mut txn, "deleted", true);
            }
        }
    }
    doc
}

/// A one-edit page: the whole state of a fresh document holding these blocks.
fn page_update(blocks: &[(&str, &str, bool)]) -> Vec<u8> {
    full_state(&page_doc(blocks))
}

/// The next edit of a page, as an editor makes it: the same document is changed and its whole state
/// appended again. A fresh document each time would be a second replica, and merging two replicas'
/// competing writes to one key falls to client-id luck, not to the order of the edits.
fn set_body(doc: &Doc, id: &str, body: &str) -> erris::Result<()> {
    let root = doc.get_or_insert_map("blocks");
    let entry = be::some!(root.get(&doc.transact(), id), "no block stands under `{id}`")?;
    let Out::YMap(map) = entry else {
        return Err(erris::report!("`{id}` holds no block map"));
    };
    let html = be::some!(map.get(&doc.transact(), "html"), "the block carries no `html`")?;
    let Out::YText(html) = html else {
        return Err(erris::report!("the block's `html` is no shared text"));
    };
    let mut txn = doc.transact_mut();
    let length = html.len(&txn);
    html.remove_range(&mut txn, 0, length);
    html.insert(&mut txn, 0, body);
    Ok(())
}

/// Marks the block `deleted`, as the editor's `remove` does.
fn mark_deleted(doc: &Doc, id: &str) -> erris::Result<()> {
    let root = doc.get_or_insert_map("blocks");
    let entry = be::some!(root.get(&doc.transact(), id), "no block stands under `{id}`")?;
    let Out::YMap(map) = entry else {
        return Err(erris::report!("`{id}` holds no block map"));
    };
    map.insert(&mut doc.transact_mut(), "deleted", true);
    Ok(())
}

/// The page's block rows, in page order.
async fn rows(pool: &PgPool, page: PageId) -> erris::Result<Vec<(String, String)>> {
    let read: Vec<(String, String)> =
        sqlx::query_as("SELECT block_id, body FROM search_blocks WHERE page_id = $1 ORDER BY pos, block_id")
            .bind(page.0)
            .fetch_all(pool)
            .await?;
    Ok(read)
}

/// A journal on this pool: sealed runs would need the store, and nothing here ever seals.
fn journal(pool: &PgPool) -> PgJournal<RefusingStore> {
    PgJournal::new(pool.clone(), Arc::new(RefusingStore), SealLimits::default())
}

/// Mutation this catches: rows added instead of replaced; the mark not moved; the fold not applied; the
/// edit time of another edit (or none) recorded.
#[tokio::test]
#[ignore = "database"]
async fn reindex_writes_a_page_and_replaces_it_whole() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let page = PageId::generate();
    tree_page(pool, page, author).await?;
    let journal = journal(pool);

    // One page document, edited as an editor edits it: append its state, change it, append it again.
    let doc = page_doc(&[("A", "alpha one", false), ("B", "beta two", false)]);
    let update = full_state(&doc);
    journal.append(page, author, &update, EditMeta::default()).await?;
    let done = index::reindex(pool, &journal, page).await?;
    be::eq!(
        done,
        Reindexed { seq: 1, blocks: 2, links: 0, people: Vec::new() },
        "the first reindex writes both blocks"
    )?;
    let standing = rows(pool, page).await?;
    be::eq!(
        standing,
        vec![("A".to_owned(), "alpha one".to_owned()), ("B".to_owned(), "beta two".to_owned())],
        "the rows stand in page order"
    )?;
    let mark: i64 = sqlx::query_scalar("SELECT indexed_seq FROM search_pages WHERE page_id = $1")
        .bind(page.0)
        .fetch_one(pool)
        .await?;
    be::eq!(mark, 1, "the mark stands at the head")?;

    // A second edit: A says something else now (in `Ё`, for the fold), B is deleted.
    set_body(&doc, "A", "ЁЛКА")?;
    mark_deleted(&doc, "B")?;
    let update = full_state(&doc);
    journal.append(page, author, &update, EditMeta::default()).await?;
    let done = index::reindex(pool, &journal, page).await?;
    be::eq!(
        done,
        Reindexed { seq: 2, blocks: 1, links: 0, people: Vec::new() },
        "the reindex replaces the page whole"
    )?;
    let standing: Vec<(String, String, String)> =
        sqlx::query_as("SELECT block_id, body, folded FROM search_blocks WHERE page_id = $1 ORDER BY pos, block_id")
            .bind(page.0)
            .fetch_all(pool)
            .await?;
    be::eq!(
        standing,
        vec![("A".to_owned(), "ЁЛКА".to_owned(), "елка".to_owned())],
        "the deleted block is gone and the fold folds `ё` to `е`"
    )?;

    // The edit time is the time of the edit the mark names, to the millisecond the SQL crosses.
    let exact: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM search_pages s JOIN edits e ON e.page_id = s.page_id AND e.seq = 2 \
         WHERE s.page_id = $1 \
           AND floor(extract(epoch FROM s.edited_at) * 1000) = floor(extract(epoch FROM e.at) * 1000)",
    )
    .bind(page.0)
    .fetch_one(pool)
    .await?;
    be::eq!(exact, 1, "`edited_at` names edit 2's time to the millisecond")?;
    Ok(())
}

/// Mutation this catches: the join on `pages` dropped; `<=` for `<`.
#[tokio::test]
#[ignore = "database"]
async fn stale_lists_pages_whose_head_passed_their_mark() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let journal = journal(pool);

    let page = PageId::generate();
    tree_page(pool, page, author).await?;
    let doc = page_doc(&[("A", "one block", false)]);
    let update = full_state(&doc);
    journal.append(page, author, &update, EditMeta::default()).await?;
    let stale = index::stale(pool).await?;
    be::eq!(stale, vec![(page, 1)], "an edited page with no mark is stale at its head")?;

    index::reindex(pool, &journal, page).await?;
    let stale = index::stale(pool).await?;
    be::empty!(&stale, "a page caught up to its head is not stale")?;

    set_body(&doc, "A", "one block, better")?;
    let update = full_state(&doc);
    journal.append(page, author, &update, EditMeta::default()).await?;
    let stale = index::stale(pool).await?;
    be::eq!(stale, vec![(page, 2)], "the head moving past the mark makes the page stale again")?;

    // A page of the journal alone is nothing to search, and a page no one edited has no head to pass.
    let journal_only = PageId::generate();
    journal.append(journal_only, author, &update, EditMeta::default()).await?;
    let no_edits = PageId::generate();
    tree_page(pool, no_edits, author).await?;
    let stale = index::stale(pool).await?;
    let listed: Vec<PageId> = stale.iter().map(|(page, _head)| *page).collect();
    be::sure!(!listed.contains(&journal_only), "a page outside the tree is never listed")?;
    be::sure!(!listed.contains(&no_edits), "a page with no edit is never listed")?;
    Ok(())
}

/// The journal that edits itself while you read it: the first `load` appends one more edit of its own —
/// a peer's keystroke landing exactly between reading the head and loading the page — after the updates
/// are read and before they are answered.
struct LateJournal {
    inner: PgJournal<RefusingStore>,
    author: UserId,
    extra: Vec<u8>,
    appended: AtomicBool,
}

impl Journal for LateJournal {
    async fn load(&self, page: PageId) -> erris::Result<Vec<Vec<u8>>> {
        let updates = self.inner.load(page).await?;
        let extra = self.extra.clone();
        let once = !self.appended.swap(true, Ordering::SeqCst);
        if once {
            self.inner.append(page, self.author, &extra, EditMeta::default()).await?;
        }
        Ok(updates)
    }

    async fn load_through(&self, page: PageId, seq: i64) -> erris::Result<Option<Vec<Vec<u8>>>> {
        self.inner.load_through(page, seq).await
    }

    async fn append(&self, page: PageId, author: UserId, update: &[u8], meta: EditMeta<'_>) -> erris::Result<()> {
        self.inner.append(page, author, update, meta).await
    }
}

/// Mutation this catches: the head read after the load — the mark would say 2 while the rows lack edit
/// 2, and the page would never be due again.
#[tokio::test]
#[ignore = "database"]
async fn the_mark_is_the_head_read_before_the_load() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let page = PageId::generate();
    tree_page(pool, page, author).await?;
    let inner = journal(pool);

    let update = page_update(&[("A", "first edit", false)]);
    inner.append(page, author, &update, EditMeta::default()).await?;
    let extra = page_update(&[("A", "first edit", false), ("B", "a keystroke mid-read", false)]);
    let journal = LateJournal { inner, author, extra, appended: AtomicBool::new(false) };

    let done = index::reindex(pool, &journal, page).await?;
    be::eq!(done.seq, 1, "the mark names the head read before the load, not the one after it")?;
    let standing = rows(pool, page).await?;
    be::eq!(standing, vec![("A".to_owned(), "first edit".to_owned())], "the rows hold edit 1 alone")?;
    let stale = index::stale(pool).await?;
    be::eq!(stale, vec![(page, 2)], "the edit that landed mid-read leaves the page due again")?;
    Ok(())
}

/// Mutation this catches: a rebuild that stops at the first failure; a compare that skips the write when
/// the stored mark is higher.
#[tokio::test]
#[ignore = "database"]
async fn rebuild_rewrites_every_page_and_names_the_ones_it_cannot_read() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let journal = journal(pool);

    // A good page, planted with a mark above its head and a row that is not its text.
    let good = PageId::generate();
    tree_page(pool, good, author).await?;
    let update = page_update(&[("G", "the good words", false)]);
    journal.append(good, author, &update, EditMeta::default()).await?;
    sqlx::query("INSERT INTO search_pages (page_id, indexed_seq, edited_at) VALUES ($1, 99, NULL)")
        .bind(good.0)
        .execute(pool)
        .await?;
    sqlx::query("INSERT INTO search_blocks (page_id, block_id, pos, body) VALUES ($1, 'planted', '', 'stale words')")
        .bind(good.0)
        .execute(pool)
        .await?;

    // A page whose history is not a history: bytes no document decodes.
    let broken = PageId::generate();
    tree_page(pool, broken, author).await?;
    journal.append(broken, author, &[0xFF; 4], EditMeta::default()).await?;

    let rebuilt = index::rebuild(pool, &journal).await?;
    be::eq!(rebuilt.indexed, 1, "the page after the failure was indexed just the same")?;
    be::eq!(
        rebuilt.failed.iter().map(|(page, _reason)| *page).collect::<Vec<_>>(),
        vec![broken],
        "the unreadable page is named"
    )?;
    let standing = rows(pool, good).await?;
    be::eq!(
        standing,
        vec![("G".to_owned(), "the good words".to_owned())],
        "the planted row gave way to the page's own"
    )?;
    let mark: i64 = sqlx::query_scalar("SELECT indexed_seq FROM search_pages WHERE page_id = $1")
        .bind(good.0)
        .fetch_one(pool)
        .await?;
    be::eq!(mark, 1, "even a planted mark above the head gives way: a lower bound overwrites it")?;
    let broken_mark: Option<i64> = sqlx::query_scalar("SELECT indexed_seq FROM search_pages WHERE page_id = $1")
        .bind(broken.0)
        .fetch_optional(pool)
        .await?;
    be::none!(broken_mark, "the failure leaves no half a row")?;
    Ok(())
}

/// The page's mark as written: who it names, and whether its time is the time of edit `seq`, to the
/// millisecond the SQL crosses.
async fn mark_of(pool: &PgPool, page: PageId, seq: i64) -> erris::Result<(Option<UserId>, bool)> {
    let (by, exact): (Option<uuid::Uuid>, bool) = sqlx::query_as(
        "SELECT s.edited_by, coalesce(floor(extract(epoch FROM s.edited_at) * 1000) = \
                (SELECT floor(extract(epoch FROM e.at) * 1000) FROM edits e \
                 WHERE e.page_id = s.page_id AND e.seq = $2), \
                false) \
         FROM search_pages s WHERE s.page_id = $1",
    )
    .bind(page.0)
    .bind(seq)
    .fetch_one(pool)
    .await?;
    Ok((by.map(UserId), exact))
}

/// Mutation this catches: the first edit's author named; an author written for a page with no edit;
/// `edited_by` left out of the upsert's `DO UPDATE` (a stale author after a later edit).
#[tokio::test]
#[ignore = "database"]
async fn the_mark_names_the_author_of_the_edit_it_read() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ana = member(pool).await?;
    let ben = member(pool).await?;
    let journal = journal(pool);

    let page = PageId::generate();
    tree_page(pool, page, ana).await?;
    let doc = page_doc(&[("A", "one block", false)]);
    journal.append(page, ana, &full_state(&doc), EditMeta::default()).await?;
    set_body(&doc, "A", "one block, by another hand")?;
    journal.append(page, ben, &full_state(&doc), EditMeta::default()).await?;
    index::reindex(pool, &journal, page).await?;
    let (by, exact) = mark_of(pool, page, 2).await?;
    be::eq!(by, Some(ben), "the mark names the author of edit 2, the head it read")?;
    be::sure!(exact, "and `edited_at` is edit 2's time")?;

    set_body(&doc, "A", "one block, back to the first hand")?;
    journal.append(page, ana, &full_state(&doc), EditMeta::default()).await?;
    index::reindex(pool, &journal, page).await?;
    let (by, exact) = mark_of(pool, page, 3).await?;
    be::eq!(by, Some(ana), "a later reading rewrites the author with the time")?;
    be::sure!(exact, "and `edited_at` is edit 3's time")?;

    let untouched = PageId::generate();
    tree_page(pool, untouched, ana).await?;
    index::reindex(pool, &journal, untouched).await?;
    let (by, _exact) = mark_of(pool, untouched, 0).await?;
    be::none!(by, "a page with no edit is named by nobody: the tree answers its creator")?;
    Ok(())
}

/// Mutation this catches: the segment branch missing (a sealed head named by nobody); the `edits` branch
/// missing (an unsealed head past the last run named by nobody). Reading the segment before the unsealed
/// edit is not caught: one edit never stands in both places, so the two orders answer alike.
#[tokio::test]
#[ignore = "database"]
async fn a_sealed_head_is_named_from_its_segment() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let sealer = member(pool).await?;
    let later = member(pool).await?;
    let page = PageId::generate();

    sqlx::query("INSERT INTO page_heads (page_id, last_seq) VALUES ($1, 3)").bind(page.0).execute(pool).await?;
    sqlx::query(
        "INSERT INTO segments (page_id, first_seq, last_seq, first_at, last_at, object_key, bytes, checksum, last_by) \
         VALUES ($1, 1, 3, now(), now(), 'k', 0, 'x', $2)",
    )
    .bind(page.0)
    .bind(sealer.0)
    .execute(pool)
    .await?;
    let last_ms: i64 = sqlx::query_scalar(
        "SELECT (floor(extract(epoch FROM last_at) * 1000))::bigint FROM segments WHERE page_id = $1",
    )
    .bind(page.0)
    .fetch_one(pool)
    .await?;
    let head = index::head_of(pool, page).await?;
    be::eq!(
        head,
        index::Head { seq: 3, edited_ms: Some(last_ms), edited_by: Some(sealer) },
        "a sealed head is named, and timed, from its segment"
    )?;

    sqlx::query("INSERT INTO edits (page_id, seq, author_id, at, payload) VALUES ($1, 4, $2, now(), '\\x00')")
        .bind(page.0)
        .bind(later.0)
        .execute(pool)
        .await?;
    sqlx::query("UPDATE page_heads SET last_seq = 4 WHERE page_id = $1").bind(page.0).execute(pool).await?;
    let head = index::head_of(pool, page).await?;
    be::eq!((head.seq, head.edited_by), (4, Some(later)), "an unsealed head past the run is named from `edits`")?;
    Ok(())
}

/// Ana edits, Ben comments on her words (D-035): the comment's edit moves the mark to the head, 2, while who and
/// when stay Ana's edit 1 (D-032), and the page is no longer stale; a rebuild answers the same.
///
/// Mutation this catches: the head's own author and time taken (`NOT comment` dropped from `HEAD_OF`: Ben, and edit
/// 2's time); `indexed_seq` set to the last edit that is no comment's (1: the page stale forever).
#[tokio::test]
#[ignore = "database"]
async fn a_comments_edit_leaves_last_edited_alone() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ana = member(pool).await?;
    let ben = member(pool).await?;
    let journal = journal(pool);

    let page = PageId::generate();
    tree_page(pool, page, ana).await?;
    let doc = page_doc(&[("A", "one block", false)]);
    journal.append(page, ana, &full_state(&doc), EditMeta::default()).await?;
    let thread = NewThread {
        id: ThreadId::generate(),
        comment: CommentId::generate(),
        block: "A".to_owned(),
        quote: "one".to_owned(),
        body: "Which one?".to_owned(),
    };
    set_body(&doc, "A", &format!("<span data-comment=\"{}\">one</span> block", thread.id))?;
    let meta = EditMeta { comment: Some(&thread), ..EditMeta::default() };
    journal.append(page, ben, &full_state(&doc), meta).await?;

    let reindexed = index::reindex(pool, &journal, page).await?;
    be::eq!(reindexed.seq, 2, "the mark reaches the head, the comment's edit included")?;
    let (by, exact) = mark_of(pool, page, 1).await?;
    be::eq!(by, Some(ana), "the page was last edited by Ana, not by Ben's comment")?;
    be::sure!(exact, "and `edited_at` is edit 1's time")?;
    let stale = index::stale(pool).await?;
    be::empty!(&stale, "the page is caught up: its mark stands at the head")?;

    let rebuilt = index::rebuild(pool, &journal).await?;
    be::eq!(rebuilt.indexed, 1, "the rebuild reads the page")?;
    let (by, exact) = mark_of(pool, page, 1).await?;
    be::eq!(by, Some(ana), "a rebuild names Ana too")?;
    be::sure!(exact, "with edit 1's time")?;
    let indexed: i64 = sqlx::query_scalar("SELECT indexed_seq FROM search_pages WHERE page_id = $1")
        .bind(page.0)
        .fetch_one(pool)
        .await?;
    be::eq!(indexed, 2, "and the mark at the head")?;
    let stale = index::stale(pool).await?;
    be::empty!(&stale, "still caught up after the rebuild")?;
    Ok(())
}

/// A sealed run of nothing but comments' edits names no edit (NULL `last_at`, `last_by`): the head past it is named,
/// and timed, from the run before it. A page whose only sealed run is such a run is named by nobody.
///
/// Mutation this catches: the newest segment read without `last_by IS NOT NULL` (the page named by nobody, or its time
/// lost, as soon as a run of comments is sealed).
#[tokio::test]
#[ignore = "database"]
async fn last_edited_reads_past_a_sealed_run_of_comments() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let ana = member(pool).await?;
    let page = PageId::generate();

    sqlx::query("INSERT INTO page_heads (page_id, last_seq) VALUES ($1, 5)").bind(page.0).execute(pool).await?;
    sqlx::query(
        "INSERT INTO segments (page_id, first_seq, last_seq, first_at, last_at, object_key, bytes, checksum, last_by) \
         VALUES ($1, 1, 3, now() - interval '1 hour', now() - interval '1 hour', 'k1', 0, 'x', $2), \
                ($1, 4, 5, now(), NULL, 'k2', 0, 'x', NULL)",
    )
    .bind(page.0)
    .bind(ana.0)
    .execute(pool)
    .await?;
    let last_ms: i64 = sqlx::query_scalar(
        "SELECT (floor(extract(epoch FROM last_at) * 1000))::bigint FROM segments \
         WHERE page_id = $1 AND first_seq = 1",
    )
    .bind(page.0)
    .fetch_one(pool)
    .await?;
    let head = index::head_of(pool, page).await?;
    be::eq!(
        head,
        index::Head { seq: 5, edited_ms: Some(last_ms), edited_by: Some(ana) },
        "the head past a sealed run of comments is named, and timed, from the run before it"
    )?;

    let comments_only = PageId::generate();
    sqlx::query("INSERT INTO page_heads (page_id, last_seq) VALUES ($1, 2)")
        .bind(comments_only.0)
        .execute(pool)
        .await?;
    sqlx::query(
        "INSERT INTO segments (page_id, first_seq, last_seq, first_at, last_at, object_key, bytes, checksum, last_by) \
         VALUES ($1, 1, 2, now(), NULL, 'k3', 0, 'x', NULL)",
    )
    .bind(comments_only.0)
    .execute(pool)
    .await?;
    let head = index::head_of(pool, comments_only).await?;
    be::eq!(
        head,
        index::Head { seq: 2, edited_ms: None, edited_by: None },
        "a page sealed with nothing but comments' edits is named by nobody"
    )?;
    Ok(())
}

/// A link row as read back: the block it stands in, its kind, and the page, block or file it names.
type LinkRow = (String, String, Option<uuid::Uuid>, Option<String>, Option<String>);

/// The page's link rows, in a fixed byte order.
async fn link_rows(pool: &PgPool, page: PageId) -> erris::Result<Vec<LinkRow>> {
    let read: Vec<LinkRow> = sqlx::query_as(
        "SELECT source_block, kind, target_page, target_block, target_asset FROM links WHERE source_page = $1 \
         ORDER BY source_block COLLATE \"C\", kind COLLATE \"C\", target_page, target_block COLLATE \"C\"",
    )
    .bind(page.0)
    .fetch_all(pool)
    .await?;
    Ok(read)
}

/// Mutation this catches: links added instead of replaced; a deleted block's links kept; a block without text
/// missing from `search_blocks` (the foreign key refuses its links and the whole reindex); a deleted column's
/// cell read.
#[tokio::test]
#[ignore = "database"]
async fn a_reindex_writes_the_links_whole() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let page = PageId::generate();
    tree_page(pool, page, author).await?;
    let journal = journal(pool);
    let (target, sub, hidden) = (PageId::generate().0, PageId::generate().0, PageId::generate().0);
    let asset = "c".repeat(64);

    let doc = Doc::new();
    // The root before the transaction: `get_or_insert_map` takes a write transaction of its own.
    let root = doc.get_or_insert_map("blocks");
    {
        let mut txn = doc.transact_mut();
        let m = root.insert(&mut txn, "m", MapPrelim::default());
        m.insert(&mut txn, "type", "p");
        m.insert(&mut txn, "pos", "a0");
        let html = format!(
            concat!(
                r##"<a href="#p/{target}">t</a> <a href="#p/{target}/b/tb">b</a> "##,
                r##"<a href="https://x.test/p/{target}#tb">u</a>"##,
            ),
            target = target
        );
        m.insert(&mut txn, "html", TextPrelim::new(html));
        let s = root.insert(&mut txn, "s", MapPrelim::default());
        s.insert(&mut txn, "type", "page");
        s.insert(&mut txn, "pos", "a1");
        s.insert(&mut txn, "page", sub.to_string());
        s.insert(&mut txn, "html", TextPrelim::new(""));
        let i = root.insert(&mut txn, "i", MapPrelim::default());
        i.insert(&mut txn, "type", "image");
        i.insert(&mut txn, "pos", "a2");
        i.insert(&mut txn, "src", format!("asset:{asset}"));
        i.insert(&mut txn, "html", TextPrelim::new(""));
        let d = root.insert(&mut txn, "d", MapPrelim::default());
        d.insert(&mut txn, "type", "divider");
        d.insert(&mut txn, "pos", "a3");
        d.insert(&mut txn, "html", TextPrelim::new(""));
        let t = root.insert(&mut txn, "t", MapPrelim::default());
        t.insert(&mut txn, "type", "table");
        t.insert(&mut txn, "pos", "a4");
        t.insert(&mut txn, "html", TextPrelim::new(""));
        let cols = t.insert(&mut txn, "cols", MapPrelim::default());
        let live = cols.insert(&mut txn, "c1", MapPrelim::default());
        live.insert(&mut txn, "pos", "a0");
        let dead = cols.insert(&mut txn, "c2", MapPrelim::default());
        dead.insert(&mut txn, "pos", "a1");
        dead.insert(&mut txn, "deleted", true);
        let rows = t.insert(&mut txn, "rows", MapPrelim::default());
        let row = rows.insert(&mut txn, "r1", MapPrelim::default());
        row.insert(&mut txn, "pos", "a0");
        let cells = row.insert(&mut txn, "cells", MapPrelim::default());
        cells.insert(&mut txn, "c1", TextPrelim::new(format!(r##"<a href="#p/{target}">c</a>"##)));
        cells.insert(&mut txn, "c2", TextPrelim::new(format!(r##"<a href="#p/{hidden}">h</a>"##)));
    }
    journal.append(page, author, &full_state(&doc), EditMeta::default()).await?;
    let done = index::reindex(pool, &journal, page).await?;
    be::eq!(
        done,
        Reindexed { seq: 1, blocks: 5, links: 6, people: Vec::new() },
        "every live block, and each of its links"
    )?;
    let tb = Some("tb".to_owned());
    let wanted: Vec<LinkRow> = vec![
        ("i".to_owned(), "asset".to_owned(), None, None, Some(asset.clone())),
        ("m".to_owned(), "block_mention".to_owned(), Some(target), tb.clone(), None),
        ("m".to_owned(), "mention".to_owned(), Some(target), None, None),
        ("m".to_owned(), "url".to_owned(), Some(target), tb, None),
        ("s".to_owned(), "page_block".to_owned(), Some(sub), None, None),
        ("t".to_owned(), "mention".to_owned(), Some(target), None, None),
    ];
    be::eq!(link_rows(pool, page).await?, wanted, "exactly the six links a reader sees, the deleted column's none")?;
    let divider: Option<String> =
        sqlx::query_scalar("SELECT body FROM search_blocks WHERE page_id = $1 AND block_id = 'd'")
            .bind(page.0)
            .fetch_optional(pool)
            .await?;
    be::eq!(divider, Some(String::new()), "the divider stands in the index with an empty body")?;

    // The paragraph deleted: its row and its three links go, the others stay.
    mark_deleted(&doc, "m")?;
    journal.append(page, author, &full_state(&doc), EditMeta::default()).await?;
    let done = index::reindex(pool, &journal, page).await?;
    be::eq!(done.links, 3, "the reindex replaces the links whole")?;
    let left = link_rows(pool, page).await?;
    be::eq!(left.len(), 3, "three link rows stand")?;
    be::sure!(left.iter().all(|row| row.0 != "m"), "no link of the deleted block stays")?;
    let blocks = rows(pool, page).await?;
    be::sure!(blocks.iter().all(|(id, _body)| id != "m"), "and no row of it either")?;
    Ok(())
}

/// Mutation this catches: `search rebuild` leaving the links empty.
#[tokio::test]
#[ignore = "database"]
async fn a_rebuild_refills_the_links() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let page = PageId::generate();
    tree_page(pool, page, author).await?;
    let journal = journal(pool);
    let target = PageId::generate().0;
    let html = format!(r##"<a href="#p/{target}">t</a>"##);
    journal.append(page, author, &page_update(&[("A", html.as_str(), false)]), EditMeta::default()).await?;
    index::reindex(pool, &journal, page).await?;
    sqlx::query("DELETE FROM links").execute(pool).await?;

    let rebuilt = index::rebuild(pool, &journal).await?;
    be::eq!(rebuilt.indexed, 1, "the page is read again")?;
    let wanted: Vec<LinkRow> = vec![("A".to_owned(), "mention".to_owned(), Some(target), None, None)];
    be::eq!(link_rows(pool, page).await?, wanted, "its link stands again")?;
    Ok(())
}

/// A row's files (D-059) record the uploads they name as links of the page, under the entry of its values; the value
/// cleared, they go with it.
///
/// Mutation this catches: the files' uploads not written as links (whatever removes unused files one day would take a
/// row's); the links kept when the value goes; the entry they stand under left out of `search_blocks`, so the foreign
/// key refuses the whole reindex.
#[tokio::test]
#[ignore = "database"]
async fn a_rows_files_are_links_and_go_with_the_value() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let page = PageId::generate();
    tree_page(pool, page, author).await?;
    let journal = journal(pool);
    let asset = "e".repeat(64);
    let doc = Doc::new();
    let values = doc.get_or_insert_map("values");
    {
        let mut txn = doc.transact_mut();
        let file: std::collections::HashMap<String, yrs::Any> = std::collections::HashMap::from([
            ("src".to_owned(), yrs::Any::from(format!("asset:{asset}"))),
            ("name".to_owned(), yrs::Any::from("plan.pdf")),
        ]);
        let value: std::collections::HashMap<String, yrs::Any> =
            std::collections::HashMap::from([("files".to_owned(), yrs::Any::from(vec![yrs::Any::from(file)]))]);
        values.insert(&mut txn, "f1", yrs::Any::from(value));
    }
    journal.append(page, author, &full_state(&doc), EditMeta::default()).await?;
    let done = index::reindex(pool, &journal, page).await?;
    be::eq!((done.blocks, done.links), (1, 1), "the values' entry and its one link")?;
    let wanted: Vec<LinkRow> = vec![("=values".to_owned(), "asset".to_owned(), None, None, Some(asset))];
    be::eq!(link_rows(pool, page).await?, wanted, "the upload, under the values' entry")?;

    {
        let mut txn = doc.transact_mut();
        values.remove(&mut txn, "f1");
    }
    journal.append(page, author, &full_state(&doc), EditMeta::default()).await?;
    let done = index::reindex(pool, &journal, page).await?;
    be::eq!((done.blocks, done.links), (0, 0), "nothing is left")?;
    be::eq!(link_rows(pool, page).await?, Vec::new(), "the link went with the value")?;
    Ok(())
}

/// The chip of `member` as the editor stores it.
fn chip(member: UserId) -> String {
    format!("<span data-person=\"{member}\">@Name</span>")
}

/// The page's `block_people` rows, in a fixed byte order.
async fn people_rows(pool: &PgPool, page: PageId) -> erris::Result<Vec<(String, UserId)>> {
    let read: Vec<(String, uuid::Uuid)> = sqlx::query_as(
        "SELECT block_id, member_id FROM block_people WHERE page_id = $1 ORDER BY block_id COLLATE \"C\", member_id",
    )
    .bind(page.0)
    .fetch_all(pool)
    .await?;
    Ok(read.into_iter().map(|(block, member)| (block, UserId(member))).collect())
}

/// Ann named in A: the first read writes her row and says her name came. Read again after an edit that names nobody
/// new: the same row, nobody said. Ann moved from A to B: her row moves, and she is said. Ann taken out and Ben put in:
/// Ben's row alone, and both said, each once.
///
/// Mutation this catches: people added instead of replaced; the rows read before after the blocks are deleted (every
/// name said on every read, or none); whose names changed compared by member alone (Ann's move said to nobody); a
/// member who left not said; a member said twice; a reindex writing no people.
#[tokio::test]
#[ignore = "database"]
async fn a_reindex_writes_the_people_whole_and_says_whose_names_changed() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let (ann, ben) = (member(pool).await?, member(pool).await?);
    let page = PageId::generate();
    tree_page(pool, page, author).await?;
    let journal = journal(pool);

    let named = format!("hi {}", chip(ann));
    let doc = page_doc(&[("A", named.as_str(), false), ("B", "plain", false)]);
    journal.append(page, author, &full_state(&doc), EditMeta::default()).await?;
    let done = index::reindex(pool, &journal, page).await?;
    be::eq!(done.people, vec![ann], "the first read says Ann's name came")?;
    be::eq!(people_rows(pool, page).await?, vec![("A".to_owned(), ann)], "Ann's row stands in A")?;

    set_body(&doc, "B", "plain still")?;
    journal.append(page, author, &full_state(&doc), EditMeta::default()).await?;
    let done = index::reindex(pool, &journal, page).await?;
    be::empty!(&done.people, "the same names as before: nobody is said")?;
    be::eq!(people_rows(pool, page).await?, vec![("A".to_owned(), ann)], "and the same row stands, once")?;

    set_body(&doc, "A", "hi")?;
    set_body(&doc, "B", &chip(ann))?;
    journal.append(page, author, &full_state(&doc), EditMeta::default()).await?;
    let done = index::reindex(pool, &journal, page).await?;
    be::eq!(done.people, vec![ann], "Ann moved to another block: she is said, once")?;
    be::eq!(people_rows(pool, page).await?, vec![("B".to_owned(), ann)], "her row moved to B")?;

    set_body(&doc, "B", &chip(ben))?;
    journal.append(page, author, &full_state(&doc), EditMeta::default()).await?;
    let done = index::reindex(pool, &journal, page).await?;
    let mut both = vec![ann, ben];
    both.sort();
    be::eq!(done.people, both, "Ann out and Ben in: both are said, each once")?;
    be::eq!(people_rows(pool, page).await?, vec![("B".to_owned(), ben)], "Ben's row alone stands")?;
    Ok(())
}

/// A block that names nobody stands with no row; a block naming an id no member has is read, its row kept, and the
/// reindex refuses nothing.
///
/// Mutation this catches: a foreign key from `block_people` to `users` (the whole reindex refused by one stray id); an
/// id no member has dropped.
#[tokio::test]
#[ignore = "database"]
async fn a_block_with_no_people_and_an_unknown_member_index() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let page = PageId::generate();
    tree_page(pool, page, author).await?;
    let journal = journal(pool);
    let stranger = UserId::generate();

    let named = chip(stranger);
    journal
        .append(page, author, &page_update(&[("A", "plain", false), ("B", named.as_str(), false)]), EditMeta::default())
        .await?;
    let done = index::reindex(pool, &journal, page).await?;
    be::eq!(
        done,
        Reindexed { seq: 1, blocks: 2, links: 0, people: vec![stranger] },
        "both blocks indexed, the stranger said"
    )?;
    be::eq!(people_rows(pool, page).await?, vec![("B".to_owned(), stranger)], "the stranger's row is kept")?;
    Ok(())
}

/// A page document holding these blocks — `(id, type, html, ticked)` —, each `pos` its id, a tick stored as the editor
/// stores one: `checked` set to `true`.
fn typed_doc(blocks: &[(&str, &str, &str, bool)]) -> Doc {
    let doc = Doc::new();
    let root = doc.get_or_insert_map("blocks");
    {
        let mut txn = doc.transact_mut();
        for (id, kind, html, ticked) in blocks {
            let entry = root.insert(&mut txn, *id, MapPrelim::default());
            entry.insert(&mut txn, "type", *kind);
            entry.insert(&mut txn, "pos", *id);
            entry.insert(&mut txn, "html", TextPrelim::new(*html));
            if *ticked {
                entry.insert(&mut txn, "checked", true);
            }
        }
    }
    doc
}

/// A date of `day` at 15:00 reminding `members` an hour before, at 14:00 UTC: the stored form.
fn reminding(day: &str, members: &[UserId]) -> String {
    let members: Vec<String> = members.iter().map(ToString::to_string).collect();
    let members = members.join(" ");
    let date = format!("data-date=\"{day}T15:00\" data-remind=\"1h\" data-at=\"{day}T14:00Z\" data-for=\"{members}\"");
    format!("<span {date}>{day} 15:00</span>")
}

/// The page's blocks' to-do columns: `(block, task_done, due)`, by block.
async fn task_rows(pool: &PgPool, page: PageId) -> erris::Result<Vec<(String, Option<bool>, Option<String>)>> {
    let rows = sqlx::query_as(
        "SELECT block_id, task_done, due FROM search_blocks WHERE page_id = $1 ORDER BY block_id COLLATE \"C\"",
    )
    .bind(page.0)
    .fetch_all(pool)
    .await?;
    Ok(rows)
}

/// The page's reminders: `(block, member, moment as text in UTC, date, pending)`, in a fixed order.
async fn reminder_rows(pool: &PgPool, page: PageId) -> erris::Result<Vec<(String, UserId, String, String, bool)>> {
    let rows: Vec<(String, uuid::Uuid, String, String, bool)> = sqlx::query_as(
        "SELECT block_id, member_id, to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI'), date, pending
         FROM block_reminders WHERE page_id = $1 ORDER BY block_id COLLATE \"C\", member_id, at",
    )
    .bind(page.0)
    .fetch_all(pool)
    .await?;
    Ok(rows.into_iter().map(|(block, member, at, date, pending)| (block, UserId(member), at, date, pending)).collect())
}

/// A ticked to-do with a date and one not ticked without one get their columns, a paragraph none; Ann and Ben reminded
/// in 2199 are pending and said, a reminder of 2000 new to the page is not pending. A reminder told (`pending` cleared)
/// stays told through the next read, and nobody is said; its date moved, the old reminder goes, the new one is pending,
/// and both members are said.
///
/// Mutation this catches: the to-do columns not written or written for every block; the due taken from the wrong date;
/// `pending` derived anew on every read (a told reminder told again); a reminder long past made pending; the members
/// whose reminders came or went not said; the reminders added instead of replaced.
#[tokio::test]
#[ignore = "database"]
async fn a_reindex_writes_to_dos_and_reminders_and_keeps_what_was_told() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let (ann, ben) = (member(pool).await?, member(pool).await?);
    let page = PageId::generate();
    tree_page(pool, page, author).await?;
    let journal = journal(pool);

    let soon = reminding("2199-01-02", &[ann, ben]);
    let past = reminding("2000-01-02", &[ann]);
    let ticked = format!("ship by {soon}");
    let doc = typed_doc(&[
        ("A", "todo", ticked.as_str(), true),
        ("B", "todo", "nothing set", false),
        ("C", "p", past.as_str(), false),
    ]);
    journal.append(page, author, &full_state(&doc), EditMeta::default()).await?;
    let done = index::reindex(pool, &journal, page).await?;
    let mut both = vec![ann, ben];
    both.sort();
    be::eq!(done.people, both, "the first read says Ann and Ben")?;
    let tasks = vec![
        ("A".to_owned(), Some(true), Some("2199-01-02T15:00".to_owned())),
        ("B".to_owned(), Some(false), None),
        ("C".to_owned(), None, None),
    ];
    be::eq!(task_rows(pool, page).await?, tasks, "the to-dos and their days")?;
    let row = |block: &str, member: UserId, day: &str, pending: bool| {
        (block.to_owned(), member, format!("{day}T14:00"), format!("{day}T15:00"), pending)
    };
    let mut wanted = vec![row("A", ann, "2199-01-02", true), row("A", ben, "2199-01-02", true)];
    wanted.sort_by_key(|row| row.1);
    wanted.push(row("C", ann, "2000-01-02", false));
    be::eq!(reminder_rows(pool, page).await?, wanted, "the moment to come pending, the one long past not")?;

    sqlx::query("UPDATE block_reminders SET pending = false WHERE page_id = $1 AND member_id = $2")
        .bind(page.0)
        .bind(ann.0)
        .execute(pool)
        .await?;
    set_body(&doc, "B", "still nothing")?;
    journal.append(page, author, &full_state(&doc), EditMeta::default()).await?;
    let done = index::reindex(pool, &journal, page).await?;
    be::empty!(&done.people, "the same reminders: nobody is said")?;
    let told = reminder_rows(pool, page).await?;
    let ann_pending: Vec<bool> = told.iter().filter(|row| row.1 == ann).map(|row| row.4).collect();
    be::eq!(ann_pending, vec![false, false], "what was told stays told")?;

    let moved = format!("ship by {}", reminding("2199-01-03", &[ann, ben]));
    set_body(&doc, "A", &moved)?;
    journal.append(page, author, &full_state(&doc), EditMeta::default()).await?;
    let done = index::reindex(pool, &journal, page).await?;
    be::eq!(done.people, both, "the date moved: both are said")?;
    let mut wanted = vec![row("A", ann, "2199-01-03", true), row("A", ben, "2199-01-03", true)];
    wanted.sort_by_key(|row| row.1);
    wanted.push(row("C", ann, "2000-01-02", false));
    be::eq!(reminder_rows(pool, page).await?, wanted, "the new moment pending, the old one gone")?;
    Ok(())
}

/// A reminder new to the page whose moment lies a minute before the edit that brought it is pending; one three minutes
/// before is not. The moments are read from the edit's own time, so the test holds whenever it runs.
///
/// Mutation this catches: the grace dropped (a reminder set for the minute now never told) or widened past two
/// minutes; the moment compared with the time of the read instead of the edit.
#[tokio::test]
#[ignore = "database"]
async fn a_reminder_just_gone_is_told_and_one_long_gone_is_not() -> erris::Result<()> {
    let database = Database::migrated().await?;
    let pool = database.pool();
    let author = member(pool).await?;
    let ann = member(pool).await?;
    let page = PageId::generate();
    tree_page(pool, page, author).await?;
    let journal = journal(pool);
    let doc = typed_doc(&[("A", "p", "first", false), ("B", "p", "", false)]);
    journal.append(page, author, &full_state(&doc), EditMeta::default()).await?;
    // A minute and three minutes before the page's one edit so far, as a wall clock in UTC.
    let (just, long): (String, String) = sqlx::query_as(
        "SELECT to_char((max(at) - interval '1 minute') AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI'),
                to_char((max(at) - interval '3 minutes') AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI')
         FROM edits WHERE page_id = $1",
    )
    .bind(page.0)
    .fetch_one(pool)
    .await?;
    let chip = |wall: &str| {
        format!(
            "<span data-date=\"{wall}\" data-remind=\"0\" data-at=\"{wall}Z\" data-for=\"{ann}\">{}</span>",
            wall.replace('T', " ")
        )
    };
    set_body(&doc, "A", &chip(&just))?;
    set_body(&doc, "B", &chip(&long))?;
    // The reminders come with this edit: its time is the page's last edit, the one they are measured against.
    journal.append(page, author, &full_state(&doc), EditMeta::default()).await?;
    index::reindex(pool, &journal, page).await?;
    let pending: Vec<(String, bool)> = reminder_rows(pool, page).await?.into_iter().map(|row| (row.0, row.4)).collect();
    be::eq!(pending, vec![("A".to_owned(), true), ("B".to_owned(), false)], "a minute gone told, three not")?;
    Ok(())
}
