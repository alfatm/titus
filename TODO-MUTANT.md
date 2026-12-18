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
- frontend/src/lib/shell/trash.test.ts › an empty query answers every row, in the order given: the empty-query branch dropped (nothing shows until a word is typed); the answer reordered.
- frontend/src/lib/shell/trash.test.ts › a query matches its words in any title, whatever the case: the `toLowerCase` fold dropped (`MEET` finds nothing); the needle not trimmed; matching on equality instead of holding.
- frontend/src/lib/shell/trash.test.ts › an untitled page matches as the untitled word: the empty title folded to `''` — no word any query can hold, the page hiding from the very word its row shows.
- frontend/src/lib/shell/trash.test.ts › a standing parent answers its title: a standing parent answered through `inTrash`; an empty parent title answering `''` — a second line naming no place.
- frontend/src/lib/shell/trash.test.ts › a parent in the trash answers inTrash of its title: the trashed parent answered its bare title (the reader is told it stands); the untitled trashed parent answered `''` inside the words.
- frontend/src/lib/shell/trash.test.ts › a page with no parent answers the top level: the missing parent falling through to a title or an in-the-trash line.
- frontend/src/lib/shell/trash.test.ts › a parent in neither answer answers the top level: the unknown parent id answered as the raw id, or as in-the-trash for a page the trash does not hold.
- frontend/src/lib/shell/TrashDialog.browser.test.ts › lists the trashed pages newest first, each with who and when: the rows oldest first or sorted by title; the meta line losing the who or the when; `enabled` inverted, the list never asked.
- frontend/src/lib/shell/TrashDialog.browser.test.ts › typing filters the rows to the titles that hold the words: the filter case-sensitive; the rows drawn from the unfiltered answer, typing changing nothing.
- frontend/src/lib/shell/TrashDialog.browser.test.ts › restoring sends that page’s id and toasts the restored line: another row's id sent; no toast; the trash never refetched after a restore (the row stays as if nothing happened).
- frontend/src/lib/shell/TrashDialog.browser.test.ts › a page whose old place is gone comes back at the top level, and the toast says so: the plain restored toast for a page the server lifted — the member believes it stands under its old parent.
- frontend/src/lib/shell/TrashDialog.browser.test.ts › an empty trash says so: the empty bin shown as *No pages match* (the member hunts for words over nothing); the empty line never shown.
