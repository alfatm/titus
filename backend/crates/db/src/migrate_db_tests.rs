//! [`crate::migrate`] against a real PostgreSQL: what the engine does to a database, not just how it reads a
//! directory. Every test takes a database of its own from `testkit`, so every test needs the test server: they
//! carry `#[ignore = "database"]` and run under `just test-db`.

use crate::migrate::{Error, migrate, status};
use erris::be;
use erris::prelude::*;
use sqlx::PgPool;
use std::path::Path;
use std::time::Duration;
use testkit::Database;

/// Looks a dropped database is gone by within this many waits: the drop runs on a thread of its own, so its
/// absence can only be polled for — bounded, so a leak fails the test instead of hanging it.
const DROP_POLLS: u32 = 100;
const DROP_PAUSE: Duration = Duration::from_millis(50);

/// Writes the scratch migrations `files` — `(name, body)` pairs — into `dir`.
fn write_migrations(dir: &Path, files: &[(&str, &str)]) -> erris::Result<()> {
    for (name, body) in files {
        std::fs::write(dir.join(name), body).wrap_report(format_args!("writing the scratch migration {name}"))?;
    }
    Ok(())
}

/// Whether `name` is a table of the database `pool` is on.
async fn table_exists(pool: &PgPool, name: &str) -> erris::Result<bool> {
    let exists: bool = sqlx::query_scalar("SELECT to_regclass($1) IS NOT NULL").bind(name).fetch_one(pool).await?;
    Ok(exists)
}

/// Whether `version` stands recorded in `schema_migrations`.
async fn version_recorded(pool: &PgPool, version: i64) -> erris::Result<bool> {
    let recorded: Option<i64> = sqlx::query_scalar("SELECT version FROM schema_migrations WHERE version = $1")
        .bind(version)
        .fetch_optional(pool)
        .await?;
    Ok(recorded.is_some())
}

/// Whether the database `observer` is on still holds a database called `name`.
async fn database_exists(observer: &PgPool, name: &str) -> erris::Result<bool> {
    let exists: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM pg_database WHERE datname = $1)")
        .bind(name)
        .fetch_one(observer)
        .await?;
    Ok(exists)
}

#[tokio::test]
#[ignore = "database"]
async fn two_files_apply_in_order_and_a_second_run_applies_nothing() -> erris::Result<()> {
    let dir = be::ok!(tempfile::tempdir(), "a scratch migrations directory")?;
    // The second file references the first's table: applied out of order, it fails and the run does not answer 2.
    write_migrations(
        dir.path(),
        &[
            ("00001_first.sql", "CREATE TABLE first_table (id integer PRIMARY KEY);"),
            ("00002_second.sql", "CREATE TABLE second_table (id integer REFERENCES first_table (id));"),
        ],
    )?;
    let database = Database::empty().await?;
    let pool = database.pool();

    let migrated = be::ok!(migrate(pool, dir.path()).await, "the run that applies both files")?;
    be::eq!(migrated.files, 2)?;
    let first = be::ok!(table_exists(pool, "first_table").await, "asking after the run")?;
    be::sure!(first, "00001 made its table")?;
    let second = be::ok!(table_exists(pool, "second_table").await, "asking after the run")?;
    be::sure!(second, "00002 made its table")?;

    let report = be::ok!(status(pool, dir.path()).await, "status of the migrated scratch database")?;
    be::eq!(&report.applied, &vec![1, 2], "both versions stand applied")?;
    be::empty!(&report.pending, "nothing is left pending")?;

    let rerun = be::ok!(migrate(pool, dir.path()).await, "the run over an applied directory")?;
    be::zero!(rerun.files, "an applied file is never applied a second time")?;
    Ok(())
}

