# TODO

Holes found in lane K1 and left unfixed (the contract's file list is closed):

- frontend/src/lib/editor/keys.ts:98: `isToggle` duplicates `toggle-all.ts`'s `folds` test — the contract moved only `reveal.ts`'s copy, so the same rule now stands in two files.
- frontend/src/lib/editor/keys.ts:156: Ctrl+Alt+T answers only while the caret is in a block's editable (`blockKeydown`); offidia's is a global key, so with the caret in the title, a dialog or nowhere, the chord does nothing (noted on the backlog row).
- /tmp/…/brief-k1.md:90: the brief said `goto` is already mocked in `Shell.svelte.test.ts` — it was not; the test file is on the closed list, so a `vi.mock('$app/navigation')` was added there rather than stopping.
