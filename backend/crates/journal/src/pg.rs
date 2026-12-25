//! The journal that keeps a page's edits in PostgreSQL and its sealed runs in an [`ObjectStore`].
//!
//! The whole crate exists for the first principle, and this module is where it bites:
//!
//! - [`append`](model::journal::Journal::append) answers `Ok` only after its transaction commits, and one
//!   failed append burns no number and leaves no row: the version row the edit extends or opens (D-019) and
//!   the tree's copies of the edit's title (D-014) and icon (D-021) ride in that very transaction;
//! - [`load`](model::journal::Journal::load) reads the segment index and the unsealed edits in one snapshot,
//!   so a seal committing meanwhile cannot leave an edit in neither place or in both, and it refuses a
//!   history with a hole, a missing object or a changed object instead of returning less than everything —
//!   and a load may stop at an edit ([`load_through`](model::journal::Journal::load_through)), reading the
//!   page exactly as it read right after that edit;
//! - [`seal`](PgJournal::seal) writes the object and reads it back before it deletes anything, and the delete
//!   rides in the same transaction as the index row that replaces the rows it removes.

use crate::segment::{self, Record};
use crate::store::ObjectStore;
use erris::prelude::*;
use model::comment::mentions_of;
use model::id::{PageId, UserId};
use model::journal::{EditMeta, Journal};
use sqlx::postgres::{PgAdvisoryLock, PgConnection};
use sqlx::{Connection, PgPool};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use uuid::Uuid;

/// What the journal says about a stored history it cannot answer with: a defect it names, riding inside the
/// `erris::Report` a load fails with. Every one of them means “refuse”, never “skip”: an edit this crate
/// cannot read is never an edit left out.
#[derive(Debug, thiserror::Error)]
pub enum Error {
    /// Sequence numbers do not run 1..=last without a hole between segments and unsealed edits.
    #[error("page {page}: the history is not continuous: expected sequence {expected}, found {found}")]
    Gap { page: PageId, expected: i64, found: i64 },
    /// The index names an object the store does not have.
    #[error("page {page}: the index names segment object `{object_key}`, which the store does not have")]
    SegmentMissing { page: PageId, object_key: String },
    /// The walk ended before the edit the load reads to: edits that were stored are in neither place.
    #[error(
        "page {page}: the history ends at sequence {through}, \
         but the load reads through sequence {wanted}, which was stored"
    )]
    Truncated { page: PageId, wanted: i64, through: i64 },
    /// An object's bytes are not what was sealed (checksum or framing).
    #[error("page {page}: segment object `{object_key}` does not hold what was sealed into it")]
    SegmentCorrupt { page: PageId, object_key: String },
}

/// When the unsealed part of a page is due for sealing, and how big one segment may be.
#[derive(Debug, Clone, Copy)]
pub struct SealLimits {
    /// A page is due when its unsealed rows number more than this.
    pub due_edits: usize,
    /// A page is due when its unsealed payloads weigh more than this many bytes.
    pub due_bytes: usize,
    /// The most payload bytes one seal puts into one object — always at least one edit, however big it is.
    pub max_segment_bytes: usize,
}

impl Default for SealLimits {
    /// Seal a page once its unsealed part passes 500 edits or 1 MiB of payload, in segments of at most
    /// 8 MiB of payload: a page edited at a keystroke a second seals about every eight minutes, and one
    /// seal never holds an object an object store would mind.
    fn default() -> Self {
        Self { due_edits: 500, due_bytes: 1_048_576, max_segment_bytes: 8_388_608 }
    }
}

/// The run one [`PgJournal::seal`] moved into an object.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Sealed {
    /// The first edit number in the object.
    pub first_seq: i64,
    /// The last edit number in the object.
    pub last_seq: i64,
    /// Where the object lives: [`PgJournal`]'s key for that run, derived from the numbers alone.
    pub object_key: String,
}

/// One version of a page's history (D-019): a run of consecutive edits.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Version {
    /// The number of its first edit.
    pub first_seq: i64,
    /// The number of its last edit: what names the version.
    pub last_seq: i64,
    /// When its first edit was stored, in milliseconds since the Unix epoch.
    pub first_at_ms: i64,
    /// When its last edit that changed the page was stored, in milliseconds since the Unix epoch: a comment's edit
    /// (D-035) moves `last_seq` alone.
    pub last_at_ms: i64,
    /// Everyone who changed the page in it, in the order of their first edit in it.
    pub authors: Vec<VersionAuthor>,
    /// The edit whose page this version restored, when it is a restore (D-020).
    pub restored_from: Option<i64>,
    /// The name a member gave it, with who gave it and when; `None` for a version never named or whose
    /// name was cleared.
    pub name: Option<VersionName>,
}

/// A member as a version lists them.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VersionAuthor {
    pub id: UserId,
    /// The display name the member's last sign-in carried.
    pub name: String,
}

/// A version's name.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VersionName {
    pub text: String,
    pub by: VersionAuthor,
    /// When it was given, in milliseconds since the Unix epoch.
    pub at_ms: i64,
}

/// The journal of [`model::journal::Journal`]: every acknowledged edit stands in PostgreSQL's `edits` until
/// [`seal`](Self::seal)`d` into the object store, and the page loads as its segments plus its unsealed rows.
///
/// A room may rely on the trait's contract word for word: `append` answers only from the commit; `load`
/// answers with everything or with an [`Error`]; the same update appended twice is stored twice, because
/// deduplicating could drop a distinct edit that merely looks the same.
pub struct PgJournal<S: ObjectStore> {
    pool: PgPool,
    store: Arc<S>,
    limits: SealLimits,
}

impl<S: ObjectStore> PgJournal<S> {
    /// A journal over `pool`, sealing into `store` under `limits`. The pool is shared with appends: a seal
    /// holds one connection for its whole run (its advisory lock lives on it), including while it waits for
    /// the lock and for the object store. Whoever schedules seals runs them one at a time, or a store that
    /// hangs lets waiting sealers take every connection and appends stop being acknowledged.
    pub fn new(pool: PgPool, store: Arc<S>, limits: SealLimits) -> Self {
        Self { pool, store, limits }
    }

