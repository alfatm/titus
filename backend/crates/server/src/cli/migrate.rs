//! `titus-server migrate up|status`. No `down`: migrations are forward-only.

use clap::Subcommand;
use erris::prelude::*;

#[derive(Debug, Subcommand)]
pub enum Action {
    /// Apply every pending migration and exit.
    Up,
    /// List applied and pending migrations without applying anything.
    Status,
}

pub async fn run(action: Action, config: crate::Config) -> erris::Result<()> {
    let pool = db::connect(&config.database).await?;
    match action {
        Action::Up => {
            let migrated = db::migrate::migrate(&pool, &config.migrations_dir).await?;
            say(&format!("titus-server: applied {} migration(s)", migrated.files));
        }
        Action::Status => {
            let status = db::migrate::status(&pool, &config.migrations_dir).await?;
            let mut lines: Vec<String> = status.applied.iter().map(|version| format!("applied   {version}")).collect();
            lines.extend(status.pending.iter().map(|file| format!("pending   {file}")));
            lines.push(format!("{} applied, {} pending", status.applied.len(), status.pending.len()));
            for line in &lines {
                say(line);
            }
        }
    }
    Ok(())
}

/// The operator's answer goes to stdout, not to the log: the one place this command prints.
#[expect(clippy::disallowed_macros)]
pub(super) fn say(line: &str) {
    println!("{line}");
}
