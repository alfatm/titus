//! A throwaway PostgreSQL database per test, on the server kept for tests.
//!
//! The server: `TITUS_TEST_DATABASE_URL` names one whose role may `CREATE DATABASE`; `just test-db` starts such a
//! server (`postgres-test` in `docker-compose.yml`, data on tmpfs) and exports the variable. Unset or blank,
//! [`Database::empty`] answers an `Err` naming both — a test that needs a database carries `#[ignore = "database"]`
//! and runs nowhere else.
//!
//! Every [`Database`] is fresh: a name never used before, created empty or with every migration of the repository's
//! `migrations/` applied by [`db::migrate::migrate`], and dropped — pool closed, `DROP DATABASE … WITH (FORCE)` —
//! with the value. A test that panicked is dropped like any other: the server's data is on tmpfs, nothing
//! accumulates.
//!
//! The URL may not name the server `TITUS_DATABASE_URL` does ([`same_server`]): tests create and drop databases by
//! the thousand, and the development database is never one's scratch space.

use erris::prelude::*;
use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
use sqlx::{AssertSqlSafe, PgPool};
use std::cell::RefCell;
use std::path::PathBuf;

/// Connections a test's pool may open: enough for a service under test and its probes, few enough for the tests
/// one machine runs at once.
const POOL_MAX_CONNECTIONS: u32 = 4;

/// Prefix of a per-test database's name; `[a-z0-9_]`, so one is safe to splice into DDL. With the 32 hex digits
/// of a UUID the name is 44 bytes, inside PostgreSQL's 63.
const DB_PREFIX: &str = "titus_test_";

/// The repository's `migrations/` directory.
pub fn migrations_dir() -> PathBuf {
    PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../../migrations"))
}

/// One test's own database, dropped with the value.
pub struct Database {
    pool: PgPool,
    url: String,
    /// The database's name on the server, for the drop.
    name: String,
    /// The server's URL as the environment gave it, where the admin session of the drop connects.
    server_url: String,
}

impl Database {
    /// A fresh, empty database on the test server.
    pub async fn empty() -> erris::Result<Database> {
        let server_url = server_url()?;
        let admin = PgPoolOptions::new().max_connections(1).connect(&server_url).await?;
        // A name of our own minting: `CREATE DATABASE` takes no parameter to bind, and `IF NOT EXISTS` or a
        // dropped predecessor here could only ever reuse or destroy somebody else's database.
        let name = database_name();
        let statement = format!("CREATE DATABASE {name}");
        let created = sqlx::query(AssertSqlSafe(statement)).execute(&admin).await;
        admin.close().await;
        created?;

        let url = format!("{}/{}", strip_db(&server_url), name);
        let pool = PgPoolOptions::new().max_connections(POOL_MAX_CONNECTIONS).connect(&url).await?;
        Ok(Self { pool, url, name, server_url })
    }

    /// A fresh database with every migration of the repository's `migrations/` applied by [`db::migrate::migrate`].
    pub async fn migrated() -> erris::Result<Database> {
        let database = Self::empty().await?;
        db::migrate::migrate(database.pool(), &migrations_dir()).await?;
        Ok(database)
    }

    /// A pool on this database (a few connections; the same pool on every call).
    pub fn pool(&self) -> &PgPool {
        &self.pool
    }

    /// This database's own URL, for code that opens its own pool.
    pub fn url(&self) -> &str {
        &self.url
    }
}

impl Drop for Database {
    /// Closes the pool and drops the database on a thread of its own, `Drop` being unable to await. A failure is
    /// reported, never panicked: the test has already given its verdict, and the tmpfs server forgets everything
    /// with the container anyway.
    fn drop(&mut self) {
        let dropping = Dropping::start(&self.server_url, &self.name);
        let in_runtime = tokio::runtime::Handle::try_current();
        if in_runtime.is_err() {
            dropping.wait();
            return;
        }
        // Inside a runtime, waiting here would freeze it with whatever its tasks still hold — a connection they
        // left mid-handshake is a session `DROP … WITH (FORCE)` waits out. Queue the wait on the thread instead:
        // libtest joins a test's thread only after its runtime is gone and before the process exits, so the wait
        // runs when there is nothing left to freeze and the drop still finishes.
        let mut unqueued = Some(dropping);
        // A thread already tearing its locals down refuses the queue; the wait then runs here, below.
        PENDING_DROPS
            .try_with(|pending| {
                pending.0.borrow_mut().extend(unqueued.take());
            })
            .ok();
        let not_queued = unqueued.take();
        if let Some(dropping) = not_queued {
            dropping.wait();
        }
    }
}

thread_local! {
    /// The databases this thread's dropped [`Database`] values left to wait for inside a runtime. Their waits run
    /// when this thread's locals go out of life, after its test's runtime is gone — see [`Database`]'s `Drop`.
    static PENDING_DROPS: PendingDrops = const { PendingDrops(RefCell::new(Vec::new())) };
}

struct PendingDrops(RefCell<Vec<Dropping>>);

impl Drop for PendingDrops {
    fn drop(&mut self) {
        let pending = std::mem::take(self.0.get_mut());
        for dropping in pending {
            dropping.wait();
        }
    }
}

/// A `DROP DATABASE … WITH (FORCE)` under way on a thread of its own, or the OS's refusal of that thread.
struct Dropping {
    name: String,
    thread: std::io::Result<std::thread::JoinHandle<std::result::Result<(), erris::Report>>>,
}

