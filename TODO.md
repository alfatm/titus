# Holes found and not yet fixed

One line per hole a lane, a critic or the lead found and left: `- <file:line>: <the hole>`. Fixed holes are
removed in the commit that fixes them.

- frontend/src/lib/editor/model/page.ts:191: remembered crossing cells remain in memory for the lifetime of the model and are scanned on every non-local transaction, even after their creation has synced.
- frontend/src/lib/editor/model/page.ts:207: a crossing cell's repair holds for two first typists only: with three (or a third typing into the losing text) the middle one's text is lost, since only this tab's own made texts are remembered; fix by remembering every crossing text this tab wrote into and re-adding only its own characters (D-031 records the limit).
- frontend/src/lib/editor/model/page.ts:207: after a repair the losing typist's next Ctrl+Z takes back the step before their typing (usually the row or column they added): their typing step now changes nothing and yjs skips it; the repair could be tracked as their typing instead.
- frontend/src/lib/editor/model/table.ts:284: duplicating a row or column copies raw width or colour fields, so malformed peer data containing a shared Yjs type there can attempt to integrate that type twice.
- frontend/src/lib/editor/model/table-cells.svelte.test.ts:1: the cell suite does not cover duplication at row or column limits, copying deleted entries, or malformed peer cell maps.
- frontend/src/lib/editor/text-sync.browser.test.ts:55: the five prescribed tests do not exercise format-input undo isolation, composition, removed targets, or a non-block TextTarget.
- frontend/src/lib/editor/caret.ts:193: mapping by string diff cannot distinguish edits at repeated equal characters, so a peer's edit can move the caret to the wrong equal character.
- frontend/src/lib/editor/model/table.ts:222: concurrent additions can exceed the live row or column limit because each peer checks its own snapshot before syncing.
- frontend/src/lib/editor/model/order.ts:20: three-character random position tails can collide; when they do, a later placement rekeys twins and can overwrite a concurrent move.
- backend/crates/seed/src/doc_tests.rs:249: the table tests do not pin link rewriting, width bounds, malformed individual rows or cells, or the empty-grid minimum column.
- backend/crates/pages/src/copy_db_tests.rs:34: the subtree test checks the root and trashed refusal, but does not coordinate a concurrent trash between the standing check and walk, so it does not pin their shared snapshot.
- backend/crates/pages/src/copy.rs:60: `place_copies` trusts `below` to name a previously inserted copy as parent; a malformed caller can insert under an existing unrelated page.
- frontend/src/lib/editor/mention-chip.ts `chipIcon`: while an icon draws for the first time the chip shows the plain-chip '↗' mark, where offidia's `pgi-pending` holds an empty box the size of the mark; the swap arrives a chunk-fetch later (once per icon per session).
- frontend/src/lib/editor/Title.svelte:53: history's native title tooltip cannot draw SVG page icons, so Lucide marks are omitted.
- frontend/src/lib/ui/EmojiPicker.browser.test.ts:1: keyboard navigation and persistence across picker remounts are not covered by a browser test.
- frontend/src/lib/ui/icon-index.ts:10: the lazy index of 2,197 icon loaders is a 390 kB chunk, fetched by the first named icon a page or row draws; a generated name→file manifest could shrink it.
- frontend/src/lib/ui/EmojiPicker.svelte:150: opening the Icons tab mounts and requests up to 300 separate icon chunks even when most cells are outside the scroll viewport.
- frontend/src/lib/shell/sidebar-peek.browser.test.ts:1: the tests do not exercise pointer exit from the window, cancellation of an edge dwell, or a resize across the breakpoint while a peek is pending.
- backend/crates/svc/src/members_db_tests.rs:15: the list test does not pin the id tie-break for members whose names fold equally.
- frontend/src/lib/shell/MembersDialog.browser.test.ts:1: no test holds the members request open to pin the loading text or checks that no request is sent while the dialog is closed.
- frontend/src/lib/shell/PageTree.svelte:554: the body line and target remain until the asynchronous re-parent answers; clearing at drag end would forget the place before the required server-first drop.
- frontend/src/lib/editor/Gutter.svelte:82: body hit-testing follows the requested `.blocks` rectangle, so the page padding below the last block is not a drop target.
- frontend/src/lib/shell/PageTree.svelte:554: re-parenting and the editor's undo are separate stores: undoing the page block does not undo its tree move, and a vanished editor or anchor after server acceptance leaves only the tree move.
- frontend/src/lib/editor/page-drop.browser.test.ts:1: body-drop tests do not cover already-parented pages, pointercancel, overlapping requests, changed or removed anchors, and closed-toggle opening.
- frontend/src/lib/editor/Gutter.svelte:101: moving an existing subtree to a deeper target can clamp descendants at the maximum indent, as the existing block-drag path does.
- frontend/src/lib/shell/PageTree.svelte:554: unlike offidia, body drops neither transfer the old parent's page block nor synchronize sidebar sibling order with body order; the contract requests a last-child tree placement.
- frontend/src/lib/editor/Gutter.svelte:379: sidebar drops wait for `targets()` before claiming the carried blocks; an overlapping move or edit during that wait may change what is finally sent.
- frontend/src/lib/editor/Gutter.svelte:181: destroying the editor during a handle press does not detach its window listeners or clean up an active drag until a later pointer or Escape event.
- frontend/src/lib/editor/block-drag.browser.test.ts:1: sidebar target rejection, missing/open targets, pointercancel, leaving a row and actual PageTree highlight styling are not covered by these drag tests.
- frontend/src/lib/editor/code-highlight.browser.test.ts:1: the live tests do not exercise a real IME composition or a peer edit while composing; the existing observer can rewrite the IME's DOM.
- frontend/src/lib/editor/Block.svelte:221: no test covers a read-only highlighted code block with history change marks and a trailing newline, including its display-only trailing break.
- frontend/src/lib/editor/code-highlight.svelte.test.ts:4: most language-specific rules and the HTML tag attribute renderer have no direct test; the tokenizer is ported but their exact classes are not pinned.
- frontend/src/lib/editor/code-highlight.browser.test.ts:17: no test pins that already-correct highlighted markup is left untouched or that pasted divs and breaks are redrawn.
- frontend/src/lib/shell/ShortcutHelp.browser.test.ts:35: the shared API client captures fetch before this test stubs it, so shell queries attempt the local proxy and log connection refusals; the tested dialog still works.
- frontend/src/lib/shell/ShortcutHelp.browser.test.ts:82: the workspace menu test chooses dark but does not assert which submenu row is checked or the workspace version tooltip.
- frontend/src/lib/shell/Shell.svelte:89: the shortcut help capture handler prevents the editor's Ctrl+/ handler from firing, but the browser test dispatches on window rather than from an editor.
- frontend/src/lib/shell/shortcuts.ts:32: the emoji, color and automatic replacement rows were added after the single permitted green test and check runs; their rendered labels are not separately tested.
- frontend/src/lib/search/SearchDialog.browser.test.ts: under load the whole file has failed twice (every test), and
  passed whole on the next run. Not reproduced in 21 runs under load (load 14 to 23). Suspects, unproven: `afterEach`
  unmounts without awaiting (`void unmount(app)`), and `open()` waits on `expect.poll`'s default timeout (about 1s).
