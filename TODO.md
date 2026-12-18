# Holes found and not yet fixed

One line per hole a lane, a critic or the lead found and left: `- <file:line>: <the hole>`. Fixed holes are
removed in the commit that fixes them.

- frontend/src/lib/search/SearchDialog.browser.test.ts: under load the whole file has failed twice (every test), and
  passed whole on the next run. Not reproduced in 21 runs under load (load 14 to 23). Suspects, unproven: `afterEach`
  unmounts without awaiting (`void unmount(app)`), and `open()` waits on `expect.poll`'s default timeout (about 1s).
- frontend/src/lib/search/pickers.ts, in-page.ts: two `fold` functions (lower case, `ё` as `е`) with different rules
  for a code point whose lower case is longer; one shared fold would keep search and pickers in step.
- frontend/src/lib/editor/keys.ts:156: Ctrl+Alt+T answers only while the caret is in a block's editable (`blockKeydown`); offidia's is a global key, so with the caret in the title, a dialog or nowhere, the chord does nothing (noted on the backlog row).
- frontend/src/lib/editor/move-to.ts: the in-flight set names whole blocks, so a move of a block and a concurrent
  move of one of its children both run and the child lands on the target twice; the set should cover subtrees.
- frontend/src/lib/editor/turn-page.ts:57: a peer removing the block during the two calls still ends with the step a no-op and the toast *Turned the block into a page.*; the undo history gains a step that changes nothing. *Move to* shares the shape; a lane with live awareness of the other page can check liveness before the step.
