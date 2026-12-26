/**
 * The open page's ⋯ menu in the topbar: each part of the page offers a builder of its entries while it is
 * mounted, at a rank that fixes its place in the menu, and the shell shows ⋯ while an offer stands. The
 * entries are built at each click, so they read the page as it is then.
 */
import type { MenuAnchor, MenuEntry } from '#lib/ui/menu';
import { fillMenu, menuState, openMenu } from '#lib/ui/menu-state.svelte';

/** One standing offer: its builder and its rank in the menu (lower first). */
interface Offer {
	entries: () => MenuEntry[];
	rank: number;
}

class PageMenu {
	/** The standing offers, in the order they were made; replaced whole on each change, never mutated. Plain, not a
	 * state: a page opened offers while it is drawn, and the page it replaces takes its offers back before that drawing
	 * is through, when a state still reads as it stood before it and the new page's offers would go with the old's. */
	private offers: Offer[] = [];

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

/** Open the ⋯ menu of `entries` at `anchor`, at its own size (`more-menu`, popups.css). */
export function openPageMenu(anchor: MenuAnchor, entries: MenuEntry[]): void {
	openMenu(anchor, entries, { cls: 'more-menu' });
}

/** How many frames the menu shown again is watched for the focus its opening puts on the first row. */
const FOCUS_FRAMES = 6;

/**
 * Stand the ⋯ menu again where it was last opened, its entries built afresh (offidia's `openMoreMenu(anchor)` after a
 * look row): a row that changes the page shows its new tick in place. Shown at once, without the opening stagger.
 * `picked`, the label of the row just picked, takes the focus the opening gives the first row, so a keyboard member
 * goes on from the row they picked.
 */
export function reopenPageMenu(picked?: string): void {
	const anchor = menuState.anchor;
	const entries = pageMenu.entries;
	if (anchor === null || entries === null) return;
	const built = entries();
	openPageMenu(anchor, built);
	fillMenu(built);
	if (picked !== undefined) focusRow(picked, FOCUS_FRAMES);
}

/** For `frames` frames, while the focus stands in the open menu on another row, put it on the row labelled `label`:
 * the menu gives its first row the focus a frame or so after it opens. */
function focusRow(label: string, frames: number): void {
	if (frames <= 0) return;
	requestAnimationFrame(() => {
		const menu = document.querySelector<HTMLElement>('.menu[data-slot="menu-content"]');
		const rows = [...(menu?.querySelectorAll<HTMLElement>('[data-slot="menu-item"]') ?? [])];
		const row = rows.find((one) => (one.querySelector('.lb')?.firstChild?.textContent ?? '').trim() === label);
		const focused = document.activeElement;
		const inMenu = menu !== null && focused instanceof Node && menu.contains(focused);
		if (row !== undefined && inMenu && focused !== row) row.focus();
		focusRow(label, frames - 1);
	});
}
