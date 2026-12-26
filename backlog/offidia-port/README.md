# Porting offidia: the backlog

What of offidia (github.com/cr545l/offidia, commit `dc03ad6`, MIT) Titus still lacks, and the order it is ported in.
A working list, not a decision register: a lane that lands ticks its rows here, and the scope itself is settled in
[PRODUCT.md](../../docs/PRODUCT.md) and D-001, D-015.

| File | Holds |
|---|---|
| [features.md](features.md) | the editor's block types and menus and the whole app shell, feature by feature, with Titus's status |
| [behaviour.md](behaviour.md) | the editor's behaviour key by key, and the reactions to hover, press, focus and selection on every surface |
| [catalogue.md](catalogue.md) | everything else (databases, media, comments, templates, page look, export, import, AI, sync), with what is not applicable to a server app and why |

The three were read off offidia's code and checked against Titus `main` on 2026-12-18; offidia line numbers are worth a
spot-check before copying.

## Order of the lanes

Each lane is 30–40 minutes of work. Menus, popovers, toasts, tooltips and the command palette come from `@ui-sdk/svelte`
and are dressed in offidia's look and motion, not written anew.

Status as of 2026-12-23. **Next** marks the lanes running or briefed now; the rows in features.md and behaviour.md
hold the detail.

**A. The editor is usable**

| # | Lane | Status |
|---|---|---|
| 1 | Menu kit: the UI SDK menu, popover, toast and tooltip in offidia's look and motion | done for the menu and the toast; a popover, custom select and date inputs come with the lanes that need them |
| 2 | Slash menu: every item for the block types Titus has, filtering, colours | done |
| 3 | The block gutter `+` and `⋮⋮`, the block menu, block colours shown | done; the block menu's *Comment* where comments can be written (D-035) |
| 4 | Block selection: Esc, shift-click, the rubber band, the keys on a selection | done |
| 5 | Block drag and drop: the drop line, nesting by horizontal distance, several blocks at once | done: one block with its subtree, several selected blocks at once, the drop on a sidebar page; the FLIP slide is left |
| 6 | Format toolbar, links (Ctrl+K), text and background colour | done (D-027); math waits for its feature |
| 7 | Inline markdown and text assists (`**x**`, `` `x` ``, `~~x~~`, `->`), `:emoji:` | done for inline markdown and the `:name` emoji menu; what is left is in behaviour.md §4 |
| 8 | Copy and paste of several blocks: Markdown, HTML, the editor's own blocks | done: files and images, the editor's own blocks, multi-line text as Markdown, HTML from other apps |
| 9 | The empty page, a click below the last block, and the partial behaviours listed in behaviour.md | done for the empty page and the click below the last block; the partial rows left stand in behaviour.md |

**B. The app shell**

| # | Lane | Status |
|---|---|---|
| 10 | The page row `⋯` menu and the breadcrumbs | done: *Export…* exports a page, with its sub-pages and files if asked, as Markdown, HTML or PDF (print) (D-037); *Set as start page* not planned (D-033) |
| 11 | Dragging pages in the tree | done, with the drop into the body as a sub-page block |
| 12 | The trash with restore | done, with the read-only trashed page (D-028) |
| 13 | The icon and emoji picker | done for emoji and coloured Lucide page icons; image icons are left |
| 14 | Page mentions (`[[`, `@`) and the sub-page block | done: `[[` and `@` with a live chip, the sub-page block and the page link block |
| 15 | The page `⋯` menu, the theme menu, the shortcut help, export to Markdown | done: the menu, the export (*Copy as Markdown*, and *Export…*, the row menu's dialog on the open page), the theme menu with "system" (from the workspace name) and the shortcut help (Ctrl+Shift+/) |
| 16 | The sidebar's sections: Favorites and Recent (each member's own, on the server, D-015), the Library | done: the three sections, the Library, each head's ↗ and `⋯` menu and the "N more" row; section settings live in the browser |

**C. Needs the server**

| # | Lane | Status |
|---|---|---|
| 17 | Search: the index, then the Ctrl+P dialog | done (D-018) |
| 18 | History: versions, the page at a point, restore; the version list, compare | done (D-019, D-024) |
| 19 | The member list | done (D-029) |
| 20 | Uploads, then the image and file blocks | done (D-025, D-026) |
| 21 | Simple tables | left; a design brief first (a mergeable text per cell) |
| 22 | Code tools: language, highlighting, copy, wrap | done for the language menu, highlighting, copy and wrap; a caption is left |

**D. After the first version (D-001)**

Templates, page look, dates with reminders and the inbox, synced blocks, buttons, columns, Mermaid, equations,
databases. The design of databases is settled in D-052, D-053 and D-054. Built: the database's page with its table,
board and list, filters and sorts of one's own, and *New database* from the sidebar. Left: a row's properties above
its text, the side panel, CSV, and the second wave.
