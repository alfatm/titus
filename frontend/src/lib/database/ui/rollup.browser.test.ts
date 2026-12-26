/**
 * Rollups as a member meets them in real Chromium (D-061), over the real rows' store with its calls stood in for: a
 * relation of a database to itself, so the related rows are its own and no other page is joined. A rollup is made from
 * the menu with its three choices and shown, follows a related cell changed, marks a fault, is read only on a locked
 * database, and a row's page shows what the view shows. Each test names the mutation it catches.
 */

import { userEvent } from 'vitest/browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setQueryClientContext } from '@tanstack/svelte-query';
import type { QueryClient } from '@tanstack/svelte-query';
import { flushSync, mount, tick, unmount } from 'svelte';
import type { Component } from 'svelte';
import * as Y from 'yjs';

import '../../../app.css';
import { api } from '#lib/api';
import type { Page } from '#lib/api/generated';
import { provideMember } from '#lib/session/session.svelte';
import { testQueryClient } from '#lib/test-support/QueryClientWrapper.svelte';
import { DatabaseEdit } from '../edit';
import { readDatabase } from '../read';
import { RelatedDatabases } from '../related.svelte';
import type { RelatedPage } from '../related.svelte';
import type { RowsCalls } from '../rows-api';
import type { ReadWords, Row, Value } from '../types';
import { DatabaseWork } from '../worked';
import DatabaseView, { PageRows } from './DatabaseView.svelte';
import { wordsOf } from './labels';
import RowProperties from './RowProperties.svelte';

vi.mock('$app/navigation', () => ({ goto: vi.fn(async () => {}), replaceState: vi.fn(), beforeNavigate: vi.fn() }));

const toastStub = vi.hoisted(() => vi.fn());
vi.mock('#lib/ui/toast.svelte', () => ({ toast: toastStub }));

const ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const MEMBER = 'u-1';
const [r1, r2, r3] = ['1', '2', '3'].map((n) => `00000000-0000-4000-8000-00000000000${n}`);

function stored(id: string, title: string, values: Record<string, Value> = {}): Row {
	return {
		id,
		title,
		icon: null,
		position: `a${id.slice(-1)}`,
		createdBy: MEMBER,
		createdAt: '2026-12-18T00:00:00.000Z',
		editedBy: MEMBER,
		editedAt: '2026-12-18T00:00:00.000Z',
		number: Number(id.slice(-1)),
		values: new Map(Object.entries(values))
	};
}

/** Stand-ins of the rows' calls: none answered (each write stays on its way). */
function fakeCalls(rows: Row[]): RowsCalls {
	return {
		read: async () => rows.map((r) => ({ ...r })),
		setValues: () => new Promise<Row>(() => {}),
		setTitle: async (_row, title) => title,
		create: () => new Promise(() => {}),
		trash: async () => {},
		restore: async () => {},
		copy: async (row) => `${row}-copy`,
		place: async () => 'p'
	};
}

/** The database's own page, as the related databases read a relation to itself. */
function ownPage(doc: Y.Doc): RelatedPage {
	return {
		doc,
		ready: true,
		status: { kind: 'synced' } as RelatedPage['status'],
		look: {},
		onRows: null,
		unsaved: () => false,
		reconnect() {},
		destroy() {}
	};
}

const frame = ((anchor: unknown, props: { client: QueryClient; viewProps: Record<string, unknown> }) => {
	setQueryClientContext(props.client);
	provideMember(() => ({ id: MEMBER, name: 'U' }));
	(DatabaseView as unknown as (anchor: unknown, props: Record<string, never>) => void)(anchor, props.viewProps as Record<string, never>);
}) as unknown as Component<{ client: QueryClient; viewProps: Record<string, unknown> }>;

const cleanups: Array<() => Promise<void> | void> = [];

function mountView(doc: Y.Doc, rowsHeld: Row[], more: { locked?: boolean } = {}) {
	vi.spyOn(api.membersservice.list, 'queryOptions').mockImplementation(() => ({
		queryKey: api.membersservice.list.queryKey(),
		queryFn: async () => [{ id: MEMBER, name: 'U' }]
	}));
	vi.spyOn(api.pagesservice.tree, 'queryOptions').mockImplementation(() => ({
		queryKey: api.pagesservice.tree.queryKey(),
		queryFn: async () => [{ id: ID, title: 'Tasks', icon: null, parent_id: null, database: true } as unknown as Page]
	}));
	const rows = new PageRows(ID, fakeCalls(rowsHeld));
	const related = new RelatedDatabases(ID, {
		page: () => {
			throw new Error('no other database is related');
		},
		rows: () => {
			throw new Error('no other database is related');
		},
		own: { page: ownPage(doc), rows }
	});
	rows.store.ask(null);
	const container = document.createElement('div');
	container.style.cssText = 'width:900px;padding-left:60px';
	document.body.append(container);
	const app = mount(frame, {
		target: container,
		props: { client: testQueryClient(), viewProps: { doc, id: ID, rows, related, today: new Date(2026, 11, 25, 12), ...more } }
	});
	cleanups.push(async () => {
		await unmount(app);
		container.remove();
		related.destroy();
		rows.destroy();
	});
	return { container, rows };
}