    /// Pages whose unsealed edits passed `due_edits` or `due_bytes`.
    ///
    /// A page appears at most once and the answer is stable in `page_id` order; the counting is one SQL
    /// sweep, so a periodic caller asks the database once, not once per page.
    pub async fn due(&self) -> erris::Result<Vec<PageId>> {
        let due_edits =
            i64::try_from(self.limits.due_edits).wrap_report("due_edits does not fit in the database's bigint")?;
        let due_bytes =
            i64::try_from(self.limits.due_bytes).wrap_report("due_bytes does not fit in the database's bigint")?;
        let pages: Vec<Uuid> =
            sqlx::query_scalar(DUE_PAGES).bind(due_edits).bind(due_bytes).fetch_all(&self.pool).await?;
        Ok(pages.into_iter().map(PageId).collect())
    }

    /// Seals the oldest unsealed edits of the page into one segment, at most `max_segment_bytes` of payload
    /// (always at least one edit). `None` when the page has no unsealed edit.
    ///
    /// The run must continue the page's sealed history without a hole, or the seal refuses with
    /// [`Error::Gap`] and touches nothing: an object indexed over a hole could never be read back. The
    /// object is written and read back before anything is deleted, and only then do the index row and the
    /// delete commit — together, or not at all. A failure anywhere leaves every row exactly where it was. An
    /// object an aborted seal left behind is never indexed and never read; a retry of the same run writes
    /// the same bytes under the same key, while a retry after more edits arrived seals a longer run under a
    /// new key and leaves the old object unused in the store.
    pub async fn seal(&self, page: PageId) -> erris::Result<Option<Sealed>> {
        // The per-page advisory lock spans the whole operation: two sealers of one page never read the
        // same rows and never race each other's delete, and sealers of other pages never wait.
        let conn = self.pool.acquire().await?;
        let lock = PgAdvisoryLock::new(seal_lock_name(page));
        let mut page_lock = lock.acquire(conn).await?;
        // Every answer, a refusal included, lets the lock go before it returns. A dropped guard would only
        // queue the unlock, flushed when the pool tests the connection on its way back, in a task of its own;
        // releasing here keeps the unlock before the answer. A failed transaction inside has already queued
        // its rollback, which runs first.
        let outcome = self.seal_locked(&mut page_lock, page).await;
        page_lock.release_now().await?;
        outcome
    }

    /// [`seal`](Self::seal)'s work, on the connection that holds the page's lock.
    async fn seal_locked(&self, conn: &mut PgConnection, page: PageId) -> erris::Result<Option<Sealed>> {
        let rows = oldest_unsealed(conn, page, self.limits.max_segment_bytes).await?;
        let bounds = match (rows.first(), rows.last()) {
            (Some(first), Some(last)) => Some((first.seq, last.seq)),
            _ => None,
        };
        let Some((first_seq, last_seq)) = bounds else {
            return Ok(None);
        };

        // The run must start right after the page's last sealed edit and run without a hole: rows the walk
        // refuses stay where they are, for an operator to look at.
        let sealed_through: Option<i64> = sqlx::query_scalar(SEALED_THROUGH).bind(page.0).fetch_one(&mut *conn).await?;
        let mut expected = sealed_through.unwrap_or(0).checked_add(1).ok_or_report("the sealed run passes bigint")?;
        for row in &rows {
            let advanced = walk(expected, row.seq, page)?;
            expected = advanced;
        }

        let key = object_key(page, first_seq, last_seq);
        let object = segment::encode(&rows)?;
        let checksum = blake3::hash(&object).to_hex().to_string();
        let bytes =
            i64::try_from(object.len()).wrap_report(format_args!("the sealed object `{key}` of page {page}"))?;

        // The object before the rows: an edit leaves `edits` only once the bytes that hold it are stored —
        // and seen back, because a store that answers `Ok` and keeps nothing must not cost the rows.
        self.store.put(&key, object.clone()).await?;
        let kept = self.store.get(&key).await?.is_some_and(|back| back == object);
        if !kept {
            return Err(erris::report!(
                "refusing to seal page {page}: the object store did not keep `{key}` as it was written; \
                 the edits stay where they are"
            ));
        }

        // One transaction on the locked connection: the index row and the delete stand and fall together,
        // so no edit ever sits in neither place.
        let mut tx = conn.begin().await?;
        sqlx::query(SEAL_INSERT_SEGMENT)
            .bind(page.0)
            .bind(first_seq)
            .bind(last_seq)
            .bind(&key)
            .bind(bytes)
            .bind(&checksum)
            .execute(&mut *tx)
            .await?;
        let deleted =
            sqlx::query(SEAL_DELETE_EDITS).bind(page.0).bind(first_seq).bind(last_seq).execute(&mut *tx).await?;
        let want = u64::try_from(rows.len()).wrap_report("the sealed run does not fit in a row count")?;
        let got = deleted.rows_affected();
        let intact = got == want;
        if !intact {
            // Rows vanished between the read and the delete — outside this lock that is impossible, and if
            // it somehow happened the seal was not what the delete removed: roll the whole thing back.
            return Err(erris::report!(
                "refusing to seal page {page}: the delete took {got} edit rows, not the {want} sealed; \
                 the transaction is rolled back"
            ));
        }
        // The lock is let go only after this commit: until it is through, this seal's rows are owed to it.
        tx.commit().await?;
        Ok(Some(Sealed { first_seq, last_seq, object_key: key }))
    }

    /// The page's versions, newest first: at most `limit`, and only those whose last edit comes before edit
    /// `before` when it is given. A page never edited, or one the tree does not know, answers none.
    pub async fn versions(&self, page: PageId, before: Option<i64>, limit: i64) -> erris::Result<Vec<Version>> {
        let rows: Vec<VersionRow> =
            sqlx::query_as(VERSIONS_OF).bind(page.0).bind(before).bind(limit).fetch_all(&self.pool).await?;
        self.listed(page, rows).await
    }

