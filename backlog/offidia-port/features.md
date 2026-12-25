# Gap inventory: offidia → Titus, the feature level (2026-12-18; the statuses re-checked 2026-12-23, Titus at 901a79f)

**Scope of this file:**
- The editor's block types and menus, at the feature level.
- The whole app shell: sidebar, sections, row menus, search, inbox, favourites and marks, widgets, library, workspace
  switcher, breadcrumbs, page header, trash, history UI, settings.

**Covered elsewhere:**
- Key-level editor behaviour (keys, caret, selection, drag, paste, the slash-menu item behaviour) → *editor-keys
  inventory*.
- Everything beyond v1 → *catalogue*.

**Sources read:**
- offidia: `src/js/*.js` and its README, github.com/cr545l/offidia at commit `dc03ad6`.
- Titus: `frontend/src/lib/{editor,shell,collab}`, `routes`, `api/*.graphql`, `migrations`, `docs/PRODUCT.md`,
  `docs/decisions/*.md`.

Each Titus status comes from reading the code, not from file names. Line counts are offidia's JS, rough; CSS is not counted.

Status words:
- **done**: works the way offidia's does.
- **partial**: something exists; the row names what is missing.
- **missing**: nothing the user can see. The row says when the model or the API already holds the field.

The server column: "no" means the client alone does it in the page's Y.Doc or through an existing API; "yes" names what is
needed.

## What Titus has today

**Editor** (`Block.svelte`, `keys.ts`, `assist.ts`, `PageEditor.svelte`, `Title.svelte`, model
`page.ts`, `undo.ts`, `sanitize.ts`, `schema.ts`):
- 15 block types in the schema. p, h1–3, bullet, number, todo, toggle, quote, callout, code and divider are rendered and
  editable. image and file are blocks of their own (upload, align, caption, resize, lightbox, download, replace);
  page is still a grey hint row.
- offidia's Enter, Backspace, Delete, Tab and arrows.
- The chords Ctrl+Enter, Ctrl+D, Ctrl+Shift+↑↓ and Ctrl+Alt+0–8.
- Inline toggles: Ctrl+E, Ctrl+Shift+S/X and Ctrl+Shift+H.
- Native Ctrl+B/I/U, which works because the sanitiser keeps B/I/U.
- Markdown line starts, inline markdown and the arrow auto-replace, the `:name:` emoji and its menu, and per-person undo.
- **The slash, block and Ctrl+/ menus, the gutter with its block drag, the format bar with links and inline
  colour, the emoji and code-language menus, and the Markdown export are in.**

**Shell** (`Shell.svelte`, `Sidebar.svelte`, `PageTree.svelte`):
- Sidebar toggle (Ctrl+\) and theme flip (Ctrl+Shift+L, Ctrl+Alt+L).
- The Search and Library items, the Favorites and Recent sections above the *Pages* head with its `+`, and the
  topbar's breadcrumbs, ☆ star and ⋯ menu.
- Tree rows: fold, icon, title link, and hover buttons `+` (add inside) and `⋯` (the page menu); the sidebar's edge
  handle drags to resize.
- Member row with sign-out, theme button, trash door, and workspace name with the server version as its tooltip.

**Page route:** the live document, with one status line above the title (D-013).

**API** (`api/pages.graphql`): `tree, get, create, setPlace, delete, restore, trash` — all with a UI: the tree drag
and *Move to* send `setPlace`, the footer trash opens the dialog and *Restore*, and a page in the trash opens
read-only (D-028). The journal (`edits`, `segments`) stores every edit with its author and time, and the history
panel reads it back as versions (D-019).

---

## 1. Block types (feature level)

