//! The forward-only migration engine.
//!
//! Each file is one script run whole in one transaction via `sqlx::raw_sql` (no SQL splitter). The engine skips
//! applied versions and refuses a numbering gap (a file below the applied maximum yet unrecorded): skipping it would
//! leave two databases with one `max(version)` and different schemas.
//!
//! `schema_migrations` keeps each applied file's BLAKE3 checksum, and every entry point ([`migrate`], [`status`], so
//! `run`'s boot too) refuses a database whose recorded history is not the directory's: a recorded version no file
//! carries ([`Error::MigrationMissing`]), or an applied file whose content changed ([`Error::MigrationChanged`]). An
//! edit in place would otherwise be skipped as applied, and the database would run on a schema the files no longer
//! describe.
//!
//! Two runs at once do not collide: making the engine's own table and applying each file happen under one advisory
//! lock, and a file's transaction looks again for its version, so the run that waited skips what the other applied.
//! A `status` waits out the file a run is applying and reports it applied.
//!
//! Every entry point refuses a PostgreSQL older than [`MIN_SERVER_VERSION_NUM`].

use erris::prelude::*;
use sqlx::postgres::PgConnection;
use sqlx::{Connection, PgPool};
use std::collections::{HashMap, HashSet};
use std::path::Path;

/// What the migration engine says of its own: a numbering or history defect it names, or a server verdict. It rides
/// inside the `erris::Report` a run fails with, a link for the log.
#[derive(Debug, thiserror::Error)]
pub enum Error {
    /// A file in the migrations directory that is not `<number>_<name>.sql`.
    #[error("migration file `{file}` has no numeric version prefix; expected `<number>_<name>.sql`")]
    NotNumbered { file: String },
    /// A migration file below the applied maximum that `schema_migrations` does not record: two branches merged with
    /// diverged numbering.
    #[error(
        "gap in migration numbering: `{file}` is version {version} but {current} is already applied — \
         this means two branches with diverged numbering were merged; renumber the file above the applied \
         maximum"
    )]
    Gap { file: String, version: i64, current: i64 },
    /// A version `schema_migrations` records as applied that no file in the directory carries: the database was made
    /// from another migration history (one squashed since, or another branch).
    #[error(
        "migration version {version} is recorded as applied but no file in the migrations directory \
         carries it: this database was made from another migration history; reset it, or run the build \
         it came from"
    )]
    MigrationMissing { version: i64 },
    /// An applied migration file whose content differs from what was applied: the file was edited in place, or the
    /// history was squashed since; the database does not hold what the directory describes.
    #[error(
        "migration `{file}` (version {version}) differs from what was applied to this database: an applied \
         file was edited or the history squashed since; reset the database, or run the build it came from"
    )]
    MigrationChanged { file: String, version: i64 },
    /// Two files in the migrations directory with one version: only one of them could ever be applied.
    #[error("migration files `{first}` and `{second}` both carry version {version}; renumber one of them")]
    DuplicateVersion { first: String, second: String, version: i64 },
    /// The server is older than [`MIN_SERVER_VERSION_NUM`]; both in `server_version_num` form.
    #[error(
        "PostgreSQL {} is too old: titus runs on PostgreSQL {} or newer; upgrade the database server",
        version_label(*found),
        version_label(*required)
    )]
    ServerTooOld { found: i32, required: i32 },
    /// `server_version_num` did not read as a number.
    #[error("the database server reported `server_version_num` = {found:?}, which is not a number")]
    ServerVersionUnreadable { found: String },
}

/// `server_version_num` as people write it: `180004` is `18.4`, `180000` is `18`.
fn version_label(num: i32) -> String {
    let (major, minor) = (num / 10000, num % 10000);
    if minor == 0 { major.to_string() } else { format!("{major}.{minor}") }
}

/// The oldest PostgreSQL the schema runs on, in `server_version_num` form: 18.0, the version the development
/// compose file pins and the version every install is checked against.
pub(crate) const MIN_SERVER_VERSION_NUM: i32 = 180000;

