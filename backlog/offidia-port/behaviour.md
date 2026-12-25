# offidia editor behaviour spec, and Titus status

Source of truth: offidia at github.com/cr545l/offidia, commit `dc03ad6` (offidia paths below are relative to `src/js/` and
`src/css/`), compared with Titus `main` at `901a79f`, the statuses re-checked 2026-12-23 (Titus paths relative to
`frontend/src/lib/`).
Line numbers are offidia's own per-file numbers. UI strings are quoted in English from `i18n-en.js`.

Status words: **done** = same behaviour; **partial** = present but differs (the difference is named);
**missing** = not in Titus; **n/a** = depends on a block kind or feature Titus does not have at all.

Titus today: one page, editable unless someone locked it, with the slash, block and Ctrl+/ menus, the gutter `+` and `⋮⋮` with the
block drag, the format bar over a selection with links and inline colours, the emoji and code-language menus,
image and file blocks with captions, uploads, paste and desktop drops, block and inline colour, file pastes and
a file-drop handler, per-person undo, and in the shell the breadcrumbs, favourites, Recent, the Library, search,
history and the trash, and a page lock against accidental edits; still no view mode and no block selection.

## Files read

offidia JS: edit-keys.js, edit-input.js, edit-block-ops.js, edit-autoreplace-emoji.js, edit-paste.js,
edit-page-ops.js, core-caret.js, core-state.js, core-model.js, block-registry.js, block-extra-common.js,
block-table.js (keys, slash), block-code.js, block-equation.js (slash), block-columns.js (slash),
block-toc-breadcrumb.js (slash), code-highlight.js (codeInsert, highlightLive), select-blocks.js,
drag-blocks.js, drag-sidebar.js, ui-menu.js, ui-gutter.js, ui-slash.js, ui-block-command.js,
ui-format-toolbar.js, ui-color.js, ui-block-menu.js, ui-page-menu.js, ui-more-menu.js (openMoreMenu),
view-page-look.js (pageLookItems), ui-dialog.js, db-popovers.js (openPop, placePop), db-create.js:79,
mention-page.js, import-html-blocks.js (htmlToBlocks, onPaste, pasteBlocks, onPageClick), events.js,
shortcuts.js, view-page.js, view-shell.js, view-sidebar.js, favorites.js (onSideContext), nav.js (go),
app-mode-save.js (setMode, enterEdit, exitEdit), drop-files.js (onWindowDrop), motion.js, order.txt, i18n-en.js.
offidia CSS: base.css, blocks.css, gutter-select.css, block-toggle-heading.css, main.css, popups.css,
sidebar.css, icons.css:29-30, motion.css, comments.css:2-3, db-popovers.css:2, shortcuts.css:2,
icon-cover.css:37-38, search.css:13.
Titus: editor/keys.ts, assist.ts, arrows.ts, caret.ts, nav.ts, Block.svelte, PageEditor.svelte, Title.svelte,
model/page.ts, model/undo.ts, model/schema.ts, model/sanitize.ts (head), the test files' `describe` outline,
shell/Shell.svelte, shell/Sidebar.svelte, shell/PageTree.svelte, collab/LivePageView.svelte, messages/en.json.

---

## 1. Typing, Enter, Backspace, Delete (per block type)