    /// The versions the `rows` of `page` hold, in their order, each member with the name they have today.
    async fn listed(&self, page: PageId, rows: Vec<VersionRow>) -> erris::Result<Vec<Version>> {
        if rows.is_empty() {
            return Ok(Vec::new());
        }
        // Every member id the rows name — every author, and the namer where there is one — in one query.
        let mut ids: HashSet<Uuid> = HashSet::new();
        for row in &rows {
            ids.extend(row.4.iter().copied());
            ids.extend(row.7);
        }
        let id_list: Vec<Uuid> = ids.into_iter().collect();
        let members: Vec<(Uuid, String)> = sqlx::query_as(MEMBER_NAMES).bind(id_list).fetch_all(&self.pool).await?;
        let names: HashMap<Uuid, String> = members.into_iter().collect();
        let mut versions: Vec<Version> = Vec::new();
        for row in rows {
            let (first_seq, last_seq, first_at_ms, last_at_ms, authors, restored_from, name, named_by, named_at) = row;
            let mut listed: Vec<VersionAuthor> = Vec::new();
            for id in &authors {
                let name = names.get(id).ok_or_report(format_args!(
                    "page {page}: the version {first_seq}-{last_seq} lists author {id}, \
                     who has no users row"
                ))?;
                listed.push(VersionAuthor { id: UserId(*id), name: name.clone() });
            }
            let named = match (name, named_by, named_at) {
                (Some(text), Some(by), Some(at_ms)) => {
                    let by_name = names.get(&by).ok_or_report(format_args!(
                        "page {page}: the version {first_seq}-{last_seq} was named by {by}, \
                         who has no users row"
                    ))?;
                    let by = VersionAuthor { id: UserId(by), name: by_name.clone() };
                    Some(VersionName { text, by, at_ms })
                }
                (None, None, None) => None,
                _ => {
                    return Err(erris::report!(
                        "page {page}: the version {first_seq}-{last_seq} holds a name with no namer or no time; \
                         the table's CHECK makes this impossible"
                    ));
                }
            };
            versions.push(Version {
                first_seq,
                last_seq,
                first_at_ms,
                last_at_ms,
                authors: listed,
                restored_from,
                name: named,
            });
        }
        Ok(versions)
    }

    /// Names the version of `page` that holds edit `seq`, renames it, or clears its name (`name` `None`), as
    /// `by`; answers the version as the list reads it, or `None` when the history holds no edit `seq`. A name
    /// closes the version: the next edit opens a new one. Clearing keeps it closed. The name arrives checked
    /// (the API folds and limits it); the table refuses an empty one or one past 100 characters.
    pub async fn name_version(
        &self,
        page: PageId,
        seq: i64,
        name: Option<&str>,
        by: UserId,
    ) -> erris::Result<Option<Version>> {
        let named: Option<VersionRow> = sqlx::query_as(NAME_VERSION)
            .bind(page.0)
            .bind(seq)
            .bind(name)
            .bind(by.0)
            .fetch_optional(&self.pool)
            .await?;
        let rows: Vec<VersionRow> = named.into_iter().collect();
        let versions = self.listed(page, rows).await?;
        Ok(versions.into_iter().next())
    }

    /// The page's segment index and unsealed rows as of one snapshot, and the history they describe: every
    /// update oldest first through `through` when it is given — a load may stop at an edit — the whole
    /// history when it is `None`, or the [`Error`] naming why the history cannot be answered that far.
    async fn load_snapshot(&self, page: PageId, through: Option<i64>) -> erris::Result<Option<Vec<Vec<u8>>>> {
        let limit = through.unwrap_or(i64::MAX);
        // One snapshot for both reads: a seal committing between them must not be able to leave an edit
        // in neither place (deleted from `edits`, absent from the index already read) nor in both.
        // `REPEATABLE READ` pins what these two SELECTs see; `READ ONLY` promises this transaction
        // changes nothing.
        let mut tx = self.pool.begin_with(SNAPSHOT_BEGIN).await?;
        let segments: Vec<SegmentIndex> =
            sqlx::query_as(SEGMENTS_OF).bind(page.0).bind(limit).fetch_all(&mut *tx).await?;
        let edits: Vec<(i64, Vec<u8>)> = sqlx::query_as(EDITS_OF).bind(page.0).bind(limit).fetch_all(&mut *tx).await?;
        let head: Option<i64> = sqlx::query_scalar(HEAD_OF).bind(page.0).fetch_optional(&mut *tx).await?;
        tx.commit().await?;
        let head = head.unwrap_or(0);
        let lacking = match through {
            Some(seq) => seq < 1 || seq > head,
            None => false,
        };
        if lacking {
            return Ok(None);
        }

        // Segments are read after the snapshot closed, never inside it: they are immutable and nothing
        // ever deletes one, so the store may answer them at its own pace without holding a database
        // transaction open.
        let mut updates = Vec::new();
        let mut expected: i64 = 1;
        for row in &segments {
            let records = self.read_segment(page, row).await?;
            for record in records {
                // Only the last segment can hold edits past the limit, and `decode` has checked the whole
                // object; the walk stops at the edit the load reads to.
                if record.seq > limit {
                    break;
                }
                let advanced = walk(expected, record.seq, page)?;
                expected = advanced;
                updates.push(record.payload);
            }
        }
        for (seq, payload) in edits {
            let advanced = walk(expected, seq, page)?;
            expected = advanced;
            updates.push(payload);
        }
        // A walk without a hole can still stop short: the newest rows, or everything, lost. The walk must
        // end exactly at the edit the load reads to — `through`, or the head for a whole load.
        let through_walked = expected.checked_sub(1).ok_or_report("the walk starts at 1")?;
        let want = through.unwrap_or(head);
        if through_walked != want {
            return Err(Error::Truncated { page, wanted: want, through: through_walked }.into());
        }
        Ok(Some(updates))
    }

