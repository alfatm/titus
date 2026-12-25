//! The run: the two members of the development dex first, each through the very upsert a sign-in is, so the
//! dex user who later signs in is this same row. Then offidia's tree, in offidia's order — every page
//! created before any content is written, so a `page` field or a link answers with a Titus id that exists —
//! then each page's document through the journal, the title and icon copies riding the edit that carries
//! them (D-014, D-021), and last of all the trash, each entry's root marked by the member whose page it is.
//!
//! Pages alternate between the two members in the order they are created — a page the seed leaves out takes
//! no turn — and the trashed ones continue where the standing ones stopped, so the seeded tree reads as a
//! workspace two people worked in.
//!
//! A standing top-level page already carrying the marker's title means the demo is here: a second run writes
//! no page, and the members' upserts change nothing that was there.

use crate::dataset::{self, Demo, English, OffidiaPage, translate};
use crate::doc::{self, BlockOut, Converted, Reading, Skipped};
use erris::prelude::*;
use model::icon::icon_copy;
use model::id::{PageId, UserId};
use model::journal::{EditMeta, Journal};
use model::title::title_copy;
use sqlx::postgres::PgConnectOptions;
use sqlx::{ConnectOptions as _, PgPool};
use std::collections::{BTreeMap, HashMap};
use std::str::FromStr;

/// The members of the development dex, in the order a run hands pages out: the subjects are the ones
/// `deploy/dev/dex.yaml` mints, so the browser's `dev` and `dev2` sign into the rows the seed writes pages
/// under.
const MEMBERS: [Member; 2] = [
    Member {
        key: "dev",
        subject: "CiQwMDAwMDAwMC0wMDAwLTQwMDAtODAwMC0wMDAwMDAwMDAwMDESBWxvY2Fs",
        name: "dev",
        email: "dev@titus.local",
    },
    Member {
        key: "dev2",
        subject: "CiQwMDAwMDAwMC0wMDAwLTQwMDAtODAwMC0wMDAwMDAwMDAwMDISBWxvY2Fs",
        name: "dev2",
        email: "dev2@titus.local",
    },
];

/// One development member, as the seed needs it: the account the sign-in's upsert mints, under the name the
/// report answers with.
pub(crate) struct Member {
    pub(crate) key: &'static str,
    pub(crate) subject: &'static str,
    pub(crate) name: &'static str,
    pub(crate) email: &'static str,
}

/// The development members in order — what a test reads to know which accounts, and which subjects, a run is
/// meant to leave behind.
#[cfg(test)]
pub(crate) fn members() -> impl Iterator<Item = &'static Member> {
    MEMBERS.iter()
}

/// What a run did, in the facts the person at the terminal is owed.
#[derive(Debug, Default)]
pub struct Outcome {
    /// The member keys with the ids their upserts answered, in the order the seed hands pages out.
    pub members: Vec<(String, UserId)>,
    /// The page that says the demo was already here — set when a standing top-level page carries the
    /// marker's title and the run wrote no page.
    pub already: Option<PageId>,
    /// Pages created, standing and trashed alike.
    pub created: usize,
    /// Pages of those that the run marked in the trash. A marked root hides what stood under it.
    pub trashed: usize,
    /// Pages left for the databases wave: every database, every row of one, and every descendant of either.
    pub databases: usize,
    /// Blocks the seed could not write, counted under the block type Titus has none for.
    pub blocks: BTreeMap<String, usize>,
    /// Sub-page blocks skipped because the page they point at is not one the seed writes.
    pub subpages: usize,
    /// Page marks left out because offidia drew them as an `asset:` picture, not a mark.
    pub icons: usize,
}

/// A page the run created: offidia's page, the Titus one it became, and whose it is.
struct Written<'a> {
    page: &'a OffidiaPage,
    id: PageId,
    author: UserId,
}

