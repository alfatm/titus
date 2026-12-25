//! `run`'s startup and serving: connect, refuse a pending schema, bind, and serve until a stop signal drains the
//! connections. `run` never migrates — `migrate up` alone applies the schema. [`router`] is the whole of it: the
//! services' routes beside the probe.

use crate::Config;
use axum::Router;
use erris::prelude::*;
use erris::report;
use sqlx::PgPool;
use std::sync::Arc;
use std::time::Duration;
use tokio::net::TcpListener;
use tokio::signal::unix::{Signal, SignalKind, signal};
use tokio::sync::watch;

/// The name of the one command that closes a gap the gate reports.
const MIGRATE_UP: &str = "titus-server migrate up";

/// How long a stop waits for the open co-editing sockets to close themselves. Sockets still open then are
/// cut when the process exits, and their clients resend what got no `Stored` (D-008).
const SOCKET_DRAIN: Duration = Duration::from_secs(10);

/// The app's one router: the API services beside the database probe.
pub(crate) fn router(state: svc::State) -> Router {
    crate::health::router(state.pool.clone()).merge(svc::router(state))
}

/// Connect, refuse to start while a migration is pending, and serve the router until SIGINT or SIGTERM.
pub(crate) async fn serve(config: Config) -> erris::Result<()> {
    let pool = db::connect(&config.database).await?;
    ensure_schema(&pool, &config.migrations_dir).await?;
    serve_ready(config, pool).await
}

/// Refuse to serve while a migration stands pending: `run` never migrates, `migrate up` alone applies the
/// schema. Shared by [`serve`] and the CLI commands that read the schema's tables.
pub(crate) async fn ensure_schema(pool: &PgPool, migrations_dir: &std::path::Path) -> erris::Result<()> {
    let schema = db::migrate::status(pool, migrations_dir).await?;
    if !schema.pending.is_empty() {
        let pending = schema.pending.iter().map(|file| format!("  pending   {file}")).collect::<Vec<_>>().join("\n");
        return Err(report!("{} migration(s) not applied:\n{pending}\nrun `{MIGRATE_UP}` first", schema.pending.len()));
    }
    Ok(())
}

