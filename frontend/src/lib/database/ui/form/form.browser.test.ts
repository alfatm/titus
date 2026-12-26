/**
 * A form (D-067) in real Chromium over the real rows' store with its calls stood in for: a form built (a question
 * added, worded, dragged), filled in and submitted into one row with the default template's rest and no filter's value,
 * a required answer missing, a refusal tried again without a second row, a file asked and uploaded into the row once it
 * stands, the draft over a remount, and full screen left by Escape. Each test names the mutation it catches.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { setQueryClientContext } from '@tanstack/svelte-query';
import type { QueryClient } from '@tanstack/svelte-query';
import { flushSync, mount, unmount } from 'svelte';
import type { Component } from 'svelte';
import * as Y from 'yjs';

import '../../../../app.css';
import { api } from '#lib/api';
import { RpcError } from '#lib/api/generated';
import type { Page } from '#lib/api/generated';
import type { UploadedAsset } from '#lib/editor/media/upload';
import * as m from '#lib/paraglide/messages.js';
import { provideMember } from '#lib/session/session.svelte';
import { testQueryClient } from '#lib/test-support/QueryClientWrapper.svelte';
import { closeMenu, menuState } from '#lib/ui/menu-state.svelte';
import type { MenuItemData } from '#lib/ui/menu';
import { DatabaseEdit } from '../../edit';
import { formOf } from '../../form';
import { readDatabase } from '../../read';
import { RelatedDatabases } from '../../related.svelte';
import type { NewRow, RowsCalls } from '../../rows-api';
import { TITLE } from '../../types';
import type { Row } from '../../types';
import DatabaseView, { PageRows } from '../DatabaseView.svelte';

vi.mock('$app/navigation', () => ({ goto: vi.fn(async () => {}), replaceState: vi.fn(), beforeNavigate: vi.fn() }));
const toastStub = vi.hoisted(() => vi.fn());
vi.mock('#lib/ui/toast.svelte', () => ({ toast: toastStub }));
const openInPanel = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('#lib/shell/row-panel.svelte', async (importOriginal) => ({ ...(await importOriginal<typeof import('#lib/shell/row-panel.svelte')>()), openInPanel }));
const uploadAsset = vi.hoisted(() => vi.fn<(file: File, signal?: AbortSignal) => Promise<UploadedAsset>>());
vi.mock('#lib/editor/media/upload', () => ({ uploadAsset, uploadLimit: vi.fn(async () => 1024) }));

const ID = '11111111-1111-4111-8111-1111111111db';
const MEMBER = 'u-1';
const TEMPLATE = '11111111-1111-4111-8111-1111111111b1';
const ASSET = `asset:${'a'.repeat(64)}`;

function stored(id: string, title: string): Row {
	return {
		id,
		title,
		icon: null,
		position: `a${id}`,
		createdBy: MEMBER,
		createdAt: '2026-12-18T00:00:00.000Z',
		editedBy: MEMBER,
		editedAt: '2026-12-18T00:00:00.000Z',
		number: null,
		values: new Map()
	};
}

function template(): Page {
	return {
		id: TEMPLATE,
		position: 'a0',
		title: 'Bug report',
		icon: null,
		template: true,
		template_of: ID,
		database: false,
		created_by: { id: MEMBER, name: 'U' },
		created_at: '2026-12-26T00:00:00.000Z',
		edited_by: { id: MEMBER, name: 'U' },
		edited_at: '2026-12-26T00:00:00.000Z'
	};
}

/** Stand-ins of the rows' calls, each creation recorded; `refuse` creations are refused first. */
function fakeCalls(rows: Row[], refuse = 0) {
	const seen = { created: [] as NewRow[], fromTemplate: [] as Array<{ row: NewRow; template: string }>, values: [] as Array<[string, string]> };
	let refusals = refuse;
	const calls: RowsCalls = {
		read: async () => rows.map((r) => ({ ...r })),
		setValues: async (row, values) => {
			for (const [prop] of values) seen.values.push([row, prop]);
			return stored(row, '');
		},
		setTitle: async (_row, title) => title,
		create: async (_after, made) => {
			seen.created.push(...made);
			if (refusals > 0) {
				refusals--;
				throw new RpcError(409, [{ code: 'database_full' }]);
			}
			return made.map((one) => stored(one.id, one.title));
		},
		createFromTemplate: async (_after, row, tpl) => {
			seen.fromTemplate.push({ row, template: tpl });
			return stored(row.id, row.title);
		},
		trash: async () => {},
		restore: async () => {},
		copy: async (row) => `${row}-copy`,
		place: async () => 'p'
	};
	return { calls, seen };
}