| Trigger | offidia behaviour | Titus status |
|---|---|---|
| Any keydown while composing (`isComposing` or `keyCode 229`), view mode, or locked page | Ignored by the editor (edit-keys.js:26-27) | **done** — keys.ts:131; a locked page takes no key at all (D-039; no view mode in Titus) |
| Any key without Ctrl/Meta | Hides the block gutter (edit-keys.js:30); mouse move shows it again | **done** |
| Key while a keyboard menu is open (slash, link, emoji, colour…) | Menu takes ↑ ↓ Enter Tab Esc first (edit-keys.js:31, ui-menu.js:135-149) | **done** — the open menu takes the keys first (D-016): ↑↓ move, Enter and Tab pick, Esc closes; a composition's keys stand aside |
| Enter, caret inside a rich block (p, h1-3, bullet, number, todo, toggle, quote, callout) | Selection deleted first; tail (formatting kept) extracted into a new block after this one, same indent; new type = same for bullet/number/todo/toggle, else `p`; caret at new block offset 0; one undo step (edit-keys.js:156-173) | **done** — keys.ts:333-374 |
| Enter at offset 0 of a block with text (collapsed) | Inserts an empty block **above** (bullet/number/todo keep the type, toggle and others → `p`), same indent; caret stays at start of the current block (edit-keys.js:150-155) | **done** — keys.ts:328-332 |
| Enter in an empty list row (bullet, number, todo, toggle; `text.trim()==''` and no `<br>`) | Outdent one step if possible, else turn into `p`; caret 0 (edit-keys.js:142-146) | **done** — offidia's "no `<br>`" guard has nothing to guard: the model's sanitiser drops a lone `<br>`, so a list row never holds only a break |
| Enter in an **open** toggle / toggle heading | Tail becomes its first child: `p` at indent+1 (edit-keys.js:163-165,172) | **done** — keys.ts:348-352 |
| Enter in a **closed** toggle / toggle heading | New block lands after the hidden subtree at the toggle's indent; toggle list → `toggle`, toggle heading → `p` (edit-keys.js:164,168-171) | **done** — keys.ts:353-359 |
| Enter while the slash menu is open with no results | Menu closes, Enter then splits (ui-menu.js:146, edit-keys.js:139) | **done** — Enter on an empty menu closes it and falls through to the split |
| Shift+Enter in a rich block | Soft break. At the end of the text (nothing but an optional ZWSP after the caret, no `<br>` after) it inserts `"\n​"` so the new empty line shows the caret (edit-keys.js:120-136); elsewhere the browser's break | **partial** — browser break only; ZWSP trick deliberately not ported (keys.ts:14-15,306): caret may not show on a new last line |
| Enter in code | Inserts `\n` + the current line's leading spaces/tabs up to the caret, replacing any selection; scrolls the scroller when the caret is within 24px of its bottom (+48px) (edit-keys.js:117, code-highlight.js:145-165) | **done** — the insert, and the scroll by the overshoot + 48px near the bottom |
| Shift+Enter, Ctrl+Enter or Cmd+Enter in code | New `p` after the block (after the whole subtree of a container), same indent, caret 0 (edit-keys.js:116, edit-block-ops.js:32-38) | **done** — keys.ts:292-298, 215-218 |
| Enter in an image / file caption | New `p` after the block, caret 0 (edit-keys.js:40) | **done** — keys.ts's `captionKey`; the caption (the block's own shared text, D-026) shows when it has text or after the Caption button. A code caption is L17's |
| ↑/↓ and Esc in a caption | ↑/↓ cross blocks; Esc selects the block (edit-keys.js:41-42) | **done** — `captionKey` hands ↑↓ to `arrowVertical`, so they cross into and out of it; the caption shows when it has text or after the Caption button (D-026). Esc is offidia's block selection, which v1 has none of |
| Backspace at the very start (collapsed, offset 0, no `<br>` before) of a non-`p` rich block | Turns it into `p`, text and indent kept, caret 0 (edit-keys.js:192,200) | **done** — keys.ts:389-392 |
| Backspace at start of an indented `p` | Outdents it and its subtree (edit-keys.js:201) | **done** — keys.ts:393-396 |
| Backspace at start of the first visible block | Empty and the page has >1 block → block deleted, caret to title end; otherwise caret to title end (edit-keys.js:202-207) | **done** — keys.ts:397-404 |
| Backspace at start, previous block is a registered kind (table, equation, columns, toc, breadcrumb…) | Selects the previous block (a second Backspace deletes it); if the current block is empty, childless and not the last one it is deleted first (edit-keys.js:209-213) | **done** for a table, a table of contents and a breadcrumb — selected first, an empty childless row going before it; a video, an audio and a PDF too (D-041); an equation block (D-040), a bookmark and an embed too (D-043) |
| Backspace at start, previous is non-text non-code (divider, image, file, page link, media, database) | Deletes the previous block, caret stays at 0 (edit-keys.js:214) | **done** — keys.ts:407-411 |
| Backspace at start, previous is code | Current empty → current deleted, caret to code end; else caret moves to code end, nothing merges (edit-keys.js:216-220) | **done** — keys.ts:412-418 |
| Backspace at start, previous is rich | Merge: previous html += current html, current removed (its children keep their indent), caret at the previous text's old length (edit-keys.js:221-222) | **done** — keys.ts:419-428 |
| Backspace at offset 0 in code | Empty code → `p`; code with text → browser (nothing) (edit-keys.js:193-198) | **done** — keys.ts:381-386 |
| Backspace right after an auto-replace (same editable, page unchanged, caret unmoved) | Undoes the replacement, restoring the typed characters (edit-keys.js:85, edit-autoreplace-emoji.js:42-49) | **done** — assist.ts:179-193, keys.ts:179-187 |
| Delete at the very end (nothing after but an optional lone ZWSP), not code | A `<br>` right after the caret → that break removed (edit-keys.js:228-229); next visible block rich → its text appended, it is removed, caret unmoved (:236); non-text non-code → next removed (:235); code → prevented, nothing (:235) | **done** — keys.ts:431-454 (break case left to the browser, same result) |
| Delete at end, next is a registered kind | Selects the next block (edit-keys.js:234) | **done** for a table, a table of contents and a breadcrumb — selected, the text kept; a video, an audio and a PDF too (D-041); an equation block (D-040), a bookmark and an embed too (D-043) |
| Delete inside code | Browser default (edit-keys.js:227) | **done** — keys.ts:435 |
| Ctrl/Cmd+Enter in todo | Toggles `checked`, caret kept at its offset, one step (edit-keys.js:68-72) | **done** — keys.ts:221-226 |
| Ctrl/Cmd+Enter in toggle / toggle heading | `toggleOpen` → one step, caret moved to the **end** of the toggle text (edit-keys.js:70, view-page.js:281) | **done** — `onCtrlEnter` flips the fold and takes the caret to the text's end |
| Ctrl/Cmd+Enter in any other text block | Same as Enter (falls through to `onEnter`) | **done** — keys.ts:233 |
| Ctrl/Cmd+D | Duplicates block + subtree after the subtree, comments stripped, caret at end of the copy (edit-keys.js:81, edit-block-ops.js:60-65) | **done** — keys.ts:238-247 |
| Ctrl/Cmd+Shift+↑/↓ | Moves block + subtree past the neighbouring chunk (a column's first block never leaves the column); caret keeps its offset (edit-keys.js:83, edit-block-ops.js:76-95) | **done** — keys.ts:254-277; with columns the block walks page order, into and out of a column, taking the column of the block it passes (D-049) |
| Ctrl/Cmd+Alt+0…8 (not AltGr text) | Turn into p, h1, h2, h3, todo, bullet, number, toggle, code; caret to end; same type = nothing (edit-keys.js:3,46-50, ui-color.js:65-70) | **done** — keys.ts:48-58,137-141,284-288 |
| Ctrl/Cmd+Shift+0…8, Ctrl+Shift+9 (global) | Same turn-into on the caret block or the selected blocks; 9 = turn into subpage (shortcuts.js:3,35-41) | **done** — keys.ts:186-191 (`blockKeydown` → `onTurn`/`onTurnPage`), PageEditor.svelte:318-335 (`selectionKeydown`) |
| Ctrl/Cmd+A in a block | Text present and not all selected → browser selects the block's text; block empty or all its text already selected → select all blocks (edit-keys.js:62-67) | **done** — keys.ts:213-223 (`blockKeydown`, `coversWholeText`) |
| Ctrl/Cmd+B / I / U | Browser `formatBold/Italic/Underline`; recorded as its own undo step (edit-input.js:33-38); swallowed in code (edit-keys.js:80) | **done** — Block.svelte:199, keys.ts:144-147 |
| Esc in a block | Selects the current block (edit-keys.js:93) | **done** — keys.ts:261-269 (`blockKeydown`, Escape branch) |
| Ctrl/Cmd+Shift+M | Comment on the block (edit-keys.js:82) | **done** (D-035) — the caret's block of any kind, captions included, and with text selected the block too (keys.ts `onComment`); in a cell, the table (table-keys.ts `cellKeydown`); the key is the browser's where no comment can be written |
| Typing in a block | Each `input` writes the DOM to the model (sanitised); code re-highlighted live (edit-input.js:28-60) | **done** — Block.svelte:191-244 (no code highlighting: **partial**) |
| Title: Escape | Blur (edit-keys.js:97) | **done** — Title.svelte:257-260 |
| Title: Enter (any modifier) | First block an empty rich block → caret there at 0; else new `p` inserted at the top, caret there (edit-keys.js:99-108) | **done** — Title.svelte:231-266 |
| Title: ↓ on the title's last visual line | No blocks → as Enter; else caret into the first block's editable at the same x (`focusAtX`) (edit-keys.js:99,109-110) | **done** — from the last visual line into the first editable block at the same x; no block → as Enter |
| Title typing / newline | `plaintext-only`; newline stored as space; no format toolbar on the title (edit-input.js:18, ui-format-toolbar.js:49) | **done** — Title.svelte:294-301 |
| Title paste | Plain text, every `\s*\n\s*` collapsed to one space (import-html-blocks.js:343-350) | **done** — Title.svelte prevents the default and `insertText`s the plain text with every `\s*\n\s*` run collapsed to one space |
| Database page title: Enter | Blur (edit-keys.js:98) | **n/a** |

## 2. Tab / Shift+Tab

| Trigger | offidia behaviour | Titus status |
|---|---|---|
| Tab in a rich block | Always prevented; indents the block and its subtree by 1 when allowed: a previous block exists, own indent ≤ previous indent, < 8, and the block above at the same depth is not a columns container; caret kept (edit-keys.js:238-243, edit-block-ops.js:41-59) | **done** — keys.ts:483-497; a block at depth 0 is never indented under the last block of another column or of a row (D-049) |
| Shift+Tab in a rich block | Outdents block + subtree while its visual indent (inside a column: relative to the column) > 0 (edit-block-ops.js:51) | **done** |
| Tab in code | Inserts two spaces at the caret (replacing a selection); Shift+Tab swallowed, nothing (edit-keys.js:240) | **done** — keys.ts:484-490 |
| Tab / Shift+Tab with blocks selected | Indents/outdents every selected head that can shift, one step (select-blocks.js:129,174-178) | **done** — PageEditor.svelte:418-427 (`selectionKeydown`, Tab case, via `planIndent`) |
| Tab while a keyboard menu is open | Picks the active item (ui-menu.js:146) | **done** — Tab picks the menu's active row |
| Tab / Shift+Tab / Enter in a table cell | Next / previous cell, wrapping rows; Tab past the last cell and Enter in the last row add a row; Shift+Enter is a line break in the cell (block-table.js:326-343) | **done** |
| Indent drawing | 26px per level, max 8 (blocks.css:3, core-state.js:18) | **done** — Block.svelte:347, schema.ts MAX_INDENT |

## 3. Arrows, caret movement, Home/End/PageUp/PageDown

| Trigger | offidia behaviour | Titus status |
|---|---|---|
| ↑/↓, no modifier, caret on the first/last visual line (within half a line height; unmeasurable = edge) | Caret to the editable above/below (title included; dividers, images, hidden toggle children skipped), at the same x on its last/first line via `caretPositionFromPoint`/`caretRangeFromPoint`; fallback end/0; `scrollIntoView({block:'nearest'})` (edit-keys.js:244-253, core-caret.js:69-101) | **done** — arrows.ts:301-402 |
| ↑/↓ with the slash menu open | Moves the menu's active row (wraps) (edit-keys.js:245, ui-menu.js:144-145) | **done** — ↑↓ move the open menu's active row and wrap |
| ←/→, collapsed caret at offset 0 / at text end | Caret to the end of the previous / start of the next editable (edit-keys.js:254-262) | **done** — arrows.ts:410-429 |
| Shift+↑ at text start / Shift+↓ at text end | Block selection from this block to the visible neighbour (or itself at the page edge) (edit-keys.js:51-59) | **done** |
| Shift+↑/↓ with blocks selected | Extends the selection from its anchor (select-blocks.js:133-135) | **done** — PageEditor.svelte:429-448 (`selectionKeydown`, arrow case, `selection.range`) |
| ↑/↓ with blocks selected | Selects the single block above the first / below the last selected (select-blocks.js:136-139) | **done** — PageEditor.svelte:429-448 (`selectionKeydown`, arrow case, `selection.select`) |
| Caret placed by the editor (`setCaret`) | Focus with `preventScroll`, then `scrollIntoView({block:'nearest'})` only when the editable is within 40px of the scroller's top/bottom (core-caret.js:37-48) | **done** — scrolls to the nearest edge only within 40px of the scroller's top or bottom |
| ↑/↓, ←/→ in a table cell | Cell above/below, or out of the table to the neighbouring editable; ←/→ as `arrowLR`; Shift at the text edge starts a cell-range selection (block-table.js:344-358) | **done** — cells and out of the table as offidia; entering from above or below lands in the cell under the caret's x (offidia: the first or last cell); Shift at the text edge starts a cell range (D-031) |
| Home / End / PageUp / PageDown | No handler: browser default inside the editable | **done** — none either |
| Ctrl+[ / Ctrl+] | Back / forward in the visit history (shortcuts.js:23) | **done** — Shell.svelte; the browser's own history rather than offidia's own NAV stack |
| Ctrl+Shift+U | Go to the parent page (shortcuts.js:24) | **done** — Shell.svelte, the parent read from the cached tree query; the key stays the browser's while no parent is known (offidia took it) |

## 4. Markdown shortcuts and typing assists

| Trigger | offidia behaviour | Titus status |
|---|---|---|
| Line-start rules, in a `p` only, caret exactly at the end of the match (U+00A0 read as space) | `# ` h1 · `## ` h2 · `### ` h3 · `- ` `* ` `+ ` bullet · `1. ` `1) ` number · `[] ` `[ ] ` todo · `[x] ` `[X] ` todo checked · `>> ` toggle (opens) · `> ` quote · `" ` quote · ` ``` ` code (fires on the third backtick, no space) · `---` `***` divider + a new `p` after, caret there. The prefix is deleted, the rest (with formatting) kept, one undo step, caret 0 (edit-input.js:76-99) | **done** — assist.ts:36-49,110-140 |
| …which input fires them | Any non-composing `input` (also a deletion or paste that leaves `- ` with the caret after it) (edit-input.js:43,60) | **partial** — text-input.ts:47 runs them on `insertText` only |
| ` ``` ` → code language | New code block takes the last language picked in the language menu (`offidia.lastCodeLang` in localStorage) (edit-block-ops.js:19, code-highlight.js:166-167, ui-page-menu.js:8) | **done** — code-lang.ts:24-53 (`titus:lastCodeLang`), assist.ts:151-154 (` ``` ` rule), kinds.ts:76-81 (`convertTo`), keys.ts `onTurn` |
| Inline: typing the closing `` ` `` `*` `~` `$` in a rich block, table cell or caption (not inside `<code>`, collapsed caret, within one text node) | `` `x` `` → `<code>`; `**x**` → `<b>`; `~~x~~` → `<s>`; `*x*` (not after `*`, no leading space) → `<i>`; `$$x$$` → inline math. The match becomes the element; the caret goes after it into a ZWSP text node so typing continues unformatted; the ZWSP is removed by the next real character (`dropZwsp`) and on save. One undo step (edit-input.js:62,101-147) | **partial** — code, bold, italic and strike fire on the closing mark, one step, the caret rests after the element outside a DOM-only ZWSP that the next character drops; `$$x$$` becomes an equation (D-040), empty TeX or a line break staying text; the rules run in a table cell too (D-031), the picture's and card's caption does not |
| `_x_`, `__x__` typed | Not converted while typing (only in pasted Markdown, edit-paste.js:28-30) | **done** — not converted either |
| Typed `[text](url)` | Not converted while typing (only in pasted Markdown) | **done** — not converted either |
| Auto-replace on typing `>` or `-` (rich blocks, cells, captions; not in `<code>`, math, or inside an unclosed `$$`) | `<->` and `←>` → ↔, `->` → →, `<-` → ←, `=>` → ⇒, `--` → —; a `p` whose whole text is `--` or `-->` is left alone (keeps `---` reachable). One undo step; Backspace right after takes it back (edit-autoreplace-emoji.js:4-49) | **partial** — the rules run in a table cell too (D-031), the caption does not; none fires inside an unclosed `$$` (D-040) |
| `:name:` typed (closing colon) | Replaced by the emoji (short names like `:smile:`, `:+1:`, keywords) (edit-autoreplace-emoji.js:99-106) | **done** — a closed `:name:` at the line's start or after a space becomes its emoji, one step; Backspace right after takes it back; in a table cell too (D-031) |
| `:` at line start or after whitespace, then ≥2 ASCII (≥1 non-ASCII) chars | Suggestion menu: section "Emoji", ≤8 items, label `:name:`, icon the emoji, hint up to 3 other keywords; closes on whitespace, `:`, >24 chars, 2 misses (edit-autoreplace-emoji.js:107-150) | **done** — the menu while the name types: one section, ≤8 rows, `:name:` labels over the emoji, up to three other keywords as the hint; closes on a space, a second `:`, a name past 24 characters or two misses, and a composition's empty answer is no miss; in a table cell too (D-031) |
| `/`, `[[`, `@` | Slash menu (§5) and page-link menu (§11) | **partial** — the slash menu is in; `[[` and `@` wait for the page-link menu (§11, lane 14) |

## 5. Slash menu

| Trigger | offidia behaviour | Titus status |
|---|---|---|
| `/` typed (`insertText`) in a rich block at offset 1 or after whitespace | Opens the slash menu at the caret rect (fallback: the editable's rect), keyboard on, class `menu-slash` (edit-input.js:63-66, ui-slash.js:44-57). Not in code, title, table cells | **done** — opens anywhere in a text block, mid-word too (the owner's choice, as Notion and AFFiNE); in a table cell `/` types a slash (D-031) |
| Gutter `+` | New `p` containing `/` below the block's subtree (Alt+click: above), same indent; slash menu opens; closing without a pick removes the `/` (ui-gutter.js:86-98, ui-slash.js:48-54) | **done** — on an empty paragraph the menu opens in that line (D-023) |
| Typing after `/` | Query = text from after `/` to the caret, trimmed, lower-cased; matches `label + kw + type` substring; refill without the stagger animation (ui-slash.js:59-81, ui-menu.js:87) | **done** — keywords in English and Russian (offidia's Korean left out), plus Notion's aliases plain and # ## ### |
| Closing | Caret at/before the `/` or `/` deleted; query > 24 chars; more than 3 consecutive inputs with no result; Esc (text stays); outside mousedown; scroll; picking (ui-slash.js:70-79, events.js:36-45) | **done** — also closes on a space right after the slash, and when a change from elsewhere rewrites the block |
| Keys | ↑/↓ move (wrap), Enter or Tab pick, Esc close; mouse move sets active; mousedown prevented so the caret stays; active row scrolled into view; empty list shows "No results" and Enter closes it and acts normally (ui-menu.js:85-149) | **done** |
| Unfiltered layout | Sections in order: Basic blocks · Media · Advanced blocks · Database · Color (ui-slash.js:66-68, ui-color.js:102) | **partial** — Basic blocks, Media (Image and File), Advanced blocks (toggle headings), Color and the block actions; Database has no rows yet |
| Filtered layout | Flat: matching basic+media+advanced (SLASH_ITEMS order), then MORE_SLASH, then database; colour items appended, or put first when the query is exactly a colour name (`/red`, `/red background`, `/default`) (ui-slash.js:64, ui-color.js:88-105) | **partial** — the rows Titus has, colours included (English and Russian names), ranked by how well they match (the owner's choice over the fixed order), the media rows Image and File among them; no database rows |
| Pick | Deletes `/query`; block now empty → converted in place, caret at end; else a new block of that type inserted after, caret at its end. Divider always adds a `p` after it and focuses it. Media types open the media dialog; Image opens the file picker; Subpage creates a page after the current page's descendants and navigates to it with the title selected; Link to page opens the page-link menu in block mode; Templates opens the templates dialog; registered items `make` (replace empty block, else insert after the subtree), `convert`, or `run` (ui-slash.js:82-119, block-extra-common.js:14-35) | **partial** — the block types Titus has, the toggle headings, the table, the table of contents and the breadcrumb (the last two, like a divider, with a paragraph after them taking the caret) and the media rows Image and File (each opens the picker at once); sub-page and page link done (*Sub-page* makes a page under the open one, places its row and opens it — without offidia's title-select jump; *Link to page* picks one through the filter menu); templates missing |
| Colour pick | Sets the block colour (`x` text, `x_bg` background, Default clears); caret back at the `/` position (ui-color.js:106-112) | **done** |

Every item, in unfiltered order (label — hint shown as the second line — icon). Hints that name a Markdown
shortcut are the "shortcut text" (Mac shows ⌘⌥⇧ for Ctrl/Alt/Shift, shortcuts.js:4-10). Titus: rows 1–12, 15, 19,
22–31 and 48–66 **done** (rows 26–29 make a row of columns, D-049; row 19's File is a card with download; rows 30 and 31 are *Table of contents* and
*Breadcrumb*, D-038); every other row **missing**.

| # | Group | Label | Hint | Icon | Source |
|---|---|---|---|---|---|
| 1 | Basic blocks | Text | Plain paragraph | T | ui-slash.js:3 |
| 2 | Basic blocks | Heading 1 | Large section heading | H1 | :4 |
| 3 | Basic blocks | Heading 2 | Medium section heading | H2 | :5 |
| 4 | Basic blocks | Heading 3 | Small section heading | H3 | :6 |
| 5 | Basic blocks | Bulleted list | Shortcut: - | • | :7 |
| 6 | Basic blocks | Numbered list | Shortcut: 1. | 1. | :8 |
| 7 | Basic blocks | To-do list | Shortcut: [] | ☑ | :9 |
| 8 | Basic blocks | Toggle list | Shortcut: >> | ▶ | :10 |
| 9 | Basic blocks | Quote | Shortcut: > | ❝ | :11 |
| 10 | Basic blocks | Callout | A box that stands out | 💡 | :12 |
| 11 | Basic blocks | Code | Shortcut: ``` | { } | :13 |
| 12 | Basic blocks | Divider | Shortcut: --- | — | :14 |
| 13 | Basic blocks | Subpage | New page inside this page | 📄 | :22 |
| 14 | Basic blocks | Link to page | Link to an existing page | ↗ | :23 |
| 15 | Media | Image | Upload from a file (paste or drag and drop also work) | 🖼 | :15 |
| 16 | Media | Web bookmark | Turn a URL into a card with title, description, and thumbnail | 🔖 | :16 |
| 17 | Media | Video | File or URL (YouTube links are embedded) | 🎬 | :17 |
| 18 | Media | Audio | File or URL | 🎵 | :18 |
| 19 | Media | File | Attachment card with download | 📎 | :19 |
| 20 | Media | PDF | View a PDF inside the page | 📄 | :20 |
| 21 | Media | Embed | YouTube · Vimeo · Figma · Google Maps · CodePen · Web page | 🌐 | :21 |
| 22-24 | Advanced blocks | Toggle heading 1 / 2 / 3 | Heading that can be collapsed | ▸H1 ▸H2 ▸H3 | block-extra-common.js:157-161 |
| 25 | Advanced blocks | Table | Simple table (free rows and columns) | ▦ | block-table.js:402 |
| 26-29 | Advanced blocks | 2 / 3 / 4 / 5 columns | Lay out blocks side by side in {n} columns | ▯▯ / ▯▯▯ | block-columns.js:77 |
| 30 | Advanced blocks | Table of contents | Links to the headings on this page | ☰ | block-toc-breadcrumb.js:17 |
| 31 | Advanced blocks | Breadcrumb | Path of this page's parent pages | ⋯/ | block-toc-breadcrumb.js:33 |
| 32 | Advanced blocks | Block equation | A line of math written in TeX | ∑ | block-equation.js:133 |
| 33 | Advanced blocks | Inline equation | An equation inside text · you can also type $$math$$ | √x | block-equation.js:134 |
| 34 | Advanced blocks | Templates | Insert a page template's content here | 🧩 | ui-slash.js:24 |
| 35 | Advanced blocks | Button | Runs preset actions when clicked (insert blocks, open a page…) | 🔘 | :25 |
| 36 | Advanced blocks | Synced block | Blocks that stay in sync wherever they appear | 🔄 | :26 |
| 37 | Database | Table view | Inline database | ▦ | :29 |
| 38 | Database | Board view | Kanban board by status | ▥ | :30 |
| 39 | Database | List view | Database as a list of pages | ☰ | :31 |
| 40 | Database | Gallery view | Database shown as cards | ▣ | :32 |
| 41 | Database | Calendar view | Calendar by date | 🗓 | :33 |
| 42 | Database | Timeline view | Date bars (Gantt) | ▤ | :34 |
| 43 | Database | Chart view | Bar, line, and donut charts | ◔ | :35 |
| 44 | Database | Form view | Add rows through a form | ✎ | :36 |
| 45 | Database | Database - Full page | A table on a new page | 🗂️ | :37 |
| 46 | Database | Import CSV | Create a table from a CSV file | ⤒ | :38 |
| 47 | Database | Linked view of database | Show an existing database here with its own filters and sorts | ↗ | :39 |
| 48 | Color | Default | Clear text and background color | "A" swatch | ui-color.js:8,96 |
| 49-57 | Color | Gray, Brown, Orange, Yellow, Green, Blue, Purple, Pink, Red | Text color | "A" in the colour | ui-color.js:9 |
| 58-66 | Color | Gray background … Red background | Background color | "A" on the colour | ui-color.js:11 |

## 6. Block handle: `+` and `⋮⋮` (gutter)

| Trigger | offidia behaviour | Titus status |
|---|---|---|
| Mouse move over the scroller (edit mode, no button down, no drag, page not locked) | One floating gutter follows the row under the pointer (binary search, ±2px); shown while x ∈ [blocks.left − 96, blocks.right + 48]; on a columns block only over the first column's empty area, at the pointer's y (ui-gutter.js:18-28,37-64) | **done** — without zoom; in a row of columns beside the block under the pointer in its column (D-049) |
| Gutter position | left = row.left + indent×26×zoom − 48 (≥ scroller.left+2); vertical centre on the first text line (`.txt` top + padding-top + line-height/2 − 12); code/image: row top + 14; synced: row middle (ui-gutter.js:66-77) | **done** — without zoom; in a column from the column's left |
| Gutter hides | mouseleave scroller, scroll, window resize, typing without Ctrl/Meta, every block re-render, locked page, over a column resize gap (events.js:29,36,39; edit-keys.js:30; view-page.js:112; ui-gutter.js:39,44) | **done** |
| Gutter look | Two 22×24 buttons, colour `--faint`, radius 4; hover: bg `--hover`, colour `--muted`; `+` cursor pointer, `⋮⋮` cursor grab, `touch-action:none`; during drag the handle keeps the hover look (`.gutter.active`) (gutter-select.css:2-6); fades in .14s only when it was hidden (motion.css:104); colour/bg transition .12s (motion.css:117) | **done** |
| Gutter tooltips (native `title`) | `+`: "Click: add a block below\nAlt+click: add above"; `⋮⋮`: "Drag to move\nClick to open menu" (view-shell.js:44-45) | **done** |
| Click `+` | See §5 (new `/` block, slash menu); mousedown prevented; clears block selection (ui-gutter.js:86-98) | **done** |
| Drag starting on `+` | Rubber-band selection instead (select-blocks.js:220-224) | **done** — a 4px move starts the rubber band |
| Press and release `⋮⋮` without moving 4px | Selects the block (unless it is already in the selection) and opens the block menu under the handle (drag-blocks.js:23,31-34) | **done** |
| Press `⋮⋮` and move ≥ 4px | Block drag (§9) | **done** — inside the page and onto a sidebar page |

## 7. Block menu (`⋮⋮` click) and block command (Ctrl+/)

Block menu items, in order (ui-block-menu.js:2-30). Acts on all selected heads. Titus: rows 1–5, 7, 8, 9 and 15
**done** for one block, and row 11's image rows and row 12's picture and file rows; the rest **missing**.

| # | Item | Hint | Condition / action |
|---|---|---|---|
| 0 | section "{n} blocks" | — | only when >1 head |
| 1 | 🗑 Delete (red) | Delete | delete selection |
| 2 | ⧉ Duplicate | Ctrl+D | duplicate selection, copies selected |
| 3 | ↑ Move up | Ctrl+Shift+↑ | one contiguous range only |
| 4 | ↓ Move down | Ctrl+Shift+↓ | idem |
| 5 | 🎨 Color | Text color · Background color | opens the colour menu at the same place: "Text color": Default + 9 colours; "Background color": 9 "X background" (ui-color.js:4-16) |
| 6 | 💬 Comment | Ctrl+Shift+M | comment on the first head |
| 7 | 🔗 Copy link to block | — | copies `…#p/PAGE/b/BLOCK`, toast "Copied link to block." |
| 8 | ↪ Move to | To another page | popover: header "Move {n} blocks to", search "Search for a page to move to", ≤30 pages by last edit, ↑↓ Enter, "No pages to move to" (ui-block-menu.js:138-178) |
| 9 | 📄 Turn into page | Nested blocks become the page's content | text/code heads become subpages, children move into them, toast (ui-block-menu.js:180-202) |
| 10 | 🖼 Replace image; ⬇ Embed in file ("Store the external image in this file") | — | one image block; remote image only for the second |
| 11 | image tool items, then code items: ⧉ Copy code · ↵ Turn on/off wrap ("Wrap long lines") · ✎ Caption ("Add a description below the code") | — | one image / one code block (block-code.js:56-62) — **done** for the image rows: media/menu-rows.ts, the three alignments (✓ on the current), Original size while a width is set, Caption, Full screen, Download, Replace, in the block menu's own section and Ctrl+/'s after *Actions*; the code rows wait |
| 12 | media items, ⚙ Button settings ("Name · Icon · Actions"), synced items | — | by kind |
| 13 | ▶ Turn into toggle heading / Remove toggle | Heading that can be collapsed | one heading (block-extra-common.js:37-45) |
| 14 | registered extras (e.g. ∑ Edit equation) | — | by kind |
| 15 | section "Turn into": Text, Heading 1, Heading 2, Heading 3, Bulleted list, Numbered list, To-do list, Toggle list, Quote, Callout, Code, Toggle heading 1-3, 📄 Pages | — | converts all heads; focus stays on the selection |

| Trigger | offidia behaviour | Titus status |
|---|---|---|
| Ctrl/Cmd+/ (edit mode, not composing) | Block command: a filter input ("Filter block commands…", glass, 240px, radius 10) below the caret block or the first selected block, and a keyboard menu under it: section "Turn into" (11 types + 3 toggle headings + Page), section "Actions" (Delete, Duplicate, Move up, Move down, Comment, Copy link to block, Move to, image/code items), then colours. Typing filters by label+keywords into a flat list; blur closes; closing restores the caret or the selection. Pressing Ctrl+/ again closes (ui-block-command.js:11-61, shortcuts.js:34) | **done** for the caret's block — the rows ranked as the slash menu's |
| Turn menu from the toolbar's type button | "Turn into" list with ✓ on the current type (`  ✓` → check icon at right), toggle headings, Page; caret to the end of the block (ui-color.js:57-63) | **done** — the bar's type button opens the turn list with ✓ on the current kind; the caret stays where the turn left it rather than offidia's block end |
| Ctrl+Alt+T | Expand all toggles if any is closed, else collapse all; toast "Expanded all toggles" / "Collapsed all toggles" (ui-block-command.js:65-77) | **done** — keys.ts + PageEditor's window listener: global within the page as offidia's (the caret anywhere answers; dialogs and text fields leave it alone); one structural step, the caret kept when the block took the key |

## 8. Block selection

| Trigger | offidia behaviour | Titus status |
|---|---|---|
| Model | Selected ids + anchor + focus; a selected block covers its subtree; heads = selected blocks not under another selected one (select-blocks.js:4-37) | **done** — ids, anchor, focus; a selected block covers its subtree |
| Look | `.bsel::after`: `--sel` (light rgba(35,131,226,.16), dark rgba(82,156,202,.28)), radius 4, from indent−3px to right+3px, 1px above/below, above content, no pointer events; nested selected rows not doubled (blocks.css:8, block-toggle-heading.css:5) | **partial** — every covered row painted as its own box (rows are flat siblings in Titus, so no nesting to undo); colours as `--sel` |
| Focus | A hidden textarea "sink" holds focus and receives keys and clipboard; its blur to anything else clears the selection (select-blocks.js:45-68) | **done** — an off-screen sink textarea; its blur clears the selection |
| Esc in text | Selects the caret block (edit-keys.js:93) | **done** |
| Esc with a selection | Clears it (select-blocks.js:117) | **done** |
| Enter with a selection | Caret to the end of the focus block; a page-link block opens its page (select-blocks.js:118-127) | **done** — the caret goes to the end of the focus block; Enter on a selected page row opens its page (`openHref`) |
| Backspace / Delete | Deletes all selected ranges (one step); caret to the end of the row above the first selected; the page keeps one empty `p` (select-blocks.js:128,146-161) | **done** — one step; Ctrl+Z reselects |
| Tab / Shift+Tab | Indent / outdent heads (select-blocks.js:129) | **done** |
| ↑ / ↓, Shift+↑ / Shift+↓ | Single block above/below; extend from the anchor (select-blocks.js:130-141) | **done** |
| Ctrl+A | All blocks (select-blocks.js:108); from text: see §1 | **done** |
| Ctrl+D, Ctrl+Shift+↑/↓, Ctrl+Alt+digit, Ctrl+Shift+digit, Ctrl+Shift+M | Duplicate (copies inserted after the last range and selected), move, turn into, comment (select-blocks.js:100-111,163-182) | **partial** — Ctrl+D (copies selected), Ctrl+Shift+↑/↓ (one contiguous run), Ctrl+Alt+digit and Ctrl+Shift+digit (plus Ctrl+Shift+9 turning the first head into a page) done; Ctrl+Shift+M comments on the first head, the selection standing while it is written (PageEditor.svelte `selectionKeydown`, D-035) |
| Ctrl+C / Ctrl+X / Ctrl+V | Copy writes `application/x-offidia+json` (blocks + assets + page titles), `text/html`, `text/plain` Markdown; cut also deletes; paste inserts after the last range re-indented to the first range's depth, pasted blocks selected (select-blocks.js:56-63,184-212) | **done** — writes `application/x-titus-blocks+json` + HTML + Markdown (page mentions stay untitled: the editor has no title source); cut deletes in one step, Ctrl+Z reselects; a paste of own JSON lands after the last covered row with the pasted heads selected; a foreign clipboard is read the way a block’s paste reads it — HTML into blocks, plain text as Markdown (§12) |
| Printable keys with a selection | Swallowed (select-blocks.js:143) | **done** |
| Shift+click on another block (caret in a block, or a selection exists) | Range from the caret block / anchor to the clicked block (select-blocks.js:238-243) | **done** |
| Shift+Ctrl/Alt+click (Mac: Shift+Cmd+click) on a block | Toggles that block in the selection (select-blocks.js:227-233,295-300) | **done** — Alt+Shift+click, ⌘+Shift+click on a Mac, as offidia reads it |
| Text drag from one block into another | Becomes a block selection of the spanned rows; text selection removed; `body.sel-dragging` (no user-select); gutter hidden; autoscroll (select-blocks.js:305-365) | **done** — the spanned rows select (`range`), the body wears `sel-dragging`, the gutter hides, autoscroll runs; back inside the press row the selection clears (offidia reselects that row alone) and the drag stops picking |
| Mouse down on empty page area (not inputs, buttons, links, editables, figures, images, icons, DB) or on the gutter `+` | Rubber band after 5px: `.rubber` fixed box (fill rgba(35,131,226,.1), 1px rgba(35,131,226,.5)); rows whose box meets it vertically are selected (a columns block fully covered = itself, partly = rows inside touched columns); release without drag clears the selection; the click after a drag is swallowed (select-blocks.js:367-443, gutter-select.css:11) | **done** — band, vertical-span rows, Escape cancels, release-without-drag clears, click swallowed; the `+` starts it from `Gutter`; a row covered whole taken whole, one covered in part by its touched blocks in the crossed columns (D-049) |
| Autoscroll during rubber / text-drag / block drag | Within 48px of the scroller edge: speed = distance/3, capped at 40px per frame (select-blocks.js:446-463) | **partial** — the rubber band and the text drag autoscroll, one loop, stopping on release, Escape and the edge zone; the block drag's autoscroll is left (the gutter's lane allows only the `+` rule) |
| Undo after a selection action | The selection comes back with the undone state (core-state.js:105) | **done** |

## 9. Drag and drop

| Trigger | offidia behaviour | Titus status |
|---|---|---|
| Start | Handle press + move ≥ 4px (`Math.hypot`); the selection moves if the handle's block is in it, else that block is selected (drag-blocks.js:6-13,35-36) | **partial** — a covered handle carries the selection and subtrees; an uncovered handle clears the selection and carries its own subtree without selecting it |
| Feedback | Ghost: clones of up to 5 rows, width min(blocks, 600px), opacity .6, shadow, radius 6, offset (+12,+8) from the pointer, "+{n} more" line; dragged rows opacity .3; `body.block-dragging` cursor grabbing everywhere, iframes inert, no text selection (drag-blocks.js:48-60, gutter-select.css:9-14, blocks.css:9) | **done** |
| Drop line | Fixed, 4px, `--accent`, opacity .6, radius 2; y = top of the row below −3px or bottom of the row above +1px; x = box.left + depth×26 (drag-blocks.js:165-169, gutter-select.css:7) | **done** — upright, 4px wide, as high as the block or the row, for a new column |
| Drop between rows | Before the first row whose midline is below the pointer (drag-blocks.js:143-154) | **done** |
| Drop as a child | Pointer moved > 30px right and inside a row's text area (≥ its text left + 26, 8px away from top/bottom; not database/columns) → first child of that row (drag-blocks.js:147-152) | **done** — without columns, databases and autoscroll |
| Indent by horizontal distance | Default = depth of the row above; dx > 60 → +1 + ⌊(dx−60)/40⌋; dx < −30 → −(1 + ⌊(−dx−30)/30⌋); clamped to [depth of the row below if it is the above row's child, above depth + 1], ≤ 8 (drag-blocks.js:155-163) | **done** |
| Drop beside a block | Right 40px of a top-level unindented block → new column to its right; > 30px left of the block and 20px left of the drag start → column to its left; on a columns block: at a gap / right edge / left → new column there (max 5) (drag-blocks.js:96-140) | **done** (D-049) — for a block, a file and a sidebar page alike; a file or a page takes a gap without the 30px sideways move; a narrow window's stacked columns take no new column |
| Drop on a sidebar page row | Row highlighted `.drop-in` (`--sel` bg, inset 1px accent); blocks move to the end of that page (an empty single `p` there is replaced), toast "Moved {n} blocks to “title”" (drag-blocks.js:72-80,218-237, sidebar.css:64) | **done** — the row highlights, D-022 appends to the target before removing the source, a lone empty paragraph there gives way, and the toast reads "Moved to “title”" (no count) |
| Drop on an inline database body | Each block becomes a row (drag-blocks.js:85-93) | **n/a** |
| Esc or pointercancel | Cancels, nothing moves (drag-blocks.js:24-25) | **done** |
| Drop in place | No step (drag-blocks.js:197-198) | **done** |
| Drop into a closed toggle | The toggle opens (drag-blocks.js:216) | **done** |
| After drop | One undo step; selection kept (focus sink); rows slide via FLIP 300ms (drag-blocks.js:199-200, motion.js:286-318) | **done** — one undo step; body drops keep the selection and sink, or restore the caret for a single-block drag; the rows slide via the FLIP (editor/motion.ts) |
| Drag a sidebar page into the body | Same drop line; a page block is placed there and the page re-parented under the current page (drag-sidebar.js:77-80) | **done** — the body drop inserts or moves the page block after a successful re-parent |
| Native image drag on the page | Prevented (events.js:19) | **done** — every file drag over the page is prevented, the navigation to a dragged picture with it |
| Drop image files on the page | Inserted as image blocks after the hovered block; view mode toast "Switch to edit mode to add images" (drop-files.js:43-48) | **done** — media/drop.ts: every file drag prevented, one block per file at the drop line's row and depth; offidia's view-mode toast has no mode here |

## 10. Inline format toolbar

| Trigger | offidia behaviour | Titus status |
|---|---|---|
| Selection change (rAF-throttled) | Shows when edit mode, non-collapsed selection inside a page editable that is not the title and not `plaintext-only` (so never in code), selection rect non-empty; hides otherwise; follows scroll (ui-format-toolbar.js:43-51, events.js:40,43) | **partial** — shows and hides by the same rules (the title has no editable to qualify, code is no text type); the bar does not follow the page's scroll; over a table cell too, without *Turn into* (D-031) |
| Position | Centred above the selection, 8px gap; if that is < 8px from the top, 8px below; clamped 8px from window edges (ui-format-toolbar.js:84-88) | **done** |
| Pointer | mousedown on the bar prevented (selection kept); actions on click (ui-format-toolbar.js:53,63) | **done** |
| Buttons in order | [main editable of a rich block only] "{type label} ▾" (title "Turn into (Ctrl+Alt+0~8)", muted 13px) → turn menu · separator · **B** "Bold (Ctrl+B)" · *I* "Italic (Ctrl+I)" · U "Underline (Ctrl+U)" · S "Strikethrough (Ctrl+Shift+S)" · `</>` "Code (Ctrl+E)" · 🖍 "Highlight (Ctrl+Shift+H)" · 🔗 Link "Link (Ctrl+K)" · [rich block or table cell] 💬 "Comment (Ctrl+Shift+M)" · √x "Equation (Ctrl+Shift+E)" · separator · "A ▾" text/background colour → colour menu (ui-format-toolbar.js:68-83) | **partial** — the type ▾, B, I, U, S, code, √x *Equation* (D-040, right after code), highlight, link, *Comment* and colour ▾ |
| Button state | `.on` (bg `--hover`) from `queryCommandState` for B/I/U/S, from an enclosing `code`/`mark`/`a`/coloured span for the others (ui-format-toolbar.js:69-80, popups.css:13) | **done** — B, I, U from the document's command state, the rest from the tag standing around the selection |
| Look / motion | 30×28 buttons radius 4, hover bg `--hover`; glass bar radius 10; enters scale .9→1 .3s spring from bottom centre + fade .12s; leaves fade .1s (popups.css:11-15, motion.css:26,29,79,90) | **partial** — the bar and its buttons wear the look; the spring-in and fade-out motion is not ported |
| Code, highlight toggle | Selection inside the tag → unwrap; else wrap the selection (nested same tags removed) and select the wrapped contents; one undo step (ui-format-toolbar.js:27-42) | **done** for the keys — assist.ts:231-272 |
| Ctrl/Cmd+E | Toggle `<code>` (edit-keys.js:76) | **done** — keys.ts:157-161 |
| Ctrl/Cmd+Shift+S or X | `execCommand('strikeThrough')` (edit-keys.js:78) | **partial** — keys.ts:162-166 wraps/unwraps `<s>` with the code toggle instead; a selection partly struck behaves differently |
| Ctrl/Cmd+Shift+H | Toggle `<mark>` (edit-keys.js:79) | **done** — keys.ts:167-171 |
| Ctrl/Cmd+K with a non-collapsed selection | Opens the link input (edit-keys.js:77); with a collapsed selection Ctrl+K opens page search (events.js:54) | **done** — with a selection the bar stands its address field; a bare caret outside a link leaves the key, and the shell's page search takes Ctrl+K |
| Ctrl/Cmd+Shift+E | Selected text → inline TeX, or edit the equation (edit-keys.js:75) | **done** — in a block's text and a table cell (D-040); with no selection an empty editor opens at the caret |
| Inline colour | One colour per character: nested colour spans lifted out; Default removes; selection kept on the result (ui-color.js:33-56) | **done** — the new colour lifts out of any enclosing one, Default unwraps what the selection touches, and the selection goes back over the same characters |
| Esc | Hides the toolbar (events.js:67) | **done** — Escape in a block selects it and the text selection goes with it, and `BlockSelection.select` calls `bar.clear()`; the bar is gone with the selection the same tick (pinned in page-click.browser.test.ts) |

## 11. Links and mentions

| Trigger | offidia behaviour | Titus status |
|---|---|---|
| Ctrl+K or 🔗 with text selected | The toolbar turns into an input "Link URL (leave empty to remove link)", prefilled with the existing href, and an "Apply" button; Enter applies (`safeHref`; empty → unlink), Esc returns to the toolbar with the selection back; a mousedown outside closes it (ui-format-toolbar.js:90-118, events.js:46) | **partial** — the bar turns into its address field, prefilled, with *Apply*; Enter applies (`safeHref`; empty removes, a refused address is answered with a word), Esc puts the field down with the selection back; a mousedown outside does not put the field down |
| Click on a link in a text block | View mode: opens (`#…` → in-app navigation, else new tab `noopener`). Edit mode: only with Ctrl/Cmd, except page mentions which open on a plain click (import-html-blocks.js:436-443) | **done** — Ctrl/⌘+click opens, a plain click stands the link card under the link whose *Open* opens too, Titus being always editable (D-027); page mentions, which open on a plain click, Titus has none of |
| Link look | Underline in `--faint`, offset 2px, hover underline `--fg`; cursor text in edit mode (gutter-select.css:20-22) | **done** — Block.svelte has the underline, its hover colour `--fg`, and the edit-mode text cursor |
| `[[` typed, or `@` at line start / after whitespace | Page menu at the caret: section "Link to page", ≤8 pages scored exact > prefix > contains then by last edit, hint = parent path; for `@` also person and "Date" items; with a query, section "New": "New page “q”" ("Create inside this page and link to it"). Closes on query > 40 chars, newline, `@` + space, 3 empty results for `@` (mention-page.js:27-62) | **partial** — the menu stands at the caret, in a table cell too (D-031): ≤8 pages scored exact > prefix > contains, ties in the tree's order rather than by last edit, the parent path as hint; `@` lists up to 5 members first (D-036); it closes on the same four conditions; `@` lists the dates after the members, first when a date is typed (D-044), and `@remind` a date with a reminder (D-045). *New page* is missing |
| Pick a page | Trigger + query replaced by `<a href="#p/ID" data-page>title</a>` (non-editable chip showing the live title and icon) and a space; caret after the space; one step (mention-page.js:69-104, 4-15) | **done** — the trigger and query give way to the chip and a space, the caret after the space, in one step, in a table cell too (D-031); the chip shows the live title and icon, and its stored label while the tree is not known or lacks the page |
| Paste a link to a block of this document | Becomes a block mention chip (ui-block-menu.js:98-127) | **done** — a pasted address of a block (*Copy link to block*'s, or `#p/P/b/B`) becomes a chip labelled with the block's text and a space, the caret after it, one step; in block text and table cells; a plain click opens the block, a middle click opens it in a new tab (D-027, D-034); the chip shows the block's current text and reads as missing once it is gone or in the trash, from the server's index, asked again on every tree answer and every 30 s (D-034) |

## 12. Copy, cut, paste

| Trigger | offidia behaviour | Titus status |
|---|---|---|
| Paste into the title, a table cell or code | Plain text only; title/cell collapse line breaks to one space; code inserts with `\n` normalised through `codeInsert` (import-html-blocks.js:343-351) | a table cell: **done** — a grid of two cells or more writes from the cell (growing the table); files go after the table; anything else as one line, its inline marks kept. The title and code: **partial** — browser `plaintext-only` paste; code redrawn from the model if markup slipped in (Block.svelte:220-223) |
| Paste image files into a block | Image blocks inserted after the block (import-html-blocks.js:346,358) | **done** — a paste of files with no text beside them goes in after the block it lands in, or takes an empty paragraph's place; other files become file blocks |
| Clipboard reading order in a rich block | Synced → own JSON (`application/x-offidia+json`, sanitised, re-indented to depth 0) → Notion block record → HTML (unless it looks like code-editor HTML: `white-space:pre` without block tags) → image files (if the HTML only held images) → plain text → files (edit-paste.js:143-195) | **done** — own JSON first, then image files (a file with no text beside it is what was meant), then HTML read into blocks unless it is a code editor's (`paste-html.ts`), then plain text read as Markdown (`block-clipboard.ts`, `paste-markdown.ts`, `Block.svelte`, `PageEditor.svelte`); the Notion block record has no Titus import and is out |
| Single-line plain text | `insertText` at the caret (import-html-blocks.js:359) | **done** — browser does the same; Titus departs for one bare web address of another site with nothing selected: it lands as a link, with a menu offering *Bookmark*, *Embed*, and *Video* or *Audio* for a file address (D-043) |
| Result is one plain paragraph | Inserted inline with `insertHTML`, leading/trailing whitespace of the plain text kept (import-html-blocks.js:363-370) | **done** — a paste whose result (Markdown or HTML) is one plain paragraph with no colour goes in at the caret with `insertHTML`, the clipboard's leading/trailing whitespace kept while the plain text says the same as the paragraph; a one-line plain paste the browser inserts as text, which keeps them too (`Block.svelte`, `paste-markdown.ts`, `paste-html.ts`) |
| Multi-line text | Parsed as Markdown, one block per line: fences, `$$`, pipe tables, `#`…`######` (h4-6 → h3), `- * + •`, `1.`/`1)`, `[ ]`/`[x]` (also after a bullet), `>`, images, `---`/`***`/`___`, inline `**`, `__`, `*`, `_`, `~~`, `` ` ``, `[t](u)`, `<url>`, escapes; indentation steps (2/4/tab) become depth (edit-paste.js:5-139) | **done** — `markdownToBlocks` reads one block per line: fences (a language word only when `CODE_LANGS` knows it), h4-6 → h3, all four bullet marks, `1.`/`1)`, to-do boxes after an optional bullet mark, quotes, dividers, `![alt](url)` over an http(s) address, and the inline `**`/`__`/`*`/`_`/`~~`/`` ` ``/`[t](u)` (through `safeHref`) with backslash escapes undone; indent two spaces or a tab to a level; `$…$` and `$$…$$` within a line are equations, and a `$$` run over lines or a `\[…\]` an equation block (D-040), pipe tables land as paragraphs, the bare-`<url>` autolink is left out (`paste-markdown.ts`); the sink pastes the same text after the last covered row |
| Rich HTML | Mapped: h1-6 → h1-3, ul/ol/li (todo by checkbox or `[ ]`), blockquote → quote, aside / `.callout` → callout (emoji icon), pre → code (+lang), hr, img/picture/figure (data: images → assets), details/summary → toggle (or toggle heading), table → table block, Notion colours → nearest palette colour, Google Docs style bold/italic/underline/strike (import-html-blocks.js:104-331) | **done** — `htmlToBlocks` (`paste-html.ts`) parses the clipboard HTML into an inert document (no script runs, no image loads) and maps it: h1-6 → h1-3, ul/ol nesting → `indent`, checkbox or `[ ]`/`[x]` list item → `todo` (+`checked`), blockquote → `quote`, aside → `callout` (leading emoji → `icon`), `pre`/code-editor → `code` (a `language-*`/`lang-*` class through offidia's `LANG_ALIAS` onto `CODE_LANGS`, unknown → none), hr → `divider`, http(s) `img`/`picture`/`figure` → `image` (a `data:` or other URL dropped whole), details/summary → `toggle` (or a toggle heading); text/background colour mapped to the nearest palette colour onto the whole block when it carries it, inline marks (`b strong i em u s del code a`, style-borne too) kept through `sanitizeInline`/`safeHref`, a `<b style="font-weight:normal">` Google-Docs wrapper un-bolded, empty blocks dropped. Titus has no table block: a row's cells join by tab into one paragraph; Notion's colour classes, its exported to-dos and callouts, offidia's exported callouts and `.kids` boxes, a figure's caption (the picture's, or a paragraph below several) and a table's caption (a paragraph above) are read; columns land as their blocks one after another, a code caption as a paragraph below; a formula is an equation of its TeX, a displayed one an equation block (D-040) |
| Several blocks pasted | Into an empty block: it becomes the first pasted block; at offset 0: inserted above, caret stays; mid/end of text: first rich block merged into the current one, text after the caret appended to the last pasted rich block (or a new `p`), caret at the junction; remote images then embedded (import-html-blocks.js:374-427) | **done** — `pasteBlocksAt` (offidia's `pasteBlocks`): the empty block takes the first block's type, fields and text; at the start the blocks go above and the caret stays; mid/end the first rich block's text joins the current one, which keeps its type, and the text after the caret joins the last rich block or a fresh paragraph, the caret at the join — all one undo step; a standing text selection is deleted in the step; a remote image goes in with the URL it carries (Titus shows images by URL, downloads none) |
| Copy / cut of text inside one block | Browser default | **done** |
| Copy / cut / paste of selected blocks | See §8 | **done** — see §8; own blocks pasted into a text block go in its place when it is empty, else after it (`block-clipboard.ts`) |

## 13. Undo and redo

| Trigger | offidia behaviour | Titus status |
|---|---|---|
| Typing | One step per run: same editable, closed by 1s idle, switching editable, or any structural change; the step's caret is the caret before the run's first keystroke (core-state.js:57-79, events.js:24) | **done** — model/undo.ts:55-79 (Yjs `captureTimeout` 1000) |
| Format input (Ctrl+B…) | Its own step (edit-input.js:33-38) | **done** — Block.svelte:199 |
| Structural change | One step each (core-state.js:81-91) | **done** — undo.ts:81-96 |
| Ctrl/Cmd+Z; Ctrl/Cmd+Shift+Z or Ctrl+Y | Undo; redo — in edit mode, anywhere except an `<input>`; native `historyUndo/Redo` intercepted (events.js:20-25,57-61) | **done** — PageEditor.svelte:124-159 |
| Restore | Whole-document snapshot: an undo on another page navigates back to that page; the caret comes back, else the block selection (core-state.js:92-106) | **partial** — per-page per-person undo; no cross-page navigation, no selection restore |
| Depth | 200 steps (core-state.js:54) | **done** — the oldest step goes past 200 |

## 14. IME and composition

| Trigger | offidia behaviour | Titus status |
|---|---|---|
| Keydown during composition (incl. Safari's commit Enter, keyCode 229) | Ignored (edit-keys.js:26) | **done** — keys.ts:131, Title.svelte:256 |
| Input during composition | Written to the model; assists (Markdown, inline rules, slash `/`) skipped (edit-input.js:36,43) | **done** — Block.svelte:191-244 |
| Menus during composition | Slash/link/emoji menus refilled; an empty result does not count as a miss while composing (mention-page.js:41, edit-autoreplace-emoji.js:122) | **partial** — the slash and emoji menus refill mid-composition and the emoji menu counts no miss while composing; the page-link menu does not exist yet |
| Composition end in code | Re-highlight on the next tick unless a new composition began (events.js:7-15) | **partial** — final read done (Block.svelte:246-251), no highlighting |
| Page-changing global shortcut while composing | Composition committed by blurring first (shortcuts.js:16-21) | **done** — Ctrl+P, Ctrl+\, Ctrl+[ and Ctrl+] blur the composing editable first |
| Composition in the selection sink / Ctrl+/ filter | Sink resets after composition; filter input ignores keys while composing (select-blocks.js:64-65, events.js:51) | **partial** — the Ctrl+/ filter takes no keys mid-composition; the selection sink waits for block selection (§8) |

## 15. Placeholders, empty page, click below the last block

| Trigger | offidia behaviour | Titus status |
|---|---|---|
| Empty text block | Placeholder shown only while focused, in edit mode; headings show theirs whenever empty (`.editing .txt:empty:focus::before`, `.editing .blk[data-type^=h] .txt:empty::before`, colour `--faint`) (gutter-select.css:19) | **done** — Block.svelte:383-388 (always edit mode) |
| Placeholder texts | p "Type '/' for commands", h1-3 "Heading 1/2/3", bullet/number "List", todo "To-do", toggle "Toggle", quote "Quote", callout "Type something…" (view-shell.js:5-6) | **done** — the callout reads offidia's "Type something…" ("Введите текст…") |
| Empty title | "Untitled" placeholder in both modes (main.css:55) | **done** — Title.svelte:366-370 |
| Image block without a source | Callout-coloured box "🖼 Add an image — click to choose a file", pointer; click opens the file picker (view-page.js:228-233) | **done** — an empty picture offers *Add an image*, whose click opens the file picker |
| Page with no blocks in edit mode | One empty `p` is added on render (view-page.js:108) | **not adopted** — two members opening an empty page at once would each add a `p` on render; a click on the empty page area or Enter / ↓ in the title makes the first block |
| Deleting every block | One empty `p` remains (select-blocks.js:156, edit-block-ops.js:70) | **done** — a removal that empties the page inserts one empty `p` in the same step |
| Click on the page area below the last block (target is the page itself) | Last block an empty unindented `p` → caret there; else a new `p` appended and focused, one step; not after a rubber-band drag (import-html-blocks.js:432-452, select-blocks.js:436-439) | **done** — `PageEditor`'s click rule: the page's own area below the rows enters an empty unindented last `p`, else one `undo.structural` step appends a `p` and focuses it; the band's swallowed click never reaches it, and a read-only page answers nothing |

## 16. View mode vs edit mode

| Trigger | offidia behaviour | Titus status |
|---|---|---|
| Mode button (topbar, right) | View: "✏️ Edit" (title "Edit mode — saves to this file in real time"); edit: "Done" (title "Switch to view mode (edits are already being saved)"); pill, accent fill in edit; the label change animates letter by letter (view-shell.js:257-258, main.css:26-27,32, motion.css:39,55, motion.js:157-160,181-185) | **missing** — Titus is always editable |
| Switching mode | Ends the typing run, closes menu/popover/toolbar, clears selection and gutter, re-renders; leaving edit flushes the save (app-mode-save.js:5-12,46-50) | **missing** |
| View mode page | No contenteditable; todo checkboxes disabled; toggles open/close on screen only (not saved); links open on click; no gutter, toolbar, placeholders; page icon, callout icon, code language not clickable; page-tools show only non-edit buttons (view-page.js:43,55,185,198,211,219,282; gutter-select.css:19; main.css:43) | **missing** |
| Locked page (edit mode) | Behaves as view mode for content; menus that change blocks disabled (edit-keys.js:27, select-blocks.js:99) | **missing** |

## 17. Focus and scroll

| Trigger | offidia behaviour | Titus status |
|---|---|---|
| Navigate to a page | Scroller to top; a new page opens with its title focused and selected (nav.js:13-29, edit-page-ops.js:12) | **done** — every page opens at the top of the scroll box; a page just made (the sidebar's `+`, a row's *Add a page inside*, Ctrl+Alt+N, *Sub-page*) opens with its title focused and selected |
| Caret placed by a command | Scroll only when within 40px of the scroller edge (core-caret.js:46-47) | **partial** — no edge scroll (caret.ts:40-56) |
| Arrow into another block | `scrollIntoView({block:'nearest'})` (core-caret.js:95) | **done** — arrows.ts:354,359 |
| Block selection change | Focus row `scrollIntoView({block:'nearest'})` (select-blocks.js:80) | **done** — block-select.svelte.ts scrolls the focus row into view (`nearest`) |
| Open a block link | Closed ancestor toggles open; row scrolled to centre and flashed (`.blk-flash`, yellow rgba(255,212,0,.38) fading over 1.6s) (ui-block-menu.js:53-71, comments.css:2-3) | **done** — a hash naming a block (and a search hit) opens the folds that hid it, as one undo step, centres the row and flashes it; with reduced motion it only scrolls |
| Undo/redo | Caret (or selection) restored (core-state.js:104-105) | **done** for the caret — PageEditor.svelte:100-103 |

## 18. Animations (editor surface)

| Trigger | offidia behaviour | Titus status |
|---|---|---|
| Block list re-render on the same page (insert, delete, move, drag, toggle) | FLIP: kept rows slide from their old place 300ms `cubic-bezier(.23,1,.32,1)`; new rows fade+rise 6px 260ms, 22ms stagger (max 10); skipped beyond 600 items or > 40 new (motion.js:274-326) | **done** — `editor/motion.ts` measures the rows before the `each` updates and plays the slide after (PageEditor.svelte); the 600/40 gates and the reduced-motion rule are kept |
| Toggle open/close | Marker rotates 0↔90° (CSS transition .12s plus a 260ms WAAPI rotate); children enter via FLIP (block-toggle-heading.css:7-9, gutter-select.css:38-40, motion.js:238-249) | **partial** — the marker now turns with the .12s transition (Block.svelte; off under reduced motion) and children enter via the FLIP; the 260ms WAAPI rotate is not ported, and the marker is a `<button>` with a "▶" glyph instead of the `play` svg; toggle-heading marker sizing (24px grid, margin-top 11/7/4px) absent |
| Todo checked | Checkbox pops scale .6→1 with a spring (ω24 ζ.48) (motion.js:225-237) | **done** — checking a to-do pops the box scale .6→1 over 300ms on a spring curve (Block.svelte `onCheck`); unchecking only unchecks, reduced motion keeps the plain change |
| Page change | Page fades in and rises 10px, 380ms (motion.js:176-178) | **done** — LivePageView fades the opened page in and rises it 10px over 380ms `EASE_OUT`, once per page id (the route keys the view), never on a sync; reduced motion keeps the fade alone |
| Page icon added/changed/removed | Pops from .7/.4 → 1; a removed icon shrinks out .2s (view-page.js:32-41, motion.css:114) | **done** — PageIcon.svelte: a set icon pops from .4, a changed one from .7 (300 ms, the to-do's spring), a peer's change and an undo alike, never on opening the page; a removed icon's copy shrinks to .5 and fades over .2 s where it stood; reduced motion changes it plainly |
| Gutter appears | Fade .14s (motion.css:104) | **done** — the gutter already faded in .14s every time it appears from hidden (Gutter.svelte `gutter-in`); the row only missed it |
| Reduced motion | Only opacity fades (motion.css:124-129, motion.js:20) | **done** — the tree and section chevrons, the toasts, the menu motion and the block flash honoured it, and the editor's own motion now does too: the FLIP slides nothing and fades new rows only, the pop, the marker turn and the page entry's rise are off, and the fades stand (offidia's rule) |

## 19. Global keys (outside a block)

| Trigger | offidia behaviour | Titus status |
|---|---|---|
| Ctrl+\ | Toggle sidebar (events.js:55) | **done** — Shell.svelte:36-43 |
| Ctrl+Shift+L, Ctrl+Alt+L | Toggle theme (shortcuts.js:25) | **done** — the key, the sidebar's button and the theme menu; the new appearance spreads as a circle from the last press (the top middle after 1.5 s or from a key) over 0.6 s through the View Transitions API; without it, or under reduced motion, the plain switch |
| Ctrl+S | Save now (events.js:53) | **n/a** — autosaved |
| Ctrl+P; Ctrl+K without a text selection | Search pages (events.js:54) | **done** (Shell.svelte) |
| Ctrl+Shift+/ | Keyboard shortcuts dialog (shortcuts.js:26,45-89) | **done** — the shortcut help (ShortcutHelp.svelte) lists the chords Titus handles, in offidia's sections, ⌘ on Apple platforms; the workspace menu opens it too |
| Ctrl+Alt+N / Ctrl+Alt+Shift+N | New page / open page in a new window (shortcuts.js:31-32) | **done** — Ctrl+Alt+N is the sidebar's new page (not taken while the Pages section is hidden); Ctrl+Alt+Shift+N opens the page shown in a new window of this one's size |
| Ctrl+Alt+H / Ctrl+Alt+S, Ctrl+J | Version history / save version; AI chat (shortcuts.js:28-29) | **done** — Ctrl+Alt+H and Ctrl+Alt+S; Ctrl+J **n/a** |

---

## R. Reactions per surface

### R1. Editor block

| Trigger | offidia reaction (file:line, selector, timing) | Titus status |
|---|---|---|
| Hover a row | Gutter appears next to it (§6); fade .14s only from hidden | **partial** — the gutter follows the row under the pointer (§6); its fade-in is not ported |
| Hover toggle marker | bg `--hover`, radius 4, cursor pointer (gutter-select.css:38-39) | **done** — Block.svelte:482-492 |
| Click toggle marker | Edit: one step, caret moved to the end of the toggle's text; view: screen only (view-page.js:206,277-283) | **partial** — Block.svelte:272-274 does not move the caret |
| Todo checkbox | 16px, accent colour, cursor pointer; disabled in view; click = one step, no caret move (view-page.js:198-200, gutter-select.css:36) | **done** — Block.svelte:291-294,469-475 |
| Checked todo text | Line-through, `--faint` (gutter-select.css:37) | **done** — Block.svelte:477-480 |
| Callout icon | Edit: cursor pointer, hover bg `--hover`; click → emoji picker (view-page.js:211, gutter-select.css:34-35) | **done** — the icon opens the emoji picker; a pick is one step and picking the icon it shows records nothing |
| Code language button | Edit: cursor pointer, hover bg; click → menu of 21 languages (plain text, javascript, typescript, python, html, css, json, bash, powershell, sql, java, kotlin, c, cpp, csharp, go, rust, swift, markdown, yaml, mermaid), keyboard; pick remembered as the next default (ui-page-menu.js:2-11, gutter-select.css:44-45) | **partial** — the menu of the languages, keyboard-driven, the block's own marked; mermaid draws its code as a diagram (D-048), and the pick remembered as the next default is not ported |
| Hover a code block | Tools fade in .12s at top-right: "Copy" (→ "Copied ✓" in `--ok` for 1.5s, toast "Code copied"), edit only "Caption", "Wrap" (`.on` accent when on) (block-code.js:18-48, gutter-select.css:49-54) | **done** — the tools at the top right fade in .12 s on hover or focus: *Copy* → *Copied ✓* in `--ok` for 1.5 s and the toast "Code copied"; *Wrap*, editable pages only, accent while on (the block's `wrap` field); hidden in print. No *Caption*: Titus's code block has no caption (features.md §2) |
| Hover an image | Tools and side resize handles fade in .12s; handles cursor ew-resize; size badge while resizing; dblclick → lightbox; zoom-in cursor (gutter-select.css:73-99, block-image-tools.js:23) | **done** — the pill, the edge handles and the size badge are in ImageBlock.svelte (M11); the dblclick lightbox and the zoom-in cursor with it (M12: Lightbox.svelte, open-lightbox.ts) |
| Hover a page-link block | bg `--hover`, title underlined with `--line` (gutter-select.css:65-67) | **done** — PageLinkBlock.svelte: the row's ground on hover, the title underlined with `--line` |
| Hover a link in text | Underline turns `--fg`; cursor text in edit (gutter-select.css:21-22) | **partial** — no hover colour |
| Divider | cursor default, 12px padding (gutter-select.css:57) | **done** — Block.svelte:551-561 |
| Selected rows / dragged rows | `.bsel` overlay; `.dragging` opacity .3 (blocks.css:8-9) | **partial** — the dragged rows go faint (.3); the selection overlay waits for block selection (§8) |
| Block colour | `data-fg` sets text colour; `data-bg` paints a rounded ::before from the indent (callout: its body) (blocks.css:4-7) | **done** — `data-fg` paints the text, `data-bg` a rounded ground behind the row from its indent, the callout's on its own box |

### R2. Sidebar rows and sidebar

| Trigger | offidia reaction | Titus status |
|---|---|---|
| Hover a row | bg `--hover`, 30px row, radius 5; bg/colour transition .12s (sidebar.css:70-71, motion.css:117) | **partial** — PageTree.svelte:311-313, no transition |
| Current page row | `.on`: bg `--press`, `--fg`, weight 500; the bg is a `::before` that slides from the previously current row, 380ms drawer easing (sidebar.css:72, motion.css:48-49, motion.js:166-173) | **partial** — PageTree.svelte:316-320, no slide |
| Click a row | Opens the page; ignored within 300ms after a tree drag (view-sidebar.js:52) | **done** — link over the row; the 300ms guard after a drag is done too (`swallowClickAfterDrag`) |
| Fold arrow `.tw` | 20×20, hover `--press`; chevron rotates 90° .16s ease-out; the branch opens/closes with a 240ms height+opacity animation (sidebar.css:73-74, icons.css:29-30, motion.js:451-511) | **partial** — rotation .16s `ease` done (PageTree.svelte:345-351); no branch height animation |
| Row actions `.ta` | Appear on row hover or focus-within (opacity, no transition); always on touch. Buttons 22×22, hover `--press`: `+` "Add subpage" (edit only) and `…` "Page menu" (view-sidebar.js:56-58, sidebar.css:78-82) | **done** — `+` and `⋯`, on hover and focus-within, always shown on touch; what the menu still lacks is in features.md §5a |
| `…` click or right-click on a row | Page menu at the button / at the pointer. Edit mode: ＋ Add subpage · ⧉ Duplicate · ↑ Move up · ↓ Move down · ✎ Rename · ↪ Move to ("Under another page") · ☆ Add to favorites / ★ Remove from favorites · 🔗 Copy link (toast "Copied link to page.") · ↗ Open in new tab · Export… ("Markdown · HTML · PDF") · template items · 🏠 Set as start page (not on the home page) · 🗑 Delete (red; trash without asking, a locked page asks first). View mode: Copy link · Open in new tab · Export… (ui-page-menu.js:12-54, favorites.js:64-71) | **partial** — the menu opens at the button and at the pointer, in offidia's order, and trashes without asking; *Export…* exports the page, with its sub-pages and files if asked, as Markdown or HTML, one file or one `.zip` (D-037), PDF in its dialog waits; *Set as start page* not planned — `/` opens the latest Recent page (owner's choice, D-033: a start page set by one member would change it for everyone in a shared workspace) |
| Rename | Popover at the row: icon button (emoji picker) + title input (all selected) + ✕ "Remove icon"; Enter or outside click applies, Esc cancels (ui-page-menu.js:56-82) | **done** — offidia's popover: the icon button and the picker, the title selected, ✕ while an icon stands; Enter or a press outside applies, Esc cancels |
| Move to | Popover: "Move “title”", search "Search for a destination…", "⤒ Move to top level" first when the page has a parent, ≤60 pages with paths, ↑↓ Enter; toast "Moved under “title”." / "Moved to the top level." (ui-page-menu.js:100-147) | **partial** — the menu kit's filter menu stands in place of the popover: a search field, *Top level* first for a page that has a parent, ≤30 pages hinted with their parents, ↑↓ Enter; the move answers no toast |
| Drag a row (edit, ≥5px) | Ghost (icon+title); zones: top 28% before, bottom 28% after (drop line inset by depth×14+24), middle = inside (row `.drop-in`); onto the page body = page block there; Esc cancels (drag-sidebar.js:5-67) | **done** — tree zones and body drops, with Escape cancellation |
| Section head ("Pages") | Hover bg + `--muted`; fold arrow appears (opacity .12s, rotates −90° when shut .16s); actions ↗ library · ••• section menu · ＋ new page appear on hover; click toggles the section (sidebar.css:42-55) | **partial** — the three heads show their hover look, the Favorites' and the Recent's fold on a click, the Pages' carries its ＋; the hover ↗ and `⋯` and a fold on the Pages head are left |
| Collapse / expand the sidebar | Ctrl+\ or the button; sidebar slides by margin 340ms drawer easing, the page reflows with it (view-shell.js:117-129, motion.js:516-541) | **done** — the docked sidebar slides by `margin-left` over 340ms `DRAWER` and the page reflows with it (Sidebar.svelte, offidia's `moSide`); a toggle mid-slide continues from where it stands, the peek docks in place, the narrow overlay needs no room, and reduced motion hides without the slide |
| Collapsed sidebar peek | Pointer within 8px of the left edge → after 120ms, or immediately over the sidebar button, the sidebar floats over the page (slides 300ms); leaving it closes after 320ms (slides out 180ms) (view-shell.js:130-160, motion.js:543-558) | **done** — waits for an open menu or resize before hiding |
| Width handle | 8px on the right border, cursor col-resize, hover line `--press`; drag resizes; drag to the far left or a plain click collapses (sidebar.css:12-17) | **done** — the 8px strip drags the width and darkens on hover, a drag to the far left or a plain click closes it, and the focused handle answers arrows, Home and End |
| Narrow window (≤ 760px) | Sidebar covers the page; tapping the page or choosing a page closes it (view-shell.js:115-116) | **done** — starts closed, covers the full-width page, consumes an outside press, closes on a page link, and leaves the stored wide-window state alone |

### R3. Topbar and page header

| Trigger | offidia reaction | Titus status |
|---|---|---|
| Topbar buttons (`.tb-btn`) | Radius 5, padding 4×8, hover bg `--hover` (main.css:6-7) | **done** for the sidebar button (Shell.svelte:59-67) |
| Breadcrumbs | Ancestors / current, "/" separators `--faint`; each link hover bg, max 220px ellipsis (view-sidebar.js:93-101, main.css:8-11) | **done** |
| Save status | Dot + text: ok green, busy accent, warn/bad orange, bad text red; click → status action (main.css:12-21) | **partial** — status line above the editor (LivePageView.svelte:98-105), other look |
| ☆ favourite, `…` More | More menu: zoom control · Small text · Full width · Lock page ("Prevent accidental edits") · ⚙ Customize page ("Backlinks · Page comments") · section "Pages" · Add/Remove favorites · 🔍 Search pages (Ctrl+P) · 💬 View comments · M Copy page as Markdown · page extras · Document settings (only when the sidebar is hidden) (ui-more-menu.js:108-127, view-page-look.js:392-404) | **partial** — the ☆ stands before the ⋯ (filled while the page is a favourite), the ⋯ carries the font tiles, *Small text*, *Full width* and *Lock page* at its top (D-039), *Comments* (D-035), *Version history*, *Name current version*, the two Markdown rows and the footer stats; the zoom, customize and settings rows and the theme menu are left |
| Page header hover | `.page-tools` buttons (Add icon, Add cover, Add tag, Add comment, backlinks) hidden, appear on head hover: opacity .22s + rise 4px .36s, staggered 0/35/70/105ms; leave together .14s; always visible on touch; height reserved so the title never moves (view-page.js:88-101, main.css:47-53, motion.css:105-110) | **partial** — *Add icon* over the head on hover, the picker opening on its click, *Add cover* setting a gradient at random (D-039), *Add comment* opening the page's discussion under the title (D-035), *Add tag* opening the tags' row and picker (D-047), and *Backlinks N* while other pages link here |
| Page icon | 64px; edit: cursor pointer, hover bg, click → emoji picker with Remove (view-page.js:54-55, main.css:42-44) | **done** — the icon stands above the title in large; the click opens the emoji picker, *Remove* beside the search |
| "Last edited …" line | 12px `--faint` under the title (view-page.js:67, main.css:56) | **done** — under the title, 12px faint: the time of the edit the search index last read and its author's name (D-032); the live page only |
| Any button press | `scale .97` while active (150ms), focus-visible outline 2px accent offset 2px, colour/bg/shadow transitions .15s (motion.css:42-43,76) | **done** — app.css, in the base layer: .15s transitions, the 2px accent focus ring, the .97 press (no-preference motion only) |

### R4. Menus, popovers, tooltips

| Trigger | offidia reaction | Titus status |
|---|---|---|
| Open a menu | Placed under the anchor +6px, x clamped 8px from edges; flips above when it would overflow; transform-origin at the opener; scale .94→1 .44s spring + fade .16s; first open staggers rows 22ms (+30ms), rise 6px .22s; refilled menus appear at once (ui-menu.js:64-84, motion.css:77-78,120-122, motion.js:115-121) | **done** |
| Menu look | Glass (blur 16px, saturate 1.5), radius 12, min 240 / max 320px wide, max 340px tall scrolling; rows 2.75rem with a 22px icon box, no border, label + small hint line, ✓ at right when checked, danger rows red, section titles 12px `--faint` 600 (popups.css:2-10, icons.css:11-18, motion.css:26-28) | **done** |
| Hover / keyboard in a menu | Active row bg `--hover` (transition .12s); mouse move sets active; ↑↓ wrap, Enter/Tab pick, Esc close; active row kept in view (ui-menu.js:103-149) | **done** |
| Close a menu | Outside mousedown, Esc, scroller scroll, window resize, picking; clicking the same opener again only closes it; leaves as a ghost copy scale .98 + fade .12s (events.js:36-45, ui-menu.js:6-62, motion.js:51-71, motion.css:89) | **done** — any scroll outside the menu closes it, not only the page's |
| Popovers (`.dbpop`: rename, move to, properties) | Below the anchor, or above when below is short; max-height shrinks to fit (≥140px); focus its input; Esc and outside mousedown close (db-popovers.js:7-37, db-create.js:79) | **partial** — the popover kit stands under the emoji picker and the page icon, and *Move to* answers as the menu kit's filter menu with a focused search field, Esc and outside-click closing; the rename popover stands at the row; the database popovers wait for their feature |
| Hover tooltip (`hoverTip`) | After 400ms: dark bubble (rgba(15,15,15,.92), 12px, max 320px) centred under the element (above if no room); pops .3s; hidden by pointerdown, keydown or wheel (ui-dialog.js:52-78, popups.css:17-19) | **done** — the workspace name's version; no other surface uses one yet |
| Native tooltips | `title` on buttons (gutter, tree actions, toolbar) | **done** — titles on the gutter, tree and shell buttons and the format bar |
| Right-click | Sidebar row → page menu at the pointer; table cell → cell colour menu; database row → row menu; custom emoji → its menu (favorites.js:64-74, block-table.js:90, db-create.js:17, emoji-custom.js:29) | **partial** — sidebar Pages rows only |
| Double-click | Image → lightbox; table/DB column resize handle → fit to content (block-image-tools.js:23, block-table.js:118, db-view-table.js:13) | **n/a** |
| Long-press | None; touch screens (`hover:none`) show hover-only actions permanently (sidebar.css:52,80, main.css:53) | **done** for tree actions (PageTree.svelte:241-246,403-408) |

### R5. Dialogs and toasts

| Trigger | offidia reaction | Titus status |
|---|---|---|
| Modal open | Backdrop `--dim` (rgba(0,0,0,.3), dark .5) fades .2s; glass box radius 18 rises scale .92→1 .6s spring; primary (or last) button focused; pill buttons (ui-dialog.js:4-20, motion.css:31-32,40,83,86) | **partial** — the trash, Library, search and history panels are modal dialogs with a backdrop and a focused field; sign-out still uses the native `confirm()` (Sidebar.svelte) |
| Modal close | Esc (capture), mousedown on the backdrop, any button; leaves fade .15s, box sinks to .97 (ui-dialog.js:8-12, motion.css:91-92) | **partial** — Esc and a click on the backdrop close the kit's modals; the leaving motion is not ported |
| Toast | Bottom centre 24px, glass radius 14; enters scale .8 + 10px rise .6s spring; a new message while shown bumps .96→1; hides after 2.8s (default) scaling 1.03 with blur .15s; optional action link in accent (ui-dialog.js:22-39, motion.css:35-36,88,93, motion.js:124-134) | **done** |
