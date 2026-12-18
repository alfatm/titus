# Holes found and not yet fixed

One line per hole a lane, a critic or the lead found and left: `- <file:line>: <the hole>`. Fixed holes are
removed in the commit that fixes them.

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
- frontend/src/lib/editor/Block.svelte:348: the callout icon's step records `{ caret: { id, offset: 0 } }` whatever
  the caret was doing elsewhere (the brief's exact call), while the block's own `structural` helper records no caret
  when it sits outside the block — an icon pick while the caret is in another block drags it into this callout on
  the undo. (The same rule as the history's caret restore, so a visible follow-up question, not a silent fix.)
- frontend/src/lib/ui/emoji.ts:32: `searchEmoji` matches each term with `words.includes(term)` — offidia's own rule
  (emoji.js:289), so a term that is only *part* of a word hits: `ear` finds *heart eyes*. Word-boundary matching is
  the as-is port's cost; the tests pin the offidia behaviour.