| feature | offidia file(s) | lines | Titus status | server? |
|---|---|---|---|---|
| paragraph, heading 1–3 | view-page.js, core-model.js | core | done (Block.svelte) | no |
| bulleted list (•◦▪ by depth) | view-page.js | core | done (Block.svelte) | no |
| numbered list (1./a./i. by depth) | view-page.js | core | done (Block.svelte, PageEditor `rowsOf`) | no |
| to-do | view-page.js | core | done (checkbox, strike when done) | no |
| toggle list | view-page.js | core | done (marker, children hidden while closed) | no |
| toggle heading 1–3 | block-extra-common.js | ~10 | done: renders, folds; the slash menu and Turn into make one | no |
| quote | view-page.js | core | done | no |
| callout | view-page.js, ui-page-menu.js | ~20 | done: the icon opens the emoji picker | no |
| code | block-code.js, code-highlight.js | 64+168 | partial: editing, syntax highlighting, the language menu, copy and the wrap toggle are done. Missing: caption | no |
| divider | view-page.js | core | done | no |
| block colour (text and background) | ui-color.js | 113 | done: drawn, and set from the slash menu, the block menu's *Color* and Ctrl+/ | no |
| sub-page block | view-page.js, ui-slash.js | ~40 | done: the row draws the page's icon, current title and address and opens it; the slash's *Sub-page* makes one under the open page and opens it | no |
| page link block | mention-page.js | part of 106 | done: the same row for a page picked from the slash's *Link to page* picker | no |
| image (v1) | block-image.js, block-image-tools.js, drop-files.js | 119+179+50 | done: upload, align, download, replace, caption, drop from the desktop, paste, resize, full screen | yes: upload, S3 assets, serving |
| file (v1) | block-media.js (file part) | ~100 | done: upload, card, download, replace, caption, drop from the desktop, paste | yes: upload and download |
| simple table (v1) | block-table.js, block-table-sel.js | 433+270 | done — the block, typing and inline marks in its cells, keys, handles and menus with colours, header toggles, column widths, the `+` bars, cell ranges with their keys, menu and clipboard (D-031); export follows | no (needs a mergeable text per cell) |
| toc, breadcrumb blocks | block-toc-breadcrumb.js | 35 | done: both read what they show when drawn, the headings from the page, the path from the tree (D-038) | no |
| synced, button, database (bookmark, video, audio, PDF, embed, block equation and Mermaid done: D-040, D-041, D-043, D-048) | block-media.js, block-mermaid.js, block-equation.js, tex-mathml.js, block-synced.js, block-button.js, db-*.js | — | later → **catalogue** | — |
| columns | block-columns.js | — | done: a row of 2–5 columns from the slash, drawn by shares and stacked in a narrow window, the gap dragged or moved by keys, typing, arrows, the gutter, drops and the band in columns, a new column made by dragging a block, a file or a page beside a block or to a row's edge or gap (D-049) | no |

## 2. Inline formatting (feature level; the keys are in the editor-keys inventory)

| feature | offidia file(s) | lines | Titus status | server? |
|---|---|---|---|---|
| bold, italic, underline, strike, inline code, highlight | ui-format-toolbar.js, edit-keys.js | — | done by keys and by the format bar (assist.ts, keys.ts, native B/I/U, FormatBar.svelte) | no |
| link (add, edit, remove; click through) | ui-format-toolbar.js `startLink` | ~25 | done: the bar's *Link* button and Ctrl+K with the address field (empty removes, a refused address is refused with a word), the card under a clicked link (Open, Edit, Remove), Ctrl+click and a preview click open (link.ts, LinkCard.svelte, D-027) | no |
| text and background colour | ui-color.js | (in 113) | done: the format bar's *Colour* writes `span[data-color]` in one undo step (inline-color.ts), coloured by Block.svelte's rules | no |
| inline markdown as you type | edit-input.js | ~40 | done: code, bold, italic, strike, `$$…$$` equations (D-040) | no |
| auto-replace (→ ← ↔ ⇒ —) | edit-autoreplace-emoji.js | ~50 | done (assist.ts) | no |
| `:emoji:` shortcode | edit-autoreplace-emoji.js | ~100 | done: a closed `:name:` becomes its emoji, and a menu lists matches while the name is typed | no |
| page mention: `[[` and `@` menu, a live chip | mention-page.js | ~60 of 106 | done: `[[` or `@` opens the page menu, a pick writes one chip in one step, the chip shows the page's current title and opens on a plain click (mention.ts, mention-chip.ts, D-027); people (D-036) and dates (D-044) in `@`; the *New page* row missing | no |

## 3. Editor menus

The menu kit's menu is in; what a row below still lacks stands in its own status. The item-by-item behaviour is in the
editor-keys inventory.