/// Refuse a database that is not this machine's: the seed fills development databases only. A unix socket is
/// this machine, whatever name it is written under. Over TCP, sqlx dials `hostaddr` whenever the URL names
/// one and falls back to the host, so both are asked, and the one that is set has to be this machine's own
/// loopback.
pub fn ensure_local(url: &str) -> erris::Result<()> {
    let options = PgConnectOptions::from_str(url).wrap_report("the database URL does not parse")?;
    if options.get_socket().is_some() {
        return Ok(());
    }
    // sqlx dials `hostaddr` — the URL's query or `PGHOSTADDR` — whenever it is set, and `get_host` shows
    // neither, so the address a connect would actually open is read off the options' own URL, which carries
    // both. Whatever it is, it has to be this machine's own.
    let dialled = options
        .to_url_lossy()
        .query_pairs()
        .filter(|(key, _)| key == "hostaddr")
        .last()
        .map(|(_key, value)| value.to_string());
    let host = options.get_host().to_string();
    let name = dialled.as_ref().unwrap_or(&host);
    let local = match &dialled {
        Some(address) => is_loopback(address),
        None => is_this_machine(&host),
    };
    if !local {
        return Err(erris::report!("the database at {name} is not local: the seed fills development databases only"));
    }
    Ok(())
}

/// Whether a written address is this machine's own loopback, in brackets or plain.
fn is_loopback(address: &str) -> bool {
    let trimmed = address.trim_start_matches('[').trim_end_matches(']');
    let address = trimmed.parse::<std::net::IpAddr>();
    address.is_ok_and(|address| address.is_loopback())
}

/// Whether a written host names this machine: the name everyone resolves to the loopback, or a loopback
/// address.
fn is_this_machine(host: &str) -> bool {
    let lowered = host.to_ascii_lowercase();
    let named = lowered == "localhost";
    let dialled = is_loopback(&lowered);
    named || dialled
}

/// Fill `pool` with `demo`, translated by `english`: its members, offidia's tree, every page's document and
/// the trash. Idempotent by its marker: the marker page's title copy, standing at the top level.
pub async fn run<J: Journal>(
    pool: &PgPool,
    journal: &J,
    issuer: &str,
    demo: &Demo,
    english: &English,
) -> erris::Result<Outcome> {
    let mut members: Vec<(String, UserId)> = Vec::with_capacity(MEMBERS.len());
    let mut authors: Vec<UserId> = Vec::with_capacity(MEMBERS.len());
    for member in MEMBERS {
        let profile = oidc::Profile {
            subject: member.subject.to_string(),
            email: Some(member.email.to_string()),
            email_verified: Some(true),
            name: Some(member.name.to_string()),
            picture: None,
        };
        let id = auth::sign_in::sign_in(pool, issuer, &profile).await?;
        members.push((member.key.to_string(), id));
        authors.push(id);
    }

    let copy = marker_copy(demo, english)?;
    let tree = pages::tree(pool).await?;
    let standing = tree.iter().find(|page| page.parent_id.is_none() && page.title == copy);
    if let Some(page) = standing {
        return Ok(Outcome { members, already: Some(page.id), ..Outcome::default() });
    }

    let plan = dataset::plan(demo);
    let mut outcome = Outcome { members, databases: plan.databases, ..Outcome::default() };

    // Pass 1: every standing page, in the order the plan created them in — a parent ahead of its children, a
    // sibling after the one before it — so pass 2 finds a Titus id for every `page` field and every link.
    let mut ids: BTreeMap<String, PageId> = BTreeMap::new();
    let mut last_in_row: HashMap<Option<PageId>, PageId> = HashMap::new();
    let mut made: Vec<Written<'_>> = Vec::with_capacity(plan.standing.len());
    for (index, page) in plan.standing.iter().copied().enumerate() {
        let author = author_of(&authors, index)?;
        let parent = seeded_parent(&ids, page.parent.as_deref())?;
        let after = last_in_row.get(&parent).copied();
        let row = pages::create(pool, author, parent, after).await?;
        last_in_row.insert(parent, row.id);
        ids.insert(page.id.clone(), row.id);
        made.push(Written { page, id: row.id, author });
    }

    // Pass 2: each page's document, through the journal as one edit carrying its title and icon copies.
    let reading = Reading { english, assets: &demo.assets, pages: &ids };
    for written in &made {
        let (title, blocks) = document_of(written.page, &reading, &mut outcome)?;
        let icon = page_icon(written.page, &mut outcome);
        let look = doc::page_look(written.page);
        let update = doc::page_update(&title, icon, &look, &blocks)?;
        let copy = title_copy(&title);
        let copy_of_icon = icon.and_then(icon_copy);
        let meta = EditMeta {
            title: Some(&copy),
            icon: Some(copy_of_icon.as_deref()),
            values: None,
            restored_from: None,
            forwards: &[],
            comment: None,
        };
        journal.append(written.id, written.author, &update, meta).await?;
    }
    outcome.created = made.len();

    // The trash, last of all: the entry's pages under the parent it came from — the top level when the seed
    // did not write that page — their content, and then the root marked by the member whose page it is.
    for entry in &plan.trash {
        let came_from = entry.from.and_then(|from| ids.get(from).copied());
        let mut below: Vec<Written<'_>> = Vec::with_capacity(entry.pages.len());
        for (index, page) in entry.pages.iter().copied().enumerate() {
            let author = author_of(&authors, made.len().saturating_add(index))?;
            let parent = match page.id == entry.root.id {
                true => came_from,
                false => seeded_parent(&ids, page.parent.as_deref())?,
            };
            let after = last_in_row.get(&parent).copied();
            let row = pages::create(pool, author, parent, after).await?;
            last_in_row.insert(parent, row.id);
            ids.insert(page.id.clone(), row.id);
            below.push(Written { page, id: row.id, author });
        }
        // The pages of this entry are seeded now, so their ids answer a link too.
        let reading = Reading { english, assets: &demo.assets, pages: &ids };
        for written in &below {
            let (title, blocks) = document_of(written.page, &reading, &mut outcome)?;
            let icon = page_icon(written.page, &mut outcome);
            let look = doc::page_look(written.page);
            let update = doc::page_update(&title, icon, &look, &blocks)?;
            let copy = title_copy(&title);
            let copy_of_icon = icon.and_then(icon_copy);
            let meta = EditMeta {
                title: Some(&copy),
                icon: Some(copy_of_icon.as_deref()),
                values: None,
                restored_from: None,
                forwards: &[],
                comment: None,
            };
            journal.append(written.id, written.author, &update, meta).await?;
        }
        let root = below.first();
        let Some(root) = root else {
            continue;
        };
        pages::trash(pool, root.id, root.author).await?;
        outcome.created = outcome.created.saturating_add(below.len());
        outcome.trashed = outcome.trashed.saturating_add(1);
    }
    Ok(outcome)
}

