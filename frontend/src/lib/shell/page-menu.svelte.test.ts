/**
 * The topbar's ⋯ seam (client project): the page's parts each offer their builder at a rank while they
 * are mounted, and the menu is their entries concatenated lowest-rank-first. A release takes back exactly
 * its own offer — a part going away must leave the others' rows, and a stale release changes nothing.
 */
import { describe, expect, it } from 'vitest';
import type { MenuEntry } from '#lib/ui/menu';
import { menuState, openMenu } from '#lib/ui/menu-state.svelte';
import { offerPageMenu, pageMenu, reopenPageMenu } from './page-menu.svelte';

describe('the page menu seam', () => {
	it('concatenates two offers by rank and takes each back alone', () => {
		// Catches: the rank ignored (the offers kept in offer order); a release clearing every offer or
		// the whole menu — the other part's rows would vanish with it; a stale release clearing the
		// menu a later offer still holds.
		const exportMd = (): MenuEntry[] => [{ label: 'Copy as Markdown' }];
		const history = (): MenuEntry[] => [{ label: 'Version history' }];

		const releaseHistory = offerPageMenu(history, 20);
		const releaseExport = offerPageMenu(exportMd, 10); // offered later, yet first in the menu
		expect(pageMenu.entries?.()).toEqual([{ label: 'Copy as Markdown' }, { label: 'Version history' }]);

		releaseExport();
		expect(pageMenu.entries?.()).toEqual([{ label: 'Version history' }]);
		releaseExport(); // stale: this offer already stands down
		expect(pageMenu.entries?.()).toEqual([{ label: 'Version history' }]);

		releaseHistory();
		expect(pageMenu.entries).toBeNull();
	});

	it('keeps equal ranks in the order the offers stood', () => {
		// Catches: an unstable rank sort, or a tie broken by rank bookkeeping instead of offer order.
		const first = (): MenuEntry[] => [{ label: 'First' }];
		const second = (): MenuEntry[] => [{ label: 'Second' }];

		const releaseFirst = offerPageMenu(first, 10);
		const releaseSecond = offerPageMenu(second, 10);
		expect(pageMenu.entries?.()).toEqual([{ label: 'First' }, { label: 'Second' }]);
		releaseFirst();
		releaseSecond();
	});

	it('stands the menu again at its anchor with entries built afresh, shown at once', () => {
		// Catches: the reopen reusing the entries built at the first open (the tick a look row changed not shown), another
		// anchor, or the opening stagger played again (no refill).
		let ticked = false;
		const release = offerPageMenu(() => [{ label: 'Small text', checked: ticked }], 1);
		const anchor = { x: 40, y: 20 };
		openMenu(anchor, pageMenu.entries?.() ?? []);
		const fills = menuState.fills;
		ticked = true;
		reopenPageMenu();
		expect(menuState.anchor).toBe(anchor);
		expect(menuState.entries).toEqual([{ label: 'Small text', checked: true }]);
		expect(menuState.fills).toBe(fills + 1);
		release();
	});
});