| menu | offidia file(s) | lines | what it holds in offidia | Titus status | server? |
|---|---|---|---|---|---|
| menu kit (keyboard nav, sections, submenus, filter, placement), popover, dialog, custom select and date inputs | ui-menu.js, ui-dialog.js, ui-select.js, ui-datetime.js | 150+78+71+131 | — | partial: the menu (sections, a submenu in place, placement, keys, a keyboard mode that leaves the caret in the editor, a refill in place, No results); a popover and modal dialogs come with the lanes that need them (the emoji picker and page icon; the trash, Library, search and history panels); a month calendar with a time field (the date popover, D-044); a custom select missing | no |
| slash menu `/` | ui-slash.js, ui-color.js `withColorSlash` | 120+~25 | the `/` trigger, the block items with hints and keywords, the filter, convert-or-insert, colour rows | partial: Basic blocks, toggle headings, the table, the table of contents and the breadcrumb, colours, the media rows (Image and File done — each opens the picker at once) and the page rows (Sub-page and Link to page done), ranked filtering, keys, the block actions; templates missing | sub-page: no |
| gutter: `+` and `⋮⋮` handle | ui-gutter.js | 99 | `+` adds below (Alt: above); `⋮⋮` drags, or opens the block menu on click | done, the drop onto a sidebar page among it | no |
| block menu (`⋮⋮`) and block command (Ctrl+/, the same menu with a filter) | ui-block-menu.js, ui-block-command.js | 206+78 | Delete; Duplicate; Move up/down; Colour; Comment; Copy block link; Move to (page); Turn into page; Turn into (types + toggle headings); image: Replace, Embed remote; button: Settings | partial: the block menu and Ctrl+/ with Delete, Duplicate, Move up/down, Colour, Comment (where comments can be written, D-035), Copy link to block, Move to, Turn into page, Turn into, and the picture's, the file's and the code's rows | Move to and Turn into page: yes (they write into another page's document) |
| format toolbar on a selection | ui-format-toolbar.js, ui-color.js | 119+(113) | Turn into ▾; B, I, U, S; code; highlight; link; comment; math; colour ▾ | done: Turn into ▾, B, I, U, S, code, equation (D-040), highlight, link, comment (D-035) and colour ▾ | no |
| code language menu; callout emoji | ui-page-menu.js (first part) | ~40 | language list; emoji picker | done: the code language menu, and the emoji picker on the callout's icon | no |

The slash menu's sections, from ui-slash.js. The row hint names the markdown shortcut where one exists; no chord keys are
shown.

