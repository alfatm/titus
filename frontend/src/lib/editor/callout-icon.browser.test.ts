/**
 * The Chromium project (see `vitest.config.ts`): the emoji picker on the callout's icon, over the
 * real editor — where a click on the icon opens it and where the focus stands, what a search and an
 * Enter write, what one `Ctrl+Z` takes back, and what a read-only editor keeps closed. Mounted the
 * way the other editor browser tests mount (`editor-test-utils.ts`); the read-only mount rides the
 * shape of `PageEditor.readonly.browser.test.ts`. Each test names in a comment the mutation it
 * catches.
 */
import { userEvent } from 'vitest/browser';
import { describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { mount, tick, unmount } from 'svelte';

import '../../app.css';
import { setup } from './editor-test-utils';
import PageEditor from './PageEditor.svelte';
import { PageModel } from './model/page';
import { PageUndo } from './model/undo';

/** The open picker's panel, or null while none stands (the popover content portals into the body). */
const picker = (): HTMLElement | null => document.querySelector<HTMLElement>('.ep');

/** The picker once it stands. */
async function openedPicker(): Promise<void> {
	await expect.poll(() => picker() !== null).toBe(true);
}

/** A closed picker, polled past the exit. */
async function closedPicker(): Promise<void> {
	await expect.poll(() => picker() === null).toBe(true);
}

/** A page with one callout, its text *Idea* and no stored icon — an insert gives a callout `💡`, and
 * `set` with the empty string deletes that key back, before any undo stack exists. The editor over
 * it, the user, and the callout's id; the icon button answers within the block, the picker portals
 * elsewhere. */
async function calloutPage(): Promise<{
	ed: ReturnType<typeof setup>;
	user: ReturnType<typeof userEvent.setup>;
	id: string;
	icon: () => HTMLElement;
}> {
	let id = '';
	const ed = setup((model) => {
		const [one] = model.insert({}, [{ type: 'callout', html: 'Idea', indent: 0 }]);
		model.set(one, { icon: '' });
		id = one;
	});
	const user = userEvent.setup();
	await tick();
	const icon = (): HTMLElement => {
		const el = ed.container.querySelector<HTMLElement>(`.blk[data-id="${id}"] .c-icon`);
		if (el === null) throw new Error('no callout icon');
		return el;
	};
	return { ed, user, id, icon };
}

describe('the callout icon’s emoji picker', () => {
	it('a click on the icon opens the picker with the focus in its search field', async () => {
		// Mutation caught: the icon staying a plain div (nothing opens); the content’s first focusable
		// element not being the field (the focus landing elsewhere).
		const { user, icon } = await calloutPage();
		await user.click(icon());
		await openedPicker();
		await expect.poll(() => document.activeElement === picker()?.querySelector('input')).toBe(true);
	});

	it('typing rocket then Enter sets the icon to 🚀 and closes the picker; one Ctrl+Z brings back no icon (💡 shown)', async () => {
		// Mutation caught: the Enter not picking the first hit; the pick outside `structural` (the undo
		// taking back more, or nothing); the step not recorded so the first Ctrl+Z eats another edit.
		const { ed, user, id, icon } = await calloutPage();
		await user.click(icon());
		await openedPicker();
		await user.keyboard('rocket');
		await user.keyboard('{Enter}');
		await closedPicker();
		await vi.waitFor(() => expect(ed.model.block(id)?.icon).toBe('🚀'));
		expect(icon().textContent).toBe('🚀');
		await user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() => expect(ed.model.block(id)?.icon).toBeUndefined());
		expect(icon().textContent).toBe('💡');
	});

	it('picking the icon the callout already shows records no step', async () => {
		// Mutation caught: the same-icon check dropped — a no-op pick would stand as a step, and the
		// first Ctrl+Z would take back nothing visible instead of the typing before it.
		const { ed, user, id, icon } = await calloutPage();
		await user.click(icon());
		await openedPicker();
		await user.keyboard('rocket');
		await user.keyboard('{Enter}'); // 🚀, one step
		await closedPicker();
		await user.click(icon());
		await openedPicker();
		await user.keyboard('rocket');
		await user.keyboard('{Enter}'); // 🚀 again: no step
		await closedPicker();
		await user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() => expect(ed.model.block(id)?.icon).toBeUndefined()); // the first step, taken back
	});

	it('a read-only editor’s icon is a plain div: a click opens nothing', async () => {
		// Mutation caught: the `readonly` branch dropped — the picker would open over the history preview.
		const doc = new Y.Doc();
		const model = new PageModel(doc);
		const [id] = model.insert({}, [{ type: 'callout', html: 'Idea', indent: 0 }]);
		const undo = new PageUndo(model);
		const container = document.createElement('div');
		document.body.append(container);
		const app = mount(PageEditor, {
			target: container,
			props: { model, undo, pageId: 'page-1', readonly: true }
		});
		try {
			const user = userEvent.setup();
			await tick();
			const icon = container.querySelector<HTMLElement>(`.blk[data-id="${id ?? ''}"] .c-icon`);
			expect(icon).toBeInstanceOf(HTMLDivElement);
			await user.click(icon as HTMLElement);
			await tick();
			await tick();
			expect(picker()).toBeNull();
		} finally {
			void unmount(app);
			undo.destroy();
			doc.destroy();
			container.remove();
		}
	});
});
