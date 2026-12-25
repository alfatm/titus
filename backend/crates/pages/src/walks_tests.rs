//! A guard over every walk of the pages that stand: such a walk starts at the top-level pages outside the trash, and
//! each one must say what it does with templates, which stand there too, outside the tree. A new list that forgets it
//! would show templates and the pages under them among the workspace's.

use erris::prelude::*;
use std::path::{Path, PathBuf};

/// Where a walk over the pages that stand starts.
const ROOTS: &str = "parent_id IS NULL AND trashed_at IS NULL";

/// What may follow it: templates left out, templates alone, or templates kept on purpose, with the reason beside it.
const SAID: [&str; 3] = [" AND NOT template", " AND template", " -- templates too:"];

/// Every Rust source under `dir`, tests left out: what the server runs.
fn sources(dir: &Path, found: &mut Vec<PathBuf>) -> erris::Result<()> {
    for entry in std::fs::read_dir(dir)? {
        let path = entry?.path();
        if path.is_dir() {
            sources(&path, found)?;
            continue;
        }
        let name = path.file_name().and_then(|name| name.to_str()).unwrap_or_default();
        let source = name.ends_with(".rs") && !name.ends_with("_tests.rs");
        if source {
            found.push(path);
        }
    }
    Ok(())
}

// Mutation caught: `AND NOT template` taken off the start of any walk (the tree, Recent, favourites, the Inbox, the
// reminders to come, search, tags, tasks, backlinks), or a new walk written without it.
#[test]
fn every_walk_from_the_top_says_what_it_does_with_templates() -> erris::Result<()> {
    let crates = Path::new(env!("CARGO_MANIFEST_DIR")).parent().ok_or_report("the crate stands in no directory")?;
    let mut files = Vec::new();
    sources(crates, &mut files)?;
    let mut walks = 0usize;
    let mut silent: Vec<String> = Vec::new();
    for file in &files {
        let text = std::fs::read_to_string(file)?;
        for (at, _) in text.match_indices(ROOTS) {
            walks = walks.saturating_add(1);
            let after = text.get(at.saturating_add(ROOTS.len())..).unwrap_or_default();
            let said = SAID.iter().any(|kind| after.starts_with(kind));
            if !said {
                let line = text.get(..at).unwrap_or_default().lines().count();
                silent.push(format!("{}:{line}", file.display()));
            }
        }
    }
    assert!(walks >= 11, "the guard found {walks} walks: it no longer reads the sources it guards");
    assert!(silent.is_empty(), "walks that say nothing of templates: {silent:?}");
    Ok(())
}
