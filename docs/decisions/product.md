# Decisions: product

## D-001. The first version is pages and blocks, without databases (2026-12-17)

**Problem:** offidia holds far more than a first version can carry; its databases alone are its largest part.

**Decision:** Owner decision. The first version ports the interface: the page tree, the blocks listed in
[PRODUCT.md](../PRODUCT.md), history, trash, search and comments (D-035). Page templates (D-050) and imports (D-051)
came later at the owner's word. Databases come in a later wave (D-052, D-053); the AI chat is not planned.

**Why:** the product is to stay small, and the editor is what the team needs first. The cost: a page cannot hold a
table of records until the next wave.

## D-002. No permissions; the maintainer works from the command line (2026-12-17)

**Problem:** someone must be able to delete history and empty the trash, and nobody else should.

**Decision:** Owner decision. Every signed-in member reads and edits every page. A page records its original author
and every edit records its author. Members sign in through OIDC. The maintainer is whoever can run the command-line
tool against the database and the object store; the web app and its API hold no operation that deletes for good.

**Why:** a role system is the feature most likely to grow, and the team does not need one. Tying deletion to
operator access needs no role, no setting and no screen. The cost: deleting anything for good takes an operator.

**Rejected:** a list of maintainers in a setting, with delete buttons in the web app: a role system in small.

## D-003. English and Russian (2026-12-17)

**Problem:** offidia ships English, Korean, Chinese and Japanese; the team reads English and Russian.

**Decision:** Owner decision. The interface is translated into English and Russian from the first screen.

**Why:** adding a translation layer to finished screens costs more than starting with one.

## D-010. Sign-in: one OIDC provider, sessions in the database (2026-12-17)

**Problem:** members need to reach the workspace without Titus holding a second set of identities and passwords,
and every request must know who is asking.

**Decision:** Members sign in through the install's one configured OIDC provider. The account is keyed by the
pair of issuer and the provider's stable subject, and its name, email and avatar are refreshed at every
sign-in; there is no linking by e-mail, because no account exists before its first sign-in. Changing the
issuer makes everyone new accounts — merging or migrating identities is the operator's job, not the
software's — and no account can ever be taken over by a matching subject from another provider. Each
successful sign-in mints a random session kept in the database as a hash, never as the token itself, and the
browser holds the token in an HttpOnly, SameSite=Lax cookie (with the host-prefixed, `Secure` names under
https). Its lifetime is one configuration value, counted from the sign-in itself rather than from the last
activity: everyone signs in again once per period, even from a page they never closed. Both ends of the
sign-in answer a page rather than a redirect, because proxies and TLS-terminating CDNs drop cookies set on
redirects. Signing out deletes the row; a sign-out another site sends (the browser says so, or names another
origin than the install's public address) is refused, so a foreign page cannot sign a member out.

**Why:** a copy of the database then hands out no live session, and sign-out truly ends one. The cost: every
guarded request reads the session store, a person who stays two lifetimes too long between visits types
their password again, and the two pages are a flicker no redirect would have cost.

**Rejected:** a signed stateless cookie — nothing to delete makes sign-out and the end of a lost device
impossible; password accounts of Titus's own — the owner chose single sign-in (D-002); linking accounts by
e-mail — there is no account to link before the first sign-in, and a provider that lets people set their own
e-mail would hand accounts to whoever types one.

**An ended session and unsaved edits.** Owner decision. When the session ends while an open page still holds
an edit the server has not stored, the page stays on screen instead of being taken to the sign-in page: a
banner above it says the session has ended and asks the person to sign in in a new tab and come back; once
the member is signed in again, the page sends its edits. Only the same member: when another account signs in in
that browser, the page keeps holding its edits, the banner names the member they belong to and asks to sign in
as them; with nothing unsaved, the page simply follows the new member. Signing out from a tab that holds such
an edit is asked for first, and a "no" changes nothing.

**Why:** an edit the server has not stored lives only in that browser tab — nothing is kept offline — so
taking the page down when the session ends takes the edit down with it, past any way back. The cost: while a
page is held, the tab shows a member whose session is over, and its calls fail until the person signs in
again.

**Rejected:** taking the page down as before — the unsaved edit goes with it; keeping edits in the browser's
own storage — a new store, and data left behind on shared machines; the leave warning alone — taking a page
down is not a navigation, and passes the warning by; sending held edits under whichever account signs in next —
they would land under another member's name.

## D-012. The tree orders itself with fractional keys; the trash only hides (2026-12-17)

**Problem:** members must be able to create, reorder, nest and trash pages without two of them fighting over
the numbers that order a sibling row, and without anyone losing data to a click (D-002).

**Decision:** Siblings are ordered by opaque keys the server hands out: a new page takes a key that sorts
between its neighbours' keys, so inserting never renumbers the row, and the keys order byte by byte. The web
never sends or reads an order number: a create or move says which sibling to stand behind, and the server
answers the key. Every create, move, trash and restore waits on one lock over the whole tree, and the database
refuses to hold two siblings under one key: an order bug stops at the database instead of scrambling the
row. Every mutation returns the whole page, and the web refetches the tree. A page records its creator once,
at creation, read off the session; nothing ever changes that record, and no operation consults it to allow
anything (D-002). The web never deletes a page: the trash marks the one row — who sent it and when — and the
page and its whole subtree vanish from the tree until someone restores it; a trashed page keeps its place
among its siblings, and it still reads by its id and is listed by the trash. A restore returns the page to
the place it left unless that place is itself hidden in the trash — a hidden place gives way to the top
level, because a page nobody can find reads as a page lost. Only the maintainer's command-line tool removes
rows, and it starts from the trash list (D-002).

**Why:** whole-row order would renumber the siblings on every drop, and two members dropping pages side by
side would need one another's numbers; a key needs only the two neighbours. The one lock over the tree is
what makes a key safe to hand out: two inserts into one gap would otherwise draw the same key, and two
crossing moves would otherwise each see a tree that no longer exists when they land. Its cost: tree changes
in a workspace are serial — fine at one workspace's pace — keys between the same two neighbours grow a few
characters per insert (the scheme keeps them short for ordinary use), and the web refetches the tree after a
mutation instead of splicing the answer in. A restore into a hidden place would hand back an invisible page,
so a hidden place gives way to the top level, where the restored page stands in plain sight.

**Rejected:** integer positions with a shift query (`position + 1 WHERE position > n`) — two concurrent
inserts either swap the pages or refuse one, and every move would lock the sibling row; row locks or
serializable retries — a crossing pair of moves spans rows no single row lock covers, and retries would
make an ordinary drag fail on the timing of someone else's; marking the whole subtree on a trashing — one
mark per trashed page says who and when exactly once, and hiding children is a rule of the read, not a
rewrite of every row below; deleting outright on a trash — the trash must stay reversible by any member,
and a page removed by one click is the lost data this decision exists to prevent.

## D-014. A page's title lives in its document; the tree keeps a copy (2026-12-17)

**Problem:** a page had two titles and nothing joined them: the tree's, which the tree and later search
read, and the document's, which the editor edits — co-edited, undone and kept in history like the rest of
the page's text. A title set through the tree never reached the page, and a title typed in the page never
reached the tree.

**Decision:** Owner decision. The document's title is the truth: it lives in the page, is co-edited and
kept in history like any text. The server copies it into the tree with the edit that changed it, the copy
written in the very transaction that stores the edit, so the tree never shows a title the journal does not
hold, nor misses one it does. A page is created untitled; its title is typed in the page, or set from the
page tree's *Rename*, which the page's room writes into the document as one edit by the member, as it writes
blocks moved into a page (D-022) — the document stays the only title.

**Why:** one source of truth ends the drift: a rename typed while editing is co-edited, undoable, in the
page's history, and stands in the tree the moment the edit is acknowledged — no second write for a client
to lose or race. The cost: the tree's copy is cut at five hundred characters while the document keeps the
whole title; the server reads the title around every edit (two string reads under the document lock the
edit already holds); and a fresh page stands nameless until someone types one.

The copy the tree keeps:

| The document's title holds | The tree's copy |
|---|---|
| a run of control characters (line break, tab, NUL) | one space |
| whitespace at either end | trimmed away |
| more than 500 characters | the first 500, trimmed again |
| nothing | empty: the page is untitled |

**Rejected:** the title in the tree's database alone — the page's title would have no live co-editing and
no history, and a rename through an API that writes the tree's title would stand apart from the document
every editor treats as the page; both titles kept, the client writing both to keep them in step — two
writes drift apart when one is made offline, when a tab dies between them, or when two tabs race.

## D-015. The sidebar's sections, and a page always open for editing (2026-12-18)

**Problem:** offidia's sidebar has Favorites and Recent sections, its pages open read-only until "Edit", and its
inbox gathers date reminders. offidia keeps all of it in one file for one person; Titus is a workspace of many
members on one server.

**Decision:** Owner decision.

| What | In Titus |
|---|---|
| Favorites | each member's own, kept on the server, the same on every device, in the member's own order: a page marked goes to the end, and the member reorders by drag; a page in the trash, or under one, is left out and keeps its seat, returning there when restored; a trashed page cannot be marked, only unmarked |
| Recent | each member's own, kept on the server, the same on every device: a page goes to the front of the list each time the member opens it; a page in the trash, or under one, is left out, and returns to its place when restored |
| Library | in the first version, as in offidia |
| View mode and "Done" | none: a page is always open for editing |
| Dates and reminders | a date in the text (D-044); its reminder is told in the Inbox at its moment by the server, no page open (D-045); the Inbox has its own decision (D-036) |

**Why:** a favourite one member marks is noise for the others, so it is personal, and a personal list belongs to
the member, not to one browser. Recent is personal by the same rule: Notion, Confluence and Outline keep each
member's recently visited pages on the server, so the list a member leaves on one device is the one the next shows.
The server notes an open when the member's editor connects to the page, a connection it already checks, so no
request is added and the page's document gets no second writer. offidia's view mode protects an HTML file from
stray writes; the server stores every edit and history restores any of them, so the mode would only add a click.
Reminders need the server to know a time has come while nobody has the page open, which is work of its own. The
cost: every page open writes one row, rewritten in place, so the table holds at most one row per member and page;
a page left open in a background tab moves to the front again when its connection rejoins after a restart or a
dropped network.

**Rejected:** favourites shared by the workspace, as offidia's shared document makes them (one member's mark would
change everyone's sidebar); Recent kept in the browser, as offidia and AFFiNE keep it (each device its own list,
gone with the browser's storage); a call of its own the browser makes on each open (one more request for what the
connection already tells the server); offidia's view and edit modes.

