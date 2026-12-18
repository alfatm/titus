# Holes found and not yet fixed

One line per hole a lane, a critic or the lead found and left: `- <file:line>: <the hole>`. Fixed holes are
removed in the commit that fixes them.

- frontend/src/lib/search/SearchDialog.browser.test.ts: under load the whole file has failed twice (every test), and
  passed whole on the next run. Not reproduced in 21 runs under load (load 14 to 23). Suspects, unproven: `afterEach`
  unmounts without awaiting (`void unmount(app)`), and `open()` waits on `expect.poll`'s default timeout (about 1s).
- frontend/src/lib/editor/slash.ts:319: a *Move to* pick on a block whose move is already in flight cuts the `/query`
  as its own step first, then `openMoveTo` answers nothing — the block stands cut, with no picker and no word said.
- frontend/src/lib/editor/slash.ts:153, 201: the callers' `moves` wiring (`nav.ops !== null`) is pinned by no test —
  the svelte tests call `slashEntries` directly and the browser tests mount with ops; hard-coding `moves` true at a
  caller passes every test (false is caught by the browser move test).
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
- frontend/src/lib/history/HistoryPanel.browser.test.ts:250: the read-only preview's title now marks the characters it changed (D-0HU), so its `textContent` assertions read the base's deleted character too — `'V4'` comes back `'V34'` (the same at :259 and :265). The file is outside the lane's closed file list; left as found, the assertions stale under the decided behaviour.
