# Decisions

The register of decisions in force: what was settled, why, and what it costs. One file per topic under
[`decisions/`](decisions/); each entry keeps its number `D-NNN`.

- An entry states the decision as it stands today; a change edits it in place, and history lives in git.
- Add one when you settle something a later reader would otherwise re-decide. Take the next free number.
- An entry is short and does not describe the mechanism: the code holds that.
- The label that opens a Decision says whose it is: `Owner decision`, `Derived (<principle of PRODUCT.md>)`, or none
  for an engineering choice that may be proposed against freely.

```markdown
## D-NNN. Title (YYYY-MM-DD)

**Problem:** what was being solved.

**Decision:** its label, then the decision as it stands.

**Why:** the reasons and the trade-off: what it costs.

**Rejected:** the alternatives considered and why they lost.
```

## Topics

| File | Covers |
|---|---|
| [decisions/product.md](decisions/product.md) | scope, members and the maintainer, the members list, sign-in and sessions, languages, page tree order and the trash, duplicating a page, page templates, the page title and its icon, who edited a page last, the page the app opens at, the sidebar's sections and the editing mode, search, a page's tags, uploaded files, comments, the Inbox, reminders set on a date and told on time, to-dos in the index, the list of tasks, its page and its tick, a page in the trash, export, import, and the pages members bookmark |
| [decisions/databases.md](decisions/databases.md) | databases: where a row's values live, what each wave holds, whose a filter is, how two databases are related, where the views of a database shown in another page live, how a row is numbered, files in a row, formulas and rollups, row templates, what a gallery's card shows, what a chart counts and how, how a view groups its rows |
| [decisions/editing.md](decisions/editing.md) | the editor, block order, co-editing, history, its versions, restoring one and the history panel, moving blocks between pages, simple tables, links, what links where and backlinks, live blocks (table of contents, breadcrumb), equations, Mermaid diagrams, columns, dates in text, video, audio and PDF blocks, bookmarks and embeds, a page's look, its cover and its lock, and where edits are kept |
