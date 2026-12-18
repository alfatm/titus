//! The demo as data: the members, the page tree and every block the seed writes, kept in `demo.json`
//! and read whole before anything is written. A dataset that means nothing — an author no member is,
//! a block type the editor has never seen, a trashed page with children — is refused here, at the parse,
//! so a run either writes a workspace or writes nothing at all.

use erris::prelude::*;
use serde::Deserialize;

/// The demo workspace, embedded: two members of the development dex and a page tree whose pages carry
/// every block type the seed knows.
const DEMO_JSON: &str = include_str!("../demo.json");

/// The block kinds the seed writes: the editor's text types, plus `code` and `divider`. `image`, `file`
/// and `page` are out — they need uploads or page ids the dataset cannot have.
const KINDS: [&str; 12] =
    ["p", "h1", "h2", "h3", "bullet", "number", "todo", "toggle", "quote", "callout", "code", "divider"];

/// The kinds whose content is inline HTML.
const TEXT_KINDS: [&str; 10] = ["p", "h1", "h2", "h3", "bullet", "number", "todo", "toggle", "quote", "callout"];

/// The colour names the editor reads, each optionally suffixed `_bg` for the background.
const COLORS: [&str; 9] = ["gray", "brown", "orange", "yellow", "green", "blue", "purple", "pink", "red"];

/// The deepest indent the editor keeps.
const MAX_INDENT: u8 = 8;

/// The whole demo: its members, then its page tree.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Dataset {
    pub members: Vec<Member>,
    pub pages: Vec<PageSpec>,
}

/// A member of the demo: the account the seed's sign-in upsert mints, keyed in the dataset by `key` so
/// a page can name its author.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Member {
    pub key: String,
    pub subject: String,
    pub name: String,
    pub email: String,
}

/// One page of the demo tree: what to write into its document, and what to hang under it.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PageSpec {
    pub title: String,
    #[serde(default)]
    pub icon: Option<String>,
    /// The [`Member`]'s key: who the page is created by.
    pub author: String,
    #[serde(default)]
    pub trashed: bool,
    #[serde(default)]
    pub blocks: Vec<BlockSpec>,
    #[serde(default)]
    pub children: Vec<PageSpec>,
}

/// One block as the dataset says it: `html` for the text types, `text` for a code block, and the plain
/// fields the editor's `createBlock` copies through.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BlockSpec {
    #[serde(rename = "type")]
    pub kind: String,
    /// The rich types' inline HTML.
    #[serde(default)]
    pub html: Option<String>,
    /// A code block's plain text.
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub indent: u8,
    #[serde(default)]
    pub checked: bool,
    #[serde(default)]
    pub open: bool,
    #[serde(default)]
    pub lang: Option<String>,
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub icon: Option<String>,
}

/// The embedded demo, parsed and validated.
pub fn demo() -> erris::Result<Dataset> {
    parse(DEMO_JSON)
}

/// Read a dataset from JSON and refuse every shape the seed could not write: a nameless page, an unknown
/// block kind, a code block with no text — each refusal an `erris` report naming the page and the value.
pub fn parse(json: &str) -> erris::Result<Dataset> {
    let dataset: Dataset = serde_json::from_str(json).wrap_report("reading the demo dataset")?;
    validate(&dataset)?;
    Ok(dataset)
}

/// Every page of the tree, depth first in dataset order.
pub(crate) fn walk<'a>(specs: &'a [PageSpec], into: &mut Vec<&'a PageSpec>) {
    for spec in specs {
        into.push(spec);
        walk(&spec.children, into);
    }
}

/// The refusals of [`parse`], in order: an empty tree, a member key twice, an author that names no
/// member, then the blocks — kind, indent, content, colour — and last a trashed page with children.
fn validate(dataset: &Dataset) -> erris::Result<()> {
    if dataset.pages.is_empty() {
        return Err(erris::report!("the dataset names no pages: the seed would fill the database with nothing"));
    }
    for member in &dataset.members {
        let named = dataset.members.iter().filter(|other| other.key == member.key).count();
        if named > 1 {
            return Err(erris::report!(
                "the member key `{}` stands {named} times: every page names its author by one key",
                member.key
            ));
        }
    }
    let mut pages = Vec::new();
    walk(&dataset.pages, &mut pages);
    for page in &pages {
        let author_known = dataset.members.iter().any(|member| member.key == page.author);
        if !author_known {
            return Err(erris::report!(
                "page `{}` names author `{}`: no member carries that key",
                page.title,
                page.author
            ));
        }
    }
    for page in &pages {
        for block in &page.blocks {
            if !KINDS.contains(&block.kind.as_str()) {
                return Err(erris::report!(
                    "page `{}` has a block of type `{}`: the seed writes {}",
                    page.title,
                    block.kind,
                    KINDS.join(" ")
                ));
            }
        }
    }
    for page in &pages {
        for block in &page.blocks {
            if block.indent > MAX_INDENT {
                return Err(erris::report!(
                    "page `{}` has a `{}` block at indent {}: the editor keeps at most {MAX_INDENT}",
                    page.title,
                    block.kind,
                    block.indent
                ));
            }
        }
    }
    for page in &pages {
        for block in &page.blocks {
            let is_text = TEXT_KINDS.contains(&block.kind.as_str());
            if block.kind == "code" && (block.text.is_none() || block.html.is_some()) {
                return Err(erris::report!(
                    "page `{}` has a code block that does not carry its text alone: only `text`, never `html`",
                    page.title
                ));
            }
            if block.kind == "divider" && (block.html.is_some() || block.text.is_some()) {
                return Err(erris::report!(
                    "page `{}` has a divider with content: a divider shows no text of its own",
                    page.title
                ));
            }
            if is_text && (block.html.is_none() || block.text.is_some()) {
                return Err(erris::report!(
                    "page `{}` has a `{}` block that does not carry its inline HTML alone: `html`, never `text`",
                    page.title,
                    block.kind
                ));
            }
        }
    }
    for page in &pages {
        for block in &page.blocks {
            if let Some(color) = &block.color {
                let name = color.strip_suffix("_bg").unwrap_or(color.as_str());
                if !COLORS.contains(&name) {
                    return Err(erris::report!(
                        "page `{}` has colour `{}`: the editor knows {} (each optionally suffixed `_bg`)",
                        page.title,
                        color,
                        COLORS.join(" ")
                    ));
                }
            }
        }
    }
    for page in &pages {
        if page.trashed && !page.children.is_empty() {
            return Err(erris::report!(
                "page `{}` is trashed and has children: the seed keeps the trash simple — a trashed page is a leaf",
                page.title
            ));
        }
    }
    Ok(())
}