const frame = ((anchor: unknown, props: { client: QueryClient; viewProps: Record<string, unknown> }) => {
	setQueryClientContext(props.client);
	provideMember(() => ({ id: MEMBER, name: 'U' }));
	(DatabaseView as unknown as (anchor: unknown, props: Record<string, never>) => void)(anchor, props.viewProps as Record<string, never>);
}) as unknown as Component<{ client: QueryClient; viewProps: Record<string, unknown> }>;

interface Mounted {
	app: ReturnType<typeof mount>;
	container: HTMLElement;
	rows: PageRows;
}

const open: Mounted[] = [];

function mountView(doc: Y.Doc, calls: RowsCalls, templates: Page[] = []): Mounted {
	vi.spyOn(api.membersservice.list, 'queryOptions').mockImplementation(() => ({
		queryKey: api.membersservice.list.queryKey(),
		queryFn: async () => [{ id: MEMBER, name: 'U' }]
	}));
	vi.spyOn(api.databasesservice.rowTemplates, 'queryOptions').mockImplementation((input) => ({
		queryKey: api.databasesservice.rowTemplates.queryKey(input),
		queryFn: async () => templates.map((one) => ({ ...one }))
	}));
	const rows = new PageRows(ID, calls);
	const related = new RelatedDatabases(ID, {
		page: () => {
			throw new Error('no related page');
		},
		rows: () => {
			throw new Error('no related rows');
		}
	});
	rows.store.ask(null);
	const container = document.createElement('div');
	container.style.cssText = 'width:900px;padding-left:60px';
	document.body.append(container);
	const app = mount(frame, { target: container, props: { client: testQueryClient(), viewProps: { doc, id: ID, rows, related, today: new Date(2026, 11, 25, 12) } } });
	const one = { app, container, rows };
	open.push(one);
	return one;
}

async function unmountOne(v: Mounted): Promise<void> {
	await unmount(v.app);
	open.splice(open.indexOf(v), 1);
	v.container.remove();
	v.rows.destroy();
}

/** A database whose only view is a form, with a text *Notes* and a select *Kind*. */
function intake() {
	const doc = new Y.Doc();
	const edit = new DatabaseEdit(doc);
	const notes = edit.addProperty({ type: 'text', name: 'Notes' }) as string;
	const kind = edit.addProperty({ type: 'select', name: 'Kind' }) as string;
	const bug = edit.addOption(kind, 'Bug') as string;
	const view = edit.addView('form', '') as string;
	edit.deleteView(readDatabase(doc).views.find((one) => one.id !== view)?.id ?? '');
	return { doc, edit, notes, kind, bug, view };
}

const q = (v: Mounted, prop: string): HTMLElement | null => v.container.querySelector<HTMLElement>(`[data-form-question="${prop}"]`);
const built = (v: Mounted): string[] => [...v.container.querySelectorAll<HTMLElement>('[data-form-q]')].map((el) => el.dataset.formQ ?? '');

function type(el: HTMLInputElement | HTMLTextAreaElement, text: string): void {
	el.value = text;
	el.dispatchEvent(new Event('input', { bubbles: true }));
	flushSync();
}

function commit(el: HTMLInputElement | HTMLTextAreaElement, text: string): void {
	el.value = text;
	el.dispatchEvent(new Event('change', { bubbles: true }));
	flushSync();
}

function fillIn(v: Mounted): void {
	v.container.querySelector<HTMLButtonElement>('[data-form-mode="fill"]')?.click();
	flushSync();
}

async function menuRow(label: string): Promise<MenuItemData> {
	await expect.poll(() => menuState.entries.some((e) => 'label' in e && e.label === label)).toBe(true);
	return menuState.entries.find((e) => 'label' in e && e.label === label) as MenuItemData;
}