| section | items | Titus |
|---|---|---|
| Basic blocks | Text · Heading 1–3 · Bulleted list (`-`) · Numbered list (`1.`) · To-do (`[]`) · Toggle list (`>>`) · Quote (`>`) · Callout · Code (` ``` `) · Divider (`---`) · Sub-page · Page link | done (Sub-page and Page link are the *Pages* section) |
| Media | Image · Web bookmark · Video · Audio · File · PDF · Embed | done: Image, Video, Audio, File and PDF (slash rows, the picker, upload; drop and paste; D-041); Web bookmark and Embed (the address asked in a field at the block; D-043) |
| Advanced blocks | Toggle heading 1–3 · Table · 2–5 columns · Block equation · Inline equation · Table of contents · Breadcrumb · Button · Synced block · Template | partial: Toggle heading 1–3, Table, 2–5 columns (D-049), Table of contents, Breadcrumb, Block equation and Inline equation (D-040) done; the rest → catalogue |
| Databases | Table / Board / List / Gallery / Calendar / Timeline / Chart / Form view · Full-page database · CSV import · Linked view | later → catalogue |

## 4. Page header bar and page chrome

| feature | offidia file(s) | lines | Titus status | server? |
|---|---|---|---|---|
| **topbar** layout: sidebar toggle · breadcrumbs · version badge · save status · ☆ favourite · `⋯` more menu · Edit/Done | view-shell.js `buildShell` | ~40 of 270 | done: the sidebar toggle, the breadcrumbs, the save status over the title, the ☆ and the ⋯ menu; the version badge and Edit/Done are their own rows below, not planned | see rows below |
| **breadcrumbs**: ancestors with icon and title, each a link, `/` between them | view-sidebar.js `renderCrumbs` | 9 | done (Breadcrumbs.svelte, breadcrumbs.ts) | no (the tree has parents) |
| version badge (a new release → Update dialog) | app-update.js | 384 | not planned (no self-update; the server version shows as the workspace name's tooltip) | — |
| save / connection status | app-mode-save.js, sync-progress.js | 201+198 | done in Titus's own form: a status line above the title (connecting, saved, saving, offline, signed-out, gone, refused; LivePageView) | done |
| Edit / Done mode button | app-mode-save.js | (in 201) | not planned: Titus is always live and editable; offidia needs the mode to gain write access to its file | — |
| ☆ favourite star in the topbar | view-shell.js `favBtn`, favorites.js | ~10 | done: the star before the ⋯ while a page is open, filled while the page is a favourite, the ⋯'s own look and state (`aria-pressed`), disabled until the list answers (Shell.svelte, favorites.svelte.ts); sub-pages under a favourite and the Library stars left | yes (see §6) |
| **`⋯` more menu** (page): viewer zoom; small text; full width; page lock; page customize (backlinks collapsed / open / hidden; top comments shown / hidden); font Default/Serif/Mono; ☆ favourite; Search pages (Ctrl+P); View comments; Copy as Markdown; Version history (Ctrl+Alt+H); Save version now (Ctrl+Alt+S); Save as page template; footer stats (words, characters, reading time, blocks, created, last edited by) | ui-more-menu.js `openMoreMenu`, view-page-look.js, trash-template-history-common.js `moreMenuPageX` | 166+481+~10 | partial: the font tiles, Small text, Full width and Lock page at its top (D-039), Comments (offidia's View comments, with how many threads are open; D-035), Version history, Name current version and the Copy/Download-as-Markdown rows (the ☆ sits beside the ⋯ as its own button), and the footer stats: words, characters, blocks, reading time, the selection's, created and last edited by, *Save as template* (D-050); the rest missing | history: yes; the rest: no |
| title | view-page.js, edit-keys.js `titleKeydown` | ~20 | done (Title.svelte; co-edited, D-014) | done |
| page icon above the title, and the picker (emoji, Lucide icons in colour, image, custom emoji) | page-icons.js, emoji.js, emoji-custom.js, twemoji.js, icons.js | 249+417+67+92+82 | partial: emoji and coloured Lucide page icons; image icons and custom emoji missing | emoji: no; image icons: yes (upload) |
| hover tools above the title: Add icon · Add cover · Add tags · Add comment · Backlinks N | view-page.js `pageTools` | ~15 | done: Add icon, Add cover (D-039), Add tag (D-047), Add comment (D-035) and Backlinks N (D-034) | no |
| last edited time and who, under the title | view-page.js | ~5 | done: the moment and the name, from the tree's answer (D-032); no face (Titus has no person chip) | done (`editedBy`) |
| backlinks bar | backlinks.js | 50 | done: Backlinks N above the title (N the pages linking here), the list under the title, one row per linking block opening it at the block; folded per tab; offidia's per-page customize (open / hidden) missing | done (`backlinks`) |
| cover, fonts, small text, full width, lock, viewer zoom (page look) | view-page-look.js | 481 | partial: cover, fonts, small text, full width and the lock done (D-039); viewer zoom missing | page look → **catalogue** |
| browser tab title and favicon | view-shell.js, view-page-look.js | ~20 | done: the tab title and the tab icon follow the page (an emoji icon drawn as SVG) | no |

## 5. Sidebar

| feature | offidia file(s) | lines | Titus status | server? |
|---|---|---|---|---|
| **head row**: Inbox button (top-left, beside the toggle) and **New ▾** (new page; new database; new AI chat) | view-shell.js, `openSideNewMenu` | ~30 | partial: the Inbox button stands at the head (D-036); *New ▾* missing | new page: no |
| **Inbox**: collects only date reminders (`<time data-remind>` in any page). Badge with the due count; sections *Due* and *Upcoming*; *Mark all as seen*; a due banner over the page; tree rows marked. No mentions, no comments. Seen state is kept in this browser | mention-date.js `openReminderList` and the remind code | ~120 of 298 | partial (D-036, D-045): unlike offidia, the Inbox holds replies in one's threads, mentions and date reminders, each member's own on the server, with its number, *New*, *Earlier* and *Upcoming*, and *Mark all as read*; a reminder that comes while the tab is looked at says so in a toast instead of the banner; the tree's marks later | yes (reminders per member) |
| **Search** item ("Search · Ctrl+P") | view-shell.js | 1 | done (Sidebar.svelte) | yes |
| **Search dialog** (Ctrl+P): all words must match; scope (titles + text / titles / this page); location (under a page); type; date edited or created; sort; `#tag` filters; highlighted snippets; jump to the block; recent pages while the query is empty | search.js | 269 | done (search/), with `#tag` and `-#tag` filters and the *Tags* list (D-047), except kind, which v1 does not have | **yes**: search over titles and text (PRODUCT v1) |
| **Library** item and dialog: Favorites / Recent / Pages tabs; filter by title; sort default / recently edited / name; star toggles; add hidden sections back | library.js | 80 | done: the sidebar's *Library* button and the dialog — tabs with counts, the title filter with marked words, the three sorts, the star toggling without opening the page, the path and day line, the *Add to sidebar* / *Hide from sidebar* pin for the tab's section, and the section heads' ↗ and "N more" rows opening it on their tab (Sidebar.svelte, LibraryDialog.svelte, library.ts, library-dialog.svelte.ts) | favourites: yes |
| **To-dos** item (every to-do across pages, open/done tabs, edit in place) | tasks.js | 199 | partial (D-046): *Tasks* under *Library* opens a page of every to-do, *Mine* or *All*, *Open* or *Done*, open ones by day, each ticked from there; no search, no edit, delete or add in place | yes (a cross-page query) |
| **sections** Favorites · Recent · Pages: the head folds the section; hover shows ↗ (open in Library), `⋯` (section menu) and `+` (Pages only). Settings and folds are per browser | sidebar-sections.js | 182 | done: the three sections in this browser's order, a hidden one not drawn; the Favorites' and Recent's heads fold per browser; every head shows ↗ and `⋯` on hover, Pages its `+` after them. The order, hidden sections, row counts and the Pages sort are kept in this browser, as offidia keeps them (the owner's decision): each person's own sidebar | no |
| section `⋯` menu: Sort (Manual / Recently edited, Pages only); Show (how many rows); Move up; Move down; Hide from sidebar | sidebar-sections.js `openSideSecMenu` | ~25 | done, in offidia's order; Move up / down step among the sections shown (not hidden, with rows) and stand disabled at their ends; Hide says so in a toast with *Undo*. Sort and Show reach the Pages section's top-level rows only, as offidia's; while *Recently edited* stands the tree does not drag (a drop would land in an order not shown — offidia leaves the drag on) | sort by edit: the tree's `edited_at` (done) |
| **"N more"** row: past the section's limit, opens the Library | sidebar-sections.js | ~5 | done: the last row of a section past its *Show* count, opening the Library on that section's tab; Recent counts at most the fifty pages the server answers | no |
| **Favorites** section: favourite pages with their sub-pages foldable; drag to reorder | favorites.js, sidebar-sections.js | 78+~40 | done: every favourite as a row in the member's own order, the open page included, the head folds per browser, dragging a row sends `setPlace` and the answer reorders the rows (FavoritesSection.svelte); sub-pages under a favourite foldable left | **yes**: per-member favourites (table and API); offidia keeps them in the shared document |
| **Recent** section: recently visited pages, per browser | nav.js, sidebar-sections.js | 73+~10 | done: each member's, from the server (D-015); five rows until the section menu's *Show* says otherwise, the open page left out, the head folds per browser | no (kept in the browser) |
| **Pages** tree: fold, icon, title, `.on` for the open page, ancestors unfold on arrival | view-sidebar.js | 102 | done (PageTree.svelte, page-tree.ts, page-tree-folds) | done |
| tree row hover buttons: `+` (add sub-page) and `⋯` (page menu) | view-sidebar.js | ~5 | done | — |
| right-click on any sidebar page row (Pages, Favorites, Recent) opens the same page menu | favorites.js `onSideContext` | ~10 | done: every row answers at the pointer — Pages through its own tree, Favorites and Recent through `row-menu`, which hands the click to the tree's `openPageMenu`; a page the tree does not hold keeps the browser's menu | — |
| drag pages in the tree (before / after / inside; drop into the body = sub-page block) | drag-sidebar.js | 141 | done: tree zones and body drop | no (`setPlace` exists) |
| sidebar resize; peek on hover while hidden; narrow-screen mode | view-shell.js | ~90 | done: resize, mouse peek and narrow floating drawer | no |