/// The marker's title, copied the way the tree keeps a title: what a second run looks for among the standing
/// top-level pages.
fn marker_copy(demo: &Demo, english: &English) -> erris::Result<String> {
    let title = dataset::marker_title(demo, english)?;
    Ok(title_copy(&title))
}

/// Whose page number this is: the members in order, alternating down the document.
fn author_of(authors: &[UserId], index: usize) -> erris::Result<UserId> {
    let author = authors.iter().cycle().nth(index).copied();
    let author = author.ok_or_report("the seed has no member left to write a page under: its members are none")?;
    Ok(author)
}

/// The Titus page a seeded page hangs under: none at the top level. The plan writes a page only under a page
/// it writes itself, and creates them in that order, so its parent's id is already there.
fn seeded_parent(ids: &BTreeMap<String, PageId>, parent: Option<&str>) -> erris::Result<Option<PageId>> {
    let Some(parent) = parent else {
        return Ok(None);
    };
    let under = ids.get(parent).copied();
    let under = under.ok_or_report(format_args!("a page hangs under `{parent}`: the run made no such page"))?;
    Ok(Some(under))
}

/// One page's icon as offidia marks it, for its document: a mark as it stands; none for a page marked with
/// an `asset:` picture, which is no mark — counted in `outcome.icons` — or for a page with no mark or a blank one.
fn page_icon<'p>(page: &'p OffidiaPage, outcome: &mut Outcome) -> Option<&'p str> {
    match page.icon.as_deref() {
        // A page marked with a picture rather than a mark: Titus's icon is a mark, so the reference is
        // left out and counted.
        Some(icon) if icon.starts_with(dataset::ASSET) => {
            outcome.icons = outcome.icons.saturating_add(1);
            None
        }
        // A blank mark is no mark: the editor deletes the key for one, so the document carries none.
        Some(icon) if icon.trim().is_empty() => None,
        // Offidia's page marks are emoji, and they ride as they stand. One the tree's copy cannot show
        // is the tree's own affair, told in `model::icon`: the document keeps the mark, the tree goes
        // without.
        Some(icon) => Some(icon),
        None => None,
    }
}

