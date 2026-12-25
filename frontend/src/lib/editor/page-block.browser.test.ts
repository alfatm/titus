/**
 * The Chromium project (see `vitest.config.ts`): the sub-page block and the page link block — the row a
 * `page` block draws over the tree's answer (found, renamed, missing, loading) and its click, and the
 * slash menu's *Pages* picks: *Sub-page* makes a page, places its block and opens it; *Link to page*
 * picks a standing page through the filter menu. The harness is `mention.browser.test.ts`'s over
 * `ops`-backed editors, with `MenuHost` and `ToastHost` beside them. Each test names in a comment the
 * mutation it catches.
 */
import { userEvent } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, tick, unmount } from 'svelte';
import * as Y from 'yjs';

import '../../app.css';
import { takeTitleSelect } from '#lib/collab/title-select';
import MenuHost from '#lib/ui/MenuHost.svelte';
import ToastHost from '#lib/ui/ToastHost.svelte';
import * as m from '#lib/paraglide/messages.js';
import { closeMenu } from '#lib/ui/menu-state.svelte';
import PageEditor from './PageEditor.svelte';
import { focusAt } from './editor-test-utils';
import { PageModel } from './model/page';
import { PageUndo } from './model/undo';
import type { NewBlock } from './model/schema';
import type { MentionPage, PageOps, PageTarget } from './page-ops';

// The row and the *Sub-page* pick open pages through `goto`; the spy stands in for the router.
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
/** The page-link picker's filter input, or null while it stands nowhere. */
const filterInput = (): HTMLInputElement | null => document.querySelector<HTMLInputElement>('input.menu-filter');
const toastText = (): string => (document.querySelector('[data-slot="toast"]')?.textContent ?? '').trim();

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

/** A `PageOps` for these tests: `pages()` answers `list`, `createChild` answers `child`, `targets()`
 * answers `targets`, and `fire` wakes the `watchPages` subscribers as a fresh tree answer does. */
function stubOps(
	list: () => MentionPage[] | undefined,
	child: () => string | null = () => null,
	targets: PageTarget[] = []
): { ops: PageOps; fire: () => void; createChild: ReturnType<typeof vi.fn> } {
	const subs = new Set<() => void>();
	const createChild = vi.fn(async () => child());
	const ops: PageOps = {
		targets: async () => targets,
		append: async () => ({ ok: true, count: 0 }),
		createChild,
		pages: list,
		watchPages: (cb) => {
			subs.add(cb);
			return () => subs.delete(cb);
		}
	};
	return { ops, fire: () => subs.forEach((cb) => cb()), createChild };
}

const editors: Array<{ app: ReturnType<typeof mount>; undo: PageUndo; doc: Y.Doc; container: HTMLElement }> = [];

/** A fresh page holding `blocks`, over an editor answering `ops` (null: no `ops` at all); the test
 * tears this editor down through the file's own `afterEach`. */
async function pageWith(blocks: NewBlock[], ops: PageOps | null): Promise<{
	model: PageModel;
	ids: string[];
	blk: (id: string) => HTMLElement;
	txt: (id: string) => HTMLElement;
}> {
	const doc = new Y.Doc();
	const model = new PageModel(doc);
	const ids = model.insert({}, blocks);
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
		ids,
		blk: (id) => {
			const el = container.querySelector<HTMLElement>(`.blk[data-id="${CSS.escape(id)}"]`);
			if (el === null) throw new Error(`no row for ${id}`);
			return el;
		},
		txt: (id) => {
			const el = container.querySelector<HTMLElement>(`.blk[data-id="${CSS.escape(id)}"] .txt`);
			if (el === null) throw new Error(`no editable for ${id}`);
			return el;
		}
	};
}

let host: ReturnType<typeof mount> | null = null;
let toastApp: ReturnType<typeof mount> | null = null;
beforeEach(() => {
	gotoStub.mockClear();
	host = mount(MenuHost, { target: document.body });
	toastApp = mount(ToastHost, { target: document.body });
});
afterEach(() => {
	closeMenu();
	if (host !== null) void unmount(host);
	if (toastApp !== null) void unmount(toastApp);
	host = null;
	toastApp = null;
	while (editors.length > 0) {
		const e = editors.pop() as (typeof editors)[number];
		void unmount(e.app);
		e.undo.destroy();
		e.doc.destroy();
		e.container.remove();
	}
});

