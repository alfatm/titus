# offidia features outside the editor and the shell: a catalogue for the Titus port

Scope: everything in offidia except the editor's blocks and keys and the app shell (covered by two other catalogues).
Read from offidia's README, the format comment in `src/index.html`, the English dictionary `src/js/i18n-en.js`
(grouped by source file, so it lists every string each file shows) and the code itself. Titus checked at `main`
(`frontend/src`, `api/*.graphql`, `docs/PRODUCT.md`, `docs/decisions/*`).

Paths are offidia's `src/js/` unless given otherwise; `file:a-b` are rough line ranges.

## Legend

| Column | Values |
|---|---|
| Server work | **none**: client only, the data lives in the page's own Yjs document · **uploads**: needs the S3 upload/serve endpoint that v1's image and file blocks need anyway · **cross-page**: reads many pages at once, so needs a server index/query or a different document layout (see note 1) · **yes**: other server work, named |
| Titus status | **missing** / **partial** (what exists) / **present**, then the plan from `docs/PRODUCT.md` and D-001: **[v1]** in the first version, **[later]** a later wave, **[not planned]** D-001 says not planned, **[unlisted]** PRODUCT.md does not mention it |
| Applicable? | **yes** / **partly** (what part) / **n/a** with the reason |

## Notes that cut across many rows

1. **offidia holds the whole notebook in memory.** Every database view, rollup, relation picker, search, backlink list,
   task list, tag list and reminder inbox simply scans `S.doc.pages`. Titus keeps one Yjs document per page and loads
   one page at a time. Each "cross-page" row below needs either a server index (Postgres, fed from the journal or from
   the client) or the data kept in one document (for databases: the row properties in the database page's document,
   the row bodies in their own pages). For databases D-052 settles it: a row's values live in the row's own page.
2. **Assets.** offidia embeds every image and file as a `data:` URL inside the HTML file (100 MB cap per file, images
   scaled to 1800 px). In Titus they go to S3. One upload/serve API (needed for v1 image and file blocks) covers covers,
   image icons, custom emoji, the files property, media blocks, attachments and every import.
3. **People.** offidia's `people` list is names imported from Notion, editable by hand; offidia itself never knows who
   edited. Titus has real members (OIDC) and records the author of every edit, but the API answers only `whoami`. A
   member list query is needed by the person property, `created_by`/`last_edited_by`, @-mentions of people and
   comment authors.
4. **Nothing deletes for good from the web** (D-002, D-012). Every "delete permanently", "empty trash", "auto-delete
   after N days" and "clear history" in offidia is n/a.
5. **Undo.** offidia's "one commit = one undo" is global; Titus undo is each member's own (D-006). Features promising
   "a single undo takes it back" (imports, AI edits, button runs, automations, version restore) must map to the
   member's own Yjs undo, or say they do not.
6. **Single-file machinery.** Saving into the HTML file, WebDAV, Dropbox, Google Drive, the self-update, the document
   size limit and split, the mobile wrapper and the `window.offidia` script API exist because offidia has no server.
   PRODUCT.md already drops them; they are listed below as n/a for completeness.

---

## 1. Databases (`db-*.js`, 9 043 lines with CSS)

Model: a database is a page with a `db` field `{ props, views, automations?, layout?, defaultTemplate? }`; its child
pages are the rows, each row's values in `row.props[propId]`; an inline database is a `{type:'database', db}` block.
All of this is **[later]** in Titus (D-001: "Databases come in a later wave"). Status is **missing** for every row of
sections 1.1 to 1.11 unless noted.

### 1.1 Database containers and property types

