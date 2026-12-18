/**
 * The open page's ⋯ menu in the topbar: the page offers a builder of its entries while it is mounted, and the shell
 * shows ⋯ while an offer stands. The entries are built at each click, so they read the page as it is then.
 */
import type { MenuEntry } from '#lib/ui/menu';

class PageMenu {
	/** The builder the open page offered; null while no page offers one. */
	entries: (() => MenuEntry[]) | null = $state.raw(null);
}

export const pageMenu: PageMenu = new PageMenu();

/** Offer `entries` as the topbar's ⋯ menu. The answer takes the offer back, unless another offer replaced it. */
export function offerPageMenu(entries: () => MenuEntry[]): () => void {
	pageMenu.entries = entries;
	return () => {
		if (pageMenu.entries === entries) pageMenu.entries = null;
	};
}
