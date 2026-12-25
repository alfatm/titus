//! YouTube and Vimeo: asked through their own oEmbed address, since their pages hold little a reader without
//! scripts can see. The addresses are told as the editor tells them for an embed.

use url::Url;

/// YouTube's oEmbed address, the page's address added as `url`.
pub const YOUTUBE: &str = "https://www.youtube.com/oembed?format=json";
/// Vimeo's oEmbed address, the page's address added as `url`.
pub const VIMEO: &str = "https://vimeo.com/api/oembed.json";

/// A video page an oEmbed address describes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Video {
    /// Which service's oEmbed address to ask.
    pub service: Service,
    /// The video's picture where its address alone names one (a YouTube video's), before oEmbed is asked.
    pub thumb: Option<String>,
}

/// The services asked through oEmbed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Service {
    YouTube,
    Vimeo,
}

/// The video `url` is a page of, if it is one: a YouTube video or list (`youtube.com`, `m.`, `music.`,
/// `youtube-nocookie.com`, `youtu.be`), or a Vimeo video (`vimeo.com/<id>`, under a channel or a group, and
/// `player.vimeo.com/video/<id>`).
pub fn video(url: &Url) -> Option<Video> {
    let host = url.host_str()?.to_ascii_lowercase();
    let host = host.strip_prefix("www.").unwrap_or(&host);
    let path = url.path();
    let youtube = matches!(
        host,
        "youtube.com"
            | "m.youtube.com"
            | "music.youtube.com"
            | "youtube-nocookie.com"
            | "m.youtube-nocookie.com"
            | "music.youtube-nocookie.com"
            | "youtu.be"
    );
    if youtube {
        let query = |name: &str| url.query_pairs().find(|(key, _value)| key == name).map(|(_key, value)| value);
        let id = if host == "youtu.be" {
            path.trim_start_matches('/').split('/').next().map(str::to_owned)
        } else {
            query("v").map(|value| value.into_owned()).or_else(|| {
                let rest = ["/embed/", "/shorts/", "/live/", "/v/"].iter().find_map(|lead| path.strip_prefix(lead))?;
                let id: String = rest.chars().take_while(|c| is_word(*c)).collect();
                (!id.is_empty()).then_some(id)
            })
        };
        let id = id.filter(|id| (6..=20).contains(&id.len()) && id.chars().all(is_word) && id != "videoseries");
        let list = query("list").filter(|list| !list.is_empty() && list.chars().all(is_word));
        if id.is_none() && list.is_none() {
            return None;
        }
        let thumb = id.map(|id| format!("https://i.ytimg.com/vi/{id}/hqdefault.jpg"));
        return Some(Video { service: Service::YouTube, thumb });
    }
    let vimeo = match host {
        "vimeo.com" => vimeo_path(path),
        "player.vimeo.com" => {
            path.strip_prefix("/video/").is_some_and(|rest| rest.starts_with(|c: char| c.is_ascii_digit()))
        }
        _other => false,
    };
    vimeo.then_some(Video { service: Service::Vimeo, thumb: None })
}

/// A Vimeo video's path: `/<id>`, `/<id>/<hash>`, `/channels/<name>/<id>`, `/groups/<name>/videos/<id>`, a
/// trailing slash allowed.
fn vimeo_path(path: &str) -> bool {
    let parts: Vec<&str> = path.trim_start_matches('/').trim_end_matches('/').split('/').collect();
    let rest = match parts.as_slice() {
        ["channels", name, rest @ ..] if is_name(name) => rest,
        ["groups", name, "videos", rest @ ..] if is_name(name) => rest,
        rest => rest,
    };
    let digits = |part: &str| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_digit());
    let hash = |part: &str| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_hexdigit());
    match rest {
        [id] => digits(id),
        [id, secret] => digits(id) && hash(secret),
        _other => false,
    }
}

/// The oEmbed address asking `base` about `page`.
pub fn address(base: &str, page: &Url) -> Option<Url> {
    let mut address = Url::parse(base).ok()?;
    address.query_pairs_mut().append_pair("url", page.as_str());
    Some(address)
}

/// What an oEmbed answer says: its `title`, its `author_name` (shown as the description, as the editor shows it)
/// and its `thumbnail_url`.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Said {
    pub title: Option<String>,
    pub author: Option<String>,
    pub thumb: Option<String>,
}

/// An oEmbed answer's body read; a body that is no JSON object says nothing, and a field of another type is absent.
pub fn read(body: &[u8]) -> Said {
    let value: Option<serde_json::Value> = serde_json::from_slice(body).ok();
    let text = |name: &str| {
        let field = value.as_ref()?.get(name)?.as_str()?;
        (!field.trim().is_empty()).then(|| field.to_owned())
    };
    Said { title: text("title"), author: text("author_name"), thumb: text("thumbnail_url") }
}

/// A character of a YouTube id or list: a letter, a digit, `_` or `-`.
fn is_word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_' || c == '-'
}

/// A Vimeo channel's or group's name: the same characters.
fn is_name(name: &str) -> bool {
    !name.is_empty() && name.chars().all(is_word)
}
