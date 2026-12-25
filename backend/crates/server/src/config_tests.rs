//! Unit tests for [`crate::config`]: the required variables and the documented defaults, parsed over fixed
//! variable sets, and the refusals of the meaningless values.

use crate::config::{Config, Error, LogFormat};
use envstruct::EnvVars;
use erris::be;
use erris::prelude::*;

const URL: &str = "postgres://titus:titus_dev_password@127.0.0.1:5433/titus";

/// The sign-in variables every config needs beyond the database, and the three the object store
/// demands: the store has no credential chain, so nothing stands in for them.
const REQUIRED: [(&str, &str); 7] = [
    ("TITUS_DATABASE_URL", URL),
    ("TITUS_PUBLIC_URL", "http://127.0.0.1:5173"),
    ("TITUS_OIDC_ISSUER", "http://127.0.0.1:5556/dex"),
    ("TITUS_OIDC_CLIENT_ID", "titus"),
    ("TITUS_S3_BUCKET", "titus"),
    ("TITUS_S3_ACCESS_KEY", "titus"),
    ("TITUS_S3_SECRET_KEY", "titus_dev_password"),
];

/// The required set with `extra` applied: a repeated name replaces the required value.
fn vars(extra: &[(&str, &str)]) -> EnvVars {
    let mut all: Vec<(&str, &str)> = REQUIRED.to_vec();
    for (name, value) in extra {
        all.retain(|(existing, _)| existing != name);
        all.push((*name, *value));
    }
    EnvVars::from_iter(all)
}

/// The pair the CLI cannot boot without: the database URL. Absent, and blank alike.
#[test]
fn a_config_without_the_database_url_is_refused() -> erris::Result<()> {
    let absent = Config::from_vars(&EnvVars::from([
        ("TITUS_LISTEN", "127.0.0.1:5999"),
        ("TITUS_PUBLIC_URL", "http://h"),
        ("TITUS_OIDC_ISSUER", "http://i"),
        ("TITUS_OIDC_CLIENT_ID", "c"),
        ("TITUS_S3_BUCKET", "titus"),
        ("TITUS_S3_ACCESS_KEY", "titus"),
        ("TITUS_S3_SECRET_KEY", "titus_dev_password"),
    ]));
    let report = be::err!(absent, "no TITUS_DATABASE_URL is no config")?;
    be::contains!(&report.to_string(), "TITUS_DATABASE_URL", "the refusal names the variable")?;

    let blank = Config::from_vars(&vars(&[("TITUS_DATABASE_URL", "  ")]));
    let report = be::err!(blank, "a blank TITUS_DATABASE_URL is no config")?;
    be::contains!(&report.to_string(), "TITUS_DATABASE_URL", "the refusal names the variable")?;
    Ok(())
}

/// Every default of `docs/CONFIGURATION.md`, with nothing set but the required variables.
#[test]
fn the_defaults_are_the_documented_table() -> erris::Result<()> {
    let config = be::ok!(Config::from_vars(&vars(&[])), "the required set is enough")?;
    be::eq!(&config.listen, "127.0.0.1:5300")?;
    be::eq!(config.database.max_connections, 10)?;
    be::eq!(&config.migrations_dir, &std::path::PathBuf::from("migrations"))?;
    be::eq!(config.log_format, LogFormat::Text)?;
    be::eq!(&config.database.url, URL)?;
    be::eq!(&config.public_url, "http://127.0.0.1:5173")?;
    be::eq!(&config.oidc.issuer, "http://127.0.0.1:5556/dex")?;
    be::eq!(&config.oidc.client_id, "titus")?;
    be::none!(&config.oidc.client_secret, "no secret is no secret")?;
    be::none!(&config.oidc.token_endpoint_auth_method, "absent means the discovery decides")?;
    be::eq!(config.session_hours, 336, "the documented default is 14 days")?;
    be::none!(&config.s3.endpoint, "absent means AWS's own endpoint for the region")?;
    be::eq!(&config.s3.region, "us-east-1", "the default signing region is the one every server accepts")?;
    be::eq!(&config.s3.bucket, "titus")?;
    be::eq!(&config.s3.access_key_id, "titus")?;
    be::sure!(config.s3.force_path_style, "self-hosted servers need path style, so it is the default")?;
    be::eq!(config.seal_interval, std::time::Duration::from_secs(60), "the documented seal interval is a minute")?;
    Ok(())
}