    /// The object one index row names, checked against that row and decoded: length and checksum first, so
    /// an object that is not the sealed one fails before a byte of it is trusted.
    async fn read_segment(&self, page: PageId, row: &SegmentIndex) -> erris::Result<Vec<Record>> {
        let (first_seq, last_seq, key, bytes, checksum) = row;
        let object =
            self.store.get(key).await?.ok_or_report_with(|| Error::SegmentMissing { page, object_key: key.clone() })?;
        let kept_bytes =
            i64::try_from(object.len()).wrap_report(format_args!("the segment object `{key}` of page {page}"))?;
        let right_length = kept_bytes == *bytes;
        let sum = blake3::hash(&object).to_hex().to_string();
        let right_checksum = sum == *checksum;
        if !right_length || !right_checksum {
            let typed: erris::Report = Error::SegmentCorrupt { page, object_key: key.clone() }.into();
            return Err(typed.with_message(format!(
                "the object `{key}` holds {} bytes with checksum {sum}; \
                 its index names {bytes} bytes with checksum {checksum}",
                object.len()
            )));
        }
        segment::decode(&object, page, key, *first_seq, *last_seq)
    }
}

impl<S: ObjectStore> Journal for PgJournal<S> {
    /// The page's stored updates, oldest first; a page nothing was appended to loads as no updates.
    async fn load(&self, page: PageId) -> erris::Result<Vec<Vec<u8>>> {
        let updates = self.load_snapshot(page, None).await?;
        updates.ok_or_report(format_args!("page {page}: a whole load always answers"))
    }

    /// The page's stored updates through edit `seq`, oldest first; `None` when the history holds no such
    /// edit — the page as it read right after that edit.
    async fn load_through(&self, page: PageId, seq: i64) -> erris::Result<Option<Vec<Vec<u8>>>> {
        self.load_snapshot(page, Some(seq)).await
    }

    /// Stores one edit of `author` after every edit stored before it, answering `Ok` only once the commit says it is
    /// stored (D-008). Everything the room knows about the edit rides in the very transaction that stores it: the
    /// version row the edit extends or opens (D-019), the title's copy for the tree when the edit changed the
    /// document's title (D-014), the icon's copy when it changed the icon (D-021), the copy of a row's values when it
    /// changed them (D-052), the edit a restore restores (D-020), the forwards of the blocks a move wrote (D-022) with
    /// the threads and the Inbox entries that go along, and the thread a comment on selected text opens with its first
    /// comment (D-035). A `restored_from` naming no earlier edit is refused by the table's check, and the whole edit
    /// rolls back with the refusal; an edit carrying both a comment and a restore is refused before anything is
    /// written. A page with no `pages` row is no error — the copies simply touch zero rows — unless the edit moves
    /// blocks into it or opens a thread on it: that edit is refused whole. The statements are [`append_in`]'s.
    async fn append(&self, page: PageId, author: UserId, update: &[u8], meta: EditMeta<'_>) -> erris::Result<()> {
        let mut tx = self.pool.begin().await?;
        append_in(&mut tx, page, author, update, meta).await?;
        tx.commit().await?;
        Ok(())
    }

    /// The database `page` is a row of: its parent, when that parent is a database (D-052); `None` for any other page
    /// and for one the tree does not hold.
    async fn database_of(&self, page: PageId) -> erris::Result<Option<PageId>> {
        let database: Option<Uuid> = sqlx::query_scalar(DATABASE_OF).bind(page.0).fetch_optional(&self.pool).await?;
        Ok(database.map(PageId))
    }
}

