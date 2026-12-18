//! `HistoryService` (`api/history.graphql`): a page's versions, newest first, the page as it read right
//! after one edit, and a version's name (D-007, D-019). The reads change nothing: the journal is reached
//! through the rooms — the single writer of edits, which the reads never pass through — and the version index
//! is read as it stands. A trashed page reads too: the trash links straight to what it holds (D-012), and a
//! history is no exception. Naming is a write, and a page in the trash refuses it. A restore is one too,
//! through the page's room, filing the page back as a single edit (D-020).
//!
//! Every failure travels the one wire shape the pages service already carries: a missing page is
//! `not_found` through [`crate::pages::answered`], and anything no domain error explains is the server's own
//! failure, `internal_error`, said on the log where a maintainer can find it.

use crate::Caller;
use crate::pages::{answered, iso_utc};
use async_trait::async_trait;
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use erris::WrapReport;
use generated_api::generated::{
    ApiError,
    ApiResponse,
    ErrorCode,
    HistoryServiceGetCodes,
    HistoryServiceListCodes,
    HistoryServiceRestoreCodes,
    HistoryServiceService,
    HistoryServiceSetNameCodes,
    PageAuthor,
    PageVersion,
    PageVersionDocument,
    PageVersionGetInput,
    PageVersionListInput,
    PageVersionRestoreInput,
    PageVersionRestored,
    PageVersionSetNameInput,
    PageVersions,
    error_and_message,
    success,
};
use model::id::PageId;
use model::journal::Journal;
use pages::Standing;
use sqlx::PgPool;
use std::sync::Arc;
use treat::rpc::Narrow;

/// The history service: the pool the version index lives on, and the rooms that stand between a reader and
/// the journal — its journal answers these reads directly, without ever passing through a room.
#[derive(Clone)]
pub struct History {
    pool: PgPool,
    rooms: Arc<collab::Rooms<journal::PgJournal<s3store::S3Store>>>,
}

impl History {
    pub fn new(pool: PgPool, rooms: Arc<collab::Rooms<journal::PgJournal<s3store::S3Store>>>) -> Self {
        Self { pool, rooms }
    }
}

/// The versions one answer carries.
const PAGE_SIZE: usize = 50;

/// What the list asks the journal for: one more than it answers, to know whether older versions remain.
const FETCH: i64 = 51;

/// The longest name a version takes, in characters (the table's CHECK says the same).
const NAME_MAX_CHARS: usize = 100;

#[async_trait]
impl HistoryServiceService for History {
    type Ctx = Caller;

    async fn list(
        &self,
        _ctx: &Caller,
        input: PageVersionListInput,
    ) -> Result<ApiResponse<PageVersions>, ApiError<HistoryServiceListCodes>> {
        let id = PageId(input.id);
        // A page the tree does not know is `not_found`; a trashed one reads (D-012). The answer is the
        // check — the versions live in the journal's own index, keyed by the page's id.
        answered(pages::get(&self.pool, id).await)?;
        let mut found = answered(self.rooms.journal().versions(id, input.before.map(i64::from), FETCH).await)?;
        let more = found.len() > PAGE_SIZE;
        found.truncate(PAGE_SIZE);
        let next = found.last().filter(|_| more).map(|last| last.last_seq);
        let answer = answered(wire_versions(found, next))?;
        Ok(success(answer))
    }

    async fn get(
        &self,
        _ctx: &Caller,
        input: PageVersionGetInput,
    ) -> Result<ApiResponse<PageVersionDocument>, ApiError<HistoryServiceGetCodes>> {
        let id = PageId(input.id);
        answered(pages::get(&self.pool, id).await)?;
        let seq = i64::from(input.seq);
        let through = answered(self.rooms.journal().load_through(id, seq).await)?;
        let Some(updates) = through else {
            return Err(error_and_message(ErrorCode::not_found, format!("page {id} holds no edit {seq}"))).narrow();
        };
        // The replay walks the whole history: it goes off the runtime, where a long page cannot stall the
        // server's other work.
        let replayed = tokio::task::spawn_blocking(move || collab::state_at(id, &updates))
            .await
            .wrap_report("the replay of the page did not finish");
        let state = answered(replayed)?;
        let state = answered(state)?;
        Ok(success(PageVersionDocument { seq: input.seq, update: STANDARD.encode(state) }))
    }