/// A set variable keeps its value over the default, and `json` is the other log format.
#[test]
fn set_variables_win_over_the_defaults() -> erris::Result<()> {
    let config = be::ok!(
        Config::from_vars(&vars(&[
            ("TITUS_LISTEN", "127.0.0.1:6000"),
            ("TITUS_DATABASE_MAX_CONNECTIONS", "4"),
            ("TITUS_MIGRATIONS_DIR", "sql/migrations"),
            ("TITUS_LOG_FORMAT", "json"),
            ("TITUS_OIDC_CLIENT_SECRET", "s3cret"),
            ("TITUS_OIDC_TOKEN_ENDPOINT_AUTH_METHOD", "client_secret_post"),
            ("TITUS_SESSION_HOURS", "12"),
        ])),
        "the full table parses"
    )?;
    be::eq!(&config.listen, "127.0.0.1:6000")?;
    be::eq!(config.database.max_connections, 4)?;
    be::eq!(&config.migrations_dir, &std::path::PathBuf::from("sql/migrations"))?;
    be::eq!(config.log_format, LogFormat::Json)?;
    let secret = be::some!(&config.oidc.client_secret, "the secret is kept")?;
    be::eq!(secret, "s3cret")?;
    be::eq!(config.oidc.token_endpoint_auth_method, Some(oidc::ClientAuth::Post))?;
    be::eq!(config.session_hours, 12)?;
    Ok(())
}

/// The log format is two values, not any word.
#[test]
fn a_log_format_outside_text_and_json_is_refused() -> erris::Result<()> {
    let refused = Config::from_vars(&vars(&[("TITUS_LOG_FORMAT", "yaml")]));
    let _refusal = be::err!(refused, "`yaml` is no log format")?;
    Ok(())
}

/// The three new required variables refuse absence and blank alike, each by name. Mutation: a required OIDC
/// variable that reads blanks as a value — a sign-in would be configured with an empty issuer.
#[test]
fn the_sign_in_variables_are_required() -> erris::Result<()> {
    for (name, blank) in [("TITUS_PUBLIC_URL", ""), ("TITUS_OIDC_ISSUER", " "), ("TITUS_OIDC_CLIENT_ID", "")] {
        let entries: Vec<(&str, &str)> = REQUIRED.iter().filter(|(key, _)| *key != name).copied().collect();
        // The loop asks twice per name: absent (the row dropped) and blank (the row set to blanks).
        let report = be::err!(Config::from_vars(&entries.into_iter().collect()), "{name} absent is no config")?;
        be::contains!(&report.to_string(), name, "the refusal names the variable")?;
        let report = be::err!(Config::from_vars(&vars(&[(name, blank)])), "{name} blank is no config")?;
        be::contains!(&report.to_string(), name, "the refusal names the variable")?;
    }
    Ok(())
}

/// `TITUS_PUBLIC_URL` trims blanks and a trailing slash; it refuses a path, a query, a fragment, a missing
/// scheme, an empty host, and anything a browser would write differently in its `Origin` (a default port, a
/// Unicode host, a trailing dot). Mutation: accepting `https://host/path` — the cookie scope and the redirect
/// would silently keep the path; accepting `https://host:443` — every browser's sign-out is refused.
#[test]
fn the_public_url_is_trimmed_to_its_origin() -> erris::Result<()> {
    for (raw, want) in
        [("http://127.0.0.1:5173", "http://127.0.0.1:5173"), ("  https://titus.example/  ", "https://titus.example")]
    {
        let config = be::ok!(Config::from_vars(&vars(&[("TITUS_PUBLIC_URL", raw)])), "{raw} parses")?;
        be::eq!(&config.public_url, want)?;
    }
    for bad in [
        "titus.example.com",
        "https://titus.example.com/path",
        "ftp://host",
        "https://",
        "https://host?q=1",
        "https://h/#f",
        "https://two word",
        "https://titus.example:443",
        "http://titus.example:80",
        "https://тайтус.example",
        "https://titus.example.",
    ] {
        let report = be::err!(Config::from_vars(&vars(&[("TITUS_PUBLIC_URL", bad)])), "{bad} is no origin")?;
        be::sure!(
            report.unwrap_ref::<Error>().is_some_and(|err| matches!(err, Error::BadPublicUrl { .. })),
            "the refusal is the typed public-URL one, got {report:?}"
        )?;
    }
    Ok(())
}

