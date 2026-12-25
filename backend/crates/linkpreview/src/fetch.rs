//! The reader's HTTP: a client that connects only to addresses its [`Rule`] admits, redirects followed by hand
//! and each checked, and bodies read as they come up to a bound.

use crate::Error;
use crate::rule::Rule;
use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use reqwest::header::{ACCEPT, CONTENT_LENGTH, CONTENT_TYPE, LOCATION};
use std::net::{IpAddr, SocketAddr};
use std::sync::Arc;
use url::{Host, Url};

/// The most redirects one read follows.
pub const MAX_REDIRECTS: usize = 5;
/// What the reader calls itself: the software, never the install.
pub const USER_AGENT: &str = "Mozilla/5.0 (compatible; Titus link preview)";

/// A name the reader may not ask: an address it resolves to is one the rule refuses. Raised by the resolver and
/// found again in the source chain of the client's error.
#[derive(Debug, thiserror::Error)]
#[error("the name resolves to an address that may not be asked")]
struct Refused;

/// The resolver's error, as the client takes it.
type BoxError = Box<dyn std::error::Error + Send + Sync>;

/// The resolver the client connects through: every address a name resolves to must pass the rule, or none is
/// answered, so the client cannot connect to an address the rule did not see.
struct Checking {
    rule: Rule,
}

impl Resolve for Checking {
    fn resolve(&self, name: Name) -> Resolving {
        let rule = self.rule;
        let host = name.as_str().to_owned();
        Box::pin(async move {
            let found = tokio::net::lookup_host((host.as_str(), 0)).await?;
            let found: Vec<SocketAddr> = found.collect();
            if found.is_empty() {
                return Err(Box::new(std::io::Error::other("the name resolves to no address")) as BoxError);
            }
            let refused = found.iter().any(|addr| !(rule.ip)(addr.ip()));
            if refused {
                return Err(Box::new(Refused) as BoxError);
            }
            let addrs: Addrs = Box::new(found.into_iter());
            Ok(addrs)
        })
    }
}

/// The client: no proxy from the environment, no cookies, no referrer, no redirects of its own, the reader's
/// user agent, and the checking resolver.
pub fn client(rule: Rule, connect: std::time::Duration) -> Result<reqwest::Client, reqwest::Error> {
    reqwest::Client::builder()
        .no_proxy()
        .referer(false)
        .redirect(reqwest::redirect::Policy::none())
        .user_agent(USER_AGENT)
        .connect_timeout(connect)
        .dns_resolver(Arc::new(Checking { rule }))
        .build()
}

/// Whether `url` may be asked under `rule`: `http` or `https`, no user or password, a port the rule admits, and a
/// host written as a number admitted as an address (the client resolves no number, so the resolver never sees it).
pub fn check(rule: Rule, url: &Url) -> Result<(), Error> {
    let scheme = matches!(url.scheme(), "http" | "https");
    let credentials = !url.username().is_empty() || url.password().is_some();
    let port = url.port_or_known_default().is_some_and(rule.port);
    let host = match url.host() {
        Some(Host::Ipv4(ip)) => (rule.ip)(IpAddr::V4(ip)),
        Some(Host::Ipv6(ip)) => (rule.ip)(IpAddr::V6(ip)),
        Some(Host::Domain(name)) => !name.is_empty(),
        None => false,
    };
    if scheme && !credentials && port && host { Ok(()) } else { Err(Error::Refused) }
}

/// A body read.
#[derive(Debug)]
pub struct Fetched {
    /// The address that answered it, after the redirects.
    pub url: Url,
    /// Its `Content-Type`, as sent.
    pub content_type: Option<String>,
    /// Its bytes, at most the bound.
    pub bytes: Vec<u8>,
}

/// What to do with a body past the bound.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Past {
    /// Keep its first bytes up to the bound: a page reads up to where it was cut.
    Cut,
    /// Drop it whole: a cut picture is a broken one.
    Drop,
}

/// `url` read with `client` under `rule`: each redirect (at most [`MAX_REDIRECTS`]) checked as the first address
/// was, the body read as it comes up to `bound` bytes, then cut or dropped as `past` says. A refused address is
/// [`Error::Refused`]; anything else that answers no body — no connection, an error status, too many redirects,
/// a body dropped — is [`Error::Unreadable`], whichever address failed.
pub async fn get(
    client: &reqwest::Client,
    rule: Rule,
    url: Url,
    accept: &str,
    bound: usize,
    past: Past,
) -> Result<Fetched, Error> {
    let mut at = url;
    let mut hops = 0usize;
    // Each turn asks one address and either answers or moves to the next; the hop count bounds it.
    while hops <= MAX_REDIRECTS {
        check(rule, &at)?;
        let sent = client.get(at.clone()).header(ACCEPT, accept).send().await;
        let mut response = match sent {
            Ok(response) => response,
            Err(error) => return Err(refused_or_unreadable(&error)),
        };
        let status = response.status();
        let redirect = matches!(status.as_u16(), 301 | 302 | 303 | 307 | 308);
        if redirect {
            let location = response.headers().get(LOCATION).and_then(|value| value.to_str().ok());
            let next = location.and_then(|location| at.join(location).ok());
            let Some(next) = next else {
                return Err(Error::Unreadable);
            };
            at = next;
            hops = hops.saturating_add(1);
            continue;
        }
        if !status.is_success() {
            return Err(Error::Unreadable);
        }
        let header =
            |name| response.headers().get(name).and_then(|value: &reqwest::header::HeaderValue| value.to_str().ok());
        let content_type = header(CONTENT_TYPE).map(str::to_owned);
        let declared = header(CONTENT_LENGTH).and_then(|length| length.parse::<u64>().ok());
        let bound_u64 = u64::try_from(bound).unwrap_or(u64::MAX);
        if past == Past::Drop && declared.is_some_and(|length| length > bound_u64) {
            return Err(Error::Unreadable);
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.or(Err(Error::Unreadable))? {
            let room = bound.saturating_sub(bytes.len());
            if chunk.len() > room {
                if past == Past::Drop {
                    return Err(Error::Unreadable);
                }
                bytes.extend_from_slice(chunk.get(..room).unwrap_or_default());
                break;
            }
            bytes.extend_from_slice(&chunk);
        }
        return Ok(Fetched { url: at, content_type, bytes });
    }
    Err(Error::Unreadable)
}

/// The client's error as the reader answers it: the resolver's refusal found in its sources is
/// [`Error::Refused`], anything else [`Error::Unreadable`].
fn refused_or_unreadable(error: &reqwest::Error) -> Error {
    let mut source: Option<&(dyn std::error::Error + 'static)> = Some(error);
    while let Some(current) = source {
        if current.is::<Refused>() {
            return Error::Refused;
        }
        source = current.source();
    }
    Error::Unreadable
}
