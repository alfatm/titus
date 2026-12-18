//! The run: the members first, each through the very upsert a sign-in is, so the dex user who later
//! signs in is this same row. Then the tree, depth first in dataset order — create, icon, content,
//! children — through [`pages`] and the journal, the title copy riding the edit that carries it (D-014).
//! A standing top-level page already carrying the demo's first title means the demo is here: a second
//! run writes no page, and the members' upserts change nothing that was there.

use crate::dataset::{Dataset, PageSpec};
use crate::doc;
use erris::prelude::*;
use model::id::{PageId, UserId};
use model::journal::Journal;
use model::title::title_copy;
use sqlx::PgPool;
use sqlx::postgres::PgConnectOptions;
use std::collections::HashMap;
use std::str::FromStr;

/// What a run did, in the facts the person at the terminal is owed.
#[derive(Debug)]
pub struct Outcome {
    /// The dataset's member keys with the ids their upserts answered, in dataset order.
    pub members: Vec<(String, UserId)>,
    /// The page that says the demo was already here — set when a standing top-level page carries the
    /// first page's title and the run wrote no page.
    pub already: Option<PageId>,
    /// Pages created.
    pub created: usize,
    /// Pages of those that went to the trash.
    pub trashed: usize,
}

/// Refuse a database that is not this machine's: the seed fills development databases only. Allowed are
/// `localhost`, an address that is this machine's own loopback, and a unix socket — a host that opens
/// with `/`, percent-written or plain.
pub fn ensure_local(url: &str) -> erris::Result<()> {
    let options = PgConnectOptions::from_str(url).wrap_report("the database URL does not parse")?;
    let host = options.get_host();
    let lowered = host.to_ascii_lowercase();
    let address = lowered.trim_start_matches('[').trim_end_matches(']');
    let is_loopback = address.parse::<std::net::IpAddr>().is_ok_and(|address| address.is_loopback());
    let local = lowered == "localhost" || lowered.starts_with('/') || lowered.starts_with("%2f") || is_loopback;
    if !local {
        return Err(erris::report!("the database at {host} is not local: the seed fills development databases only"));
    }
    Ok(())
}

/// Fill `pool` with `dataset`: its members, its tree and every page's content, through the app's own
/// operations. Idempotent by its marker: the first page's title copy, standing at the top level.
pub async fn run<J: Journal>(pool: &PgPool, journal: &J, issuer: &str, dataset: &Dataset) -> erris::Result<Outcome> {
    let mut members = Vec::new();
    let mut ids = HashMap::new();
    for member in &dataset.members {
        let profile = oidc::Profile {
            subject: member.subject.clone(),
            email: Some(member.email.clone()),
            email_verified: Some(true),
            name: Some(member.name.clone()),
            picture: None,
        };
        let id = auth::sign_in::sign_in(pool, issuer, &profile).await?;
        members.push((member.key.clone(), id));
        ids.insert(member.key.clone(), id);
    }

    let first = dataset.pages.first().ok_or_report("the dataset has no pages: parse would have refused it")?;
    let marker = title_copy(&first.title);
    let tree = pages::tree(pool).await?;
    let standing = tree.iter().find(|page| page.parent_id.is_none() && page.title == marker);
    if let Some(page) = standing {
        return Ok(Outcome { members, already: Some(page.id), created: 0, trashed: 0 });
    }

    let mut jobs = Vec::new();
    flatten(&dataset.pages, None, &mut jobs);
    let mut made: Vec<(PageId, bool)> = Vec::new();
    create_rows(pool, journal, &ids, &jobs, &mut made).await?;
    let created = made.len();
    let trashed = made.iter().filter(|(_id, went)| *went).count();
    Ok(Outcome { members, already: None, created, trashed })
}

/// One page of the flattened tree: its spec, and the job that makes its parent — none at the top level.
struct Job<'a> {
    spec: &'a PageSpec,
    parent: Option<usize>,
}

/// The tree flattened, depth first in dataset order: a page is always pushed before its children, and a
/// row's siblings keep their order — the very order the recursion of the contract would create in, held
/// here as data so the creating below is one drained stack of jobs and no recursion.
fn flatten<'a>(specs: &'a [PageSpec], parent: Option<usize>, jobs: &mut Vec<Job<'a>>) {
    for spec in specs {
        let at = jobs.len();
        jobs.push(Job { spec, parent });
        flatten(&spec.children, Some(at), jobs);
    }
}

/// The jobs in order: each page hangs under its parent and stands after the sibling created before it,
/// holds its icon, gets its content through the journal as one edit carrying the title copy, and goes to
/// the trash last of all if the dataset says it lives there.
async fn create_rows<J: Journal>(
    pool: &PgPool,
    journal: &J,
    members: &HashMap<String, UserId>,
    jobs: &[Job<'_>],
    made: &mut Vec<(PageId, bool)>,
) -> erris::Result<()> {
    let mut created: Vec<PageId> = Vec::with_capacity(jobs.len());
    // The row each page joins is keyed by its parent's job; the last page created in a row is the one the
    // next stands after.
    let mut last_in_row: HashMap<Option<usize>, PageId> = HashMap::new();
    for job in jobs {
        let author = *members.get(&job.spec.author).ok_or_report(format_args!(
            "page `{}` names author `{}`: parse would have refused it",
            job.spec.title, job.spec.author
        ))?;
        // `flatten` pushes a parent before its children and every job creates in order, so the parent's
        // id is already in `created` at its own index.
        let parent = match job.parent {
            Some(at) => {
                let parent =
                    created.get(at).copied().ok_or_report(format_args!("the parent job {at} had made no page"))?;
                Some(parent)
            }
            None => None,
        };
        let after = last_in_row.get(&job.parent).copied();
        let page = pages::create(pool, author, parent, after).await?;
        last_in_row.insert(job.parent, page.id);
        if let Some(icon) = &job.spec.icon {
            pages::set_icon(pool, page.id, Some(icon)).await?;
        }
        let update = doc::page_update(&job.spec.title, &job.spec.blocks)?;
        let copy = title_copy(&job.spec.title);
        journal.append(page.id, author, &update, Some(&copy)).await?;
        let mut went_to_trash = false;
        if job.spec.trashed {
            pages::trash(pool, page.id, author).await?;
            went_to_trash = true;
        }
        created.push(page.id);
        made.push((page.id, went_to_trash));
    }
    Ok(())
}

#[cfg(test)]
mod seed_tests {
    use super::ensure_local;
    use erris::be;
    use erris::prelude::*;

    /// The local verdicts: this machine by name, by either loopback address, and by a socket path pass;
    /// another host, by name or by address, refuses and the refusal names it.
    ///
    /// Mutation this catches: dropping the loopback or the socket arm — the development database this
    /// machine actually runs on is refused and `just seed` is useless; loosening the host test to a
    /// substring — a remote host would read as local.
    #[test]
    fn only_this_machines_database_is_local() -> erris::Result<()> {
        for url in [
            "postgres://u:p@127.0.0.1:5433/x",
            "postgres://u:p@localhost/x",
            "postgres://u:p@[::1]/x",
            "postgres://u:p@%2Frun%2Fpostgresql/x",
        ] {
            be::ok!(ensure_local(url), "`{url}` is this machine")?;
        }
        for url in ["postgres://u:p@db.example.com/x", "postgres://u:p@10.0.0.5/x"] {
            let outcome = ensure_local(url).into_std();
            let report = be::err!(outcome, "`{url}` is not this machine")?;
            let named = report.to_string();
            be::sure!(named.contains("not local"), "the refusal says what it refuses: {named}")?;
        }
        Ok(())
    }
}