/// Stores one edit of `author` inside the caller's open transaction, using [`PgJournal::append`]'s statements: the next
/// number, edit, version, the tree's title and icon copies, the copy of the values, the forwards of the blocks a move
/// wrote with the threads and the Inbox entries that go along, and the thread a comment on selected text opens with its
/// first comment (D-035). A comment's edit moves the newest version's end over itself and nothing else of it, while any
/// other edit extends that version or opens one, and either finding no version to continue opens one (D-019). Nothing
/// is stored until the caller commits; rollback burns no number and leaves no row. On any error the caller must roll
/// back the transaction; a refusal does not necessarily abort it.
///
/// Every edit of a page that exists goes through the page's room (D-008). This is for a page no room can hold: one
/// whose `pages` row the same transaction inserts — a page's copy (D-030).
pub async fn append_in(
    conn: &mut PgConnection,
    page: PageId,
    author: UserId,
    update: &[u8],
    meta: EditMeta<'_>,
) -> erris::Result<()> {
    // A comment's edit joins a version and a restore opens one: no edit is both, and such an edit is refused before
    // anything is written, never stored with the restore's marker dropped.
    let both = meta.comment.is_some() && meta.restored_from.is_some();
    if both {
        return Err(erris::report!("page {page}: an edit is a comment's or a restore, never both"));
    }
    // A move files forwards into the page and takes threads and Inbox entries there: a page without its `pages` row
    // refuses it whole, whatever it would take along. The row is held against a purge until the commit.
    if !meta.forwards.is_empty() {
        let held: Option<Uuid> = sqlx::query_scalar(HOLD_PAGE).bind(page.0).fetch_optional(&mut *conn).await?;
        if held.is_none() {
            return Err(erris::report!("page {page}: blocks cannot move into a page the tree does not hold"));
        }
    }
    // One transaction for the number, the row, the version and the copies: a failed append burns no
    // number and leaves no half-written edit, because a rollback takes the bumped `page_heads` row
    // with it. The upsert's row lock orders simultaneous appends of one page — each waits for the
    // previous commit and takes the next number — while pages never touch one another's row.
    let seq: i64 = sqlx::query_scalar(NEXT_SEQ).bind(page.0).fetch_one(&mut *conn).await?;
    sqlx::query(INSERT_EDIT)
        .bind(page.0)
        .bind(seq)
        .bind(author.0)
        .bind(update)
        .bind(meta.comment.is_some())
        .execute(&mut *conn)
        .await?;
    // A comment's edit only moves the newest version's end over itself (D-035); any other edit extends it when it
    // continues it. Either touching nothing opens a version: an edit is never refused for want of one.
    let continued = match meta.comment {
        Some(_) => sqlx::query(JOIN_VERSION).bind(page.0).bind(seq).execute(&mut *conn).await?,
        None => {
            sqlx::query(EXTEND_VERSION)
                .bind(page.0)
                .bind(seq)
                .bind(author.0)
                .bind(meta.restored_from)
                .execute(&mut *conn)
                .await?
        }
    };
    let opens = continued.rows_affected() == 0;
    if opens {
        let opened = sqlx::query(OPEN_VERSION)
            .bind(page.0)
            .bind(seq)
            .bind(author.0)
            .bind(meta.restored_from)
            .execute(&mut *conn)
            .await?;
        let one = opened.rows_affected() == 1;
        if !one {
            return Err(erris::report!("page {page}: edit {seq} opened no version; the caller must roll back"));
        }
    }
    if let Some(title) = meta.title {
        sqlx::query(SET_TITLE).bind(page.0).bind(title).execute(&mut *conn).await?;
    }
    if let Some(icon) = meta.icon {
        sqlx::query(SET_ICON).bind(page.0).bind(icon).execute(&mut *conn).await?;
    }
    if let Some(values) = meta.values {
        match values {
            Some(values) => {
                sqlx::query(SET_VALUES).bind(page.0).bind(values.to_string()).execute(&mut *conn).await?;
            }
            None => {
                sqlx::query(CLEAR_VALUES).bind(page.0).execute(&mut *conn).await?;
            }
        }
    }
    if !meta.forwards.is_empty() {
        // Three parallel arrays: where each moved block stood (page, id) and the id this edit gave it here.
        let from_pages: Vec<Uuid> = meta.forwards.iter().map(|forward| forward.from_page.0).collect();
        let from_blocks: Vec<&str> = meta.forwards.iter().map(|forward| forward.from_block.as_str()).collect();
        let to_blocks: Vec<&str> = meta.forwards.iter().map(|forward| forward.to_block.as_str()).collect();
        sqlx::query(SET_FORWARDS)
            .bind(page.0)
            .bind(&from_pages)
            .bind(&from_blocks)
            .bind(&to_blocks)
            .execute(&mut *conn)
            .await?;
        // The threads go with their blocks (D-035), the block's own first: every move takes the rows in one order.
        sqlx::query(MOVE_BLOCK_THREADS)
            .bind(page.0)
            .bind(&from_pages)
            .bind(&from_blocks)
            .bind(&to_blocks)
            .execute(&mut *conn)
            .await?;
        // One element per mark, in three parallel arrays: the thread, the page its block left, its block here.
        let marked = meta.forwards.iter().flat_map(|forward| forward.marks.iter().map(move |mark| (mark, forward)));
        let (threads, (mark_pages, mark_blocks)): (Vec<Uuid>, (Vec<Uuid>, Vec<&str>)) =
            marked.map(|(mark, forward)| (mark.0, (forward.from_page.0, forward.to_block.as_str()))).unzip();
        if !threads.is_empty() {
            sqlx::query(MOVE_TEXT_THREADS)
                .bind(page.0)
                .bind(threads)
                .bind(mark_pages)
                .bind(mark_blocks)
                .execute(&mut *conn)
                .await?;
        }
        // The Inbox entries of the blocks' text go with them too (D-036). After every thread: a reply holds its thread
        // and then writes the Inbox, so a move that took the Inbox first would wait for it in a ring.
        sqlx::query(MOVE_BLOCK_INBOX)
            .bind(page.0)
            .bind(&from_pages)
            .bind(&from_blocks)
            .bind(&to_blocks)
            .execute(&mut *conn)
            .await?;
    }
    if let Some(thread) = meta.comment {
        sqlx::query(INSERT_THREAD)
            .bind(thread.id.0)
            .bind(page.0)
            .bind(&thread.block)
            .bind(&thread.quote)
            .execute(&mut *conn)
            .await?;
        sqlx::query(INSERT_COMMENT)
            .bind(thread.comment.0)
            .bind(thread.id.0)
            .bind(author.0)
            .bind(&thread.body)
            .execute(&mut *conn)
            .await?;
        let named: Vec<Uuid> = mentions_of(&thread.body).iter().map(|member| member.0).collect();
        if !named.is_empty() {
            sqlx::query(TELL_NAMED).bind(thread.comment.0).bind(&named).bind(author.0).execute(&mut *conn).await?;
        }
    }
    Ok(())
}

/// One `segments` row: what an object is and where its edits sit.
type SegmentIndex = (i64, i64, String, i64, String);

/// One `versions` row as [`PgJournal::versions`] reads it: the run's first and last edit, their times in
/// milliseconds since the epoch, the authors, the edit the version restored, and the name with its namer
/// and time.
type VersionRow = (i64, i64, i64, i64, Vec<Uuid>, Option<i64>, Option<String>, Option<Uuid>, Option<i64>);

/// One step of walking a page's history in order: the numbers must run 1, 2, 3 …; anything else is a hole
/// or a double, and the walk refuses by naming both numbers.
fn walk(expected: i64, found: i64, page: PageId) -> erris::Result<i64> {
    if found != expected {
        return Err(Error::Gap { page, expected, found }.into());
    }
    expected.checked_add(1).ok_or_report(format_args!("page {page}: the history passes the last number bigint holds"))
}