afterEach(async () => {
	closeMenu();
	while (open.length > 0) await unmountOne(open[open.length - 1]);
	vi.restoreAllMocks();
	toastStub.mockReset();
	openInPanel.mockClear();
	uploadAsset.mockReset();
	localStorage.clear();
});

describe('a form built', () => {
	it('opens on Edit form while nothing is stored, adds a question, words it and drags it, each change one step of Ctrl+Z', async () => {
		// Mutation: *Fill in* shown first on a form never saved, *+ Add question* offering a question asked already, the
		// words not written, a drag not moving the question, a change not taken back by Ctrl+Z.
		const fresh = intake();
		const v = mountView(fresh.doc, fakeCalls([]).calls);
		await expect.poll(() => built(v)).toEqual([TITLE, fresh.notes, fresh.kind]);
		fresh.edit.removeQuestion(fresh.view, fresh.kind);
		await expect.poll(() => built(v)).toEqual([TITLE, fresh.notes]);
		v.container.querySelector<HTMLButtonElement>('[data-form-add]')?.click();
		flushSync();
		await menuRow(m.db_form_add_new());
		expect(menuState.entries.some((e) => 'label' in e && e.label === 'Notes')).toBe(false);
		(await menuRow('Kind')).action?.();
		await expect.poll(() => built(v)).toEqual([TITLE, fresh.notes, fresh.kind]);

		const label = v.container.querySelector<HTMLInputElement>(`[data-form-q="${fresh.kind}"] [data-form-label]`) as HTMLInputElement;
		commit(label, 'What kind of thing?');
		expect(formOf(readDatabase(fresh.doc).views[0]?.form, readDatabase(fresh.doc)).questions[2]?.label).toBe('What kind of thing?');

		// the grip of *Kind* dragged above the title
		const rowsEl = [...v.container.querySelectorAll<HTMLElement>('[data-form-q]')];
		const grip = rowsEl[2]?.querySelector<HTMLElement>('.grip') as HTMLElement;
		const top = rowsEl[0]?.getBoundingClientRect() as DOMRect;
		grip.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 10, clientY: 500 }));
		window.dispatchEvent(new PointerEvent('pointermove', { clientX: 10, clientY: top.top + 2 }));
		window.dispatchEvent(new PointerEvent('pointerup', { clientX: 10, clientY: top.top + 2 }));
		await expect.poll(() => built(v)).toEqual([fresh.kind, TITLE, fresh.notes]);

		v.container.querySelector('.db')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
		await expect.poll(() => built(v)).toEqual([TITLE, fresh.notes, fresh.kind]);
	});
});

