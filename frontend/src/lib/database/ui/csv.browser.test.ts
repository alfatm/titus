/**
 * A database's view as a CSV in real Chromium, over the real rows' store with its calls stood in for: *Export as CSV*
 * in the view's menu writes the rows as this member sees them; *Import CSV…* asks before it makes anything, then makes
 * the new properties and the rows. Each test names the mutation it catches.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { setQueryClientContext } from '@tanstack/svelte-query';
import type { QueryClient } from '@tanstack/svelte-query';
import { mount, unmount } from 'svelte';
import type { Component } from 'svelte';
import * as Y from 'yjs';

import '../../../app.css';
import { api } from '#lib/api';
import * as m from '#lib/paraglide/messages.js';
import { provideMember } from '#lib/session/session.svelte';
import { testQueryClient } from '#lib/test-support/QueryClientWrapper.svelte';
import { DatabaseEdit } from '../edit';
import { readDatabase } from '../read';
import type { NewRow, RowsCalls } from '../rows-api';
import { unknownRows } from '../test-rows';
import { fieldOf } from '../types';
import type { Row, Value } from '../types';
import DatabaseView, { PageRows } from './DatabaseView.svelte';
import { RelatedDatabases } from '../related.svelte';

vi.mock('$app/navigation', () => ({ goto: vi.fn(async () => {}), replaceState: vi.fn(), beforeNavigate: vi.fn() }));

const toastStub = vi.hoisted(() => vi.fn());
vi.mock('#lib/ui/toast.svelte', () => ({ toast: toastStub }));

/** The system's file picker: answers the file a test hands it. */
const pickStub = vi.hoisted(() => vi.fn<(accept: string) => Promise<File | null>>());
vi.mock('#lib/editor/media/pick', () => ({ pickFile: pickStub }));

const ID = 'db-1';
const MEMBER = 'u-1';

/** A row as the store holds it. */
function stored(id: string, title: string, values: Record<string, Value> = {}, position = `a${id}`): Row {
	return {
		id,
		title,
		icon: null,
		position,
		createdBy: MEMBER,
		createdAt: '2026-12-18T00:00:00.000Z',
		editedBy: MEMBER,
		editedAt: '2026-12-18T00:00:00.000Z',
		number: null,
		values: new Map(Object.entries(values))
	};
}

/** Stand-ins of the rows' calls: `rows` read, rows made appended to it, values never answered (typed and not stored). */
function fakeCalls(rows: Row[]): RowsCalls & { made: NewRow[][] } {
	const made: NewRow[][] = [];
	return {
		made,
		read: async () => rows.map((r) => ({ ...r })),
		setValues: () => new Promise<Row>(() => {}),
		setTitle: async (_row, title) => title,
		create: async (after, given) => {
			made.push([...given]);
			const answered = given.map((r, i) => stored(r.id, r.title, Object.fromEntries(r.values), `z${made.length}-${i}`));
			rows.push(...answered);
			return answered;
		},
		trash: async () => {},
		restore: async () => {},
		copy: async () => 'copy',
		place: async () => 'p'
	};
}

/** Sets the query client and the member on context, as the shell does, and renders the view under them. */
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

function mountView(doc: Y.Doc, calls: RowsCalls, more: { readonly?: boolean; locked?: boolean } = {}): Mounted {
	vi.spyOn(api.membersservice.list, 'queryOptions').mockImplementation(() => ({
		queryKey: api.membersservice.list.queryKey(),
		queryFn: async () => [{ id: MEMBER, name: 'U' }]
	}));
	const rows = new PageRows(ID, calls);
	rows.store.ask(null);
	// a database with no relation joins nothing
	const related = new RelatedDatabases(ID, {
		page: () => {
			throw new Error('no related page');
		},
		rows: () => {
			throw new Error('no related rows');
		}
	});
	const container = document.createElement('div');
	document.body.append(container);
	const app = mount(frame, {
		target: container,
		props: { client: testQueryClient(), viewProps: { doc, id: ID, rows, related, today: new Date(2026, 11, 25, 12), ...more } }
	});
	const one = { app, container, rows };
	open.push(one);
	return one;
}

