//! Reading a page: its bytes into text by its charset, and the text into what a preview shows. A tokenizer, never a
//! tree: nothing runs, nothing is fetched, and a page cut at the read bound still reads up to the cut.

use encoding_rs::{Encoding, UTF_8, WINDOWS_1252};
use html5ever::tendril::StrTendril;
use html5ever::tokenizer::states::RawKind;
use html5ever::tokenizer::{
    BufferQueue,
    StartTag,
    Tag,
    TagToken,
    Token,
    TokenSink,
    TokenSinkResult,
    Tokenizer,
    TokenizerOpts,
};
use std::cell::RefCell;
use std::time::{Duration, Instant};

/// The most of a page's head where a `<meta>` naming its charset counts, as browsers look for it.
const PRESCAN_BYTES: usize = 1024;
/// The longest the tokenizer reads one page. A tag of very many attributes costs it their count squared, so the byte
/// bound alone lets a page made for it hold a thread for the better part of a minute.
const READ_TIME: Duration = Duration::from_secs(1);
/// How much text the tokenizer takes between two looks at the clock, in bytes.
const CHUNK_BYTES: usize = 4096;

/// What a page says of itself, each the first of its kind, as written: the texts not yet made one line, the
/// addresses not yet resolved.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Found {
    /// `og:title`, else `twitter:title`, else `<title>`.
    pub title: Option<String>,
    /// `og:description`, else `twitter:description`, else `description`.
    pub description: Option<String>,
    /// `og:image` (or `og:image:url`), else `twitter:image` (or `twitter:image:src`).
    pub image: Option<String>,
    /// The first `<link>` whose `rel` holds `icon`.
    pub icon: Option<String>,
    /// The first `<base href>`.
    pub base: Option<String>,
}

/// `bytes` as text: a byte order mark first, then the charset `content_type` names, then the one a `<meta>` in the
/// first KiB names, else UTF-8. A label the Encoding Standard does not know is passed over; a page claiming
/// UTF-16 in a `<meta>` is read as UTF-8, as browsers read it (the claim cannot be true of bytes a tokenizer read
/// as ASCII).
pub fn decode(bytes: &[u8], content_type: Option<&str>) -> String {
    let from_bom = Encoding::for_bom(bytes).map(|(encoding, _bom)| encoding);
    let from_header = content_type.and_then(charset_param).and_then(|label| Encoding::for_label(label.as_bytes()));
    let encoding = from_bom.or(from_header).or_else(|| prescan(bytes)).unwrap_or(UTF_8);
    // `decode` takes a BOM over the encoding given, so the order above holds whatever the header said.
    let (text, _encoding, _malformed) = encoding.decode(bytes);
    text.into_owned()
}

/// The `charset` parameter of a `Content-Type` value, unquoted.
fn charset_param(value: &str) -> Option<String> {
    value.split(';').skip(1).find_map(|param| {
        let (name, label) = param.split_once('=')?;
        if !name.trim().eq_ignore_ascii_case("charset") {
            return None;
        }
        let label = label.trim().trim_matches(|c| c == '"' || c == '\'');
        (!label.is_empty()).then(|| label.to_owned())
    })
}

/// The encoding a `<meta charset>` or a `<meta http-equiv="content-type">` in the first KiB names. The head is read
/// as Windows-1252, which maps every byte, so the ASCII of the tags reads whatever the page's real charset.
fn prescan(bytes: &[u8]) -> Option<&'static Encoding> {
    let head = bytes.get(..PRESCAN_BYTES).unwrap_or(bytes);
    let (text, _encoding, _malformed) = WINDOWS_1252.decode(head);
    let charset = run(&text).seen.into_inner().charset;
    charset.map(
        |encoding| {
            if encoding == encoding_rs::UTF_16BE || encoding == encoding_rs::UTF_16LE { UTF_8 } else { encoding }
        },
    )
}

/// What `text` says of itself.
pub fn read(text: &str) -> Found {
    run(text).found()
}

/// `text` through the tokenizer, for at most [`READ_TIME`]: the sink that read it, or as much of it as it could.
fn run(text: &str) -> Sink {
    let tokenizer = Tokenizer::new(Sink::default(), TokenizerOpts::default());
    let input = BufferQueue::default();
    let start = Instant::now();
    let mut rest = text;
    while !rest.is_empty() && start.elapsed() < READ_TIME {
        let (chunk, after) = rest.split_at(rest.floor_char_boundary(CHUNK_BYTES));
        input.push_back(StrTendril::from_slice(chunk));
        // The sink never answers `Script`, so the tokenizer takes all it was given in one feed.
        let _done = tokenizer.feed(&input);
        rest = after;
    }
    tokenizer.end();
    tokenizer.sink
}

/// The tokenizer's sink: what has been read so far, behind the one cell the tokenizer's `&self` leaves.
#[derive(Default)]
struct Sink {
    seen: RefCell<Seen>,
}

