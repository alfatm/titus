//! Reading a web page a member names, for a bookmark (D-042): its title, its description, its picture and its
//! icon. The texts and the pictures' bytes are answered; keeping the pictures is the caller's. No database, no store.
//!
//! Every address asked passes a [`Rule`] first, the one each name resolves to and each redirect included; every
//! read is bounded in time and in bytes, and in how many run at once.

mod fetch;
mod html;
mod oembed;
mod rule;

#[cfg(test)]
mod html_tests;
#[cfg(test)]
mod oembed_tests;
#[cfg(test)]
mod read_tests;
#[cfg(test)]
mod rule_tests;

pub use fetch::USER_AGENT;
use fetch::{Fetched, Past};
use parking_lot::Mutex;
pub use rule::{Rule, is_public, is_web_port};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{OwnedSemaphorePermit, Semaphore};
use tokio::time::{Instant, timeout_at};
use url::Url;

/// The longest title a preview answers, in characters.
pub const TITLE_CHARS: usize = 300;
/// The longest description a preview answers, in characters.
pub const DESCRIPTION_CHARS: usize = 600;

/// Why a page gives no preview. What either says never tells whether an address inside the install's network
/// answered: a refused address is never connected to.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum Error {
    /// The address may not be asked: not `http(s)`, a port other than the rule's, a user or a password in it, or a
    /// number for a host, or a redirect to one, that the rule refuses.
    #[error("the address may not be asked")]
    Refused,
    /// Nothing to read: no answer in time, an error status, too many redirects, not a page, nothing in it, or a name
    /// leading to an address the rule refuses, which reads as a name that does not exist.
    #[error("the page could not be read")]
    Unreadable,
}

/// A picture as it came: the caller decides whether it is one.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Picture {
    /// The bytes, whole.
    pub bytes: Vec<u8>,
    /// The type the site named, without its parameters; a claim, never trusted.
    pub claimed: String,
}

/// What a page shows of itself.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Preview {
    /// One line, at most [`TITLE_CHARS`] characters.
    pub title: Option<String>,
    /// One line, at most [`DESCRIPTION_CHARS`] characters.
    pub description: Option<String>,
    /// The page's picture, at most [`Bounds::picture`] bytes.
    pub thumb: Option<Picture>,
    /// The page's icon, at most [`Bounds::icon`] bytes.
    pub icon: Option<Picture>,
}

/// How far a read goes.
#[derive(Debug, Clone, Copy)]
pub struct Bounds {
    /// To the page's answer, its redirects and its body included.
    pub answer: Duration,
    /// To the end, the wait for a turn and the pictures included.
    pub all: Duration,
    /// The most of a page read; the rest is not.
    pub page: usize,
    /// The largest picture kept; a larger one is dropped.
    pub picture: usize,
    /// The largest icon kept; a larger one is dropped.
    pub icon: usize,
    /// Reads at once in the server.
    pub server: usize,
    /// Reads at once for one member.
    pub member: usize,
}

impl Default for Bounds {
    fn default() -> Self {
        Self {
            answer: Duration::from_secs(5),
            all: Duration::from_secs(10),
            page: 1024 * 1024,
            picture: 3 * 1024 * 1024,
            icon: 256 * 1024,
            server: 8,
            member: 2,
        }
    }
}

/// The reader: one HTTP client under one rule, shared by every member's reads.
pub struct Reader {
    client: reqwest::Client,
    rule: Rule,
    bounds: Bounds,
    /// YouTube's oEmbed address; another in a test.
    youtube: String,
    /// Vimeo's oEmbed address; another in a test.
    vimeo: String,
    /// The server's turns.
    server: Arc<Semaphore>,
    /// Each member's turns, while the member has a read running or waiting.
    members: Mutex<HashMap<uuid::Uuid, Arc<Semaphore>>>,
}

impl Reader {
    /// A reader under `rule` ([`Rule::PUBLIC`] in the install) with the default [`Bounds`].
    pub fn new(rule: Rule) -> Result<Self, reqwest::Error> {
        Self::with_bounds(rule, Bounds::default())
    }

