// Every `oidc` integration suite in one binary: a binary per file links the whole dependency graph each time, so
// the test build grows with every suite. Each file stays a module of its own, its test paths prefixed by the module.

mod exchange;
mod id_token;
mod provider;

/// Installs the aws-lc-rs rustls provider once per test process. The provider's HTTP client is built on reqwest's
/// `rustls-no-provider` backend, which refuses to build a `Client` before a process-wide default exists;
/// production installs it at boot, the suites install it here.
pub(crate) fn install_crypto_provider() {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| {
        // An `Err` means a provider is already installed, which serves as well.
        let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
    });
}
