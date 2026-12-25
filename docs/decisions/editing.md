# Decisions: editing

## D-004. The editor is offidia's, ported, not replaced (2026-12-17)

**Problem:** co-editing is easiest on an editor built for it, and offidia's is not: a block's text is one HTML string.

**Decision:** Owner decision. offidia's editor is ported to Svelte as it is: its block model, its handling of keys,
caret and paste, its menus and its look. Its tests are the specification of that behaviour.

**Why:** the behaviour of the editor is the most valuable thing in offidia, and the alternatives are neither as
good-looking nor as ergonomic. The cost: Titus maintains its own `contenteditable` editor.

**Rejected:** ProseMirror with Yjs (co-editing for free, but another editor's behaviour); BlockSuite (the same
loss, and it is not Svelte).

**Departures:** where offidia leaves an edit to the browser and the browser would lose or double what a member typed,
Titus does it itself.

| What the member does | What happens | What the browser does |
|---|---|---|
| Cuts words selected across several blocks | each block loses exactly the words the clipboard got, in one undo step; a block between the first and the last goes with its words unless something of its own stays (a child not selected, one under a closed toggle); a caption or a cell is emptied; nothing is joined; a read-only block keeps its words and the clipboard leaves them out; the caret stays where the selection began | deletes only the part in the block the selection began in, while the clipboard holds every block's: a paste puts the rest in twice |
| Drags selected words to another place in the page | they leave their place and go in as a paste of them would, their formatting, equations, dates and comments' marks with them | Chromium writes them back as computed styles: the bold is lost |

## D-005. Two people in one block merge by character (2026-12-17)

**Problem:** with a block's text as one string, the later of two concurrent writers erases the other's typing.

**Decision:** Owner decision. A block's text stays the HTML string the editor works on, and is kept in a mergeable
text: an edit is sent as the difference between the old string and the new, so concurrent typing in one block is
kept on both sides. The result passes the same sanitiser as pasted text.

**Why:** the editor does not change, and the one real weakness of block-level co-editing goes. The cost: two people
changing formatting at the same place can produce markup the sanitiser has to repair, and the caret has to be put
back when someone else's edit lands in the block being typed in.

**Rejected:** the whole string, last writer wins: simplest, and loses typing on every keystroke of the other.

## D-006. Undo is each person's own (2026-12-17)

**Problem:** offidia undoes by restoring a snapshot of the whole document, which would undo the others' edits too.

**Decision:** Derived (never lose an edit). Undo and redo take back only the edits of the person pressing the key.

**Why:** for one person alone it behaves as offidia's; with two, nobody's work is undone by somebody else.

## D-007. Every edit is kept; history reads as versions (2026-12-17)

**Problem:** offidia keeps whole-page snapshots and thins them out by itself; Titus must not delete on its own.

**Decision:** Owner decision. Every edit is kept with its author and time and is never removed automatically. The
history of a page shows versions the way Notion does: edits grouped by a pause in editing and by who took part. A
version can be opened, compared with the present and restored; restoring adds a new version and removes none. Only
the maintainer's tool shortens history.

**Why:** with every edit kept, a finer view (any moment inside a version) can be added later without changing what
is stored. The cost: storage grows with every keystroke until the maintainer prunes.

**Rejected:** snapshots at intervals: what happened between two of them is gone for good.

## D-008. An edit is stored before it is acknowledged; old edits move to S3 (2026-12-17)

**Problem:** page data belongs in S3, but S3 cannot append, and edits arrive many times a second.

**Decision:** Derived (never lose an edit). An edit is written to PostgreSQL before the client is told it was
taken. The older part of a page's edits is sealed into immutable objects in S3; PostgreSQL keeps their index and
the newest edits.

**Why:** a restart or a crash loses nothing that was acknowledged, and the database does not grow with the history.
The cost: a page is loaded from two places.

**Rejected:** edits held in memory and flushed to S3 at intervals: a crash loses the interval.

## D-009. One server process, one workspace (2026-12-17)

**Problem:** co-editing needs everyone on a page to meet in one place.

**Decision:** An install runs one server process and holds one workspace; the people on a page meet in that
process's memory.

**Why:** a team's workspace fits one process, and a second one would need a broker between them. The cost: no
horizontal scaling and a short interruption on restart, during which clients reconnect.

## D-011. A page's blocks are ordered by position, not by an array (2026-12-17)

**Problem:** a page's blocks need an order that survives simultaneous edits: one person may be moving a block
while another is typing inside it, and two people may insert at the same place at the same moment.

**Decision:** The page keeps its blocks in a shared map keyed by block id — a flat list with indent, as
offidia knows it, no nested children — and each block's text lives in a mergeable text. The order comes from a
fractional position key stored on each block, equal positions broken by id; a move rewrites only that key, and
an insert gets a key drawn between its neighbours'.

**Why:** a move never touches a block's text, so it cannot lose the typing that lands in the moved block at the
same time, and two inserts at one place settle to a single order on every machine.

**Cost:**

| What happens | What the people see |
|---|---|
| Two people insert at the same place at the same moment | Each new block gets its own key, drawn with a random tail, so they land side by side in one order. Two blocks share a key only through someone's own data or a repaired key; the next change that places a block then rewrites their keys — which can take back a move one of them made in between |
| Keys grow longer when blocks keep landing between the same two neighbours | Nothing; the document grows by a few bytes per block |
| Two people indent a parent and its child at once | The child can end up two levels deeper than its parent, and stays there until someone fixes it |
| Someone changes a block's type while another types in it | Every block carries its one shared text from birth, and a change of type between rich text and code only removes formatting tags, so the typing survives it in place and two people changing the same block at once do not duplicate it; a change to a type that shows no text keeps that text in the document, out of sight — a picture or a file shows it as its caption (D-026) |
| One person changes a block to code while another changes it to a rich type, at once | The text survives; when the rich type wins, the formatting the change to code removed (bold, links) is gone from the block, and only the page's history still holds it |
| Someone deletes a block | The block stays in the page's document, marked as deleted; nothing in version 1 ever removes it, so a page's document only grows |
| Someone deletes a block that has children | The children stay and attach to the block above |
| One person merges a block into the one above (Backspace at its start) while another is still typing in it | The merge copies the text it saw; what the other person types after that lands in the deleted block and does not show. Nothing is lost: the page's history holds it, and the merging person's undo brings the block back with it |

**Rejected:** a shared array: an element cannot be moved, only removed and reinserted, which drops the text
carried by the removed element and so loses typing made at the same moment; nested children arrays: not
offidia's model, and a move across parents loses concurrent typing the same way.

## D-013. The tab sends only what the room lacks, and splits a large rejoin (2026-12-17)

**Problem:** an edit made in a tab must survive a dropped connection, a server restart and a long outage, but
after a connection ends with an edit unacknowledged, the tab cannot know whether the server stored that edit:
the server stores before acknowledging, yet it can die between storing and closing the line. And the tab must
not turn that safety into noise: an open that stores nothing must store nothing, and an afternoon of small
offline edits must not be lost for being large together.

**Decision:** Derived (never lose an edit). The shared document in the tab is the truth, and the tab keeps its
own updates — every local edit it has made — until the server answers that it stored them. After every
handshake the server states what the room holds, and the tab sends only what the room lacks: nothing when the
room already holds everything the tab has (every clock and every deletion of it), otherwise the difference as
one update; and when that difference is over the server's 1 MiB limit — an afternoon offline — the kept
updates go in the longest runs that fit the limit, one run per answer. At most one update is in flight at
a time, and the next goes only when the server answers that it stored the last.

**Why:** the rule needs no knowledge of what the server kept — resending bytes it already has is harmless,
which Yjs absorbs. The cost, in full: a reconnect may send bytes the room already stored, which Yjs ignores;
a **single** local change over the server's 1 MiB limit, which nothing can split, stops the tab `refused` —
the edit stays in the open tab and a reload loses it; and closing a tab whose edits have not all been
answered loses them, as nothing is kept outside the tab. What the tab shows is exactly this contract:

| Status | What it means |
|---|---|
| connecting | opening, or waiting for the room to state what it holds |
| synced | live, and nothing waits to be stored |
| saving | live, and an edit is in flight or queued behind one |
| offline | between attempts, and how long the next wait is |
| signed-out | stopped: sign in again |
| gone | stopped: the page is in the trash or deleted |
| refused | stopped: the server will not take these bytes, or they are over a limit |

**Rejected:** a fixed check for an empty difference: an update's difference against the room's state always
carries the page's whole set of deletions, so every page that ever had one would store an edit on every open
and every reconnect, readers included, and each would be kept as history. Refusing every rejoin whose
difference is over 1 MiB: an afternoon of small edits, large only together, would stop the tab and a reload
would lose it.

**The page in the browser.** The page shows one quiet status line above the title, and the tab's own title
follows the document's. The editor appears only once the room has first spoken — an empty editor that fills
in a second later invites typing the page again — and from then on it stays shown whatever the status.
Unsaved edits — ones the server has not yet answered that it stored — make leaving warn: closing or
reloading the tab answers with the browser's own native question, an in-app turn to another page with a
yes-or-no prompt; a hash or query change within the page asks nothing. A refusal always counts as unsaved:
the tab holds something the room will not take. Only the statuses that need the reader (offline,
signed-out, gone, refused) are announced to a screen reader; saving and saved change on every keystroke.

