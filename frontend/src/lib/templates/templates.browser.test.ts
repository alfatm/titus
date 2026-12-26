/**
 * The Chromium project (see `vitest.config.ts`): the Templates dialog and the blank page's hint (D-050), where the
 * portal, the click and the focus are real — the dialog's two parts and its search, a page made from one of ours or a
 * built-in, a template written into a blank page, *Delete* with its *Undo*, *New template*; the hint's choices, what a
 * pick writes, and a press that leaves the caret where it was. Over a stubbed `fetch` the way `LibraryDialog`'s test
 * stubs it: the real `RpcClient` over a stand-in, `$app/navigation` mocked so `goto` is a spy, `$app/state` a plain
 * object. Each test names in a comment the mutation it catches.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { mount, unmount } from 'svelte';
import { setQueryClientContext } from '@tanstack/svelte-query';
import type { QueryClient } from '@tanstack/svelte-query';
import type { Component } from 'svelte';

import '../../app.css';
import * as m from '#lib/paraglide/messages.js';
import type { Page } from '#lib/api/generated';
import { testQueryClient } from '#lib/test-support/QueryClientWrapper.svelte';
import ToastHost from '#lib/ui/ToastHost.svelte';
import TemplateHint from './TemplateHint.svelte';
import TemplatesDialog from './TemplatesDialog.svelte';
import { closeTemplates, openTemplates, templatesDialog } from './templates-dialog.svelte';
import type { PageNow } from './templates-dialog.svelte';

const fetchStub = vi.hoisted(() => vi.fn());
const gotoStub = vi.hoisted(() => vi.fn());
const routeState = vi.hoisted(() => ({ params: {} as Record<string, string> }));

vi.mock('$app/navigation', () => ({ goto: gotoStub }));
vi.mock('$app/state', () => ({ page: routeState }));
vi.mock('#lib/api', async () => {
	const generated = await import('#lib/api/generated');
	return { api: generated.createApi(new generated.RpcClient({ fetch: fetchStub })) };
});

function envelope(body: unknown): Response {
	return { ok: true, status: 200, json: async () => body } as Response;
}

function wire(id: string, opts: { parent?: string | null; title?: string; template?: boolean } = {}): Page {
	return {
		id,
		parent_id: opts.parent ?? null,
		position: `pos-${id}`,
		template: opts.template ?? false,
		database: false,
		title: opts.title ?? id,
		icon: null,
		created_by: { id: 'm1', name: 'Ada Lovelace' },
		edited_by: { id: 'm1', name: 'Ada Lovelace' },
		created_at: '2026-12-16T08:00:00.000Z',
		edited_at: '2026-12-16T08:00:00.000Z'
	};
}

/** The workspace: *Home* with its child *Child*; one template, *Plan*, with a sub-page. */
const TREE: Page[] = [wire('p1', { title: 'Home' }), wire('p2', { parent: 'p1', title: 'Child' })];
const TEMPLATES: Page[] = [wire('t1', { title: 'Plan', template: true }), wire('s1', { parent: 't1', title: 'Notes' })];

/** The row templates the database answers, for the hint on its rows (D-060). */
let rowTemplates: Page[] = [];

/** What the next refusal answers, by path ending; empty: everything succeeds. */
const refusals = vi.hoisted(() => new Map<string, string>());

const body = (init: unknown): Record<string, unknown> =>
	JSON.parse(String((init as { body: string }).body)) as Record<string, unknown>;

/** The bodies sent to the path ending `tail`, in order. */
const sent = (tail: string): Record<string, unknown>[] =>
	fetchStub.mock.calls.filter(([url]) => String(url).endsWith(tail)).map(([, init]) => body(init));

/** The page to fill, blank and open to edits. */
const BLANK: PageNow = { blank: true, locked: false, hasIcon: false };

const frame = ((anchor: unknown, props: { client: QueryClient; component: unknown; props: Record<string, unknown> }) => {
	setQueryClientContext(props.client);
	const render = props.component as (anchor: unknown, props: Record<string, unknown>) => void;
	render(anchor, props.props);
}) as unknown as Component<{ client: QueryClient; component: unknown; props: Record<string, unknown> }>;

let apps: ReturnType<typeof mount>[] = [];
let container: HTMLElement | null = null;