/// The callback address is derived from the public origin: whatever the server binds, the browser returns to
/// the public name. Mutation: building the redirect off `TITUS_LISTEN`.
#[test]
fn the_redirect_url_hangs_off_the_public_origin() -> erris::Result<()> {
    let config = be::ok!(
        Config::from_vars(&vars(&[("TITUS_PUBLIC_URL", "https://titus.example"), ("TITUS_LISTEN", "0.0.0.0:8080")])),
        "an install behind any listener still names its public callback"
    )?;
    be::eq!(&config.oidc.redirect_url, "https://titus.example/v1/auth/callback")?;
    Ok(())
}

/// A blank client secret means a public client; a method outside the two is refused. Mutation: blank read as
/// the empty secret — the provider client would then send Basic auth with empty credentials.
#[test]
fn a_blank_client_secret_is_no_secret_and_the_method_has_two_values() -> erris::Result<()> {
    let config = be::ok!(Config::from_vars(&vars(&[("TITUS_OIDC_CLIENT_SECRET", "  ")])), "blank secret is none")?;
    be::none!(&config.oidc.client_secret)?;

    for method in ["client_secret_basic", "client_secret_basic ", "client_secret_post"] {
        let config = be::ok!(
            Config::from_vars(&vars(&[("TITUS_OIDC_TOKEN_ENDPOINT_AUTH_METHOD", method)])),
            "`{method}` names a method"
        )?;
        be::some!(config.oidc.token_endpoint_auth_method, "and the parse keeps it")?;
    }
    let refused = Config::from_vars(&vars(&[("TITUS_OIDC_TOKEN_ENDPOINT_AUTH_METHOD", "private_key_jwt")]));
    let report = be::err!(refused, "`private_key_jwt` is no method here")?;
    be::contains!(&report.to_string(), "TITUS_OIDC_TOKEN_ENDPOINT_AUTH_METHOD", "the refusal names the variable")?;
    Ok(())
}

/// The session lifetime is a whole number of hours inside the documented span. Mutation: dropping the range
/// check — `0` would mint sessions already expired, a huge value sessions that outlive every rotation.
#[test]
fn session_hours_are_one_to_a_year() -> erris::Result<()> {
    for good in ["1", "336", "8760"] {
        let config = be::ok!(Config::from_vars(&vars(&[("TITUS_SESSION_HOURS", good)])), "{good} is in span")?;
        be::eq!(&config.session_hours.to_string(), good)?;
    }
    for bad in ["0", "8761", "twenty"] {
        let _refusal = be::err!(Config::from_vars(&vars(&[("TITUS_SESSION_HOURS", bad)])), "{bad} is out of span")?;
    }
    Ok(())
}

/// The `Debug` of a `Config` never prints the client secret — the OIDC part rides `OidcConfig`'s own
/// hand-written `Debug` for exactly this. Mutation: a derived `Debug` on `OidcConfig`.
#[test]
fn the_debug_of_a_config_never_shows_the_client_secret() -> erris::Result<()> {
    let secret = "p@ss w0rd+/=";
    let config = be::ok!(Config::from_vars(&vars(&[("TITUS_OIDC_CLIENT_SECRET", secret)])), "the secret parses")?;
    let shown = format!("{config:?}");
    be::sure!(!shown.contains(secret), "the Debug leaked the client secret: {shown}")?;
    be::contains!(&shown, "<redacted>", "and the slot is visibly redacted")?;
    Ok(())
}

