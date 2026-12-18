# H11d — the mutation each delivered test catches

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