/// Refuses a server below [`MIN_SERVER_VERSION_NUM`].
pub(crate) fn check_server_version(server_version_num: i32) -> erris::Result<()> {
    if server_version_num < MIN_SERVER_VERSION_NUM {
        return Err(Error::ServerTooOld { found: server_version_num, required: MIN_SERVER_VERSION_NUM }.into());
    }
    Ok(())
}

async fn require_server_version(conn: &mut PgConnection) -> erris::Result<()> {
    let found: String =
        sqlx::query_scalar("SELECT current_setting('server_version_num')").fetch_one(&mut *conn).await?;
    let found = found.trim().parse::<i32>().wrap_report_with(|| Error::ServerVersionUnreadable { found })?;
    check_server_version(found).track()
}

/// What one [`migrate`] run changed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Migrated {
    /// Migration files applied.
    pub files: usize,
}

/// Applies every pending `*.sql` file in `dir` in filename order, each in its own transaction.
pub async fn migrate(pool: &PgPool, dir: &Path) -> erris::Result<Migrated> {
    let mut conn = pool.acquire().await?;
    require_server_version(&mut conn).await?;
    let files = apply(&mut conn, dir).await?;
    Ok(Migrated { files })
}

/// What `migrate status` reports: the applied versions, and the pending files in the order [`migrate`] applies them.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Status {
    pub applied: Vec<i64>,
    pub pending: Vec<String>,
}

/// Reports [`Status`] without applying anything; the only write is the engine's own table, made when absent, so a
/// fresh database answers "everything pending" rather than an error.
pub async fn status(pool: &PgPool, dir: &Path) -> erris::Result<Status> {
    let mut conn = pool.acquire().await?;
    require_server_version(&mut conn).await?;
    ensure_schema_migrations_table(&mut conn).await?;
    let recorded = recorded(&mut conn).await?;
    check_history(dir, &recorded)?;
    let mut applied: Vec<i64> = recorded.iter().map(|(version, _)| *version).collect();
    applied.sort_unstable();
    let applied_set: HashSet<i64> = applied.iter().copied().collect();

    let mut pending = Vec::new();
    for file in migration_files(dir)? {
        let version = version_of(&file)?;
        if !applied_set.contains(&version) {
            pending.push(file);
        }
    }
    Ok(Status { applied, pending })
}

/// Two first runs on a brand-new database would both create the table, and PostgreSQL lets one of them fail on
/// its catalog; under the migrating lock the second finds it made.
async fn ensure_schema_migrations_table(conn: &mut PgConnection) -> erris::Result<()> {
    let mut tx = conn.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock($1)").bind(MIGRATE_LOCK).execute(&mut *tx).await?;
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS schema_migrations (
            version BIGINT PRIMARY KEY,
            applied_at TIMESTAMPTZ NOT NULL,
            checksum TEXT NOT NULL
        )",
    )
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(())
}

/// Every applied version with its recorded checksum.
async fn recorded(conn: &mut PgConnection) -> erris::Result<Vec<(i64, String)>> {
    Ok(sqlx::query_as("SELECT version, checksum FROM schema_migrations").fetch_all(&mut *conn).await?)
}

/// The hex BLAKE3 of a migration file's bytes: what is recorded at apply and compared at every start.
fn checksum(bytes: &[u8]) -> String {
    blake3::hash(bytes).to_hex().to_string()
}

/// Refuses a recorded history that is not the directory's (see the module doc): a version no file carries, or a
/// recorded checksum the file no longer has.
fn check_history(dir: &Path, recorded: &[(i64, String)]) -> erris::Result<()> {
    let mut files: HashMap<i64, String> = HashMap::new();
    for file in migration_files(dir)? {
        files.insert(version_of(&file)?, file);
    }
    for (version, recorded_sum) in recorded {
        let Some(file) = files.get(version) else {
            return Err(Error::MigrationMissing { version: *version }.into());
        };
        let read = std::fs::read(dir.join(file)).wrap_report(format_args!("reading migration {file}"))?;
        let current = checksum(&read);
        if &current != recorded_sum {
            return Err(Error::MigrationChanged { file: file.clone(), version: *version }.into());
        }
    }
    Ok(())
}