/// The bound listener, the router, and the stop race.
async fn serve_ready(config: Config, pool: PgPool) -> erris::Result<()> {
    // Building the provider fetches nothing: an identity provider that is down must not stop the server —
    // the first `start` that reaches it says so, at sign-in. The store is built the same way: a store that
    // is down costs the first seal its log line, never the boot.
    let provider = oidc::Provider::configure(config.oidc)?;
    let store = Arc::new(s3store::S3Store::new(&config.s3)?);
    let journal = Arc::new(journal::PgJournal::new(pool.clone(), store, journal::SealLimits::default()));
    let assets_store = Arc::new(s3store::S3Store::with_timeout(&config.s3, svc::asset_store::STORE_TIMEOUT)?);
    let rooms = Arc::new(collab::Rooms::new(Arc::clone(&journal), collab::Limits::default()));
    // Off, no reader is built and nothing is ever asked; on, only public addresses on the web's ports (D-042).
    let links = if config.link_previews {
        let reader = linkpreview::Reader::new(linkpreview::Rule::PUBLIC).wrap_report("building the link reader")?;
        Some(Arc::new(reader))
    } else {
        None
    };
    // The indexer keeps its own handle on the pool before the state takes it: it is a background task,
    // not part of any request's state.
    let index_pool = pool.clone();
    // And its own handle on the rooms, to tell the members whose name a read of a page brought or took away.
    let index_rooms = Arc::clone(&rooms);
    // The reminders' clock keeps its own handles too, to tell the members whose reminder came.
    let remind_pool = pool.clone();
    let remind_rooms = Arc::clone(&rooms);
    // The stop signal every co-editing socket watches, and the tracker holding the running drivers, of
    // which the serve below keeps a clone to wait on.
    let (stopping_tx, stopping_rx) = watch::channel(false);
    let state = svc::State {
        pool,
        provider,
        cookies: svc::Cookies::for_public_url(&config.public_url),
        session_hours: config.session_hours,
        public_url: config.public_url,
        rooms,
        assets: svc::Assets { store: assets_store, max_bytes: config.upload_max_bytes },
        links,
        sockets: svc::SocketTimings::default(),
        stopping: stopping_rx,
        sockets_live: Default::default(),
    };
    let sockets_live = state.sockets_live.clone();
    let listener = TcpListener::bind(&config.listen).await.wrap_report(format_args!("binding {}", config.listen))?;
    let addr = listener.local_addr().wrap_report(format_args!("reading the bound address"))?;
    // Both stop listeners are installed before serving, so no signal can arrive between the bind and the race.
    // SIGINT through the unix listener is what `ctrl_c` waits for; a handler that cannot be installed is a boot
    // refusal here, not a stop that silently never comes.
    let interrupt = signal(SignalKind::interrupt()).wrap_report("installing the SIGINT listener")?;
    let terminate = signal(SignalKind::terminate()).wrap_report("installing the SIGTERM listener")?;
    let app = router(state);
    // The seal scheduler, the search indexer and the reminders' clock run for as long as the server serves, and are
    // asked to stop — and waited out — once serving ends, whether it ended well or not, so a stop wastes no write,
    // leaves no half-written page in the index and no reminder half told.
    let (stop_tx, stop_rx) = watch::channel(false);
    let indexing = tokio::spawn(crate::indexer::run(
        index_pool,
        Arc::clone(&journal),
        crate::indexer::Timing::default(),
        stop_rx.clone(),
        move |members: &[model::id::UserId]| index_rooms.inbox_changed(members),
    ));
    let reminding = tokio::spawn(crate::reminders::run(
        remind_pool,
        crate::reminders::Timing::default(),
        stop_rx.clone(),
        move |members: &[model::id::UserId]| remind_rooms.inbox_changed(members),
    ));
    let sealing = tokio::spawn(crate::seal::run(journal, config.seal_interval, stop_rx));
    tracing::info!(%addr, "titus-server listening");
    let served = axum::serve(listener, app)
        .with_graceful_shutdown(async move {
            stop(interrupt, terminate).await;
            // The sockets' turn: every driver then closes `1001` between its frames. No receiver left
            // means no socket is open, so the send's result answers nothing.
            stopping_tx.send(true).ok();
        })
        .await;
    // The sockets before the seal: their last edits are what the seal should then find.
    let left = svc::drain_sockets(&sockets_live, SOCKET_DRAIN).await;
    if left > 0 {
        tracing::warn!(
            left,
            "sockets still open when the drain ran out: they die with the process; clients resend what got no `Stored`"
        );
    }
    stop_tx.send(true).ok();
    let joined = sealing.await;
    if let std::result::Result::Err(err) = joined {
        tracing::warn!(error = %err, "the seal scheduler task did not finish its stop cleanly");
    }
    let joined = indexing.await;
    if let std::result::Result::Err(err) = joined {
        tracing::warn!(error = %err, "the search indexer task did not finish its stop cleanly");
    }
    let joined = reminding.await;
    if let std::result::Result::Err(err) = joined {
        tracing::warn!(error = %err, "the reminders' clock did not finish its stop cleanly");
    }
    served.wrap_report("the HTTP server")?;
    tracing::info!("titus-server stopped");
    Ok(())
}

/// Completes at the first SIGINT or SIGTERM; `axum::serve` then stops accepting and drains the connections.
async fn stop(mut interrupt: Signal, mut terminate: Signal) {
    tokio::select! {
        _signal = interrupt.recv() => {}
        _signal = terminate.recv() => {}
    }
    tracing::info!("stop signal received, draining connections");
}
