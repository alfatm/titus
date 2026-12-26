// The pages of this tab whose own change to what a gallery's card previews (the cover, the blocks) the server has just
// stored (D-062): a view showing such a page as a card asks its preview again at once, rather than at the next reading
// of its rows. Tab-wide, since a row's page in the side panel or in its own place and the view that shows it as a card
// stand in one tab; another member's change reaches the view as before, with its rows.

type Listener = (page: string) => void;

const listeners = new Set<Listener>();

/** Tell every listener that page `page`'s own change is stored. */
export function pageStored(page: string): void {
	for (const listener of [...listeners]) listener(page);
}

/** Call `cb` with each page whose own change is stored from now on. Answers the unsubscribe. */
export function onPageStored(cb: Listener): () => void {
	listeners.add(cb);
	return () => {
		listeners.delete(cb);
	};
}