- frontend/src/lib/history/HistoryPanel.svelte:138: with writes blocked *and* no versions loaded, Ctrl+Alt+S toasts *Nothing to name yet: the page has no edits.* instead of the block reason — `nameNewest` checks the empty list before `startNaming` checks `stop`, the order the brief prescribes.
- frontend/src/lib/history/HistoryPanel.svelte:231: `preventDefault` alone holds the panel shut on Escape in Chromium — a run without `stopPropagation` stayed green, so that line is redundancy. Both stay because the contract names both; a later lane may drop one.
- frontend/src/lib/history/HistoryPanel.svelte:168: the contract's catch "the row matched by `seq`" is only half findable — matching on the loaded row's own `seq` is indistinguishable from `first_seq` (the row still carries it); only the match on the answer's grown `seq` fails a test, and that one is caught.
- frontend/src/lib/history/HistoryPanel.svelte: *Name current version* names row 0 of the list loaded at open; if a pause closed that version since, an older one is named while the toast says the current one.
- frontend/src/lib/history/history.ts `writeBlocked`: null for `connecting`, so the note and the write buttons flip with each reconnect attempt.
- frontend/src/lib/history/HistoryPanel.svelte restore: sent while the member's own edits are still queued (`saving`/`connecting`), those edits merge on top and *Restored* may not read as the version.
- frontend/src/lib/history/HistoryPanel.browser.test.ts, PageHistory.browser.test.ts, PageEditor.readonly.browser.test.ts, keys-chords.browser.test.ts: run together, 1 run of 4 ended with every test green but `Errors 5 errors` (unhandled, outside tests; load about 5). The text was not captured; the next 3 runs were clean.
- frontend/src/lib/shell/PageTree.svelte:195,253: the menu's places and the *Move to…* picker are built when the menu
  opens and sent when a row is picked — a sibling moved or trashed by another member in between sends the place the
  row meant then (the server places it, refusal only when the ids are gone).
- frontend/src/lib/history/VersionView.svelte:51: the brief's straight-line tail of `load` after `allSettled` reads `own.value.update` unguarded — a malformed answer (a fake `get` answering `undefined`) escapes as an unhandled rejection outside the view's failure state; the lane wraps it in its own try/catch instead.
- frontend/src/lib/editor/model/diff.ts:29: `blockSig` is the JSON of the block's fields in their insertion order, so two views with the same fields in a different key order read as `chg`; `PageModel`'s views are built in a fixed order, so no current caller can hit it.
- frontend/src/lib/history/compare.ts:50: no `finally` around the base's read — a throw between `versionModel(baseUpdate)` and `base?.doc.destroy()` (only `diffBlocks` and the walk sit there) leaks the base document, unobserved.
- frontend/src/lib/history/VersionView.svelte:138: `{#key shown}` remounts the whole editor on every *Show changes* toggle (the editor binds its first `model` for its life), so the preview's scroll jumps back to the top on each switch.
- frontend/src/lib/editor/assist.ts:201-203: the caret outside a fresh inline element rests on a DOM-only U+200B only
  because Chromium pulls a caret placed at offset 0 of a non-empty `nextSibling` text into the element (tried; the
  next typed character joined the bold). A placement that survives without the holder would retire it.
- frontend/src/lib/editor/Block.svelte:229: `verifyShown` compares with U+200B stripped, so a holder node the caret
  left without typing stands in the DOM indefinitely — nothing strips it, and the model never holds one (a peer's
  sync clears it). Invisible and harmless, but the DOM and the model differ until then.
- frontend/src/lib/editor/assist.ts:178: no test types `x*it*`, so offidia's `len` (the `i` rule's match taking the
  character before the opening `*`) is pinned by nothing — dropping the `- 1` deletes the `x` along with the marks.
- frontend/src/lib/editor/model/markdown.ts:23: the list branch of `mdLineEsc` is unreachable — `inlineMarkdown` always
  puts a backslash before `[` and `]`, so a list item's text can never start as `/^\[[ xX]?\]\s/` the way offidia's
  conditionally escaped text could; the branch is the as-is port the contract asks for.