impl Dropping {
    fn start(server_url: &str, name: &str) -> Self {
        let server_url = server_url.to_owned();
        let name = name.to_owned();
        // Ours, `[a-z0-9_]` (`database_name`), so safe to splice into the statement, which takes no parameter.
        let statement = format!("DROP DATABASE IF EXISTS {name} WITH (FORCE)");
        let thread = std::thread::Builder::new().spawn(move || -> std::result::Result<(), erris::Report> {
            let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build()?;
            runtime.block_on(async move {
                let admin = PgPoolOptions::new().max_connections(1).connect(&server_url).await?;
                let dropped = sqlx::query(AssertSqlSafe(statement)).execute(&admin).await;
                admin.close().await;
                dropped?;
                std::result::Result::Ok(())
            })
        });
        Self { name, thread }
    }

    /// Waits for the drop; a failure is said on the test's own output, which the runner keeps.
    fn wait(self) {
        let joined = match self.thread {
            std::result::Result::Ok(thread) => thread.join(),
            std::result::Result::Err(err) => {
                report_leftover(&self.name, &format!("no thread to drop it on: {err}"));
                return;
            }
        };
        let failure = match joined {
            std::result::Result::Ok(std::result::Result::Ok(())) => return,
            std::result::Result::Ok(std::result::Result::Err(err)) => format!("{err:?}"),
            std::result::Result::Err(_) => "the dropping thread panicked".to_owned(),
        };
        report_leftover(&self.name, &failure);
    }
}

/// A test's database the drop could not remove: said on the test's own output, which the runner keeps.
#[expect(clippy::disallowed_macros, reason = "test harness output, captured by the test runner")]
fn report_leftover(name: &str, failure: &str) {
    eprintln!("testkit: database {name} was not dropped: {failure}");
}

/// The test server's URL, and the guard that keeps it off the development server. The one place outside the
/// server's own config that reads the environment: a test process has no config module to pass a value through,
/// and which server holds the test databases is by definition not the thing under test.
#[expect(
    clippy::disallowed_methods,
    reason = "the environment is read once, by the server's config module; a test process owns no config module, \
              and the test server it must run on is only ever given from outside"
)]
fn server_url() -> erris::Result<String> {
    let named = std::env::var("TITUS_TEST_DATABASE_URL").ok();
    let named = named.as_deref().unwrap_or_default();
    if named.trim().is_empty() {
        return Err(erris::report!(
            "`TITUS_TEST_DATABASE_URL` is unset or blank: these tests need a PostgreSQL server of their own; run \
             them with `just test-db`, which starts one and exports the variable"
        ));
    }
    let development = std::env::var("TITUS_DATABASE_URL").ok();
    let development = development.as_deref().unwrap_or_default();
    if same_server(named, development) {
        return Err(erris::report!(
            "`TITUS_TEST_DATABASE_URL` names the server `TITUS_DATABASE_URL` does ({}): tests create and drop \
             databases there by the thousand and the development database is not theirs; start the server kept \
             for tests with `just test-db-up`",
            server_label(named)
        ));
    }
    Ok(named.to_owned())
}

/// A per-test database's name: [`DB_PREFIX`] and a random UUID. A name never used before is the whole of the
/// "never reuse, never drop an existing database" rule.
fn database_name() -> String {
    format!("{DB_PREFIX}{}", uuid::Uuid::new_v4().simple())
}

/// Whether two PostgreSQL URLs name one server, for the refusal of the development server: equal ports, and hosts
/// that are equal or of which either is this machine under any of its names (`localhost`, a loopback address, a
/// socket), credentials and database left out. A URL that does not parse names no server.
pub(crate) fn same_server(a: &str, b: &str) -> bool {
    let server = |url: &str| {
        let options: PgConnectOptions = url.parse().ok()?;
        let host = options.get_host().to_ascii_lowercase();
        let local = options.get_socket().is_some() || is_this_machine(&host);
        Some((host, local, options.get_port()))
    };
    match (server(a), server(b)) {
        (Some((left, left_local, left_port)), Some((right, right_local, right_port))) => {
            left_port == right_port && (left == right || (left_local && right_local))
        }
        _ => false,
    }
}

/// Whether a PostgreSQL host names this machine: see [`same_server`].
fn is_this_machine(host: &str) -> bool {
    if host == "localhost" || host.ends_with(".localhost") || host.starts_with('/') || host.starts_with("%2f") {
        return true;
    }
    let address = host.trim_start_matches('[').trim_end_matches(']');
    match address.parse::<std::net::IpAddr>() {
        std::result::Result::Ok(std::net::IpAddr::V4(v4)) => v4.is_loopback() || v4.is_unspecified(),
        std::result::Result::Ok(std::net::IpAddr::V6(v6)) => {
            v6.is_loopback() || v6.is_unspecified() || v6.to_ipv4_mapped().is_some_and(|v4| v4.is_loopback())
        }
        std::result::Result::Err(_) => false,
    }
}

/// `host:port` of a PostgreSQL URL, for a message: never its credentials.
fn server_label(url: &str) -> String {
    match url.parse::<PgConnectOptions>() {
        std::result::Result::Ok(options) => format!("{}:{}", options.get_host(), options.get_port()),
        std::result::Result::Err(_) => "an unparsable URL".to_owned(),
    }
}

/// Strip the database path (and query string) from a PostgreSQL URL, leaving
/// `scheme://[userinfo@]host[:port]`.
fn strip_db(url: &str) -> String {
    let scheme_split = url.split_once("://");
    let Some((scheme, rest)) = scheme_split else {
        return url.to_string();
    };
    match rest.split_once(['/', '?']) {
        Some((authority, _)) => format!("{scheme}://{authority}"),
        None => url.to_string(),
    }
}