/// The page's oldest unsealed edits: up to `max_payload_bytes` of payload — at least the oldest one, even
/// where that edit alone passes the cap — oldest first.
async fn oldest_unsealed(
    conn: &mut PgConnection,
    page: PageId,
    max_payload_bytes: usize,
) -> erris::Result<Vec<Record>> {
    let max =
        i64::try_from(max_payload_bytes).wrap_report("max_segment_bytes does not fit in the database's bigint")?;
    let rows: Vec<(i64, Uuid, i64, Vec<u8>)> =
        sqlx::query_as(OLDEST_UNSEALED).bind(page.0).bind(max).fetch_all(conn).await?;
    Ok(rows.into_iter().map(|(seq, author, at_us, payload)| Record { seq, author, at_us, payload }).collect())
}

/// The advisory-lock name that marks one page's seal: the page's own id, under this crate's namespace.
fn seal_lock_name(page: PageId) -> String {
    format!("titus.journal.seal/{page}")
}

/// The object key for one sealed run: derived from the run alone, so a retried seal of the same run
/// overwrites its own bytes instead of leaving a second object behind.
fn object_key(page: PageId, first_seq: i64, last_seq: i64) -> String {
    format!("pages/{page}/{first_seq:020}-{last_seq:020}.seg")
}

/// The upsert that hands out a page's next edit number: on a fresh page the insert wins, on an existing
/// one the update waits for whoever holds the row, adds one to what the last commit left, and returns it.
const NEXT_SEQ: &str = "
    INSERT INTO page_heads (page_id, last_seq)
    VALUES ($1, 1)
    ON CONFLICT (page_id) DO UPDATE SET last_seq = page_heads.last_seq + 1
    RETURNING last_seq
";

/// One edit as taken: `at` is the database's own instant, not a client's claim, read after the head row's
/// lock was granted (`clock_timestamp()`, not the transaction's start), so a page's edit times follow its
/// sequence numbers. `comment` marks the edit of a comment on selected text (D-035).
const INSERT_EDIT: &str = "
    INSERT INTO edits (page_id, seq, author_id, at, payload, comment)
    VALUES ($1, $2, $3, clock_timestamp(), $4, $5)
";

/// The page's row, held against a purge (`FOR KEY SHARE`) until the edit commits; none when the tree does not hold it.
const HOLD_PAGE: &str = "SELECT id FROM pages WHERE id = $1 FOR KEY SHARE";

/// The tree's copy of the page's title, written beside the edit that changed it (D-014). The page is the
/// journal's, not the tree's: a page with no `pages` row simply answers zero rows, which is no error.
const SET_TITLE: &str = "UPDATE pages SET title = $2 WHERE id = $1";

/// The tree's copy of the page's icon, written beside the edit that changed it (D-021), as the title's copy
/// rides beside the edit that changed it (D-014): zero rows touched is no error.
const SET_ICON: &str = "UPDATE pages SET icon = $2 WHERE id = $1";

