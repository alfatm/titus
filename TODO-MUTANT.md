# Mutations not yet run

A test's claim that it catches a mutation, written down instead of proved by a run. Lanes add one line per test,
`- <test file> › <test name>: <the mutation it should catch>`; a mutation run, when the owner orders one, works
through this list and removes the lines it proves (or moves a survivor to TODO.md).

- frontend/src/lib/editor/toggle-all.test.ts › opens exactly the closed folds, a toggle heading counted and a plain heading not: `folds` ignoring toggle headings (the closed `h2` carrying `toggle` stays shut); the ids including already-open folds.
- frontend/src/lib/editor/toggle-all.test.ts › closes every fold when all are open, and answers null when the page has no fold: `some` ↔ `every` swapped in `toggleAllPlan` (the mixed page of the test above would collapse all instead of opening the one closed fold).
- frontend/src/lib/editor/keys-chords.browser.test.ts › opens every closed toggle as ONE step and says so in a toast: a `model.set` per fold outside `structural` — each fold becomes its own undo step and one Ctrl+Z closes only the last one.
- frontend/src/lib/editor/keys-chords.browser.test.ts › leaves AltGr typing its character: AltGr arriving as Ctrl+Alt+T flips no fold: the `altGrText` guard dropped from the Ctrl+Alt+T chord.
- frontend/src/lib/shell/Shell.svelte.test.ts › Ctrl+[ goes back and Ctrl+] goes forward in the visit history: the two branches swapped; the key not prevented (the browser's own binding fires on top).
- frontend/src/lib/shell/Shell.svelte.test.ts › Ctrl+Shift+U opens the open page's parent, and a top-level page leaves the key alone: a top-level page navigating to `/p/null`; the key prevented even with no parent known.
- frontend/src/lib/editor/move-to.svelte.test.ts › writes first and removes the source as ONE undo step only after
  the answer, restoring the caret it was given: the *Moved to* toast never shown.
- frontend/src/lib/editor/move-to.svelte.test.ts › copies a block that changed while the call ran: the copy toast,
  and the source stays: the comparison of the sent blocks with the page dropped (the edit is removed with the block).
- frontend/src/lib/editor/move-to.svelte.test.ts › answers nothing when the editor was destroyed before the answer:
  no removal, no step, no toast: the `alive` check dropped.
- frontend/src/lib/editor/move-to.svelte.test.ts › moves one block once: the second *Move to* before the first
  answer writes nothing: the in-flight set dropped (the same blocks land on the target twice).
- frontend/src/lib/editor/move-to.svelte.test.ts › keeps the source and names the failure when the answer says
  failed: `failed` read as success.
- frontend/src/lib/editor/model/page.svelte.test.ts › brings every field `dataOf` copies back from `blockData`
  equal: any of `dataOf`'s three copy loops (the booleans, the strings, the numbers) removed.
- frontend/src/lib/editor/block-command.ts: the `ops === null` check or the *Move to* row dropped from Ctrl+/'s
  *Actions* (only the block menu is tested).
- frontend/src/lib/editor/model/page.ts `blockData`: `Math.max(0, …)` removed, or the depth base taken from a
  later block instead of the first.
- frontend/src/lib/editor/move-to.ts `openMoveTo`: no toast when `targets()` rejects; a missing row element.
- frontend/src/lib/shell/breadcrumbs.test.ts › answers the ancestors root first, then the page itself: the ancestor ids are not reversed (the trail reads deepest-first) or the open page is left out of its own trail.
- frontend/src/lib/shell/breadcrumbs.test.ts › answers a top-level page with the page alone: a top-level page grows an ancestor crumb it has no parent for.
- frontend/src/lib/shell/breadcrumbs.test.ts › answers an unknown id with nothing: an id the tree does not hold answers a one-crumb trail of its own, drawn for a page not in the tree.
- frontend/src/lib/shell/breadcrumbs.test.ts › keeps four crumbs whole: the fold fires at four, hiding the last crumb behind the `…` with nothing to justify it.
- frontend/src/lib/shell/breadcrumbs.test.ts › folds a six-crumb trail to the first, the middle three and the last two: the split counts from the wrong end, or the hidden run is off by one.
- frontend/src/lib/shell/Breadcrumbs.svelte.test.ts › links the ancestors and keeps the open page as the live current crumb: the ancestors drawn deepest-first, the open page left a link without `aria-current="page"`, or its crumb showing the tree's stale title (or an empty one) instead of the live `openTitle.title` with the *Untitled* placeholder.
- frontend/src/lib/shell/Breadcrumbs.svelte.test.ts › folds a six-deep trail behind a `…` whose menu goes to the hidden pages: the fold counting from the wrong end, the menu listing the wrong pages or in the wrong order, or a picked row never calling `goto` with its page's address.
- frontend/src/lib/shell/Breadcrumbs.svelte.test.ts › renders nothing while no page is open: the nav rendered empty, a labelled box in the topbar for a page that is not open.
- frontend/src/lib/editor/slash.svelte.test.ts › *Move to* joins *Actions* after *Delete* only when the editor can move blocks, and the query finds it by its words: the row offered with no way to move (the `moves` check in `actionSection` dropped, or a caller passing `moves` true always); the words missing (`ACTION_WORDS.moveto` left off the row, `'movet'` finding nothing).
- frontend/src/lib/editor/slash.browser.test.ts › /moveto Enter cuts the query and opens the picker over the block; picking *Target* moves the block in a step of its own: one Ctrl+Z brings it back, a second the query: `/moveto` sent along (the cut left out of the branch, the blocks stored with the query in them); the cut and the move in one step (the move's `runPlan` inside the cut's `structural` — one Ctrl+Z would bring `/moveto` back with the block).
- frontend/src/lib/editor/slash.browser.test.ts › /moveto Enter, Escape closes the picker without a pick: the block stands as the cut left it, nothing written: a move without a pick (the picker's close, or the Escape, running `moveBlocks` without a target).
- frontend/src/lib/search/pickers.test.ts › folds the words as the search’s fold folds them: `İ` stands, `ёлка` arrives as `елка`: pickers kept its private whole-string `toLowerCase()` fold (the `İ` comes back as an `i` with a combining dot, a word no folded title holds).
- frontend/src/lib/editor/move-to.svelte.test.ts › covers the subtree: a move of a block holds its child — the child’s own *Move to* before the answer writes nothing: the in-flight set added only the named ids (the move of `b` sends `c` with it, and the concurrent move of `c` runs too — `c` lands on the target twice).
- frontend/src/lib/editor/keys-chords.browser.test.ts › answers from anywhere on the page: with the focus on the title, it opens two closed toggles as ONE step: `PageEditor.svelte`'s window listener does not answer the Ctrl+Alt+T chord (with the caret in the title the chord does nothing).

- frontend/src/lib/editor/turn-page.svelte.test.ts › folds a text block’s HTML to plain words and takes only a code block’s first line: the HTML kept in the title; a code block's whole text taken.
- frontend/src/lib/editor/turn-page.svelte.test.ts › writes the nested blocks one level shallower with the title to the new child page, then turns the block and drops the children as ONE step: the depths not lowered; two steps; the children kept.
- frontend/src/lib/editor/turn-page.svelte.test.ts › changes nothing when the page cannot be made or the write fails, and calls nothing further: the block turned after a failure.
- frontend/src/lib/editor/turn-page.svelte.test.ts › offers nothing and says only blocks with text turn, for a block that shows none: a page made from an empty kind.
- frontend/src/lib/editor/turn-page.svelte.test.ts › the block menu row stands right after Move to and the Ctrl+/ Turn into ends with Page, only when the editor can make pages: the row placed wrong or offered with no way to make a page.
- frontend/src/lib/collab/page-ops.svelte.test.ts › createChild: a new page under the open one, after its last child; a refused create answers null: the page made at the top level or first among its siblings.
- frontend/src/lib/editor/turn-page.svelte.test.ts › keeps the block and its children when a nested block changed while the calls ran: the copy toast, nothing turned: the comparison of the sent blocks with the page dropped (the children are removed under the turn).
- frontend/src/lib/editor/turn-page.svelte.test.ts › answers nothing when the editor was destroyed before the answer: no turn, no step, no toast: the `alive` check dropped.
- frontend/src/lib/editor/turn-page.svelte.test.ts › turns one block once: the second *Turn into page* before the first answer creates nothing: the claim dropped (a second sub-page of the same blocks).
- frontend/src/lib/editor/turn-page.svelte.test.ts › a *Move to* of a block while its *Turn into page* runs writes nothing of its own: the two flows each keep their own set (the move appends the same blocks again).
- frontend/src/lib/editor/model/block-data.test.ts › stands for equal arrays, fields and all: only the first block compared (an `every` turned `some`).
- frontend/src/lib/editor/model/block-data.test.ts › falls for a changed html: the `html` left out of the comparison.
- frontend/src/lib/editor/model/block-data.test.ts › falls for one changed field, a to-do’s `checked`: a field of `DATA_FIELDS` left out of the comparison.
- frontend/src/lib/editor/model/block-data.test.ts › falls for a different length — a child added or gone: the length check dropped.
- frontend/src/lib/shell/page-tree.test.ts › siblingPlace up takes the place the previous sibling stood in: `afterId` names the sibling itself instead of the one before it — *Move up* lands the page where it stood or one past it.
- frontend/src/lib/shell/page-tree.test.ts › siblingPlace down lands after the next sibling: the `+1` branch names the page itself, or the sibling after the neighbour — a step down jumps two places.
- frontend/src/lib/shell/page-tree.test.ts › siblingPlace answers null for the first going up, the last going down, and an unknown page: the edge guards dropped — an out-of-range index invents an `afterId` (or throws) where the menu row should stand disabled.
- frontend/src/lib/shell/page-tree.test.ts › siblingPlace keeps a nested page under its own parent: `parentId` taken from a sibling rather than the page — the move pulls the page under another parent.
- frontend/src/lib/shell/page-tree.test.ts › moveTargets leaves out the page and every descendant, and keeps the rest in the order given: only the page itself left out — the picker offers a move under its own child.
- frontend/src/lib/shell/page-tree.test.ts › moveTargets answers every other page for a leaf: the subtree of a childless page taken for empty — the page stands in its own picker.
- frontend/src/lib/shell/page-tree-drag.browser.test.ts › the row menu stands in offidia's order, disabled at the end of the row it cannot leave: the disabled flag inverted; the three new rows dropped or out of order; `siblingPlace` answering a place at the end of the row so nothing disables.
- frontend/src/lib/shell/page-tree-drag.browser.test.ts › the menu's Move down sends one setPlace after the next sibling, with no parent_id key: `sendPlace` writing `parent_id` as a null-valued key; `siblingPlace` down naming the page's own id as `after_id`.
- frontend/src/lib/shell/page-tree-drag.browser.test.ts › *Move to…* offers no page of the moved subtree, and Enter sends the picked one as parent: `moveTargets` leaving a descendant or the page itself in the picker; Enter sending the menu's row id rather than the moved page's.
- frontend/src/lib/shell/page-tree-drag.browser.test.ts › *Move to…* on a nested page starts at *Top level* and lands the page as the picked page's last child: *Top level* shown for a page already at the top (or never); the pick sending no `after_id` where the picked page has children — the page lands first, not last.