const dialogEl = (): HTMLElement | null => document.querySelector<HTMLElement>('.templates-dialog');
const toastText = (): string => (document.querySelector('[data-slot="toast"]')?.textContent ?? '').trim();
const ourRows = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('.templates-dialog [data-template]')];
const builtinRows = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('.templates-dialog [data-builtin]')];
const rowTitle = (row: HTMLElement): string => (row.querySelector('.tb b')?.textContent ?? '').trim();
function button(row: HTMLElement | undefined, label: string): HTMLButtonElement {
	const found = [...(row?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find((one) => one.textContent?.trim() === label);
	if (found === undefined) throw new Error(`no button ${label}`);
	return found;
}

function mountWith(component: unknown, props: Record<string, unknown> = {}): void {
	if (container === null) throw new Error('no container');
	apps.push(mount(frame, { target: container, props: { client: testQueryClient(), component, props } }));
}

async function openDialog(...args: Parameters<typeof openTemplates>): Promise<void> {
	openTemplates(...args);
	await expect.poll(() => dialogEl() !== null).toBe(true);
	await expect.poll(() => ourRows().map(rowTitle)).toEqual(['Plan']);
}

beforeEach(() => {
	fetchStub.mockReset();
	gotoStub.mockReset();
	refusals.clear();
	rowTemplates = [];
	routeState.params = {};
	fetchStub.mockImplementation(async (url: unknown, init: unknown) => {
		const path = String(url);
		for (const [tail, code] of refusals) {
			if (path.endsWith(tail)) return envelope({ errors: [{ code, message: code }] });
		}
		if (path.endsWith('/api/pages/templates')) return envelope({ data: TEMPLATES.map((one) => ({ ...one })) });
		if (path.endsWith('/databases/row-templates')) return envelope({ data: rowTemplates.map((one) => ({ ...one })) });
		if (path.endsWith('/api/pages/tree')) return envelope({ data: TREE.map((one) => ({ ...one })) });
		if (path.endsWith('/template/page/create')) return envelope({ data: wire('made1') });
		if (path.endsWith('/page/filled/create')) return envelope({ data: wire(String(body(init).id)) });
		if (path.endsWith('/template/create')) return envelope({ data: wire('t9', { title: '', template: true }) });
		if (path.endsWith('/page/content/create')) return envelope({ data: wire(String(body(init).id)) });
		if (path.endsWith('/page/blocks/create')) return envelope({ data: { count: 3 } });
		if (path.endsWith('/page/header/set')) return envelope({ data: wire(String(body(init).id)) });
		if (path.endsWith('/page/delete')) return envelope({ data: { ...TEMPLATES[0] } });
		if (path.endsWith('/page/restore')) return envelope({ data: { ...TEMPLATES[0] } });
		throw new Error(`unexpected request: ${path}`);
	});
	container = document.createElement('div');
	document.body.append(container);
	apps = [mount(ToastHost, { target: container })];
});

afterEach(() => {
	closeTemplates();
	for (const app of apps) void unmount(app);
	apps = [];
	container?.remove();
});

describe('the templates dialog', () => {
	beforeEach(() => mountWith(TemplatesDialog));

	it('lists ours with how many pages each holds, then the built-ins, one search narrowing both', async () => {
		// Mutation caught: the sub-page listed as a template; the count leaving the sub-page out; the built-ins left
		// out of the search, or ours.
		await openDialog();
		expect(ourRows()[0]?.querySelector('small')?.textContent).toContain('2 pages');
		expect(builtinRows().map((row) => row.dataset.builtin)).toEqual(['meeting', 'todo', 'journal', 'project', 'weekly']);
		const input = document.querySelector<HTMLInputElement>('.templates-dialog .tpl-input');
		if (input === null) throw new Error('no search');
		await userEvent.type(input, 'journal');
		await expect.poll(() => builtinRows().map((row) => row.dataset.builtin)).toEqual(['journal']);
		expect(ourRows()).toHaveLength(0);
		expect(document.querySelector('.templates-dialog .tpl-empty')?.textContent?.trim()).toBe(m.tpl_no_match());
	});

	it('makes a page from ours under the page the opener named, after its last child, and opens it', async () => {
		// Mutation caught: the tick off when the opener named the page (the page made at the top level); `after_id`
		// missing, so the page stands first; the template's id not sent; the new page not opened.
		await openDialog({ kind: 'new', under: { id: 'p1', title: 'Home' } });
		expect(document.querySelector<HTMLInputElement>('.templates-dialog .tpl-under input')?.checked).toBe(true);
		await userEvent.click(button(ourRows()[0], m.tpl_create_page()));
		await expect.poll(() => sent('/template/page/create')).toEqual([{ id: 't1', parent_id: 'p1', after_id: 'p2' }]);
		await expect.poll(() => gotoStub.mock.calls.flat()).toEqual(['/p/made1']);
		await expect.poll(() => dialogEl() === null).toBe(true);
	});

	it('makes a page from a built-in in one request at the top level while the open page\'s tick stays off', async () => {
		// Mutation caught: the tick on by default for the page merely open; a built-in made by several requests, or
		// without its title, icon, date chip or the caller's own id.
		routeState.params = { id: 'p2' };
		await openDialog();
		expect(document.querySelector<HTMLInputElement>('.templates-dialog .tpl-under input')?.checked).toBe(false);
		await userEvent.click(button(builtinRows()[0], m.tpl_create_page()));
		await expect.poll(() => sent('/page/filled/create')).toHaveLength(1);
		const made = sent('/page/filled/create')[0];
		expect(made?.id).toMatch(/^[0-9a-f-]{36}$/);
		expect(made?.parent_id ?? null).toBeNull();
		expect(made?.after_id).toBe('p1');
		expect(made?.title).toBe(m.tpl_meeting());
		expect(made?.icon).toBe('📝');
		expect(JSON.stringify(made?.blocks)).toContain('data-date=');
		expect(sent('/page/blocks/create')).toHaveLength(0);
		await expect.poll(() => gotoStub.mock.calls.flat()).toEqual([`/p/${String(made?.id)}`]);
	});

	it('*Delete* sends the template to the trash with the trash\'s toast, and *Undo* brings it back', async () => {
		// Mutation caught: a template deleted some other way than the trash; the toast without *Undo*, or naming no
		// page under it; *Undo* restoring nothing.
		await openDialog();
		await userEvent.click(button(ourRows()[0], m.tpl_delete()));
		await expect.poll(() => sent('/page/delete')).toEqual([{ id: 't1' }]);
		await expect.poll(() => toastText()).toContain(m.toast_trashed_more({ title: 'Plan', n: 1 }));
		const undo = document.querySelector<HTMLElement>('.toast-act');
		if (undo === null) throw new Error('no undo');
		await userEvent.click(undo);
		await expect.poll(() => sent('/page/restore')).toEqual([{ id: 't1' }]);
	});

	it('applied to a blank page, writes ours into it, and says so when the page is no longer empty', async () => {
		// Mutation caught: `apply` making a new page instead; the page's or the template's id swapped; the refusal
		// said in generic words, or not at all.
		await openDialog({ kind: 'apply', pageId: 'p9', now: () => BLANK });
		await userEvent.click(button(ourRows()[0], m.tpl_apply()));
		await expect.poll(() => sent('/page/content/create')).toEqual([{ id: 'p9', template_id: 't1' }]);
		expect(sent('/template/page/create')).toHaveLength(0);
		refusals.set('/page/content/create', 'page_not_empty');
		await openDialog({ kind: 'apply', pageId: 'p9', now: () => BLANK });
		await userEvent.click(button(ourRows()[0], m.tpl_apply()));
		await expect.poll(() => toastText()).toBe(m.tpl_not_empty());
	});

	it('a built-in is refused by a page typed in or locked while the dialog stood open, and written into a blank one', async () => {
		// Mutation caught: the page read when the dialog opened instead of at the pick; either refusal dropped, so the
		// built-in lands after the words someone typed, or in a locked page.
		let page = BLANK;
		await openDialog({ kind: 'apply', pageId: 'p9', now: () => page });
		page = { ...BLANK, blank: false };
		await userEvent.click(button(builtinRows()[0], m.tpl_apply()));
		await expect.poll(() => toastText()).toBe(m.tpl_not_empty());
		await openDialog({ kind: 'apply', pageId: 'p9', now: () => page });
		page = { ...BLANK, locked: true };
		await userEvent.click(button(builtinRows()[0], m.tpl_apply()));
		await expect.poll(() => toastText()).toBe(m.tpl_locked());
		expect(sent('/page/blocks/create')).toHaveLength(0);
		await openDialog({ kind: 'apply', pageId: 'p9', now: () => page });
		page = BLANK;
		await userEvent.click(button(builtinRows()[0], m.tpl_apply()));
		await expect.poll(() => sent('/page/blocks/create')).toHaveLength(1);
	});

	it('*New template* makes an empty one and opens it', async () => {
		// Mutation caught: the new template copied from the open page, or not opened.
		routeState.params = { id: 'p2' };
		await openDialog();
		const make = document.querySelector<HTMLButtonElement>('.templates-dialog .tpl-new');
		if (make === null) throw new Error('no new template button');
		await userEvent.click(make);
		await expect.poll(() => sent('/template/create')).toEqual([{}]);
		await expect.poll(() => gotoStub.mock.calls.flat()).toEqual(['/p/t9']);
	});
});

describe('the blank page\'s hint', () => {
	/** A page's entry as the live view draws it: the page, its blocks, one empty block, and a focused editable. */
	function entry(): { el: HTMLElement; editable: HTMLElement } {
		const el = document.createElement('div');
		el.style.position = 'relative';
		el.innerHTML =
			'<div class="page"><div class="blocks"><div class="blk"><div contenteditable="true" class="ed"></div></div></div></div>';
		container?.append(el);
		const editable = el.querySelector<HTMLElement>('.ed');
		if (editable === null) throw new Error('no editable');
		return { el, editable };
	}
	const chips = (): HTMLButtonElement[] => [...document.querySelectorAll<HTMLButtonElement>('[data-template-hint] button')];

	it('offers ours first, then built-ins, five in all, and *More templates…* opens the dialog for this page', async () => {
		// Mutation caught: the built-ins first; more than five; *More templates…* opening the dialog to make a new page
		// rather than to fill this one.
		const { el } = entry();
		mountWith(TemplateHint, { pageId: 'p9', entry: el, now: () => BLANK });
		await expect.poll(() => chips().map((one) => one.textContent?.trim())).toEqual([
			'Plan',
			`📝 ${m.tpl_meeting()}`,
			`✅ ${m.tpl_todo()}`,
			`📔 ${m.tpl_journal()}`,
			`🚀 ${m.tpl_project()}`,
			m.tpl_more()
		]);
		await userEvent.click(chips()[5] as HTMLElement);
		expect(templatesDialog.open).toBe(true);
		expect(templatesDialog.mode).toMatchObject({ kind: 'apply', pageId: 'p9' });
	});

	it('a built-in writes its blocks with its title, and its icon only where the page has none; ours fills through the server', async () => {
		// Mutation caught: the icon set over the page's own; the title left out (an untitled page stays untitled); a
		// stored template written by the browser rather than `fillFromTemplate`.
		const { el } = entry();
		let icon = false;
		mountWith(TemplateHint, { pageId: 'p9', entry: el, now: () => ({ ...BLANK, hasIcon: icon }) });
		await expect.poll(() => chips().length).toBe(6);
		await userEvent.click(chips()[1] as HTMLElement);
		await expect.poll(() => sent('/page/header/set')).toEqual([{ id: 'p9', icon: '📝' }]);
		expect(sent('/page/blocks/create')[0]).toMatchObject({ id: 'p9', title: m.tpl_meeting() });
		icon = true;
		await userEvent.click(chips()[2] as HTMLElement);
		await expect.poll(() => sent('/page/blocks/create')).toHaveLength(2);
		expect(sent('/page/header/set')).toHaveLength(1);
		await userEvent.click(chips()[0] as HTMLElement);
		await expect.poll(() => sent('/page/content/create')).toEqual([{ id: 'p9', template_id: 't1' }]);
	});

	it('stands under the first block and leaves the caret where it was when pressed', async () => {
		// Mutation caught: the hint drawn at the page's foot (under its 40vh padding) instead of under the line; a press
		// on a chip taking the focus out of the editor.
		const { el, editable } = entry();
		mountWith(TemplateHint, { pageId: 'p9', entry: el, now: () => ({ ...BLANK, hasIcon: true }) });
		await expect.poll(() => chips().length).toBe(6);
		const hint = document.querySelector<HTMLElement>('[data-template-hint]');
		const block = el.querySelector<HTMLElement>('.blk');
		expect(Math.round(hint?.getBoundingClientRect().top ?? 0)).toBeGreaterThanOrEqual(Math.round(block?.getBoundingClientRect().bottom ?? 0));
		editable.focus();
		chips()[5]?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
		const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
		chips()[5]?.dispatchEvent(press);
		expect(press.defaultPrevented).toBe(true);
		expect(document.activeElement).toBe(editable);
	});

	it("on a row, offers its database's row templates alone, and a pick fills the row through the server", async () => {
		// Mutation caught: the page templates or the built-ins offered on a row (D-060), *More templates…* there, or a row
		// template written by the browser rather than `fillFromTemplate`.
		rowTemplates = [wire('rt1', { title: 'Bug', template: true }), wire('rt2', { title: '', template: true })];
		const { el } = entry();
		mountWith(TemplateHint, { pageId: 'r9', entry: el, database: 'db1', now: () => BLANK });
		await expect.poll(() => chips().map((one) => one.textContent?.trim())).toEqual(['Bug', m.tpl_untitled()]);
		expect(document.querySelector('[data-template-hint]')?.getAttribute('aria-label')).toBe(m.db_tpl_hint());
		expect(sent('/databases/row-templates')).toEqual([{ database_id: 'db1' }]);
		expect(sent('/api/pages/templates')).toEqual([]);
		await userEvent.click(chips()[0] as HTMLElement);
		await expect.poll(() => sent('/page/content/create')).toEqual([{ id: 'r9', template_id: 'rt1' }]);
	});

	it('on a row of a database with no row template, shows no hint', async () => {
		// Mutation caught: the hint drawn empty, or with the page templates, where the database has no row template.
		const { el } = entry();
		mountWith(TemplateHint, { pageId: 'r9', entry: el, database: 'db1', now: () => BLANK });
		await expect.poll(() => sent('/databases/row-templates')).toHaveLength(1);
		await new Promise((done) => setTimeout(done, 50));
		expect(document.querySelector('[data-template-hint]')).toBeNull();
	});
});
