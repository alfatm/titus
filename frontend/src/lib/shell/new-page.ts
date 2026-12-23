/**
 * The hand-off that lets Ctrl+Alt+N make a page without owning a tree: `PageTree` registers its head's `+` (the new
 * top-level page after the last one, opened), and the shell's key calls `newPageFromKeys`. Where no tree stands — the
 * Pages section hidden from the sidebar — it answers false and the key is not taken. Module state: one tree stands in
 * the sidebar at a time.
 */

/** The tree's new-page maker, or null while no tree is mounted. */
let maker: (() => void) | null = null;

/** Stand `make` in as the new-page maker until the returned function is called — and then only while it is still
 * the standing one, so an unmount racing a remount cannot take the new tree's registration with it. */
export function registerNewPage(make: () => void): () => void {
	maker = make;
	return () => {
		if (maker === make) maker = null;
	};
}

/** Start the tree's new page; false when no tree is registered. */
export function newPageFromKeys(): boolean {
	if (maker === null) return false;
	maker();
	return true;
}
