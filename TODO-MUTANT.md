# Mutations not yet run

A test's claim that it catches a mutation, written down instead of proved by a run. Lanes add one line per test,
`- <test file> › <test name>: <the mutation it should catch>`; a mutation run, when the owner orders one, works
through this list and removes the lines it proves (or moves a survivor to TODO.md).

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