## D-018. Search finds words as offidia does, over the tree's titles and a block index kept behind the edits (2026-12-18)

**Problem:** members find a page by a word of its title or its text, from a dialog that behaves as offidia's:
every word typed must appear in the page, found while it is half typed, and a hit names the block to jump to. A
page's text lives only in its document — a history of edits, partly sealed in the object store — which nothing can
query, and keeping a copy of it current must never cost an edit.

**Decision:** Derived (never lose an edit; the editor behaves as offidia's).

| What | In Titus |
|---|---|
| Matching | the query is split into words; a page matches when every word appears inside its title, inside one of its blocks, inside the name of a tag it wears (D-047) or inside a comment on it (D-035), a tag and a comment counting as text; case does not matter, `ё` reads as `е`, in any language |
| Order | the title equal to the query first, then starting with it, containing it, holding every word, holding some; a match in the text adds a little; among equals the most recently edited first |
| Marks | the words found are marked in the title and in each snippet |
| Filters | titles only; under a page; created by any of several members; a window of the last edit or of the creation, from one moment up to another (the dialog turns the member's days into moments); tags worn and tags not worn, each with the tags within it, up to ten of each (D-047) |
| Sort | best match (the order above), last edited, created — newest first, or oldest first when reversed — or title A to Z by character code (Z to A reversed), `ё` as `е`, untitled last either way |
| Titles | read from the tree's copy (D-014): found the moment the edit that typed them is stored |
| Text | an index the server rebuilds page by page from the journal: a few seconds after typing pauses, at most about thirty seconds while it goes on |
| What text | what a reader sees in each block: text blocks, code, a picture's caption, a file's name and caption; never a deleted block or the hidden text of a type that shows none; at most 20 000 characters of one block |
| Comments | every comment the page's comments list answers, of open and resolved threads alike, never a deleted one; found the moment it is written, as offidia finds them; a mention is not searched, and a snippet shows it as `@` and the member's name; the hit opens its thread, as an Inbox entry does |
| The trash | a page in the trash, or hidden under one, is never answered; it is found again the moment it is restored |
| An index failure | a line in the log and a retry; an edit is never refused, delayed or failed by search |
| Limits | at most 200 characters and 10 words; at most 50 pages per answer, with how many matched in all; up to three hits per page, blocks and comments together, the blocks first among equals, each with its snippet |
| An empty query | lists every page the filters admit, the most recently edited first, as offidia lists every page; the dialog puts Recent above them |
| Rebuilding | the index is derived and may be thrown away; the server catches up on its own, and `titus-server search rebuild` re-reads every page at once |
| Also kept | read from the same text, at the same moment: each to-do's tick and its first date, and the reminders of the dates in the text (D-045), and the page's tags (D-047) |

**Why:** offidia's substring search is the behaviour of the dialog being ported; it needs no language setting for
text that mixes English and Russian and finds a word half typed, and a trigram index keeps it fast. Text indexed
behind the edits keeps the first principle whole: a slow or failing index costs freshness, never an edit. The
cost: no word forms — a search for `редактора` does not find a page that only says `редактором`; text is found a
few seconds late; a one- or two-letter word reads every block (under a second at two hundred thousand); the index
narrows non-Latin text only on a database whose character type is a UTF-8 locale, and on a `C` database the same
answers come slower; a block's text past 20 000 characters is not found; a page is reloaded from its history for
every pause in its editing. The filters and sorts are offidia's, with the author filter Notion and Outline both
have and both directions of each sort, as Notion and Outline offer (owner decision); S1 already keeps each page's
last edit, so they cost no migration. Their cost: "edited" is the index's last
reading, seconds late; the title sort orders by character code, not by the member's language — Latin before
Cyrillic, digits before letters. Comments are written by the web, not derived from a document, so search reads
their own rows and finds a comment at once; the cost is a folded copy of each comment's text and its trigram index,
kept by the database. A resolved thread is searched as offidia searches it: resolving ends a discussion, it does not
hide what was said.

**Rejected:** PostgreSQL full-text search (the `russian` configuration stems English words too) — it finds word
forms but not a word half typed inside another, and the dialog would stop behaving as offidia's; both full-text
and trigrams — two indexes and two meanings of a match for little gain at one workspace's size; writing the text
index in the edit's own transaction, as the title copy is — every keystroke would rewrite index rows under the
edit lock, and an index that fails would refuse the edit; feeding the index from the open room's document — the
room cannot say which stored edit its document has reached, so a crash between the two would leave text unfound
with nothing to notice; searching in the browser — every tab would need every page's document; comments indexed
behind the edits as blocks are — a comment is no edit of a document, and nothing would be gained by finding it late;
sorting titles by a language's collation — it needs ICU in the database and a language setting.

## D-021. A page's icon lives in its document; the tree keeps a copy (2026-12-18)

**Problem:** the icon was a tree column set by its own call, outside the page's history: no co-editing, no
undo, and a restored version could not bring its icon back.

**Decision:** Owner decision. The icon lives in the page's document, beside the title, and the server copies it
into the tree with the edit that changed it, in the same transaction, as D-014 does for the title. No API sets an
icon.

| The document's icon | The tree's copy |
|---|---|
| a mark of up to 64 bytes | the mark, trimmed |
| empty, absent, longer than 64 bytes, or holding a control character | none |

**Why:** one source of truth, co-edited, undoable, in history and restored with its version. 64 bytes hold an
emoji, a flag, or a named icon with its colour. The cost: the tree shows no icon for a mark over 64 bytes, which
the editor's picker never writes.

**Rejected:** the icon in the tree alone (outside history and undo); a server call that writes the document (a
second writer beside the room, which D-014 refused for the title); 32 bytes (too short for named icons with a
colour).

## D-025. Uploaded files are content-addressed assets, kept for good (2026-12-18)

**Problem:** pictures and files go into pages. offidia kept their bytes inside its one HTML file; Titus keeps
documents in a journal that stores every edit (D-007, D-008), so bytes inside a document would be stored again
with every version of it.

**Decision:** Derived ("never lose data"). An uploaded file is an asset outside the document, named by the BLAKE3
hash of its bytes; a block names it as `asset:<id>`.

| What | The contract |
|---|---|
| Upload | `POST /v1/api/assets/asset/create?type=<the browser's type>`, the bytes as the body (`application/octet-stream`); any signed-in member |
| Size | at most `TITUS_UPLOAD_MAX_MB` (default 50); a larger body is refused `asset_too_large` and nothing is kept; the browser reads the limit from the instance info and refuses first |
| The same bytes again | the same asset; nothing is stored twice |
| Read | `GET /v1/assets/<id>`, any signed-in member (D-002) |
| Served as | a picture the server recognises in the bytes (PNG, JPEG, GIF, WebP, AVIF, BMP, ICO; SVG when the browser named it so), shown inline; sound and video it recognises in the bytes (MP4, M4A, QuickTime, WebM, Matroska, Ogg, MP3, WAV, FLAC, AAC) under their own type, as a download; anything else, and anything doubtful, as a download of no type (`application/octet-stream`) |
| Ranges | one byte range (`bytes=a-b`, `a-`, `-n`) answers `206` with its bytes; a range past the end `416`; several ranges, another unit, a malformed header or one under `If-Range` the whole file |
| Kept | for good: nothing in version 1 deletes an asset, nor its row |

**Why:** the hash makes a retried or repeated upload free and fits the store's write-once rule; the bytes are
written before the row, so no row names missing bytes. An asset no block names today can be named again by an
undo, a move or a restored version, so deleting it would lose data. A player reads sound and video whatever the
disposition, and seeks in them only through ranges, while a tab still downloads them rather than playing them on the
install's origin; a type told by a valid header, never by a magic pair of bytes, keeps a stray file from being served
as media. A PDF is shown by the client from bytes it types itself, so the server need not recognise it. A download
flows from the store to the reader as it is read, so a reader of a long video costs the server a piece at a time,
not the file. The cost: storage only grows; a running upload holds its file in the server's memory twice; a store
that fails once a download has begun is seen by the reader as a cut download, not as a `503`.

**Rejected:** bytes inside the page's document (stored again with every edit's history); an id drawn per upload
(the same picture stored once per upload); deleting assets no block names (history and undo name them again); the
browser's type trusted (an HTML file named an image would run on the install's origin); uploads of gigabytes in
parts (a second store interface beside the journal's write-once put); several ranges in one answer (a multipart body
no player asks for); weighing `If-Range` (an asset never changes under its id, so the whole file is always right).