describe('the page link row', () => {
	it('a page block draws its page’s icon, current title and address', async () => {
		// Mutation caught: the row drawn without the `href` (nothing could open); without the page's
		// mark; with the block's own text instead of the tree's title.
		const pages: MentionPage[] = [{ id: 'p9', title: 'Plan', icon: '🗂', path: '' }];
		const { ops } = stubOps(() => pages);
		const h = await pageWith([{ type: 'page', page: 'p9', indent: 0 }], ops);
		const row = h.blk(h.ids[0]).querySelector<HTMLElement>('.plink');
		await expect.poll(() => row?.textContent).toContain('Plan');
		expect(row?.getAttribute('href')).toBe('/p/p9');
		expect(row?.textContent).toContain('🗂');
		expect(row?.classList.contains('missing')).toBe(false);
	});

	it('a rename answers through the tree: `fire` repaints the row’s title', async () => {
		// Mutation caught: the row painted once at mount (a rename would leave the old title); the
		// `watchPages` subscription not reaching it (only the chips would repaint).
		const pages: MentionPage[] = [{ id: 'p9', title: 'Old name', icon: null, path: '' }];
		// A fresh array per call, as the tree query's cache answers: every answer is a new snapshot.
		const { ops, fire } = stubOps(() => [...pages]);
		const h = await pageWith([{ type: 'page', page: 'p9', indent: 0 }], ops);
		const row = h.blk(h.ids[0]).querySelector<HTMLElement>('.plink');
		await expect.poll(() => row?.textContent).toContain('Old name');
		pages[0] = { ...pages[0], title: 'New name' };
		fire();
		await expect.poll(() => row?.textContent).toContain('New name');
	});

	it('a page the tree lacks draws as missing and keeps its address', async () => {
		// Mutation caught: the missing rule dropped (a trashed page's row would look live); the address
		// dropped with it (a trashed page still opens — D-028 shows its banner).
		const pages: MentionPage[] = [{ id: 'p1', title: 'Plan', icon: null, path: '' }];
		const { ops } = stubOps(() => pages);
		const h = await pageWith([{ type: 'page', page: 'gone', indent: 0 }], ops);
		const row = h.blk(h.ids[0]).querySelector<HTMLElement>('.plink');
		expect(row?.classList.contains('missing')).toBe(true);
		expect(row?.textContent?.trim()).toBe(m.mention_missing());
		expect(row?.getAttribute('href')).toBe('/p/gone');
	});

	it('while the tree holds no answer, the row says it is loading', async () => {
		// Mutation caught: the loading state dropped (a page whose tree has not answered yet would read
		// as deleted).
		const h = await pageWith([{ type: 'page', page: 'p9', indent: 0 }], null);
		const row = h.blk(h.ids[0]).querySelector<HTMLElement>('.plink');
		expect(row?.classList.contains('loading')).toBe(true);
		expect(row?.textContent?.trim()).toBe(m.page_block_loading());
	});

	it('a plain click opens the page in this tab; a Ctrl+click is left to the browser', async () => {
		// Mutation caught: the plain click left to the browser (a full reload where the client route
		// belongs); the modifier check dropped (Ctrl+click could no longer open a second tab).
		const pages: MentionPage[] = [{ id: 'p9', title: 'Plan', icon: null, path: '' }];
		const { ops } = stubOps(() => pages);
		const h = await pageWith([{ type: 'page', page: 'p9', indent: 0 }], ops);
		const user = userEvent.setup();
		const row = h.blk(h.ids[0]).querySelector<HTMLElement>('.plink') as HTMLElement;
		await user.click(row);
		await tick();
		expect(gotoStub).toHaveBeenCalledWith('/p/p9');
		gotoStub.mockClear();
		// A guard keeps the Ctrl+click from navigating the test window to a route the server lacks.
		const blockNav = (event: Event) => event.preventDefault();
		window.addEventListener('click', blockNav, true);
		await user.keyboard('{Control>}');
		await user.click(row);
		await user.keyboard('{/Control}');
		window.removeEventListener('click', blockNav, true);
		expect(gotoStub).not.toHaveBeenCalled();
	});
});

