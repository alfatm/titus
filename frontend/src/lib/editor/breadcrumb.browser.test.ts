/**
 * The Chromium project (see `vitest.config.ts`): the breadcrumb block over the real editor — its path following the
 * tree's answer (a rename and a move), the page's own crumb following its title as it is typed, the page alone in an
 * editor with no `ops`, and Backspace selecting it first. Each test names in a comment the mutation it catches.
 */
import { userEvent } from 'vitest/browser';
import { afterEach, describe, expect, it } from 'vitest';
import { mount, tick, unmount } from 'svelte';
import * as Y from 'yjs';

import '../../app.css';
import PageEditor from './PageEditor.svelte';
import { focusAt } from './editor-test-utils';
import { PageModel } from './model/page';
import type { NewBlock } from './model/schema';
import { PageUndo } from './model/undo';
import type { MentionPage, PageOps } from './page-ops';

/** A `PageOps` whose `trail` answers `trail()`, and `fire` wakes the `watchPages` subscribers as a fresh tree answer
 * does. */
function stubOps(trail: () => MentionPage[] | undefined): { ops: PageOps; fire: () => void } {
	const subs = new Set<() => void>();
	const ops: PageOps = {
		targets: async () => [],
		append: async () => ({ ok: true, count: 0 }),
		createChild: async () => null,
		createDatabase: async () => null,
		pages: () => [],
		trail: () => trail(),
		watchPages: (cb) => {
			subs.add(cb);
			return () => subs.delete(cb);
		}
	};
	return { ops, fire: () => subs.forEach((cb) => cb()) };
}

const editors: Array<{ app: ReturnType<typeof mount>; undo: PageUndo; doc: Y.Doc; container: HTMLElement }> = [];
afterEach(() => {
	document.getSelection()?.removeAllRanges();
	while (editors.length > 0) {
		const e = editors.pop() as (typeof editors)[number];
		void unmount(e.app);
		e.undo.destroy();
		e.doc.destroy();
		e.container.remove();
	}
});

/** Page `page-1` titled `title`, holding `blocks`, over an editor answering `ops` (null: none, read-only). */
async function pageWith(
	blocks: NewBlock[],
	title: string,
	ops: PageOps | null
): Promise<{ model: PageModel; ids: string[]; container: HTMLElement }> {
	const doc = new Y.Doc();
	const model = new PageModel(doc);
	model.setTitle(title);
	const ids = model.insert({}, blocks);
	const undo = new PageUndo(model);
	const container = document.createElement('div');
	document.body.append(container);
	const props =
		ops === null ? { model, undo, pageId: 'page-1', readonly: true } : { model, undo, pageId: 'page-1', ops };
	const app = mount(PageEditor, { target: container, props });
	editors.push({ app, undo, doc, container });
	await tick();
	return { model, ids, container };
}

/** The ancestors a breadcrumb under `root` draws as links: `[text, href]`. */
const ancestors = (root: ParentNode): Array<[string, string]> =>
	[...root.querySelectorAll<HTMLAnchorElement>('.bcrumb a')].map((a) => [
		a.textContent?.trim() ?? '',
		a.getAttribute('href') ?? ''
	]);
/** The page's own crumb under `root`. */
function current(root: ParentNode): HTMLElement {
	const el = root.querySelector<HTMLElement>('.bcrumb [aria-current="page"]');
	if (el === null) throw new Error('no current crumb');
	return el;
}

const CRUMB: NewBlock[] = [
	{ type: 'breadcrumb', indent: 0 },
	{ type: 'p', html: '', indent: 0 }
];