## D-028. A page in the trash opens read-only, with Restore (2026-12-18)

**Problem:** a link to a trashed page (or a page trashed while open) showed one line — "This page is in the
trash or deleted" — and, opened by link, nothing else: no content, no way back. offidia opens a trashed page
read-only under a "page in the trash" menu.

**Decision:** Owner decision.

| The page | What the view shows |
|---|---|
| Opened while in the trash | its newest version read-only, under the banner "This page is in the trash" with *Restore* |
| Trashed while open | the editor exactly as it is — the kept edits stay visible — the banner's words (the edits stay in this tab and are saved once it is restored) and *Restore*; after Restore the kept edits rejoin the room and are saved |
| Deleted for good | the gone line only — also when it was deleted while open |
| Restored elsewhere | the open tab rejoins once the tree shows the page again |

**Why:** a link to a trashed page should show what it holds and the way back (offidia does); an editor that
disappears mid-edit would hide edits the tab still holds.

**Rejected:** a blank "gone" line (no content, no way back); taking the editor away mid-edit (the edits
vanish from sight though kept).

## D-029. The member list shows every member's name, picture and e-mail (2026-12-23)

**Problem:** colleagues need to know who belongs to the workspace and distinguish namesakes.

**Decision:** Every signed-in member can read every member's name, picture and e-mail, as the provider last sent
them. The list is read-only.

**Why:** there are no permissions (D-002): everyone in the workspace is a colleague. Notion and AFFiNE show
members' e-mails to the workspace, and a mention in a comment or in a page picks from this list (D-036). The cost: an e-mail the
provider sends is visible to every member.

**Rejected:** hiding e-mails (a colleague cannot be told apart from a namesake); an admin-only list (D-002 has
no admin in the app).

## D-030. Duplicate copies a page with the pages under it, all at once, each with a history of its own (2026-12-23)

**Problem:** offidia's page menu has *Duplicate*. In Titus a page is a document written by its room (D-008, D-009),
and a page with sub-pages is many documents; a copy that stopped half way would leave a half tree in plain sight,
and tidying it away would be a deletion the server makes on doubt.

**Decision:** Owner decision. The server makes the whole copy in one database transaction: the new pages and each
copy's first edit stand together, or nothing does.

| What | The copy |
|---|---|
| Where | right after the original, under the same parent; each page under it under its own copy, in the same order |
| Which pages | the page and every page under it that stands; a page in the trash, and everything under it, stays out |
| Title | the top copy takes the title the member's browser sends, "<title> (copy)" in their language; the pages under it keep theirs |
| Content | each page as it read at its last stored edit: title, icon and every block not deleted, with its fields, text and order; new block ids |
| Links | a sub-page block, a mention or an address naming a page of the copied set names its copy; a link to a block of a copied page — a block mention, or the address *Copy link to block* gives — names that block's copy; every other link stays as it was: one outside the set, one to a block the copy leaves behind |
| Pictures and files | the same assets, named again (D-025): nothing is stored twice |
| Comments (D-035) | not copied, nor their marks in the text: the discussion is the original's |
| History | its own, starting with one edit by the member who duplicated |
| Creator | the member who duplicated, at that moment (D-012) |
| Favorites and Recent | not copied: they are each member's marks of the original (D-015) |
| A failure | no page and no edit is left; the member is told |
| Limits | at most 200 pages and 64 MiB of documents at once; past either, refused whole as `copy_too_large` |
| Who | any member (D-002) |

**Why:** one transaction makes a half copy impossible, so there is never anything to clean up. Each copy's first
edit is written in that transaction rather than through a room, which D-008 keeps as a page's writer, because
no room can hold a page before its row commits: a connection to a page the tree does not hold is refused, so the
transaction is the new page's only writer. A fresh history tells what happened — a member made a new page —
where a copied one would list edits by people who never touched the copy. Links within the set are re-pointed
so the copy stands on its own: a sub-page block of the copy opens the copy's sub-page, and a link to one of its
blocks jumps within the copy. The cost: the documents are read one after another before the transaction, so a large
subtree takes seconds while the member waits; every document is read before any copy is built, so that each
block's new id is known to the links that name it, and they are held in memory until the copies are written; the
tree is read then too, so a page moved or put in the trash in those seconds is copied as it stood at the read,
and a page added then is left out; typing stored after a page was read is not in its copy; a top title past
500 characters is cut to the tree's copy before "(copy)"; the tree stays locked while the copies are written,
so other changes to the tree wait for it; the copy's history does not say where it came from.

**Rejected:** copying page by page, each through its own room (a failure half way leaves a half tree, and clearing
it is a deletion on doubt); the browser building the copies (it holds only the page it has open, D-022); copying
the history (the copy would list others' edits, and sealed objects cannot join a database transaction); copying
the pages in the trash (pages nobody sees would come back, or fill the trash with entries nobody made); copying
the page alone, as offidia's code does (the copy's sub-page blocks would open the original's sub-pages, so editing
"the copy" edits the original); copying the assets' bytes (the same bytes are the same asset).

## D-032. A page tells who edited it last, as the search index last read it (2026-12-24)

**Problem:** offidia shows under a page's title when it was last edited and by whom. Titus's tree tells when, as
the search index last read the page's history (D-018); nothing tells who.

**Decision:** The page names the author of the very edit whose time it tells: the last edit, a comment's apart,
that the index read, or its creator while the index has read none. A sealed run of edits keeps the author and the
time of its last edit that is no comment's, so the edit is named whether it is sealed or not.

| What | Behaviour |
|---|---|
| Who | the author of the page's last edit, a comment's apart, as the index read it — a few seconds behind typing |
| No edit read yet | the page's creator |
| An edit by the server (a restore, blocks moved in) | the member it was made for |
| A comment on selected text (D-035) | not an edit of what the page says: who and when stay as they were |
| After a rebuild of the index | every page named again from its history |

**Why:** one reading gives the time and the person together, so the two can never disagree; the index already
reads the head edit after typing pauses, so naming its author costs no write on the edit's own path. The cost: the
name is as late as the time, seconds behind; a page edited by two people within those seconds names the one whose
edit the index read.

**Rejected:** a column on the page written with every edit (a write on the tree's row for every keystroke stored);
reading the journal's head for every page on every tree answer (a lookup per page per answer, and a sealed head
would mean reading its object); naming everyone who edited the newest version (the history panel shows that; the
line under the title is one person, as in offidia and Notion).

## D-033. The app opens at the member's latest Recent page; no start page (2026-12-24)

**Problem:** offidia opens its start page, a page any editor marks with *Set as start page*. Titus's `/` showed an
empty column asking the member to pick a page from the sidebar.

**Decision:** Owner decision.

| When `/` opens | Behaviour |
|---|---|
| Recent holds a page | that page opens in place of `/`; Back goes to where the member was before |
| Recent is empty, or could not be read | the column as before: *Pick a page*, *No pages yet*, or the tree's failure |
| The open page was just trashed from the tree | the latest Recent page left opens: a trashed page is never in Recent |
| *Set as start page* | not offered |

**Why:** Notion and AFFiNE open where the member last was. Recent is already each member's own and kept on the
server (D-015), so every device opens the same page, and it is the page the member most likely wants. A start page
is one setting for the whole workspace in offidia's model; in a shared workspace one member setting it would change
where everyone lands. The cost: one Recent read each time `/` opens, even when the sidebar holds an answer, because
a cached answer may still name a page trashed a moment ago; a member who has never opened a page sees the column.

**Rejected:** offidia's start page as a workspace setting (one member's choice moves everyone); a start page per
member (a setting and a menu item for what Recent already gives); the tree's first page (a page the member may
never have read); the last page remembered in the browser (each device its own, as D-015 rejected for Recent).

## D-035. Comments live beside the page, not in it; a comment is its author's (2026-12-25)

