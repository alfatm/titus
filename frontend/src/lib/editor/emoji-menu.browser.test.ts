/**
 * The Chromium project (see `vitest.config.ts`): the emoji menu over the real editor — where a `:` starts
 * it listening, when the menu shows and refills, what closes it, and what a pick writes in one undo step.
 * The harness is `slash.browser.test.ts`'s; the app shows one menu at a time, so the box is found without
 * a class. Each test names in a comment the mutation it catches.
 */
import { userEvent } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mount, tick, unmount } from 'svelte';
import * as Y from 'yjs';

import '../../app.css';
import MenuHost from '#lib/ui/MenuHost.svelte';
import { closeMenu } from '#lib/ui/menu-state.svelte';
import { focusAt, pinned, setup, state, syncInto } from './editor-test-utils';
import { PageModel } from './model/page';

/** The open menu's content, or null while none stands. */
const menuBox = (): HTMLElement | null => document.querySelector<HTMLElement>('.menu[data-slot="menu-content"]');
/** The rows' labels — the `.lb` span's own text (its hint `<small>` and the whitespace node left out). */
const rowLabels = (): string[] => {
	const box = menuBox();
	if (box === null) return [];
	return [...box.querySelectorAll<HTMLElement>('.item')].map(
		(row) => row.querySelector('.lb')?.firstChild?.textContent?.trim() ?? ''
	);
};

/** The open menu once it stands, past its opening pop (rects read true only after it). */
async function opened(): Promise<HTMLElement> {
	await expect.poll(() => menuBox() !== null).toBe(true);
	const box = menuBox() as HTMLElement;
	await expect
		.poll(() => box.getAnimations().every((one) => one.playState === 'finished'), { timeout: 3000 })
		.toBe(true);
	return box;
}
/** A closed menu, polled past the exit animation. */
async function closedMenu(): Promise<void> {
	await expect.poll(() => menuBox() === null).toBe(true);
}

/** A fresh page with one empty `p`, its id and the user; the caret sits at 0, focused. */
async function emptyP(): Promise<{ ed: ReturnType<typeof setup>; user: ReturnType<typeof userEvent.setup>; a: string }> {
	let a = '';
	const ed = setup((model) => {
		[a] = model.insert({}, [{ type: 'p', html: '', indent: 0 }]);
	});
	const user = userEvent.setup();
	await tick();
	await focusAt(user, ed.txt(a), 0);
	return { ed, user, a };
}

describe('the emoji menu', () => {
	let host: ReturnType<typeof mount> | null = null;
	beforeEach(() => {
		host = mount(MenuHost, { target: document.body });
	});
	afterEach(() => {
		closeMenu();
		if (host !== null) void unmount(host);
		host = null;
	});

	it(':fi opens the menu; Enter puts the first hit in as one step', async () => {
		// Mutation caught: the pick not one step (one Ctrl+Z would leave the emoji or the cut behind); the
		// query not cut (`a :fir` would stand beside the emoji).
		const { ed, user, a } = await emptyP();
		await user.keyboard('a :fi');
		await opened();
		expect(rowLabels()).toContain(':fire:'); // 🔥 is among the `fi` hits
		await user.keyboard('r'); // `fir` alone leaves 🔥 first of the six
		await expect.poll(rowLabels).toEqual([
			':fire:',
			':first:',
			':fireworks:',
			':firecracker:',
			':engine:',
			':extinguisher:'
		]);
		const was = state(ed);
		await user.keyboard('{Enter}');
		await pinned(ed, user, was, [['p', 'a 🔥', 0]], [a, 4]);
		await closedMenu();
	});

	it('the menu stays shut after a word, and closes on a space or two misses', async () => {
		// Mutation caught: the line-start/space rule dropped (the `:` glued to `a` would start the
		// listening); the miss rule dropped (two misses would keep the listening, and the Backspaces to
		// `:fi` would refill the menu).
		let a = '';
		const ed = setup((model) => {
			[a] = model.insert({}, [{ type: 'p', html: 'a', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(a), 1);
		await user.keyboard(':fi');
		await tick();
		expect(menuBox()).toBeNull();
		expect(ed.txt(a).textContent).toBe('a:fi');

		// The space ends the query: the shown menu goes.
		const second = await emptyP();
		await second.user.keyboard(':fi');
		await opened();
		await second.user.keyboard(' ');
		await closedMenu();
		expect(second.ed.txt(second.a).textContent).toBe(':fi ');

		// A second miss in a row stops the listening for good: the menu does not come back for what
		// stands, and a fresh `:` starts it over.
		const third = await emptyP();
		await third.user.keyboard(':fi');
		await opened();
		await third.user.keyboard('x'); // the first miss: the menu hides, the listening stands
		await closedMenu();
		await third.user.keyboard('y'); // the second: the listening stops
		await third.user.keyboard('{Backspace}{Backspace}'); // `:fi` again — a listening menu would refill
		await tick();
		expect(menuBox()).toBeNull();
		await third.user.keyboard('{Backspace}{Backspace}{Backspace}'); // the block stands empty
		await third.user.keyboard(':fi'); // and the next `:` still opens the menu
		await opened();
		await third.user.keyboard('{Escape}');
		await closedMenu();
	});

	it('a `:` at the start of a line a Shift+Enter made opens the menu as at the block’s start', async () => {
		// Mutation caught: the line start read as the block text's start alone — a stored break stands as a
		// `<br>`, which counts nothing in the plain text, so `a` stands right before the `:` there and the menu
		// would stay shut.
		let a = '';
		const ed = setup((model) => {
			[a] = model.insert({}, [{ type: 'p', html: 'a<br>b', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(a), 0);
		const second = ed.txt(a).querySelector('br')?.nextSibling;
		if (second === null || second === undefined) throw new Error('no second line');
		document.getSelection()?.collapse(second, 0);
		await user.keyboard(':fi');
		await opened();
		expect(rowLabels()).toContain(':fire:');
		await user.keyboard('{Escape}');
		await closedMenu();
	});

	it("a peer's change to the block closes the menu", async () => {
		// Mutation caught: `closeEmojiIn` not called from the observer.
		const { ed, user, a } = await emptyP();
		await user.keyboard(':fi');
		await opened();
		const peer = new Y.Doc();
		Y.applyUpdate(peer, Y.encodeStateAsUpdate(ed.doc));
		new PageModel(peer).setText(a, 'X:fi');
		syncInto(peer, ed.doc);
		await closedMenu();
		peer.destroy();
	});
});
