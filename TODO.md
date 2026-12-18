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
