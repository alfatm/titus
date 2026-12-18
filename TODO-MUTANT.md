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
