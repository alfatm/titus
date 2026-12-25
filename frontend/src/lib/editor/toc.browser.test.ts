/**
 * The Chromium project (see `vitest.config.ts`): the table of contents block over the real editor — `/toc` placing
 * it, its list following the page (a peer's change included), a click showing the heading and putting the caret
 * there, a read-only page opening nothing, and Backspace / Delete selecting it first. Each test names in a comment
 * the mutation it catches.
 */
import { userEvent } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, tick, unmount } from 'svelte';
import * as Y from 'yjs';

import '../../app.css';
import * as m from '#lib/paraglide/messages.js';
import MenuHost from '#lib/ui/MenuHost.svelte';
import { closeMenu } from '#lib/ui/menu-state.svelte';
import PageEditor from './PageEditor.svelte';
import { caretState, focusAt, setup, shape, syncInto } from './editor-test-utils';
import type { Editor } from './editor-test-utils';
import { PageModel } from './model/page';
import type { NewBlock } from './model/schema';
import { PageUndo } from './model/undo';

/** The entries' texts of the toc drawn under `root`. */
const links = (root: ParentNode): string[] => [...root.querySelectorAll<HTMLElement>('.toc a')].map((a) => a.textContent ?? '');

/** The entry of the toc under `root` whose text is `text`. */
function linkTo(root: ParentNode, text: string): HTMLAnchorElement {
	const found = [...root.querySelectorAll<HTMLAnchorElement>('.toc a')].find((a) => a.textContent === text);
	if (found === undefined) throw new Error(`no entry ${text}`);
	return found;
}

/** A page holding `blocks`, its ids and the user. */
async function page(blocks: NewBlock[]): Promise<{ ed: Editor; user: ReturnType<typeof userEvent.setup>; ids: string[] }> {
	let ids: string[] = [];
	const ed = setup((model) => {
		ids = model.insert({}, blocks);
	});
	await tick();
	return { ed, user: userEvent.setup(), ids };
}

const extra: Array<{ app: ReturnType<typeof mount>; undo: PageUndo; doc: Y.Doc; container: HTMLElement }> = [];
const peers: Y.Doc[] = [];
afterEach(() => {
	while (extra.length > 0) {
		const e = extra.pop() as (typeof extra)[number];
		void unmount(e.app);
		e.undo.destroy();
		e.doc.destroy();
		e.container.remove();
	}
	while (peers.length > 0) (peers.pop() as Y.Doc).destroy();
});

/** A read-only editor over `doc` (the trash's or a version's), its container first in the body when `first`. */
async function readonlyEditor(
	doc: Y.Doc,
	first: boolean,
	mode: 'readonly' | 'locked' = 'readonly'
): Promise<{ model: PageModel; container: HTMLElement }> {
	const model = new PageModel(doc);
	const undo = new PageUndo(model);
	const container = document.createElement('div');
	if (first) document.body.prepend(container);
	else document.body.append(container);
	const app = mount(PageEditor, { target: container, props: { model, undo, pageId: 'page-1', [mode]: true } });
	extra.push({ app, undo, doc, container });
	await tick();
	return { model, container };
}

/** A toc, then a closed toggle holding an h2 at indent 1. */
const FOLDED: NewBlock[] = [
	{ type: 'toc', indent: 0 },
	{ type: 'p', html: 'Before', indent: 0 },
	{ type: 'toggle', html: 'Closed toggle', indent: 0 },
	{ type: 'h2', html: 'Inside', indent: 1 },
	{ type: 'p', html: 'After', indent: 0 }
];

