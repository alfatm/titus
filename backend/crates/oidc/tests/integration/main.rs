// Every `oidc` integration suite in one binary: a binary per file links the whole dependency graph each time, so
// the test build grows with every suite. Each file stays a module of its own, its test paths prefixed by the module.

mod exchange;
mod id_token;
mod provider;