| Status | What the page shows | Leaving with unsaved edits |
|---|---|---|
| connecting | *Connecting…* | warns |
| synced | *Saved* | stays quiet |
| saving | *Saving…* | warns |
| offline | *Offline. Edits are kept in this tab while it stays open.* | warns |
| signed-out | *Signed out. Sign in in a new tab, then reconnect.* — with a sign-in link opening a new tab back to this page, and a reconnect button | warns |
| gone | the banner with *Restore* while the page is in the trash; this line only when it is deleted for good | warns |
| refused | *The server refused an edit (code …). It stays only in this tab: copy what you need.* | warns |

Reconnecting after a sign-out resumes the same connection's state: every edit it kept stays kept and
unsaved until stored, so a rejoin over the limit still goes in runs. A fresh connection would know only
the document's difference, and one over the limit would be refused. When a socket closes before it ever
opened, the reason is asked of one plain direct call to the page list,
never from the page's shared query cache: a cached query failing with "the session is gone" makes the
session gate take the page down — and the tab's unsaved edits with it. The cost, in full: nothing is kept
outside the tab, so closing a tab past the warning loses every edit still unsaved at that moment.

## D-016. Menus typed into from the editor are the menu kit's keyboard mode (2026-12-18)

**Problem:** the slash menu, and later the block command, the page-link and the emoji menus, filter as you type
in a block: the caret must stay in the block while the arrows, Enter, Tab and Escape drive the menu.

**Decision:** the menu kit has offidia's keyboard mode: the menu leaves focus where it is, the editor hands it
its keys first, and the kit keeps the highlighted row itself. It is drawn in the same popup as every other menu.

**Why:** offidia's rules come with it as they are (one menu at a time, a refill without the opening motion, "No
results", Tab picks), and every menu shares one look, one placement and one set of closing rules. The cost: the
kit, not the UI SDK, keeps the keyboard highlight, and the block does not yet point screen readers at the active
row.

**Rejected:** the UI SDK's Trigger Menu (it reads one text field through an adapter, while a page is one editable
per block; an unmatched query closes its list; it is a second popup beside the one-menu store); the listbox's
virtual focus (focus stays on the list, not in the block); the SDK menu's own items (a hover moves focus into the
menu).

## D-017. The slash menu departs from offidia where the owner chose (2026-12-18)

**Problem:** the slash menu is offidia's (D-004), and in places offidia's goes against what Notion, AFFiNE and
Outline do: where `/` opens it, how its matches are ordered, and what it offers.

**Decision:** Owner decision. The slash menu is offidia's, except:
- `/` opens it anywhere in a text block, after a letter and inside a URL too; Escape closes it and leaves the
  `/`. Code blocks and the page title never open it, nor does a `/` typed inside an input method's composition.
- Spaces inside the query keep it open, as in offidia, but a space right after the `/` closes it.
- Moving the caret, by a key or without one (a touch trackpad, an IME arrow, a drop), closes it. offidia keeps
  it open and rebuilds the query up to the caret, so a pick could delete text the user never typed after `/`.
- With a query, the matches form one list ranked by how well they match: the exact label, then a label that
  starts with the query, then a word of the label that does, then an alias or keyword that does, then the query
  anywhere; ties keep the menu’s order. With no query, the sections show in their fixed order.
- Notion's documented aliases are typed as in Notion: `plain` for Text, `#`, `##`, `###` for the headings.
- The slash menu also offers block actions (Duplicate, Delete, Move to, Turn into), as Notion's does; they come
  with the block menu.

Tab picks the highlighted row, and *No results* stays until the fourth input that finds nothing, as in offidia:
the other editors disagree among themselves there.

**Why:** the menu is one `/` away wherever the writer is, as in Notion and AFFiNE; the cost is an Escape when a
`/` in `and/or`, a date or a path is followed by a word that matches a row. A space right after `/` is someone
writing a slash, and without that rule a stray Enter in `a / b` turned the block into whatever matched `b`.
Ranking puts the row typed out in full at the top as the list grows with colours, actions and media; the cost is
rows that move as one types. Actions in the menu save a trip to the block menu, at the cost of two lists of the same
actions kept in step. The order of the ranking is fixed and readable, so a row's place can be told from its
words.