    /// A reader under `rule` and `bounds`.
    pub fn with_bounds(rule: Rule, bounds: Bounds) -> Result<Self, reqwest::Error> {
        Ok(Self {
            client: fetch::client(rule, bounds.answer)?,
            rule,
            bounds,
            youtube: oembed::YOUTUBE.to_owned(),
            vimeo: oembed::VIMEO.to_owned(),
            server: Arc::new(Semaphore::new(bounds.server)),
            members: Mutex::new(HashMap::new()),
        })
    }

    /// The preview of `url`, read for `member`: the member's turn and the server's waited for, the page (or a
    /// video's oEmbed answer) read within [`Bounds::answer`], then the pictures within what is left of
    /// [`Bounds::all`]. A picture that fails is left out and the texts stand; a page with no title, no description
    /// and no picture is [`Error::Unreadable`].
    pub async fn read(&self, member: uuid::Uuid, url: &str) -> Result<Preview, Error> {
        let start = Instant::now();
        let deadline = start.checked_add(self.bounds.all).unwrap_or(start);
        let url = Url::parse(url.trim()).or(Err(Error::Refused))?;
        // A refused address waits for no turn.
        fetch::check(self.rule, &url)?;
        let turn = timeout_at(deadline, self.turn(member)).await;
        let _turn = turn.or(Err(Error::Unreadable))??;
        let now = Instant::now();
        let answer_by = now.checked_add(self.bounds.answer).unwrap_or(now).min(deadline);
        let texts = timeout_at(answer_by, self.texts(&url)).await.or(Err(Error::Unreadable))??;
        let thumb = match texts.thumb {
            Some(at) => timeout_at(deadline, self.picture(at, self.bounds.picture)).await.ok().flatten(),
            None => None,
        };
        let icon = match texts.icon {
            Some(at) => timeout_at(deadline, self.picture(at, self.bounds.icon)).await.ok().flatten(),
            None => None,
        };
        let title = texts.title.map(|title| line(&title, TITLE_CHARS)).filter(|title| !title.is_empty());
        let description = texts.description.map(|text| line(&text, DESCRIPTION_CHARS)).filter(|text| !text.is_empty());
        if title.is_none() && description.is_none() && thumb.is_none() {
            return Err(Error::Unreadable);
        }
        Ok(Preview { title, description, thumb, icon })
    }