    async fn set_name(
        &self,
        ctx: &Caller,
        input: PageVersionSetNameInput,
    ) -> Result<ApiResponse<PageVersion>, ApiError<HistoryServiceSetNameCodes>> {
        let id = PageId(input.id);
        // A name is a write: a page in the trash refuses it, as its document does, while its history still
        // reads (D-012). A page the tree never knew is `not_found`.
        let standing = answered(pages::standing(&self.pool, id).await)?;
        match standing {
            Standing::Missing => {
                return Err(error_and_message(ErrorCode::not_found, format!("page {id} does not exist"))).narrow();
            }
            Standing::Trashed => {
                let message = format!("page {id} is in the trash; restore it first");
                return Err(error_and_message(ErrorCode::page_trashed, message)).narrow();
            }
            Standing::Open => {}
        }
        // The title's own copy folds control characters to spaces and trims (D-014); it cuts at 500
        // characters, so a name past the 100 a version allows still counts past 100 below. An absent or
        // blank name clears the version's.
        let folded = input.name.as_deref().map(model::title::title_copy).filter(|name| !name.is_empty());
        let too_long = folded.as_ref().is_some_and(|name| name.chars().count() > NAME_MAX_CHARS);
        if too_long {
            let message = "a version's name may not exceed 100 characters".to_owned();
            return Err(error_and_message(ErrorCode::version_name_too_long, message)).narrow();
        }
        let seq = i64::from(input.seq);
        let named = answered(self.rooms.journal().name_version(id, seq, folded.as_deref(), ctx.member.id).await)?;
        let Some(version) = named else {
            return Err(error_and_message(ErrorCode::not_found, format!("page {id} holds no edit {seq}"))).narrow();
        };
        let answer = answered(wire_version(version))?;
        Ok(success(answer))
    }

    async fn restore(
        &self,
        ctx: &Caller,
        input: PageVersionRestoreInput,
    ) -> Result<ApiResponse<PageVersionRestored>, ApiError<HistoryServiceRestoreCodes>> {
        let id = PageId(input.id);
        let seq = i64::from(input.seq);
        // A restore is a write: a page in the trash refuses it (restore it from the trash first), as the
        // co-editing route does; a page the tree never knew is `not_found`.
        let standing = answered(pages::standing(&self.pool, id).await)?;
        match standing {
            pages::Standing::Missing => {
                return Err(error_and_message(ErrorCode::not_found, format!("page {id} does not exist"))).narrow();
            }
            pages::Standing::Trashed => {
                let message = format!("page {id} is in the trash; restore it first");
                return Err(error_and_message(ErrorCode::page_trashed, message)).narrow();
            }
            pages::Standing::Open => {}
        }
        // The page's room computes the restore as one edit by the caller and files it back (D-020).
        let restored = answered(self.rooms.restore(id, ctx.member.id, seq).await)?;
        match restored {
            collab::Restored::NoSuchEdit => {
                Err(error_and_message(ErrorCode::not_found, format!("page {id} holds no edit {seq}"))).narrow()
            }
            collab::Restored::Changed => Ok(success(PageVersionRestored { changed: true })),
            collab::Restored::Unchanged => Ok(success(PageVersionRestored { changed: false })),
        }
    }
}

/// The journal's versions, in the order it answered them (newest first), into one answer of the wire.
fn wire_versions(found: Vec<journal::Version>, next: Option<i64>) -> erris::Result<PageVersions> {
    let mut versions: Vec<PageVersion> = Vec::with_capacity(found.len());
    for version in found {
        let one = wire_version(version)?;
        versions.push(one);
    }
    let next = match next {
        Some(before) => Some(i32::try_from(before).wrap_report("the cursor into the history is past `Int`")?),
        None => None,
    };
    erris::Result::Ok(PageVersions { versions, next })
}

/// One journal version into its wire shape: every edit number through `i32` — a number past `Int` is the
/// server's failure, never a wrap — and every time told as the ISO-8601 moment the contract names.
fn wire_version(version: journal::Version) -> erris::Result<PageVersion> {
    let seq = i32::try_from(version.last_seq).wrap_report("a version's edit number is past `Int`")?;
    let first_seq = i32::try_from(version.first_seq).wrap_report("a version's edit number is past `Int`")?;
    let started_at = iso_utc(version.first_at_ms)?;
    let ended_at = iso_utc(version.last_at_ms)?;
    let authors = version.authors.into_iter().map(|author| PageAuthor { id: author.id.0, name: author.name });
    let authors = authors.collect();
    let restored_from = match version.restored_from {
        Some(from) => Some(i32::try_from(from).wrap_report("the edit a version restored is past `Int`")?),
        None => None,
    };
    let (name, named_by, named_at) = match version.name {
        Some(given) => {
            let named_at = iso_utc(given.at_ms)?;
            let named_by = PageAuthor { id: given.by.id.0, name: given.by.name };
            (Some(given.text), Some(named_by), Some(named_at))
        }
        None => (None, None, None),
    };
    erris::Result::Ok(PageVersion {
        seq,
        first_seq,
        started_at,
        ended_at,
        authors,
        restored_from,
        name,
        named_by,
        named_at,
    })
}
