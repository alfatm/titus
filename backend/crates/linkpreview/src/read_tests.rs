//! Reads against a server each test starts itself on `127.0.0.1`, under a rule that admits it, beside the
//! install's rule refusing it: the texts and the pictures, the redirects and their checks, the bounds, and the turns.

use crate::{Bounds, Error, Picture, Reader, Rule, USER_AGENT};
use axum::Router;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use erris::be;
use erris::prelude::*;
use parking_lot::Mutex;
use std::net::{IpAddr, Ipv4Addr};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;
use uuid::Uuid;

/// A test's own server: `127.0.0.1` only, on any port.
const LOOPBACK: Rule = Rule { ip: is_test_host, port: any_port };

fn is_test_host(ip: IpAddr) -> bool {
    ip == IpAddr::V4(Ipv4Addr::LOCALHOST)
}

fn any_port(_port: u16) -> bool {
    true
}

/// A PNG's signature and a little more: enough for a picture's bytes.
const PNG: &[u8] = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR";

/// What the server saw: each request's path and headers, and how many ran at once.
#[derive(Default)]
struct Seen {
    requests: Mutex<Vec<(String, HeaderMap)>>,
    live: AtomicUsize,
    most: AtomicUsize,
}

/// Bounds small enough for a test to pass them quickly.
fn quick() -> Bounds {
    Bounds {
        answer: Duration::from_millis(800),
        all: Duration::from_millis(1600),
        page: 4096,
        picture: 1024,
        icon: 64,
        server: 8,
        member: 2,
    }
}

/// The server: its pages, its pictures, its redirects. Answers its address, without a trailing slash.
async fn serve(seen: Arc<Seen>) -> erris::Result<String> {
    let app = Router::new()
        .route("/", get(page))
        .route("/page/{name}", get(named_page))
        .route("/to/{hops}", get(redirect_chain))
        .route("/away/{target}", get(away))
        .route("/img/{name}", get(picture))
        .route("/favicon.ico", get(favicon))
        .route("/slow", get(slow_page))
        .route("/oembed", get(oembed))
        .with_state(Arc::clone(&seen));
    let listener = be::ok!(tokio::net::TcpListener::bind("127.0.0.1:0").await)?;
    let at = be::ok!(listener.local_addr())?;
    tokio::spawn(async move { axum::serve(listener, app).await });
    Ok(format!("http://{at}"))
}

/// Notes the request.
fn note(seen: &Seen, path: &str, headers: &HeaderMap) {
    seen.requests.lock().push((path.to_owned(), headers.clone()));
}

/// An HTML answer.
fn html(body: String) -> Response {
    ([(header::CONTENT_TYPE, "text/html; charset=utf-8")], body).into_response()
}

/// `/`: a page with every field, its picture under `<base>`, a redirect setting a cookie before it.
async fn page(State(seen): State<Arc<Seen>>, headers: HeaderMap) -> Response {
    note(&seen, "/", &headers);
    let body = r#"<html><head>
        <base href="/img/">
        <title>Ignored title</title>
        <meta property="og:title" content="  The   page
            title ">
        <meta property="og:description" content="Its words">
        <meta property="og:image" content="thumb">
        <link rel="icon" href="/img/icon">
        </head><body>Body</body></html>"#;
    html(body.to_owned())
}

