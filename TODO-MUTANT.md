# Mutations not yet run

A test's claim that it catches a mutation, written down instead of proved by a run. Lanes add one line per test,
`- <test file> › <test name>: <the mutation it should catch>`; a mutation run, when the owner orders one, works
through this list and removes the lines it proves (or moves a survivor to TODO.md).

- frontend/src/lib/shell/breadcrumbs.test.ts › answers the ancestors root first, then the page itself: the ancestor ids are not reversed (the trail reads deepest-first) or the open page is left out of its own trail.
- frontend/src/lib/shell/breadcrumbs.test.ts › answers a top-level page with the page alone: a top-level page grows an ancestor crumb it has no parent for.
- frontend/src/lib/shell/breadcrumbs.test.ts › answers an unknown id with nothing: an id the tree does not hold answers a one-crumb trail of its own, drawn for a page not in the tree.
- frontend/src/lib/shell/breadcrumbs.test.ts › keeps four crumbs whole: the fold fires at four, hiding the last crumb behind the `…` with nothing to justify it.
- frontend/src/lib/shell/breadcrumbs.test.ts › folds a six-crumb trail to the first, the middle three and the last two: the split counts from the wrong end, or the hidden run is off by one.
- frontend/src/lib/shell/Breadcrumbs.svelte.test.ts › links the ancestors and keeps the open page as the live current crumb: the ancestors drawn deepest-first, the open page left a link without `aria-current="page"`, or its crumb showing the tree's stale title (or an empty one) instead of the live `openTitle.title` with the *Untitled* placeholder.
- frontend/src/lib/shell/Breadcrumbs.svelte.test.ts › folds a six-deep trail behind a `…` whose menu goes to the hidden pages: the fold counting from the wrong end, the menu listing the wrong pages or in the wrong order, or a picked row never calling `goto` with its page's address.
- frontend/src/lib/shell/Breadcrumbs.svelte.test.ts › renders nothing while no page is open: the nav rendered empty, a labelled box in the topbar for a page that is not open.