describe('/toc', () => {
	let host: ReturnType<typeof mount> | null = null;
	beforeEach(() => {
		host = mount(MenuHost, { target: document.body });
	});
	afterEach(() => {
		closeMenu();
		if (host !== null) void unmount(host);
		host = null;
	});

	it('/toc places the block and the caret goes on', async () => {
		// Mutation caught: the caret left nowhere (no paragraph after the toc); the row's text lost; more than one
		// undo step.
		const { ed, user, ids } = await page([{ type: 'p', html: '', indent: 0 }]);
		await focusAt(user, ed.txt(ids[0]), 0);
		await user.keyboard('/toc');
		await expect.poll(() => document.querySelector('.menu-slash[data-slot="menu-content"]') !== null).toBe(true);
		await user.keyboard('{Enter}');
		await tick();
		const blocks = ed.model.blocks();
		expect(blocks.map((b) => b.type)).toEqual(['toc', 'p']);
		expect(caretState()).toEqual([blocks[1].id, 0]);
		await user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() => expect(shape(ed.model)).toEqual([['p', '/toc', 0]]));

		const second = await page([{ type: 'p', html: 'ab', indent: 0 }]);
		await focusAt(second.user, second.ed.txt(second.ids[0]), 2);
		await second.user.keyboard('/toc');
		await expect.poll(() => document.querySelector('.menu-slash[data-slot="menu-content"]') !== null).toBe(true);
		await second.user.keyboard('{Enter}');
		await tick();
		const after = second.ed.model.blocks();
		expect(after.map((b) => b.type)).toEqual(['p', 'toc', 'p']);
		expect(after[0].html).toBe('ab');
		expect(caretState()).toEqual([after[2].id, 0]);
	});
});

