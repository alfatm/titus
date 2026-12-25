//! Which addresses are YouTube's and Vimeo's videos, and what their oEmbed answer says.

use crate::oembed::{Service, Video, address, read, video};
use erris::be;
use erris::prelude::*;
use url::Url;

/// The video an address is, as the editor tells it for an embed.
fn told(address: &str) -> erris::Result<Option<Video>> {
    let url = be::ok!(Url::parse(address), "{address} parses")?;
    Ok(video(&url))
}

/// YouTube's forms and Vimeo's, each beside one that is not a video. Catches a host left out, an id of a bad length
/// taken, and a Vimeo path that is a profile taken for a video.
#[test]
fn youtube_and_vimeo_addresses() -> erris::Result<()> {
    let thumb = Some("https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg".to_owned());
    for page in [
        "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        "https://m.youtube.com/watch?v=dQw4w9WgXcQ&t=10",
        "https://youtu.be/dQw4w9WgXcQ",
        "https://www.youtube.com/shorts/dQw4w9WgXcQ",
        "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=3",
    ] {
        be::eq!(told(page)?, Some(Video { service: Service::YouTube, thumb: thumb.clone() }), "{page}")?;
    }
    be::eq!(
        told("https://www.youtube.com/playlist?list=RDxyz_abc-DEF")?,
        Some(Video { service: Service::YouTube, thumb: None }),
        "a list names no picture"
    )?;
    for page in [
        "https://vimeo.com/76979871",
        "https://vimeo.com/channels/staffpicks/76979871",
        "https://player.vimeo.com/video/76979871",
    ] {
        be::eq!(told(page)?, Some(Video { service: Service::Vimeo, thumb: None }), "{page}")?;
    }
    for page in [
        "https://www.youtube.com/watch?v=abc",
        "https://www.youtube.com/@channel",
        "https://vimeo.com/someone",
        "https://notyoutube.com/watch?v=dQw4w9WgXcQ",
    ] {
        be::eq!(told(page)?, None, "{page} is no video")?;
    }
    Ok(())
}

/// The address asks about the page in its `url`, encoded. Catches the page appended unencoded.
#[test]
fn the_oembed_address_carries_the_page() -> erris::Result<()> {
    let page = be::ok!(Url::parse("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1"))?;
    let asked = be::some!(address(crate::oembed::YOUTUBE, &page))?;
    be::eq!(
        asked.as_str(),
        "https://www.youtube.com/oembed?format=json&url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3DdQw4w9WgXcQ%26t%3D1"
    )?;
    Ok(())
}

/// The answer's title, author and picture; a field of another type, or a body that is no JSON, is absent. Catches
/// a number taken as text and a broken body failing the read.
#[test]
fn what_an_answer_says() -> erris::Result<()> {
    let said = read(br#"{"title":"A song","author_name":"Rick","thumbnail_url":"https://i.ytimg.com/x.jpg"}"#);
    be::eq!(said.title.as_deref(), Some("A song"))?;
    be::eq!(said.author.as_deref(), Some("Rick"))?;
    be::eq!(said.thumb.as_deref(), Some("https://i.ytimg.com/x.jpg"))?;
    let odd = read(br#"{"title":5,"author_name":"  "}"#);
    be::eq!((odd.title, odd.author), (None, None))?;
    be::eq!(read(b"<html>").title, None)?;
    Ok(())
}
