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
- frontend/src/lib/history/history.svelte.test.ts › says when naming and restoring are off: `writeBlocked` answering null for `gone` (the trash not blocked); a live status blocked that should not be.
- frontend/src/lib/history/HistoryPanel.browser.test.ts › names the chosen version on Enter and updates its row: the row sought by the answer's grown `seq` instead of its `first_seq` (it never updates); the field left open after a save.
- frontend/src/lib/history/HistoryPanel.browser.test.ts › clears a name, and calls nothing for nothing: the clear sending `name: ''` instead of no `name` key; a call for nothing (an unchanged or blank name saving).
- frontend/src/lib/history/HistoryPanel.browser.test.ts › closes the name field on Escape, and on a selection, never the panel: Escape not held in the field closing the panel with it.
- frontend/src/lib/history/HistoryPanel.browser.test.ts › carries a refusal: a long name keeps the field, the trash closes writes: `page_trashed` handled as a plain failure (the panel keeps offering writes, no note, no disabled buttons).
- frontend/src/lib/history/HistoryPanel.browser.test.ts › asks before a restore, and only the answer restores: a restore with no confirmation; the newest row offered a restore button.
- frontend/src/lib/history/HistoryPanel.browser.test.ts › leaves the panel as it was on a no-op and on a failure: `changed: false` playing the restored toast and closing the panel; a failure leaving the button disabled.
- frontend/src/lib/history/HistoryPanel.browser.test.ts › says why naming and restoring are off: `blocked` ignored (write buttons enabled, Ctrl+Alt+S opening the field instead of toasting the reason).
- frontend/src/lib/history/HistoryPanel.browser.test.ts › opens on the newest name field when asked: `nameOnOpen` not honored after the first load; Ctrl+Alt+S ignored inside the panel.
- frontend/src/lib/history/PageHistory.browser.test.ts › offers two rows whose first action opens the panel on the live title: the ⋯ losing the *Version history* row or the two trading places.
- frontend/src/lib/history/PageHistory.browser.test.ts › offers a naming row, and Ctrl+Alt+S opens the panel on the newest name field: the request not passed to the panel (`nameRequested` never reaching `nameOnOpen`).
- frontend/src/lib/history/PageHistory.browser.test.ts › names nothing while the page sits in the trash: `writeBlocked` not wired (the row enabled, Ctrl+Alt+S opening the panel, no blocked note).
- frontend/src/lib/history/HistoryPanel.browser.test.ts › gives the list the focus a saved name leaves, and leaves the page edit alone: `editing = false` instead of `closeNameField()` (focus falls to `<body>` under the panel, and the next chord rides the live page).
- frontend/src/lib/history/HistoryPanel.browser.test.ts › keeps Ctrl+Alt+S silent while the confirmation stands: the `confirming` early return dropped (the field opens under the dialog).
- frontend/src/lib/history/HistoryPanel.browser.test.ts › toasts the cleared name when the answer holds none: `answer.name ?? name` (the toast reads *Named "Draft"* for a name the server cleared).
- frontend/src/lib/editor/PageEditor.readonly.browser.test.ts › the live editor leaves a keystroke inside a dialog alone and answers one outside it: the open-modal check dropped (Ctrl+Z on `<body>` under an open panel undoes the page behind it).
- frontend/src/lib/history/HistoryPanel.svelte `saveName`: `if (saving) return;` dropped (a held Enter sends two `setName`).
- frontend/src/lib/history/HistoryPanel.svelte: `if (restoring) return;` dropped, and `|| saving` / `|| restoring` dropped from the guards and `disabled` (double calls; buttons live while a call runs).
- frontend/src/lib/history/HistoryPanel.svelte: `restore(chosen)` / `seq: chosen.seq` instead of `pending`/`target` (no test moves the selection during the call).
- frontend/src/lib/history/HistoryPanel.svelte: the Dialog's escape-key `onOpenChange` branch removed (only Escape inside the field is tested).
- frontend/src/lib/history/PageHistory.svelte: the second ⋯ row's `action` replaced by `open = true`; `nameRequested = false` dropped from `onClose` (the naming request rides the next opening).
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
- frontend/src/lib/editor/model/diff.test.ts › marks the later page against the earlier one, with the removed blocks slotted where they stood: removed blocks appended at the end of the merged list.
- frontend/src/lib/editor/model/diff.test.ts › marks the later page against the earlier one, with the removed blocks slotted where they stood: `chg` taken from one side instead of comparing both.
- frontend/src/lib/editor/model/diff.test.ts › marks the later page against the earlier one, with the removed blocks slotted where they stood: the arguments read the other way round (`diffBlocks(before, after)` — `x` would be `del`).
- frontend/src/lib/editor/model/diff.test.ts › marks a move nothing, and the signature reads only the content: `pos` or `open` kept in `blockSig`'s content.
- frontend/src/lib/editor/model/diff.test.ts › marks every block add against an empty base: an empty `before` taken as "nothing to compare" (no marks).
- frontend/src/lib/history/history.svelte.test.ts › gives the edit a version is compared with: `seq - 1` instead of `first_seq - 1`; 0 sent for the first version.
- frontend/src/lib/history/compare.svelte.test.ts › marks the version against the base, with each removed block written back where it stood: the removed block placed at the end; the marks read against the wrong side.
- frontend/src/lib/history/compare.svelte.test.ts › reads the first version, an equal base, an icon-only change, and a removal at the very top: the first version unmarked; the icon ignored in the title diff; the top anchor missing (a removal before every block anchored at the end).
- frontend/src/lib/editor/PageEditor.readonly.browser.test.ts › carries the history's marks: a bar and a tooltip per marked block, the title's against the version before: the mark read from the wrong id; the title's tooltip missing the icon.
- frontend/src/lib/history/VersionView.browser.test.ts › shows what the version changed against its base: two reads, the legend and the marks — and off switches them off: the base not read; a rebuild fetching again; marks left after switching off.
- frontend/src/lib/history/VersionView.browser.test.ts › reads the first version alone and an equal base unmarked, and aborts both reads on leaving: the first version unmarked; a read left running (the shared signal not aborted).
- frontend/src/lib/history/VersionView.browser.test.ts › draws the version unmarked when the base fails, and Try again reads both again: a failed base drawn as the first version (every block painted as added).
- frontend/src/lib/history/VersionView.browser.test.ts › keeps a coloured block readable under the mark in both themes: an opaque ground covering the block's colour; a mark that changes the text colour; offidia's 0.7 fade.
- frontend/src/lib/history/HistoryPanel.browser.test.ts › reads each chosen version with the edit before its version: the base taken from the wrong neighbour (the newer row).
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
- frontend/src/lib/editor/assist.browser.test.ts › a **bold** turns into a <b> with the caret outside it: the next x joins the tail, not the b: the caret left inside the `<b>` (the next typed character is swallowed by it); the DOM-only U+200B reaching the model or still standing in the DOM after the next keystroke.
- frontend/src/lib/editor/assist.browser.test.ts › Ctrl+Z leaves the typed a **bold** with the caret at its end; another takes the typing: the conversion folded into the typing run (the first Ctrl+Z takes the characters back); the step anchored elsewhere than the caret as the closing mark arrived.
- frontend/src/lib/editor/assist.browser.test.ts › turns a typed "`c`" into <code>c</code>: the code rule dropped; the element with the wrong tag or text; the backticks left standing.
- frontend/src/lib/editor/assist.browser.test.ts › turns a typed "~~s~~" into <s>s</s>: the strike rule dropped; the element with the wrong tag or text; the tildes left standing.
- frontend/src/lib/editor/assist.browser.test.ts › turns a typed "*it*" into <i>it</i>: the italic rule dropped; the element with the wrong tag or text; the asterisks left standing.
- frontend/src/lib/editor/assist.browser.test.ts › converts nothing for **, x* *, a**, inside an inline code, or in a code block: the `i` rule's `[^*\s]` or no-`*`-before-the-opening guards dropped; the code gates dropped (an inline `<code>`'s or a code block's text would convert).
- frontend/src/lib/editor/assist.browser.test.ts › **b** typed before a tail turns into <b>b</b>tail, and the next character lands between them: the caret placement after the element dropped (the `x` lands before the `b`, or inside the `<b>`).
- frontend/src/lib/editor/model/diff.test.ts › joins a short kept run between two changes and keeps each deletion before its insertion: short kept runs not joined (the second case would come back as letter pieces); an insertion put before its deletion.
- frontend/src/lib/editor/model/diff.test.ts › diffs code points, never UTF-16 halves: a diff over UTF-16 units (half a surrogate pair cut from its mate).
- frontend/src/lib/editor/model/diff.test.ts › round-trips equal, empty and 2,000 fixed-seed pairs of texts: a backtrack off by one (a character lost or doubled).
- frontend/src/lib/editor/model/diff.test.ts › gives up past MAX_EDITS and trims the common head and tail: no cap (the first case would run unbounded); the head and tail not trimmed.
- frontend/src/lib/editor/text-marks.svelte.test.ts › wraps the inserted characters and puts the deleted ones back inside the formatting that holds them: offsets counted in HTML (`&amp;` as five); a `<br>` not counted; a deletion at the end lost; an `ins` wrapped across a tag (an element cut in half).
- frontend/src/lib/editor/text-marks.svelte.test.ts › puts a run deleted from an emptied block back as text, never parsed as HTML: the deleted text parsed as HTML (a `<b>` element where the text belongs).
- frontend/src/lib/editor/text-marks.svelte.test.ts › reads a rich block as text, a code block as its text, and nothing for the other kinds: code read from `html`; a `<br>` not read as `\n`; a non-text kind given text.
- frontend/src/lib/history/compare.svelte.test.ts › keeps the base text of each changed block for the character marks: the entry missing (no characters marked); an entry for an unchanged text.
- frontend/src/lib/editor/PageEditor.readonly.browser.test.ts › marks the characters a version changed inside the block and the title, and only when read-only: marks drawn into a live editable (they would be typed into the page on the next input).
- frontend/src/lib/history/VersionView.browser.test.ts › marks the changed characters with an underline and a line through, readable in both themes, and off switches them off: a mark carried by colour alone; a mark that changes the text colour or hides what is under it; marks left when switched off.
- frontend/src/lib/editor/slash.browser.test.ts › with no `ops`, `/moveto` says *No results*: the menu offers no *Move to* row: `moves` hard-coded true at a caller — the row stands in an editor that reaches no other page.
- frontend/src/lib/editor/slash.browser.test.ts › with a move of the block in flight, `/moveto` says *No results* and the text stands: `updateSlash` not consulting `canMove` — the row refills while a move of the block runs.
- frontend/src/lib/editor/slash.browser.test.ts › a move claimed after the row was offered: the pick cuts nothing, opens no picker, records no step: the cut kept before the busy check — the block stands cut, with no picker and no word said.
- frontend/src/lib/editor/model/markdown.svelte.test.ts › exports a page holding every block type, exactly: the pad counted from a later block instead of the shallowest; two list items parted by a blank line; the non-exportable `blob:` image or `data:` file still emitting a line; the unknown sub-page named by its raw id; the checked and unchecked to-do boxes traded; the iconless callout's default gone; the code fence without its language; the empty page losing its placeholder title.
- frontend/src/lib/editor/model/markdown.svelte.test.ts › turns inline HTML by offidia's rules: the text escaping dropped (`2*3` reaching the file raw); the code's text escaped too; `u` kept as a tag; the hard break without its two spaces; the link written the other way round.
- frontend/src/lib/editor/model/markdown.svelte.test.ts › guards a paragraph whose text starts as Markdown structure: `mdLineEsc` dropped for `p` — the line reading as a heading in the exported file.
- frontend/src/lib/editor/model/markdown.svelte.test.ts › cleans the download name: a forbidden character or a control one left standing; the trim or the 100-character cap dropped; an empty name not falling to the placeholder.
- frontend/src/lib/shell/page-menu.svelte.test.ts › concatenates two offers by rank and takes each back alone: the rank ignored (offers kept in offer order); a release clearing every offer or the whole menu; a stale release clearing what a later offer still holds.
- frontend/src/lib/shell/page-menu.svelte.test.ts › keeps equal ranks in the order the offers stood: a tie broken by anything but the order the offers stood in.