/// The store has no credential chain, so the bucket and both keys stand or fall by the environment:
/// each refuses absence and blank alike, by name. Mutation: a required S3 variable read as a value
/// when blank — the store would be configured with an empty key and every seal would fail at the
/// first put, not at boot.
#[test]
fn the_s3_variables_are_required() -> erris::Result<()> {
    for (name, blank) in [("TITUS_S3_BUCKET", ""), ("TITUS_S3_ACCESS_KEY", ""), ("TITUS_S3_SECRET_KEY", "  ")] {
        let entries: Vec<(&str, &str)> = REQUIRED.iter().filter(|(key, _)| *key != name).copied().collect();
        // The loop asks twice per name: absent (the row dropped) and blank (the row set to blanks).
        let report = be::err!(Config::from_vars(&entries.into_iter().collect()), "{name} absent is no config")?;
        be::contains!(&report.to_string(), name, "the refusal names the variable")?;
        let report = be::err!(Config::from_vars(&vars(&[(name, blank)])), "{name} blank is no config")?;
        be::contains!(&report.to_string(), name, "the refusal names the variable")?;
    }
    Ok(())
}

/// A blank endpoint is refused: unset is the only way to say AWS. A set endpoint rides into the
/// store config as written. Mutation: reading a blank endpoint as "no endpoint" — an operator who
/// typo'd the value would silently send sealed edits to AWS.
#[test]
fn a_blank_s3_endpoint_is_refused_and_an_unset_one_means_aws() -> erris::Result<()> {
    for blank in ["", "   "] {
        let report = be::err!(Config::from_vars(&vars(&[("TITUS_S3_ENDPOINT", blank)])), "{blank:?} is no endpoint")?;
        be::contains!(&report.to_string(), "TITUS_S3_ENDPOINT", "the refusal names the variable")?;
        // A blank region would sign every request with nothing, and the first seal, not the boot, would fail.
        let report = be::err!(Config::from_vars(&vars(&[("TITUS_S3_REGION", blank)])), "{blank:?} is no region")?;
        be::contains!(&report.to_string(), "TITUS_S3_REGION", "the refusal names the variable")?;
    }
    let config = be::ok!(
        Config::from_vars(&vars(&[("TITUS_S3_ENDPOINT", "http://127.0.0.1:9005"), ("TITUS_S3_REGION", "eu-west-1")])),
        "a named server and region parse"
    )?;
    let endpoint = be::some!(&config.s3.endpoint, "the endpoint is kept")?;
    be::eq!(endpoint, "http://127.0.0.1:9005")?;
    be::eq!(&config.s3.region, "eu-west-1")?;
    Ok(())
}

/// Path style is two words, not any word. Mutation: `other => true` — a misspelled value would
/// silently address a server by virtual-host names it cannot answer.
#[test]
fn s3_path_style_is_two_words() -> erris::Result<()> {
    for (raw, want) in [("true", true), ("false", false)] {
        let config = be::ok!(Config::from_vars(&vars(&[("TITUS_S3_PATH_STYLE", raw)])), "`{raw}` names a mode")?;
        be::eq!(&config.s3.force_path_style, &want)?;
    }
    for bad in ["yes", "TRUE", "1", ""] {
        let report = be::err!(Config::from_vars(&vars(&[("TITUS_S3_PATH_STYLE", bad)])), "{bad:?} is no mode")?;
        be::contains!(&report.to_string(), "TITUS_S3_PATH_STYLE", "the refusal names the variable")?;
    }
    Ok(())
}

