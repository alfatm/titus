/** The topbar's ⋯ as one page's view replaces another's (browser project). */
import { flushSync, mount, unmount } from 'svelte';
import { expect, it } from 'vitest';

import PageMenuProbe from '#lib/test-support/PageMenuProbe.svelte';
import { pageMenu } from './page-menu.svelte';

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
