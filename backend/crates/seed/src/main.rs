//! `titus-seed` fills a development database with something to look at: the two members of the
//! development identity provider, and offidia's own demo — the same pages, icons and blocks offidia shows —
//! in English. It is a dev tool run by hand and never ships in the image.
//!
//! Everything is written through the operations the app itself uses — the sign-in's member upsert, the page
//! tree's create and trash, the journal's append (which carries the tree's copies of the title and the
//! icon) — so the seeded data is exactly what the app produces,
//! down to the title copy the tree keeps and the order keys the siblings sort by. The tool refuses a database
//! that is not this machine's own, and a schema with a migration still pending, because neither is a
//! development database it may fill. Running it twice changes nothing: the demo's first page, standing at the
//! top level, is the marker a second run reads and stops at. An interrupted run, or a welcome page renamed or
//! trashed by hand, leaves a partial or a second demo behind: `just db-reset` starts over.
//!
//! The members are the development dex's two static users, kept in `seed.rs` with the subjects the dex mints
//! for them: when `dev` or `dev2` signs in through the browser afterwards, the account the sign-in finds is
//! the very row the seed made — with the pages the seed made under it.
//!
//! # Where the demo comes from
//!
//! It is not this crate's demo. <https://github.com/cr545l/offidia> (MIT) ships a demo document as its own
//! `src/doc.json`, written in Korean, and an English dictionary for exactly that document as
//! `src/js/demo-en.js`. Both are carried here unchanged — `offidia/doc.json`, `offidia/en.json`, and
//! `offidia/LICENSE` with offidia's licence — at offidia's commit `dc03ad6`, and the seed writes the pages,
//! icons and blocks offidia shows, in the words offidia's own dictionary translates them into. offidia has no
//! Russian dictionary, so nothing here is.
//!
//! What Titus has no place for yet is left out and counted, not approximated: every block of a type its editor has
//! none for (buttons, synced blocks), and of offidia's databases what Titus cannot carry (a property type or a view
//! kind it does not draw, an automation or a button's step it cannot write) and what each member keeps in their own
//! browser in Titus (the parents a view keeps open, the groups it keeps folded). The files of a database's rows are
//! uploaded to the development object store, as a member's are; the file of a video's, an audio's or a PDF's block, a
//! bookmark's picture and a cover that is a picture are left out of the blocks and pages that stand; so is a page's
//! lock.
#![expect(
    clippy::disallowed_macros,
    reason = "a dev tool run by hand: its output is the report to the person at the terminal"
)]
#![cfg_attr(not(test), deny(clippy::arithmetic_side_effects))]

mod database;
#[cfg(test)]
mod database_tests;
mod dataset;
#[cfg(test)]
mod dataset_tests;
mod doc;
#[cfg(test)]
mod doc_tests;
mod seed;
#[cfg(test)]
mod seed_db_tests;

use erris::prelude::*;
use std::collections::BTreeMap;
use std::process::ExitCode;
use std::sync::Arc;

/// The name of the one command that closes a pending schema — the same one the server's own refusal names.
const MIGRATE_UP: &str = "titus-server migrate up";

/// What was left out, each with its count, as the report writes it.
fn counted(left: &BTreeMap<String, usize>) -> String {
    if left.is_empty() {
        return "nothing".to_string();
    }
    left.iter().map(|(what, held)| format!("{what}×{held}")).collect::<Vec<_>>().join(", ")
}

/// Read the environment, refuse what must not be filled, and write offidia's demo — reporting the outcome to
/// the terminal as it goes.
async fn run() -> erris::Result<()> {
    let config = titus::Config::from_env()?;
    seed::ensure_local(&config.database.url)?;
    let pool = db::connect(&config.database).await?;
    let schema = db::migrate::status(&pool, &config.migrations_dir).await?;
    if !schema.pending.is_empty() {
        let pending = schema.pending.iter().map(|file| format!("  pending   {file}")).collect::<Vec<_>>().join("\n");
        return Err(erris::report!(
            "{} migration(s) not applied:\n{pending}\nrun `{MIGRATE_UP}` first (`just seed` does)",
            schema.pending.len()
        ));
    }
    let (demo, english) = dataset::demo()?;
    // Appending touches only PostgreSQL; the store takes the files the demo's rows hold.
    let store = Arc::new(s3store::S3Store::new(&config.s3)?);
    let journal = journal::PgJournal::new(pool.clone(), Arc::clone(&store), journal::SealLimits::default());
    let outcome = seed::run(&pool, &journal, &*store, &config.oidc.issuer, &demo, &english).await?;

    let keys: Vec<&str> = outcome.members.iter().map(|(key, _id)| key.as_str()).collect();
    println!("members: {} ({})", outcome.members.len(), keys.join(", "));
    match outcome.already {
        Some(id) => {
            println!("the demo is already here (page {id}): nothing changed; `just db-reset` starts over")
        }
        None => {
            println!(
                "pages: {} created ({} in the trash), {} marks left out for being an `asset:` picture",
                outcome.created, outcome.trashed, outcome.icons
            );
            println!(
                "databases: {} among them, with {} rows, {} row templates and {} files; left out: {}",
                outcome.databases,
                outcome.rows,
                outcome.row_templates,
                outcome.files,
                counted(&outcome.left)
            );
            let skipped = outcome.blocks.values().sum::<usize>();
            if outcome.blocks.is_empty() && outcome.subpages == 0 {
                println!("blocks: every block of the demo is one Titus shows");
            } else {
                println!(
                    "blocks: {} skipped ({}), {} sub-page blocks pointing at a page the document does not carry",
                    skipped.saturating_add(outcome.subpages),
                    counted(&outcome.blocks),
                    outcome.subpages
                );
            }
        }
    }
    Ok(())
}

/// A failure is printed with its whole causal chain (`{report:?}`): the seed has no logger, and its
/// whole job is the answer it gives the person who ran it.
#[tokio::main]
async fn main() -> ExitCode {
    let result = run().await;
    if let erris::Result::Err(report) = &result {
        eprintln!("titus-seed: {report:?}");
        return ExitCode::FAILURE;
    }
    ExitCode::SUCCESS
}
