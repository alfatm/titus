/**
 * The Chromium project (see `vitest.config.ts`): page mentions over the real editor — where `[[` and `@`
 * open the menu and what it lists, what a pick writes in one undo step, the live chip's look and its
 * silence about the model, and the plain click that opens a chip at once. The harness is
 * `emoji-menu.browser.test.ts`'s over `mentionOps`-backed editors; the app shows one menu at a time, so
 * the box is found without a class. Each test names in a comment the mutation it catches.
 */
import { userEvent } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, tick, unmount } from 'svelte';
import * as Y from 'yjs';

import '../../app.css';
import MenuHost from '#lib/ui/MenuHost.svelte';
import * as m from '#lib/paraglide/messages.js';
import { closeMenu } from '#lib/ui/menu-state.svelte';
import PageEditor from './PageEditor.svelte';
import { caretState, focusAt, setup } from './editor-test-utils';
import { PageModel } from './model/page';
import { PageUndo } from './model/undo';
import type { MentionPage, PageOps } from './page-ops';

// A chip opens through `goto`; the spy stands in for the router.
const gotoStub = vi.hoisted(() => vi.fn());
vi.mock('$app/navigation', () => ({ goto: gotoStub }));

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

/** A `PageOps` for these tests: `pages()` answers `list`, `append` and `createChild` answer nothing, and
 * `fire` wakes the `watchPages` subscribers as a fresh tree answer does. */
function mentionOps(list: () => MentionPage[] | undefined): { ops: PageOps; fire: () => void } {
	const subs = new Set<() => void>();
	const ops: PageOps = {
		targets: async () => [],
		append: async () => ({ ok: true, count: 0 }),
		createChild: async () => null,
		pages: list,
		watchPages: (cb) => {
			subs.add(cb);
			return () => subs.delete(cb);
		}
	};
	return { ops, fire: () => subs.forEach((cb) => cb()) };
}

const editors: Array<{ app: ReturnType<typeof mount>; undo: PageUndo; doc: Y.Doc; container: HTMLElement }> = [];

/** A fresh page with one `p` holding `html`, over an editor answering `ops` (null: no `ops` at all);
 * the test tears this editor down through the file's own `afterEach`. */
async function pageWith(html: string, ops: PageOps | null): Promise<{
	model: PageModel;
	undo: PageUndo;
	a: string;
	txt: (id: string) => HTMLElement;
}> {
	const doc = new Y.Doc();
	const model = new PageModel(doc);
	const [a] = model.insert({}, [{ type: 'p', html, indent: 0 }]);
	const undo = new PageUndo(model);
	const container = document.createElement('div');
	document.body.append(container);
	const app = mount(PageEditor, {
		target: container,
		props: ops === null ? { model, undo, pageId: 'page-1' } : { model, undo, pageId: 'page-1', ops }
	});
	editors.push({ app, undo, doc, container });
	await tick();
	return {
		model,
		undo,
		a,
		txt: (id) => {
			const el = container.querySelector<HTMLElement>(`.blk[data-id="${CSS.escape(id)}"] .txt`);
			if (el === null) throw new Error(`no editable for ${id}`);
			return el;
		}
	};
}

afterEach(() => {
	closeMenu();
	while (editors.length > 0) {
		const e = editors.pop() as (typeof editors)[number];
		void unmount(e.app);
		e.undo.destroy();
		e.doc.destroy();
		e.container.remove();
	}
});