/// The copy of the page's values, written beside the edit that changed them (D-052), as the title's copy is (D-014): a
/// page with no `pages` row writes none, which is no error. Bound as text: the copy is JSON `serde_json` wrote, without
/// a NUL, which `jsonb` refuses.
const SET_VALUES: &str = "
    INSERT INTO row_values (page_id, \"values\")
    SELECT id, $2::text::jsonb FROM pages WHERE id = $1
    ON CONFLICT (page_id) DO UPDATE SET \"values\" = EXCLUDED.\"values\"
";

/// The copy of the page's values removed with the edit that took the last of them (D-052).
const CLEAR_VALUES: &str = "DELETE FROM row_values WHERE page_id = $1";

/// The database the page is a row of: its parent, when that parent is a database (D-052).
const DATABASE_OF: &str = "
    SELECT parent.id FROM pages page JOIN pages parent ON parent.id = page.parent_id
    WHERE page.id = $1 AND parent.database
";

/// Each forward of a move's edit (D-022): where a moved block stood → the id the edit gave it in this page, filed in
/// the edit's transaction. A later move from the same place replaces the row: a block an undo brought back and moved
/// again went there. Written in one order of rows: two moves of the same blocks at once wait for each other instead of
/// deadlocking.
const SET_FORWARDS: &str = "
    INSERT INTO block_forwards (from_page, from_block, to_page, to_block)
    SELECT u.from_page, u.from_block, $1, u.to_block
    FROM unnest($2::uuid[], $3::text[], $4::text[]) AS u(from_page, from_block, to_block)
    ORDER BY u.from_page, u.from_block
    ON CONFLICT (from_page, from_block) DO UPDATE SET to_page = EXCLUDED.to_page, to_block = EXCLUDED.to_block
";

/// The threads on the blocks a move took (D-035), from where each block stood to the id the edit gave it in page `$1`:
/// `$2`, `$3`, `$4` are `SET_FORWARDS`' arrays.
///
/// - Only a thread still on the page its block left (`page_id = from_page`) goes: of two moves of one block at once,
///   the second, waking on the row the first moved, finds it on another page and leaves it.
/// - Only a thread on the block itself (`quote IS NULL`): one about a text follows the text, by its mark
///   (`MOVE_TEXT_THREADS`).
/// - The rows are taken in the order of their ids, the block's threads before the text's, under `FOR UPDATE`: every
///   move takes them in one order, so two never deadlock, and a reply or a resolve holding a row is waited for.
/// - A resolved thread goes too, and one whose comments are all deleted: a reply reopens the first, and nothing says
///   the second is done with.
///
/// A thread's `created_at`, quote and state stay as they are. A page `$1` that is gone never gets here: `append_in`
/// refuses the move before anything is written, and holds the page's row until the commit.
pub(crate) const MOVE_BLOCK_THREADS: &str = "
    WITH moved AS (
        SELECT t.id, f.to_block
        FROM comment_threads t
        JOIN unnest($2::uuid[], $3::text[], $4::text[]) AS f(from_page, from_block, to_block)
            ON t.page_id = f.from_page AND t.block_id = f.from_block
        WHERE t.quote IS NULL
        ORDER BY t.id
        FOR UPDATE OF t
    )
    UPDATE comment_threads t SET page_id = $1, block_id = m.to_block FROM moved m WHERE t.id = m.id
";

/// The Inbox entries about the text of the blocks a move took (D-036), its names and its reminders alike (D-045), from
/// where each block stood to the id the edit gave it in page `$1`: `$2`, `$3`, `$4` are `SET_FORWARDS`' arrays.
///
/// - Only an entry still on the page its block left (`page_id = from_page`) goes, as for the threads.
/// - An entry's id, author, time and whether it was read stay as they are: a move is nobody naming anyone. A
///   reminder's entry keeps its moment, so the reminder the index then reads in the moved block finds it standing and
///   tells nobody again.
/// - The rows are taken in the order of their ids under `FOR UPDATE`, after every thread: each move takes them in one
///   order, and a new pick on a standing entry at the same moment is waited for. That pick gives the entry a new id,
///   so the update finds the row by its place, not by the id. A first pick stored after this statement began is not
///   seen: its entry stays with the place the block left.
///
/// It cannot fail on what an edit carries. The keys `(page_id, block_id, user_id)` of a name and
/// `(page_id, block_id, user_id, remind_at)` of a reminder cannot be hit: every `to_block` is an id the room drew for
/// this edit, a fresh uuid no pick and no reminder could have named before, and two blocks of one edit never share
/// one. Two forwards from one place never reach it: `SET_FORWARDS` refuses such an edit whole, and the API refuses it
/// at the door; were they to, each row would still be updated once, by one of them.
const MOVE_BLOCK_INBOX: &str = "
    WITH moved AS (
        SELECT i.page_id, i.block_id, i.user_id, i.remind_at, f.to_block
        FROM inbox i
        JOIN unnest($2::uuid[], $3::text[], $4::text[]) AS f(from_page, from_block, to_block)
            ON i.page_id = f.from_page AND i.block_id = f.from_block
        ORDER BY i.id
        FOR UPDATE OF i
    )
    UPDATE inbox i SET page_id = $1, block_id = m.to_block
    FROM moved m
    WHERE i.page_id = m.page_id AND i.block_id = m.block_id AND i.user_id = m.user_id
      AND i.remind_at IS NOT DISTINCT FROM m.remind_at
";

/// The threads about a text a move brought into page `$1` (D-035), each to the block whose text holds its mark: `$2`
/// the thread, `$3` the page that block left, `$4` its id here, one element per mark.
///
/// - Only a thread still on the page the block left (`page_id = from_page`) goes: a mark may name a thread of any
///   page — an old copy's text, a second move, a forged request — and only the page the block says it left gives its
///   threads up, once.
/// - Only a thread about a text (`quote IS NOT NULL`): one on a block follows its block (`MOVE_BLOCK_THREADS`), and
///   the page's own stay.
/// - The rows in the order of their ids, under `FOR UPDATE`, as `MOVE_BLOCK_THREADS` takes them and after it.
const MOVE_TEXT_THREADS: &str = "
    WITH moved AS (
        SELECT t.id, f.to_block
        FROM comment_threads t
        JOIN unnest($2::uuid[], $3::uuid[], $4::text[]) AS f(thread, from_page, to_block)
            ON t.id = f.thread AND t.page_id = f.from_page
        WHERE t.quote IS NOT NULL
        ORDER BY t.id
        FOR UPDATE OF t
    )
    UPDATE comment_threads t SET page_id = $1, block_id = m.to_block FROM moved m WHERE t.id = m.id
";

/// Extends the page's newest version with edit `$2` of member `$3` when the edit continues it (D-019): the
/// newest version ends at the edit before, is not closed and is no restore; the edit is no restore either
/// (`$4` NULL); and it comes less than 2 minutes after the version's last edit and less than 10 minutes after
/// its first. The rule lives here because the edit's own `at` is the database's instant. The edit is no
/// comment's: those take `JOIN_VERSION`.
const EXTEND_VERSION: &str = "
    UPDATE versions v
    SET last_seq = $2,
        last_at  = e.at,
        authors  = CASE WHEN $3::uuid = ANY (v.authors) THEN v.authors ELSE array_append(v.authors, $3::uuid) END
    FROM edits e
    WHERE e.page_id = $1 AND e.seq = $2
      AND v.page_id = $1 AND v.last_seq = $2 - 1
      AND NOT v.closed
      AND v.restored_from IS NULL
      AND $4::bigint IS NULL
      AND e.at - v.last_at < interval '2 minutes'
      AND e.at - v.first_at < interval '10 minutes'
";

/// Moves the end of the page's newest version over edit `$2`, a comment's (D-035), and nothing else of it: no author,
/// no time. Whether that version is named, long paused or a restore does not matter — a comment is no change of the
/// page, so it never opens an entry in the history (D-019). `last_at` standing still is what lets the next edit count
/// its pause from the last one that changed the page.
const JOIN_VERSION: &str = "
    UPDATE versions SET last_seq = $2 WHERE page_id = $1 AND last_seq = $2 - 1
";

/// The thread a comment on selected text opens, in the transaction of the edit that marks the text (D-035).
const INSERT_THREAD: &str = "
    INSERT INTO comment_threads (id, page_id, block_id, quote, created_at)
    VALUES ($1, $2, $3, $4, clock_timestamp())
";

/// Its first comment, by the edit's author.
const INSERT_COMMENT: &str = "
    INSERT INTO comments (id, thread_id, author, body, created_at) VALUES ($1, $2, $3, $4, clock_timestamp())
";

/// Tells the members its text names (D-036), in the same transaction: `$1` the comment, `$2` the members its text
/// names, `$3` its author, never told. It can refuse nothing a member can type, and it must not, for a failure here
/// closes the page's room: every id comes out of `users`, so a name no member has is passed over, and the comment is
/// new, so no entry of it stands to collide with.
const TELL_NAMED: &str = "
    INSERT INTO inbox (comment_id, user_id, mention, created_at)
    SELECT $1, u.id, true, clock_timestamp() FROM users u WHERE u.id = ANY($2) AND u.id <> $3
";

/// Opens a version holding edit `$2` alone, by `$3`, marked as the restore of `$4` when it is not NULL.
const OPEN_VERSION: &str = "
    INSERT INTO versions (page_id, first_seq, last_seq, first_at, last_at, authors, restored_from)
    SELECT $1, $2, $2, e.at, e.at, ARRAY[$3::uuid], $4::bigint
    FROM edits e
    WHERE e.page_id = $1 AND e.seq = $2
";

/// Gives the version holding edit `$2` the name `$3` by `$4`, or clears it when `$3` is NULL; a name closes the
/// version, a clear leaves `closed` as it is. Answers the version's row as `VERSIONS_OF` reads one, or no row: read
/// back by a second statement, the version could have moved its end over a comment's edit in between
/// (`JOIN_VERSION`) and another one would answer.
///
/// A name and an edit racing for the same row are serialised by the row lock: a name that commits first makes
/// `EXTEND_VERSION` find the version closed (the edit opens a new one); an edit that commits first is inside
/// the version the name then covers.
const NAME_VERSION: &str = "
    UPDATE versions
    SET name     = $3::text,
        named_by = CASE WHEN $3::text IS NULL THEN NULL ELSE $4::uuid END,
        named_at = CASE WHEN $3::text IS NULL THEN NULL ELSE now() END,
        closed   = closed OR $3::text IS NOT NULL
    WHERE page_id = $1 AND first_seq <= $2 AND last_seq >= $2
    RETURNING first_seq, last_seq,
              (floor(extract(epoch FROM first_at) * 1000))::bigint,
              (floor(extract(epoch FROM last_at) * 1000))::bigint,
              authors, restored_from, name, named_by,
              (floor(extract(epoch FROM named_at) * 1000))::bigint
";

/// The page's versions, newest first: the runs' bounds, their times in milliseconds since the epoch, the
/// authors, the edit each restored, and the name with its namer and time — only those whose last edit
/// comes before `$2` when it is not NULL, at most `$3` of them.
const VERSIONS_OF: &str = "
    SELECT first_seq, last_seq,
           (floor(extract(epoch FROM first_at) * 1000))::bigint,
           (floor(extract(epoch FROM last_at) * 1000))::bigint,
           authors, restored_from, name, named_by,
           (floor(extract(epoch FROM named_at) * 1000))::bigint
    FROM versions
    WHERE page_id = $1 AND ($2::bigint IS NULL OR last_seq < $2)
    ORDER BY first_seq DESC
    LIMIT $3
";

/// The display names of the members a version list names: every id it carries, in one query.
const MEMBER_NAMES: &str = "SELECT id, name FROM users WHERE id = ANY ($1)";

/// The page's head: how many edits were ever acknowledged for it.
const HEAD_OF: &str = "SELECT last_seq FROM page_heads WHERE page_id = $1";

/// The last sealed edit of the page, `NULL` when nothing is sealed yet.
const SEALED_THROUGH: &str = "SELECT max(last_seq) FROM segments WHERE page_id = $1";

/// The segment index of one page, oldest run first, up to the run holding edit `$2`.
const SEGMENTS_OF: &str = "
    SELECT first_seq, last_seq, object_key, bytes, checksum
    FROM segments
    WHERE page_id = $1 AND first_seq <= $2
    ORDER BY first_seq
";

/// The page's unsealed payloads up to edit `$2`, oldest first — the history a snapshot reads, minus the objects.
const EDITS_OF: &str = "
    SELECT seq, payload
    FROM edits
    WHERE page_id = $1 AND seq <= $2
    ORDER BY seq
";

/// Opens the one snapshot [`load`](model::journal::Journal::load) and
/// [`load_through`](model::journal::Journal::load_through) read their two queries under.
const SNAPSHOT_BEGIN: &str = "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY";

/// The oldest unsealed edits up to `$2` bytes of payload: every run whose bytes so far fit, and always the
/// very oldest edit even where it alone passes the cap — a seal that could take nothing would stall the page.
const OLDEST_UNSEALED: &str = "
    SELECT seq, author_id, (extract(epoch FROM at) * 1000000)::bigint, payload
    FROM (
        SELECT seq, author_id, at, payload,
               sum(octet_length(payload)) OVER (ORDER BY seq) AS bytes_through
        FROM edits
        WHERE page_id = $1
    ) run
    WHERE bytes_through <= $2 OR seq = (SELECT min(seq) FROM edits WHERE page_id = $1)
    ORDER BY seq
";

/// Records the sealed run beside the delete of the very rows it moved: the run's first time, and the time and the
/// author of the run's last edit that is not a comment's (D-035), both NULL when it holds none, are read from the
/// rows themselves, in the same transaction, so the index describes exactly what the object holds.
const SEAL_INSERT_SEGMENT: &str = "
    INSERT INTO segments (page_id, first_seq, last_seq, first_at, last_at, object_key, bytes, checksum, last_by)
    SELECT $1, $2, $3,
           (SELECT at FROM edits WHERE page_id = $1 AND seq = $2),
           last.at, $4, $5, $6, last.author_id
    FROM (VALUES (1)) AS run(one)
    LEFT JOIN LATERAL (
        SELECT at, author_id FROM edits
        WHERE page_id = $1 AND seq >= $2 AND seq <= $3 AND NOT comment
        ORDER BY seq DESC
        LIMIT 1
    ) last ON true
";

/// The only delete this crate makes: the sealed rows, and exactly them — the caller compares the count
/// against the run it wrote into the object before it lets this commit.
const SEAL_DELETE_EDITS: &str = "
    DELETE FROM edits
    WHERE page_id = $1 AND seq >= $2 AND seq <= $3
";

/// The pages whose unsealed part passed either limit. `count(*)` and `sum` run over the group's rows only,
/// so a fully sealed page drops out on its own.
const DUE_PAGES: &str = "
    SELECT page_id
    FROM edits
    GROUP BY page_id
    HAVING count(*) > $1 OR sum(octet_length(payload)) > $2
    ORDER BY page_id
";