**Rejected:** opening only at the block's start or after whitespace (offidia; Outline also after `(` and `+`);
opening on a `/` an input method commits (AFFiNE): Titus's languages type `/` without one, and browsers order the
end of a composition differently; closing on any space (Outline's block menu, AFFiNE): multi-word labels such as
*Toggle heading 1* could not be typed out; the fixed order (offidia); a fuzzy score (Outline's command score after
its sections and priorities, AFFiNE's fuzzy match sorted by a substring score): rows that share only scattered
letters match, and their order cannot be predicted from their words; block actions only in the block menu (offidia,
Outline).

## D-019. A page's history reads as versions indexed as each edit is stored (2026-12-18)

**Problem:** D-007 keeps every edit and shows them as versions. A page edited for months holds tens of thousands of
edits, most sealed in S3, and its list of versions must answer at once.

**Decision:** Owner decision (the rhythm and the names, following Notion's); the index derived from D-007 and D-008.
A version is a run of consecutive edits of one page, indexed in the transaction that stores each edit; the seal
never moves the index. A version is named by the number of its last edit, and any edit number reads as the page
right after it. A member can give a version a name; naming the newest version closes it.

| What happens | The history shows |
|---|---|
| An edit 2 minutes or more after the previous one | a new version |
| Editing goes on for 10 minutes without such a pause | a new version at the tenth minute |
| Several members edit together | one version listing everyone who took part, in the order they joined it |
| A restore | a version of its own, saying which version it restored; the next edit opens a new one |
| Someone names the newest version | it keeps the name; the next edit opens a new version |
| Someone clears a name | the name goes; the version stays closed |
| Someone comments on selected text (D-035) | nothing new: the mark's edit joins the newest version, whatever that version is, adding neither its author nor its time; the pause is counted from the last edit that changed the page |
| Two members name the same version one after the other | the later name stands; nothing checks what the list showed — Google Docs and Notion do the same, and a precondition would refuse a rename for a name nobody meant to guard |

**Why:** the list reads one small table whatever the size of the history and wherever its edits are kept. The
rhythm is Notion's, about six versions an hour of editing, so "what did it say twenty minutes ago" has an entry.
Names follow Google Docs' "Name current version": a person marks the page as it stands, and what comes after is a
new version. The cost: the rule is fixed as each edit is stored, so a new rule regroups only later edits unless the
maintainer's tool rebuilds the index; one row per version, shortened only with the history; the newest version's
number still moves when somebody comments, even under a name; every older number inside it goes on naming it.

**Rejected:** a 10-minute pause with an hour's cap (an hour of typing would be one entry); grouping on read from the
edits and the sealed segments (every list would read the whole history out of S3); a row of author and time per
edit in PostgreSQL (the database would grow with every keystroke, which D-008 moves to S3); grouping in the
browser (the same transfer, in every browser); a version id of its own (a second key, and no way to name a moment
inside a version); clearing a name reopening the version (later typing would join a version someone chose to
mark); a version for each comment on selected text (entries that show no change).

## D-020. A restore is the server's own edit in the page's room (2026-12-18)

**Problem:** a member restores a version while others may be typing; history must lose nothing, the room stays the
page's single writer, and a restore must never stop half done, whatever its size.

**Decision:** Owner decision, after comparing Confluence, Outline, Notion and Google Docs. The page's room computes
the restore under its edit lock, against the document it holds at that instant, as the smallest change that makes
the page read as the version: texts by one cut and one insert, fields set or removed, a block added since marked
deleted as the editor deletes, a block deleted since unmarked or written anew. It stores and sends that change as
one edit by the member who asked, filed as a restore of that version.

| What happens | What the people see |
|---|---|
| Someone types while a restore lands | the typing merges like any concurrent edit |
| Nobody has the page open | the restore works the same; the room is loaded for it |
| A large restore | one edit, whatever its size: the limit on one edit binds what a browser sends, not the server |
| The page already reads as the version, comments apart | nothing is stored; the answer says so |
| Ctrl+Z after a restore | it does not take the restore back; restoring the version below it does |
| A comment on selected text (D-035) | a text that reads the same in both keeps its marks; one the restore rewrites reads as the version did, marks included, and a thread whose mark goes with it shows its quote |
| A page in the trash | no restore: restore the page from the trash first |

**Why:** a restore is a history action, as in every product compared: it needs no open tab, has no size limit, and
the way back is the list, which works for everyone on the page. The room stores it like any edit (D-008), so
carets and concurrent typing stay where they are (D-005). The cost: no Ctrl+Z for a restore; formatting marks or
embeds inside a text are not restored, only its characters; a restore past a session's queue closes that session
once, and it rejoins.

**Rejected:** the browser computing the restore as its own edit, undone with Ctrl+Z (offidia's way: it needs an
open, connected tab, splits large restores under the 1 MiB limit into pieces, and still cannot undo the largest);
splitting the server's restore under the limit (a failure between pieces would leave the page half restored);
rewriting the page whole from the old document (carets jump, concurrent typing lands in deleted text, the page
doubles per restore).

## D-022. A block moved to another page is written there by that page's room (2026-12-18)

**Problem:** *Move to* and *Turn into page* put blocks into another page, whose room is that page's only writer
(D-008, D-009), while the browser holds only the page it has open; and nothing may be lost when one of the two steps
fails.

**Decision:** Owner decision, question 1 a. The browser sends the blocks as it shows them to the server, which has
the target page's room write them after its last block, under its edit lock, with ids of their own, each recording
where it came from (D-034), as one edit by the member who moved them; a page holding only one empty paragraph gives
it up. Only once the server answered that it stored them does the browser remove its own copy, as one step of its
own undo. Ctrl+Z brings the blocks back to the page they left and leaves the target's copy (question 2 a).

| What happens | The result |
|---|---|
| The call fails (offline, the target trashed, too large) | a message; nothing is removed |
| The tab closes between the target's write and the removal | the blocks stand in both pages: a copy too many, nothing lost |
| The block is edited while the move runs | it is copied and kept: only a block that did not change is removed |
| Someone types in a moved block before the removal reaches them | the typing is kept in the removed block's history, out of sight (D-011) |
| Ctrl+Z after a move | the blocks come back; the target keeps its copy |
| A link to a moved block — a block chip, the address *Copy link to block* gave, a search hit | lands where the block went: the server records each move's new place in the move's own edit; the address is replaced on the way |
| A move undone, or the copy kept because the block changed meanwhile | a link lands on the block where it stands again; once that block is deleted, on the copy the move left |
| The block has comments (D-035) | its threads, and those about its text, go with it, in the edit that writes it; both pages hear that their comments changed |
| A move undone, or the copy kept, and the block had comments | the threads stay with the copy the move left |
| Turn into page: the new page is made, the write fails | an empty untitled page stays in the tree; the block is unchanged |
| More than 1 MiB of blocks at once | refused whole: the limit on one edit from a browser applies |

**Why:** the only partial state either order of failures can leave is a copy too many, and the removal is the
member's own step, which their Ctrl+Z takes back. A block that changed while *Turn into page* ran is left as it
was, the sub-page holding the copy. The cost: two edits in two histories instead of one move, and a duplicate
after a failure or an undo. Threads go when the target stores the blocks, not when the source removes them: a removal
the server cannot tell from any other would need a second write, and one that fails alone would leave a discussion on
a block nobody sees.

**Rejected:** the browser joining the target page's room as a second live document (two connections and two
offline queues, and the target's edits die with the tab); the server moving both sides in one call (its removal
would miss what the member typed a moment before, and Ctrl+Z could not take it back); a move across two pages as one
journal transaction (two rooms and two edit locks taken in an order for one feature); keeping the block ids in the
target (a block moved back would meet its own deleted entry, which cannot be revived without losing a peer's typing
in it; the recorded forward gives a link what the kept id would have).

## D-023. The block handle and the block menu are offidia's, with Notion's `+` on an empty line (2026-12-18)

**Problem:** offidia's gutter and block menu act on its block selection, which Titus does not have yet, and in one
place go against what Notion and Outline do: `+` on an empty line adds another line.

**Decision:** Derived (the editor behaves as offidia's). One floating `+`/`⋮⋮` stands beside the row under the
pointer. `+` adds a block below the row's subtree (Alt: above) and opens the slash menu in it; closed without a
pick, the menu takes its `/` back. `⋮⋮` clicked opens the block menu: Delete, Duplicate, Move up, Move down,
Color, Comment, Copy link to block, Move to, Turn into page, then the *Turn into* list with the toggle headings.
*Move to* writes the block and what is nested under it at the end of the page picked (D-022). *Turn into page*
makes a sub-page named by the block's text, writes what was nested under it there (D-022), and leaves a page block in
its place. Pressed and moved, it drags the
block with what is nested under it between the rows; the distance dragged sideways sets its depth, as offidia's
does, and Escape cancels. Near the top or bottom edge of the page's scroller the page runs on by itself under any drag
over it (a block by `⋮⋮`, files from the desktop, a page from the sidebar, the band, the text drag), as offidia's does,
and the drop line follows the rows that move under a still pointer; the running ends with the drag, however it ends.
Ctrl+/ opens the same actions over the caret's block under a filter input; typed text ranks them as the slash menu
ranks its rows (D-017).
Except:
- `+` on an empty paragraph opens the slash menu in that line instead of adding one below it (Outline, Notion);
- the *Turn into* list marks the block's current type, and a plain heading picked on a toggle heading removes the
  toggle;
- until there is a block selection, every action applies to the one block the handle is on;
- a block link opens the page and reveals its block as a search hit does: the folds it opens are one undo
  step, so the reveal never surprises with an undo the member cannot take back whole, and with reduced motion
  there is no flash, so the link never animates against the member's wish.

*Comment* is offered where comments can be written (D-035).

**Why:** a `+` that adds a second empty line under an empty one leaves a line to delete. The cost: `+` does two
things depending on the line.

**Rejected:** Notion's *Turn into* submenu: the menu kit's submenu replaces the menu in place with no way back,
where offidia's flat list is one click.

## D-024. The history panel lists versions beside the page and shows what each one changed (2026-12-18)

**Problem:** the history (D-019, D-020) needs a place to be read: the versions, a version as it read, what it
changed, its name, its restore. offidia's panel is the model (D-004); Notion and Google Docs differ from it in places,
most of all in what a version's highlight compares.

**Decision:** Owner decision on what a version shows (it is compared with the version before it; the characters
inside a changed block are marked); otherwise offidia's panel, except where the table says.

| What | In Titus | offidia |
|---|---|---|
| Opening | the topbar ⋯ → *Version history*, or Ctrl+Alt+H | the same |
| The panel | a modal over the page; the versions at the right, newest first, under a heading per day; older ones on request | the list at the left, flat |
| A version | its name, else its time; who edited it; a restore says which version it restored; the newest is the current version | its kind (auto, manual, before restore) and its block count |
| Reading a version | the page drawn by the editor, read-only, every toggle open | the same |
| What changed | *Show changes*, on by default: the version against the version before it — blocks it added or removed marked whole, the characters it inserted or deleted inside a block marked; the first version shows everything as added | the version against the page as it stands, whole blocks only |
| Naming | *Name version* or *Rename* on any version; *Name current version* and Ctrl+Alt+S name the newest; a blank name removes it | *Save version now* takes a snapshot |
| Restoring | any version but the newest, after a confirmation; the panel then closes | the same, without the confirmation, undone with Ctrl+Z |
| A page in the trash, a tab offline | the history reads; naming and restoring are off, and the panel says why — a tab trying to reconnect stays offline until it has joined the page again, so the buttons do not flicker with each attempt | not offered |
| Deleting versions | none | one version, or a page's whole history |

How the changes read, in both themes:

| Change | Shown as |
|---|---|
| a block added | a green bar at its left and a see-through green ground; the block's own colour shows through |
| a block removed | put back where it stood, with a red bar, a see-through red ground, its text struck through |
| a block changed | an amber bar; inside it, inserted characters underlined on green, deleted ones struck through on red where they stood |
| the title or the icon | the bar beside the title, its characters marked as a block's; the tooltip names the title and icon before |
| a move, a fold, formatting alone | a move and a fold are not marked; formatting alone marks the block changed, with no character marked |
| a comment on selected text (D-035) | nothing |
| the version before cannot be read | the version reads unmarked, and the panel says why and offers to try again |

**Why:** the history answers "who changed what, and when", as Google Docs and Notion read it: each version shows its
own edits, so a reader walking the list sees the page grow. Compared with the page as it stands, every later edit
would show on every older version. Characters rather than whole blocks, because one changed word would otherwise
mark a whole paragraph and leave the reader to find it. The cost: one more read of history for each version opened
(the version before, read beside it: seconds on a long history, D-019); the panel does not preview what a restore
would change, so the confirmation says what a restore does instead; a block rewritten past four hundred
single-character edits reads as deleted and inserted whole; deleted characters take the formatting of the place
they stood, not their own; with changes shown, copied text carries the deleted characters too.

**Rejected:** comparing with the page as it stands (offidia: free, and shows exactly what a restore would do, but
answers a question the list does not ask); marking whole blocks only (offidia); marking whole words instead of
characters (cleaner on a rewrite; a short unchanged run between two changes joins them instead); diffing the HTML
(tags would read as text and elements would be cut in half); a diff package (a new dependency for about a hundred
lines); opaque grounds and offidia's faded removed blocks (they cover a block's colour and dim the text in the dark
theme); a second renderer for read-only pages (it would copy every block type and drift from the editor); restoring
without a confirmation (no Ctrl+Z takes a restore back); deleting versions (D-002, D-007).

## D-026. A picture's or file's caption is the block's own text (2026-12-18)

**Problem:** the image and file blocks need a caption, as offidia, Notion and AFFiNE give them, and it must merge
when two people type in it, as every other text does (D-005).

**Decision:** the caption is the block's one shared text, which every block carries from birth (D-011) and which
an image or a file kept out of sight until now. It is inline rich text, as a paragraph's.

| What | What the people see |
|---|---|
| A caption typed | it shows under the picture or the card; search finds it |
| An empty caption | nothing shows until someone asks for one |
| A caption on a block that shows no picture or card (none added yet, or an address no browser opens) | it shows under *Add an image* / *Add a file* or the note, read and edited there; no Caption button asks for a new one |
| A picture duplicated, moved to another page, or brought back by undo or a restored version | its caption with it |
| A picture turned into text by the block menu | its caption becomes the paragraph's text |
| Typing in a caption | `->`, `:fire:` and the other replacements of a paragraph, and the `@` / `[[` menu; no Markdown line start, as `# ` would turn the picture into a heading |
| A caption a version emptied, in *Show changes* | its words show struck |

**Why:** the shared text already merges by character, is sanitised, travels with duplicate and *Move to*, and is
undone like typing; a second text field would need all of that built again.

**Rejected:** a `caption` field of its own (offidia's): a second shared text per block, copied by hand everywhere a
block is copied; plain text (AFFiNE's): Notion and offidia format captions.

## D-027. A link opens from its card or with Ctrl+click (2026-12-18)

**Decision:** Owner decision.

| What you do | What you see |
|---|---|
| A plain click on a link | the caret where it was put, and the card under the link: *Open*, *Edit*, *Remove* |
| A Ctrl/⌘+click on a link | it opens at once |
| A middle click or a Shift+click on a link | no card |
| A page mention, or a link to a page or a block of this workspace by its web address | it opens in this tab, in a new one on a Ctrl/⌘+click or a middle click; any other link opens in a new tab |
| A plain click on a page mention chip | it opens at once: no caret goes inside a chip |
| A block mention chip | it opens the block in this tab, the page scrolled to it and the block flashed (D-034) |
| A middle click on a page mention or a block mention chip | the page, or the block, opens in a new tab; this tab stays where it is |
| A Ctrl/⌘+K, or the bar's *Link* button | the address field |
| An empty address | removes the link |
| An address the sanitiser refuses | refused with a word |
| A link over words partly in another link | the new link covers exactly those words; the old one keeps the rest |
| A mention put in with the caret inside a link | the link splits around the chip |
| An address shaped as a mention that names no page or no block | goes nowhere, with the missing chip's word |

**Why:** a page is always open for editing (D-015), so a plain click must keep placing the caret; the card is the
door a mouse finds.

**Rejected:** offidia's edit-mode rule alone (Ctrl+click only: nobody finds it), Notion's click-opens (the caret can
no longer be put inside a link by mouse).

## D-031. A simple table is one block whose rows and columns are keyed by id (2026-12-23)

**Problem:** a simple table needs each cell to merge when two people type in it (D-005), and its rows and columns
to be added, moved and deleted while others type, without losing text, as a page's blocks are (D-011). offidia's
table is one block holding a grid of strings changed by position: the later writer of the block erases the other's
cells.

**Decision:** Owner decision, questions 1 to 7 a. A table is one block. Its rows and its columns are each kept under
an id of their own, ordered by a fractional key as blocks are, and deleted by a mark; each cell is a mergeable text
of inline rich text, kept in its row under its column's id. The header row and the header column are flags of the
block. A width belongs to a column; a colour to a row, a column or a cell, and a cell shows its own, else its row's,
else its column's. A table is not turned into another type, nor another type into a table.

| What happens | What the people see |
|---|---|
| Two people add a row, or a column, at the same place | both appear, side by side, in one order everywhere |
| One adds a row while another adds a column | the cell where they cross is made by the first typing in it; when several people type there before they hear of each other, one cell stands and each typist's tab adds the characters its typist put into a cell that did not stand after the text that does, so every character stays once, however many type and in whatever order they hear of each other. The typist's next Ctrl+Z takes those characters back, as it would their typing; the one after it, the row or column they added. A typist who closes the tab before hearing of it keeps those characters in the history only; where two wrote into the text that did not stand, one formatting the other's words, the words can come back without that formatting |
| A row or column deleted while someone types in it | it disappears for both; the typing stays in the page's document, out of sight, and comes back with the deleter's Ctrl+Z |
| A row or column moved while someone types in it | the typing stays in its cell |
| Two people type in one cell | merged by character (D-005) |
| Two people resize one column, or colour one cell | the later one stands |
| The header row switched on while someone moves the first row | the header is whichever row is first afterwards |
| Ctrl+Z of a row someone else has typed into since | the row goes, with their typing, which the page's history keeps: as for a block |
| A version restored (D-020) | rows and columns added since are hidden and cells read as the version; nothing is removed |
| A table copied, duplicated or moved to another page (D-022) | its live rows and columns go with it, with their widths, colours and header flags; deleted ones stay behind |
| More than 1 MiB of table in one paste or one move | refused whole, with a message (D-022) |
| The history panel (D-024) | rows and columns added or removed are marked as blocks are; a changed cell's characters are marked |
| Search (D-018) | a word in any cell finds the table: one hit for the whole table, its cells read row by row; text past the first 20 000 characters of one table is not found |
| `/` typed in a cell | a slash: every row of the slash menu makes a block, which a cell cannot hold; mentions and `:emoji` work there |

| Limit | Value |
|---|---|
| Columns | 60 |
| Rows | 1000 |
| A column's width | 60 to 1200 px |
| A new table | 3 rows × 2 columns, no header |
| The last row, the last column | cannot be deleted: delete the table |

| Key | In a cell | On a range of cells |
|---|---|---|
| Tab, Shift+Tab | the next, the previous cell, wrapping rows; past the last cell a new row | move the range |
| Enter | the cell below; in the last row a new row | edit the focused cell |
| Shift+Enter | a line break in the cell | — |
| ↑ ↓ | the cell above or below, then out of the table | move; with Shift, extend |
| Shift+arrow at the text's edge | starts a range | extends it |
| Delete, Backspace | text | clear the cells |
| Ctrl+A | text | the whole table |
| Escape | selects the table block | selects the table block |

**Why:** a table stays one block to every page rule (selection, drag, indent, *Move to*, the history, search), and
each structural change is a key rewritten or a mark set, so it never touches a cell's text: D-011's two guarantees,
one level down. AFFiNE keeps its tables in the same shape. Colours on rows and columns cover the cells someone adds
later. Each character of a crossing cell is put back by its own typist's tab and by no other, so none stands twice.
The cost: a typist's tab closed at that instant leaves what they typed there in the history only, since no other tab
can tell that nobody will put it back; every tab watches each cell it wrote into for as long as the cell stands, since
a peer offline since before can send a rival cell at any time; a deleted column's cells stay in the page's
document for good; one paste or move is bounded by the 1 MiB edit; a table is one search hit, and its snippet runs
neighbouring cells together.

**Rejected:** offidia's grid of strings (the last writer of the table wins); rows as child blocks, as Notion stores
them (every page rule would have to tell a row from a block, and a deleted table's rows would attach to the block
above, D-011); a block per cell (the same, per cell); nested arrays, as ProseMirror's tables in Yjs (a move or a
delete drops typing that lands meanwhile, and a restore cannot write arrays); offidia's conversion to and from text
(it drops the rows); the server filling a crossing cell after each edit (work on the edit path, which D-018 kept off
it, and a cell nobody can type in until the fill arrives); a crossing cell without the repair (one person's text
leaves the page in silence); the tab that made a losing cell putting back all it held (with three typists, the
middle one's text was lost, and a character two tabs put back would stand twice); colours per cell only (a row
painted while someone adds a column leaves the new cell bare); the history marking a changed table as a whole (one
changed word in two hundred cells left to find, as D-024 rejected for blocks); a large paste written as several edits
(a failure between them leaves half a paste, as D-020 rejected for restores); one search entry per row (the index and
the jump would learn a row id; it can follow without changing the document); a short inline menu on `/` (a second
menu for what the typed triggers already open).

## D-034. Links name pages and blocks by id, and one index answers what links where (2026-12-24)

**Problem:** a member links a page or a block of it — a mention, a block mention, the address *Copy link to block*
gives, a page block — and the link must survive a rename, and a page must tell who links to it, down to the block.
A page's links live only in its document, which nothing can query, and keeping a list of them must never cost an
edit (D-018).

**Decision:** Owner decision (links by id, one shared index, ids end to end). A link names its target's ids, never
its title. The server reads every page's links into one index, in the same pass and transaction as the search
index, and answers backlinks and where a block reference lands from it. Nothing writes a document because
something it links to changed.

| What | Behaviour |
|---|---|
| A link | a page mention, a block mention, an address of a page of this workspace (`/p/<page>`, with `#<block>` for a block, on any host: the server does not know its own), a page block, a picture's or file's uploaded file |
| Read from | what a reader sees of each block: its text, a picture's or file's caption, a table's live cells; never a deleted block or the hidden text of a type that shows none |
| When | a few seconds after typing pauses, as search (D-018); `titus-server search rebuild` reads every page again |
| A target renamed | the link stands and shows the current title |
| A target in the trash or gone | the link stays in the text, drawn as missing; nothing removes it |
| Backlinks of a page | every block of another standing page linking to the page or to a block of it, one entry per block and block named, the most recently edited page first, with how many entries and how many pages there are in all; a page in the trash, or under one, links nowhere; the parent's own page block opening the page, and the page's links to itself, are no backlinks; shown as *Backlinks N* above the title, N the pages, opening a list under it of each linking block, which opens at the block |
| A block others link to | shows ↩ and how many blocks of other pages link to it, in its right margin; a click lists them, each opening at its block |
| Where a block reference lands | live, moved (followed to where a move took it, at most 16 moves deep), gone, in the trash with its page, or pending: not read yet while its page has edits the index has not read; with the block's text to label it (a page block: the page's title); any standing block counts, a divider or a picture without a caption too |
| Pictures and files | indexed; nothing reads them yet |
| Limits | 500 backlinks per answer, with how many there are in all; 100 references at once; 200 characters of a block's text |

**Why:** ids survive a rename, and the server already reads every page's document after typing pauses: reading its
links in that pass costs no write on the edit's path, takes a page's text and its links from one reading, and is
rebuilt with search. One table answers a page's backlinks and each block's count with one query. The cost: a link
typed in the last seconds is not among backlinks yet, and a reference to a block made in those seconds answers
pending until the index reads it (so does one to a block that never was, while its page has edits unread, and
a block deleted in those seconds still answers live); an address `/p/<id>` copied from another Titus counts as a
link here; a link left in a block's out-of-sight text does not count. A move gives a block a new id (D-022); a
forward from the old id, filed in the move's own edit, lets every link follow it without writing into the pages that
link.

**Rejected:** Anytype's objects and relations (every block an object, links as typed properties: the model its users
find steep, for depth Titus gets from ids); ids written into the target's text, as Logseq's `id::` and Obsidian's
`^block` (a link would write into the page it links to); rewriting the documents that link when a target moves or
goes, every link to a moved block among them (writes into pages nobody touched, lost if they fail half way); a
backlinks list stored on each target, as Anytype's (a second copy to keep in step, stale, rebuilt anyway); reading
links in the edit's own transaction (D-018's reason: every keystroke would rewrite rows under the edit lock);
answering a block the index has not read yet as gone (a link just typed to a block just made would draw as missing
for a few seconds).

