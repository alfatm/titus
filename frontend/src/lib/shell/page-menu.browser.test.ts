/** The topbar's ⋯ as one page's view replaces another's (browser project). */
import { flushSync, mount, unmount } from 'svelte';
import { expect, it } from 'vitest';

import '../../app.css';
import MenuHost from '#lib/ui/MenuHost.svelte';
import { closeMenu } from '#lib/ui/menu-state.svelte';
import PageMenuProbe from '#lib/test-support/PageMenuProbe.svelte';
import { openPageMenu, pageMenu } from './page-menu.svelte';

const labels = (): unknown[] | undefined => pageMenu.entries?.().map((one) => ('label' in one ? one.label : null));

it('keeps the new page’s entries when the page it replaces takes its own back', async () => {
	// Catches: the standing offers kept as a state: the view that goes reads them as they stood before the new view was
	// drawn, writes them back without the new view's, and the ⋯ is gone on every second page opened.
	const probe = mount(PageMenuProbe, { target: document.body });
	flushSync();
	expect(labels()).toEqual(['one']);
	for (const id of ['two', 'three', 'four']) {
		probe.open(id);
		await expect.poll(labels).toEqual([id]);
	}
	await unmount(probe);
	expect(pageMenu.entries).toBeNull();
});

it('stands as tall as its rows, not cut at a small menu’s height', async () => {
	// Catches: the ⋯ opened at the height every menu has (340 px), its last rows hidden under a scroll nobody sees.
	const host = mount(MenuHost, { target: document.body });
	const anchor = document.createElement('button');
	document.body.append(anchor);
	flushSync();
	openPageMenu(anchor, Array.from({ length: 12 }, (_, i) => ({ label: `Row ${i}` })));
	const menu = (): HTMLElement | null => document.querySelector<HTMLElement>('.menu[data-slot="menu-content"]');
	await expect.poll(() => menu()?.querySelectorAll('.item').length).toBe(12);
	const limit = Math.min(innerHeight * 0.86, 680);
	const el = menu() as HTMLElement;
	expect(el.scrollHeight).toBeGreaterThan(340);
	expect(el.clientHeight).toBe(Math.min(el.scrollHeight, Math.floor(limit)));
	closeMenu();
	await unmount(host);
	anchor.remove();
});