**Problem:** members discuss a page's text in other tools, away from it. offidia keeps comments in the page's own
document, as personal notes without an author, and deletes a thread with its block.

**Decision:** Owner decision.

| What | Behaviour |
|---|---|
| A thread | stands on a block, or on the page as a whole; one level of replies |
| Where they show | 💬 and how many comments a block's open threads hold, in its right margin before ↩; a click opens them at the block, and so does Enter on it, reached by Tab as ↩ is; a discussion of the whole page stands under its title, begun by *Add comment* above it |
| All of a page's threads | *Comments* in the page's ⋯, with how many are open: the open and the resolved ones in the page's order, each leading to its place |
| The block or the text was deleted | the thread stands there under *The text was deleted*, with its quote, and can still be answered; the text back, the thread stands at it again |
| How one starts | the block menu's *Comment*, Ctrl+/, or Ctrl+Shift+M: on the caret's block, the caret's table, or the first block selected; 💬 on the format bar, or the same keys over selected text, comment on those words |
| Resolved threads | behind *Show resolved* in the same place, where they can be reopened |
| Search | a comment's words find its page as its text's do, open and resolved threads alike, a deleted comment never; the hit opens the thread (D-018) |
| A comment that could not be sent | stays in its field, which says why, and says so when this tab has no connection |
| A comment typed and not sent | kept in this browser for the member who typed it, through leaving the page, a reload and a closed tab; opening its field shows it |
| Who | any member starts a thread, replies, resolves and reopens; only its author changes or deletes a comment |
| A reply to a resolved thread | reopens it |
| Live | everyone with the page open sees a change at once |
| Deleting | nobody sees the comment again; a thread with none left is gone from sight |
| Moved to another page | the threads go along (D-022); one whose text was deleted before stays |
| A comment on selected text | in a text block or a table's cell; the text is marked in the page, for everyone; code, captions and the title take none |
| The text changed before the comment arrived | nothing is written; the member keeps what they typed and is told |
| Ctrl+Z after commenting | does not take the comment back: the mark is in nobody's undo |
| The history and *last edited* | a comment is neither a version nor an edit of the page (D-019, D-032) |
| Two threads on the same words | both marks stand, one inside the other |
| A mention in the selected text | marked whole |
| Commented words | lit while their thread is open; a click opens it at the words and leaves the caret there; a link or a mention among them keeps its own click |
| A resolved thread about words | the light goes; the thread is reached from its block's menu and from *Comments* |
| Commenting right after typing | waits until the typing is stored, for the words must be the server's too |
| Cut and pasted within the page | the thread goes along |
| Copied and pasted over all of its own words | the thread stays with the copy: the words it marked leave as the paste comes in, so it still stands in one place |
| Copied, duplicated, pasted into another page, exported | without comments |
| A version restored | leaves the comments as they are, and their places in every text that reads the same |
| A page in the trash | its threads can be read, nothing can be written |
| The text | plain, trimmed at both ends, 1 to 10 000 characters; a longer one is refused, never cut; one of characters that show nothing (whitespace, zero-width characters) is empty; a member named with `@` is shown by the name they have now (D-036) |

**Why:** the author of a comment must be the member who was signed in, and a document any member's browser writes
cannot vouch for that; restoring yesterday's text must not take back today's discussion. AFFiNE and Outline keep
comments beside the document for the same reasons. One exception to D-002: words under a member's name are changed by
that member only, for a sentence altered by another would still be signed by its author. The cost: a page's history
does not hold its discussion, and an export of the page does not either. A deleted comment keeps its row, as nothing
in the web deletes for good (D-002), but no screen brings it back. Changing a comment replaces its text: the earlier
words are not kept, and of two tabs of the author the last to save wins. A comment written in the moment its page
goes to the trash is kept and shows once the page is restored. The page's co-editing room only says that comments
changed and the browser asks the server again, so there is one answer to what a page's comments are. The mark is
characters of the text itself, so it moves with the text and merges with typing like the rest of it (D-005); it is
written by the page's room in the transaction that stores its thread, so neither ever stands alone. The cost: text and
mark can part — two people formatting the marked words at the same moment can drop it — and then the thread stands
under *the text was deleted*, with its quote. Whether a mark is lit is read from the thread, not written in the text:
resolving a discussion is no edit of the page. The page's own discussion is not on paper: a printed page is an export,
and an export carries no comments. A comment typed and not sent is kept in the browser, by member and field, since
what a member typed is never lost; the cost: it does not follow the member to another device, and a draft of a thread
deleted since stays in that browser unseen.

