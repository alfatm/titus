# Holes found and not yet fixed

One line per hole a lane, a critic or the lead found and left: `- <file:line>: <the hole>`. Fixed holes are
removed in the commit that fixes them.

- frontend/src/lib/search/SearchDialog.browser.test.ts: under load the whole file has failed twice (every test), and
  passed whole on the next run; under investigation.
- frontend/src/lib/search/pickers.ts, in-page.ts: two `fold` functions (lower case, `ё` as `е`) with different rules
  for a code point whose lower case is longer; one shared fold would keep search and pickers in step.
- frontend/src/lib/editor/move-to.ts: the in-flight set names whole blocks, so a move of a block and a concurrent
  move of one of its children both run and the child lands on the target twice; the set should cover subtrees.