describe('sub-page', () => {
	it('in an empty p, /sub + Enter makes one page, turns the block into its row and opens it', async () => {
		// Mutation caught: `createChild` run twice (two pages made); the block converted without the new
		// id (a row leading nowhere); the navigation dropped (the member stays on the old page).
		const { ops, createChild } = stubOps(() => [], () => 'new-1');
		const h = await pageWith([{ type: 'p', html: '', indent: 0 }], ops);
		const user = userEvent.setup();
		await focusAt(user, h.txt(h.ids[0]), 0);
		await user.keyboard('/sub');
		await opened();
		expect(rowLabels()).toEqual(['Sub-page']);
		await user.keyboard('{Enter}');
		await expect.poll(() => h.model.block(h.ids[0])?.page).toBe('new-1');
		expect(h.model.block(h.ids[0])?.type).toBe('page');
		await expect.poll(() => createChild.mock.calls.length).toBe(1);
		await expect.poll(() => gotoStub.mock.calls).toContainEqual(['/p/new-1']);
		await closedMenu();
	});

	it('the page /sub makes asks to open with its title selected', async () => {
		// Mutation caught: `subPageAt` opens the page without `openWithTitleSelect` (*Sub-page* opens it
		// with nothing focused, unlike the sidebar's `+`).
		gotoStub.mockImplementationOnce(() => new Promise(() => {})); // the navigation still runs: the request stands
		const { ops } = stubOps(() => [], () => 'new-ts');
		const h = await pageWith([{ type: 'p', html: '', indent: 0 }], ops);
		const user = userEvent.setup();
		await focusAt(user, h.txt(h.ids[0]), 0);
		await user.keyboard('/sub');
		await opened();
		await user.keyboard('{Enter}');
		await expect.poll(() => gotoStub.mock.calls).toContainEqual(['/p/new-ts']);
		expect(takeTitleSelect('new-ts')).toBe(true);
		await closedMenu();
	});

	it('in `abc /sub`, the text stays and a page block follows it', async () => {
		// Mutation caught: a non-empty block converted anyway (its text lost into the row); the row
		// placed before the block instead of after it.
		const { ops } = stubOps(() => [], () => 'new-2');
		const h = await pageWith([{ type: 'p', html: 'abc ', indent: 0 }], ops);
		const user = userEvent.setup();
		await focusAt(user, h.txt(h.ids[0]), 4);
		await user.keyboard('/sub');
		await opened();
		await user.keyboard('{Enter}');
		await expect.poll(() => h.model.blocks().length).toBe(2);
		expect(h.model.block(h.ids[0])?.html).toBe('abc ');
		const second = h.model.blocks()[1];
		expect(second?.type).toBe('page');
		expect(second?.page).toBe('new-2');
	});

	it('one Ctrl+Z after `abc /sub` gives the typed text back and takes the row away', async () => {
		// Mutation caught: the cut and the insert stored as two steps (one Ctrl+Z would leave half);
		// the step anchored wrong (undo lands elsewhere).
		const { ops } = stubOps(() => [], () => 'new-3');
		const h = await pageWith([{ type: 'p', html: 'abc ', indent: 0 }], ops);
		const user = userEvent.setup();
		await focusAt(user, h.txt(h.ids[0]), 4);
		await user.keyboard('/sub');
		await opened();
		await user.keyboard('{Enter}');
		await expect.poll(() => h.model.blocks().length).toBe(2);
		await focusAt(user, h.txt(h.ids[0]), 4);
		await user.keyboard('{Control>}z{/Control}');
		await expect.poll(() => h.model.block(h.ids[0])?.html).toBe('abc /sub');
		await expect.poll(() => h.model.blocks().length).toBe(1);
	});

	it('a createChild that answers null toasts and leaves the block as typed', async () => {
		// Mutation caught: no word at all (the member waits for a page that will not come); the
		// `/query` cut anyway (text lost for no page); an empty undo step recorded for the failure.
		const { ops } = stubOps(() => [], () => null);
		const h = await pageWith([{ type: 'p', html: '', indent: 0 }], ops);
		const user = userEvent.setup();
		await focusAt(user, h.txt(h.ids[0]), 0);
		await user.keyboard('/sub');
		await opened();
		await user.keyboard('{Enter}');
		await expect.poll(() => toastText()).toBe(m.toast_subpage_failed());
		expect(h.model.block(h.ids[0])?.type).toBe('p');
		expect(h.model.block(h.ids[0])?.html).toBe('/sub');
		expect(h.model.blocks()).toHaveLength(1);
		expect(gotoStub).not.toHaveBeenCalled();
	});
});

