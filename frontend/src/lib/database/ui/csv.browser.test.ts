/**
 * A database's view as a CSV in real Chromium: *Export as CSV* in the view's menu writes the rows as this member sees
 * them, over the real rows' store with its calls stood in for. Each test names the mutation it catches.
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
import { fieldOf } from '../types';
import type { Row, Value } from '../types';
import DatabaseView, { PageRows } from './DatabaseView.svelte';

vi.mock('$app/navigation', () => ({ goto: vi.fn(async () => {}), replaceState: vi.fn(), beforeNavigate: vi.fn() }));

const toastStub = vi.hoisted(() => vi.fn());
vi.mock('#lib/ui/toast.svelte', () => ({ toast: toastStub }));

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
	const container = document.createElement('div');
	document.body.append(container);
	const app = mount(frame, {
		target: container,
		props: { client: testQueryClient(), viewProps: { doc, id: ID, rows, today: new Date(2026, 11, 25, 12), ...more } }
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
		v.rows.store.set([{ row: 'r3', field: notesField, value: { text: 'typed' } }]);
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
		menuButton(m.db_view_csv())?.click();
		await expect.poll(() => got.length).toBe(1);
		expect(await got[0].text).toBe('\uFEFFTitle,Kind\r\nC,\r\nA,Late\r\nB,Soon');
	});
});