describe('the breadcrumb block', () => {
	it('the path follows a rename and a move', async () => {
		// Mutation caught: the path drawn once and never updated on a fresh tree answer; the page itself drawn as a
		// link; the page's crumb read from the tree's (stale) title instead of its document.
		let trail: MentionPage[] = [
			{ id: 'r', title: 'Root', icon: null, path: '' },
			{ id: 'm', title: 'Middle', icon: null, path: 'Root' },
			{ id: 'page-1', title: 'Stale', icon: null, path: 'Root / Middle' }
		];
		const { ops, fire } = stubOps(() => trail);
		const { container } = await pageWith(CRUMB, 'Me', ops);
		expect(ancestors(container)).toEqual([
			['Root', '/p/r'],
			['Middle', '/p/m']
		]);
		expect(current(container).tagName).not.toBe('A');
		expect(current(container).textContent?.trim()).toBe('Me');

		// The middle page renamed, and the page moved under another one.
		trail = [
			{ id: 'o', title: 'Other', icon: null, path: '' },
			{ id: 'm', title: 'Renamed', icon: null, path: 'Other' },
			{ id: 'page-1', title: 'Stale', icon: null, path: 'Other / Renamed' }
		];
		fire();
		await tick();
		expect(ancestors(container)).toEqual([
			['Other', '/p/o'],
			['Renamed', '/p/m']
		]);
		expect(current(container).textContent?.trim()).toBe('Me');
	});

	it('a real click on an ancestor, plain or with Ctrl, is left to the link', async () => {
		// Mutation caught: the editor's press or click handling taking a click inside the block's non-editable body
		// (prevented, the router never sees it and the ancestor does not open), whatever chord it carries.
		const trail: MentionPage[] = [
			{ id: 'r', title: 'Root', icon: null, path: '' },
			{ id: 'page-1', title: 'Me', icon: null, path: 'Root' }
		];
		const { ops } = stubOps(() => trail);
		const { container } = await pageWith(CRUMB, 'Me', ops);
		const link = container.querySelector<HTMLAnchorElement>('.bcrumb a') as HTMLAnchorElement;
		const seen: Array<[boolean, boolean]> = [];
		// the window hears the click last: it notes whether anything prevented it, then keeps the test page from leaving
		const onWindowClick = (event: MouseEvent): void => {
			if (event.target instanceof Node && link.contains(event.target)) seen.push([event.ctrlKey, event.defaultPrevented]);
			event.preventDefault();
		};
		window.addEventListener('click', onWindowClick);
		try {
			const user = userEvent.setup();
			await user.click(link);
			await user.keyboard('{Control>}');
			await user.click(link);
			await user.keyboard('{/Control}');
			expect(seen).toEqual([[false, false], [true, false]]);
		} finally {
			window.removeEventListener('click', onWindowClick);
		}
	});

	it("words selected in the title stay selected when a peer's change lands in it", async () => {
		// Mutation caught: only the title's caret put back after the redraw.
		const { container, model } = await pageWith(CRUMB, 'one two', stubOps(() => []).ops);
		const title = container.querySelector<HTMLElement>('.page-title') as HTMLElement;
		const words = title.firstChild as Text;
		document.getSelection()?.setBaseAndExtent(words, 7, words, 4);
		model.setTitle('P one two');
		expect(title.textContent).toBe('P one two');
		expect(document.getSelection()?.toString()).toBe('two');
	});

	it("the page's own title follows the typing", async () => {
		// Mutation caught: the last crumb read from the tree, so a title being typed shows only after the server's
		// copy catches up; the icon not followed; an empty title drawn empty instead of *Untitled*.
		const trail: MentionPage[] = [
			{ id: 'r', title: 'Root', icon: null, path: '' },
			{ id: 'page-1', title: 'Me', icon: null, path: 'Root' }
		];
		const { ops } = stubOps(() => trail);
		const { model, container } = await pageWith(CRUMB, 'Me', ops);
		const title = container.querySelector<HTMLElement>('.page-title');
		if (title === null) throw new Error('no title');
		const user = userEvent.setup();
		await focusAt(user, title, 2);
		await user.keyboard('ow');
		await tick();
		expect(model.title()).toBe('Meow');
		expect(current(container).textContent?.trim()).toBe('Meow');
		model.setIcon('⭐');
		await tick();
		expect(current(container).textContent).toContain('⭐');
		model.setTitle('');
		await tick();
		expect(current(container).textContent).toContain('Untitled');
	});

	it('with no ops the page stands alone', async () => {
		// Mutation caught: *Loading…* or nothing at all drawn in a version or the trash, where the editor has no tree.
		const { container } = await pageWith(CRUMB, 'Alone', null);
		expect(ancestors(container)).toEqual([]);
		expect(container.querySelectorAll('.bcrumb .crumb').length).toBe(1);
		expect(current(container).textContent?.trim()).toBe('Alone');
	});

	it('Backspace after a breadcrumb selects it', async () => {
		// Mutation caught: the breadcrumb deleted at once on one key, as a divider is; the empty paragraph left standing.
		const { ops } = stubOps(() => undefined);
		const { model, ids, container } = await pageWith(
			[{ type: 'p', html: 'top', indent: 0 }, ...CRUMB, { type: 'p', html: 'end', indent: 0 }],
			'Me',
			ops
		);
		const [top, crumb, p, end] = ids;
		const txt = container.querySelector<HTMLElement>(`.blk[data-id="${CSS.escape(p)}"] .txt`);
		if (txt === null) throw new Error('no editable');
		const user = userEvent.setup();
		await focusAt(user, txt, 0);
		await user.keyboard('{Backspace}');
		await tick();
		expect(model.blocks().map((b) => b.id)).toEqual([top, crumb, end]);
		const selected = [...container.querySelectorAll<HTMLElement>('.blk[data-selected]')].map((el) =>
			el.getAttribute('data-id')
		);
		expect(selected).toEqual([crumb]);
	});
});
