//! `run`'s startup and serving: connect, refuse a pending schema, bind, and serve until a stop signal drains the
//! connections. `run` never migrates — `migrate up` alone applies the schema. [`router`] is the whole of it: the
//! services' routes beside the probe.

use crate::Config;
use axum::Router;
use erris::prelude::*;
use erris::report;
use sqlx::PgPool;
use tokio::net::TcpListener;
use tokio::signal::unix::{Signal, SignalKind, signal};

/// The name of the one command that closes a gap the gate reports.
const MIGRATE_UP: &str = "titus-server migrate up";

/// The app's one router: the API services beside the database probe.
pub(crate) fn router(state: svc::State) -> Router {
    crate::health::router(state.pool.clone()).merge(svc::router(state))
}

/// Connect, refuse to start while a migration is pending, and serve the router until SIGINT or SIGTERM.
pub(crate) async fn serve(config: Config) -> erris::Result<()> {
    let pool = db::connect(&config.database).await?;
    let schema = db::migrate::status(&pool, &config.migrations_dir).await?;
    if !schema.pending.is_empty() {
        let pending = schema.pending.iter().map(|file| format!("  pending   {file}")).collect::<Vec<_>>().join("\n");
        return Err(report!("{} migration(s) not applied:\n{pending}\nrun `{MIGRATE_UP}` first", schema.pending.len()));
    }
    serve_ready(config, pool).await
}

/// The bound listener, the router, and the stop race.
async fn serve_ready(config: Config, pool: PgPool) -> erris::Result<()> {
    // Building the provider fetches nothing: an identity provider that is down must not stop the server —
    // the first `start` that reaches it says so, at sign-in.
    let provider = oidc::Provider::configure(config.oidc)?;
    let state = svc::State {
        pool,
        provider,
        cookies: svc::Cookies::for_public_url(&config.public_url),
        session_hours: config.session_hours,
        public_url: config.public_url,
    };
    let listener = TcpListener::bind(&config.listen).await.wrap_report(format_args!("binding {}", config.listen))?;
    let addr = listener.local_addr().wrap_report(format_args!("reading the bound address"))?;
    // Both stop listeners are installed before serving, so no signal can arrive between the bind and the race.
    // SIGINT through the unix listener is what `ctrl_c` waits for; a handler that cannot be installed is a boot
    // refusal here, not a stop that silently never comes.
    let interrupt = signal(SignalKind::interrupt()).wrap_report("installing the SIGINT listener")?;
    let terminate = signal(SignalKind::terminate()).wrap_report("installing the SIGTERM listener")?;
    let app = router(state);
    tracing::info!(%addr, "titus-server listening");
    axum::serve(listener, app)
        .with_graceful_shutdown(stop(interrupt, terminate))
        .await
        .wrap_report("the HTTP server")?;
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
