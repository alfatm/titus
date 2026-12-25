/**
 * The Chromium project (see `vitest.config.ts`): a block's counter of the blocks of other pages that link to it
 * (D-034) over the real editor — `↩ N` in the row's right margin, the list it opens, a row's click, the press that
 * keeps the caret, and the read-only editor that shows none. The harness is `mention.browser.test.ts`'s: an editor
 * mounted with a `goto` stub. Each test names in a comment the mutation it catches.
 */
import { userEvent } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, tick, unmount } from 'svelte';
import * as Y from 'yjs';

import '../../app.css';
import * as m from '#lib/paraglide/messages.js';
import PageEditor from './PageEditor.svelte';
import { blockJump } from './block-jump.svelte';
import { caretState, focusAt } from './editor-test-utils';
import { PageModel } from './model/page';
import { PageUndo } from './model/undo';
import type { BlockRefSource } from './page-ops';

// A row opens through `goto`; the spy stands in for the router.
const gotoStub = vi.hoisted(() => vi.fn());
vi.mock('$app/navigation', () => ({ goto: gotoStub }));

const editors: Array<{ app: ReturnType<typeof mount>; undo: PageUndo; doc: Y.Doc; container: HTMLElement }> = [];

/** Two sources linking to block `b`: one with text and an icon, one untitled with none. */
const SOURCES: BlockRefSource[] = [
	{ pageId: 'p-a', title: 'Alpha', icon: '📄', blockId: 'a1', text: 'see the second' },
	{ pageId: 'p-b', title: '', icon: null, blockId: 'b1', text: '' }
];

/** A page with blocks `a` and `b`, `b` linked from `SOURCES`; the file's own `afterEach` tears it down. */
async function pageWith(readonly = false): Promise<{
	container: HTMLElement;
	a: string;
	b: string;
	row: (id: string) => HTMLElement;
}> {
	const doc = new Y.Doc();
	const model = new PageModel(doc);
	const [a, b] = model.insert({}, [
		{ type: 'p', html: 'first', indent: 0 },
		{ type: 'p', html: 'second', indent: 0 }
	]);
	const undo = new PageUndo(model);
	const container = document.createElement('div');
	document.body.append(container);
	const blockRefs = new Map<string, readonly BlockRefSource[]>([[b, SOURCES]]);
	const app = mount(PageEditor, { target: container, props: { model, undo, pageId: 'page-1', readonly, blockRefs } });
	editors.push({ app, undo, doc, container });
	await tick();
	return {
		container,
		a,
		b,
		row: (id) => {
			const el = container.querySelector<HTMLElement>(`.blk[data-id="${CSS.escape(id)}"]`);
			if (el === null) throw new Error(`no row for ${id}`);
			return el;
		}
	};
}

/** The open list, or null while none stands. */
const pop = (): HTMLElement | null => document.querySelector<HTMLElement>('.refs-pop');

/** Whether the last click that reached the window had its default prevented; the window then prevents it itself,
 * so a modified click on a link never opens a real tab under the test. */
let lastClickPrevented: boolean | null = null;
function recordClick(event: MouseEvent): void {
	lastClickPrevented = event.defaultPrevented;
	event.preventDefault();
}

beforeEach(() => {
	gotoStub.mockClear();
	blockJump.pending = null;
	lastClickPrevented = null;
	window.addEventListener('click', recordClick);
});

afterEach(() => {
	window.removeEventListener('click', recordClick);
	document.getSelection()?.removeAllRanges();
	while (editors.length > 0) {
		const e = editors.pop() as (typeof editors)[number];
		void unmount(e.app);
		e.undo.destroy();
		e.doc.destroy();
		e.container.remove();
	}
});