describe('page mentions', () => {
	let host: ReturnType<typeof mount> | null = null;
	beforeEach(() => {
		host = mount(MenuHost, { target: document.body });
	});
	afterEach(() => {
		closeMenu();
		if (host !== null) void unmount(host);
		host = null;
	});

	it('[[ pla lists Plan first; Enter puts the chip and a space in, and one Ctrl+Z takes them both back', async () => {
		// Mutation caught: the ranking by score dropped (a stable tree sort would leave *Explain this*
		// first); the chip written without `data-page` (the sanitiser drops it); the space after the
		// chip left out (nowhere for the caret to stand); the cut or the chip stored outside the one
		// `structural` step (one Ctrl+Z would leave half of it).
		const pages: MentionPage[] = [
			{ id: 'p1', title: 'Plan', icon: null, path: '' },
			{ id: 'p2', title: 'Explain this', icon: null, path: '' }
		];
		const { ops } = mentionOps(() => pages);
		const h = await pageWith('', ops);
		const user = userEvent.setup();
		await focusAt(user, h.txt(h.a), 0);
		// `[` is reserved to user-event's legacy chord syntax — typed as a key descriptor
		// (`assist.browser.test.ts:69`), two presses make the `[[`.
		await user.keyboard('{[}{[}pla');
		await opened();
		expect(rowLabels()).toEqual(['Plan', 'Explain this']); // prefix (2) beats contains (1)
		await user.keyboard('{Enter}');
		await expect
			.poll(() => h.model.block(h.a)?.html)
			.toBe('<a href="#p/p1" data-page="p1">Plan</a> ');
		await expect.poll(caretState).toEqual([h.a, 5]); // after the space
		await user.keyboard('{Control>}z{/Control}');
		await expect.poll(() => h.model.block(h.a)?.html).toBe('[[pla');
		await expect.poll(caretState).toEqual([h.a, 0]); // the step's anchor: the trigger's start
	});

	it('@ after a word starts nothing; @ at the line start opens the menu', async () => {
		// Mutation caught: the line-start/whitespace rule dropped (`mail@` would open the menu and its
		// Enter would eat the address); the rule too strict (the line's own `@` opening nothing).
		const pages: MentionPage[] = [{ id: 'p1', title: 'Plan', icon: null, path: '' }];
		const { ops } = mentionOps(() => pages);
		const h = await pageWith('mail', ops);
		const user = userEvent.setup();
		await focusAt(user, h.txt(h.a), 4);
		await user.keyboard('@');
		await tick();
		expect(menuBox()).toBeNull();
		expect(h.txt(h.a).textContent).toBe('mail@');
		await user.keyboard('{Home}@');
		await opened();
		expect(rowLabels()).toEqual(['Plan']); // the empty query lists the tree
	});

	it('@ with three inputs in a row finding no page closes the menu', async () => {
		// Mutation caught: the three-miss rule dropped (the menu of an e-mail address would stand
		// forever); a miss counted twice per input (it would close after two characters).
		const pages: MentionPage[] = [{ id: 'p1', title: 'Plan', icon: null, path: '' }];
		const { ops } = mentionOps(() => pages);
		const h = await pageWith('', ops);
		const user = userEvent.setup();
		await focusAt(user, h.txt(h.a), 0);
		await user.keyboard('@');
		await opened();
		await user.keyboard('x');
		await expect.poll(() => menuBox()?.querySelector('.empty')?.textContent).toBe(m.menu_no_results());
		await user.keyboard('y');
		await tick();
		expect(menuBox()).not.toBeNull(); // the second miss still stands
		await user.keyboard('z'); // the third gives up
		await closedMenu();
		expect(h.txt(h.a).textContent).toBe('@xyz'); // what was typed stays
	});

	it('a chip shows the page’s current title, and rendering it stores nothing and re-renders nothing', async () => {
		// Mutation caught: the chip not repainted with the current title (the stored text would show);
		// the decoration writing the model or recording a step; `verifyShown` seeing the decoration as a
		// difference and rebuilding the block under the caret (the chip element would be a fresh one
		// after a keystroke, and the caret's DOM would go out from under the member).
		const pages: MentionPage[] = [{ id: 'p9', title: 'Plan Nine', icon: null, path: 'Top' }];
		const { ops, fire } = mentionOps(() => pages);
		const h = await pageWith('See <a href="#p/p9" data-page="p9">Old name</a>.', ops);
		const user = userEvent.setup();
		const chip = (): HTMLElement | null => h.txt(h.a).querySelector<HTMLElement>('a[data-page]');
		await expect.poll(() => chip()?.textContent).toBe('Plan Nine');
		const stored = h.model.block(h.a)?.html;
		expect(stored).toContain('Old name'); // the document still holds the stored text
		fire();
		fire(); // two fresh tree answers: the chips are repainted, nothing written
		await tick();
		expect(chip()?.textContent).toBe('Plan Nine');
		expect(h.model.block(h.a)?.html).toBe(stored);
		expect(h.undo.canUndo()).toBe(false); // and no undo step
		const chipEl = chip();
		await focusAt(user, h.txt(h.a), (h.txt(h.a).textContent ?? '').length);
		await user.keyboard('!'); // the next edit takes the current title into the document
		await expect.poll(() => h.model.block(h.a)?.html).toContain('Plan Nine</a>.!');
		expect(chip()).toBe(chipEl); // `verifyShown` saw no difference: the DOM was not rewritten
	});

	it('a chip whose page the tree lacks reads as missing and keeps its stored text', async () => {
		// Mutation caught: the missing rule dropped (a deleted page's chip would look live); its stored
		// text replaced (there is no title to show).
		const pages: MentionPage[] = [{ id: 'p1', title: 'Plan', icon: null, path: '' }];
		const { ops } = mentionOps(() => pages);
		const h = await pageWith('<a href="#p/p9" data-page="p9">Gone page</a>', ops);
		const chip = h.txt(h.a).querySelector('a[data-page]');
		await expect.poll(() => chip?.classList.contains('missing')).toBe(true);
		expect(chip?.classList.contains('mention')).toBe(true);
		expect(chip?.getAttribute('title')).toBe(m.mention_missing());
		expect(chip?.textContent).toBe('Gone page'); // its stored text stays
	});

	it('a plain click on a chip opens it at once, with no card', async () => {
		// Mutation caught: the chip branch of `onPageClick` dropped (the card would stand and nothing
		// would open); the card standing beside the open page (the two are exclusive).
		const pages: MentionPage[] = [{ id: 'p9', title: 'Plan', icon: null, path: '' }];
		const { ops } = mentionOps(() => pages);
		const h = await pageWith('<a href="#p/p9" data-page="p9">Plan</a>', ops);
		const user = userEvent.setup();
		await user.click(h.txt(h.a).querySelector('a[data-page]') as HTMLElement);
		await tick();
		expect(gotoStub).toHaveBeenCalledWith('/p/p9');
		expect(document.querySelector('[data-card="link"]')).toBeNull();
	});

	it('with no ops, [[ opens no menu', async () => {
		// Mutation caught: the `ops === null` guard dropped (the menu would open on nothing and a pick
		// would be asked of an editor that cannot answer).
		let a = '';
		const ed = setup((model) => {
			[a] = model.insert({}, [{ type: 'p', html: '', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(a), 0);
		await user.keyboard('{[}{[}pla'); // `[[` as key descriptors (`assist.browser.test.ts:69`)
		await tick();
		expect(menuBox()).toBeNull();
		expect(ed.txt(a).textContent).toBe('[[pla');
	});
});