/// `/page/<name>`: pages for one case each.
async fn named_page(State(seen): State<Arc<Seen>>, Path(name): Path<String>, headers: HeaderMap) -> Response {
    note(&seen, &format!("/page/{name}"), &headers);
    match name.as_str() {
        // Its title after the page bound.
        "long" => html(format!("<html><head>{}<title>Late</title></head></html>", " ".repeat(8192))),
        // Its picture past the picture bound, its icon past the icon bound; the texts stand.
        "big" => {
            html(
                concat!(
                    r#"<meta property="og:title" content="Big"><meta property="og:image" content="/img/big">"#,
                    r#"<link rel=icon href="/img/big">"#
                )
                .to_owned(),
            )
        }
        // Its picture never answers in time.
        "late-picture" => {
            html(
                r#"<meta property="og:title" content="Late"><meta property="og:image" content="/img/late">"#.to_owned(),
            )
        }
        // No icon link: `/favicon.ico` is asked.
        "no-icon" => html("<title>No icon</title>".to_owned()),
        // A cookie on the way, asked again with or without it.
        "cookie" => {
            let mut response = (StatusCode::FOUND, [(header::LOCATION, "/page/plain")]).into_response();
            response.headers_mut().insert(header::SET_COOKIE, header::HeaderValue::from_static("track=1; Path=/"));
            response
        }
        "plain" => html("<title>Plain</title>".to_owned()),
        "empty" => html("<html><body>Nothing here</body></html>".to_owned()),
        "pdf" => ([(header::CONTENT_TYPE, "application/pdf")], "%PDF-1.4").into_response(),
        "1251" => {
            // "Привет" in Windows-1251.
            let body = [b"<title>".as_slice(), &[0xCF, 0xF0, 0xE8, 0xE2, 0xE5, 0xF2], b"</title>"].concat();
            ([(header::CONTENT_TYPE, "text/html; charset=windows-1251")], body).into_response()
        }
        _other => StatusCode::NOT_FOUND.into_response(),
    }
}

/// `/to/<n>`: `n` redirects, then a page whose picture is relative to the last address.
async fn redirect_chain(State(seen): State<Arc<Seen>>, Path(hops): Path<u32>, headers: HeaderMap) -> Response {
    note(&seen, &format!("/to/{hops}"), &headers);
    match hops.checked_sub(1) {
        Some(next) => (StatusCode::MOVED_PERMANENTLY, [(header::LOCATION, format!("/to/{next}"))]).into_response(),
        None => {
            html(
                r#"<meta property="og:title" content="Arrived"><meta property="og:image" content="../img/thumb">"#
                    .to_owned(),
            )
        }
    }
}

/// `/away/<target>`: a redirect to an address the rule refuses.
async fn away(Path(target): Path<String>) -> Response {
    let location = match target.as_str() {
        "other-loopback" => "http://127.0.0.2/",
        "ftp" => "ftp://127.0.0.1/",
        "user" => "http://user:secret@127.0.0.1/",
        _other => "http://10.0.0.1/",
    };
    (StatusCode::FOUND, [(header::LOCATION, location)]).into_response()
}

/// `/img/<name>`: pictures.
async fn picture(State(seen): State<Arc<Seen>>, Path(name): Path<String>, headers: HeaderMap) -> Response {
    note(&seen, &format!("/img/{name}"), &headers);
    match name.as_str() {
        "thumb" => ([(header::CONTENT_TYPE, "image/png; charset=binary")], PNG).into_response(),
        "icon" => ([(header::CONTENT_TYPE, "image/x-icon")], &b"\0\0\x01\0icon"[..]).into_response(),
        "big" => ([(header::CONTENT_TYPE, "image/png")], vec![0u8; 2048]).into_response(),
        "late" => {
            tokio::time::sleep(Duration::from_secs(5)).await;
            ([(header::CONTENT_TYPE, "image/png")], PNG).into_response()
        }
        _other => StatusCode::NOT_FOUND.into_response(),
    }
}

/// `/favicon.ico`: a small icon.
async fn favicon(State(seen): State<Arc<Seen>>, headers: HeaderMap) -> Response {
    note(&seen, "/favicon.ico", &headers);
    ([(header::CONTENT_TYPE, "image/vnd.microsoft.icon")], &b"\0\0\x01\0fav"[..]).into_response()
}

/// `/slow`: a page answered after a while, counting how many are answered at once.
async fn slow_page(State(seen): State<Arc<Seen>>) -> Response {
    let live = seen.live.fetch_add(1, Ordering::SeqCst).saturating_add(1);
    seen.most.fetch_max(live, Ordering::SeqCst);
    tokio::time::sleep(Duration::from_millis(300)).await;
    seen.live.fetch_sub(1, Ordering::SeqCst);
    html("<title>Slow</title>".to_owned())
}