afterEach(async () => {
	for (const drop of cleanups.splice(0)) await drop();
	vi.restoreAllMocks();
	toastStub.mockReset();
	localStorage.clear();
});

/** *Tasks*: *Hours*, a relation *Parts* to itself; One's parts are Two (2 hours) and Three (3 hours). */
function tasks() {
	const doc = new Y.Doc();
	const edit = new DatabaseEdit(doc);
	const hours = edit.addProperty({ type: 'number', name: 'Hours' }) as string;
	const parts = edit.addRelation({ target: ID, name: 'Parts' }) as string;
	const rows = [stored(r1, 'One', { [parts]: { rows: [r2, r3] } }), stored(r2, 'Two', { [hours]: { number: 2 } }), stored(r3, 'Three', { [hours]: { number: 3 } })];
	return { doc, edit, hours, parts, rows };
}

/** *Tasks* with a rollup *Total*: the sum of the parts' hours. */
function withTotal() {
	const t = tasks();
	const total = t.edit.addProperty({ type: 'rollup', name: 'Total' }) as string;
	t.edit.setRollup(total, { relation: t.parts, of: t.hours, rollup: 'sum' });
	return { ...t, total };
}

const cellOf = (container: HTMLElement, row: string, prop: string): HTMLElement | null =>
	container.querySelector<HTMLElement>(`[data-row="${row}"] [data-cell][data-prop="${prop}"]`);
const headOf = (container: HTMLElement, prop: string): HTMLElement | null =>
	container.querySelector<HTMLElement>(`[role="columnheader"][data-prop="${prop}"]`);
const text = (el: Element | null | undefined): string => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const select = (name: string): HTMLSelectElement | null => document.querySelector<HTMLSelectElement>(`[data-property-menu] [data-rollup-${name}]`);
const choices = (name: string): string[] => [...(select(name)?.options ?? [])].map((o) => o.text);