/// The seal interval is a whole number of seconds inside the documented span. Mutation: dropping
/// the range check — `0` would spin the scheduler against the pool, `600` hours between sweeps would
/// let the `edits` table grow unsealed.
#[test]
fn seal_interval_is_one_second_to_an_hour() -> erris::Result<()> {
    for (good, secs) in [("1", 1u64), ("60", 60), ("3600", 3600)] {
        let config = be::ok!(Config::from_vars(&vars(&[("TITUS_SEAL_INTERVAL_SECONDS", good)])), "{good} is in span")?;
        be::eq!(config.seal_interval, std::time::Duration::from_secs(secs))?;
    }
    for bad in ["0", "3601", "soon"] {
        let report =
            be::err!(Config::from_vars(&vars(&[("TITUS_SEAL_INTERVAL_SECONDS", bad)])), "{bad} is out of span")?;
        be::contains!(&report.to_string(), "TITUS_SEAL_INTERVAL_SECONDS", "the refusal names the variable")?;
    }
    Ok(())
}

/// The `Debug` of a `Config` never prints the S3 secret — `S3Config`'s hand-written `Debug` redacts
/// it, exactly as `OidcConfig`'s redacts the client secret. Mutation: a derived `Debug` on `S3Config`.
#[test]
fn the_debug_of_a_config_never_shows_the_s3_secret() -> erris::Result<()> {
    let secret = "s3cr3t p@ssw0rd/+=";
    let config = be::ok!(Config::from_vars(&vars(&[("TITUS_S3_SECRET_KEY", secret)])), "the secret parses")?;
    let shown = format!("{config:?}");
    be::sure!(!shown.contains(secret), "the Debug leaked the S3 secret: {shown}")?;
    be::contains!(&shown, "<redacted>", "and the slot is visibly redacted")?;
    Ok(())
}

/// Link previews are on unless turned off, and the switch is two words. Mutation: the default `false` (bookmarks
/// would read nothing on an install that never chose so), or `other => true` (a misspelled `flase` would leave the
/// server asking addresses the operator meant to stop).
#[test]
fn link_previews_are_on_unless_turned_off() -> erris::Result<()> {
    let config = be::ok!(Config::from_vars(&vars(&[])), "the required set is enough")?;
    be::sure!(config.link_previews, "on by default")?;
    let config = be::ok!(Config::from_vars(&vars(&[("TITUS_LINK_PREVIEWS", "false")])), "`false` turns them off")?;
    be::sure!(!config.link_previews, "off when told")?;
    for bad in ["no", "FALSE", "0", ""] {
        let report = be::err!(Config::from_vars(&vars(&[("TITUS_LINK_PREVIEWS", bad)])), "{bad:?} is no switch")?;
        be::contains!(&report.to_string(), "TITUS_LINK_PREVIEWS", "the refusal names the variable")?;
    }
    Ok(())
}

/// The upload bound is a whole number of mebibytes inside the documented span, and its bytes are mebibytes:
/// unset reads 50 of them, the span's top reads a gibibyte, and a value outside the span is refused by name.
///
/// Mutation this catches: × 1000 × 1000 instead (a kilobyte-short bound that still accepts every test value
/// but answers a different byte count); the range off by one at either end (`0` would take no upload at all,
/// `1025` a gigabyte the docs never promised).
#[test]
fn upload_max_is_1_to_1024_mebibytes() -> erris::Result<()> {
    let config = be::ok!(Config::from_vars(&vars(&[])), "the required set is enough")?;
    be::eq!(config.upload_max_bytes, 52_428_800, "the documented default is 50 mebibytes")?;

    let config = be::ok!(Config::from_vars(&vars(&[("TITUS_UPLOAD_MAX_MB", "1024")])), "the span's top parses")?;
    be::eq!(config.upload_max_bytes, 1_073_741_824, "1024 mebibytes are a gibibyte")?;

    let config = be::ok!(Config::from_vars(&vars(&[("TITUS_UPLOAD_MAX_MB", "1")])), "the span's bottom parses")?;
    be::eq!(config.upload_max_bytes, 1_048_576, "1 mebibyte")?;

    for bad in ["0", "1025"] {
        let report = be::err!(Config::from_vars(&vars(&[("TITUS_UPLOAD_MAX_MB", bad)])), "{bad} is out of span")?;
        be::contains!(&report.to_string(), "TITUS_UPLOAD_MAX_MB", "the refusal names the variable")?;
    }
    Ok(())
}