/// One page's English title and its writable blocks, counting as it goes what it leaves out.
fn document_of(
    page: &OffidiaPage,
    reading: &Reading<'_>,
    outcome: &mut Outcome,
) -> erris::Result<(String, Vec<BlockOut>)> {
    let mut blocks: Vec<BlockOut> = Vec::with_capacity(page.blocks.len());
    for block in &doc::unfold_columns(&page.blocks) {
        let converted = doc::convert(block, reading)?;
        match converted {
            Converted::Write(block) => blocks.push(block),
            Converted::Skip(Skipped::Kind(kind)) => count(&mut outcome.blocks, kind),
            Converted::Skip(Skipped::SubPage(_)) => outcome.subpages = outcome.subpages.saturating_add(1),
        }
    }
    let title = translate(reading.english, &page.id, &page.title);
    Ok((title, blocks))
}

/// One more block skipped under this type.
fn count(under: &mut BTreeMap<String, usize>, kind: String) {
    let held = under.entry(kind).or_insert(0);
    *held = held.saturating_add(1);
}

#[cfg(test)]
mod seed_tests {
    use super::{Outcome, ensure_local, page_icon};
    use crate::dataset::OffidiaPage;
    use erris::be;
    use erris::prelude::*;

    /// The local verdicts: this machine passes by name, by either loopback address, and by a socket — written
    /// as the authority or as the `host` query, and beside a remote host name too, since a URL that puts the
    /// socket in the authority leaves `get_host` at sqlx's own `localhost` and only the query form says the two
    /// are different things. `hostaddr` is the address a TCP connect actually opens whenever the URL names one,
    /// so that is what is asked: a localhost URL carrying a remote `hostaddr` refuses, and one carrying the
    /// loopback passes whatever host is written beside it. Another machine, by name or by address, refuses, and
    /// the refusal names what it refuses.
    ///
    /// Mutation this catches: the `hostaddr` arm dropped — `…@localhost/x?hostaddr=10.0.0.5` passes and the seed
    /// fills a database that is not this machine's, since `get_host` never shows that address; the socket arm
    /// dropped — a socket written beside a host name is refused although sqlx would dial that socket; the
    /// address test loosened from loopback to any address that parses — `10.0.0.5` reads as a machine of this
    /// one's own.
    #[test]
    fn only_this_machines_database_is_local() -> erris::Result<()> {
        for url in [
            "postgres://u:p@127.0.0.1:5433/x",
            "postgres://u:p@localhost/x",
            "postgres://u:p@[::1]/x",
            "postgres://u:p@%2Frun%2Fpostgresql/x",
            "postgres:///?host=/run/postgresql",
            "postgres://u:p@db.example.com/x?host=/run/postgresql",
            "postgres://u:p@db.example.com/x?hostaddr=127.0.0.1",
        ] {
            be::ok!(ensure_local(url), "`{url}` is this machine")?;
        }
        for url in [
            "postgres://u:p@db.example.com/x",
            "postgres://u:p@10.0.0.5/x",
            "postgres://u:p@localhost/x?hostaddr=10.0.0.5",
            "postgres://u:p@localhost/x?host=db.example.com",
            "postgres://u:p@[::1]/x?hostaddr=10.0.0.5",
        ] {
            let outcome = ensure_local(url).into_std();
            let report = be::err!(outcome, "`{url}` is not this machine")?;
            let named = report.to_string();
            be::sure!(named.contains("not local"), "the refusal says what it refuses: {named}")?;
        }
        Ok(())
    }

    /// A blank mark reaches no document: offidia leaves `""` on pages it never marked, and the editor deletes
    /// the key for a blank icon rather than writing one; a real mark rides as it stands, and an `asset:` one is
    /// left out and counted.
    ///
    /// Mutation this catches: the blank arm dropped — the seed writes `icon: ""`, a value the app never makes.
    #[test]
    fn a_blank_mark_reaches_no_document() -> erris::Result<()> {
        let mut outcome = Outcome::default();
        for (raw, wanted, counted) in [
            (r#"{"id":"p","icon":""}"#, None, 0),
            (r#"{"id":"p","icon":"  "}"#, None, 0),
            (r#"{"id":"p","icon":"🌿"}"#, Some("🌿"), 0),
            (r#"{"id":"p","icon":"asset:emoji-offidia"}"#, None, 1),
        ] {
            let page: OffidiaPage = serde_json::from_str(raw).wrap_report("a page the test writes")?;
            outcome.icons = 0;
            be::eq!(page_icon(&page, &mut outcome), wanted, "the mark of {raw}")?;
            be::eq!(outcome.icons, counted, "and the pictures counted for {raw}")?;
        }
        Ok(())
    }
}
