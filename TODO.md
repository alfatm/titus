# H11d — holes found, not fixed (all inside the contract's letters)

- frontend/src/lib/history/HistoryPanel.svelte:138: with writes blocked *and* no versions loaded, Ctrl+Alt+S toasts *Nothing to name yet: the page has no edits.* instead of the block reason — `nameNewest` checks the empty list before `startNaming` checks `stop`, the order the brief prescribes.
- frontend/src/lib/history/HistoryPanel.svelte:231: `preventDefault` alone holds the panel shut on Escape in Chromium — a run without `stopPropagation` stayed green, so that line is redundancy. Both stay because the contract names both; a later lane may drop one.
- frontend/src/lib/history/HistoryPanel.svelte:168: the contract's catch "the row matched by `seq`" is only half findable — matching on the loaded row's own `seq` is indistinguishable from `first_seq` (the row still carries it); only the match on the answer's grown `seq` fails a test, and that one is caught.