/// The advisory lock key every migrating transaction takes: an arbitrary constant, the same in every run.
const MIGRATE_LOCK: i64 = 0x7469_7475_735f_6d67;

async fn apply(conn: &mut PgConnection, dir: &Path) -> erris::Result<usize> {
    ensure_schema_migrations_table(conn).await?;

    let recorded = recorded(conn).await?;
    check_history(dir, &recorded)?;
    let files = migration_files(dir)?;
    let mut applied_set: HashSet<i64> = recorded.iter().map(|(version, _)| *version).collect();
    let current = applied_set.iter().copied().max().unwrap_or(0);

    let mut applied_now: usize = 0;
    for file in files {
        let version = version_of(&file)?;
        if applied_set.contains(&version) {
            continue;
        }
        if version < current {
            return Err(Error::Gap { file, version, current }.into());
        }
        let sql = std::fs::read_to_string(dir.join(&file)).wrap_report(format_args!("reading migration {file}"))?;
        let checksum = checksum(sql.as_bytes());
        // Each migration file runs whole in a transaction this engine opens and commits on its own connection.
        let mut tx = conn.begin().await?;
        // Another run may be applying this very file: wait for it, then look again before running the script.
        sqlx::query("SELECT pg_advisory_xact_lock($1)").bind(MIGRATE_LOCK).execute(&mut *tx).await?;
        let taken: Option<i64> = sqlx::query_scalar("SELECT version FROM schema_migrations WHERE version = $1")
            .bind(version)
            .fetch_optional(&mut *tx)
            .await?;
        if taken.is_some() {
            tx.rollback().await?;
            applied_set.insert(version);
            continue;
        }
        // The boot message is this chain: it names the file whose statement failed.
        let ran = sqlx::raw_sql(sqlx::AssertSqlSafe(sql)).execute(&mut *tx).await;
        ran.wrap_report(format_args!("applying migration {file}"))?;
        sqlx::query("INSERT INTO schema_migrations (version, applied_at, checksum) VALUES ($1, now(), $2)")
            .bind(version)
            .bind(checksum)
            .execute(&mut *tx)
            .await?;
        // A deferred constraint fails at the commit, still the file's statement.
        let committed = tx.commit().await;
        committed.wrap_report(format_args!("committing migration {file}"))?;
        applied_set.insert(version);
        applied_now = applied_now.saturating_add(1);
    }
    Ok(applied_now)
}

/// The `.sql` files in `dir`, in filename order (zero-padded numbers sort as their values); refuses a name without
/// a version and two names with one version.
pub(crate) fn migration_files(dir: &Path) -> erris::Result<Vec<String>> {
    let mut files = Vec::new();
    let listed = std::fs::read_dir(dir).wrap_report(format_args!("listing the migrations in {}", dir.display()))?;
    for entry in listed {
        let entry = entry.wrap_report(format_args!("listing the migrations in {}", dir.display()))?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.ends_with(".sql") {
            files.push(name);
        }
    }
    files.sort();
    let mut last: Option<(i64, &String)> = None;
    for file in &files {
        let version = version_of(file)?;
        if let Some((seen, first)) = last
            && seen == version
        {
            return Err(Error::DuplicateVersion { first: first.clone(), second: file.clone(), version }.into());
        }
        last = Some((version, file));
    }
    Ok(files)
}

/// The version prefix of a migration filename (`00001_init.sql` → 1).
pub(crate) fn version_of(name: &str) -> erris::Result<i64> {
    let stem = name.strip_suffix(".sql").unwrap_or(name);
    let digits: String = stem.chars().take_while(|c| c.is_ascii_digit()).collect();
    digits.parse::<i64>().wrap_report_with(|| Error::NotNumbered { file: name.to_string() })
}