    /// The member's turn, then the server's: a member's waiting reads hold no turn of the server.
    async fn turn(&self, member: uuid::Uuid) -> Result<Turn<'_>, Error> {
        let semaphore = {
            let mut members = self.members.lock();
            let entry = members.entry(member).or_insert_with(|| Arc::new(Semaphore::new(self.bounds.member)));
            Arc::clone(entry)
        };
        let seat = Seat { members: &self.members, member, semaphore: Arc::clone(&semaphore) };
        let mine = semaphore.acquire_owned().await.or(Err(Error::Unreadable))?;
        let server = Arc::clone(&self.server).acquire_owned().await.or(Err(Error::Unreadable))?;
        Ok(Turn { _server: server, _member: mine, _seat: seat })
    }

    /// The texts and the pictures' addresses of `url`: a video's from its oEmbed answer, the page read when that
    /// gave no title.
    async fn texts(&self, url: &Url) -> Result<Texts, Error> {
        let mut texts = Texts::default();
        let video = oembed::video(url);
        if let Some(video) = &video {
            texts.thumb = video.thumb.as_deref().and_then(|thumb| web_url(url, thumb));
            texts.icon = url.join("/favicon.ico").ok();
            let base = match video.service {
                oembed::Service::YouTube => &self.youtube,
                oembed::Service::Vimeo => &self.vimeo,
            };
            let said = match oembed::address(base, url) {
                Some(address) => {
                    let asked =
                        fetch::get(&self.client, self.rule, address, "application/json", self.bounds.page, Past::Drop)
                            .await;
                    asked.map(|fetched| oembed::read(&fetched.bytes)).unwrap_or_default()
                }
                None => oembed::Said::default(),
            };
            texts.title = said.title;
            texts.description = said.author;
            if texts.thumb.is_none() {
                texts.thumb = said.thumb.as_deref().and_then(|thumb| web_url(url, thumb));
            }
        }
        if texts.title.is_some() {
            return Ok(texts);
        }
        let accept = "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1";
        let page = fetch::get(&self.client, self.rule, url.clone(), accept, self.bounds.page, Past::Cut).await;
        // A video whose page cannot be read still has the picture its address names; a refusal stands whatever.
        let page = match page {
            Ok(page) => page,
            Err(Error::Unreadable) if video.is_some() => return Ok(texts),
            Err(error) => return Err(error),
        };
        let is_page = page.content_type.as_deref().is_none_or(|kind| {
            let kind = kind.split(';').next().unwrap_or_default().trim();
            kind.eq_ignore_ascii_case("text/html") || kind.eq_ignore_ascii_case("application/xhtml+xml")
        });
        if !is_page {
            return if video.is_some() { Ok(texts) } else { Err(Error::Unreadable) };
        }
        // The tokenizer reads up to a mebibyte: off the runtime, where it cannot hold other work up.
        let Fetched { url: at, content_type, bytes } = page;
        let found = tokio::task::spawn_blocking(move || html::read(&html::decode(&bytes, content_type.as_deref())))
            .await
            .or(Err(Error::Unreadable))?;
        let base = found.base.as_deref().and_then(|base| at.join(base.trim()).ok()).unwrap_or_else(|| at.clone());
        texts.title = found.title;
        if texts.description.is_none() {
            texts.description = found.description;
        }
        if texts.thumb.is_none() {
            texts.thumb = found.image.as_deref().and_then(|image| web_url(&base, image));
        }
        let icon = found.icon.as_deref().and_then(|icon| web_url(&base, icon));
        texts.icon = icon.or_else(|| at.join("/favicon.ico").ok());
        Ok(texts)
    }

    /// The picture at `url`, at most `bound` bytes; `None` for any failure, a refusal included.
    async fn picture(&self, url: Url, bound: usize) -> Option<Picture> {
        let fetched = fetch::get(&self.client, self.rule, url, "image/*", bound, Past::Drop).await.ok()?;
        if fetched.bytes.is_empty() {
            return None;
        }
        let claimed = fetched.content_type.as_deref().unwrap_or_default();
        let claimed = claimed.split(';').next().unwrap_or_default().trim().to_ascii_lowercase();
        Some(Picture { bytes: fetched.bytes, claimed })
    }
}

/// What a page gave before its pictures are read.
#[derive(Debug, Default)]
struct Texts {
    title: Option<String>,
    description: Option<String>,
    thumb: Option<Url>,
    icon: Option<Url>,
}

/// A read's turns, given back when it ends: the server's, then the member's, then the member's seat.
struct Turn<'a> {
    _server: OwnedSemaphorePermit,
    _member: OwnedSemaphorePermit,
    _seat: Seat<'a>,
}

/// A member's place among the readers: the last of a member's reads to leave, run or waiting, takes the member's
/// turns away, so the map holds only members with a read under way.
struct Seat<'a> {
    members: &'a Mutex<HashMap<uuid::Uuid, Arc<Semaphore>>>,
    member: uuid::Uuid,
    semaphore: Arc<Semaphore>,
}

impl Drop for Seat<'_> {
    fn drop(&mut self) {
        let mut members = self.members.lock();
        // The map's handle and this seat's: no other read of the member runs or waits.
        if Arc::strong_count(&self.semaphore) == 2 {
            members.remove(&self.member);
        }
    }
}

/// `address` resolved against `base`, kept only when it is an `http(s)` address.
fn web_url(base: &Url, address: &str) -> Option<Url> {
    let url = base.join(address.trim()).ok()?;
    matches!(url.scheme(), "http" | "https").then_some(url)
}

/// `text` as one line — every run of white space one space, none at either end — cut to `max` characters, without the
/// control characters and the marks that turn the direction of the text around it.
fn line(text: &str, max: usize) -> String {
    let turns = |c: char| matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}');
    let shown = text.replace(|c: char| turns(c) || (c.is_control() && !c.is_whitespace()), "");
    let joined = shown.split_whitespace().collect::<Vec<_>>().join(" ");
    joined.chars().take(max).collect()
}