describe('a rollup in a view', () => {
	it('is made from the menu with its three choices, and shows what the related rows come to', async () => {
		// Mutation: *Rollup* not offered among the types, its menu not opened at once on the new property, a choice not
		// stored, the relation's choice not taking the title as the property, a calculation offered that means nothing
		// for the property (a sum of titles), or the column not worked out.
		const t = tasks();
		const v = mountView(t.doc, t.rows);
		await expect.poll(() => v.container.querySelector('[aria-label="Add a property"]')).toBeTruthy();
		await userEvent.click(v.container.querySelector('[aria-label="Add a property"]') as HTMLElement);
		const rollup = (): HTMLElement | undefined => [...document.querySelectorAll<HTMLElement>('[data-picker] [role="option"]')].find((one) => text(one) === 'Rollup');
		await expect.poll(() => rollup()).toBeTruthy();
		await userEvent.click(rollup() as HTMLElement);
		await expect.poll(() => select('relation')).toBeTruthy();
		const made = readDatabase(t.doc).properties[2];
		expect(made).toMatchObject({ type: 'rollup', rollup: 'show' });
		expect(choices('relation')).toEqual(['— Select —', 'Parts']);

		await userEvent.selectOptions(select('relation') as HTMLSelectElement, t.parts);
		await expect.poll(() => readDatabase(t.doc).properties[2]).toMatchObject({ relation: t.parts, of: 'title' });
		await expect.poll(() => choices('of')).toEqual(['Title', 'Hours', 'Parts']);
		expect(choices('calc')).not.toContain('Sum');
		await userEvent.selectOptions(select('of') as HTMLSelectElement, t.hours);
		await expect.poll(() => choices('calc')).toContain('Sum');
		await userEvent.selectOptions(select('calc') as HTMLSelectElement, 'sum');
		await expect.poll(() => readDatabase(t.doc).properties[2]).toMatchObject({ relation: t.parts, of: t.hours, rollup: 'sum' });
		await expect.poll(() => text(cellOf(v.container, r1, made.id))).toBe('5');
		expect(text(cellOf(v.container, r2, made.id))).toBe('');
	});

	it('is made over another rollup from the menu, and shows what that one comes to (D-061)', async () => {
		// Mutation: a rollup of the related database not offered as what to read, offered under its own type so that
		// no sum fits it, or the column worked out over what the related rows hold under its id (nothing).
		const t = withTotal();
		const rows = [t.rows[0], stored(r2, 'Two', { [t.hours]: { number: 2 }, [t.parts]: { rows: [r3] } }), t.rows[2]];
		const grand = t.edit.addProperty({ type: 'rollup', name: 'Grand' }) as string;
		const v = mountView(t.doc, rows);
		await expect.poll(() => headOf(v.container, grand)).toBeTruthy();
		await userEvent.click(headOf(v.container, grand) as HTMLElement);
		await expect.poll(() => select('relation')).toBeTruthy();
		await userEvent.selectOptions(select('relation') as HTMLSelectElement, t.parts);
		await expect.poll(() => choices('of')).toEqual(['Title', 'Hours', 'Parts', 'Total']);
		await userEvent.selectOptions(select('of') as HTMLSelectElement, t.total);
		await expect.poll(() => choices('calc')).toContain('Sum');
		await userEvent.selectOptions(select('calc') as HTMLSelectElement, 'sum');
		await expect.poll(() => readDatabase(t.doc).properties.find((p) => p.id === grand)).toMatchObject({ relation: t.parts, of: t.total, rollup: 'sum' });
		// One's parts are Two (its own total: Three's 3 hours) and Three (no parts)
		await expect.poll(() => text(cellOf(v.container, r1, grand))).toBe('3');
		expect(text(cellOf(v.container, r1, t.total))).toBe('5');
	});

	it('shows a relation’s rows without passing for a relation in its own menu or another rollup’s', async () => {
		// Mutation: a rollup seen under the type relation given a relation's settings (*Show on the other database* would
		// make an other side of a rollup), or offered as the relation another rollup reads through.
		const t = withTotal();
		t.edit.setRollup(t.total, { of: t.parts, rollup: 'show' });
		const rows = [t.rows[0], stored(r2, 'Two', { [t.parts]: { rows: [r3] } }), t.rows[2]];
		const v = mountView(t.doc, rows);
		await expect.poll(() => text(cellOf(v.container, r1, t.total))).toBe('Three');
		await userEvent.click(headOf(v.container, t.total) as HTMLElement);
		await expect.poll(() => select('relation')).toBeTruthy();
		expect(choices('relation')).toEqual(['Parts']);
		expect(document.querySelector('[data-relation-of]')).toBeNull();
		expect(document.querySelector('[data-relation-show-other]')).toBeNull();
	});

	it('marks a rollup that comes back to itself, never hangs', async () => {
		// Mutation: a rollup over itself through a relation of its database to itself worked out without end, or shown
		// with no mark.
		const t = withTotal();
		t.edit.setRollup(t.total, { of: t.total });
		const v = mountView(t.doc, t.rows);
		await expect.poll(() => headOf(v.container, t.total)?.querySelector('[data-formula-fault]')?.getAttribute('aria-label')).toBe(
			'The rollup has a fault: It comes back to itself through the rollups it reads'
		);
	});

	it('says what to make first in a database with no relation', async () => {
		// Mutation: the choices drawn over no relation, or nothing said.
		const doc = new Y.Doc();
		const edit = new DatabaseEdit(doc);
		const total = edit.addProperty({ type: 'rollup', name: 'Total' }) as string;
		const v = mountView(doc, [stored(r1, 'One')]);
		await expect.poll(() => headOf(v.container, total)).toBeTruthy();
		await userEvent.click(headOf(v.container, total) as HTMLElement);
		await expect.poll(() => text(document.querySelector('[data-rollup-hint]'))).toContain('Create a relation property first');
		expect(select('relation')).toBeNull();
	});

	it('follows a related cell changed', async () => {
		// Mutation: a rollup kept from before its related rows changed (a pass not started again on their change).
		const t = withTotal();
		const v = mountView(t.doc, t.rows);
		await expect.poll(() => text(cellOf(v.container, r1, t.total))).toBe('5');
		v.rows.store.write([{ row: r2, prop: t.hours, was: { number: 2 }, now: { number: 10 } }]);
		flushSync();
		await expect.poll(() => text(cellOf(v.container, r1, t.total))).toBe('13');
	});

	it("takes no file dropped on it, though it shows the related rows' files", async () => {
		// Mutation: the drop asked of the properties as seen, a rollup of files among them: an upload that lands nowhere.
		const t = tasks();
		const files = t.edit.addProperty({ type: 'files', name: 'Files' }) as string;
		const all = t.edit.addProperty({ type: 'rollup', name: 'All files' }) as string;
		t.edit.setRollup(all, { relation: t.parts, of: files });
		const rows = [t.rows[0], stored(r2, 'Two', { [files]: { files: [{ src: 'https://e.test/plan', name: 'plan' }] } })];
		const v = mountView(t.doc, rows);
		await expect.poll(() => text(cellOf(v.container, r1, all))).toContain('plan');
		const start = vi.spyOn(v.rows.files, 'start').mockResolvedValue(undefined);
		const drop = (prop: string): void => {
			const data = new DataTransfer();
			data.items.add(new File(['x'], 'x.txt', { type: 'text/plain' }));
			cellOf(v.container, r1, prop)?.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
		};
		drop(all);
		expect(start).not.toHaveBeenCalled();
		drop(files);
		expect(start).toHaveBeenCalledTimes(1);
	});

	it('gives up a calculation the title does not take when its relation changes', async () => {
		// Mutation: a new relation leaving *Sum* over a title, a fault the member did not choose.
		const t = withTotal();
		const other = t.edit.addRelation({ target: ID, name: 'Blocks' }) as string;
		t.edit.setRollup(t.total, { of: 'gone' });
		const v = mountView(t.doc, t.rows);
		await expect.poll(() => headOf(v.container, t.total)).toBeTruthy();
		await userEvent.click(headOf(v.container, t.total) as HTMLElement);
		await expect.poll(() => select('relation')).toBeTruthy();
		await userEvent.selectOptions(select('relation') as HTMLSelectElement, other);
		await expect.poll(() => readDatabase(t.doc).properties.find((p) => p.id === t.total)).toMatchObject({ relation: other, of: 'title', rollup: 'show' });
	});

	it('marks a fault in its header and its cells, and is whole again on undo', async () => {
		// Mutation: a rollup over a deleted property showing a stale figure or an empty cell with no mark, its mark said
		// as a formula's, or the fault kept once the property is back.
		const t = withTotal();
		const v = mountView(t.doc, t.rows);
		await expect.poll(() => text(cellOf(v.container, r1, t.total))).toBe('5');
		t.edit.deleteProperty(t.hours);
		await expect.poll(() => headOf(v.container, t.total)?.querySelector('[data-formula-fault]')?.getAttribute('aria-label')).toBe(
			'The rollup has a fault: The property it reads is deleted'
		);
		expect(cellOf(v.container, r1, t.total)?.querySelector('[data-formula-fault]')).not.toBeNull();
		t.edit.restoreProperty(t.hours);
		await expect.poll(() => text(cellOf(v.container, r1, t.total))).toBe('5');
		expect(headOf(v.container, t.total)?.querySelector('[data-formula-fault]')).toBeNull();
	});

	it('is shown with its settings read only on a locked database', async () => {
		// Mutation: a locked database's rollup changed from its menu, or not worked out.
		const t = withTotal();
		const v = mountView(t.doc, t.rows, { locked: true });
		await expect.poll(() => text(cellOf(v.container, r1, t.total))).toBe('5');
		await userEvent.click(headOf(v.container, t.total) as HTMLElement);
		await expect.poll(() => select('relation')).toBeTruthy();
		expect(['relation', 'of', 'calc'].map((name) => select(name)?.disabled)).toEqual([true, true, true]);
		expect(select('calc')?.value).toBe('sum');
	});
});