### 5a. The page row `⋯` menu, item by item (ui-page-menu.js `openPageMenu` + `pageMenuExtra`, 148 lines)

offidia opens the same menu from a row's `⋯` and from a right-click on any row in the Pages tree, Favorites or Recent.
Favorites and Recent rows have only `⋯` on hover, no `+`.

Order in edit mode:

| # | item | offidia | what it does | Titus status | server? |
|---|---|---|---|---|---|
| 1 | Add sub-page | ui-page-menu.js `addPage` | new page as the last child, opens it | done | no |
| 2 | Duplicate | `duplicatePage` | copies the page with its sub-pages, right after it | done: second in the row menu; the copy opens (D-030) | done (`createCopy`) |
| 3 | Move up | `movePage(id,-1)` | swaps with the previous sibling | done | no (`setPlace`) |
| 4 | Move down | `movePage(id,1)` | swaps with the next sibling | done | no (`setPlace`) |
| 5 | Rename | `openRenamePop` | popover at the row: icon button + title input; Enter or a click outside applies, Esc cancels | done: after *Move down*, offidia's popover at the row; the title and icon written into the page's document by its room (D-014) | done (`setHeader`) |
| 6 | Move to | `openMovePop` | popover: search for a page; the page goes under it (last), or to the top level; not under itself or its descendants | done | no (`setPlace`, `page_cycle`) |
| 7 | Add to / Remove from favorites | `toggleFav` | ☆/★ | done: the row after *Move to…*, *Add* or *Remove* by the favourites list, disabled while it has not answered (PageTree.svelte) | yes (favourites) |
| 8 | Copy link | `pageUrl` | copies `…#p/<id>` | done | no |
| 9 | Open in new tab | `window.open` | | done | no |
| 10 | Export… | `openExportDialog(id)` | Markdown / HTML / PDF of the page, optionally with sub-pages | done: *Export…* in the row menu (and so in Favorites and Recent) and in the open page's `⋯` opens the dialog: the page, with its sub-pages and its pictures and files if asked, Markdown or HTML, read as it stands; one page alone is one file, anything more one `.zip`, whole or not at all; PDF prints the page and its sub-pages through the browser's print dialog, each on a new sheet (D-037) | one page: no |
| 11 | Save as page template | trash-template-history-common.js `pageMenuTplX` | | done: *Save as template* after *Duplicate*, beside *New page from template…* after *Add a page inside* (D-050) | yes (`createTemplate`) |
| 12 | Set as start page | `S.doc.home = id` | the page opened at start (hidden for the current start page) | not planned — `/` opens the latest Recent page (owner's choice, D-033): a start page set by one member would change it for everyone in a shared workspace | — |
| 13 | Delete (to the trash, danger) | `deletePage` | no confirmation; the trash keeps it | done | done |

Outside edit mode, offidia shows only items 8–10.

### 5b. Workspace switcher at the bottom ("offidia demo ▾")

| feature | offidia file(s) | lines | Titus status | server? |
|---|---|---|---|---|
| workspace icon (click opens the icon picker) | view-shell.js `renderWsIcon`, `pickDocIcon` | ~15 | missing | yes (no workspace name or icon in the API; `instance.info` has the version only) |
| workspace name; a click opens the **document menu**. Document: Rename · Change icon · Members… Settings: Theme (system / light / dark) · Keyboard shortcuts (Ctrl+Shift+/) · Language · Date format · AI provider · Check for updates · Privacy policy · Mermaid CDN. Templates…, Trash…, New document…, Download a copy, Split document…, Connect to cloud / file / WebDAV… | ui-more-menu.js `openDocumentMenu`, shortcuts.js `moreMenuExtra`, trash-template-history-common.js `moreMenuDocX` | ~60 | partial: name with version tooltip opens Theme, Keyboard shortcuts and Members; member row, theme flip and trash button remain beside it | rename / icon: yes. Language: no. Members: yes (member list API). The rest: not planned or later → catalogue |
| footer **Trash** button | view-shell.js | 1 | done | no (`trash` list exists) |
| footer **Import** button (the down-arrow icon is *Import*, not download) | view-shell.js, import*.js | — | not planned → catalogue | — |

### 5c. Trash

| feature | offidia file(s) | lines | Titus status | server? |
|---|---|---|---|---|
| Trash dialog: newest first, filter, who and when | trash.js | 198 | done: filter by title only (the trash answers no text); who and when | no (`trash` returns trashedBy and trashedAt) |
| open a trashed page read-only, with a "page in the trash" `⋯` menu | trash-template-history-common.js `trashMoreMenu` | ~30 | done: read-only under a "page in the trash" banner with *Restore* (D-028), not a `⋯` menu row | no (`get` answers a trashed page; the collab room says `gone` → read-only view needed) |
| restore to its old place, or the top level | trash.js | — | done | no (`restore` ready, D-012) |
| delete forever; auto-clean after N days | trash.js | — | refused: D-002 and D-012 (maintainer CLI only) | — |

## 6. Marks on pages

| mark | offidia file(s) | lines | Titus status | server? |
|---|---|---|---|---|
| favourite (★): the topbar star, the row menu item, the Favorites section, Library stars | favorites.js | 78 | partial: the star, the row menu item, the section and the Library stars are done (Shell.svelte, PageTree.svelte, FavoritesSection.svelte, LibraryDialog.svelte, favorites.svelte.ts — the one door to the service, the three reading one cache); sub-pages under a favourite left | yes — server done (D-015): the per-member `favorite_pages` table and the Favorites API, ordered by the member, the same on every device; the star, menu item and section are the web's |
| start page (🏠) | ui-page-menu.js | ~2 | not planned — `/` opens the latest Recent page (owner's choice, D-033): a start page set by one member would change it for everyone in a shared workspace | — |
| tags (a row under the title; `#tag` in search) | page-tags.js | 144 | done: the row under the title, its picker, `#tag` in the dialog and the tags in the HTML and PDF export (D-047); Markdown's front matter left out | yes |
| lock (🔒) | view-page-look.js | ~30 | done: *🔒 Locked* beside the star while the page is locked, a click unlocks (D-039) | no |
| tree-row reminder dot (has-remind) | mention-date.js | ~10 | later (inbox) | yes |

## 7. Widgets (offidia has no "widget" term; these behave as widgets)

| widget | offidia file(s) | Titus status | plan |
|---|---|---|---|
| floating button bottom-right: ✨ AI chat (Ctrl+J) | ai-chat-panel.js | — | not planned → catalogue |
| sidebar panels: Inbox, Search, Library, To-dos | see §5 | partial: Search, Library and the Inbox (D-036) stand in the sidebar; To-dos later | Search v1; the others later or the owner decides |
| page widgets: backlinks bar, page discussion box, stats in `⋯`, viewer zoom | backlinks.js, comments.js, view-page-look.js | partial: the backlinks bar (D-034), the page discussion box (D-035) and the stats in `⋯` are done; the zoom missing | the rest → catalogue |
| live blocks: table of contents, breadcrumb | block-toc-breadcrumb.js | done (D-038) | — |
| toasts ("Link copied") | ui-dialog.js | done | comes with the menu kit |

## 8. History UI (v1)

| feature | offidia file(s) | lines | Titus status | server? |
|---|---|---|---|---|
| version list (opens from `⋯` and Ctrl+Alt+H): auto, manual, restore kinds, time | version-history.js | 247 | done | **yes**: versions grouped by a pause in editing and by who took part (D-007), read from `edits` and `segments` |
| save a version now (Ctrl+Alt+S) | version-history.js | — | done: a name on a version (D-019); Ctrl+Alt+S names the current one | yes |
| open an old version read-only | version-history.js | — | done | yes (the document at a seq) |
| compare with the current page | version-history.js | — | done differently: each version against the one before it, changed characters marked (D-024) | yes (document at a seq) + a client diff |
| restore | version-history.js | — | done | yes (a new edit that brings the old state back; removes nothing) |
| delete versions | version-history.js | — | refused: D-002 and D-007 | — |

## 9. Settings and help

| feature | offidia file(s) | lines | Titus status | server? |
|---|---|---|---|---|
| theme | theme.js | 41 | done: system / light / dark menu and quick flip | no |
| language | i18n.js | 200 | done: en and ru through paraglide; the workspace menu's *Language* submenu switches, keeps the choice in this browser (`localStorage` above the browser's list) and names each language in its own tongue | no |
| keyboard shortcut help (Ctrl+Shift+/) | shortcuts.js | ~40 | done: lists the shortcuts Titus handles | no |
| date format | shortcuts.js, i18n.js | ~20 | missing | no |
| members dialog | people.js | 292 | done: read-only list of signed-in members, their names, pictures and e-mails (D-029) | yes (member list) |

## 10. Export (v1: one page to Markdown)

| feature | offidia file(s) | lines | Titus status | server? |
|---|---|---|---|---|
| copy the page as Markdown; download one page as `.md` | ui-more-menu.js `pageToMarkdown`, export.js (md) | ~70+~60 | done | no |
| HTML, PDF, sub-pages, everything, zip | export.js, zip.js | 491+109 | → catalogue | — |

## 11. Later and not planned, one line each

- Databases (db-*.js, ~9,000 lines) → catalogue
- Comments (comments.js 403) → catalogue; a block's comments done (D-035)
- Page templates (page-templates.js 347) → catalogue
- Media beyond image and file; synced blocks; buttons → catalogue; Mermaid done (D-048); columns done (D-049)
- Page look: zoom (view-page-look.js 481) → catalogue; cover, font, small text, full width and lock done (D-039)
- Tags, To-dos, Reminders and Inbox → catalogue
- People and mentions of people (people.js 292) → catalogue
- AI chat and agent (ai-*.js) → catalogue (not planned)
- Import (import*.js, paste-notion.js) → catalogue (not planned)
- Cloud and file sync, self-update, doc split, mobile → catalogue (not planned; the server replaces them)
- Export beyond one page to Markdown → catalogue

## Counts (every table row in §1–§10, by the first status word in the row)

| status | rows |
|---|---|
| done | 53 |
| partial | 19 |
| missing | 23 |
| later / not planned / refused / → catalogue | 11 |

## Titus has, offidia lacks

- Live co-editing: one Yjs document per page, merge by character inside a block (D-005), per-person undo (D-006), and a
  rejoin that sends only what the room lacks (D-013).
- Server persistence: an edit is stored before it is acknowledged, with its author and time, kept forever, older edits
  sealed to S3 (D-007, D-008).
- Accounts: OIDC sign-in, server sessions, and a held page with its unsaved edits when the session ends (D-010).
- A server-ordered tree with fractional keys, a hide-only trash, and the title copied into the tree in the same
  transaction as the edit (D-012, D-014).
- A save status that names where edits stand, and a warning on leaving with unsaved edits.

## Proposed port lanes (v1, ~30–40 min each, smallest useful first)

Format: name: features (rough offidia lines): dependencies.

1. **L1 menu kit**: menu (keyboard nav, sections, submenus, filter, placement), popover, toast (ui-menu.js 150, parts of
   ui-dialog.js ~60). Depends on nothing; every later lane with a menu needs it.
2. **L2 page row menu + breadcrumbs**: the tree row `⋯` and right-click menu with items 1–6, 8, 9 and 13 of §5a (Add
   sub-page, Move up/down, Rename, Move to, Copy link, Open in new tab, Delete). Topbar breadcrumbs (ui-page-menu.js ~110,
   renderCrumbs 9). Depends on L1. Server ready (`create`, `setPlace`, `delete`).
3. **L3 trash**: the footer trash button, the Trash dialog (who, when, filter), restore, and the read-only view of a
   trashed page (trash.js ~120, trashMoreMenu ~30; the read-only view is done, D-028 — a banner and *Restore*
   instead of the `⋯` menu). Depends on L1. Server ready (`trash`, `restore`, `get`).
4. **L4 slash menu**: `/` trigger, Basic blocks section, filter, hint rows, convert-or-insert, colour rows (ui-slash.js 120,
   withColorSlash ~25). Depends on L1. Toggle headings and the sub-page block join here.
5. **L5 gutter + block menu**: the `+` and `⋮⋮` handle, the block menu (Delete, Duplicate, Move, Turn into, Colour, Copy
   block link), rendering of the block colour (ui-gutter.js 99, ui-block-menu.js ~120, ui-color.js ~40). Depends on L1.
6. **L6 format toolbar + links**: the selection toolbar, Ctrl+K link popover, link click-through, text and background colour
   (ui-format-toolbar.js 119, ui-color.js ~60). Depends on L1.
7. **L7 tree drag**: drag pages before, after and inside (drag-sidebar.js ~100). Depends on nothing; `setPlace` exists.
8. **L8 page mentions + sub-page block**: the `[[`/`@` picker over the tree, a live chip, navigation, the page link block, the
   sub-page block as a link (mention-page.js 106, ~40). Depends on L1.
9. **L9 icon picker**: emoji picker (search, categories, recent); the icon above the title; "Add icon"; callout icons; uses
   writes the document's `page.icon` through the editor model (emoji.js ~250, page-icons subset). Depends on L1.
10. **L10 `⋯` page menu + topbar**: the topbar `⋯` with Copy link, Copy as Markdown, Version history (wired when L14 lands),
    word stats; the theme menu (system / light / dark); keyboard-shortcut help (ui-more-menu.js ~70 incl. `pageToMarkdown`,
    shortcuts.js ~40). Depends on L1. It covers the v1 export.
11. **L11 search server**: an index of titles and block text, updated with each stored edit; a search API. Owner/design call
    on the index; 1–2 server lanes.
12. **L12 search UI**: the sidebar Search item, the Ctrl+P dialog, snippets, jump to the block, recent pages while empty
    (search.js 269, filters trimmed). Depends on L1, L11.
13. **L13 history server**: versions grouped by pause and people, the document at a seq, restore as a new edit. 2–3 server
    lanes; a design brief comes first.
14. **L14 history UI**: version list, read-only view, compare, restore, Ctrl+Alt+H (version-history.js 247). Depends on L1,
    L13.
15. **L15 uploads + image/file blocks**: a server lane for S3 asset upload and serving, then image (upload, paste, drop,
    resize, align, caption, lightbox) and file cards (block-image.js 119, block-image-tools.js 179, drop-files.js 50, file
    ~100). Two or three lanes.
16. **L16 simple table**: a per-cell mergeable model and cell editing, then cell range selection (block-table.js 433,
    block-table-sel.js 270). Two lanes; depends on L1 and L5.
17. **L17 code tools**: language menu, highlighting, copy, wrap toggle, caption (code-highlight.js 168, block-code.js 64).
    Depends on L1.
18. **Owner decision first: favourites, sections and Library.**
    - Per-member favourites (server), the topbar ☆, row menu item 7.
    - The Favorites and Recent sections, the section `⋯` menu, the "N more" fold, the Library.
    - offidia lines: favorites.js 78, sidebar-sections.js 182, library.js 80, nav.js 73.
    - Not in PRODUCT v1, but the owner named them as missing.