/** The downloads handed to the browser: each file's name and text. */
function downloads(): Array<{ name: string; text: Promise<string> }> {
	const got: Array<{ name: string; text: Promise<string> }> = [];
	const blobs = new Map<string, Blob>();
	vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
		const url = `blob:test/${blobs.size}`;
		blobs.set(url, blob as Blob);
		return url;
	});
	vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
		const blob = blobs.get(this.href);
		// the bytes as written: `Blob.text()` would drop the BOM
		const text = blob === undefined ? Promise.resolve('') : blob.arrayBuffer().then((bytes) => new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes));
		got.push({ name: this.download, text });
	});
	return got;
}

/** Opens the view's menu from the bar. */
async function openMenu(v: Mounted): Promise<void> {
	const button = v.container.querySelector<HTMLButtonElement>(`.db-tools button[aria-label="${m.db_view_settings()}"]`);
	button?.click();
	await expect.poll(() => menuButton(m.db_view_csv())).not.toBeNull();
}

/** A button of the view's menu by its words. */
function menuButton(words: string): HTMLButtonElement | null {
	return [...document.querySelectorAll<HTMLButtonElement>('.vm button')].find((b) => b.textContent?.trim() === words) ?? null;
}

/** A database titled *Plans* with *Notes* (text) and *Size* (number), its table named *Main*. */
function plans(): { doc: Y.Doc; notes: string; size: string } {
	const doc = new Y.Doc();
	doc.getText('title').insert(0, 'Plans');
	const edit = new DatabaseEdit(doc);
	const notes = edit.addProperty({ type: 'text', name: 'Notes' }) as string;
	const size = edit.addProperty({ type: 'number', name: 'Size' }) as string;
	const view = readDatabase(doc).views[0];
	edit.renameView(view.id, 'Main');
	return { doc, notes, size };
}

afterEach(async () => {
	while (open.length > 0) {
		const one = open.pop() as Mounted;
		await unmount(one.app);
		one.container.remove();
		one.rows.destroy();
	}
	vi.restoreAllMocks();
	toastStub.mockReset();
	pickStub.mockReset();
	localStorage.clear();
});

describe('Export as CSV', () => {
	it('writes the rows as searched and sorted here, the shown columns in their order, and what is typed and not stored', async () => {
		// Mutation: every row written (the search unread), the rows' own order written instead of the view's sort, a
		// hidden column written, a cell read from the server's copy instead of the store (the typed value missing), the
		// file not named by the database and the view.
		const { doc, notes, size } = plans();
		const edit = new DatabaseEdit(doc);
		const viewId = readDatabase(doc).views[0].id;
		edit.setHidden(viewId, size, true);
		edit.saveFilters(viewId, null, [{ prop: 'title', desc: true }]);
		const rows = [stored('r1', 'Alpha one', { [notes]: { text: 'first' } }), stored('r2', 'Beta'), stored('r3', 'Alpha two', { [notes]: { text: 'third' } })];
		const v = mountView(doc, fakeCalls(rows));
		await expect.poll(() => v.container.querySelectorAll('[role="row"][data-row]').length).toBe(3);
		const notesField = fieldOf(readDatabase(doc), notes);
		if (notesField === undefined) throw new Error('no Notes');
		v.rows.store.set([{ row: 'r3', field: notesField, value: { text: 'typed' } }], unknownRows);
		const search = v.container.querySelector<HTMLInputElement>('.db-search');
		if (search === null) throw new Error('no search box');
		// the box stands folded behind its mark: typed into as the member's keys would
		search.value = 'alpha';
		search.dispatchEvent(new Event('input', { bubbles: true }));
		const got = downloads();
		await openMenu(v);
		menuButton(m.db_view_csv())?.click();
		await expect.poll(() => got.length).toBe(1);
		expect(got[0].name).toBe('Plans – Main.csv');
		expect(await got[0].text).toBe('\uFEFFTitle,Notes\r\nAlpha two,typed\r\nAlpha one,first');
	});

	it('writes a grouped view group after group, and is there in the trash', async () => {
		// Mutation: a grouped view written in the rows' own order, or the entry left out of a view read from the trash.
		const { doc } = plans();
		const edit = new DatabaseEdit(doc);
		const kind = edit.addProperty({ type: 'select', name: 'Kind' }) as string;
		const late = edit.addOption(kind, 'Late') as string;
		const soon = edit.addOption(kind, 'Soon') as string;
		const viewId = readDatabase(doc).views[0].id;
		edit.setGroup(viewId, kind);
		for (const prop of readDatabase(doc).properties) if (prop.id !== kind) edit.setHidden(viewId, prop.id, true);
		const rows = [stored('r1', 'B', { [kind]: { options: [soon] } }), stored('r2', 'A', { [kind]: { options: [late] } }), stored('r3', 'C')];
		const v = mountView(doc, fakeCalls(rows), { readonly: true });
		await expect.poll(() => v.container.querySelectorAll('[role="row"][data-row]').length).toBe(3);
		const got = downloads();
		await openMenu(v);
		expect(menuButton(m.db_view_csv_import())).toBeNull();
		menuButton(m.db_view_csv())?.click();
		await expect.poll(() => got.length).toBe(1);
		expect(await got[0].text).toBe('\uFEFFTitle,Kind\r\nC,\r\nA,Late\r\nB,Soon');
	});
});

