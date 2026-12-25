/**
 * The open page's ⋯ menu in the topbar: each part of the page offers a builder of its entries while it is
 * mounted, at a rank that fixes its place in the menu, and the shell shows ⋯ while an offer stands. The
 * entries are built at each click, so they read the page as it is then.
 */
import type { MenuEntry } from '#lib/ui/menu';
import { fillMenu, menuState, openMenu } from '#lib/ui/menu-state.svelte';

/** One standing offer: its builder and its rank in the menu (lower first). */
interface Offer {
	entries: () => MenuEntry[];
	rank: number;
}

class PageMenu {
	/** The standing offers, in the order they were made; replaced whole on each change, never mutated. */
	private offers: Offer[] = $state.raw([]);

	/** What the topbar reads: null while no page offers, else a builder of every offer's entries, by rank. */
	entries: (() => MenuEntry[]) | null = $state.raw(null);

	/** Take `offer` in; the answer takes exactly it back, leaving the other offers alone. */
	offer(offer: Offer): () => void {
		this.set([...this.offers, offer]);
		return () => {
			const standing = this.offers.some((one) => one === offer);
			if (standing) this.set(this.offers.filter((one) => one !== offer));
		};
	}

	private set(offers: Offer[]): void {
		this.offers = offers;
		// The sort is stable, so equal ranks keep the order the offers stood in.
		this.entries = offers.length === 0 ? null : () => [...offers].sort((a, b) => a.rank - b.rank).flatMap((one) => one.entries());
	}
}

export const pageMenu: PageMenu = new PageMenu();

/**
 * Offer `entries` as part of the topbar's ⋯ menu, at `rank` (lower first). The answer takes this offer
 * back; one taken twice, or already taken, changes nothing.
 */
export function offerPageMenu(entries: () => MenuEntry[], rank: number): () => void {
	return pageMenu.offer({ entries, rank });
}

/**
 * Stand the ⋯ menu again where it was last opened, its entries built afresh (offidia's `openMoreMenu(anchor)` after a
 * look row): a row that changes the page shows its new tick in place. Shown at once, without the opening stagger.
 */
export function reopenPageMenu(): void {
	const anchor = menuState.anchor;
	const entries = pageMenu.entries;
	if (anchor === null || entries === null) return;
	const built = entries();
	openMenu(anchor, built);
	fillMenu(built);
}