/// Each source of a field apart, the first of each: `og:title` comes before `twitter:title` and `<title>` wherever
/// they stand, so the order is settled at the end.
#[derive(Default)]
struct Seen {
    og_title: Option<String>,
    twitter_title: Option<String>,
    /// The page's `<title>`, once it closed.
    title: Option<String>,
    /// The text of the `<title>` being read; `None` outside one, and after the first one closed.
    title_open: Option<String>,
    /// The first `<title>` closed: a second one is not the page's.
    title_done: bool,
    og_description: Option<String>,
    twitter_description: Option<String>,
    description: Option<String>,
    og_image: Option<String>,
    twitter_image: Option<String>,
    icon: Option<String>,
    base: Option<String>,
    /// The charset the first `<meta>` naming one names.
    charset: Option<&'static Encoding>,
}

impl Sink {
    /// What was read, each field from its first source in order.
    fn found(self) -> Found {
        let seen = self.seen.into_inner();
        // A title still open at the end (a page cut at the read bound) is kept as far as it was read.
        let open = seen.title_open.filter(|open| !open.trim().is_empty());
        Found {
            title: seen.og_title.or(seen.twitter_title).or(seen.title).or(open),
            description: seen.og_description.or(seen.twitter_description).or(seen.description),
            image: seen.og_image.or(seen.twitter_image),
            icon: seen.icon,
            base: seen.base,
        }
    }

    /// A start tag: a `<meta>`, a `<link>`, a `<base>` or a `<title>`; and the tags whose text is no markup.
    fn start(&self, tag: &Tag) -> TokenSinkResult<()> {
        let mut seen = self.seen.borrow_mut();
        match &*tag.name {
            "meta" => meta(&mut seen, tag),
            "link" => {
                let rel = attr(tag, "rel").unwrap_or_default();
                let is_icon = rel.split_ascii_whitespace().any(|word| word.eq_ignore_ascii_case("icon"));
                if is_icon {
                    keep_first(&mut seen.icon, attr(tag, "href"));
                }
            }
            "base" => keep_first(&mut seen.base, attr(tag, "href")),
            // The title's text is read as the browser reads it: entities decoded, no tags inside.
            "title" => {
                if !seen.title_done {
                    seen.title_open = Some(String::new());
                }
                return TokenSinkResult::RawData(RawKind::Rcdata);
            }
            // Their text is not the page's words, and a `<` inside them opens no tag.
            "script" => return TokenSinkResult::RawData(RawKind::ScriptData),
            "style" | "xmp" | "iframe" | "noembed" | "noframes" => return TokenSinkResult::RawData(RawKind::Rawtext),
            "textarea" => return TokenSinkResult::RawData(RawKind::Rcdata),
            "plaintext" => return TokenSinkResult::Plaintext,
            _other => {}
        }
        TokenSinkResult::Continue
    }

    /// Text: the title's, while one is being read.
    fn text(&self, text: &str) {
        let mut seen = self.seen.borrow_mut();
        if let Some(title) = seen.title_open.as_mut() {
            title.push_str(text);
        }
    }

    /// An end tag: the title's closes it.
    fn end_tag(&self, tag: &Tag) {
        if &*tag.name != "title" {
            return;
        }
        let mut seen = self.seen.borrow_mut();
        let read = seen.title_open.take();
        if let Some(read) = read {
            seen.title_done = true;
            seen.title = (!read.trim().is_empty()).then_some(read);
        }
    }
}

/// A `<meta>`: the charset it names, or a property or a name with its `content`.
fn meta(seen: &mut Seen, tag: &Tag) {
    let equiv = attr(tag, "http-equiv").is_some_and(|equiv| equiv.trim().eq_ignore_ascii_case("content-type"));
    let label = attr(tag, "charset").or_else(|| {
        let content = attr(tag, "content").filter(|_content| equiv)?;
        charset_param(&format!("x;{content}"))
    });
    let charset = label.and_then(|label| Encoding::for_label(label.trim().as_bytes()));
    if seen.charset.is_none() {
        seen.charset = charset;
    }
    let key = attr(tag, "property").or_else(|| attr(tag, "name")).unwrap_or_default().trim().to_ascii_lowercase();
    let content = attr(tag, "content");
    let slot = match key.as_str() {
        "og:title" => &mut seen.og_title,
        "og:description" => &mut seen.og_description,
        "og:image" | "og:image:url" => &mut seen.og_image,
        "twitter:title" => &mut seen.twitter_title,
        "twitter:description" => &mut seen.twitter_description,
        "twitter:image" | "twitter:image:src" => &mut seen.twitter_image,
        "description" => &mut seen.description,
        _other => return,
    };
    keep_first(slot, content);
}

/// `value` into `slot` when the slot holds nothing yet and the value is not blank.
fn keep_first(slot: &mut Option<String>, value: Option<String>) {
    let value = value.filter(|value| !value.trim().is_empty());
    if slot.is_none() {
        *slot = value;
    }
}

/// The value of attribute `name` of `tag`.
fn attr(tag: &Tag, name: &str) -> Option<String> {
    tag.attrs.iter().find(|attr| &*attr.name.local == name).map(|attr| attr.value.to_string())
}

impl TokenSink for Sink {
    type Handle = ();

    fn process_token(&self, token: Token, _line_number: u64) -> TokenSinkResult<()> {
        match token {
            TagToken(tag) if tag.kind == StartTag => return self.start(&tag),
            TagToken(tag) => self.end_tag(&tag),
            Token::CharacterTokens(text) => self.text(&text),
            _other => {}
        }
        TokenSinkResult::Continue
    }
}