**Rejected:** comments in the page's document, as offidia's (no author to trust, and a restore rolls the discussion
back); deleting a thread with its block, as offidia does (a discussion lost with an edit); roles, or any member
editing any comment (D-002 has no roles, and a signed sentence is not a page's text); deeper nesting of replies
(offidia, Notion and Outline stop at one); positions kept beside the text (they need repair after every restore, split
and merge, and a wrong one points at the wrong words); the browser writing the mark as its own edit (a mark whose
thread was refused, a thread whose edit was, and a Ctrl+Z that takes the mark and leaves the thread).

## D-036. The Inbox tells a member of replies, of mentions and of their reminders, and of nothing else (2026-12-25)

**Problem:** a member who asked something in a comment learns of the answer only by opening the page again, and nobody
can call another member to a comment. offidia's inbox holds date reminders only, kept in one browser.

**Decision:** Owner decision (replies in one's threads and `@name`, in the sidebar, no e-mail).

| What | Behaviour |
|---|---|
| An entry | one comment by another member that is a reply in a thread where the member has a comment that still stands, or that names the member with `@`, in any comment, at once or added by a later edit; a member's name picked in a page's text (below); a reminder of a date in the text whose moment came (D-045) |
| Never an entry | one's own acts, but a reminder one set for oneself; a thread resolved or reopened; a comment deleted; a comment on a page one made; an edit of a comment that names nobody new |
| A mention | `@` in a comment's field lists the members by name or start of the e-mail; it shows the member's current name, so a rename shows everywhere |
| `@` in a page's text | lists people, then pages; a member picked is told, as below (*In a page's text*) |
| Where | a button at the top of the sidebar with the number of unread entries; it opens the list: *New*, then *Earlier*, the newest first, 50 at most; then *Upcoming*, the reminders still to come (D-045) |
| Opening an entry | the page, its thread open and in view, resolved threads and threads whose text was deleted included; the entry is read once the thread shows |
| Replying in a thread | reads every entry of that thread |
| *Mark all as read* | reads all entries told up to the newest one shown |
| The comment is deleted, or its page is in the trash | the entry is not shown and not counted; it returns when the page is restored |
| The block moved to another page | the entry leads to the page the thread stands on now |
| Kept | for good (D-002); past 50, *Earlier* entries are found at their threads |
| How fresh | at once in every tab with a page open; a tab without one asks when it is looked at again |
| E-mail, browser notifications, muting, following a page | none |

**Why:** an entry is a pointer to the comment, never a copy of its text, so an edited, deleted or moved comment is
right in the Inbox without repair. It is written in the transaction that stores the comment: a comment never stands
without its entries, and a refused one leaves none. An entry has a row of its own, not a query over comments, because
"read" is a fact per member and a mention added by an edit is new on the day of the edit, not of the comment. The cost:
one row per member told, kept for good. The page's socket carries the signal, since a page is open in nearly every tab;
the cost is that a tab standing outside any page waits until it is looked at. An edit, a delete and a page trashed or
restored signal everyone whose list they change.

**Rejected:** entries computed at each read (no place for "read", and a mention by an edit would be sorted into the
past); a copy of the text in the entry (shows what its author took back); a second socket or a timer for the number (a
second live channel for the rare tab without a page); telling the maker of a page of every comment on it (the owner
named two kinds; whoever wants them told writes `@`); an entry read by a click (a page that failed to open would lose
it); "seen" kept in the browser, as offidia does (each device counts again).

**In a page's text.** Owner decision.

| What | Behaviour |
|---|---|
| The chip | `<span data-person="<member uuid>">@Name</span>`, as offidia's; shows the member's current name; one unit under the caret; a person the workspace does not hold stays as its stored text |
| Who is told | the member picked in the `@` list, at the pick, by the member who picked; never oneself |
| Never told by | an undo or a redo, a version restored, a page duplicated, a block moved, a chip pasted: the name is there, nobody called anyone |
| Picked again in the same block | one entry a member and block: it is unread again, with the new time and author |
| The entry shows | while the block still holds the member's chip, once the index has read it: a few seconds after the typing pauses. A name picked by mistake and taken out at once is never seen |
| The excerpt | the block's text as it reads now, from the index |
| The block moved | the entry goes with it |
| Read | once the block shows after the entry was opened; *Mark all as read* |
| The call failed | tried again while the page is open; a refusal is said to the writer by name, refusals close together in one toast |
| The page closed, the tab reloaded or crashed first | the pick is kept in this browser under the member who picked, and sent by the next page that member opens there, for 7 days; a pick of another member stays for them; a refusal of such a late call is said to nobody, as the name may be gone by then |

**Why the pick and not the text:** the server could look for new names each time it reads a page after a pause. It
would then have to tell a new name from one an undo, a restore, a copy or a move brought back, forever, and it knows who
last edited the page, not who wrote the name: with two members typing, it would name the wrong one. The pick is the only
moment that has an author and an intent; AFFiNE does the same. What the text is good for is the other half: whether the
name still stands. So the row is written at the pick and shown through the index. The cost: a chip that reaches a page
by any other way tells nobody, and a pick is lost if the tab is killed while its call is under way, or if its writer opens
no page in that browser within 7 days. Kept in the browser rather than sent at the close, since a call at the close
dies with the tab and one made later in the name of whoever is signed in could name the wrong writer.

**Rejected:** new names found in the text after the typing pauses (an undo, a restore, a copy or a move would call
again, and the author would be guessed); telling once per member, page and block, ever (a table is one block, so a
second `@Ann` in another row a week later would be silent).

## D-037. *Export…* writes pages as they stand, and an archive whole or not at all (2026-12-25, amended 2026-12-27)

**Problem:** offidia's page menu exports a page, with its sub-pages if asked, as Markdown, HTML or PDF. In Titus a
page that is not open lives on the server, its pictures are uploaded files that open only for a signed-in member
(D-025), and its links name pages by id (D-034): written as they are stored, none of them works outside the app.

**Decision:** offidia's dialog; the owner's rule that a failure is shown, never a file that silently lacks something.

| What | The export |
|---|---|
| Where | *Export…* in a page's row menu in the tree, Favorites and Recent, and in the open page's `⋯`, beside *Copy as Markdown*; Ctrl+P still prints the open editor as it shows |
| Formats | Markdown, HTML; PDF through the browser's print dialog (*Save as PDF*): the page and its sub-pages as one document, each page on a new sheet, the tab named after the page while the dialog stands |
| Which pages | the page; with *Include sub-pages*, every page under it that stands at the press, in its order, a database's rows and the pages under them included; pages in the trash stay out; a row, a page under one and a template's page export as any page; a database's row templates stand under no page and stay out (D-060) |
| A database | its title and one table of all its rows in their own order and all its properties: the title first, then its first view's order of columns, the hidden ones last; no filter, sort or group; a cell as the app shows it, a link a link, a title leading to its row's page; in HTML and PDF its emoji above the title (a named icon is only the app's to draw, and is left out) and an option in its colours; beside it in an archive the same as `<name>.csv`, so a database is an archive even alone (a PDF has no CSV) |
| A database shown in a page | its title as a link, and under it the table of the block's first view: its shown columns, its saved filter and sorts, its groups, at most 1,000 rows then *N more rows*; a form the link alone; read once with the export's reads, a failure naming it (D-073) |
| A row | under its title, its properties that hold something, in the database's order: in Markdown a line each, `Name: value`, as Notion writes them; in HTML and PDF a two-column table before the text; a row exported alone reads its database for them, and fails naming it when that cannot be read |
| Worked-out values | a formula, a rollup, the other side of a relation and a relation's rows by their titles, in a database's table and CSV, a row's properties and a database shown in a page (its filter, sorts and groups too), worked out as the app works them out (D-057, D-061) at the moment of the export; a fault is an empty cell, never its words |
| The databases they read | each read once, its document and its rows, with the export's other reads and counted on its progress line, not among the 200 pages: the databases a relation names, and those further away a rollup reads, at most three away; one that cannot be read is named among what could not be read, and nothing downloads; one deleted for good reads as nothing related |
| Read back by an import | as plain values: into a new database a relation's titles become an options column and a figure a number, of a guessed type (D-051); into a database where the column's name is a formula, a rollup or an other side, the column is left out and said |
| How fresh | the page open in this tab as the tab holds it; every other at its newest stored edit, so every edit acknowledged before the press; edits unsent in another tab are not in it, and the dialog says so |
| Pictures and files | in one file: a link to the workspace's address, which opens for a signed-in member; with *Include pictures and files* (on by default): each uploaded file and each `data:` picture a file in the folder of its page, a picture shown from there; an `http(s)` picture stays a picture at its address, never fetched; a caption is a paragraph after its picture or file; in a PDF every picture is shown, an uploaded one loaded with the session, and a file is a link to the workspace's address |
| Links | to a page or block outside the export: the workspace's address; to a page of the export: a relative path to its page's file, in a PDF to the page inside it; to a block of one: in HTML and PDF to the block itself, which alone among the blocks carries an id, as do the headings a table of contents lists, its entries leading to them; in Markdown, which has no anchors, and for a block its page no longer holds, to the page's top; the same whether the link is a mention or a typed address of the workspace |
| Colours | a coloured block, table cell or words show in HTML and PDF in the light theme's colours, and are printed |
| One file or an archive | one page with nothing to fetch is one `.md` / `.html`; anything more is one `<title>.zip`, the page at its top, a folder beside each page for its sub-pages and files |
| Names | the title, made safe for every system's files and cut to 255 bytes; a clash in one folder, compared as Windows and macOS compare names (case and Unicode form folded), is numbered `(2)`, `(3)` …; a file named without an extension takes its type's (a picture's, a PDF's), and one without a name is `file-` and the first 8 hex of its id, the name its download takes too |
| A failure | every page and file is tried; if any could not be read, nothing is downloaded and the dialog names each one, a file with its page; a file the server answers with anything but its bytes is not read, nor is one this tab failed to upload; one this tab is still uploading is named apart, to be waited for; a PDF is not printed while an uploaded picture does not load, and is named the same way; any other picture that does not load is printed as a link to it reading its name, a `data:` one as its name alone |
| Limits | 200 pages, counted before any read, a database's rows and the pages under them among them, the dialog saying how many and, for a database, that its table and CSV hold every row without their pages; 1 GiB of files, counted byte by byte as they arrive, a file's announced size before its bytes, the reads under way stopped at once; past either, refused whole |
| Remembered | the format and the two boxes, in this browser |

**Why:** the browser renders the pages because it already holds the renderers the open page uses, so a page exports
the same from the tree as from its own menu; the server only reads documents, as the history already does. A page
is read at its newest stored edit because every acknowledged edit is stored (D-008): no reader can see more.
Addresses into the workspace keep a link alive for a member, where offidia, with no server, wrote the title as text.
A database exports as all its rows because they are what it holds: a view's filter is one member's way of reading it
(D-054), and a table missing rows looks complete; its CSV goes beside it because that is the form a spreadsheet and
an import read (D-051). A row's properties are lines of its text in Markdown because Notion writes them so, and an
import takes them back off it; Markdown has no place for an icon that an import would not read as part of the title.
An uploaded picture is a link and not a picture, because the session's cookie is `SameSite=Lax`: it travels with a
link a member presses, never with an `<img>` in a file opened from disk, which would show a broken picture; in an
archive it travels as a file beside its page, and shows. Names clash as Windows and macOS see them, because an archive
whose two entries unzip into one file loses one of them without a word.
An archive missing a page looks complete, so one failure stops the whole export. The PDF is the export's own HTML
printed by the browser, the one PDF writer every member already has; any picture but an upload, typed with the
workspace's own address too, may be gone for good, and stopping on it would leave the page never printable, while an
uploaded one fails only for a while. Only blocks a link leads to carry an id, so a file opened in an editor stays as
clean as before. The open
page's `⋯` opens the same dialog, so one path writes every format, and sub-pages and files are reachable from the
page too. The cost: every page not open is one replay of its history on the server; a large tree is read for seconds
while the member waits; the archive is held in the browser until it is saved; a picture on two pages is stored twice;
a download from the open page takes two clicks, not one; the PDF looks like the exported HTML, not like the editor,
and goes through the browser's print dialog.
Worked-out values go out because an archive is read away from the app, where an empty cell passes for no value, and a
shown database's view filtered by a formula would pass the wrong rows; they are worked out by the app's own order, so
a cell reads the same in the file as on the screen. The cost: every database a relation names is read whole, up to
10,000 rows, and a rollup three away reads three such databases, for one export.

**Rejected:** the server writing the files (the renderers twice, in TypeScript and Rust); a zip library (a stored zip
is a page of code); an archive with the pages that could be read and a list of the rest (it passes for complete
once the list is overlooked); links to pages outside the export as plain text (offidia's, which had no server); a
PDF made on the server by a headless browser (a heavy runtime on every install); the open page's own *Download as
Markdown*, *Download as HTML* and print rows beside *Export…* (two ways to the same file, and two looks of a print).

## D-042. The server reads the pages members bookmark (2026-12-25)

**Problem:** a bookmark shows a page's title, description and picture. offidia read them from the browser, which
most sites refuse to a page of another origin, so most bookmarks stayed bare; and a server that asks any address a
member types can be turned on the install's own network.

**Decision:** Derived ("never lose data"). The server reads the page and keeps its pictures as assets (D-025); it asks
only what the rule below admits.

| What | The contract |
|---|---|
| Ask | `POST /v1/api/links/preview` with the page's address, any signed-in member; a mutation, since it keeps pictures |
| Answer | the address as given; the title (300 characters) and the description (600), each one line; the picture and the icon as `asset:<id>`; each absent when the page does not say it |
| Read from | `og:`, then `twitter:`, then the page's `<title>` and `description`, the first of each; the icon from `rel=icon`, else `/favicon.ico`; addresses relative to the final address and `<base>`; the charset from a byte order mark, the header, then `<meta>`; a YouTube or Vimeo video through the service's own oEmbed address |
| Addresses asked | `http` and `https`, ports 80 and 443, no user or password; every address a name resolves to public (no loopback, private, link-local, unique-local, shared, multicast, documentation, benchmark, reserved or unspecified, nor these wrapped in IPv6); connected only to an address that was checked; at most 5 redirects, each checked the same way |
| Sent | no cookies, no referrer, no credentials, no proxy from the environment; a user agent that names the software, never the install |
| Bounds | 5 s to the page's answer, 10 s in all with the pictures and the wait for a turn; the page's first 1 MiB; a picture of 3 MiB, an icon of 256 KiB, neither past `TITUS_UPLOAD_MAX_MB`, else dropped; 8 reads at once in the server, 2 for one member |
| A picture | kept only when its bytes are a picture the server serves as one (ICO included); one that fails leaves the texts |
| Refused | `link_refused`: the address as written, or a redirect's, may not be asked, or previews are off; `link_unreadable`: no answer in time, an error, not a page, nothing in it, or a name leading to an address that is not public, answered as a name that does not exist, so nobody can ask which names stand inside |
| Off | `TITUS_LINK_PREVIEWS=false`: nothing is asked, every preview is `link_refused` |

**Why:** the server reads any site, where a browser reads only those that allow it. The resolver the connection uses
is the one that checks, so no second look-up can answer an address the check never saw, and a refused address is
never connected to: a refusal cannot tell whether something inside answered. Pictures are kept because a site's
picture moves or vanishes while the bookmark stays; kept as an upload they show like one and never leak the reader's
address. The cost: the install asks the public internet on members' behalf, from its own address; a site sees the
install's address, not the member's; each bookmark keeps up to two pictures for good; a page whose title lies past
its first mebibyte, or past the second the tokenizer may take, reads as having none.

**Rejected:** the browser reading the page (most sites refuse it); a picture linked at its address (it breaks when
the site moves it, and tells the site who looks); following redirects with the HTTP client's own policy (each hop
must be checked); a list of addresses allowed (every bookmark is to somewhere new); a proxy for previews (an install
that needs one turns previews off).

## D-045. A reminder is in the text, and the server tells it on time (2026-12-25)

**Problem:** a date in a page (D-044) may carry a reminder for one or more members. offidia keeps reminders in the
browser that set them and raises them only while that browser is open. In a workspace the members it names must be
told at the moment, with no page open, in all their tabs, and the reminder must follow its date as the text changes.

**Decision:** Derived (the editor behaves as offidia's; no e-mail and no browser notification, by D-036).

| What | Behaviour |
|---|---|
| Where it lives | on the date in the text: whom, 1 to 20 members; how long before; and the moment, computed by the browser that set it in its member's time zone |
| Told | each member it names has a new unread Inbox entry within about ten seconds of the moment, nobody needing a page open; their open tabs are told as for any entry |
| Set for oneself | tells oneself: it is no call by another |
| The date changed, taken out, or its block gone | the entry told is no longer shown nor counted, as a name gone from a text; a new moment is told when it comes |
| The page in the trash | not shown; it returns with the page, and one that fell due meanwhile is there, unread |
| The block moved to another page | the entry goes with it, and is not told again |
| The server down at the moment | told when it is back |
| A moment already gone when it came into the text (a page copied, a paste, an old version brought back) | tells nobody; one gone by at most two minutes is still told |
| One member named by two dates of one block for one moment | one entry |
| A moment no time zone could give for its date, or a reminder attribute missing or wrong | no reminder; the date stays |
| Still to come | each member's next 20 are listed, the soonest first |
| E-mail, browser notifications | none (D-036) |

**Why:** the text is the one place a reminder can live and stay right: a copy, a move, an undo, a restore and two members
editing at once carry it along with no second store to keep in step. The server reads it with the search index (D-018),
which already reads each page's text behind the edits, and keeps for each reminder the one fact the text cannot hold:
whether it was told. The moment is computed once, by the browser that set it, because a date is a wall clock's words the
same for every member (D-044) and the setter's 9:00 is the hour meant. Telling and clearing in one transaction tells
nobody twice or never, whatever stops in between. The cost: a reminder exists for the server only once the index has read
its page, a few seconds after the typing pauses; a copy of a page that holds a reminder still to come reminds again, from
the copy, and so does a copy made within two minutes after a moment; members of other time zones are reminded at the
setter's hour; a tick every ten seconds asks the database even when nothing is due.

**Rejected:** reminders kept in a table of their own, written by a call when one is set (two stores to keep in step
through undo, copy, move and restore); the moment computed by the server from the date (it would need each member's time
zone, and the date would mean a different hour to each reader); telling from the browser, as offidia does (nothing told
while no tab is open, and told once per open tab); a timer per reminder held in memory (lost at every restart).

**What the member sees.** Derived (offidia's lists, popover and *Upcoming*; its banner as the app's toast).

| Where | What the member gets |
|---|---|
| A date's popover | *Remind*: None, or how long before: with a time, at the time, 5, 10, 15 or 30 minutes, 1 or 2 hours, 1 or 2 days; a day with no time, that day, 1 or 2 days or a week before, at 09:00. Set, it names the member who set it; *Whom* ticks others, found by typing as in `@`, at least one and at most 20; beside it, when it will come in this browser's time |
| `@remind tomorrow 9:00`, `@напомни завтра в 9` | that date with a reminder at its time for the one who typed it, read in either language; the bare word offers today, tomorrow and next Monday |
| *Reminder* in the slash menu | tomorrow's date with a reminder for oneself, its popover open |
| The date | the bell and the accent colour while its moment is still to come; its title says when and whom |
| A moment already gone | said in the popover ("nobody will be reminded"), not refused |
| The Inbox | a reminder's row: a bell, *Reminder* and the date in the reader's words, the block's text; under *New* and *Earlier*, *Upcoming*, the member's reminders still to come, asked as the list opens, a row opening its block |
| A tab looked at | a reminder's entry that arrives says so in a toast with *Open*; several at once, one toast with their number and *Show*; never one that stood when the app opened, never twice; a hidden tab says it once it is looked at; of several tabs of one browser, the first to say it, the others not |
| A block's text the index answers (the Inbox, search hits, backlinks, the list of tasks) | each whole stored date in the reader's words. Not so a block chip's label: it is written into the text at the next edit, and one reader's "Tomorrow" would stay there for all (D-044) |

**Why:** a moment already gone is said rather than refused, since a date may rightly lie in the past and the member
learns at once why nothing will come; the server tells nobody of it either way. The toast is the app's one passing
message, and a member at work in another page still learns of the reminder without a browser permission (D-036). The
first answer a tab sees is what stood when it opened, so a reload never repeats what was already said. The tabs of one
browser share a short list of what one of them said, so a member with several open hears it once; a browser that
keeps no such list says it in each tab rather than in none. The cost: two browsers, or two tabs asking at the same
instant, each say it; the dates of an excerpt are found by their stored form, so a date typed by hand in that form
reads as one too.

**Rejected:** offidia's banner over the page (a second channel beside the toast, and it stays until dismissed); refusing
a moment gone by (a date in the past would look broken).

## D-046. Tasks are the to-dos of every page, not a second store (2026-12-25)

**Problem:** members want one list of what is to be done across the workspace: whose it is, by when, and a tick that
counts. offidia builds its task list by scanning every page held in the browser; Titus keeps one document per page on the
server and loads none of them to draw a list.

**Decision:** Derived (the editor behaves as offidia's).

| What | Behaviour |
|---|---|
| A task | a to-do block with some text on a page outside the trash |
| Its day | the first date in its text (D-044) |
| Whose it is | the members its text names with `@` |
| Open ones | by day, the earliest first, a day before that day's hours, those with no day last; then by page title and place in the page |
| Ticked ones | the latest edited page first, then by page title and place |
| Narrowed | to the caller's own, and to a page and the pages under it; 1 to 5 000 at a time, with how many there are in all |
| Fresh | as the search index last read the pages, a few seconds behind the typing; a tick from the list shows in the next list at once |
| A tick from the list | one edit of the page by the member who ticked, in its history and in every open copy of it, as a tick in the page is; Ctrl+Z in the page does not take it back (D-006: undo is of what one did in that editor), a second click in the list does |
| Refused | a block that is gone or no to-do, a page in the trash, a locked page (D-039): the list is no place to notice a lock from |
| Already so | answered, nothing written |

The member meets the list on the Tasks page:

| What | Behaviour |
|---|---|
| Where | *Tasks* in the sidebar under *Library*, at `/tasks`; the topbar says *Tasks* |
| Shown | *Mine* or *All* (this browser remembers; *All* at first), and *Open* or *Done* |
| Open ones | under Overdue, Today, Next 7 days, Later, No date, cut by this browser's day and moving when it changes; an empty section left out. Ticked ones: one list |
| A row | a tick box, the text, its day in words (danger colour once gone by, as a date in the page), the people it names, the page's icon and title; the day is said once, beside the text and not in it, every other date of the text in words |
| Opening a row | the page at the block; with a modifier or the middle button, in a new tab |
| A tick | at once; the row stays where it stands, struck, until the list is asked again, so a wrong click is taken back in place; a refusal puts it back and says why |
| More than are shown | *Show more*, asking for 500, then 2 000, then the 5 000 a list answers; past them a line says that the first 5 000 are shown and that ticking some off reaches the rest; how many there are in all |
| Nothing | a sentence saying how a task is made |
| Fresh | asked again when the tab is looked at, and every 30 s while it is visible |
| Keys | the arrows, Home and End walk the rows, Space ticks, Enter opens |

**Why:** the to-do in the text is already the task: its text, its date, its people and its tick travel through copy,
move, undo, restore and two members editing at once with nothing to keep in step. The search index (D-018) already reads
every page's text behind the edits, so it keeps each to-do's tick and first date, and one read of it answers a list. A
tick goes through the page's own room so that what the page holds at that instant decides, never a row that may be
seconds old: the block may have just been removed, turned into a paragraph, or the page locked. The cost: a task typed a
moment ago appears only once the index has read its page; a list's order by title is the tree's title folded to lower
case, not a language's alphabet; ticking from the list loads the page into the server's memory when nobody has it open.
A list stops at 5 000: the steps grow so that the first answer is as quick as ever and three presses reach the end,
and past 5 000 rows a list is no longer read row by row; the cost: in a workspace with more open tasks than that, the
rest are reached only by ticking some off, for the page offers no narrowing to one page.

**Rejected:** a table of tasks written beside the pages (two stores to keep in step through every edit, undo and restore,
and a second truth for the tick); reading every page's document for each list (a load per page per request); a tick
written into the index alone (the page would not hold it, and the next read of the page would take it back); letting the
list tick a locked page (the lock is against accidents, and a list click is the easiest one); a ticked row leaving the
list at once, as offidia's does (a wrong click would send the to-do out of sight); offidia's grouping by page (a day
answers "what now", and the page stands on every row).

## D-047. A page's tags are the page's own words (2026-12-25)

**Problem:** members mark pages with words of their choosing (a project, a state) and want every page that wears one,
as offidia's tags give them. offidia keeps a page's tags as a list on the page and builds the workspace's list by
scanning every page it holds; Titus keeps one document per page on the server, and two members may tag one page at once.

**Decision:** Derived (the editor behaves as offidia's).

| What | Rule |
|---|---|
| Stored | one entry of the page's own fields a tag (D-039): `tag:<key>` holding the name |
| Name | offidia's: control characters and runs of blanks become one space, trimmed; leading `#`s and `/`s go; at most 60 characters; `/` splits levels, the blanks around it and empty levels go; empty: no tag |
| One tag | two names differing only in case: the key is the name in lower case, by Unicode's full mapping |
| Read | the key is computed again from the name stored; a value that is no string, or whose name cleans to nothing, is no tag; of two entries giving one key, the first stored stands |
| Many | at most 50 a page, the first 50 by key; shown by key |
| Within | `a/b` stands within `a`; `ab` does not |
| Search | `tags`: the page wears every one, itself or one within it; `withoutTags`: none of them, nor one within; at most ten of each, more refused as `too_many_tags`; a word of the query found in a tag's name finds the page as a word of its text does, and names no block |
| The workspace's tags | every tag a standing page wears, by key, in the form most pages wear it (the first by character code among equals), with how many wear that very tag; at most 2000 |
| Fresh | as the search index last read the pages, a few seconds behind the typing (D-018) |
| A copy, a version, a restore, the trash | carry the tags, as every field of the page |

| Where | What the member gets |
|---|---|
| Above the title, on hover | *Add tag* after *Add cover* while the page wears none: it opens the row and its picker; the row goes again if nothing was picked |
| Under the title | the tags as pills in key order, each with `×` on hover, and *+ Tag*; a press on a pill opens the search on `#tag` |
| The picker | *Find or make a tag*; the workspace's tags not worn here, ranked as offidia ranks them (equal, then starting with the words, then a level or a word starting with them, then holding them; the shallower, the more worn, then by name), each with how many pages wear it as the index last read them; *Make "name"* when no tag has that key; a pick takes the name the workspace already writes, and one made before the list answered takes it once it does, unless changed meanwhile; the picker stays open; ↑/↓, Enter, Escape; Backspace in the empty field takes the last tag off; at fifty it says so |
| Colour | one of offidia's eight, drawn from the key: the same tag wears the same colour everywhere, and no colour is stored |
| Ctrl+Z | each tag put on or taken off is one step |
| Locked, in the trash, in a version | the pills alone; a press still searches |
| The search dialog | `#name`, `#"two words"` and `-#name` in the query are tags to wear or not, taken out of the words; a `#` with no name yet narrows nothing; more than ten of a kind says so; *Tags* in the filter bar lists the workspace's tags, and a pick puts its token in the query or takes it out; a hit shows up to four of its tags |
| *In current page* | a token is a plain word |
| HTML and PDF export | the tags in one line under the title; Markdown: none |

**Why:** the page's own fields are where its look already lives (D-039), so a copy, a version, a restore and the trash
carry the tags with nothing written for them, and a tag goes into history and undo as any edit does. One entry a tag
because the map merges entry by entry: two members tagging at once each write their own key, both kept. No list of
tags is kept apart: a tag is there while a page wears it, read from the search index that already reads every page
behind the edits, so there is nothing to rename, delete or keep in step. The cost: the list and the filters are a few
seconds behind the typing; a tag exists only while some page wears it; renaming a tag everywhere means editing every
page that wears it; lower case is Unicode's, not a language's (a Turkish `I` lowers as an English one). The
workspace's list is asked when the picker or the search opens, never while a member types, and it is a few seconds
behind. The list does not say whether it counted the open page, so its counts are shown as they came: a tag taken off
in the seconds before may count this page once more, where taking the page out on a guess would undercount a tag put
on just as wrongly.

**Rejected:** a table of tags with ids that pages point at (a second store to keep in step through copies, versions,
restores and two members editing at once, and a tag that outlives its last page); the tags as one list value in the
page's fields, as offidia stores them (of two members tagging at once, one loses their tag); a key kept in the case it
was typed (`Work` and `work` two tags); a colour chosen and stored for each tag (a second thing to keep in step, and a
peer's value reaching a style); offidia's half-typed match of `#pla` against `plan` in the search (the server matches a
tag or the tags within it, and a prefix would narrow by tags nobody meant).

## D-050. A template is a page outside the tree (2026-12-25)

**Problem:** members start the same kinds of page again and again (meeting notes, a plan, a journal) and want to start
them from a ready shape, their own or one the app brings, as offidia's page templates give them. offidia keeps each
template as a copy inside its one document and edits it in a temporary page saved back over it; in Titus every page is
its own co-edited document (D-008), so two members editing a template that way would edit two copies, and the last
save would drop the other's work.

**Decision:** Owner decision. A template is an ordinary page that carries a mark and stands at no parent, outside the
tree. It is written, co-edited, versioned, commented and trashed as any page; using it is the copy of a page with what
stands under it (D-030).

| What a member does | What happens |
|---|---|
| *Save as template* in a page's ⋯ or its row menu in the tree | a copy of the page with every page under it that stands becomes a template, titled as the page; the toast's *Show* opens *Page templates* |
| *Templates* in the workspace menu, *New page from template…* in the tree's *Pages* menu or a row's menu | *Page templates*: *My templates*, then *Built-in templates*, one field searching both; from a row, *Create under "<page>"* is ticked, else it names the open page unticked |
| *Create page* on a template | a page made from it, with the pages under it, at the top level or last under the ticked page, opened |
| *Create page* on a built-in | a page with its content in one request, opened |
| *Edit* | opens the template's page, edited as any page, by anyone at once |
| *Delete* | the template and the pages under it go to the trash, with the toast and *Undo* trashing a page has |
| *Copy and edit* on a built-in | it becomes one of *My templates*, opened |
| *New template* | an empty template, opened with its title selected |
| Opens a blank page (one empty line or none, whatever its title) | under the line: *This page is empty…* with up to five templates, ours first, and *More templates…*; a pick writes the template into this page; the hint goes at the first character anyone types, and never takes the caret |
| Writes a template into a blank page | its blocks as one edit everyone on the page receives; its title, icon, cover and look only where the page has none; its tags beside the page's; the pages under it copied under the page |
| Someone types in or locks the page while it is being filled | the fill is refused and said; the sub-pages already copied for it go to the trash, from where anyone can restore them; nothing is deleted |
| Opens a template's page | above the title, *This page is a template…* with *Use*; the breadcrumbs read *Templates / <name>*; no ☆, no *Save as template*; no blank-page hint |
| Moves a template under a page | it becomes an ordinary page there; moved within the top level, it stays a template |
| Duplicates a template | the copy is a template |
| Restores a template from the trash, where it is marked *Template* | it comes back a template |

| What | Rule |
|---|---|
| Built-ins | *Meeting notes*, *To-do list*, *Journal*, *Project plan* (its tasks as to-dos, no board and no sub-page), *Weekly plan*; written in the member's language at the moment of use, today's date as a date chip (D-044) |
| The lock (D-039) | a template, and a page made from one, start unlocked; a duplicate keeps the lock |
| Where it is not | the tree, search, Recent, favourites, the Inbox, reminders told or upcoming, tags, tasks, backlinks and the editor's *Move to* leave out a template and every page under it; a reminder in a template shows in no Inbox |
| A link inside a template to its own block | answers as it stands, as in any page |
| Limits | a save, a page made from one and a fill copy at most 200 pages and 64 MiB of documents at once, as a duplicate; past that, refused whole |
| Who | any member (D-002) |
| A row template (D-060) | a template that names a database: made, listed and used from that database's *New*; its page says whose it is and shows the database's properties; left out of *Page templates*, and a row's blank-page hint offers its database's templates instead |
| Later | *Template* as a row of the slash menu, writing one where the caret stands; *Reading list*, with databases |

**Why:**
- A page is already everything a template needs: one editor, live co-editing, history, comments, the trash. A second
  store would need its own editor, its own history and a "save back" that loses one member's edits to another's.
- Using a template is a copy, which D-030 already makes whole or not at all, links within the set re-pointed, so a
  page made from a template stands on its own and a later edit of the template never reaches it.
- The pages a template holds stay out of every list that shows pages to read, so a template neither clutters the tree
  nor shows its placeholder words in a search, a task list or an Inbox.
- A blank page is the moment a member wants a shape; offering it there costs one line and leaves the page as it was.
- Built-ins are written by the browser, so they speak the member's language and carry the day they are used. The
  cost: a built-in cannot be changed in place; *Copy and edit* makes it ours.
- The cost: templates are found only through their dialog, the breadcrumbs and the trash, not the tree; a template
  saved from a page is a copy that does not follow the page; and the fill that a member's typing overtakes leaves its
  copied sub-pages in the trash for someone to clear.

**Rejected:**
- offidia's copies inside the document with a temporary editing page: two members would edit two copies of one
  template, and saving one would discard the other.
- A table of templates apart from the pages: a second editor and a second history for what a page already is.
- Templates in a folder of the tree: every list of pages would show them, and their placeholder words would turn up in
  search, tasks and reminders.
- Built-ins stored on the server: one language and one date for everyone, and a store to keep for text the app ships.

## D-051. An import is read in the member's browser and written page by page (2026-12-25)

**Problem:** members arrive with notes kept elsewhere: folders of Markdown, Notion's exports, Obsidian's vaults,
tables as CSV. offidia read them into its one document and took them back with one undo. Titus keeps each page on the
server, one document each with its own history (D-007, D-014), and uploaded files apart from pages (D-025), so an
import is many pages and files written over the network, any of which may fail.

**Decision:** Owner decision (asked for after D-001 had it not planned); the owner's rule that nothing is dropped
unsaid.

| What | The import |
|---|---|
| Where | *Import…* in the workspace menu: *Choose files…*, *Choose a folder…*, or files and folders dropped on its dialog; files dropped on a page keep doing what they did |
| Read | Markdown and text (`.md`, `.markdown`, `.txt`), HTML (`.html`, `.htm`), CSV and TSV; a zip of them, Notion's export split into several zips included; a folder, an Obsidian vault included |
| Where it lands | at the top level or under the page open when the dialog opened, after the pages already there; more than one top page lands under a new page *Import <name>, <date>*; a single top page lands alone, with its sub-pages |
| Pages | one file one page; the folder `Name/` holds the sub-pages of `Name.md`; a folder with no file of its name is an empty page; the one folder around everything is no page; Notion's 32-hex ids leave the names; sub-pages stand in the order their parent links them, then by name, numbers sorted as numbers |
| One page or two | Notion's several forms of one page (its Markdown, its HTML, a table's view and its `_all` file) are one page, the others named as duplicates; two files a person named alike in one folder are two pages |
| Title, icon, tags | the first `# ` heading or front matter's `title`, else the file's name; front matter's `tags`, and a vault's `#tags`; Notion's page icon; a title past 500 characters is cut, and stands whole as the first paragraph; past 50 tags, the rest are named |
| Front matter | its other keys stand as a code block at the page's end |
| Links | a relative link or a wiki link (`[[Note]]`, `[[Note\|words]]`) to an imported page becomes a mention of it; a wiki link that finds none stays as typed, a relative link keeps its words and is named |
| Obsidian | `![[picture]]` is its block; `%%comments%%` stay as typed; callouts are quotes, `==highlights==` plain text |
| Pictures and files | each one a page shows is uploaded once, one at a time, at most the install's upload limit a file (D-025); one missing, past the limit or refused leaves its name in its place, and is named |
| CSV and TSV | a database (D-052): the first row names its properties, each one's type guessed (D-053); the column named *Name* or *Title*, else the first, gives the rows' titles and the title column its name; a page under the table whose title is a row's is that row, with its text and sub-pages, and its property lines that repeat the row go; a page under it that is no row's is a row after them, with no values; a cell is a value, never a link; a link to the CSV leads to the database; the page an export of a database writes beside its CSV, that same table and nothing else, gives the database its title and icon and is no page of its own; a file of names alone is a database with no rows |
| A table's limits | 10 000 rows a database (the pages under the table counted), 100 properties, 500 options a property, a text's and a title's length: what fits is made, a text cut to its limit; the rest is named by the table's path, one line a reason and column, with how many rows or cells |
| A large page | made with its first part, the rest written after it in order |
| Limits | a zip of at most 20 000 files and 4 GB unpacked, refused whole past either; a text file past 64 MB is not read, its page stands empty and is named |
| While it runs | one import at a time; *Work meanwhile* folds it into a bar in a corner, which opens it again; leaving the tab asks first |
| The network | a request whose answer is lost is sent again a few times, then the import stops; a page sent twice is one page; a further part of a page is never sent twice blindly: the page is read back first, and when that cannot tell, the import stops and names the page as perhaps cut short |
| Refusals | a page the server refuses is named with the server's code, and so is every page under it, never made elsewhere; the rest go on; so does a page the server keeps failing on; a table's rows are made at most 200 a request, and a request refused is named with the server's code and how many rows it cost; a database full ends its table's rows |
| *Cancel* and a stop | *Cancel* stops after the page under way; a cancel and a stop leave what was made standing; the outcome offers *Move to trash* for it, with the toast's *Undo*; nothing is deleted |
| The end | how many pages of how many were made, a table's row counting as a page; every file and page not imported or not whole, with its path and why; *Open* |
| Later | Word, Evernote, the Notion API, Obsidian's bases and canvases, offidia's own documents; callouts and highlights as such; pictures made smaller on the way; a preview of what was read |

**Why:** the browser already holds the editor's Markdown and HTML readers, which a paste uses, so an import reads as
a paste does, and nothing but the files the pages show leaves the member's machine; the server only makes pages, as it
already does for a copy. Each page's id is drawn before any is made, so a link between imported pages is written right
the first time and a page sent again after a lost answer makes nothing new. A page is made whole with its content or
not at all, so a failure costs a page, not a half page; the import as a whole is no transaction, because thousands of
pages and gigabytes of files are no single request, and the outcome names what is missing instead. One page holds the
import, so taking it back is one trash, which keeps it restorable, where offidia's one undo had a single document to
undo. Uploads go one at a time so that one file's bytes are held beyond what the browser keeps on disk. The cost: the
tab must stay open while it runs; a large import takes as long as its requests one after another; a page written in
parts is several edits in its history; a link from a page made to one refused later names a page that does not exist;
one row the server refuses costs the rows sent with it; the uploaded files stay for good, even when the import goes to
the trash (D-025); a stopped import is not resumed, and choosing the files again imports them anew beside what stands.

**Rejected:** reading on the server (a second Markdown and HTML reader beside the editor's paste); the whole import in
one request (a body past any limit, one failure losing everything, no progress); taking an import back by undo
(offidia's, over one document; here undo is each page's own); uploads in parallel beside the editor's (more files held
in memory at once for little gain against one server); offidia's box for keeping front matter (it is always kept, as a
code block, since nothing else on a page holds it).