describe("a rollup on a row's page", () => {
	it('shows what the view shows, read only', async () => {
		// Mutation: the row's page working its values out in another order than the view (no rollup, or a formula over
		// it reading nothing), or the rollup taking an editor.
		const t = withTotal();
		const twice = t.edit.addProperty({ type: 'formula', name: 'Twice' }) as string;
		t.edit.setExpr(twice, `prop("#${t.total}") * 2`);
		const db = readDatabase(t.doc);
		const words: ReadWords = {
			...wordsOf([], new Date(2026, 11, 25, 12), 'en'),
			related: () => 'ready',
			memberNamed: () => undefined,
			rowNamed: () => undefined
		};
		const work = new DatabaseWork<ReadWords>();
		const worked = work.work({
			id: ID,
			database: db,
			rows: [t.rows[0]],
			source: (target) => (target === ID ? { database: db, rows: t.rows } : undefined),
			row: (_target, id) => ({ title: id, icon: null }),
			words: () => words
		});
		const target = document.createElement('div');
		target.style.cssText = 'width:720px;padding:40px';
		document.body.append(target);
		const app = mount(RowProperties, {
			target,
			props: {
				database: worked.database,
				row: worked.rows[0],
				words,
				members: [],
				edit: null,
				readonly: false,
				onset: () => false
			}
		});
		cleanups.push(async () => {
			await unmount(app);
			target.remove();
		});
		await tick();
		const value = (prop: string): HTMLElement | null => target.querySelector<HTMLElement>(`[data-value="${prop}"]`);
		await expect.poll(() => text(value(t.total))).toBe('5');
		expect(text(value(twice))).toBe('10');
		expect(value(t.total)?.getAttribute('aria-readonly')).toBe('true');
		await userEvent.click(value(t.total) as HTMLElement);
		expect(document.querySelector('[data-cell-input]')).toBeNull();
	});
});