describe('the table of contents', () => {
	it('the list follows the page, a peer’s change included', async () => {
		// Mutation caught: the list drawn once and never updated; a peer's heading missed (only local changes
		// followed); the empty state missing once the last heading goes.
		const { ed, user, ids } = await page([
			{ type: 'toc', indent: 0 },
			{ type: 'h1', html: 'One', indent: 0 },
			{ type: 'p', html: 'Text', indent: 0 }
		]);
		const [, h, p] = ids;
		expect(links(ed.container)).toEqual(['One']);
		await focusAt(user, ed.txt(h), 3);
		await user.keyboard('X');
		await expect.poll(() => links(ed.container)).toEqual(['OneX']);

		const doc = new Y.Doc();
		peers.push(doc);
		syncInto(ed.doc, doc);
		const [peerHeading] = new PageModel(doc).insert({ after: p }, [{ type: 'h2', html: 'From a peer', indent: 0 }]);
		syncInto(doc, ed.doc);
		await expect.poll(() => links(ed.container)).toEqual(['OneX', 'From a peer']);

		ed.model.remove([h, peerHeading]);
		await expect.poll(() => ed.container.querySelector('.toc-empty')?.textContent).toBe(m.toc_empty());
		expect(links(ed.container)).toEqual([]);
	});

	it('a click shows the heading and puts the caret there', async () => {
		// Mutation caught: `document` as the root (the read-only editor drawn first, with the same ids, would be
		// scrolled and flashed instead); the caret not moved; the fold not opened, or opened in more than one step.
		const { ed, user, ids } = await page(FOLDED);
		const [, , t, inside] = ids;
		const other = new Y.Doc();
		syncInto(ed.doc, other);
		const before = await readonlyEditor(other, true);
		const otherRow = before.container.querySelector<HTMLElement>(`.blk[data-id="${inside}"]`);
		expect(otherRow).not.toBeNull();
		expect(ed.container.querySelector(`.blk[data-id="${inside}"]`)).toBeNull(); // hidden under the closed toggle

		await user.click(linkTo(ed.container, 'Inside'));
		await tick();

		expect(ed.model.block(t)?.open).toBe(true);
		expect(caretState()).toEqual([inside, 0]);
		const row = ed.container.querySelector<HTMLElement>(`.blk[data-id="${inside}"]`);
		expect(row?.getAnimations().length ?? 0).toBeGreaterThan(0);
		expect((otherRow as HTMLElement).getAnimations()).toHaveLength(0);

		await user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() => expect(ed.model.block(t)?.open).not.toBe(true));
	});

	it('Enter on a focused entry shows its heading; a Ctrl or middle click is left to the browser', async () => {
		// Mutation caught: the chord or button check dropped from the entry's click (a Ctrl+click, meant to open the
		// heading in a new tab, would be swallowed and move the caret instead), or Enter not taken as the entry's click.
		const { ed, user, ids } = await page([{ type: 'toc', indent: 0 }, { type: 'p', html: 'x', indent: 0 }, { type: 'h2', html: 'Far', indent: 0 }]);
		const far = ids[2];
		const link = linkTo(ed.container, 'Far');
		const seen: boolean[] = [];
		// the window hears the click last: it notes whether the entry prevented it, then keeps the test page from leaving
		const onWindowClick = (event: MouseEvent): void => {
			seen.push(event.defaultPrevented);
			event.preventDefault();
		};
		window.addEventListener('click', onWindowClick);
		try {
			await focusAt(user, ed.txt(ids[1]), 0);
			seen.length = 0; // the press that put the caret there
			link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ctrlKey: true }));
			link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 1 }));
			expect(seen).toEqual([false, false]);
			expect(caretState()).toEqual([ids[1], 0]);
			link.focus();
			await user.keyboard('{Enter}');
			await tick();
			expect(seen.at(-1)).toBe(true);
			expect(caretState()).toEqual([far, 0]);
		} finally {
			window.removeEventListener('click', onWindowClick);
		}
	});

	it('a read-only page opens nothing', async () => {
		// Mutation caught: `revealBlock` run in a version's or the trash's model (an `open` written there); the caret
		// moved off the link.
		const sourceDoc = new Y.Doc();
		peers.push(sourceDoc);
		const ids = new PageModel(sourceDoc).insert({}, FOLDED);
		const doc = new Y.Doc();
		syncInto(sourceDoc, doc);
		const shown = await readonlyEditor(doc, false);
		const was = shape(shown.model);
		const user = userEvent.setup();
		const link = linkTo(shown.container, 'Inside');

		await user.click(link);
		await tick();

		expect(shape(shown.model)).toEqual(was);
		expect(shown.model.block(ids[2])?.open).toBeUndefined();
		expect(document.activeElement).toBe(link);
	});

	it('a locked page opens the fold above the heading for this reader alone, writing nothing', async () => {
		// Mutation caught: a locked page's click finding no row under the closed fold (nothing shown), or opening it in
		// the page (an `open` written into a locked page).
		const doc = new Y.Doc();
		const ids = new PageModel(doc).insert({}, FOLDED);
		const shown = await readonlyEditor(doc, false, 'locked');
		let updates = 0;
		doc.on('update', () => {
			updates += 1;
		});
		const user = userEvent.setup();
		expect(shown.container.querySelector(`.blk[data-id="${ids[3]}"]`)).toBeNull();
		await user.click(linkTo(shown.container, 'Inside'));
		await expect.poll(() => shown.container.querySelector(`.blk[data-id="${ids[3]}"]`)).not.toBeNull();
		expect(updates).toBe(0);
		expect(shown.model.block(ids[2])?.open).not.toBe(true);
	});

	it('Backspace after a toc selects it; Delete before one selects it', async () => {
		// Mutation caught: the toc deleted at once on one key, as a divider is; the empty paragraph left standing;
		// Delete removing the toc.
		const { ed, user, ids } = await page([
			{ type: 'p', html: 'top', indent: 0 },
			{ type: 'toc', indent: 0 },
			{ type: 'p', html: '', indent: 0 },
			{ type: 'p', html: 'end', indent: 0 }
		]);
		const [top, toc, p, end] = ids;
		const selected = (container: HTMLElement): string[] =>
			[...container.querySelectorAll<HTMLElement>('.blk[data-selected]')].map((el) => el.getAttribute('data-id') ?? '');
		await focusAt(user, ed.txt(p), 0);
		await user.keyboard('{Backspace}');
		await tick();
		expect(ed.model.blocks().map((b) => b.id)).toEqual([top, toc, end]);
		expect(selected(ed.container)).toEqual([toc]);
		await user.keyboard('{Backspace}');
		await vi.waitFor(() => expect(ed.model.blocks().some((b) => b.type === 'toc')).toBe(false));

		const second = await page([
			{ type: 'p', html: 'ab', indent: 0 },
			{ type: 'toc', indent: 0 }
		]);
		const [q, toc2] = second.ids;
		const kept = shape(second.ed.model);
		await focusAt(second.user, second.ed.txt(q), 2);
		await second.user.keyboard('{Delete}');
		await tick();
		expect(shape(second.ed.model)).toEqual(kept);
		expect(selected(second.ed.container)).toEqual([toc2]);
	});
});
