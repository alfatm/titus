/**
 * The topbar's ⋯ seam (client project): a page offers its builder while it is mounted and takes it back on destroy
 * — and takes it back only while its own offer still stands, a new page mounting before the old one is destroyed.
 */
import { describe, expect, it } from 'vitest';
import type { MenuEntry } from '#lib/ui/menu';
import { offerPageMenu, pageMenu } from './page-menu.svelte';

describe('the page menu seam', () => {
	it('takes back its own offer and no other', () => {
		// Catches: a release that clears unconditionally — the old page's destroy would take the new page's
		// menu, and the topbar's ⋯ would go with it.
		const a = (): MenuEntry[] => [{ label: 'Version history' }];
		const b = (): MenuEntry[] => [{ label: 'More' }];

		const releaseA = offerPageMenu(a);
		expect(pageMenu.entries).toBe(a);
		releaseA();
		expect(pageMenu.entries).toBeNull();

		const releaseB = offerPageMenu(b);
		expect(pageMenu.entries).toBe(b);
		releaseA(); // the stale offer: the one it would clear is no longer its own
		expect(pageMenu.entries).toBe(b);
		releaseB();
		expect(pageMenu.entries).toBeNull();
	});
});