describe("a block's counter of the blocks linking to it", () => {
	it('a linked block shows ↩ N at its right, and an unlinked one shows nothing', async () => {
		// Mutations caught: N counted from entries rather than sources; the badge drawn on every block.
		const h = await pageWith();
		const badges = h.row(h.b).querySelectorAll<HTMLElement>('.refs-badge');
		expect(badges.length).toBe(1);
		const badge = badges[0];
		expect(badge.textContent).toContain('↩');
		expect(badge.querySelector('span')?.textContent).toBe('2');
		expect(badge.getAttribute('aria-label')).toBe(m.block_refs_title({ count: 2 }));
		const text = h.row(h.b).querySelector<HTMLElement>('.txt') as HTMLElement;
		expect(badge.getBoundingClientRect().left).toBeGreaterThan(text.getBoundingClientRect().right);
		expect(h.row(h.a).querySelector('.refs-badge')).toBeNull();
	});

	it('the badge lists the sources, and a row opens the source at its block', async () => {
		// Mutations caught: the jump not asked before the navigation; a modified click hijacked (no new tab);
		// the list left open after a row opened.
		const h = await pageWith();
		const user = userEvent.setup();
		const badge = h.row(h.b).querySelector<HTMLElement>('.refs-badge') as HTMLElement;
		await user.click(badge);
		await expect.poll(pop).not.toBeNull();
		const list = pop() as HTMLElement;
		expect(list.getAttribute('aria-label')).toBe(m.block_refs_list());
		const rows = [...list.querySelectorAll<HTMLAnchorElement>('a.ref')];
		expect(rows.map((one) => one.querySelector('.ref-t')?.textContent)).toEqual(['Alpha', m.editor_ph_title()]);
		expect(rows[0].querySelector('small')?.textContent).toBe('see the second');
		expect(rows[1].querySelector('small')).toBeNull(); // an empty text has no line
		expect(rows[0].getAttribute('href')).toBe('/p/p-a#a1');

		await user.keyboard('{Control>}');
		await user.click(rows[1]);
		await user.keyboard('{/Control}');
		expect(lastClickPrevented).toBe(false); // the browser's own: a new tab at the block
		expect(gotoStub).not.toHaveBeenCalled();
		expect(blockJump.pending).toBeNull();

		await user.click(rows[0]);
		expect(lastClickPrevented).toBe(true);
		expect(gotoStub).toHaveBeenCalledWith('/p/p-a#a1');
		expect(blockJump.pending).toMatchObject({ pageId: 'p-a', blockId: 'a1' });
		await expect.poll(pop).toBeNull();
	});

	it('pressing the badge leaves the caret in its block', async () => {
		// Mutation caught: the press taking the focus (no `preventDefault`, or the list taking it as it opens), or
		// starting the rubber band over the rows (no `stopPropagation`).
		const h = await pageWith();
		const user = userEvent.setup();
		const text = h.row(h.b).querySelector<HTMLElement>('.txt') as HTMLElement;
		await focusAt(user, text, 2);
		expect(caretState()).toEqual([h.b, 2]);
		await user.click(h.row(h.b).querySelector<HTMLElement>('.refs-badge') as HTMLElement);
		await expect.poll(pop).not.toBeNull();
		expect(caretState()).toEqual([h.b, 2]);
		expect(h.container.querySelector('[data-selected]')).toBeNull();
	});

	it('Escape closes the list and selects no block', async () => {
		// Mutation caught: the key reaching the block the caret is still in, which it selects.
		const h = await pageWith();
		const user = userEvent.setup();
		await focusAt(user, h.row(h.b).querySelector<HTMLElement>('.txt') as HTMLElement, 2);
		await user.click(h.row(h.b).querySelector<HTMLElement>('.refs-badge') as HTMLElement);
		await expect.poll(pop).not.toBeNull();
		await user.keyboard('{Escape}');
		await expect.poll(pop).toBeNull();
		expect(h.container.querySelector('[data-selected]')).toBeNull();
		expect(caretState()).toEqual([h.b, 2]);
	});

	it('a read-only editor shows no badge, whatever it is handed', async () => {
		// Mutation caught: the counter drawn in a version preview or the trash's read-only view.
		const h = await pageWith(true);
		expect(h.row(h.b).querySelector('.txt')).not.toBeNull();
		expect(h.container.querySelector('.refs-badge')).toBeNull();
	});
});
