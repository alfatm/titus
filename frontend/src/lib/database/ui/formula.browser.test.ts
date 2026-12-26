/**
 * Formulas as a member meets them in real Chromium (D-057), over the real rows' store with its calls stood in for: a
 * formula made from the menu and typed with completion, its column worked out, a draft that does not check said while
 * the last good formula stands, a renamed property shown by its new name, a filter over a result, nothing written into
 * a worked-out cell, and a locked database's formula read only. Each test names the mutation it catches.
 */

import { userEvent } from 'vitest/browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setQueryClientContext } from '@tanstack/svelte-query';
import type { QueryClient } from '@tanstack/svelte-query';
import { mount, unmount } from 'svelte';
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
import type { RowsCalls } from '../rows-api';
import type { Row, Value } from '../types';
import DatabaseView, { PageRows } from './DatabaseView.svelte';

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
		number: null,
		position: `a${id.slice(-1)}`,
		createdBy: MEMBER,
		createdAt: '2026-12-18T00:00:00.000Z',
		editedBy: MEMBER,
		editedAt: '2026-12-18T00:00:00.000Z',
		values: new Map(Object.entries(values))
	};
}

/** Stand-ins of the rows' calls: each value written recorded, none answered (they stay on their way). */
function fakeCalls(rows: Row[]) {
	const seen = { values: [] as Array<{ row: string; values: unknown }> };
	const calls: RowsCalls = {
		read: async () => rows.map((r) => ({ ...r })),
		setValues: (row, values) => {
			seen.values.push({ row, values });
			return new Promise<Row>(() => {});
		},
		setTitle: async (_row, title) => title,
		create: () => new Promise(() => {}),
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

const open: Array<{ app: ReturnType<typeof mount>; container: HTMLElement; rows: PageRows; related: RelatedDatabases }> = [];

function mountView(doc: Y.Doc, calls: RowsCalls, more: { locked?: boolean } = {}) {
	vi.spyOn(api.membersservice.list, 'queryOptions').mockImplementation(() => ({
		queryKey: api.membersservice.list.queryKey(),
		queryFn: async () => [{ id: MEMBER, name: 'U' }]
	}));
	vi.spyOn(api.pagesservice.tree, 'queryOptions').mockImplementation(() => ({
		queryKey: api.pagesservice.tree.queryKey(),
		queryFn: async () => [{ id: ID, title: 'Tasks', icon: null, parent_id: null, database: true } as unknown as Page]
	}));
	const rows = new PageRows(ID, calls);
	// no relation stands: nothing related is joined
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
	const app = mount(frame, {
		target: container,
		props: { client: testQueryClient(), viewProps: { doc, id: ID, rows, related, today: new Date(2026, 11, 25, 12), ...more } }
	});
	const one = { app, container, rows, related };
	open.push(one);
	return one;
}

afterEach(async () => {
	while (open.length > 0) {
		const one = open.pop();
		if (one === undefined) break;
		await unmount(one.app);
		one.container.remove();
		one.related.destroy();
		one.rows.destroy();
	}
	vi.restoreAllMocks();
	toastStub.mockReset();
	localStorage.clear();
});

/** *Tasks*: a number *Cost*, and rows costing 4, 21 and 6; with `expr`, a formula *Twice* of that text too. */
function tasks(expr?: (cost: string) => string) {
	const doc = new Y.Doc();
	const edit = new DatabaseEdit(doc);
	const cost = edit.addProperty({ type: 'number', name: 'Cost' }) as string;
	const twice = expr === undefined ? '' : (edit.addProperty({ type: 'formula', name: 'Twice' }) as string);
	if (expr !== undefined) edit.setExpr(twice, expr(cost));
	const rows = [stored(r1, 'One', { [cost]: { number: 4 } }), stored(r2, 'Two', { [cost]: { number: 21 } }), stored(r3, 'Three', { [cost]: { number: 6 } })];
	const view = readDatabase(doc).views[0].id;
	return { doc, edit, cost, twice, rows, view };
}

const cellOf = (container: HTMLElement, row: string, prop: string): HTMLElement | null =>
	container.querySelector<HTMLElement>(`[data-row="${row}"] [data-cell][data-prop="${prop}"]`);
const headOf = (container: HTMLElement, prop: string): HTMLElement | null =>
	container.querySelector<HTMLElement>(`[role="columnheader"][data-prop="${prop}"]`);
const text = (el: Element | null | undefined): string => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const input = (): HTMLTextAreaElement | null => document.querySelector<HTMLTextAreaElement>('[data-formula-input]');
const line = (): string => text(document.querySelector('[data-formula-line]'));
const shownRows = (container: HTMLElement): string[] =>
	[...container.querySelectorAll<HTMLElement>('[role="row"][data-row]')].map((el) => el.dataset.row ?? '');

/** Open the editor of formula `prop` from its column's menu. */
async function openEditor(container: HTMLElement, prop: string): Promise<void> {
	await expect.poll(() => headOf(container, prop)).toBeTruthy();
	await userEvent.click(headOf(container, prop) as HTMLElement);
	await expect.poll(() => document.querySelector('[data-formula-open]')).toBeTruthy();
	await userEvent.click(document.querySelector('[data-formula-open]') as HTMLElement);
	await expect.poll(() => input()).toBeTruthy();
}

describe('a formula in a view', () => {
	it('is made from the menu, typed with a completion, and shows its column worked out', async () => {
		// Mutation: *Formula* not offered among the types, its editor not opened at once on the new property, completion
		// not offering the property typed or Enter not putting it in, the draft stored by name instead of by id, or the
		// column not worked out (empty cells, or the text shown).
		const t = tasks();
		const { calls } = fakeCalls(t.rows);
		const v = mountView(t.doc, calls);
		await expect.poll(() => v.container.querySelector('[aria-label="Add a property"]')).toBeTruthy();
		await userEvent.click(v.container.querySelector('[aria-label="Add a property"]') as HTMLElement);
		const formula = (): HTMLElement | undefined =>
			[...document.querySelectorAll<HTMLElement>('[data-picker] [role="option"]')].find((one) => text(one) === 'Formula');
		await expect.poll(() => formula()).toBeTruthy();
		await userEvent.click(formula() as HTMLElement);
		await expect.poll(() => document.activeElement === input() && input() !== null).toBe(true);
		const made = readDatabase(t.doc).properties[1];
		expect(made).toMatchObject({ type: 'formula', expr: '' });

		await userEvent.keyboard('Co');
		await expect.poll(() => [...document.querySelectorAll('[data-formula-suggest] [role="option"]')].map(text)).toContain('Cost');
		await userEvent.keyboard('{Enter} * 3');
		await expect.poll(() => line()).toContain('12');
		expect(readDatabase(t.doc).properties[1].expr).toBe('');
		await userEvent.keyboard('{Control>}{Enter}{/Control}');
		await expect.poll(() => readDatabase(t.doc).properties[1].expr).toBe(`prop("#${t.cost}") * 3`);
		await expect.poll(() => [r1, r2, r3].map((r) => text(cellOf(v.container, r, made.id)))).toEqual(['12', '63', '18']);
	});

	it('says a fault while the last good formula stands, and marks a faulty column', async () => {
		// Mutation: a draft that does not check stored (the column emptied), the fault not said, its press not selecting
		// where it stands, the menu closed or left by *Back* on a refused draft, or a faulty column shown with no mark.
		const t = tasks((cost) => `prop("#${cost}") * 2`);
		const { calls } = fakeCalls(t.rows);
		const v = mountView(t.doc, calls);
		await openEditor(v.container, t.twice);
		expect(input()?.value).toContain('Cost');
		await userEvent.clear(input() as HTMLTextAreaElement);
		await userEvent.type(input() as HTMLTextAreaElement, 'Cost +');
		await expect.poll(() => line()).toBe('The formula ends too early');
		await userEvent.click(document.querySelector('[data-formula-line]') as HTMLElement);
		expect(input()?.selectionStart).toBe(6);
		await userEvent.keyboard('{Control>}{Enter}{/Control}');
		await userEvent.click(document.body, { position: { x: 2, y: 2 } }); // beside the menu
		expect(document.querySelector('[data-property-menu]')).not.toBeNull();
		await userEvent.click(document.querySelector('[data-property-menu] [aria-label="Back"]') as HTMLElement);
		expect(input()?.value).toBe('Cost +');
		expect(readDatabase(t.doc).properties[1].expr).toBe(`prop("#${t.cost}") * 2`);
		expect([r1, r2, r3].map((r) => text(cellOf(v.container, r, t.twice)))).toEqual(['8', '42', '12']);
		expect(toastStub).not.toHaveBeenCalled();

		// a faulty formula stored by another member: its column marked, its cells too
		t.edit.setExpr(t.twice, 'prop("#00000000-0000-4000-8000-0000000000ff") * 2');
		await expect.poll(() => headOf(v.container, t.twice)?.querySelector('[data-formula-fault]')?.getAttribute('aria-label')).toBe(
			'The formula has a fault: The formula reads a deleted property'
		);
		expect(cellOf(v.container, r1, t.twice)?.querySelector('[data-formula-fault]')).not.toBeNull();
	});

	it('shows a property renamed meanwhile by its new name', async () => {
		// Mutation: the editor showing the text as it was first read (the old name), or the stored ids.
		const t = tasks((cost) => `prop("#${cost}") * 2`);
		const { calls } = fakeCalls(t.rows);
		const v = mountView(t.doc, calls);
		await openEditor(v.container, t.twice);
		t.edit.renameProperty(t.cost, 'Price');
		await expect.poll(() => input()?.value).toContain('Price');
		expect(input()?.value).not.toContain('Cost');
		expect(input()?.value).not.toContain('#');
	});

	it('filters rows by a result over 10', async () => {
		// Mutation: a condition over a formula cleaned away as fitting no type, or worked over the stored text, or before
		// the results are worked out.
		const t = tasks((cost) => `prop("#${cost}") * 2`);
		t.edit.saveFilters(t.view, { op: 'and', items: [{ prop: t.twice, is: 'gt', value: 10 }] }, []);
		const { calls } = fakeCalls(t.rows);
		const v = mountView(t.doc, calls);
		await expect.poll(() => shownRows(v.container)).toEqual([r2, r3]);
	});

	it('writes nothing into a worked-out cell: no editor, no Delete, no value typed into a range', async () => {
		// Mutation: a formula's cell taken for a number (its result type) by Delete or a typed fill, so a value is written
		// over what is worked out.
		const t = tasks((cost) => `prop("#${cost}") * 2`);
		const { calls, seen } = fakeCalls(t.rows);
		const v = mountView(t.doc, calls);
		await expect.poll(() => text(cellOf(v.container, r1, t.twice))).toBe('8');
		await userEvent.click(cellOf(v.container, r1, t.twice) as HTMLElement);
		expect(document.querySelector('[data-cell-input]')).toBeNull();
		await userEvent.keyboard('{Shift>}{ArrowDown}{/Shift}{Delete}');
		await userEvent.keyboard('{Shift>}{ArrowDown}{/Shift}5{Enter}');
		expect(seen.values).toEqual([]);
		expect([r1, r2].map((r) => text(cellOf(v.container, r, t.twice)))).toEqual(['8', '42']);
	});

	it('is read only on a locked database', async () => {
		// Mutation: a locked database's formula typed into or stored, or its editor offering what writes (the chips, the
		// format).
		const t = tasks((cost) => `prop("#${cost}") * 2`);
		const { calls } = fakeCalls(t.rows);
		const v = mountView(t.doc, calls, { locked: true });
		await openEditor(v.container, t.twice);
		expect(input()?.readOnly).toBe(true);
		expect(document.querySelector('[data-formula-prop]')).toBeNull();
		await userEvent.type(input() as HTMLTextAreaElement, ' + 1');
		await userEvent.keyboard('{Control>}{Enter}{/Control}');
		expect(readDatabase(t.doc).properties[1].expr).toBe(`prop("#${t.cost}") * 2`);
		expect(line()).toContain('8');
	});
});
