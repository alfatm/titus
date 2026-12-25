//! `TasksService` (`api/tasks.graphql`): the to-dos of every page (D-046), listed from the search index and ticked as
//! an edit of their page. Nothing is stored beside the pages: the list is the index, and a tick is one edit by the
//! caller through the page's room, which decides from the document it holds whether there is a to-do to tick and
//! whether the page is locked.

use crate::Caller;
use crate::comments::author_to_wire;
use crate::pages::{answered, classify};
use async_trait::async_trait;
use generated_api::generated::{
    ApiError,
    ApiResponse,
    ErrorCode,
    Task,
    TaskDone,
    TaskDoneSetInput,
    TaskList,
    TasksListInput,
    TasksServiceListCodes,
    TasksServiceService,
    TasksServiceSetDoneCodes,
    error_and_message,
    success,
};
use model::id::PageId;
use pages::Standing;
use sqlx::PgPool;
use std::sync::Arc;
use treat::rpc::Narrow;

/// The tasks service: the pool the index lives on, and the rooms a tick is written through; the caller rides every
/// operation as `Ctx`.
#[derive(Clone)]
pub struct Tasks {
    pool: PgPool,
    rooms: Arc<collab::Rooms<journal::PgJournal<s3store::S3Store>>>,
}

impl Tasks {
    pub fn new(pool: PgPool, rooms: Arc<collab::Rooms<journal::PgJournal<s3store::S3Store>>>) -> Self {
        Self { pool, rooms }
    }
}

#[async_trait]
impl TasksServiceService for Tasks {
    type Ctx = Caller;

    async fn list(
        &self,
        ctx: &Caller,
        input: TasksListInput,
    ) -> Result<ApiResponse<TaskList>, ApiError<TasksServiceListCodes>> {
        let ask = search::tasks::Ask {
            done: input.done,
            mine: input.mine.then_some(ctx.member.id),
            under: input.page_id.map(PageId),
            limit: i64::from(input.limit),
        };
        let listed = search::tasks::list(&self.pool, ask).await;
        let found = match listed.into_std() {
            Ok(found) => found,
            Err(report) => {
                // The list's own refusal first, then whatever the tree's says (a page to list under that is not one).
                let refused = report.unwrap_ref::<search::tasks::Error>();
                if let Some(search::tasks::Error::LimitOutOfRange(limit)) = refused {
                    let message =
                        format!("a list of tasks answers 1 to {} tasks, not {limit}", search::tasks::LIMIT_MAX);
                    return Err(error_and_message(ErrorCode::limit_out_of_range, message)).narrow();
                }
                return Err(classify(report)).narrow();
            }
        };
        let tasks = found
            .tasks
            .into_iter()
            .map(|task| {
                Task {
                    page_id: task.page.0,
                    page_title: task.page_title,
                    page_icon: task.page_icon,
                    block_id: task.block,
                    text: task.text,
                    done: task.done,
                    due: task.due,
                    people: task.people.into_iter().map(author_to_wire).collect(),
                }
            })
            .collect();
        // A count past what the wire's `Int` holds is told as the largest it holds.
        let total = i32::try_from(found.total).unwrap_or(i32::MAX);
        Ok(success(TaskList { total, tasks }))
    }

    async fn set_done(
        &self,
        ctx: &Caller,
        input: TaskDoneSetInput,
    ) -> Result<ApiResponse<TaskDone>, ApiError<TasksServiceSetDoneCodes>> {
        let id = PageId(input.page_id);
        // A write into the page, refused as a header's is: a page in the trash (restore it first), and a page the tree
        // never knew.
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
        // The page's room writes it as one edit by the caller, deciding from the document it holds.
        let block = input.block_id;
        let checked = answered(self.rooms.set_checked(id, ctx.member.id, block.clone(), input.done).await)?;
        match checked {
            collab::Checked::Written | collab::Checked::Unchanged => {}
            collab::Checked::Gone => {
                let message = format!("page {id} holds no to-do {block:?}");
                return Err(error_and_message(ErrorCode::not_found, message)).narrow();
            }
            collab::Checked::Locked => {
                let message = format!("page {id} is locked; unlock it in the page first");
                return Err(error_and_message(ErrorCode::page_locked, message)).narrow();
            }
        }
        // The index gets the tick now, so a list asked for next agrees; the indexer reads the page again anyway, so a
        // failure here costs a few seconds of a stale list, never the answer.
        let indexed = search::tasks::set_done(&self.pool, id, &block, input.done).await;
        if let Err(report) = indexed.into_std() {
            tracing::warn!(page = %id, block = %block, error = %report, "the tick was stored but not put in the index");
        }
        Ok(success(TaskDone { page_id: id.0, block_id: block, done: input.done }))
    }
}