describe('link to page', () => {
	it('/link + Enter opens the picker over the standing pages; a pick puts its row here, with no navigation', async () => {
		// Mutation caught: the picker left out (a row made of no page); navigation added (the member
		// should stay and see the row); the `/query` left standing under the new row.
		const targets: PageTarget[] = [
			{ id: 't1', title: 'Alpha', icon: null, parentTitle: '' },
			{ id: 't2', title: 'Beta', icon: null, parentTitle: 'Notes' }
		];
		const { ops } = stubOps(() => [], () => null, targets);
		const h = await pageWith([{ type: 'p', html: '', indent: 0 }], ops);
		const user = userEvent.setup();
		await focusAt(user, h.txt(h.ids[0]), 0);
		await user.keyboard('/link');
		await opened();
		expect(rowLabels()).toEqual(['Link to page', 'Web bookmark']);
		await user.keyboard('{Enter}');
		await expect.poll(() => filterInput() !== null).toBe(true);
		await expect.poll(rowLabels).toEqual(['Alpha', 'Beta']);
		await user.keyboard('{Enter}'); // the first row: *Alpha*
		await expect.poll(() => h.model.block(h.ids[0])?.page).toBe('t1');
		expect(h.model.block(h.ids[0])?.type).toBe('page');
		expect(gotoStub).not.toHaveBeenCalled();
		await expect.poll(() => filterInput() === null).toBe(true);
	});

	it('the picker filters as the input is typed, and closing it without a pick leaves the text', async () => {
		// Mutation caught: the typed text left out of the filter (every page listed under a name); the
		// close without a pick cutting `/query` or making a block the member never chose.
		const targets: PageTarget[] = [
			{ id: 't1', title: 'Alpha', icon: null, parentTitle: '' },
			{ id: 't2', title: 'Beta', icon: null, parentTitle: '' }
		];
		const { ops } = stubOps(() => [], () => null, targets);
		const h = await pageWith([{ type: 'p', html: '', indent: 0 }], ops);
		const user = userEvent.setup();
		await focusAt(user, h.txt(h.ids[0]), 0);
		await user.keyboard('/link');
		await opened();
		expect(rowLabels()).toEqual(['Link to page', 'Web bookmark']);
		await user.keyboard('{Enter}');
		await expect.poll(() => filterInput() !== null).toBe(true);
		await expect.poll(rowLabels).toEqual(['Alpha', 'Beta']);
		const input = filterInput() as HTMLInputElement;
		await user.keyboard('bet'); // typed into the focused filter input
		await tick();
		await expect.poll(rowLabels).toEqual(['Beta']);
		expect(input.value).toBe('bet');
		await user.keyboard('{Escape}'); // closed without a pick: the text stands as typed
		await expect.poll(() => filterInput() === null).toBe(true);
		expect(h.model.block(h.ids[0])?.html).toBe('/link');
		expect(h.model.blocks()).toHaveLength(1);
	});

	it('a targets() answered after the editor was destroyed opens no picker', async () => {
		// Mutation caught: the `nav.alive()` check dropped from the answer — the picker would stand over a gone
		// editor, and a pick would write into a page nobody shows.
		let answer: (targets: PageTarget[]) => void = () => undefined;
		const { ops } = stubOps(() => []);
		ops.targets = () => new Promise<PageTarget[]>((resolve) => (answer = resolve));
		const h = await pageWith([{ type: 'p', html: '', indent: 0 }], ops);
		const user = userEvent.setup();
		await focusAt(user, h.txt(h.ids[0]), 0);
		await user.keyboard('/link');
		await opened();
		await user.keyboard('{Enter}');
		await closedMenu();
		const e = editors.pop() as (typeof editors)[number];
		await unmount(e.app);
		answer([{ id: 't1', title: 'Alpha', icon: null, parentTitle: '' }]);
		await new Promise((resolve) => setTimeout(resolve, 0));
		await tick();
		expect(filterInput()).toBe(null);
		expect(menuBox()).toBe(null);
		e.undo.destroy();
		e.doc.destroy();
		e.container.remove();
	});
});