/** The dialog *Import CSV…* opens, once it stands. */
const dialog = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-csv-into]');

/** A button of the dialog by its words. */
function dialogButton(words: string): HTMLButtonElement | null {
	return [...(dialog()?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find((b) => b.textContent?.trim() === words) ?? null;
}

/** The select of the dialog's column `i`. */
function columnSelect(i: number): HTMLSelectElement | null {
	return dialog()?.querySelector<HTMLSelectElement>(`[data-csv-column="${i}"] select`) ?? null;
}

/** `select` set to `value` as the member's choice sets it. */
function choose(select: HTMLSelectElement | null, value: string): void {
	if (select === null) throw new Error('no select');
	select.value = value;
	select.dispatchEvent(new Event('change', { bubbles: true }));
}

/** *Import CSV…* pressed in the view's menu, the picker answering `file`. */
async function importFile(v: Mounted, file: File): Promise<void> {
	pickStub.mockResolvedValue(file);
	await openMenu(v);
	menuButton(m.db_view_csv_import())?.click();
}

describe('Import CSV…', () => {
	it('asks first, then makes the new property once and the rows after the last one with their values', async () => {
		// Mutation: rows made before the member answered, a new property made twice or not at all, rows' values naming
		// the ids the file's read drew instead of the database's, rows placed first instead of after the last row, the
		// dialog left open, the rows unsaid.
		const { doc, notes } = plans();
		const calls = fakeCalls([stored('r1', 'Old')]);
		const v = mountView(doc, calls);
		await expect.poll(() => v.container.querySelectorAll('[role="row"][data-row]').length).toBe(1);
		await importFile(v, new File(['Name,Notes,Phase\nOne,first,Early\nTwo,second,Late\nThree,,Early\n'], 'more.csv'));
		await expect.poll(dialog).not.toBeNull();
		expect(pickStub).toHaveBeenCalledWith('.csv,.tsv');
		const shown = dialog()?.textContent ?? '';
		expect(shown).toContain('more.csv');
		expect(dialog()?.querySelector('[data-csv-rows]')?.textContent).toBe(m.db_csv_rows({ n: 3 }));
		expect(columnSelect(1)?.value).toBe(notes);
		expect(dialog()?.querySelector('[data-csv-new]')?.textContent).toContain('Phase');
		expect(shown).toContain(m.db_csv_no_undo());
		expect(calls.made).toEqual([]);
		expect(readDatabase(doc).properties.map((p) => p.name)).toEqual(['Notes', 'Size']);

		dialogButton(m.db_csv_import())?.click();
		await expect.poll(dialog).toBeNull();
		await expect.poll(() => calls.made.length).toBe(1);
		const phase = readDatabase(doc).properties.filter((p) => p.name === 'Phase');
		expect(phase).toHaveLength(1);
		const [made] = calls.made;
		expect(made.map((r) => r.title)).toEqual(['One', 'Two', 'Three']);
		expect(made[0].values.get(notes)).toEqual({ text: 'first' });
		const early = phase[0].options.find((o) => o.name === 'Early')?.id;
		expect(made[0].values.get(phase[0].id)).toEqual({ options: [early] });
		expect(made[2].values.get(phase[0].id)).toEqual({ options: [early] });
		await expect.poll(() => v.container.querySelectorAll('[role="row"][data-row]').length).toBe(4);
		expect(v.container.querySelector('[role="row"][data-row]')?.getAttribute('data-row')).toBe('r1');
		expect(toastStub).toHaveBeenCalledWith(m.db_csv_added({ n: 3 }));
	});

	it('follows the database while it asks: a property another member made meanwhile is filled, not made again', async () => {
		// Mutation: the file read against the database once, as it was picked — *Import* would make a second *Owner*.
		const { doc, notes } = plans();
		const calls = fakeCalls([]);
		const v = mountView(doc, calls);
		await expect.poll(() => v.rows.store.loaded).toBe(true);
		await importFile(v, new File(['Name,Notes,Owner\nBeta,hi,Ann\n'], 'more.csv'));
		await expect.poll(() => dialog()?.querySelector('[data-csv-new]')?.textContent ?? '').toContain('Owner');

		const owner = new DatabaseEdit(doc).addProperty({ type: 'text', name: 'Owner' }) as string;
		await expect.poll(() => dialog()?.querySelector('[data-csv-new]') ?? null).toBeNull();
		expect(columnSelect(2)?.value).toBe(owner);
		dialogButton(m.db_csv_import())?.click();
		await expect.poll(() => calls.made.length).toBe(1);
		expect(readDatabase(doc).properties.filter((p) => p.name === 'Owner')).toHaveLength(1);
		expect([...calls.made[0][0].values]).toEqual([
			[notes, { text: 'hi' }],
			[owner, { text: 'Ann' }]
		]);
	});

	it('writes nothing on Cancel', async () => {
		// Mutation: the properties or the rows made before *Import*, or *Cancel* taken for it.
		const { doc } = plans();
		const calls = fakeCalls([]);
		const v = mountView(doc, calls);
		await expect.poll(() => v.rows.store.loaded).toBe(true);
		let writes = 0;
		doc.on('afterTransaction', () => (writes += 1));
		await importFile(v, new File(['Name,Phase\nOne,Early\n'], 'one.csv'));
		await expect.poll(dialog).not.toBeNull();
		dialogButton(m.db_csv_cancel())?.click();
		await expect.poll(dialog).toBeNull();
		expect(writes).toBe(0);
		expect(calls.made).toEqual([]);
		expect(toastStub).not.toHaveBeenCalled();
	});

	it('says a file with nothing in it and opens no dialog; with names and no row, Import stands disabled and says why', async () => {
		// Mutation: an empty file taken on to an empty dialog, or unsaid; *Import* pressable with no row to add (a call of
		// none, refused by the server).
		const { doc } = plans();
		const calls = fakeCalls([]);
		const v = mountView(doc, calls);
		await expect.poll(() => v.rows.store.loaded).toBe(true);
		await importFile(v, new File([''], 'blank.csv'));
		await expect.poll(() => toastStub.mock.calls.length).toBe(1);
		expect(toastStub).toHaveBeenCalledWith(m.db_csv_empty({ name: 'blank.csv' }));
		expect(dialog()).toBeNull();

		await importFile(v, new File(['Name,Notes\n'], 'head.csv'));
		await expect.poll(dialog).not.toBeNull();
		const button = dialogButton(m.db_csv_import());
		expect(button?.disabled).toBe(true);
		expect(dialog()?.querySelector('[role="alert"]')?.textContent).toBe(m.db_csv_no_rows());
		dialogButton(m.db_csv_cancel())?.click();
		await expect.poll(dialog).toBeNull();
		expect(calls.made).toEqual([]);
	});
});

describe('Import CSV… as chosen', () => {
	it('sends a column to the property the member picks, and makes no property of it', async () => {
		// Mutation: the pick not handed back (the column made a new property by its name), or the plan not worked out
		// again from it.
		const { doc, notes } = plans();
		const calls = fakeCalls([]);
		const v = mountView(doc, calls);
		await expect.poll(() => v.rows.store.loaded).toBe(true);
		await importFile(v, new File(['Name,Remark\nOne,hello\n'], 'one.csv'));
		await expect.poll(() => columnSelect(1)?.value ?? null).toBe('+');
		expect(dialog()?.querySelector('[data-csv-new]')?.textContent).toContain('Remark');
		choose(columnSelect(1), notes);
		await expect.poll(() => dialog()?.querySelector('[data-csv-new]') ?? null).toBeNull();
		dialogButton(m.db_csv_import())?.click();
		await expect.poll(() => calls.made.length).toBe(1);
		expect(readDatabase(doc).properties.map((p) => p.name)).toEqual(['Notes', 'Size']);
		expect([...calls.made[0][0].values]).toEqual([[notes, { text: 'hello' }]]);
	});

	it('refuses two columns on one property, says it at both, and keeps Import disabled', async () => {
		// Mutation: the clash said at one column only, or *Import* left pressable (the later column's cells kept unsaid).
		const { doc, notes } = plans();
		const calls = fakeCalls([]);
		const v = mountView(doc, calls);
		await expect.poll(() => v.rows.store.loaded).toBe(true);
		await importFile(v, new File(['Name,Notes,Other\nOne,a,b\n'], 'two.csv'));
		await expect.poll(() => columnSelect(2)).not.toBeNull();
		choose(columnSelect(2), notes);
		const said = m.db_csv_clash({ property: 'Notes' });
		await expect.poll(() => [...(dialog()?.querySelectorAll('[data-csv-columns] li.clash') ?? [])].map((li) => li.textContent?.includes(said))).toEqual([true, true]);
		expect(columnSelect(1)?.getAttribute('aria-invalid')).toBe('true');
		expect(dialogButton(m.db_csv_import())?.disabled).toBe(true);
		expect(dialog()?.querySelector('[role="alert"]')?.textContent).toBe(m.db_csv_clash_why());
		dialogButton(m.db_csv_cancel())?.click();
		await expect.poll(dialog).toBeNull();
		expect(calls.made).toEqual([]);
	});

	it('merged by the title: updates the row matched, leaves a value under an empty cell, adds the rest, counts them, and Ctrl+Z brings the cells back', async () => {
		// Mutation: a matched line added as a row, an empty cell clearing the row's value, the counts unsaid, the updated
		// cells left out of the step Ctrl+Z takes back.
		const { doc, notes, size } = plans();
		const calls = fakeCalls([stored('r1', 'Alpha', { [notes]: { text: 'old' }, [size]: { number: 3 } }), stored('r2', 'Beta', { [size]: { number: 5 } })]);
		const v = mountView(doc, calls);
		await expect.poll(() => v.container.querySelectorAll('[role="row"][data-row]').length).toBe(2);
		await importFile(v, new File(['Name,Notes,Size\nalpha,new,\nGamma,g,1\nBeta,,5\n'], 'merge.csv'));
		await expect.poll(() => dialog()?.querySelector<HTMLInputElement>('[data-csv-way="merge"]') ?? null).not.toBeNull();
		dialog()?.querySelector<HTMLInputElement>('[data-csv-way="merge"]')?.click();
		await expect.poll(() => dialog()?.querySelector('[data-csv-updated]')?.textContent ?? '').toBe(m.db_csv_updated({ n: 1 }));
		expect(dialog()?.querySelector<HTMLSelectElement>('[data-csv-key]')?.value).toBe('title');
		expect(dialog()?.querySelector('[data-csv-rows]')?.textContent).toBe(m.db_csv_rows({ n: 1 }));
		expect(dialog()?.querySelector('[data-csv-unchanged]')?.textContent).toBe(m.db_csv_unchanged({ n: 1 }));
		expect(dialog()?.textContent).toContain(m.db_csv_empty_keeps());

		dialogButton(m.db_csv_import())?.click();
		await expect.poll(() => calls.made.length).toBe(1);
		expect(calls.made[0].map((r) => r.title)).toEqual(['Gamma']);
		expect(v.rows.store.stored('r1', notes)).toEqual({ text: 'new' });
		expect(v.rows.store.stored('r1', size)).toEqual({ number: 3 });
		expect(v.rows.store.stored('r1', 'title')).toEqual({ text: 'Alpha' });
		expect(toastStub).toHaveBeenCalledWith(m.db_csv_merged({ added: 1, updated: 1 }));

		v.container.querySelector('.db')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }));
		await expect.poll(() => v.rows.store.stored('r1', notes)).toEqual({ text: 'old' });
		expect(v.rows.store.stored('r1', size)).toEqual({ number: 3 });
	});
});

describe('Import CSV… before the rows are read', () => {
	it('waits with a word and matches nothing until every row is read', async () => {
		// Mutation: a plan worked out against half the rows (a line matched nowhere added as a row), or *Import* pressable
		// meanwhile.
		const { doc } = plans();
		const calls = { ...fakeCalls([]), read: () => new Promise<Row[]>(() => {}) };
		const v = mountView(doc, calls);
		await expect.poll(() => v.container.querySelector('.db-tools') ?? null).not.toBeNull();
		await importFile(v, new File(['Name\nOne\n'], 'one.csv'));
		await expect.poll(() => dialog()?.querySelector('[data-csv-reading]')?.textContent ?? '').toBe(m.db_csv_reading());
		expect(dialog()?.querySelector('[data-csv-rows]')).toBeNull();
		expect(dialogButton(m.db_csv_import())?.disabled).toBe(true);
	});
});
