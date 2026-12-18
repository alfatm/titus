//! `titus-server search rebuild`. The index is derived from the journal and may be thrown away and
//! rebuilt from it; the running server keeps it current by itself, so this command is for a server that
//! is down, or an index wanted at once.

use clap::Subcommand;
use erris::prelude::*;

#[derive(Debug, Subcommand)]
pub enum Action {
    /// Re-read every page into the search index now, one page at a time.
    Rebuild,
}

pub async fn run(action: Action, config: crate::Config) -> erris::Result<()> {
    match action {
        Action::Rebuild => rebuild(config).await,
    }
}

/// Every page of the tree, in page-id order: the pages that could not be read are named as they are
/// found, then the summary, then a non-zero answer if any failed — the schema must already be applied,
/// or there are no search tables to write into.
async fn rebuild(config: crate::Config) -> erris::Result<()> {
    let pool = db::connect(&config.database).await?;
    crate::app::ensure_schema(&pool, &config.migrations_dir).await?;
    // The journal is built exactly as the server builds its own: a rebuild reads the same history.
    let store = s3store::S3Store::new(&config.s3)?;
    let journal = journal::PgJournal::new(pool.clone(), std::sync::Arc::new(store), journal::SealLimits::default());
    let rebuilt = ::search::index::rebuild(&pool, &journal).await?;
    for (page, reason) in &rebuilt.failed {
        super::migrate::say(&format!("failed    {page}: {reason}"));
    }
    let failures = rebuilt.failed.len();
    super::migrate::say(&format!("titus-server: indexed {} page(s), {failures} failed", rebuilt.indexed));
    let any_failed = failures > 0;
    if any_failed {
        return Err(erris::report!("{failures} page(s) could not be read into the search index; the others were"));
    }
    Ok(())
}