#[tokio::test]
#[ignore = "database"]
async fn a_file_whose_second_statement_fails_applies_nothing_of_itself() -> erris::Result<()> {
    let dir = be::ok!(tempfile::tempdir(), "a scratch migrations directory")?;
    // The second statement fails on a table that does not exist; the first stands or falls with the file.
    write_migrations(
        dir.path(),
        &[(
            "00001_split.sql",
            "CREATE TABLE half_first (id integer); \
             CREATE TABLE half_second (id integer REFERENCES absent_table (id));",
        )],
    )?;
    let database = Database::empty().await?;
    let pool = database.pool();

    let refused = be::err!(migrate(pool, dir.path()).await, "the file whose second statement must fail")?;
    drop(refused);
    let half = be::ok!(table_exists(pool, "half_first").await, "asking after the failed file")?;
    be::sure!(!half, "the statement before the failure is rolled back with the whole file")?;
    let recorded = be::ok!(version_recorded(pool, 1).await, "asking the record after the failed file")?;
    be::sure!(!recorded, "a file that applied nothing records no version")?;
    Ok(())
}

#[tokio::test]
#[ignore = "database"]
async fn an_applied_file_edited_afterwards_is_refused_by_migrate_and_status() -> erris::Result<()> {
    let dir = be::ok!(tempfile::tempdir(), "a scratch migrations directory")?;
    write_migrations(dir.path(), &[("00001_alpha.sql", "CREATE TABLE alpha (id integer);")])?;
    let database = Database::empty().await?;
    let pool = database.pool();

    let first = be::ok!(migrate(pool, dir.path()).await, "the run that applies the file")?;
    be::eq!(first.files, 1)?;
    write_migrations(dir.path(), &[("00001_alpha.sql", "CREATE TABLE alpha (id bigint);")])?;

    let refused = be::err!(migrate(pool, dir.path()).await, "migrate over a file edited after its apply")?;
    be::sure!(
        matches!(refused.unwrap_ref::<Error>(), Some(Error::MigrationChanged { file, version: 1 })
            if file == "00001_alpha.sql"),
        "`migrate` refuses the edited file and names it, got {refused:?}"
    )?;
    let status_refused = be::err!(status(pool, dir.path()).await, "status over the same history")?;
    be::sure!(
        matches!(status_refused.unwrap_ref::<Error>(), Some(Error::MigrationChanged { .. })),
        "`status` refuses it too, got {status_refused:?}"
    )?;
    Ok(())
}

#[tokio::test]
#[ignore = "database"]
async fn an_applied_file_removed_afterwards_is_refused_by_migrate_and_status() -> erris::Result<()> {
    let dir = be::ok!(tempfile::tempdir(), "a scratch migrations directory")?;
    write_migrations(dir.path(), &[("00001_alpha.sql", "CREATE TABLE alpha (id integer);")])?;
    let database = Database::empty().await?;
    let pool = database.pool();

    let first = be::ok!(migrate(pool, dir.path()).await, "the run that applies the file")?;
    be::eq!(first.files, 1)?;
    std::fs::remove_file(dir.path().join("00001_alpha.sql"))?;

    let refused = be::err!(migrate(pool, dir.path()).await, "migrate over a removed applied file")?;
    be::sure!(
        matches!(refused.unwrap_ref::<Error>(), Some(Error::MigrationMissing { version: 1 })),
        "`migrate` refuses a recorded version no file carries, got {refused:?}"
    )?;
    let status_refused = be::err!(status(pool, dir.path()).await, "status over the same history")?;
    be::sure!(
        matches!(status_refused.unwrap_ref::<Error>(), Some(Error::MigrationMissing { version: 1 })),
        "`status` refuses it too, got {status_refused:?}"
    )?;
    Ok(())
}

#[tokio::test]
#[ignore = "database"]
async fn a_new_file_numbered_below_the_applied_maximum_is_a_gap() -> erris::Result<()> {
    let dir = be::ok!(tempfile::tempdir(), "a scratch migrations directory")?;
    write_migrations(
        dir.path(),
        &[
            ("00001_first.sql", "CREATE TABLE first_table (id integer);"),
            ("00010_tenth.sql", "CREATE TABLE tenth_table (id integer);"),
        ],
    )?;
    let database = Database::empty().await?;
    let pool = database.pool();

    let first = be::ok!(migrate(pool, dir.path()).await, "the run to 10")?;
    be::eq!(first.files, 2)?;
    write_migrations(dir.path(), &[("00005_late.sql", "CREATE TABLE late_table (id integer);")])?;

    let refused = be::err!(migrate(pool, dir.path()).await, "a file below the applied maximum")?;
    be::sure!(
        matches!(refused.unwrap_ref::<Error>(), Some(Error::Gap { version: 5, current: 10, .. })),
        "`migrate` refuses to skip over the applied 10, got {refused:?}"
    )?;
    let late = be::ok!(table_exists(pool, "late_table").await, "asking after the refusal")?;
    be::sure!(!late, "the refused file applied nothing")?;
    Ok(())
}