## D-038. A table of contents and a breadcrumb are blocks that read what they show (2026-12-25)

**Problem:** a page wants blocks that show other content: a table of contents listing its headings, and a
breadcrumb showing where it sits in the tree. What they show changes whenever someone types a heading or renames or
moves a page, often someone who never touched the block.

**Decision:** Derived (the editor behaves as offidia's). Both are blocks, made from the slash menu's *Advanced
blocks*. Each stores only its type and reads what it shows when it is drawn: the table of contents the page's own
headings, the breadcrumb the page tree. A copy or a download writes what they show at that moment.

| Block | What it shows | When it changes |
|---|---|---|
| Table of contents | the page's headings with text, levels 1 to 3, those under a closed toggle among them, indented by level; *The page's headings show here.* when there is none | as a heading is typed, turned or removed, by anyone |
| Breadcrumb | the page's parents from the top down, each a link, then the page itself | a parent renamed or moved: with the tree's next answer; the page's own title or icon: at once |

| What happens | What the people see |
|---|---|
| A click on an entry of the table of contents | the heading is shown and the caret goes to its start; closed toggles above it open, one shared edit that Ctrl+Z takes back |
| The same in the trash or in a version of the history | the heading is scrolled to and flashed; nothing opens |
| Ctrl+click or a middle click on an entry or a crumb | the address opens in a new tab |
| A version of the history | the table of contents lists that version's headings; the breadcrumb shows today's path, ending in the title of that version; a page's row or mention shows that page's name of today, but in a text the comparison marks, where a page renamed since is no change of the text |
| The trash, no tree answer yet, a top-level page | the breadcrumb shows the page alone, under the title its document holds |
| The block moved to another page | it shows that page's headings or path |
| A copy pasted in another app, a Markdown or HTML download | frozen text; a copy of the table of contents alone holds no list (it lists the headings copied with it) |
| The history's compare | never marks the block itself; the headings carry their own marks |
| Search, a comment on words | neither block is searched or takes a comment on words; a comment on the whole block works |
| Backspace after one, Delete before one | selects it first, as a table; a second key deletes it |

**Why:** a block that reads what it shows writes nothing when a heading or a page changes: no write without an author,
no history step nobody made, no conflict between two tabs both refreshing it. It is offidia's and Notion's form. The
cost is in the second table: a breadcrumb in a version shows where the page is now, not where it was, a copy freezes,
the compare never marks the block, and a click that opens folds is a shared edit.

**Rejected:** storing the entries in the block (every heading edit would write the table of contents too, by
whoever typed, into the history and against every other tab); a side outline panel as the only form, as AFFiNE and
Outline have it (not verified), since offidia's and Notion's form is a block.

## D-039. A page's look is the page's own, and its lock is against accidents (2026-12-25)

**Problem:** a page wants a look of its own (a font, smaller text, the full width of the window, a cover above it)
and a way to keep a finished page from being changed by a stray key or drop. Both could be stored for each reader or for the page,
and the lock could be a right the server enforces or a guard in the editor.

**Decision:** Derived (the editor behaves as offidia's). The look and the lock are fields of the page, kept in its
document under offidia's names, so every reader, a copy, a version and a restore carry them. They sit at the top of
the page's ⋯ menu, which stays open in place after a pick.

| Row of the ⋯ menu | What it does | Ctrl+Z |
|---|---|---|
| Default, Serif, Mono (three tiles) | the page's font; Default writes nothing | one step |
| Small text | the page's text at 14 px | one step |
| Full width | the page as wide as the window, on a wide screen | one step |
| Lock page | the page locked; while locked, it is the menu's only look row | never a step |

| On a locked page | What happens |
|---|---|
| Typing, paste, the gutter, the format bar, the icon picker | none of them: the page reads as a version does |
| A drop of files | refused with *The page is locked.* |
| Opening a toggle, a click in the table of contents | works for this reader alone and writes nothing |
| Comments | in full: add, answer, resolve |
| A link | opens on a plain click |
| Restoring a version | disabled, with *Unlock the page to restore a version.*; a lock arriving while the restore is asked closes the question with those words |
| *Move to trash* in the tree | asks first, in offidia's words: *Delete locked page*, restored from the trash it is still locked; the lock is read from the page before the question, and a page whose lock cannot be read goes without one |
| The lock arriving while someone types | what they typed stays; the editor leaves the text |
| The topbar | *🔒 Locked* beside the star; a click unlocks and turns it to *Lock again* until clicked or another page is opened |
| An HTML or PDF export | drawn in the page's font and text size |

The cover is a field of the page too, set from the page itself rather than the ⋯ menu:

| What | The contract |
|---|---|
| *Add cover* | in the hover row above the title, after *Add icon*; sets one of offidia's 16 gradients at random |
| Over the cover, on hover or focus | *Change cover*, *Reposition* (a picture only), *Remove* |
| *Change cover* | a picker: Gallery (offidia's 8 colours and 16 gradients; a click sets one and the picker stays open), Upload (a picture, through the tab's upload queue, its progress and failure shown on the cover as a picture block's are; an export waits for it as for a file), Link (an `https://` address only) |
| *Reposition* | the picture dragged up and down, or moved by the arrow keys; *Save position* or *Cancel*; Escape cancels |
| Ctrl+Z | each act one step: add, change, remove, a saved position |
| Stored | `cover`: `preset:<name>`, `asset:<id>` or `https://…`; `coverPos` 0 to 100, absent at the middle and for a preset; any other value reads as no cover |
| Width | the scroller's, whatever the page's width; an icon stands over its lower edge |
| Motion | unfolds when set, fades in when changed, folds away when removed, a peer's change alike; none on opening a page or under reduced motion |
| A picture that does not load | says so; the tools stay |
| Locked, in the trash, in a version's preview | drawn, without tools |
| An upload landing after the cover changed, here or elsewhere | not written; the member is told |
| The editor made afresh while a picker, a drag or an upload stands (a lock arriving) | the picker and the drag end with nothing written; the upload goes on in the tab's queue, as a picture block's does, and lands over the cover it was started from |
| HTML and PDF export | drawn above the title, colours kept in print; an uploaded cover goes into the archive with the page's files, and one not read is named as the cover |
| Duplicate, a version, a restore | carry it, as every page field |

**Why:** a look chosen for a page is part of how the page reads, so it belongs to the page, as in offidia and Notion.
The lock guards against accidents, not against people: anyone who may edit may unlock, so a right in the server
would protect nothing D-002 does not already decide, and would add a refusal to every write. Keeping the lock out of
Ctrl+Z means an undo after typing never unlocks a page, and an undo after locking never drops the lock while the
page looks finished. A cover is part of the page for the same reason; storing offidia's preset names rather than
colours keeps a peer's value from reaching a style, and an upload that lands only over the cover it started from
never overwrites a choice made meanwhile. The cost: a reader who wants another font changes it for everyone, a lock
stops nobody who means to edit, and an uploaded cover is kept for good like every asset (D-025), even once replaced.

**Rejected:** the look stored for each reader (the page would read differently for each, and a copy or an export
would lose it); the lock as a right the server refuses writes for (D-002: every member may edit every page); the lock
as an undo step (Ctrl+Z after locking would unlock without a word); the cover's colours stored as CSS (a peer's
value would reach a style); a picture cover inside the document (stored again with every edit, D-025); the cover's
upload written over whatever the page shows when it lands (a peer's newer cover lost).

## D-040. An equation is its TeX, stored as text (2026-12-25)

**Problem:** members write formulas inside sentences and on lines of their own, and paste them from pages and Markdown
that already hold them.
A formula has to be drawn well, read aloud by a screen reader, copied out with its source, merged when two people
type in the same text, and compared in the history, without letting a peer's formula run anything or hang the page.

**Decision:** an equation inside text is one unit whose stored form is its TeX as plain text in a marked span, with
nothing inside it and marks and colours outside it. The editor draws it as MathML made by the Temml library, which
is loaded only when a page first shows an equation and served by the app with its fonts. Exports and print write the
same MathML. An equation block is a block whose whole plain text is its TeX, stored as a code block's text is, drawn as
a displayed formula and edited in the same editor.

| What the member does | What happens |
|---|---|
| Types `$$x^2$$` | the second `$$` makes the equation and the caret lands after it; empty TeX or a line break stays text |
| Ctrl+Shift+E or the √x button over a selection in one text | the selected text becomes the TeX and the editor opens; over one equation, it opens that one |
| Ctrl+Shift+E with no selection, or *Inline equation* in the slash menu | an empty editor opens at the caret; nothing is written until something is typed |
| Clicks an equation, or presses Enter with it selected | its editor opens: a TeX field, a live preview, *Done* |
| In the editor: Enter or a press outside / Shift+Enter / Escape | saves / a new line / puts it back; saving it empty removes it; each is one undo step |
| A peer deletes the equation while it is open | the editor stays open and says so; saving puts it back at the end of the text; when the whole text is gone, the editor stays open to copy from |
| TeX that does not parse | shown as its source in the danger colour, the reason as its title |
| Arrows, Backspace, Delete, Home, End, a double click beside it | as beside a person's chip: the equation moves and goes whole; a caret the editor puts back stands beside it, never inside |
| Copies or cuts it | the equation whole or not at all; the HTML holds the stored span, the plain text the TeX; a paste inside Titus gives it back |
| Pastes a page holding KaTeX, MathJax or Wikipedia formulas | equations, from their TeX; a displayed formula becomes an equation block |
| Pastes or exports Markdown | `$TeX$`, read and written by pandoc's rule (`$…$` with no blank just inside and no digit after, or `$$…$$` within one line); a text `$` is escaped only where it would read back as a formula, so "from $5 to $10" stays text |
| Opens the history | a changed equation is struck whole and the new one marked whole |
| Types in code, the title or a comment | none of this happens there |

The equation block:

| What the member does | What happens |
|---|---|
| *Block equation* in the slash menu, or `$$` alone in a paragraph and Enter | an empty equation block, its editor open at once; after the slash row a paragraph waits under it |
| *Turn into* | a text becomes an equation block of its plain text (an equation alone in it gives its TeX), and back, the TeX kept as text |
| Clicks the block, presses Enter or Space on it, Enter with it selected, or *Edit the equation* in its block menu | the editor opens over it and the block is drawn from the field as it is typed, nothing stored until the save; a save is one undo step, saving it empty leaves an empty block; Escape draws it as stored again; closed by a key, the block stands selected |
| A peer deletes or turns the block while it is open | the editor stays open, says so, and saves nothing until Escape |
| Pastes Markdown `$$` lines, `\[…\]`, or a page's displayed formula | an equation block |
| Arrows, Backspace, Delete, copy, cut, move, duplicate, colour, comments, the block link, the drag | as for a divider or a file: the arrows pass it, Backspace and Delete beside it select it first |
| Exports or copies | Markdown: the TeX between two `$$` lines; HTML and print: a paragraph of displayed MathML; an empty block writes nothing |
| Reads the page locked, in the trash or in the history | drawn, a click does nothing; a changed one shows the old formula struck and the new one marked |
| Searches in the page | the TeX is found and the hit opens the block |

**Why:**
- TeX as text is what every source a member pastes from carries (KaTeX's and Wikipedia's annotations, Markdown,
  offidia), what a member can read and fix, and what merges character by character like the rest of the text. A
  drawing stored instead would be unreadable when it fails and would not merge.
- MathML is the browser's own: one element per formula, read aloud by screen readers, printed and exported without
  any stylesheet or font of ours, and pasted into other apps with its TeX annotation.
- Temml writes only MathML, runs with links, classes and styles refused, and is bounded in macro expansion and size,
  so a peer's formula draws nothing but a formula. Loading it on the first equation keeps every page without one as
  light as before.
- A block's TeX is its one shared text, as a code block's is: two people editing it merge, search and the history
  read it with no change, and *Turn into* keeps it.
- The cost: a library of about 170 KB (before compression) fetched on the first equation; MathML drawing differs slightly between
  browsers; a TeX the library does not know shows as its source.

**Rejected:**
- KaTeX: it draws HTML with its own CSS and about sixty font files, which an export would have to carry, and its
  MathML is a hidden copy beside the drawing rather than the drawing.
- MathJax: heavier still, and its drawn form needs its runtime in every exported file.
- offidia's own converter (about 200 lines): it knows a fraction of TeX, and every gap would be ours to fill.
- Storing the drawn MathML, or the TeX in an attribute: the first does not merge and fails unreadable; the second
  hides the TeX from search, the plain-text bridge and character-level merging.
- A block's TeX as its own field (offidia's `tex`): a second copy of what the shared text already carries, which
  *Turn into*, search and merging would each have to learn.
- An equation block as a paragraph holding one equation: it can neither be centred and scrolled as one formula nor
  selected and moved as a block.

## D-041. Video, audio and PDF are blocks of their own; a PDF is shown from bytes the tab typed (2026-12-25)

**Problem:** a video, a recording or a PDF put into a page was a file card: to watch, listen or read it a member had
to download it. Playing them on the page means drawing a player from a file the server keeps as a download, and a
PDF viewer reads whatever bytes it is given, on the app's own origin.

**Decision:** Derived (the editor behaves as offidia's). A video, an audio and a PDF are block types of their own, each
holding its file as a file block does: the file, its name and size, and the caption (D-026); a PDF also its height.

| The block | What it shows |
|---|---|
| Video | the browser's player, the page's width, at most 72% of the window high, on black; only the file's metadata is read until it plays |
| Audio | the file's name, and the browser's player under it |
| PDF | the browser's viewer in a frame 600 px high, the file card under it; the frame's bottom edge sets the height, 120 to 2000 px, by the pointer or the arrow keys, one undo step each |

| Way in or out | What happens |
|---|---|
| The slash menu | *Video*, *Audio*, *PDF* under *Media*, each opening the picker for its own kind of file |
| A file dropped or pasted | MP4, WebM, Ogg video becomes a video; MP3, M4A, AAC, Ogg, Opus, WAV, WebM, FLAC audio an audio; a PDF a PDF; anything else, a QuickTime or Matroska video among them, a file |
| The block menu | *Show as a file* on the three; *Show as a video*, *audio*, *PDF* on a file its name says is one: the same block, its file and caption kept, one undo step |
| The tools on hover | Download, Replace, Caption, as a picture's; where the page cannot change (locked, the trash, a version) the players play and only Download stands |
| Where a video or an audio is read from | an uploaded file, or an `https` address |
| Where a PDF is shown from | an uploaded file only, read when the block comes near the screen; bytes that do not begin `%PDF-`, a web address and a browser with no PDF viewer show the card alone |
| A file that does not load or play | the note a broken picture shows, with Download |
| Editing around a player | playing goes on: typing in the page, the caption or another block does not make the player again |
| Paper | the file's name, or the PDF's card, where the player stands |
| Markdown and HTML export | a file's link; in an archive that carries the file, an HTML video or audio is also its player |

**Why:** a player that reads the file is what offidia and Notion show, and a member expects to watch a recording where
it is posted. The server keeps every upload a download (D-025), so a file never runs as a page of the app; a player
reads it anyway, but a PDF viewer would read any bytes as the app's own document. The tab therefore reads a PDF's
bytes itself, checks they are a PDF, and hands the viewer only those, typed by the tab. The cost: a PDF's whole file
is read into the tab before it shows, a PDF from another site shows as its card, and a video type only some browsers
play stays a card that downloads.

**Rejected:** a file card for all of them (offidia, Notion and AFFiNE play them on the page); the server serving a PDF
inline (any upload named `.pdf` would run on the install's origin); a PDF from a web address in a frame (another
site's page inside ours, with no check of its bytes); the player made again on every change (playing would stop at
each keystroke).

## D-043. An embed is another site's page in a sandboxed frame (2026-12-25)

**Problem:** members put web pages into a page: an article to come back to, a video, a design, a map. A bare link
says nothing of what is behind it, and the page itself can only be shown in a frame, where another site's code runs
inside the app's window, beside the member's session.

**Decision:** Derived (the editor behaves as offidia's), with the frame's rights narrowed where offidia trusts any
site. A link becomes one of two blocks, each holding its address and the caption (D-026).

| The block | What it shows |
|---|---|
| Bookmark | a card: title, description, the address with the site's small icon, the picture at the right; it stands at once with the address, and the server's preview (D-042) fills only the fields still empty, while the address is the same, outside undo; a refused or unreadable preview leaves the card as it is and says nothing |
| Embed | the page in a frame, the service's name and the address under it; the bottom edge sets the height, 120 to 2000 px, as a PDF's does |

| The frame | Value |
|---|---|
| `sandbox`, a known service (YouTube, Vimeo, Figma, Google Maps, Docs and Drive, CodePen, Loom, Spotify, CodeSandbox, RuTube, VK Video, Yandex Maps) | `allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-forms allow-presentation` |
| `sandbox`, any other site | the same without `allow-same-origin`: the page runs as an origin of its own, with no storage and no cookies of its site |
| `allow` | `fullscreen; picture-in-picture; encrypted-media; clipboard-write` |
| `referrerpolicy` | `strict-origin-when-cross-origin` |
| `loading` | `lazy` |
| A known service's address | rewritten to the service's own embed address, built from the video's, design's or place's id alone |

| The embed shows the link card instead | Why |
|---|---|
| An address of this install, by its host on any port or scheme, or a service address that rewrites to one | the app would run inside itself |
| An `http` address on an `https` page | the browser would block it as mixed content |
| Offline | nothing would load |
| A map address no service embeds (a short link, an address naming no place) | the card says which address to take instead |
| Print | paper cannot hold a frame |

| Way in | What happens |
|---|---|
| The slash menu | *Web bookmark* and *Embed* under *Media*, each asking for the address in a field at the block: Enter makes the block, Escape leaves the typed command as it was |
| One bare web address pasted into text, nothing selected | it lands as a link, and a menu offers *Keep as a link* (the default: typing on, or Escape), *Bookmark*, *Embed*, and *Video* or *Audio* for an `https` address of such a file; a pick replaces the link in one undo step while the link still stands |
| Pasted `<iframe>` code in an address field | only its `src` is read |
| An address of this install, or an address pasted over selected words | as before: an inner link, or the words linked |
| The block menu, bookmark | *Edit bookmark* (address, title, description, the picture uploaded or none), *Refresh*, *Turn into embed*, *Copy address* |
| The block menu, embed | *Change address*, *Default height*, *Turn into bookmark*, *Copy address* |
| Locked, the trash, a version | drawn, with nothing that writes |
| Search, Markdown and HTML export | the title, description and address of a bookmark, an embed's address as a link; an archive carries a bookmark's picture and icon |

**Why:**
- A card that stands at once, filled later, never waits on a site that may be slow or gone, and a member's own words
  in a field are never overwritten by a preview that arrives later. *Refresh* is the member asking, so it overwrites,
  as one undo step, and says when the page cannot be read.
- A known service's page needs its own origin to play (a player's settings, a sign-in to a private design), and its
  address is one we build from an id, on the service's host. Any other site gets no `allow-same-origin`: if its
  address redirects to this install, the app's page loads in an origin of its own: it cannot reach the app's
  window or storage, its requests to the install are another origin's, which send no session cookie and are
  answered no cross-origin read, so it runs signed out.
  The frame is made with its sandbox before its address, so it never loads unsandboxed.
- No frame may navigate the app's window: `allow-top-navigation` is never given. Popups open outside the sandbox,
  since a video's "watch on YouTube" must open a working page.
- The cost: a site outside the list that needs its own storage (a sign-in, a saved setting) does not work in the
  frame, and is a bookmark instead; a site that refuses to be framed shows the browser's own refusal.

**Rejected:**
- offidia's rights for every site (`allow-same-origin` with scripts): any address could redirect to this install and
  run as the app inside it.
- Frames with no scripts: no player or board works without them.
- The server checking that a site allows framing: another request to every embedded site, and an answer that can
  change after it is read.
- A pasted address becoming a bookmark at once (Notion's way): a member pasting a link into a sentence wants a link.

## D-044. A date is a wall clock's words, the same for everyone (2026-12-25)

**Problem:** members write dates into sentences ("call back on Friday at 15:00") and want them read right by everyone,
whatever language the app speaks to them and whatever their time zone, today and next month; a date also carries the
reminders the server tells (D-045), so it has to be read exactly by a machine.

**Decision:** Derived (the editor behaves as offidia's). A date inside text is one unit, like an equation (D-040): a
marked span holding the day, and the time if any, as a wall clock says them, with no time zone. Its stored text is
that date in one fixed form, `2026-12-26` or `2026-12-26 15:00`; the editor draws it in the reader's words.

| What the member does | What happens |
|---|---|
| Types `@` | after the people, *Today*, *Tomorrow* and *Yesterday*, each with its full date; then the pages |
| Types `@` and a date: `tomorrow`, `завтра`, `fri`, `пт`, `25.12`, `25 дек`, `Dec 25`, `12/25`, `2026-12-25`, followed or not by `15:00`, `в 15:00`, `at 3pm` | that date, before the people once it holds a digit or a day's whole name and after them until then (`@th` is Thomas before Thursday), read in either language whatever the app speaks; a date half typed shows *Keep typing the date…* and keeps the menu open; no year means this year, or the next when the day is more than 90 days gone |
| *Date* in the slash menu | today's date, its popover open |
| Picks a date | the date and one space at the caret, one undo step |
| Reads a date | `@` and the day in their words: *Today*, *Tomorrow*, *Yesterday*, else the day and month, the year only when not this one; the time as their language writes it; the whole date with its weekday as the title; the words follow a day that changes, writing nothing |
| A date with a reminder still to come / gone by in a to-do not ticked | the accent colour and a bell / the danger colour |
| Clicks a date, or presses Enter with it selected | a popover: the date in words, a month calendar (keys: arrows, Home, End, PageUp, PageDown, with Shift a year, Enter), *Include time* and the time, *Today*, *Remove*; each change is one undo step and the popover stays; Escape or a press outside closes it, the caret after the date |
| Changes a date that holds a reminder | the reminder stays, its moment counted again; a reminder the new form has not (an hour before, on a day with no time) becomes "at the time itself" |
| A peer changes or removes the date while its popover is open | the popover shows the change / closes |
| Copies, pastes, exports | copied whole with its reminder; pasted from offidia (`<time data-date>`) or a page's `<time datetime>` as a date, without a reminder; Markdown: the stored text, which reads back as text; HTML and print: `<time>` with the whole date in the exporter's language |
| Reads the page locked, in the trash or in the history | drawn, a click does nothing; a changed date is struck whole and the new one marked |

**Why:**
- A wall clock's date with no zone is what a member means by "the 26th at 15:00": a deadline or a meeting in one
  office. Stored as a moment, it would show another day to a member abroad.
- The stored text is the plain date because every reader of plain text reads it as it is: search, statistics, the
  Markdown export, another app's paste, the server's index. offidia stores its words in the writer's language
  ("Tomorrow"), which say the wrong day the next morning and are foreign to a member in the other language. Drawing
  the words for each reader keeps them right and the text stable, so two people's edits merge and the history shows
  only real changes.
- A reminder is a moment, so it is stored beside the date in UTC, counted in the zone of the member who set it: the
  server tells it on time without knowing anyone's zone.
- The cost: the fixed form is what a member sees where the editor does not draw (Markdown, plain text copied out), and
  a reminder set in one zone rings at that zone's hour for everyone it names.

**Rejected:**
- offidia's words as the stored text: wrong the next day and in the other language, and unreadable for a machine.
- A date stored as a UTC moment: a different day for members in different zones, and a day with no time has no moment.
- The date in an attribute with free text inside: the text and the attribute could disagree, and search would find the
  words of one writer.

## D-048. A diagram is a code block's text, drawn by Mermaid as an image (2026-12-25)

**Problem:** members draw flowcharts, sequences and other diagrams as Mermaid code, and paste them from Markdown, GitHub
and offidia that already hold them as a fenced `mermaid` block. The diagram has to stay editable as text, merge when two
people type in it, and come out in prints and exports, while a peer's code is hostile until shown otherwise: it may
carry markup in its labels, links, settings that loosen the library's guard, or sheer size.

**Decision:** a diagram is a code block in the language `mermaid`; its code is the block's one shared text. The editor
draws it with the Mermaid library, loaded only when a page first shows a diagram, and shows the drawing only as a
picture (an `<img>` of the SVG), never as markup in the page. Each block keeps a view chosen for everybody: the code,
both, or the diagram alone.

| What the member does | What happens |
|---|---|
| *Mermaid diagram* in the slash menu, or *Mermaid* in a code block's language menu | an empty Mermaid code block, the caret in it, one short example under it |
| Types in the code | the diagram is drawn again a quarter of a second after the last key; the box keeps its height meanwhile |
| Code that does not draw | the last drawing that did stays, faint, with the reason under it as text in the danger colour |
| Code longer than 20 000 characters | nothing is drawn; a line says so |
| *Code*, *Both*, *Diagram* at the block's tools or in its block menu | the view for everybody, one undo step; *Both* until one is chosen; *Diagram* chosen from inside the code selects the block |
| The diagram shown alone | the arrows pass it, Backspace and Delete beside it select it first, Enter with it selected shows *Both* with the caret at the code's end |
| A peer switches to the diagram alone while the caret is in the code | the code stays until the caret leaves |
| Changes the theme | the diagram is drawn again in the theme's colours |
| Reads the page locked, in the trash or shared read-only | the diagram alone, or the code alone when *Code* was chosen |
| Opens the history | a changed diagram shows its code with the changes marked and the drawing of that version |
| Prints, or exports to HTML or PDF | the drawing as a picture, its code under it only when *Code* or *Both* was chosen; one that does not draw writes its code; an export draws them before it writes, counted on its progress line (*Drawing diagram 2 of 5…*), and *Cancel* stops it between two |
| Exports or copies Markdown | the ```` ```mermaid ```` fence, as any code block |
| Copies the block, moves it to another page, duplicates the page | the view goes with the block; a view the editor has no name for is dropped |

The drawing's limits, set by the site and out of reach of the code's own settings (`%%{init}%%`, front matter):

| Setting | Value |
|---|---|
| Security level | `stricter`: labels are text, links and click bindings refused |
| Labels | SVG text only (the library's version 13 has no HTML labels) |
| Pictures in labels | off |
| Code length | 20 000 characters |
| What the code may still set | look only: theme variables, layout, curves, spacing |

**Why:**
- The code as the block's text is what every source carries and what a member can read and fix; it merges character by
  character, search and the history read it unchanged, and Markdown keeps the fence both ways. A stored drawing would
  not merge and would go stale.
- The real library draws every diagram type members bring (flowcharts, sequences, classes, states, Gantt, pies, and
  more); its version 13 draws with no DOM of the page, writes text labels only, and lets the site lock its guard
  against the code's own settings.
- A picture cannot run anything and cannot reach the page's styles or events: whatever a peer's code makes the library
  write, it stays inside the image. The cost: the diagram's text cannot be selected or found by the browser's search,
  and its links do not open.
- Loaded on the first diagram, it keeps every other page as light as before. The cost: about 280 KB (110 KB compressed)
  on the first diagram, plus a part per diagram type (about 20 KB for a flowchart), up to 2.5 MB if a page uses every
  type. It is one exact version, MIT, with no install scripts.

**Rejected:**
- offidia's own renderer (about 500 lines): flowcharts and sequences only, and every other type and every gap would be
  ours to write and keep.
- The library from a CDN (offidia's opt-in): a third party on every page that shows a diagram, and none offline.
- The SVG as markup in the page: a peer's code would write into the editor's DOM, and every guard of the library would
  become ours to trust.
- A diagram block of its own: a second kind of block holding what a code block already holds; the language menu, the
  Markdown fence and *Turn into* would each have to learn it.

## D-049. A block says which column it stands in (2026-12-25)

**Problem:** members lay blocks out side by side, two to five columns in a row, as offidia and Notion do, and paste such
rows from both. offidia keeps marker blocks (a `columns` block, a `column` block per column) with the content indented
under them, and repairs that structure after every change. Here two members change a page at once (D-011): two repairs
running at once each add or remove markers, and the structure the repair exists to keep breaks, while a column's content
must survive a peer moving it, indenting it or typing in it.

**Decision:** no marker block. A block at the page's top says itself which column it stands in, as two ordinary fields:

| Field of a block | Holds |
|---|---|
| `col` | `<row>/<column>`, each 1 to 16 characters of `a-z0-9`, made at random: the row of columns and the column in it. Absent: the page's full width |
| `colw` | the column's share of the width, 0.1 to 10, rounded to a thousandth, 1 not stored; the same on every block of the column that carries `col` |

The page is read from those fields alone, over the blocks in page order, and the reading never changes that order:

| Rule | What it reads |
|---|---|
| A deeper block | stands where the nearest top-level block before it stands, its own `col` ignored; one with none before it is full width |
| A row | a run of neighbouring blocks naming one row; the same name after a break is another row |
| The columns | in the order they first appear in the run; a block naming a column already left is read in the column it stands after |
| Their number | at most 5: a sixth and later are read in the fifth; a run of one column is no row, its blocks full width |
| A column's share | the first valid `colw` among its blocks, else 1 |
| A field a peer wrote wrong | read as absent |

So nothing needs repair: a column is there while a block stands in it, and the last block leaving it takes it away.
Every write is an ordinary field of an ordinary block:

| What | The column it takes |
|---|---|
| Blocks inserted after or before a block, without a column named | that block's |
| Blocks moved there | that block's; but a set carried whole that holds two or more columns of one row, landing at full width, keeps them, under a new name while a block of that row stays behind |
| At the page's end | full width, unless the place names a column |
| Enter in the title | full width, above every block |
| A deeper block brought to the top | that of the top-level block it stood under |
| A top-level block indented | only under a block of its own column, or of the full width |
| Moved one step up or down | the column of the block it passes: it walks page order, into and out of columns; a full-width block moved into a row lands at the bottom of its last column (up) or the top of its first (down) |
| Split by Enter, duplicated, turned into another type, a mark at a line's start | stays |
| A copy or a paste holding a row | at full width: the row under a new name; inside a column: its blocks one after another in that column |
| Moved to another page, a page duplicated, a version restored | carried as every field (the server checks both like the other fields); a single column of a row goes as full-width blocks |
| A removed block shown in the history | in the column it stood in |
| An offidia page seeded | its `columns` and `column` blocks become the fields, their content two levels up; a row inside a deeper block or inside a column stands one block after another |

| Where | How a row is written |
|---|---|
| HTML export, print, the clipboard's HTML | a `column-list` of `column`s, each growing by its share: stacked on a narrow screen, side by side on a wide one and on paper |
| Markdown | page order, one column after another |
| A paste of HTML | a `column-list` of `column`s, Notion's or ours, is a row; a column's share from its `flex`, or its `width` in percent against an even split |

On the screen a member meets:

| What | Behaviour |
|---|---|
| Making a row | the slash's *2 columns* to *5 columns* (found by "columns", "колонки", "рядом" too), offered only in a full-width block at the page's top: that many empty paragraphs after the block, the caret in the first; the block typed in goes when left empty; one undo step |
| Drawing | the columns side by side, each growing by its share, 46px apart; one under another in a window narrower than 760px; nothing in a column (a long word, a table, a picture, code) is wider than the column: it wraps or scrolls in its own box |
| The gap between two columns | dragged, or focused and moved by ← →: its two neighbours re-share their joint width, neither under 60px, one undo step, peers see it on release; a double-click makes every column of the row equal; a screen reader meets a vertical separator holding the left column's share in percent; inert in the history, the trash, a locked or read-only page |
| ↑ ↓ | through a column's blocks; ↓ in a column's last line to the block after the row, ↑ in its first line to the block before; into a row from above or below (the title included), the column under the caret; stacked, page order |
| ← → | page order, from a column's end into the next column |
| Backspace at the start of a column's first block | empty: the block goes, its column with it when it was the last, the caret to the end of the block before; not empty: nothing joined, the caret to the end of the block before |
| Delete at the end of a column's last block | the mirror: an empty block across the border, in a column, goes; a full one is not joined; the caret stays |
| Backspace at the start of the block after a row | the caret to the end of the row's last column; nothing joined |
| The gutter | beside the block under the pointer, in its column; hidden over a gap |
| Dropping a dragged block or a file | at a column's border: inside a column, into it (after its last block, before its first); between the rows, full width |
| Dragging a block, a file or a sidebar page beside a full-width block at the page's top | its last 40px, or more than 30px left of it (and, for a block dragged in the page, 20px left of where the drag began): a new row of two, that block with its subtree in one column, what is dropped in the other, on that side |
| Dragging one to a row of columns | left of it as above, into a gap between two columns (a block only, once 30px sideways from where it began; never a file or a sidebar page), or its last 12px: a new column there, between the two columns or at that edge |
| What a new column takes | what is dropped comes to the top, its own depths below its first block kept, in a column of a new name and the plain share of 1; the columns beside keep theirs; one undo step |
| The line for a new column | upright, 4px wide, as high as the block (with its subtree) or the row |
| A row of five | takes no sixth; a column the drag empties leaves room for its own blocks |
| Dropped where it stands | writes nothing and leaves the typing run open: every block of a column dropped at its own gap or edge, or a place whose block a peer removed meanwhile |
| Blocks dragged holding two or more columns of one row | land at full width only: never beside a block, never into a column |
| A narrow window | no gap and no side to a stacked column; beside a full-width block as on a wide one |
| The band | a row it covers whole is taken whole; one covered in part gives the blocks it touches in the columns it crosses |
| Numbered lists | count anew in each column and after the row |
| A peer moves the block one is composing in (an input method) into or out of a column | the screen keeps the old grouping until the composition ends, then draws the new one; the composed text is in the document all along |
| Any regrouping of the block holding the caret | the caret stays where it stood in the text |

**Why:**
- Each change is one field of one block, which the document merges as it merges any field: two members moving blocks
  into and out of columns at once can only cross at a border, where page order, not the name, decides. Nothing is ever
  lost, repeated or reordered by reading, so every rule of the page (selection, history, search, links, moving to another
  page) keeps working on page order unchanged.
- A move rewrites `pos`, the depth and the column, never the text (D-011): typing in a block while a peer moves it into a
  column survives.
- The cost: a row can show what nobody chose at once, when two members write at one border (a block read in the column
  before the one it names), and a column alone away from its row reads as full width until a neighbour joins it; a
  random name is drawn for every new row, so a row copied and pasted is another row, and its shares are written on each
  of its blocks.
- Columns stack in a narrow window rather than shrink, as offidia's do: five columns on a phone hold a word each.
- Backspace and Delete never join across a column's border: the text would jump between columns a member sees apart.
- Redrawing a block in another place ends the input method's session in it, and the half-composed word with it; the
  text is already in the document, so waiting costs only a moment of the old layout.
- The gap writes once, on release: one undo step and one change for peers, not one per pixel.
- A new column made by dragging names a block of the column it stands beside, never the row's name: one name can stand
  for two rows of a page, and the block finds the right one. Like any move it writes the position, the depth and the
  column only, so typing a peer does meanwhile in the blocks it moves survives.
- The side and the gap ask for a sideways move first, as offidia's do: a block dragged up or down by its handle, near
  the page's left edge or through a gap, would otherwise make columns nobody asked for. The cost: a block dragged far
  left to come out of a nesting, over a block, makes a column beside it instead. A file or a sidebar page has no start
  in the page to move sideways from, so it never takes a gap, as in offidia (whose file drop makes no column at all);
  it takes a side or an edge, which a drag from outside reaches only on purpose.
- A row carried whole stays a row at full width: put beside a block or into a column it would have to become one
  column, its own columns lost.

**Rejected:**
- offidia's marker blocks with a repair after every change: two repairs at once double the markers or drop them, and a
  repair is a write nobody asked for, on every change of every page.
- A block holding its columns' content (Notion's model): a block could not be moved between a column and the page, or
  between columns, without being removed and inserted again, which loses typing that lands meanwhile (D-011).
- Columns as a page-level list of block ids: a second order beside `pos` that two members can make disagree with it.
- A gap writing the widths while it is dragged: peers and the history get a change per pixel.
- Backspace joining a column's first block into the block before, as on the full width: it moves text into the other
  column, out of sight of where it was typed.
- A new column made by dragging re-sharing the row evenly: it would rewrite widths the members chose; the new column
  takes the plain share of 1 beside them, as offidia's does.