/// `/oembed`: an oEmbed answer, its picture on this server.
async fn oembed(State(seen): State<Arc<Seen>>, headers: HeaderMap, uri: axum::http::Uri) -> Response {
    note(&seen, &format!("/oembed?{}", uri.query().unwrap_or_default()), &headers);
    let host = headers.get(header::HOST).and_then(|host| host.to_str().ok()).unwrap_or_default();
    let body = format!(r#"{{"title":"A video","author_name":"Its author","thumbnail_url":"http://{host}/img/thumb"}}"#);
    ([(header::CONTENT_TYPE, "application/json")], body).into_response()
}

/// A reader under the loopback rule with quick bounds, and the server it reads.
async fn setup() -> erris::Result<(Reader, String, Arc<Seen>)> {
    let seen = Arc::new(Seen::default());
    let base = serve(Arc::clone(&seen)).await?;
    let reader = be::ok!(Reader::with_bounds(LOOPBACK, quick()))?;
    Ok((reader, base, seen))
}

/// The page's title and description as one line, its picture resolved against `<base>`, its icon, and the
/// pictures' claimed types without parameters. Catches `og:title` not preferred, the white space kept, `<base>`
/// ignored (the picture asked at `/thumb`), and the claim's parameters kept.
#[tokio::test]
async fn a_page_gives_its_texts_and_pictures() -> erris::Result<()> {
    let (reader, base, _seen) = setup().await?;
    let preview = be::ok!(reader.read(Uuid::new_v4(), &format!("{base}/")).await)?;
    be::eq!(preview.title.as_deref(), Some("The page title"))?;
    be::eq!(preview.description.as_deref(), Some("Its words"))?;
    be::eq!(preview.thumb, Some(Picture { bytes: PNG.to_vec(), claimed: "image/png".to_owned() }))?;
    be::eq!(preview.icon, Some(Picture { bytes: b"\0\0\x01\0icon".to_vec(), claimed: "image/x-icon".to_owned() }))?;
    Ok(())
}

/// Every request names the reader's user agent and carries no referrer, no credentials, and no cookie a redirect
/// set. Catches the referrer left on (the picture's request naming the page), a cookie store turned on, and
/// another user agent.
#[tokio::test]
async fn nothing_of_the_install_or_the_member_is_sent() -> erris::Result<()> {
    let (reader, base, seen) = setup().await?;
    be::ok!(reader.read(Uuid::new_v4(), &format!("{base}/page/cookie")).await)?;
    be::ok!(reader.read(Uuid::new_v4(), &format!("{base}/")).await)?;
    let requests = seen.requests.lock().clone();
    be::sure!(requests.len() >= 4, "the redirect, its page and the pictures were asked: {requests:?}")?;
    for (path, headers) in &requests {
        be::eq!(headers.get(header::USER_AGENT).and_then(|agent| agent.to_str().ok()), Some(USER_AGENT), "{path}")?;
        for name in [header::REFERER, header::COOKIE, header::AUTHORIZATION, header::PROXY_AUTHORIZATION] {
            be::sure!(headers.get(&name).is_none(), "{path} carried {name}")?;
        }
    }
    Ok(())
}

/// Five redirects are followed, a sixth is not; an address in the last page resolves against the last address.
/// Catches the bound off by one either way, and the picture resolved against the first address.
#[tokio::test]
async fn five_redirects_are_followed_and_no_more() -> erris::Result<()> {
    let (reader, base, _seen) = setup().await?;
    let preview = be::ok!(reader.read(Uuid::new_v4(), &format!("{base}/to/5")).await)?;
    be::eq!(preview.title.as_deref(), Some("Arrived"))?;
    be::eq!(preview.thumb.map(|thumb| thumb.bytes), Some(PNG.to_vec()), "`../img/thumb` from `/to/0`")?;
    be::eq!(reader.read(Uuid::new_v4(), &format!("{base}/to/6")).await.err(), Some(Error::Unreadable))?;
    Ok(())
}

/// A redirect is checked as the first address was: to another loopback address the rule refuses, to `ftp`, to an
/// address with a user in it, to a private address. Catches redirects followed unchecked (the client's own policy,
/// or a check of the first address only).
#[tokio::test]
async fn a_redirect_is_checked_as_the_first_address() -> erris::Result<()> {
    let (reader, base, _seen) = setup().await?;
    for target in ["other-loopback", "ftp", "user", "private"] {
        be::eq!(
            reader.read(Uuid::new_v4(), &format!("{base}/away/{target}")).await.err(),
            Some(Error::Refused),
            "{target}"
        )?;
    }
    Ok(())
}

/// A page's picture and icon at an address the rule refuses are never asked, and the texts stand. The server they name
/// listens and would answer. Catches the check left out of the pictures' reads.
#[tokio::test]
async fn a_picture_at_a_refused_address_is_never_asked() -> erris::Result<()> {
    let inside = Arc::new(Seen::default());
    let app = Router::new().route("/img/{name}", get(picture)).with_state(Arc::clone(&inside));
    let listener = be::ok!(tokio::net::TcpListener::bind("127.0.0.2:0").await)?;
    let at = be::ok!(listener.local_addr())?;
    tokio::spawn(async move { axum::serve(listener, app).await });
    let head = format!(
        r#"<title>Outside</title><meta property="og:image" content="http://{at}/img/thumb">
        <link rel=icon href="http://{at}/img/icon">"#
    );
    let app = Router::new().route("/", get(move || async move { html(head) }));
    let listener = be::ok!(tokio::net::TcpListener::bind("127.0.0.1:0").await)?;
    let outside = be::ok!(listener.local_addr())?;
    tokio::spawn(async move { axum::serve(listener, app).await });
    let reader = be::ok!(Reader::with_bounds(LOOPBACK, quick()))?;
    let preview = be::ok!(reader.read(Uuid::new_v4(), &format!("http://{outside}/")).await)?;
    be::eq!(preview.title.as_deref(), Some("Outside"))?;
    be::none!(preview.thumb)?;
    be::none!(preview.icon)?;
    be::empty!(inside.requests.lock(), "the inside was asked")?;
    Ok(())
}

/// Control characters and the marks that turn the direction of text are left out of a title; the letters of a
/// right-to-left one stay. Catches either let through to the card.
#[test]
fn a_title_holds_no_control_characters() -> erris::Result<()> {
    be::eq!(crate::line("a\u{202e}b\u{2066}\u{0}c \n d", 10), "abc d")?;
    be::eq!(crate::line("\u{5e9}\u{5dc}", 10), "\u{5e9}\u{5dc}")?;
    Ok(())
}

/// Under the install's rule, the address alone is refused before anything is asked: a loopback number, the same
/// written as one decimal number, an IPv6 loopback, a scheme other than `http(s)`, a user and password, another port,
/// no address at all. Under a rule refusing every address, a name its server answers at reads as unreadable and is
/// never connected to; admitting loopback reads it. Catches the number written as a host left unchecked (the client
/// resolves no number), a name's refusal told apart from a name that does not exist, and a port or a user let through.
#[tokio::test]
async fn the_address_itself_is_checked() -> erris::Result<()> {
    let reader = be::ok!(Reader::with_bounds(Rule::PUBLIC, quick()))?;
    for url in [
        "http://127.0.0.1/",
        "http://2130706433/",
        "http://[::1]/",
        "http://[::ffff:127.0.0.1]/",
        "ftp://example.com/",
        "http://user:pw@example.com/",
        "https://example.com:8443/",
        "file:///etc/passwd",
        "not an address",
    ] {
        be::eq!(reader.read(Uuid::new_v4(), url).await.err(), Some(Error::Refused), "{url}")?;
    }
    let seen = Arc::new(Seen::default());
    let base = serve(Arc::clone(&seen)).await?;
    let port = be::some!(base.rsplit(':').next())?;
    let nothing = Rule { ip: |_ip| false, port: any_port };
    let refusing = be::ok!(Reader::with_bounds(nothing, quick()))?;
    let by_name = format!("http://localhost:{port}/page/plain");
    be::eq!(refusing.read(Uuid::new_v4(), &by_name).await.err(), Some(Error::Unreadable), "the resolver refuses")?;
    be::empty!(seen.requests.lock(), "and nothing was asked")?;
    be::eq!(reader.read(Uuid::new_v4(), "http://localhost/").await.err(), Some(Error::Unreadable), "a name inside")?;
    let loopback = Rule { ip: |ip| ip.is_loopback(), port: any_port };
    let admitting = be::ok!(Reader::with_bounds(loopback, quick()))?;
    let preview = be::ok!(admitting.read(Uuid::new_v4(), &by_name).await, "the resolver admits")?;
    be::eq!(preview.title.as_deref(), Some("Plain"))?;
    let web_only = Rule { ip: is_test_host, port: crate::is_web_port };
    let ported = be::ok!(Reader::with_bounds(web_only, quick()))?;
    be::eq!(ported.read(Uuid::new_v4(), &format!("{base}/page/plain")).await.err(), Some(Error::Refused), "the port")?;
    Ok(())
}

/// The page is read to its bound and no further; a picture or an icon past its bound is dropped and the texts
/// stand; a picture that does not answer in time is left out. Catches the page read whole, a cut picture kept,
/// and a late picture failing the whole preview.
#[tokio::test]
async fn bounds_cut_the_page_and_drop_the_pictures() -> erris::Result<()> {
    let (reader, base, _seen) = setup().await?;
    be::eq!(reader.read(Uuid::new_v4(), &format!("{base}/page/long")).await.err(), Some(Error::Unreadable))?;
    let big = be::ok!(reader.read(Uuid::new_v4(), &format!("{base}/page/big")).await)?;
    be::eq!((big.title.as_deref(), big.thumb, big.icon), (Some("Big"), None, None))?;
    let started = tokio::time::Instant::now();
    let late = be::ok!(reader.read(Uuid::new_v4(), &format!("{base}/page/late-picture")).await)?;
    be::eq!((late.title.as_deref(), late.thumb), (Some("Late"), None))?;
    be::sure!(started.elapsed() < Duration::from_millis(2500), "the read ended at its bound: {:?}", started.elapsed())?;
    Ok(())
}

/// A page that answers too late is unreadable, at the answer bound. Catches the answer bound missing (the read
/// waiting for the page as long as it takes).
#[tokio::test]
async fn a_late_answer_is_unreadable() -> erris::Result<()> {
    let seen = Arc::new(Seen::default());
    let base = serve(Arc::clone(&seen)).await?;
    let bounds = Bounds { answer: Duration::from_millis(100), ..quick() };
    let reader = be::ok!(Reader::with_bounds(LOOPBACK, bounds))?;
    let started = tokio::time::Instant::now();
    be::eq!(reader.read(Uuid::new_v4(), &format!("{base}/slow")).await.err(), Some(Error::Unreadable))?;
    be::sure!(started.elapsed() < Duration::from_millis(280), "gave up at the bound: {:?}", started.elapsed())?;
    Ok(())
}

/// Not a page, an error status, a page with nothing in it: unreadable. Catches any type read as a page, a 404's
/// body read, and an empty preview answered.
#[tokio::test]
async fn what_gives_no_preview_is_unreadable() -> erris::Result<()> {
    let (reader, base, _seen) = setup().await?;
    for name in ["pdf", "missing", "empty"] {
        be::eq!(
            reader.read(Uuid::new_v4(), &format!("{base}/page/{name}")).await.err(),
            Some(Error::Unreadable),
            "{name}"
        )?;
    }
    Ok(())
}

/// A page with no icon link gives `/favicon.ico`; a page in Windows-1251 reads by its header. Catches the fallback
/// missing and the charset ignored end to end.
#[tokio::test]
async fn the_favicon_and_the_charset() -> erris::Result<()> {
    let (reader, base, _seen) = setup().await?;
    let preview = be::ok!(reader.read(Uuid::new_v4(), &format!("{base}/page/no-icon")).await)?;
    be::eq!(preview.icon.map(|icon| icon.claimed), Some("image/vnd.microsoft.icon".to_owned()))?;
    let cyrillic = be::ok!(reader.read(Uuid::new_v4(), &format!("{base}/page/1251")).await)?;
    be::eq!(cyrillic.title.as_deref(), Some("Привет"))?;
    Ok(())
}

/// A Vimeo video is read through its oEmbed address, which is asked about the page: the title, the author as the
/// description, the picture it names; the page itself is not asked. Catches the oEmbed address skipped (the page
/// asked, which the rule refuses here) and the author not taken as the description.
#[tokio::test]
async fn a_video_is_read_through_its_oembed_address() -> erris::Result<()> {
    let seen = Arc::new(Seen::default());
    let base = serve(Arc::clone(&seen)).await?;
    let mut reader = be::ok!(Reader::with_bounds(LOOPBACK, quick()))?;
    reader.vimeo = format!("{base}/oembed");
    let preview = be::ok!(reader.read(Uuid::new_v4(), "https://vimeo.com/76979871").await)?;
    be::eq!(preview.title.as_deref(), Some("A video"))?;
    be::eq!(preview.description.as_deref(), Some("Its author"))?;
    be::eq!(preview.thumb.map(|thumb| thumb.bytes), Some(PNG.to_vec()))?;
    let asked = seen.requests.lock().iter().map(|(path, _headers)| path.clone()).collect::<Vec<_>>();
    be::sure!(
        asked.iter().any(|path| path == "/oembed?url=https%3A%2F%2Fvimeo.com%2F76979871"),
        "the oEmbed address was asked about the page: {asked:?}"
    )?;
    Ok(())
}

/// Reads run at most two at once for one member, and at most the server's bound in all; another member's reads do
/// not wait behind one member's. When every read has ended no member is remembered. Catches the member bound
/// missing, the server bound missing, one queue for everybody, and the members' seats never taken away.
#[tokio::test]
async fn reads_take_turns() -> erris::Result<()> {
    let seen = Arc::new(Seen::default());
    let base = serve(Arc::clone(&seen)).await?;
    let slow = format!("{base}/slow");
    let reader = be::ok!(Reader::with_bounds(LOOPBACK, Bounds { server: 3, ..quick() }))?;
    let one = Uuid::new_v4();
    let (a, b, c, d) = tokio::join!(
        reader.read(one, &slow),
        reader.read(one, &slow),
        reader.read(one, &slow),
        reader.read(one, &slow)
    );
    be::sure!(a.is_ok() && b.is_ok() && c.is_ok() && d.is_ok(), "all four read in turn")?;
    be::eq!(seen.most.swap(0, Ordering::SeqCst), 2, "one member: two at once")?;
    let (a, b, c, d, e) = tokio::join!(
        reader.read(Uuid::new_v4(), &slow),
        reader.read(Uuid::new_v4(), &slow),
        reader.read(Uuid::new_v4(), &slow),
        reader.read(Uuid::new_v4(), &slow),
        reader.read(Uuid::new_v4(), &slow)
    );
    be::sure!(a.is_ok() && b.is_ok() && c.is_ok() && d.is_ok() && e.is_ok(), "all five read in turn")?;
    be::eq!(seen.most.swap(0, Ordering::SeqCst), 3, "five members: the server's three at once")?;
    be::sure!(reader.members.lock().is_empty(), "no member is remembered")?;
    Ok(())
}