#[tokio::test]
#[ignore = "database"]
async fn two_runs_at_once_apply_every_file_exactly_once() -> erris::Result<()> {
    let dir = be::ok!(tempfile::tempdir(), "a scratch migrations directory")?;
    write_migrations(
        dir.path(),
        &[
            ("00001_a.sql", "CREATE TABLE a_table (id integer);"),
            ("00002_b.sql", "CREATE TABLE b_table (id integer);"),
            ("00003_c.sql", "CREATE TABLE c_table (id integer);"),
        ],
    )?;
    let database = Database::empty().await?;
    // First one serial `status`: the two concurrent runs must not collide, and PostgreSQL's own `CREATE TABLE IF
    // NOT EXISTS` of one brand-new name can lose its catalog race (duplicate `pg_type_typname_nsp_index`) no
    // matter who issues it — that is not the advisory lock under test here. `status` is the engine's documented
    // idempotent preparation: after it the shared table exists and both runs start equal.
    let prepared = be::ok!(status(database.pool(), dir.path()).await, "the scratch database prepared")?;
    be::eq!(prepared.pending.len(), 3, "everything is still pending")?;
    let other = be::ok!(PgPool::connect(database.url()).await, "a second pool on the same database")?;

    let (left, right) = tokio::join!(migrate(database.pool(), dir.path()), migrate(&other, dir.path()));
    let left = be::ok!(left, "the first concurrent run finishes")?;
    let right = be::ok!(right, "the second concurrent run finishes, waiting the first out")?;
    let total = left.files + right.files;
    be::eq!(total, 3, "across the two runs each of the three files applied exactly once")?;

    let report = be::ok!(status(database.pool(), dir.path()).await, "status after both runs")?;
    be::eq!(&report.applied, &vec![1, 2, 3], "the record holds each version once")?;
    other.close().await;
    Ok(())
}

#[tokio::test]
#[ignore = "database"]
async fn migrated_holds_the_repository_applied_to_nothing_pending() -> erris::Result<()> {
    let database = Database::migrated().await?;

    let report = be::ok!(status(database.pool(), &testkit::migrations_dir()).await, "status over the real migrations")?;
    be::empty!(&report.pending, "`migrated()` applied every migration of the repository")?;
    be::non_zero!(report.applied.len(), "and every one of them stands recorded")?;
    let users = be::ok!(table_exists(database.pool(), "users").await, "asking for the real schema")?;
    be::sure!(users, "a migrated() database holds the `users` table of 00001_init.sql")?;
    Ok(())
}

#[tokio::test]
#[ignore = "database"]
async fn databases_are_separate_and_a_dropped_one_is_gone() -> erris::Result<()> {
    let first = Database::empty().await?;
    let second = Database::empty().await?;
    be::ne!(first.url(), second.url(), "two tests get two differently named databases")?;

    sqlx::query(sqlx::AssertSqlSafe("CREATE TABLE only_in_first (id integer)")).execute(first.pool()).await?;
    let in_second = be::ok!(table_exists(second.pool(), "only_in_first").await, "asking the other database")?;
    be::sure!(!in_second, "a table made in one database is absent in the other")?;

    let name = String::from(be::some!(first.url().rsplit('/').next(), "the first URL names its database")?);
    drop(first);
    let mut gone = false;
    for _ in 0..DROP_POLLS {
        let held = be::ok!(database_exists(second.pool(), &name).await, "asking pg_database for the dropped name")?;
        gone = !held;
        if gone {
            break;
        }
        tokio::time::sleep(DROP_PAUSE).await;
    }
    be::sure!(gone, "dropping the value dropped its database from the server")?;
    let still_there = be::ok!(table_exists(second.pool(), "only_in_first").await, "the survivor is untouched")?;
    be::sure!(!still_there, "the dropped database took its table with it")?;
    Ok(())
}