| Feature | offidia files, lines | What it does | Server work | Titus status | Applicable? |
|---|---|---|---|---|---|
| Full-page database | db-core.js:130-142, db-create.js:34-40 | A page whose body is the database; created from the sidebar or `/`; starts with a title property and three empty rows (table/list) or a seeded property (status for board, date for calendar). | cross-page (rows are child pages) | missing [later] | yes |
| Inline database block | db-create.js:42-77, db-core.js:5-7 | `/table`, `/board`, `/list`, `/gallery`, `/calendar`, `/timeline`, `/chart`, `/form`, `/feed` insert a database inside a page; the database page's parent is the host page. | cross-page | missing [later] | yes |
| Title property | db-core.js:10, 46-104 | The single, always-first property; its value is the row page's title. | none | missing [later] | yes |
| Text, Number, Checkbox, URL, Email, Phone | db-core.js:10-19, db-values.js:2-198 | Plain typed values with inline editing; URL/email/phone render as links; number has formats: plain, with commas, percent, won, dollar (db-core.js:37). | none | missing [later] | yes |
| Select, Multi-select | db-core.js:10-26, db-popovers.js:193-305 | Options with ten colours (default + 9); pick or create by typing; edit option name/colour; delete option. | none | missing [later] | yes |
| Status | db-core.js:22-44, db-values.js:15-34, db-popovers.js:510-561 | Options in three groups (To-do, In progress, Done) with a default option back-filled to empty rows; boards and charts can group by status group. | none | missing [later] | yes |
| Date and date range | db-prop-types.js:77-135, db-popovers.js:318-365, ui-datetime.js | `YYYY-MM-DD[THH:MM]` or `start/end`; calendar picker with "include time", end date, loose parsing of typed dates; formats follow the chosen date locale. | none | missing [later] | yes |
| Person | people.js:144-188, db-core.js:15 | Multi-value list of member ids picked from the people list; type a name to add a person. | yes: member list API (note 3) | missing [later] | yes (members come from OIDC, not typed in) |
| Files & media | db-files-button.js:1-96, db-popovers.js:739-763 | List of `{name, src, type, size}`: upload (embedded) or link; image preview, open, download; per-file size cap. | uploads | missing [later] | yes |
| Created time, Last edited time | db-core.js:14, db-values.js:85-105 | Read-only, from the row page's `created`/`updated`. | yes: page created/updated times (Postgres has `created_at`; last edit from the journal) | missing [later] | yes |
| Created by, Last edited by | db-core.js:15, people.js:8-10, 71-75 | Read-only, from the row page's `by`/`editor`; offidia only has them for Notion imports. | yes: authors from `pages.created_by` and the journal | missing [later] | yes (Titus knows the real authors) |
| Formula | db-formula.js (whole, 448) | Expression over other properties; see 1.2. | none (cross-page when it reads relations) | missing [later] | yes |
| Relation (one- and two-way) | db-relation-rollup.js:1-174, db-popovers.js:649-738 | Value = row ids of a target database (or this one); two-way relations keep a paired property in the target in step; changing the target clears links; links to trashed rows are purged and restored with them. | cross-page (target rows' titles, paired writes into another database) | missing [later] | yes |
| Rollup | db-relation-rollup.js:175-248, db-core.js:26-30 | Through a relation, reads a target property and computes one of 22 calcs: show original/unique, count all/values/unique/empty/not empty, percent empty/not empty, sum, average, median, min, max, range, checked/unchecked/percent, earliest/latest date, date range in days. | cross-page | missing [later] | yes |
| Button property | db-button-steps.js (whole, 628) | A per-row button running ordered steps; see 1.9. | none (cross-page for steps that touch other databases) | missing [later] | yes |
| ID (unique_id) | db-prop-types.js:136-149, db-popovers.js (ID prefix) | Auto-number with an optional prefix (`TASK-12`); assigned on creation, duplication and CSV import. | yes: the counter must be server-assigned or CRDT-safe, or two members creating rows at once get the same number | missing [later] | yes |
| Property operations | db-popovers.js:366-509, 764-850, db-values.js:137-198 | Rename, change type (values converted), duplicate, delete (views and formulas fixed), insert left/right, hide in view, sort/filter/group by it, wrap, freeze up to, pin under title, open layout. | none | missing [later] | yes |

### 1.2 Formula language

| Feature | offidia files, lines | What it does | Server work | Titus status | Applicable? |
|---|---|---|---|---|---|
| Parser and evaluator | db-formula.js:1-160, 347-393 | Hand-written tokenizer, parser and tree evaluator (no `eval`); values: number, text, boolean, date (with time, with range end), list, empty. Operators `+ - * / % ^`, `== != > >= < <=`, `and or not`, `?:`, string and boolean literals; `if`/`ifs`/`and`/`or` short-circuit. | none | missing [later] | yes |
| Function library | db-formula.js:284-337 | prop, if, ifs, and, or, not, empty, concat, join, format, length, contains, test (regex), replace, replaceAll, lower, upper, trim, startsWith, endsWith, repeat, slice/substring, first, last, at, unique, toNumber, abs, ceil, floor, round(digits), sqrt, cbrt, pow, exp, ln, log10, log2, sign, mod, min, max, sum, mean/average, median, pi, e, now, today, dateAdd, dateSubtract, dateBetween (years…minutes), formatDate (YYYY, MMMM, dddd, HH, A …), parseDate, dateStart/start, dateEnd/end, dateRange, year, month, date, day, hour, minute, timestamp, fromTimestamp, id. | none | missing [later] | yes |
| Errors, cycles, renames | db-formula.js:115-139, 394-448 | Localised error messages with positions; circular reference detection; renaming a property rewrites `prop("…")` in every formula; result kind (number/date/text) picks formatting. | none | missing [later] | yes |
| Formula editor | db-popovers.js:618-648 | Editor popover with live check, first-row preview, clickable property list and function help. | none | missing [later] | yes |

### 1.3 Views

| Feature | offidia files, lines | What it does | Server work | Titus status | Applicable? |
|---|---|---|---|---|---|
| View tabs and settings | db-render.js:62-165, db-popovers.js:912-1021 | Several named views per database: add, rename, duplicate, delete, reorder; view settings (layout, preview, card size, open pages in, property visibility, data source settings, automations, page layout, CSV export/import/merge, open as full page, lock). | none | missing [later] | yes |
| Table | db-view-table.js:4-116, db-colorder.js | Rows × properties; resize columns (double-click fits), reorder columns per view, wrap and freeze columns, hide properties, "+ New" row, footer calculations, row count. | cross-page | missing [later] | yes |
| Board | db-view-board.js, db-group.js | Columns by a select/status property (or status group); drag cards between columns changes the value; per-column count or calculation; hide empty groups. | cross-page | missing [later] | yes |
| List | db-view-list-gallery.js:2-17 | One line per row with icon, title and visible properties. | cross-page | missing [later] | yes |
| Gallery | db-view-list-gallery.js:18-41, db-core.js:96-97 | Cards with a preview (none, a files property, or page cover/content) in small/medium/large sizes. | cross-page | missing [later] | yes |
| Calendar | db-view-calendar.js | Month grid by a date property; previous/next month; "new on this date"; drag events to another day; count of rows without a date. | cross-page | missing [later] | yes |
| Timeline | db-view-timeline.js:1-276 | Gantt-style bars by a date property, optional end-date property; scales day, week, month, quarter, year; drag or resize bars to change dates; click empty cell to create; optional table on the left; dependency arrows (1.7). | cross-page | missing [later] | yes |
| Chart | db-view-chart.js (whole, 418) | SVG charts without a library: vertical bar, horizontal bar, line, donut; X axis or "slice by", date grouping, status-group grouping, Y aggregation of a property, second grouping (stacked series), omit empty, sort, palette (option colours or 8-colour palette, monochrome), height, values, gridlines, legend, tooltips; click a mark to list its rows. | cross-page | missing [later] | yes |
| Form | db-view-form.js (whole, 292) | Build mode: pick properties as questions, reorder, question text and description, required, add question with a new property. Fill mode: typed inputs with validation; submit adds a row; response count; full-screen fill. | cross-page (submit creates a row page) | missing [later] | yes (fill by members only; Titus has no public forms) |
| Feed | db-view-feed.js | One card per row with icon, title, non-empty properties and the row body read-only (faded when long); option to hide the body. | cross-page (reads every row's body) | missing [later] | yes |
| Search inside a database | db-render.js:114-121, db-csv.js:118-123 | A search box filtering the current view's rows by text of title and values. | cross-page | missing [later] | yes |
| Database lock | view-page-look.js:28-48, db-popovers.js ("Lock database") | Locks views and properties against accidental change; unlock again from the bar. | none | missing [later] | yes (a soft guard; everyone may unlock) |

### 1.4 Filters, sorts, grouping, calculations

| Feature | offidia files, lines | What it does | Server work | Titus status | Applicable? |
|---|---|---|---|---|---|
| Filters | db-filter-sort.js:1-67, 102-207 | Operators by kind: contains, does not contain, is, is not, starts with, is empty/not empty, before, after, on or before, on or after, checked/unchecked; relative dates (today, yesterday, tomorrow, one week/month/year ago or from now, or "N days from today"); nested and/or filter groups; filter chips under the bar. | cross-page (evaluated over all rows) | missing [later] | yes |
| Sorts | db-filter-sort.js:68-101, db-popovers.js:892-911 | Multi-level ascending/descending sorts; without sorts rows keep manual order. | cross-page | missing [later] | yes |
| Grouping and sub-grouping | db-group.js (whole, 326) | Group rows (table, list, gallery, board) and sub-group; dates by relative (last 30/7 days, next 7/30) / day / week / month / year, text by first letter, numbers by interval, options by option or status group; sort groups; hide empty; fold and hide groups; "new in this group" presets the value; drag between groups changes it. | cross-page | missing [later] | yes |
| Column and group calculations | db-calc.js (whole, 162) | Footer calculation per property (count, values, unique, empty, not empty, percents, sum, average, median, min, max, range, earliest, latest, date span, checked) and a group/board-column header calculation. | cross-page | missing [later] | yes |

### 1.5 Rows: editing, selection, drag

| Feature | offidia files, lines | What it does | Server work | Titus status | Applicable? |
|---|---|---|---|---|---|
| Add, delete, duplicate, reorder rows | db-rows.js (whole, 121) | New rows (filled from the view's simple filters), duplicate with sub-tree, delete to trash, manual order, row context menu. | yes: page create/move per row; cross-page | missing [later] | yes |
| Cell editing | db-popovers.js:93-192 | Inline editors per type; Tab/Enter move to the next cell. | none | missing [later] | yes |
| Cell range selection | db-cellsel.js (whole, 287) | Drag or Shift+click a cell range; clear, copy, cut, paste as TSV (spreadsheet interop), arrows, and edit all selected cells of a column at once. | none | missing [later] | yes |
| Multi-row selection and bulk actions | db-multiselect.js (whole, 280) | Row checkboxes, Shift range, rubber-band from the left margin; bulk delete, duplicate, set one property on all selected rows. | none | missing [later] | yes |
| Drag rows, cards, events | db-drag.js:1-110 | Drag to reorder table rows, move board cards between columns, move calendar events between days. | none | missing [later] | yes |
| Drag blocks into a database | db-drag.js:111-229 | Dropping page blocks on a database turns each into a row (text = title, children = body, a subpage block becomes the row itself); drop position, group and day are respected. | cross-page (moves blocks from one page's document into new row pages) | missing [later] | yes |

### 1.6 Row pages

| Feature | offidia files, lines | What it does | Server work | Titus status | Applicable? |
|---|---|---|---|---|---|
| Open row as side peek, center peek or full page | db-peek.js (whole, 188) | Per-view "open pages in" setting; the full editor runs inside the peek; previous/next row (Ctrl+Shift+K/J); switch peek mode; open as full page. | none | missing [later] | yes |
| Row properties on the row page | db-row-layout.js:75-138 | Properties shown above the body, editable in place. | none | missing [later] | yes |
| Customize layout | db-row-layout.js:1-74, 139-244 | Per database: pin up to 15 properties under the title (names optional), hide when empty / always hide with "N more properties", main section order, named collapsible sections, details panel on the right, show property icons, full width for all row pages. | none | missing [later] | yes |

### 1.7 Sub-items and dependencies

| Feature | offidia files, lines | What it does | Server work | Titus status | Applicable? |
|---|---|---|---|---|---|
| Sub-items | db-subitems-deps.js:1-428 | Turn on per database: a two-way self-relation pair (Parent item / Sub-items); views show nested (expand/collapse, expand all), parents only, or flat; "+ New sub-item"; drag a row onto another to nest; parents of matching rows shown when filtered; progress badge and an optional "percent done" rollup; turn off keeping or deleting the pair. | cross-page | missing [later] | yes |
| Dependencies | db-subitems-deps.js:429-659 | Turn on per database: a Blocked by / Blocking pair; drag a timeline bar's dot onto another row to link, click an arrow to unlink; cycle refusal; blocked rows marked when the blocker is not done; auto-shift dependent dates (only when overlapping / keep the gap / off), skip weekends; arrows per view. | cross-page | missing [later] | yes |

### 1.8 Automations

| Feature | offidia files, lines | What it does | Server work | Titus status | Applicable? |
|---|---|---|---|---|---|
| Database automations | db-automations.js (whole, 235) | Named rules, on/off: trigger "page added" (by a person: new, form, button; not CSV/import/duplicate) or "property changes [to value]"; actions set properties of the same row (value, today, clear). Run inside the same commit; automation-made changes do not trigger others. | none if run by the editing client; yes if they must run when no client is open (they never need to: triggers are client edits) | missing [later] | yes (note 5: the run joins the member's own undo) |

### 1.9 Database button property

| Feature | offidia files, lines | What it does | Server work | Titus status | Applicable? |
|---|---|---|---|---|---|
| Steps | db-button-steps.js:1-66, 143-357 | Ordered steps: edit property, add page to a database, open page or URL (side/center/full), show confirmation (cancel stops), change page icon. | cross-page for targets in other databases | missing [later] | yes |
| Targets and values | db-button-steps.js:7-17, 211-357 | Targets: this row, the page made in an earlier step, rows related through a relation, rows of a database matching and/or filters. Values: fixed (with `{{Property}}` substitution), +1/-1 increments, clear, today/now, this row, the made page, copy from this row, a formula; multi-value modes set/add/remove/toggle. | cross-page | missing [later] | yes |
| Button editor | db-button-steps.js:407-628 | Settings dialog: label, step list, per-step target, filters and value editors; keeps working across property renames and deletions. | none | missing [later] | yes |

### 1.10 Row templates and linked views

| Feature | offidia files, lines | What it does | Server work | Titus status | Applicable? |
|---|---|---|---|---|---|
| Row templates | db-row-templates.js (whole, 112) | Template pages under a database (`tpl: true`, hidden from views) with preset values and body; "New from template", empty page, edit, duplicate, delete, default template applied to every new row, banner while editing one. | cross-page | missing [later] | yes |
| Linked views | db-linked.js (whole, 143) | A database block showing another database with its own views (filters, sorts, visibility); each tab can point at a different source; "go to source". | cross-page | missing [later] | yes |

### 1.11 CSV

| Feature | offidia files, lines | What it does | Server work | Titus status | Applicable? |
|---|---|---|---|---|---|
| Export CSV | db-csv.js:70-95 | Current database as CSV (also inside exports, section 16). | none (cross-page for row values) | missing [later] | yes |
| Import CSV as rows | db-csv.js:1-69 | Adds rows from a CSV whose first line names the properties; new columns get inferred types. | yes: bulk row creation | missing [later] | yes |
| Merge CSV | db-csv-merge.js (whole, 111) | Map CSV columns to properties (ignore, new property), add-only or update rows by a key column; empty cells do not clear; missing options created; counts of adds and updates. | yes: bulk row creation | missing [later] | yes |

---

## 2. Block buttons and synced blocks (`block-button.js`, `block-synced.js`, 597 lines + 92 CSS shared with Mermaid)

| Feature | offidia files, lines | What it does | Server work | Titus status | Applicable? |
|---|---|---|---|---|---|
| Button block | block-button.js:70-293 | A labelled button with an icon running steps in order: insert a block template above/below (edited in place as the button's children), open page, create subpage (`{{date}}` in the title), open URL, add a row to a database; one undo for the run. | cross-page for "add row" and "create subpage" | missing [later] | yes |
| Synced block | block-synced.js (whole, 304) | Blocks that stay identical wherever pasted: content stored at the original only, copies hold a reference; "Copy and sync", list of places, go to original, unsync one or all, turn selection into a synced block; a copy becomes the original if the original goes. | yes: copies live in other pages' documents, so edits must reach every page holding a copy (a shared Yjs sub-document or a server relay) | missing [later] | yes |

## 3. Mermaid (`block-mermaid.js`, 540 lines)

| Feature | offidia files, lines | What it does | Server work | Titus status | Applicable? |
|---|---|---|---|---|---|
| Built-in Mermaid renderer | block-mermaid.js:1-103, 144-540 | A code block in language `mermaid` shows code, split or preview; a small built-in SVG renderer draws flowchart/graph (directions, node shapes, labelled edges, subgraphs) and sequenceDiagram. | none | done (D-048): the real `mermaid` package, loaded on the first diagram, draws every type it knows; the views are code, both and diagram | yes |
| Online renderer toggle | block-mermaid.js:47-82 | Opt-in setting per browser: load mermaid from jsDelivr to draw every diagram type. | none | not planned (D-048): the bundled library draws every type, with no third party | no |

## 4. Math (`tex-mathml.js`, `block-equation.js`, 368 lines)

| Feature | offidia files, lines | What it does | Server work | Titus status | Applicable? |
|---|---|---|---|---|---|
| TeX to MathML converter | tex-mathml.js (whole, 213) | No-library converter: scripts, `\frac \binom \sqrt[n]`, Greek, operators, relations, arrows, big operators with limits, `\left…\right`, accents, `\text \mathrm \mathbf \mathbb \mathcal`, matrix/pmatrix/bmatrix/vmatrix/cases/aligned/array; unknown commands shown in red. | none | present: Temml converts in its place (D-040) | yes |
| Block equation | block-equation.js:100-136 | `{type:'equation', tex}` with a TeX edit popover. | none | present (D-040): its TeX the block's plain text, drawn as a displayed formula, edited in the inline equation's popover; no *Edit equation* row in the block menu | yes |
| Inline equation | block-equation.js:1-99 | `<span data-tex>` inside text; `$$…$$` while typing, Ctrl+Shift+E turns the selection into TeX; click to edit. | none | present (D-040) | yes |

## 5. Media (`block-media.js`, `block-image*.js`, `drop-files.js`, 1 189 lines)

| Feature | offidia files, lines | What it does | Server work | Titus status | Applicable? |
|---|---|---|---|---|---|
| Image block: insert | block-image.js:1-56 | Pick, paste or drop images; scaled to 1800 px and embedded; or by URL. | uploads | partial: `image` block type in the schema, renders a placeholder [v1] | yes |
| Image block: bring a remote image in | block-image.js:54-119 | Fetches a pasted remote image (e.g. from Notion) into the file when the site allows CORS; warns on expiring signed URLs. | yes: a server-side fetch avoids CORS (guard against SSRF) | missing [v1-adjacent] | yes |
| Image tools | block-image-tools.js (whole, 179) | Resize by dragging (width), align left/center/right, caption, replace, original size, download, full-screen lightbox with zoom. | none | missing [v1] | yes |
| File block | block-media.js:421-470 | File card with name and size; open, download; embedded, external URL, or a file next to the HTML file. | uploads | partial: `file` block type in the schema, placeholder [v1] | yes (the "file next to the HTML file" kind is n/a) |
| Video, audio, PDF blocks | block-media.js:1-215, 439-470 | Players for embedded or linked media; PDF viewer with adjustable height; large-file prompt (embed vs link). | uploads; sound and video served in byte ranges (D-025) | present: the browser's player for a video or an audio from an upload or an `https` address, a PDF's viewer from an upload alone with its height dragged or keyed, *Show as a file* and back (D-041); a pasted `https` address of a video or an audio file offers *Video* or *Audio* (D-043); no large-file prompt (every upload is an asset, D-025) [v1] | yes |
| Web bookmark | block-media.js:346-369, 482-560 | Card with title, description and thumbnail fetched from the page (works only where the site allows CORS), editable by hand, refetch. | yes: server-side unfurl of the URL (SSRF guard) | done (D-043): the card stands at once and the server's preview (D-042) fills its empty fields; *Edit bookmark* (the picture uploaded or none), *Refresh*; exported and archived with its picture and icon | yes |
| Embed | block-media.js:217-300, 400-420 | Sandboxed iframe; YouTube (nocookie), Vimeo, Figma, Google Maps, Google Docs/Drive, CodePen URLs turned into embed URLs; `<iframe>` code accepted; resizable height; offline notice. | none | done (D-043): RuTube, VK Video and Yandex Maps added; a site outside the known services framed without `allow-same-origin`; an address of this install or an `http` one on an `https` page shown as a card | yes |
| Turn into embed / bookmark / link | block-media.js (menus) | Switch a URL between bookmark, embed and plain link. | none | done (D-043): *Turn into embed* / *Turn into bookmark* in the block menu; a pasted bare address lands as a link with a menu offering *Bookmark*, *Embed*, *Video* or *Audio* | yes |
| Drop files on the window | drop-files.js (whole, 50) | Dropping images/files adds them to the page; dropping a folder or note files starts an import; dropping the HTML file itself connects it. | uploads | missing [v1 for images/files] | partly: the "connect this HTML file" drop is n/a |

## 6. Simple tables (`block-table.js`, `block-table-sel.js`, 739 lines)

| Feature | offidia files, lines | What it does | Server work | Titus status | Applicable? |
|---|---|---|---|---|---|
| Table block | block-table.js:1-33, 310-433 | `{type:'table', rows, hrow, hcol, bg, colW}`; cells hold inline HTML; Tab/Shift+Tab/Enter navigation; Markdown pipe table paste. | none | missing [v1] | yes |
| Row and column menus | block-table.js:34-121, 270-309 | Insert above/below/left/right, move, duplicate column, delete, clear contents, row/column/cell colour; drag handles to move rows and columns; header row and header column toggles. | none | missing [v1] | yes |
| Column widths | block-table.js:122-180 | Drag a border to set a width, double-click to fit. | none | missing [v1] | yes |
| Add bars | block-table.js:181-269 | "+" bars: click adds a row/column/both; dragging adds or removes trailing empty ones. | none | missing [v1] | yes |
| Cell range selection | block-table-sel.js (whole, 270) | Drag, Shift+click or Shift+arrows select cells; clear, copy/cut/paste grids, colour, arrows, Enter edits, Esc selects the table. | none | missing [v1] | yes |
| Co-editing granularity | (Titus concern) | offidia stores the table as one array; two members editing different cells must not overwrite each other. | none (a Y.Array of Y.Text cells in the page document) | missing [v1] | yes |

## 7. Comments (`comments.js`, 447 lines)

| Feature | offidia files, lines | What it does | Server work | Titus status | Applicable? |
|---|---|---|---|---|---|
| Inline comments on a selection | comments.js:1-113, 291-340 | `<span data-comment>` marks the text; thread follows the block; Ctrl+Shift+M or the format toolbar. | none for storage in the page document; yes to record the author | done (D-035): the server writes the mark, not the browser, and the thread outlives its text | yes |
| Block comments | comments.js:331-340 | Thread on a block from the block menu; badge on the row. | as above | done (D-035): from the block menu, Ctrl+/ and Ctrl+Shift+M, the badge on the row; unlike offidia every open thread of the block shows, each comment names its author, and a thread outlives its block | yes |
| Page discussion | comments.js:216-263 | Threads under the title; "Add comment" button; can be hidden per page. | as above | done (D-035); hiding it per page (*Customize page*) left out | yes |
| Replies, edit, resolve, reopen, delete | comments.js:114-215 | Thread operations; resolved threads hidden until reopened; deleted with their block. | as above; "delete" only hides (note 4) | done (D-035) at the block: resolved threads behind *Show resolved*; unlike offidia every open thread shows, authors are named, deleting asks first, and a thread outlives its block | yes |
| Comments panel | comments.js:340-403 | Open and resolved tabs, go to location; count in the page menu. | none | done (D-035); unlike offidia, the threads of a deleted block or text are kept and shown, under *The text was deleted*, where they can still be answered | yes |
| Authors | comments.js:4 | offidia comments are personal notes with no author (only imported ones carry `by`). | yes: author = member id, shown with name/avatar; mentions or notifications would need more | done (D-035): the author's name on every comment, only the author edits or deletes it; the avatar, mentions and notifications missing | yes (multi-user needs authors) |

## 8. People and members (`people.js`, 292 lines)

| Feature | offidia files, lines | What it does | Server work | Titus status | Applicable? |
|---|---|---|---|---|---|
| People list | people.js:1-88 | `doc.people` of `{id, name, avatar, email, notion}` filled by imports; avatars or initials. | yes: replaced by the members table (note 3) | partial: members exist, `whoami` only | partly: the list itself comes from OIDC |
| @-mention of a person | people.js:89-143 | `<span data-person>` chip showing the current name. | yes: member list API | done (D-036): in a comment and in a page's text, showing the member's current name; a member named in a comment finds it in their Inbox | yes |
| Members dialog: rename | people.js:241-292 | Edit names of imported people (Notion withholds guests' names); shows each person's uses. | none | missing | n/a: names come from the identity provider at sign-in |
| Merge people across documents | people.js:189-240 | Remaps person ids when importing another offidia document. | none | missing | partly: only for the offidia importer |

## 9. Mentions, dates, reminders, backlinks (646 lines)

| Feature | offidia files, lines | What it does | Server work | Titus status | Applicable? |
|---|---|---|---|---|---|
| Page mention and link menu | mention-page.js (whole, 106) | `[[` or `@` opens a page search; inserts `<a data-page>` showing the live title and icon; link to a block; "New page …" creates a subpage and links it; missing targets unwrap to text. | cross-page (titles from the tree; Postgres has them) | missing [v1: "links between pages"] | yes |
| Date mention | mention-date.js:1-107, 269-298 | `@today`, `@tomorrow`, `@2026-12-25`, natural phrases in four languages (day after tomorrow, Dec 25, tomorrow 15:00); stored as `<time data-date>`, shown relative (today, tomorrow). | none | done (D-044): English and Russian; stored as the plain date, drawn in the reader's words | yes |
| Date chip popover | mention-date.js:108-167 | Calendar, time, reminder choice, delete. | none | done (D-044, D-045): calendar, time, today, remove, and *Remind* with offidia's two lists and whom it names | yes |
| Reminders | mention-date.js:164-268 | `data-remind` offsets (on the day 9 AM, 1/2 days or 1 week before, at time, N minutes/hours before); due ones raise an in-app banner, sidebar Inbox with dot markers, optional browser notifications; seen-state kept per browser. | yes: cross-page index of date chips; per-member seen state and recipient (whose reminder?) | partial (D-045): set in the date's popover, by `@remind`, or by the slash row; the server keeps each reminder and its members in the index and tells it in the Inbox at its moment, and an open tab says so in a toast; no browser notifications (D-036) | yes |
| Reminder inbox | mention-date.js:212-268 | Due and upcoming lists, mark all as seen, go to the chip. | yes, as above | done (D-045): a reminder that fell due is an Inbox entry, and *Upcoming* lists those still to come; an entry is read once its block shows, on the server for each member | yes |
| Backlinks | backlinks.js (whole, 50), view-page-look.js:406-420 | Pages linking to this one, collapsed button with count / expanded / hidden per page. | cross-page: link index | missing [unlisted] | yes |
| Date picker | ui-datetime.js (whole, 131) | Shared calendar popover (month navigation, today, clear) used by chips and database dates. | none | missing | yes |

## 10. Tasks (`tasks.js`, 228 lines)

| Feature | offidia files, lines | What it does | Server work | Titus status | Applicable? |
|---|---|---|---|---|---|
| Task collection | tasks.js (whole, 199) | Sidebar "Tasks": every to-do block of every page, grouped by page, open/completed tabs, search; check, edit, delete and add to-dos in place; locked pages read-only; synced copies counted once. | cross-page: index of to-do blocks, and edits written into each page's document | partial (D-046): a page of every to-do, by day or ticked, *Mine* or *All*, ticked in place; not grouped by page, no search, no edit, delete or add | yes |

## 11. Page templates (`page-templates.js` 347 + shared 290 + CSS 58)

| Feature | offidia files, lines | What it does | Server work | Titus status | Applicable? |
|---|---|---|---|---|---|
| Built-in templates | page-templates.js:78-146 | Meeting notes, To-do list, Journal, Project plan (with task board database and a meeting-log subpage), Reading list (table + board), Weekly plan; localized. | none | present (D-050): Meeting notes, To-do list, Journal, Project plan (its tasks as to-dos, no board and no sub-page), Weekly plan, written in the browser in the member's language with today's date as a chip; Reading list waits for databases [later] | yes |
| Save page as template | page-templates.js:147-168 | Copies the page with subpages, databases and rows into `doc.templates`. | yes: workspace-level template storage (a table, or a hidden page subtree) | present (D-050): a copy of the page with what stands under it becomes a template, a page outside the tree (`pages.createTemplate`); from the page's ⋯ and a tree row's menu [v1] | yes |
| New page from template / apply / insert here | page-templates.js:169-208, 281-347 | Template gallery (mine and built-in, search); create under the current page or at top level; apply to an empty page; insert into the current page; empty-page hint "start from a template". | cross-page (creates several pages) | partial (D-050): the gallery with one search over mine and built-ins, create at the top level or under the open or clicked page, fill a blank page from its hint or *More templates…*; inserting at the caret (a slash row) [later] | yes |
| Manage templates | page-templates.js:209-280 | Rename, edit content in a temporary editing page with "save to template"/"save as new"/discard, delete, copy a built-in to mine. | yes, as above | present (D-050), differently: a template is a page, edited and co-edited in place and renamed through its title, with no temporary page and no save back; delete sends it to the trash with Undo; *Copy and edit* makes a built-in mine | yes (delete = hide, note 4) |

## 12. Trash (`trash.js` 198 + shared)

| Feature | offidia files, lines | What it does | Server work | Titus status | Applicable? |
|---|---|---|---|---|---|
| Move to trash | trash.js:12-51 | Page with subpages (database with rows) leaves the tree; toast with undo. | present (`pages.delete`) | present: tree action [v1] | yes |
| Trash view | trash.js:130-198 | List with search over title and content, original location, deleted when, subpage count; open read-only. | cross-page for content search (titles via `pages.trash`) | partial: API `pages.trash`, no view [v1] | yes |
| Restore | trash.js:52-85 | Back to the original place, or top level when it is gone; "restore with parent" for pages trashed with an ancestor; database rows re-linked. | present (`pages.restore`) | partial: API, no UI [v1] | yes |
| Read-only trashed page banner | trash.js (strings "This page is in the trash…") | Explains why the page is read-only and offers restore. | none | missing [v1] | yes |
| Delete permanently, empty trash | trash.js:86-129 | Remove for good, with confirmation. | — | missing | n/a: D-002/D-012, maintainer CLI only |
| Auto-delete after N days | trash.js:1-11, 104-113 | `trashDays` (default 30, 0 = never, up to 1 year). | — | missing | n/a: D-002 (nothing deletes automatically) |

## 13. Version history (`version-history.js` 247 + shared)

| Feature | offidia files, lines | What it does | Server work | Titus status | Applicable? |
|---|---|---|---|---|---|
| Automatic snapshots | version-history.js:1-118 | Whole-page snapshots every 10 minutes while editing and on leave; 50 per page, 1.5 MB per page, thinned automatically; database pages excluded, row pages with properties. | replaced by the journal (D-007, D-008) | partial: every edit stored; no versions API | partly: the mechanism is superseded; the reading as versions stays (D-007) |
| Version list and preview | version-history.js:190-247 | Panel of versions (auto, manual, before restore) with time; read-only preview; highlight blocks added, removed or changed against now. | yes: list versions grouped by pauses and authors, rebuild a page state at a version, diff | present: changes shown against the version before (D-024) | yes |
| Restore a version | version-history.js:130-174 | Saves the current state, then restores the old one (row properties too); undoable. | yes: restore as a new edit (D-007) | present (a server edit, D-020) | yes |
| Save version now | version-history.js:119-129 | Manual snapshot (Ctrl+Alt+S). | — | present: a name on a version (D-019) | n/a as such: every edit is kept; a named marker would be new design |
| Clear page / all history | version-history.js:75-83, strings | Delete snapshots to shrink the file. | — | missing | n/a: D-002/D-007 |

## 14. Page look, icons, emoji, tags (1 600 lines of code + 7 246 lines of icon and emoji data)

| Feature | offidia files, lines | What it does | Server work | Titus status | Applicable? |
|---|---|---|---|---|---|
| Cover | view-page-look.js:154-340 | Gallery of colours and gradients, upload (scaled, embedded), link; random cover; reposition by dragging (`coverPos`); remove; fold/unfold animation. | uploads | done (D-039): the upload is an asset, not scaled; a link takes `https` only | yes |
| Page font | view-page-look.js:7, 392-405 | Default, serif or mono per page. | none | done (D-039) | yes |
| Small text, full width | view-page-look.js:392-405 | Per-page toggles. | none | done (D-039) | yes |
| Page lock | view-page-look.js:28-48 | "Prevent accidental edits"; locked pages refuse typing, buttons and drops until unlocked. | none (a page field) | done: a soft guard, anyone may unlock (D-039) | yes |
| Customize page | view-page-look.js:406-420 | Backlinks collapsed/expanded/hidden; top-of-page comments shown/hidden. | none | missing | yes once backlinks/comments exist |
| Page statistics | view-page-look.js:434-481 | Words, blocks, characters (with/without spaces, CJK-aware), rows/views/properties for databases, reading time, selection stats, created time and by, last edited by. | yes for authors/times (Postgres, journal) | done at the ⋯'s foot: words, characters with and without spaces, blocks, reading time (words of any alphabet, ideographs apart), the selection's first, and who made and last edited the page, when, as the tree tells it; databases are not in v1 | yes |
| Viewer zoom | view-page-look.js:342-391 | Per-browser page zoom 25-150 %. | none | missing [unlisted] | yes |
| Emoji picker | emoji.js (whole, 417), twemoji.js, twemoji-data.js | Categories, search in four languages, recent, random, Twemoji images so emoji look the same on every OS. | none | missing (callout and tree show the raw emoji; no picker) | yes |
| Line icons (Lucide) | page-icons.js (whole, 249), icon-pack-data.js | The full Lucide set as page/callout/document icons, `icon:name[:colour]`, searchable, any text colour; Notion's built-in icons mapped to the nearest. | none: the tree's copy keeps 64 bytes (D-021) | missing | yes (Titus already ships `@lucide/svelte`) |
| Image icons | view-page-look.js:54-97, emoji.js | Upload (square-cropped, 280 px) or URL as a page icon. | uploads, and the document's icon would need to hold an asset reference | missing | yes |
| Custom emoji | emoji-custom.js (whole, 67) | Upload an image under `:name:`; appears in the picker and `:name:` autocomplete; rename, delete. | yes: workspace-level list + uploads | missing [unlisted] | yes |
| Document icon and name | ui-more-menu.js:128-134, view-page-look.js:98-113 | Notebook name and icon in the sidebar; icon is the tab icon of icon-less pages. | yes: a workspace setting | missing (fixed "Workspace" label) | yes |
| Page tags | page-tags.js (whole, 144) | Tags under the title (50 per page, hierarchical `a/b`, case-insensitive merge), coloured pills, add/remove, "find pages with this tag". | cross-page: tag index | done: the server keeps the tags and searches by them; the row under the title, its picker and the search's `#tag` (D-047) | yes |

## 15. Search and library (380 lines)

| Feature | offidia files, lines | What it does | Server work | Titus status | Applicable? |
|---|---|---|---|---|---|
| Search dialog | search.js (whole, 269) | Ctrl+P / Ctrl+K: all words must match titles, text, comments and database values; scope (title+content, title only, current page), location (under a page), type (pages, databases, rows), date (last edited or created, ranges), sort (best match, last edited, created, name), `#tag` / `-#tag` filters; recent pages when empty; highlighted matches. | yes: full-text index of all pages (Postgres) | present, but for comments and databases (D-018, D-047) | yes |
| Find in current page | search.js (scope option) | Restrict to the open page. | none | present | yes |
| Library | library.js (whole, 80) | Full lists of favourites, recent and all pages, searchable and sortable; re-add sections hidden from the sidebar. | cross-page (recent = per member) | missing [unlisted] | yes |

## 16. Export (`export.js` 491, `zip.js` 109, `ui-more-menu.js` 166)

| Feature | offidia files, lines | What it does | Server work | Titus status | Applicable? |
|---|---|---|---|---|---|
| Markdown & CSV export | export.js:96-148, 351-392 | Page as `.md` (tags as YAML front matter); several pages or pages with images/CSV as a zip with `Parent/` folders, images beside their page, databases as `.csv` plus row pages, relative links between pages. | none for one page; cross-page for subpages or everything (server-side zip is the natural home) | missing [v1: page to Markdown] | yes |
| HTML export (read-only) | export.js:149-350 | Content and styles without the editor, images embedded; class names follow Notion's HTML export so it re-imports. | as above | missing [unlisted] | yes |
| PDF via print | export.js:393-414 | Print dialog with each subpage on a new page. | none | missing [unlisted] | yes |
| Scope and options | export.js:26-95, 415-491 | This page / with subpages / entire workspace; include pages linked one level deep; databases as CSV; include images. | cross-page | missing | yes |
| Copy page as Markdown | ui-more-menu.js:1-105, 116 | Puts the page's Markdown on the clipboard. | none | missing | yes |
| Zip writer and reader | zip.js (whole, 109) | Stored/deflate zip for export and import. | none | missing | yes (or a library) |
| Download a copy | app-mode-save.js:141-161 | A new `offidia.html` holding the app and the current document. | — | — | n/a: no single-file app (note 6) |

## 17. Import (`import*.js`, `paste-notion.js`, 5 658 lines with CSS)

Files, folders and zips are imported in the browser, page by page, each import under one page (D-051); the importers
that read other formats or services are **[later]**. Server work: uploads, and a page made with its content.

| Feature | offidia files, lines | What it does | Server work | Titus status | Applicable? |
|---|---|---|---|---|---|
| Import dialog and destination | import.js:625-711 | Source list, top level or under the current page, keep front matter, choose files or a folder, drop onto the window. | yes: bulk create | present (D-051): no front matter box, it is always kept as a code block | yes |
| Import runner | import-run.js (whole, 193) | One import at a time; progress window that folds into a corner bar so editing continues; live read-only preview of pages read so far; cancel; result summary with skipped items; everything inserted at once, one undo. | yes: bulk create | present (D-051): no preview; pages made one by one under one page, taken back by the trash, not by undo | yes (undo: note 5) |
| Markdown and text | import.js:15-66, 120-308 | `.md .markdown .txt`, several at once; folders become pages with subpages; relative links become mentions; front matter tags; images as assets. | uploads, bulk create | present (D-051) | yes |
| HTML | import.js:67-119, import-html-blocks.js (453) | HTML files (Notion, Google Docs, web pages) to blocks, Notion colours kept. | as above | present (D-051) | yes |
| CSV/TSV | import.js, db-csv.js | A CSV becomes a new database. | as above | partial (D-051): a page with a simple table; a database [later] | yes, with databases |
| Notion export zip | import.js:120-308 | "Markdown & CSV" or "HTML" exports: 32-hex suffixes stripped, folders to subpages, CSV to databases with row bodies, images. | as above | present (D-051): a CSV as a table, its rows' pages under it | yes |
| Notion API importer | import-notion.js (whole, 1 834) | With an internal-integration secret: reads shared pages, databases with property types, relations, views (incl. linked views), files (downloaded, optionally re-encoded to WebP), icons (built-ins mapped to Lucide), covers, members, optional row bodies and comments; pick top-level items; rate-limit aware with ETA; resumable from an IndexedDB cache; splits oversized results. | uploads, bulk create; the browser can call Notion directly (CORS is open), or the server can run it | missing [later] | yes (the split-on-size part is n/a) |
| Obsidian vault | import-obsidian.js (157), import.js | Folder or zip: `[[wikilinks]]` with aliases and headings, `![[embeds]]` with sizes, callouts (`> [!note]`) with icons and colours, `==highlights==`, comments and block ids removed, folder notes, attachments resolved by path or name; canvases and Excalidraw skipped. | as above | partial (D-051): callouts as quotes, highlights as text, comments kept, canvases skipped; the rest present | yes |
| Obsidian Bases | import-obsidian-base.js (881) | `.base` YAML queries become databases: filters and formulas translated, views carried over, bases over the same notes merged with linked views, unsupported parts reported. | as above | missing [later] | yes, with databases |
| Word (.docx) | import-office.js:1-191 | Headings, title/subtitle, nested lists, quotes, code, tables, inline formatting, links, images. | as above | missing [later] | yes |
| Evernote (.enex) | import-office.js:192-304 | One page per note, to-dos, images by MD5, code; non-image attachments and encrypted content skipped. | as above | missing [later] | yes |
| Another offidia document | import-offidia.js (whole, 356) | Pick pages from another `offidia.html` or JSON; links to unpicked pages become text, relations to unpicked databases become text, rollups and linked views dropped accordingly; optionally its page templates and custom emoji. | as above | missing [later] | yes: this is the migration path from offidia to Titus |
| Image re-encoding | import-image.js (whole, 205) | Imported images scaled and re-encoded to WebP; animated GIFs to animated WebP keeping every frame. | none (or server-side) | missing [later] | partly: size pressure is lower on S3, but still useful |
| Paste from Notion | paste-notion.js (whole, 459) | Reads Notion's private clipboard block records (falls back to its HTML): toggles, callouts, equations, colours, columns, table headers/widths, captions, mentions, partial-text copies. | uploads for images | missing [unlisted] | yes |

## 18. Settings, languages, themes, shortcuts page (358 lines of code + 8 946 lines of dictionaries)

| Feature | offidia files, lines | What it does | Server work | Titus status | Applicable? |
|---|---|---|---|---|---|
| Interface language | i18n.js:1-72, 145-173 | Korean source strings, dictionaries for English, Simplified Chinese, Japanese; plurals; follows the browser or a choice; reload on change. | none | present for English and Russian (paraglide, D-003) | partly: ko/zh/ja n/a by D-003 |
| Date format (region) | i18n.js:24-46, 174-200 | Regional date/time format within the language (en-GB, en-AU, zh-TW …). | none | missing | yes |
| Theme | theme.js (whole, 41) | System / light / dark, Ctrl+Shift+L (Ctrl+Alt+L alternative), menu. | none | present: light/dark and the shortcut; system is the default until chosen, by design | yes (done) |
| Keyboard shortcuts page | shortcuts.js:1-90 | Ctrl+Shift+/ dialog listing navigation, block, text, table, database and AI shortcuts, with IME/Edge alternatives. | none | missing [unlisted] | yes |
| Document settings menu | ui-more-menu.js:127-166, shortcuts.js:95-105 | Rename, icon, members, theme, shortcuts, language, date format, AI provider, check for updates, privacy policy, Mermaid online renderer, new document, download a copy, split, export, import, connect. | yes for workspace-level items | missing | partly: new document, download a copy, split, connect, updates and the privacy-policy link are n/a (note 6; the policy is offidia's own) |
| Start page | ui-page-menu.js ("Set as start page"), ai-agent-more.js:383+ | The page opened at start (`doc.home`). | none | not planned: `/` opens the member's latest Recent page (D-033) | no: a start page set by one member would change it for everyone in a shared workspace |
| Trash retention setting | trash.js:1-11 | Days before trashed pages are purged. | — | — | n/a: D-002 |

## 19. App update (`app-update.js`, 400 lines)

| Feature | offidia files, lines | What it does | Server work | Titus status | Applicable? |
|---|---|---|---|---|---|
| Update check and badge | app-update.js:30-168 | Checks GitHub releases at most every 12 h, badge "New version", release notes, toggle. | — | — | n/a: the server is deployed by the maintainer (PRODUCT.md) |
| In-place self-update | app-update.js:169-384 | Downloads the new `offidia.html`, moves the document in, rewrites the file (or WebDAV), or downloads; manual "from a downloaded file". | — | — | n/a: as above |

## 20. Saving, sync, cloud, document size (2 772 lines)

| Feature | offidia files, lines | What it does | Server work | Titus status | Applicable? |
|---|---|---|---|---|---|
| Save into the HTML file | sync-file.js (298), sync-connect.js (395), app-mode-save.js (201) | File System Access write-back, view/edit mode with write permission, external-change polling and conflict dialog, drafts in the browser, Ctrl+S download fallback. | — | replaced by Yjs rooms and the journal | n/a: server storage |
| Save status indicator | sync-file.js:42-101 | Saved / saving / offline / conflict / too large. | — | present in its own form (page status: connecting, saved, saving, offline, refused) | yes (done) |
| WebDAV saving | sync-dav.js (whole, 272) | OPTIONS detection, PUT with If-Match and strong ETag, connect by URL with optional basic auth. | — | — | n/a: server storage |
| Dropbox and Google Drive | cloud-core.js, cloud-dropbox.js, cloud-gdrive.js, cloud-ui.js (898 with CSS) | Bring-your-own app key, PKCE/device sign-in, pick or upload the file, autosave to it, reconnect on open. | — | — | n/a: server storage |
| Save progress | sync-progress.js (whole, 198) | Progress and ETA for large uploads/downloads. | — | — | n/a |
| Document size limit and split | doc-split.js (whole, 364) | Warns near the in-memory limit and moves chosen pages into new HTML files, leaving link pages. | — | — | n/a: pages are separate documents |
| Script API `window.offidia` | api.js (52), trash-template-history-common.js:257-290 | `doc()`, `loadDoc`, `setMode`, `status`, `flush`, `exportFiles`, `importFiles`, `importOffidia`, `importNotion`, trash/templates/history helpers for scripts and agents. | — | — | n/a as such: Titus's GraphQL/RPC API is the integration surface |

## 21. AI (`ai-*.js`, 4 619 lines with CSS)

All **[not planned]** (D-001). Keys and chat history live in the browser in offidia; for a shared server a
workspace-level key kept on the server (and a server proxy to the provider) is the obvious alternative, so the key
never reaches every member's browser.

| Feature | offidia files, lines | What it does | Server work | Titus status | Applicable? |
|---|---|---|---|---|---|
| Providers | ai-providers.js:1-197, 404-553 | OpenAI, OpenRouter (API keys) and a local OpenAI-compatible server (Ollama, LM Studio; CORS and context-length checks); connection test, model list, credit/usage display, default model; keys in localStorage only. | yes if keys move to the server (workspace setting + proxy) | missing | yes |
| Model capability detection | ai-providers.js:198-403 | Whether a model uses tools and reads images: from provider info, by name, or by a one-request probe; remembered. | none | missing | yes |
| Chat panel | ai-chat-panel.js (whole, 620) | Ctrl+J; docked right or floating, resizable; recent chats; quick prompts (summarize, translate into a language, action items, insights, draft, brainstorm, plan, subpages); streaming, stop, regenerate, copy, "add to page". | yes if chat history should follow the member across browsers | missing | yes |
| Context | ai-chat.js:83-127, ai-chat-panel.js | Current page follows navigation; `@` adds pages; long pages truncated. | none | missing | yes |
| Chat Completions and Responses APIs | ai-chat.js:128-360 | Streaming through either API, error mapping. | none (or proxy) | missing | yes |
| Agent with page tools | ai-agent.js (whole, 762) | Loop of up to N tool steps: list_pages, search_pages, read_page, create_page, insert_blocks, update_block(s), move_blocks, replace_page_content, delete_blocks, update_page (icon, cover, font, tags, lock…), move_page, turn_into_page, delete_page (to trash). | cross-page for search/list | missing | yes |
| Database tools | ai-agent-db.js (whole, 1 183) | create_database, add/update/delete_database_rows, update_database_properties/views/automations/features (sub-items, dependencies), database_row_actions (move, duplicate, apply template), manage_row_templates, import_csv. | cross-page | missing [needs databases] | yes, with databases |
| Other tools | ai-agent-more.js (whole, 544) | add_comment, update_comment, list_trash, restore_from_trash, duplicate_page, set_favorite, list/use/manage_templates, list/manage_versions, get/update_workspace, manage_custom_emoji, press_button, unsync_block. | as the features they drive | missing | partly: `delete_permanently`, deleting versions and trash retention are n/a (note 4) |
| Permission modes and approval | ai-agent.js:1-25, ai-chat-panel.js:269-297 | Ask before editing / allow automatically / read only, per chat; approval card showing what is added, replaced or deleted; Allow, Allow all in this chat, Deny, Deny and say what instead; each change one undo. | none | missing | yes (AI edits should be recorded as the member's edits) |
| Image attachments | ai-images.js:1-262 | Attach, paste or drop up to 10 images per message, resized to JPEG/PNG, stored in IndexedDB; text fallback for non-vision models. | none | missing | yes |
| view_images tool | ai-images.js:263-313 | Lets the model look at images in a page and in files properties. | uploads (images served to the browser) | missing | yes |

## 22. Mobile (`mobile/`, 523 lines + Android project)

| Feature | offidia files, lines | What it does | Server work | Titus status | Applicable? |
|---|---|---|---|---|---|
| Capacitor Android app | mobile/viewer.js (363), mobile/build.mjs, mobile/android | Wraps the editor; document library on the device, WebDAV sync every 30 s with conditional PUT, Keystore-encrypted credentials, system file picker. | — | — | n/a: PRODUCT.md drops the mobile wrapper; a responsive web app covers phones |

## 23. Motion (`motion.js` 563 + CSS 133)

| Feature | offidia files, lines | What it does | Server work | Titus status | Applicable? |
|---|---|---|---|---|---|
| Exit animations | motion.js:50-113 | Menus, popovers, toolbars and dialogs fade out through a shadow-DOM ghost copy. | none | missing | yes |
| FLIP layout animation | motion.js:150-186 | Blocks, rows, cards and sidebar rows slide from their old place; new ones rise in order. | none | missing | yes |
| Micro-interactions | motion.js:114-149, 187-238 | Staggered menu items, page rise on navigation, sidebar highlight slide, view-tab underline, checkbox pop, toggle triangle, sidebar slide, theme switch as a circle from the click point, edit-button label letters. | none | missing | yes |
| Reduced motion | motion.js:2, motion.css | All skipped (opacity only) under `prefers-reduced-motion`. | none | missing | yes |

## 24. Demo content (`demo-*.js`, `doc.json`, 1 827 lines)

| Feature | offidia files, lines | What it does | Server work | Titus status | Applicable? |
|---|---|---|---|---|---|
| Starter document | src/doc.json (337) | "Getting started", a block gallery, a demo website-relaunch project with a task database (views, formulas, relations, buttons), meeting notes, comments. | yes if seeded at install | missing | partly: an optional seed for a new workspace; not needed by a team install |
| Localised demo | demo-en.js, demo-zh.js, demo-ja.js, i18n.js:111-144 | Translations of the starter document, applied only while it is unchanged. | — | — | n/a: depends on the starter document; ko/zh/ja n/a (D-003) |

## 25. Tools (`tools/`, 1 951 lines)

| Feature | offidia files, lines | What it does | Server work | Titus status | Applicable? |
|---|---|---|---|---|---|
| Build, split, assemble | tools/build.mjs, split.mjs, split-map.mjs, assemble.mjs | Concatenate `src/` into one `offidia.html` and back. | — | — | n/a: single-file build |
| i18n checker | tools/i18n.mjs (452) | Missing/unused keys, unwrapped Korean strings, sync and merge of dictionaries. | — | covered by paraglide's own tooling | n/a |
| Icon and emoji bundlers | tools/icons.mjs, twemoji.mjs | Subset Lucide and Twemoji into compressed JS data. | — | — | partly: Titus imports `@lucide/svelte`; a Twemoji subset is needed only if Twemoji images are kept |
| Test runner | tools/test.mjs | Runs 113 browser tests in headless Chromium. | — | Titus has its own (vitest, browser tests) | n/a (the tests are a source of expected behaviour, though) |
| Release and release notes | tools/release.mjs, release-notes.mjs | GitHub release publishing; notes from commits or written by OpenAI. | — | — | n/a: tied to the self-update |

## 26. Docs (`README.md`, `docs/`, 407 lines)

| Feature | offidia files, lines | What it does | Server work | Titus status | Applicable? |
|---|---|---|---|---|---|
| README feature tour | README.md (332) | Feature list, shortcuts table, document format, script API, development. | — | Titus has its own docs | n/a (used here as the feature source) |
| Privacy policy | docs/privacy.html | Policy of the GitHub-hosted offidia. | — | — | n/a: offidia's own |
| Media | docs/media/* | GIFs, logos and badges for the README. | — | — | n/a |