- frontend/src/lib/editor/model/markdown.ts:114,117: an `image`'s and a `file`'s `name` goes into the link unescaped —
  a name holding `[`, `]` or `(` breaks the exported line (offidia's `htmlToText` names escape nothing either).
- frontend/src/lib/shell/Sidebar.svelte:262: `aria-valuenow` reads `sidebar.width`, which a live drag leaves at its
  pre-drag value — while the pointer runs, the separator tells assistive tech the width the release will take, not the
  one the page shows (offidia had no values to say).
- frontend/src/lib/shell/Sidebar.svelte:158: a second press overwrites `endRz` without detaching the first press's
  window listeners, and no `setPointerCapture` guards the stream — a release lost outside the window (offidia shares
  this) leaves a stale drag moving the sidebar, `side-resizing` on the body, until a release finally lands.
- frontend/src/lib/editor/model/page.ts:418: `attachAsset` writes the `src` it is given as it stands — it never runs
  it through `mediaUrl`, so a caller (the M5+ lanes) can store a `javascript:` or a relative `src`; the model trusts
  plain fields and the renders filter, but the upload path holds the helper right beside it and does not use it.
- frontend/src/lib/editor/model/page.ts:420: `attachAsset` writes a `size` as given — 0, a negative or a non-finite
  one is stored, where `set` would delete the key and `numField` reads it back as none (the card shows no size).
- frontend/src/lib/editor/media/files.ts:99: the brief's prose (one decimal under 10 of a unit) and its own test
  (5×1024³ → `5 GB`, where offidia's `toFixed(1)` writes `5.0 GB`) disagree; the test won — at most one decimal,
  trailing zero dropped — and the jsdoc says so.
- frontend/src/lib/editor/code-lang.ts:43: a `lang` outside `CODE_LANGS` (the model admits any `[\w#+.-]` word — a
  peer's `mermaid`, say) leaves the menu with no row marked current and no row naming it; the button shows it, only
  a pick of plain text takes it away.
- frontend/src/lib/editor/Block.svelte:653: a read-only code block's language button keeps `cursor: pointer` and the
  hover ground while it answers nothing (the toggle marker takes `disabled` instead) — it reads clickable in the
  history preview.
- backend/crates/svc/src/asset_store.rs:91 `read`: the object's bytes are answered without checking them against the row's `size` — a row saying N and the store holding M ≠ N passes silently. Content-addressed, write-once makes a mismatch corruption, and nothing flags it; a check belongs with the download lane (M3).
- backend/crates/svc/src/asset_store.rs:34 `media_type`: `image/bmp` is told by a two-byte `BM` prefix alone, so any file starting with `BM` is served as bmp — per the contract, but the loosest magic here; no test pins a BMP body beyond the tag.
- backend/crates/svc/src/assets.rs:58: the early `content_length()` refusal is not pinned by any test — no test request sets `Content-Length`, so the `over_declared` branch never runs and the bounded read alone refuses; a mutation dropping the early check stays green.
- frontend/src/lib/ui/emoji.ts:32: `searchEmoji` matches each term with `words.includes(term)` — offidia's own rule
  (emoji.js:289), so a term that is only *part* of a word hits: `ear` finds *heart eyes*. Word-boundary matching is
  the as-is port's cost; the tests pin the offidia behaviour.
- backend/crates/svc/src/assets_route.rs:53: a malformed id (`../x` percent-encoded, an upper-case one) and a valid id no row names answer the same `404 not_found` — with `is_asset_id` dropped, `pages::assets::find` misses the row before the store is ever asked, so the test's claimed mutation ("the store asked for `assets/../x`") is unobservable from the response and nothing pins that the store was not asked.
- backend/crates/svc/src/assets_route.rs:71: a row recorded by hand can name a `media_type` `HeaderValue` refuses (`assets.media_type` carries no CHECK) — the route logs the error and answers `503 internal_error`; no test pins that branch (the lane's test list is closed at five).
- frontend/src/lib/session/SessionGate.svelte:123: `ask` decides `someoneElse` from the cached `whoami.data` — when
  the browser's member changed while the gate's cache was stale (the page's socket died first, the gate never saw
  it), the member the hold starts for is the one in the cache, which can be the wrong author of the unsaved edits;
  the contract prescribes exactly this shape, and no test can tell the two apart (the cache is the only witness).
- frontend/src/lib/session/SessionGate.svelte:118: no in-flight guard on `ask` — two overlapping asks (two pages'
  Reconnect clicks) each take the fresh-answer path and each decide on its own answer, so one can call
  `signedInAgain()` on a same-member answer while another holds starts on a different one.
- backend/crates/search/src/query.rs:302 `PAGES`: a reversed sort keeps the fixed `s.edited DESC, s.id` tie-break,
  so pages tied on the sorted column (one folded title, one moment) answer in the same order either way — the
  list does not flip whole. The lane's contract prescribes this `ORDER BY` exactly, so it stands by design.
- frontend/src/lib/editor/PageIcon.svelte:69,80: the head renders `model.icon()` as stored — `icon()`'s own note says a peer's value is
  not trusted by renders, yet only *local* writes refuse control characters, so a peer's 64-byte string of them stands in the head.
- frontend/src/lib/editor/PageIcon.svelte:55,71,90: one `open` state feeds the two mutually exclusive popovers — a peer setting the icon
  while the *Add icon* picker stands swaps the branch, and the icon's popover mounts already open with nobody having clicked it.
- frontend/src/lib/editor/caret.ts:16: caret offsets are UTF-16 units, so an emoji takes two of them — the 🔥 a
  `:fire:` becomes leaves the caret at 4 in `a 🔥`, not 3 (the ES1 brief's prose miscounted), and `pointAt`/
  `setCaret` can rest a caret between an emoji's surrogate halves, where the browser's own caret never walks.
- frontend/src/lib/editor/media/uploads.svelte.test.ts:182: "a later start supersedes" covers only the later upload landing first; the earlier replace landing first, and two `fill` starts on one block, have no test (with the `current` check dropped the earlier replace would write its file into the block).
- frontend/src/lib/editor/emoji-menu.ts:51: `emojiTrigger` reads "the line's start" as the whole block text's start (offidia's `o === 1` as it stands) — a `:` right after a Shift+Enter break inside one block sits mid-text and starts nothing; the menu reaches a block's first line only.
- frontend/src/lib/editor/emoji-menu.ts:95: the rows' names, hints and nameless labels are `EMOJI_DATA`'s English words in either UI language — the ported data keeps English words only (`emoji-data.ts`'s head), so the *Эмодзи* menu lists English names.
- frontend/src/lib/shell/RecentSection.svelte:60: a later refetch that fails keeps the earlier answer on the wall — `isError` does not clear `data` — so "hidden when it failed" holds only for a first load that never answered; whether a stale Recent should be pulled down is the owner's call.
- frontend/src/lib/shell/RecentSection.svelte:71: the fold head carries no title, where offidia's and PageTree's `.tw` name the fold on hover — a mouse reader gets no hint that clicking the section's head folds it.
- frontend/src/lib/editor/media/ImageBlock.svelte:132: the align icons are `AlignStartHorizontal`/`AlignCenterHorizontal`/`AlignEndHorizontal` — this lucide version has no `AlignLeft`/`AlignCenter`/`AlignRight` (renamed upstream); offidia's own glyph is three bars with the middle one shifted, which none of these draws.
- frontend/src/lib/editor/media/FileBlock.svelte:68: an asset block with no stored `name` saves under the localized placeholder (*Untitled file*, *Файл без названия*) — offidia falls back to `nameOfUrl(src)` and its type label instead; Titus has no name to read off an `asset:` src, so the download of an unnamed asset gets the placeholder words as its file name.
- frontend/src/lib/editor/media/drop.ts:89,113: the "over" test is the `.blocks` box's rect — the page's own
  padding below the last block (`PageEditor.svelte:254`, 40vh) stands outside it, so a file dropped in that empty
  space is prevented but inserts nothing, where offidia takes it (its `closest('.blk')` is null, the images go in at
  the page's end, drop-files.js:43-48).
- frontend/src/lib/editor/media/drop.ts:89: a read-only editor (the history preview) leaves `dropEffect` alone so it cannot overrule the live editor's `copy` while both are mounted; no test holds it, since Chromium's constructed `DataTransfer` ignores `dropEffect` writes outside a real drag.
- backend/crates/pages/src/favorites.rs:77,138,152: the key queries read `favorite_pages` alone, so the trashed rows' seats count by construction — but no test in the closed list can tell: test 3's scenario draws the same key with the trashed row excluded from the neighbour query, and no test marks another page while a favourite is trashed, so a mutant excluding trashed rows from the end key or the neighbour query would survive.
- backend/crates/svc/src/favorites.rs:51,65: `set` and `setPlace` answer a fresh `list` read after the write commits — a concurrent favourite change of the same member on another device can land between the two, so the answer may show a list newer than the change made (the same read-after-write shape `recent` carries; inherent to answering the list, and left).
- frontend/src/lib/shell/favorites.svelte.ts:34,49: `setFavorite`'s `page_trashed` branch and `placeFavorite`'s refusal (invalidate + `favorite_failed`) have no test in the closed list — only the success paths ride through the component tests; a swapped toast word or a dropped invalidate would survive.
- frontend/src/lib/shell/FavoritesSection.svelte:103,142: the drag's `Escape` and `pointercancel` cancels are wired as offidia's are but no test cancels a drag — dropping the `done(false)` branches (a cancelled press sending the move) would survive.
- frontend/src/lib/shell/Shell.svelte:169: the star's `disabled` while the favourites query has no answer is untested — enabling it always (a click before the list answered) would survive the two star tests.
- frontend/src/lib/shell/TrashDialog.svelte:100: a restore from the trash dialog refreshes Favorites and Recent; no test holds either refresh (dropped, a restored favourite stays missing from the section until the next refetch).
- frontend/src/lib/editor/media/ImageBlock.svelte:94 and FileBlock.svelte:115: a caption on a block that draws no picture and no card (a written block turned into a picture that later lost its `src`) is never drawn — that branch offers only *Add an image* / *Add a file*, so the block holds shared text no one can read or edit, and the Caption button is not drawn there either (D-026).
- frontend/src/lib/editor/text-marks.ts:13: `plainText` reads no `html` for a captioned block, so the history's *Show changes* marks no characters inside a caption — and now that `view` exposes a captioned block's `html`, `blockSig` does mark that picture's row `chg`, so a caption edit reads as a changed row with nothing marked in it.
- frontend/src/lib/editor/Block.svelte:330: `afterTextInput` stays gated on `TEXT_TYPES`, so a caption gets neither the markdown line start (the contract's rule: a `# ` there would turn the picture into a heading) nor the auto-replace, `->` included, which offidia's one input handler does run for a caption (edit-input.js).
- frontend/src/lib/editor/media/Lightbox.svelte:68,72: two zooms inside one tick interleave their `holdPoint` scrolls — the second correction reads the rect the first's scroll left, so a fast wheel spin can drift the pointed spot off its own spot of the picture.
- frontend/src/lib/editor/FormatBar.svelte:44: the bar is placed against its measured size in an `$effect` after the render that first shows it, so on a fresh selection it stands one frame at the previous position (offidia measured `offsetWidth` synchronously, ui-format-toolbar.js:84).
- frontend/src/lib/editor/format-bar.svelte.ts:66: the bar recomputes only on `selectionchange` (and right after the word and toggle buttons act) — scrolling the page, a peer's edit under it, or a menu's pick that leaves the selection alone can leave the bar standing at a stale spot with stale active states until the next selection change.
- backend/crates/search/src/query.rs:202,217: `PageFound.page.edited_at_ms` (read through `pages::by_ids`) and
  `PageFound.edited_at_ms` (the scored moment) are two reads at two moments — an index write landing between
  them lets one hit tell its `page.edited_at` and `edited_at` apart. The two-read shape is the query's own
  (score, total and blocks read apart likewise), and the two expressions are the same `coalesce`, so it is left.
- frontend/src/lib/shell/library.ts:63: `pathOf` cannot tell a top-level page from an id `pages` lacks (`ancestorIds` answers `[]` for both and the function answers `top`); the dialog tells them apart by reading the tree's membership before the call, so a page the tree lacks shows no path.
- frontend/src/lib/shell/library.ts:78: `libraryDay` reads offidia's `t >= dayStart()` — a moment after today's midnight, future included, shows the time; no test builds a future moment (the server's `edited_at` cannot be one), so the stricter "today only" read survives as a mutation.
- frontend/src/lib/shell/LibraryDialog.browser.test.ts:198: the star's fill after a successful `set` is not pinned — `setFavorite` writes the app's one cache, which the test's client is not (`Shell.svelte.test.ts`'s topbar star test leaves it the same way).
- frontend/src/lib/editor/PageEditor.svelte `onPageClick`: no `event.button` check — a middle click on a link (the browser's open-in-new-tab) also stands the card.
- frontend/src/lib/editor/LinkCard.svelte: the card notices its link leaving the document only at the next `selectionchange` or click — a peer deleting the link while the caret stands inside it leaves the card up until then.
- frontend/src/lib/editor/link.ts `openHref`: a hand-typed `#p/` (empty id) survives `safeHref` and sends `goto('/p/')` — an address with the mention prefix but no page.
- frontend/src/lib/editor/link.ts applyLink: a range that starts or ends inside an existing link splits it with `extractContents` and inserts the new `<a>` inside the remnant, nesting one link in another; the sanitiser decides what stays. Unwrap a partly covered link first.
- frontend/src/lib/collab/LivePageView.svelte:311: the Restore button's `disabled` while a restore is in flight is not pinned by any test (the browser test clicks once and the fake answers at once) — a click landing twice would send two restores and the guard at `restoreNow` is the only witness.
- frontend/src/lib/collab/LivePageView.svelte:109: no test answers the mid-edit probe with `failed` — narrowing the banner's gate to `probeState === 'trashed'` (a failed read taking the way back down) survives every test in the file.
- frontend/src/lib/collab/LivePageView.svelte:95: nothing counts the probe's `get` calls mid-edit — with the effect's dependencies unchanged, dropping `probedGone` still probes once per `gone` stop, so "not on every render" is pinned only by the effect's shape.
- frontend/src/lib/shell/restored-toast.ts:13: the `editor_ph_title` placeholder for an untitled page is pinned by no test on either call site (TrashDialog's tests name their pages; the trashed-page test asserts the plain line only) — `after.title` read raw would toast *Restored “”* with empty quotes.
- frontend/src/lib/editor/block-select.svelte.ts:48: `select()` does not close an open menu (offidia's `selectBlocks` calls `closeSlash`, select-blocks.js:73) — Ctrl+A or a Shift+click with the slash or emoji menu open moves the focus to the sink and leaves the menu standing, its keys unreachable.
- frontend/src/lib/editor/Block.svelte `onCopy`: `copyDone` is set without waiting on `copyCode` — a refused copy (both clipboard paths fail) still holds the button at *Copied ✓* for the 1.5 s (offidia reads the label the same way; it follows the press, not the answer).
- frontend/vitest.config.ts: in a fresh worktree the FIRST `--project browser` run of a file fails to import it — Vite optimizes dependencies mid-run and reloads the test (`Vite unexpectedly reloaded a test`); the second run is clean. Vitest itself suggests an `optimizeDeps.include`; the config has none.
- frontend/src/lib/editor/block-actions.ts:195: `planMoveRange` has no "past a shallower block" guard — offidia's `moveChunk` refuses that only in a columns context (`visIndentOf === 0`, edit-block-ops.js:81,84), and Titus's own `canMoveBy`/`moveBy` drop it (no columns), so a run whose row above is shallower moves past it.
- frontend/src/lib/editor/block-menu.ts:86-87: *Move up* / *Move down* over a multi-block selection move `ids[0]` alone (`actionRows` left as it stands; the contract gave `block-actions.ts` no plan for the menu's rows) — the rest of the selection stays put.
- frontend/src/lib/editor/block-select.svelte.ts:58: `select()` closes whatever menu stands via the kit's `closeMenu()`, not only the slash and emoji menus (offidia's `closeSlash`, select-blocks.js:73) — `slash.ts` and `emoji-menu.ts` sit outside the lane's file scope, so no per-menu close hook was added; a gutter block menu left open is closed by a Ctrl+A too.
- frontend/src/lib/editor/PageEditor.svelte:494: the sink's blur rule spares the block command's input by its `menu-filter` class (offidia spares `blockCmd?.input`, select-blocks.js:67) — `menu-filter.ts` sits outside the lane's file scope, so a rename of that class would silently clear a selection while the command is open.
- frontend/src/lib/editor/keys.ts:392: Enter in an "empty" list row has no offidia "no `<br>` before" guard — a row holding only a Shift+Enter break outdents (or turns to `p`) where offidia splits.
- frontend/src/lib/editor/keys.ts:385: Enter in code inserts the newline and indent but never scrolls the scroller when the caret stands near its bottom edge (offidia's `codeInsert` tail, code-highlight.js:154-165).
- frontend/src/lib/editor/keys.ts:277: Ctrl/Cmd+Enter on a toggle keeps the caret at its offset; offidia moves it to the end of the toggle's text (edit-keys.js:70, view-page.js:281).
- frontend/src/lib/editor/keys.ts:61: the global Ctrl/Cmd+Shift+digit turn-into and Ctrl+Shift+9 (turn into subpage) are absent — the comment marks them "a later lane".
- frontend/src/lib/editor/Block.svelte:327: the typing assists fire on `insertText` inputs only; offidia runs them on any input, so a deletion or paste that leaves `- ` with the caret after it converts too (edit-input.js:43,60).
- frontend/src/lib/editor/Block.svelte:389: a click on the toggle marker flips the fold but leaves the caret where it stands; offidia moves it to the end of the toggle's text (view-page.js:277-283).
- frontend/src/lib/editor/Block.svelte:635: a link in text has no hover colour — the underline stays `--faint` where offidia turns it `--fg` (gutter-select.css:21).
- frontend/src/lib/editor/code-lang.ts:31: a picked code language is not remembered as the next code block's default (offidia's `offidia.lastCodeLang` in localStorage, ui-page-menu.js:9).
- frontend/src/lib/editor/caret.ts:44: `setCaret` focuses with `preventScroll` and never scrolls toward the scroller's edges (its own note awaits "the later shell wiring", core-caret.js:44-47).
- frontend/src/lib/editor/format-bar.svelte.ts:80: while the link field stands, `update` returns early and no outside mousedown puts the field down (offidia's closes it, ui-format-toolbar.js:117).
- frontend/src/lib/editor/Title.svelte:103: ↓ from the title asks the caret to sit at the text's end rather than offidia's "last visual line" check, and lands it at offset 0, not at the caret's x (edit-keys.js:109-110, `focusAtX`).
- frontend/src/lib/editor/Title.svelte:131: a pasted newline becomes one space but the whitespace around it stands — offidia collapses each `\s*\n\s*` to a single space (import-html-blocks.js:343-350).
- frontend/messages/en.json:160: the callout placeholder reads *Callout content…*; offidia's reads "Type something…" (view-shell.js:6).
- frontend/src/lib/shell/Shell.svelte:87: the global shortcuts fire mid-IME-composition — offidia commits the composition by blurring the editable first (shortcuts.js:16-21).
- frontend/src/lib/shell/PageTree.svelte:122: a tree move sends `setPlace` and answers with no toast; offidia toasts "Moved under “title”." / "Moved to the top level." (ui-page-menu.js:138-147).
- frontend/src/lib/editor/Gutter.svelte:394: the gutter appears at once on a row's hover; offidia fades it in .14s when it was hidden (motion.css:104).
- frontend/src/lib/editor/rubber.ts:224: the text drag calls `selection.range()` on every move, and `range` focuses the sink each time (offidia passes `keepFocus: true, scroll: false`, select-blocks.js:318) — the caret's block loses the focus mid-drag and the focus row scrolls into view on every move.
- frontend/src/lib/editor/rubber.ts:149: the 5px threshold measures both axes (`Math.hypot`); offidia's literal check (`Math.abs(y - e.clientY)`, :404 — `y` is the pointer's own y, so it stands 0) counts horizontal movement alone; the contract says "moved ≥ 5 px".
- frontend/src/lib/editor/rubber.ts:220: back inside the press row the contract clears the block selection; offidia reselects that row alone (`selectRange(id, id)`, :318), and "the browser's text selection resumes" is kept as the drag picking no more rows for the rest of its flight (`user-select` stays none until the release).
- frontend/src/lib/editor/rubber.ts:245: Escape during a text drag stops the picking and the autoscroll (contract §3); offidia has no Escape rule for the text drag at all — the selection itself is left to the editor's own Escape rule.
- frontend/src/lib/editor/rubber.ts:18: `findScroller` takes the nearest ancestor that scrolls in y, falling back to the document element's viewport box; offidia has one shell-wired `ui.scroller` — a middle overflow container would autoscroll itself where offidia scrolls the page's scroller.
- frontend/src/lib/editor/PageEditor.svelte:644: the gutter hides during a drag by CSS alone (`body.sel-dragging .gutter`); offidia's `hideGutter` also resets the row the gutter stands beside — after the release the gutter reappears on its old row until the next pointermove (`Gutter.svelte` allows only the `+` rule in this lane).
- frontend/src/lib/editor/PageEditor.svelte (`titleOf`): the copy's Markdown names page mentions untitled — the brief reads the titles "if `nav.ops` offers them", but `PageOps` (page-ops.ts:25) offers only `targets()`/`append()`/`createChild()` and no title to read synchronously, so `titleOf` answers null (the live view's cached-tree `titleOf` is not reachable from the editor).
- frontend/src/lib/collab/page-ops.ts:103 `watchPages`: `getQueryCache().subscribe` wakes `cb` for *any* event on the tree query — an observer joining, a staleness flip — not only when the cached answer changed; every wake repaints every chip and refills an open mention menu for nothing. The `watchPages` notice is cheap by design and nothing pins the extra wakes away.
- frontend/src/lib/editor/mention-chip.ts:17 `decorateMentions`: with `pages` undefined (no cached answer) an earlier `missing` class, `title` and `data-icon` stand — the contract's undefined case is "only the class and contenteditable", which never re-reads a page that was known when the chip was last painted.
- frontend/src/lib/editor/mention.ts:182 `pickMention`: the pick re-reads `pages()` at pick time and does nothing when it answers `undefined` (the cache emptied while the menu stood) — the typed `[[query` silently stays. offidia's local doc always knows the page; the synchronous-cache contract has no answer for the evicted mid-menu case.
- frontend/src/lib/editor/paste-markdown.ts:57: a double-backtick code span run (``` ``x`` ```) is greedy across a line’s own fence start — a code span containing three backticks can keep the opener from being read as a fence (offidia’s rule, kept as it stands).
- frontend/src/lib/editor/Block.svelte:407: the whitespace-keeping one-plain-paragraph rule only runs when the clipboard text carries a newline — the guard checks the raw text (offidia’s :359 checks the trimmed form, which would make §3’s keep-whitespace rule unreachable), so a one-line paste that ends in a newline is inserted here instead of by the browser.
- frontend/src/lib/editor/paste-blocks.ts:87: a first pasted block merged mid-text keeps only its text, not its type (offidia :407 as written) — pasting `# Title` into a paragraph’s middle appends `Title` and drops the mark; at the block’s start or in an empty block the type does stand.
- frontend/src/lib/editor/page-block.ts:92 `openPageLink`: a `targets()` that resolves after the editor was destroyed opens its picker for a gone editor all the same — the contract only quiets a *rejecting* answer, and this flow checks `nav.alive()` nowhere (unlike *Move to*, move-to.ts:127).
- frontend/src/lib/editor/page-block.ts:57 `placePageBlock`: the anchor caret `offset: end` is measured from the query as the pick knew it — text appended after `/query` while `createChild` ran keeps the cut intact-check honest but can leave the undo anchor past the stored text; restoration rides on `setCaret`'s clamp.
- frontend/src/lib/editor/PageLinkBlock.svelte:23 `onClick`: the contract's "middle click is left to the browser" holds because the browser fires `auxclick`, not `click`, for the middle button — the `event.button !== 0` guard only catches what does arrive as a `click`.
- frontend/src/lib/editor/paste-html.ts:118: `colorOf` reads only the `style` attribute — Notion's colour class names (`block-color-gray`, `highlight-red_background`), `data-notion-highlight` and the `teal` alias are out of the port, so a Notion export coloured by class pastes uncoloured.
- frontend/src/lib/editor/paste-html.ts:28: math is no Titus block: `<math>`/`<svg>` drop with their subtree and KaTeX/TeX marks read as their plain characters.
- frontend/src/lib/editor/paste-html.ts:328: a `<figure>` of images keeps the pictures and drops its `<figcaption>`; offidia's export boxes (`.callout` divs, `.column-list` columns, `kids` nesting, `code-cap` captions, the callout `.icon`) are out, so such a paste flattens one level and loses the caption.
- frontend/src/lib/editor/paste-html.ts:363: Notion's own to-do marks (`.to-do-children-checked`, `.checkbox-on`, `notion-inline-code-container`) are out — a Notion checklist item whose box is marked by class pastes as a plain bullet.
- frontend/src/lib/editor/format-bar.svelte.ts: offidia hides the bar on any Escape (events.js:67); here it goes only when an Escape path reaches `BlockSelection.select` — an Escape with the focus outside a block leaves a standing bar until the next `selectionchange`.
- frontend/src/lib/editor/PageEditor.svelte onPageClick: a click below the rows when the last block is an empty unindented `p` hidden under a closed toggle does nothing — `nav.focus` finds no editable and no block is appended (offidia's `focusEditable` fails there just the same).
- frontend/src/lib/editor/keys.ts:186 / PageEditor.svelte:318: Ctrl+Shift+digit answers only while the focus stands in a block or the selection's sink; offidia's `globalShortcut` also turns through `shortcutTarget()`, whose `captureCaret` names the last caret block even after the focus left the editable — behaviour.md §2 calls the chord "(global)", Titus ports it as the caret-in-hand rule.
- frontend/scripts/compile-i18n.mjs:19: the strategy is a second literal copy of the one in `vite.config.ts`, kept in step by hand and comment only — a change to one alone quietly splits what is tested from what ships.
- frontend/src/lib/editor/model/html.ts:58: a moved `blocksToHtml` writes an image's or file's `src` into the standalone document as stored — a `blob:` one, or an asset address relative to the server, never resolves in the saved file (moved unchanged from the clipboard, where it is harmless; Markdown drops such lines).
- frontend/src/lib/editor/model/html.ts:36: the moved `blocksToHtml` keeps neither offidia's `[x]` marker for a checked to-do nor the callout's icon in its `<aside>` — moved unchanged per the contract, which pins the clipboard's output.
- frontend/src/lib/collab/LivePageView.svelte:328: the status line prints with the page — §3's print list does not name it, so it stands.
- frontend/src/lib/editor/motion.ts `playRows`: rows slide by their top only — offidia's dx slide (motion.js:302, 314) is out per the contract, so a row that moved sideways alone (an indent change with no vertical shift) jumps; its far-off-screen gates (|dy| over 1.5 viewports, off-screen at both ends, motion.js:304-305) are out too, so a far move slides unseen.
- frontend/src/lib/editor/PageEditor.svelte FLIP effects: a keystroke that wraps text moves the rows in the DOM before the snapshot is taken, so that shift jumps (offidia's `moPageShift` measures before its own change and would slide it) — kept deliberately, so typing never dances the page.
- frontend/src/lib/shell/Shell.svelte `onPointerMove`: offidia's `SP.block` (view-shell.js:123) is not ported — with the new slide, a pointer moving over the toggle right after a collapse peeks the sidebar while it is still sliding out.
- frontend/src/lib/editor/keys-rows.browser.test.ts:1: the composition test mounts the whole Shell with no fetch stub, so its run logs ECONNREFUSED proxy errors.
- frontend/src/lib/collab/LivePageView.svelte faviconHref: no test pins the tab icon the open page sets (an emoji at once, a named icon once drawn, none for an unknown name).
- backend/crates/collab/src/revert_tests.rs:728: the table restore tests do not merge a concurrent cell edit in both update orders or exercise a newly created target cell colliding with a peer's creation.
- backend/crates/search/src/text_tests.rs:69: the table tests do not pin malformed map entries or non-text cells.
- backend/crates/collab/src/copy.rs:165: a text is copied as its string: formatting attributes or embeds on a `Y.Text` (the editor writes none) would be flattened or lost, where `revert_update` replaces such a text whole.
- frontend/src/lib/shell/PageTree.svelte:478: no test pins that the tree does not drag while *Recently edited* stands.
- frontend/src/lib/shell/PageTree.svelte:397: with the Pages section hidden the tree is not mounted, so a right-click on a Favorites or Recent row gets the browser's menu instead of the page menu.
- frontend/src/lib/shell/side-sections.svelte.ts:32: Recent reads at most fifty pages (the server's limit), so its "N more" and *Show All* stop at the fiftieth page.
- frontend/src/lib/shell/side-sections.svelte.ts:245: the section's `⋯` does not stay lit (`aria-expanded`) while its menu is open, as offidia's `sl-menu` does; the head's buttons hide once focus moves into the menu.
- frontend/src/lib/editor/model/html.ts pageToHtml: a table cell's `data-color` has no style rule in the downloaded file, so the colours a table shows are carried but not seen there.
- frontend/src/lib/editor/TableBlock.svelte:63: a peer deleting the row or column under the caret takes the cell and the caret with it; D-031's design moves the caret to the neighbouring cell.
- frontend/src/lib/editor/block-clipboard.ts readBlocks: no paste is refused past 1 MiB (D-031's row); a large table pasted from the JSON stalls the provider (`refused`) — the guard belongs in the paste paths of `Block.svelte` and `PageEditor.svelte`.
- frontend/src/lib/editor/table-cell.ts:99: every mounted cell of a table is verified (its DOM serialised and compared) on each change of that table, a cost that grows with the table; a change could name the cells it touched.
- backend/crates/svc/src/page_copy.rs:56: the subtree is read before the transaction; a page under the original moved, trashed or added meanwhile is copied as it stood at the read (`place_copies` re-checks only the original).
- frontend/src/lib/editor/paste-markdown.ts:134: a pipe table's `:` alignment marks are read and dropped (a table column has no alignment), and a separator with fewer or more cells than the header still makes a table (GFM refuses it).
- frontend/src/lib/editor/paste-markdown.ts:125: `\\|` (an escaped backslash before a pipe) is read as an escaped pipe, so the cell is not split there; a `<br>` inside a code span of a cell still breaks the line.
- frontend/src/lib/editor/paste-html.ts:521: a pasted table's `<caption>` and its `rowspan` are out: the caption's text is dropped, and a cell under a spanning one shifts left a column.
- frontend/src/lib/editor/keys.ts:579: Backspace after a table removes an empty childless paragraph even when it is the page's last block (offidia keeps the last one), so the table becomes the last block; a click below the last block is then the way to a new line.
- frontend/src/lib/shell/PageTree.svelte:219: a *Duplicate* refused for any reason but `copy_too_large` (`not_found`, `page_trashed`: another member trashed the page meanwhile) is only a console trace, as `create`'s failures are: the member clicks and nothing happens.
- backend/crates/svc/src/pages.rs:354: a width of `NaN` cannot arrive over JSON, so the finiteness check has no test.
- backend/crates/collab/src/append.rs:301: cell HTML is written as the client sent it, unsanitised, as every block's `html` already is; the editor's `writeTable` sanitises on its own write, and the reader sanitises before the DOM.
- frontend/src/lib/editor/paste-blocks.ts:29: the size checks see the pasted text or blocks alone, against the limit less a 16 KiB slack; a paste between the two (a few KiB under 1 MiB, plus the joined block's diff, positions and the step's deletions) can still make an update the provider refuses (`refused`), and the page stops saving until reload.
- frontend/src/lib/editor/paste-blocks.ts:40: the trial inserts the whole paste into a throwaway page, and a foreign paste runs it twice (`pasteForeign`'s check, then `pasteBlocksAt`'s own), so a large table (1000 × 60) builds its Yjs structure two or three times before it lands or is refused.
- frontend/src/lib/editor/Title.svelte:138: the title's paste is not bounded (out of lane PX1's scope): a one-line text past 1 MiB pasted into the title makes one update the provider refuses.
- frontend/src/lib/editor/table-cell.ts:138: the corner bar at the row limit records an undo step holding only the column it added and marked deleted again; its Ctrl+Z changes nothing on screen.
- frontend/src/lib/editor/TableBlock.svelte:74: the handles are placed on hover or focus only; a horizontal scroll of a wide table, or a row growing as one types, leaves them standing where the cell was until the pointer moves.
- frontend/src/lib/editor/TableBlock.svelte:174: the row and column handles take no keyboard focus, so their menus have no keyboard way in; only the block menu's *Table options* is reachable without a pointer.
- frontend/src/lib/editor/format-bar.svelte.ts:147: the bar hiding over a cell whose row or column another member deleted under the selection has no test.
- frontend/src/lib/editor/assist.ts:84: `textStep` answering false when the cell's row or column is gone (nothing written, no step) has no test.
- frontend/src/lib/editor/assist.ts:285: `inlineMarkdown`, `replaceTyped` (:369) and `toggleInline` (:460) returning at once when the cell's row or column is gone (no caret placed, no `lastAuto`) have no test.
- frontend/src/lib/editor/table-cell.ts:113: a cell unmounted (its row or column deleted) while the emoji or mention menu listens in it closes the menu; no test.
- frontend/src/lib/editor/LinkCard.svelte:81: the card's *Edit* over a link in a table cell has no test (Ctrl+K in a cell has).
- frontend/src/lib/editor/text-input.ts:36: the emoji and mention menus refilling mid-composition in a table cell have no test (a block's have).
- backlog/offidia-port/behaviour.md:311: the `[[` / `@` and *Pick a page* rows still read **missing** although the inline page chip and its menu stand; their status wants a rewrite (people, dates and *New page* are still missing).