describe('a form filled in', () => {
	it('submits one row from the default template with the answers, not the filter’s values, and says so', async () => {
		// Mutation: the row made empty while a default template stands, the filter's value written into it, an answer left
		// out, two rows for one press, the answers left on the screen once the row stands.
		const t = intake();
		t.edit.setRowTemplate(TEMPLATE);
		t.edit.saveFilters(t.view, { op: 'and', items: [{ prop: t.notes, is: 'contains', value: 'zzz' }] }, []);
		const { calls, seen } = fakeCalls([stored('r1', 'Old')]);
		const v = mountView(t.doc, calls, [template()]);
		await expect.poll(() => v.container.querySelector('[data-form-count]')?.textContent).toBe(m.db_form_responses({ n: 1 }));
		fillIn(v);
		type(q(v, TITLE)?.querySelector('input') as HTMLInputElement, 'Printer jams');
		q(v, t.kind)?.querySelector<HTMLButtonElement>(`[data-form-option="${t.bug}"]`)?.click();
		flushSync();
		// the default template is read before the row is made from it
		await expect.poll(() => v.container.querySelector('[data-form-submit]')).not.toBeNull();
		await new Promise((done) => setTimeout(done, 50));
		v.container.querySelector<HTMLButtonElement>('[data-form-submit]')?.click();
		v.container.querySelector<HTMLButtonElement>('[data-form-submit]')?.click();
		await expect.poll(() => v.container.querySelector('[data-form-done]')).not.toBeNull();
		expect(seen.created).toEqual([]);
		expect(seen.fromTemplate).toHaveLength(1);
		expect(seen.fromTemplate[0].template).toBe(TEMPLATE);
		expect([...seen.fromTemplate[0].row.values]).toEqual([[t.kind, { options: [t.bug] }]]);
		await expect.poll(() => v.container.querySelector('[data-form-count]')?.textContent).toBe(m.db_form_responses({ n: 2 }));
		v.container.querySelector<HTMLButtonElement>('[data-form-open-row]')?.click();
		expect(openInPanel).toHaveBeenCalledWith(ID, seen.fromTemplate[0].row.id, expect.anything());
		v.container.querySelector<HTMLButtonElement>('[data-form-again]')?.click();
		flushSync();
		expect((q(v, TITLE)?.querySelector('input') as HTMLInputElement).value).toBe('');
	});

	it('runs the automations of a row added over the answers', async () => {
		// Mutation: a submitted form not counted as a row added, or the answers losing what no automation sets.
		const t = intake();
		const urgent = t.edit.addOption(t.kind, 'Urgent') as string;
		t.edit.addAutomation('New', t.kind, { value: { options: [urgent] } });
		const { calls, seen } = fakeCalls([]);
		const v = mountView(t.doc, calls);
		await expect.poll(() => v.container.querySelector('[data-form-mode]')).not.toBeNull();
		fillIn(v);
		type(q(v, TITLE)?.querySelector('input') as HTMLInputElement, 'Printer jams');
		type(q(v, t.notes)?.querySelector('textarea') as HTMLTextAreaElement, 'Since Monday');
		q(v, t.kind)?.querySelector<HTMLButtonElement>(`[data-form-option="${t.bug}"]`)?.click();
		flushSync();
		v.container.querySelector<HTMLButtonElement>('[data-form-submit]')?.click();
		await expect.poll(() => seen.created).toHaveLength(1);
		expect(new Map(seen.created[0].values)).toEqual(
			new Map<string, unknown>([
				[t.notes, { text: 'Since Monday' }],
				[t.kind, { options: [urgent] }]
			])
		);
	});

	it('says a required answer missing at its question and focuses it, sending nothing', async () => {
		// Mutation: a form sent with its required title empty, the fault said nowhere or not tied to its field, the focus
		// left on *Submit*.
		const t = intake();
		t.edit.setQuestion(t.view, t.notes, { required: true });
		const { calls, seen } = fakeCalls([]);
		const v = mountView(t.doc, calls);
		await expect.poll(() => q(v, TITLE)).not.toBeNull();
		type(q(v, t.notes)?.querySelector('textarea') as HTMLTextAreaElement, 'Some notes');
		v.container.querySelector<HTMLButtonElement>('[data-form-submit]')?.click();
		await expect.poll(() => q(v, TITLE)?.querySelector('[data-form-fault]')?.textContent).toBe(m.db_form_required_missing());
		expect(q(v, t.notes)?.querySelector('[data-form-fault]')).toBeNull();
		const input = q(v, TITLE)?.querySelector('input') as HTMLInputElement;
		expect(document.activeElement).toBe(input);
		expect(input.getAttribute('aria-describedby')).toContain(q(v, TITLE)?.querySelector('[data-form-fault]')?.id ?? 'none');
		await new Promise((done) => setTimeout(done, 50));
		expect(seen.created).toEqual([]);
	});

	it('keeps the answers when the row is refused, and Try again sends that same row', async () => {
		// Mutation: the answers cleared by a refusal, the refusal said nowhere on the form, *Try again* drawing a new id
		// (a second row if the first was made after all).
		const t = intake();
		t.edit.setQuestion(t.view, t.notes, { desc: 'Anything else' });
		const { calls, seen } = fakeCalls([], 1);
		const v = mountView(t.doc, calls);
		await expect.poll(() => q(v, TITLE)).not.toBeNull();
		type(q(v, TITLE)?.querySelector('input') as HTMLInputElement, 'Printer jams');
		v.container.querySelector<HTMLButtonElement>('[data-form-submit]')?.click();
		await expect.poll(() => v.container.querySelector('[data-form-refused]')).not.toBeNull();
		expect((q(v, TITLE)?.querySelector('input') as HTMLInputElement).value).toBe('Printer jams');
		v.container.querySelector<HTMLButtonElement>('[data-form-retry]')?.click();
		await expect.poll(() => v.container.querySelector('[data-form-done]')).not.toBeNull();
		expect(seen.created).toHaveLength(2);
		expect(seen.created[1].id).toBe(seen.created[0].id);
		expect(v.rows.store.rows.map((row) => row.id)).toEqual([seen.created[0].id]);
	});

	it('holds a file asked until the row stands, then uploads it into the row', async () => {
		// Mutation: a file uploaded before the row stands (lost if it is refused), never uploaded, or into another cell.
		const t = intake();
		const scans = t.edit.newQuestion(t.view, 'files', 'Scans') as string;
		const { calls, seen } = fakeCalls([]);
		uploadAsset.mockResolvedValue({ src: ASSET, size: 1, mediaType: 'image/png' });
		const v = mountView(t.doc, calls);
		await expect.poll(() => q(v, scans)).not.toBeNull();
		type(q(v, TITLE)?.querySelector('input') as HTMLInputElement, 'Scanned');
		const data = new DataTransfer();
		data.items.add(new File(['png'], 'scan.png', { type: 'image/png' }));
		q(v, scans)?.querySelector('.fm-pick')?.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }));
		flushSync();
		await expect.poll(() => q(v, scans)?.querySelector('[data-form-held]')?.textContent?.trim()).toBe('scan.png');
		expect(uploadAsset).not.toHaveBeenCalled();
		v.container.querySelector<HTMLButtonElement>('[data-form-submit]')?.click();
		await expect.poll(() => uploadAsset.mock.calls.length).toBe(1);
		const row = seen.created[0].id;
		await expect.poll(() => seen.values).toContainEqual([row, scans]);
	});

	it('keeps the draft over a remount and says the files it could not keep', async () => {
		// Mutation: answers lost when the view is drawn anew, files claimed kept, *Clear* leaving the draft.
		const t = intake();
		const scans = t.edit.newQuestion(t.view, 'files', 'Scans') as string;
		const first = mountView(t.doc, fakeCalls([]).calls);
		await expect.poll(() => q(first, TITLE)).not.toBeNull();
		type(q(first, TITLE)?.querySelector('input') as HTMLInputElement, 'Half typed');
		const data = new DataTransfer();
		data.items.add(new File(['png'], 'scan.png', { type: 'image/png' }));
		q(first, scans)?.querySelector('.fm-pick')?.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }));
		flushSync();
		await unmountOne(first);
		const again = mountView(t.doc, fakeCalls([]).calls);
		await expect.poll(() => (q(again, TITLE)?.querySelector('input') as HTMLInputElement | null)?.value).toBe('Half typed');
		expect(q(again, scans)?.querySelector('[data-form-dropped]')?.textContent).toBe(m.db_form_files_dropped({ n: 1 }));
		again.container.querySelector<HTMLButtonElement>('[data-form-clear]')?.click();
		flushSync();
		expect((q(again, TITLE)?.querySelector('input') as HTMLInputElement).value).toBe('');
		expect(Object.keys(localStorage).some((key) => key.startsWith('titus:db-form:'))).toBe(false);
	});

	it('fills in full screen, and Escape leaves it with the draft kept', async () => {
		// Mutation: full screen drawing no form, Escape not closing it, the draft typed there lost on leaving.
		const t = intake();
		t.edit.setQuestion(t.view, t.notes, { desc: 'Anything else' });
		const v = mountView(t.doc, fakeCalls([]).calls);
		await expect.poll(() => q(v, TITLE)).not.toBeNull();
		v.container.querySelector<HTMLButtonElement>('[data-form-full]')?.click();
		const dialog = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-form-dialog]');
		await expect.poll(() => dialog()?.querySelector(`[data-form-question="${TITLE}"] input`)).not.toBeNull();
		await expect.poll(() => document.activeElement).toBe(dialog()?.querySelector(`[data-form-question="${TITLE}"] input`));
		type(document.activeElement as HTMLInputElement, 'From full screen');
		(document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
		flushSync();
		expect(dialog()).toBeNull();
		await expect.poll(() => (q(v, TITLE)?.querySelector('input') as HTMLInputElement | null)?.value).toBe('From full screen');
	});
});
