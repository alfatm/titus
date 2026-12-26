/**
 * Groups within groups (D-072) in real Chromium, over the real rows' store with its calls stood in for: a table in two
 * levels folded and a row moved by the keys into another group within, taken back by one Ctrl+Z; a board's lanes and a
 * card dragged across lane and column at once; a locked database; ten thousand rows in two levels. Each test names the
 * mutation it catches.
 */

import { userEvent } from 'vitest/browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setQueryClientContext } from '@tanstack/svelte-query';
import type { QueryClient } from '@tanstack/svelte-query';
import { mount, tick, unmount } from 'svelte';
import type { Component } from 'svelte';
import * as Y from 'yjs';

import '../../../app.css';
import { api } from '#lib/api';
import { provideMember } from '#lib/session/session.svelte';
import { testQueryClient } from '#lib/test-support/QueryClientWrapper.svelte';
import { DatabaseEdit } from '../edit';
import { laneKey, subKey } from '../group';
import { readDatabase } from '../read';
import type { RowsCalls } from '../rows-api';
import type { Row, Value } from '../types';
import DatabaseView, { PageRows } from './DatabaseView.svelte';
import { RelatedDatabases } from '../related.svelte';
import { dragTo, dropTables, frames, makeRow, mountTable } from './table/table-harness';

vi.mock('$app/navigation', () => ({ goto: vi.fn(async () => {}), replaceState: vi.fn(), beforeNavigate: vi.fn() }));
vi.mock('#lib/ui/toast.svelte', () => ({ toast: vi.fn() }));

const ID = 'db-1';
const MEMBER = 'u-1';

function stored(id: string, title: string, values: Record<string, Value> = {}): Row {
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
		values: new Map(Object.entries(values))
	};
}

/** Stand-ins of the rows' calls: `rows` read, values never answered (typed and not stored). */
function fakeCalls(rows: Row[]): RowsCalls {
	return {
		read: async () => rows.map((r) => ({ ...r })),
		setValues: () => new Promise<Row>(() => {}),
		setTitle: async (_row, title) => title,
		create: () => new Promise(() => {}),
		trash: async () => {},
		restore: async () => {},
		copy: async () => 'copy',
		place: async () => 'p'
	};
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

function mountView(doc: Y.Doc, rows: Row[], more: { locked?: boolean } = {}): Mounted {
	vi.spyOn(api.membersservice.list, 'queryOptions').mockImplementation(() => ({
		queryKey: api.membersservice.list.queryKey(),
		queryFn: async () => [{ id: MEMBER, name: 'U' }]
	}));
	const pageRows = new PageRows(ID, fakeCalls(rows));
	pageRows.store.ask(null);
	const related = new RelatedDatabases(ID, {
		page: () => {
			throw new Error('no related page');
		},
		rows: () => {
			throw new Error('no related rows');
		}
	});
	const container = document.createElement('div');
	container.style.cssText = 'width:1200px';
	document.body.append(container);
	const app = mount(frame, {
		target: container,
		props: { client: testQueryClient(), viewProps: { doc, id: ID, rows: pageRows, related, today: new Date(2026, 11, 25, 12), ...more } }
	});
	const one = { app, container, rows: pageRows };
	open.push(one);
	return one;
}

afterEach(async () => {
	while (open.length > 0) {
		const one = open.pop() as Mounted;
		await unmount(one.app);
		one.container.remove();
	}
	dropTables();
	localStorage.clear();
});

/** A database grouped by Kind, then by Tags: r1 a bug tagged A, r2 a bug tagged B, r3 a task tagged A. */
function made(kind: 'table' | 'board' = 'table') {
	const doc = new Y.Doc();
	const edit = new DatabaseEdit(doc);
	const kindProp = edit.addProperty({ type: 'select', name: 'Kind' }) as string;
	const bug = edit.addOption(kindProp, 'Bug') as string;
	const task = edit.addOption(kindProp, 'Task') as string;
	const tags = edit.addProperty({ type: 'multi_select', name: 'Tags' }) as string;
	const a = edit.addOption(tags, 'A') as string;
	const b = edit.addOption(tags, 'B') as string;
	const view = readDatabase(doc).views[0].id;
	edit.setKind(view, kind);
	edit.setGroup(view, kindProp);
	edit.setSubgroup(view, tags);
	const rows = [
		stored('r1', 'One', { [kindProp]: { options: [bug] }, [tags]: { options: [a] } }),
		stored('r2', 'Two', { [kindProp]: { options: [bug] }, [tags]: { options: [b] } }),
		stored('r3', 'Three', { [kindProp]: { options: [task] }, [tags]: { options: [a] } })
	];
	return { doc, edit, view, kindProp, bug, task, tags, a, b, rows };
}

describe('a table in two levels', () => {
	it('folds a group within on its own, and a row moved by the keys into another takes both values, one Ctrl+Z back', async () => {
		// Mutation caught: a group within drawn without its head, folding the whole group with it, a move writing the
		// first level's value alone, or the two values written as two steps of undo.
		const d = made();
		const v = mountView(d.doc, d.rows);
		await expect.poll(() => v.container.querySelectorAll('[role="row"][data-row]').length).toBe(3);
		const heads = () => Array.from(v.container.querySelectorAll<HTMLElement>('.ghc')).map((h) => `${h.dataset.depth}:${h.textContent?.replace(/\s+/g, ' ').trim()}`);
		expect(heads()).toEqual(['0:Bug 2', '1:A 1', '1:B 1', '0:Task 1', '1:A 1', '1:B 0']);
		const bugA = v.container.querySelector<HTMLElement>(`[data-line="${CSS.escape(`h:${subKey(d.bug, d.a)}`)}"] button`);
		bugA?.click();
		await tick();
		expect(v.container.querySelector('[data-row="r1"]')).toBeNull();
		expect(v.container.querySelector('[data-row="r2"]')).not.toBeNull();

		const cell = v.container.querySelector<HTMLElement>('[data-row="r2"] [data-cell][data-col="1"]');
		cell?.focus();
		await userEvent.keyboard('{Alt>}{Shift>}{ArrowDown}{/Shift}{/Alt}');
		await frames(2);
		expect(v.rows.store.stored('r2', d.kindProp)).toEqual({ options: [d.task] });
		expect(v.rows.store.stored('r2', d.tags)).toEqual({ options: [d.a] });
		await userEvent.keyboard('{Control>}z{/Control}');
		await expect.poll(() => v.rows.store.stored('r2', d.kindProp)).toEqual({ options: [d.bug] });
		expect(v.rows.store.stored('r2', d.tags)).toEqual({ options: [d.b] });
	});
});

describe('a board in lanes', () => {
	it('lays a lane a group within, its head folding it, and a card dragged across lane and column takes both values', async () => {
		// Mutation caught: the columns' heads drawn in every lane, a lane's head not folding it, a drop located by the
		// column alone (the lane lost), or the two values written apart.
		const d = made('board');
		const v = mountView(d.doc, d.rows);
		await expect.poll(() => v.container.querySelectorAll('[data-board-card]').length).toBe(3);
		expect(v.container.querySelectorAll('[data-col-head]')).toHaveLength(3);
		expect(Array.from(v.container.querySelectorAll<HTMLElement>('[data-lane]')).map((l) => l.dataset.lane)).toEqual([laneKey(d.a), laneKey(d.b)]);
		const card = v.container.querySelector<HTMLElement>('[data-board-card][data-row="r1"]') as HTMLElement;
		const target = v.container.querySelector<HTMLElement>(`[data-col="${CSS.escape(subKey(d.task, d.b))}"]`) as HTMLElement;
		const box = target.getBoundingClientRect();
		await dragTo(card, box.left + box.width / 2, box.top + box.height / 2)();
		await frames(2);
		expect(v.rows.store.stored('r1', d.kindProp)).toEqual({ options: [d.task] });
		expect(v.rows.store.stored('r1', d.tags)).toEqual({ options: [d.b] });
		await userEvent.keyboard('{Control>}z{/Control}');
		await expect.poll(() => v.rows.store.stored('r1', d.kindProp)).toEqual({ options: [d.bug] });
		expect(v.rows.store.stored('r1', d.tags)).toEqual({ options: [d.a] });

		const laneB = v.container.querySelector<HTMLElement>(`[data-lane="${CSS.escape(laneKey(d.b))}"] [data-lane-head]`) as HTMLElement;
		laneB.click();
		await tick();
		expect(v.container.querySelector('[data-board-card][data-row="r2"]')).toBeNull();
		expect(laneB.getAttribute('aria-expanded')).toBe('false');
	});

	it('on a locked database draws both levels and still moves a card across both', async () => {
		// Mutation caught: a locked database dropping the second level, or refusing a card's move (values stay editable).
		const d = made('board');
		const v = mountView(d.doc, d.rows, { locked: true });
		await expect.poll(() => v.container.querySelectorAll('[data-board-card]').length).toBe(3);
		expect(v.container.querySelectorAll('[data-lane]')).toHaveLength(2);
		const card = v.container.querySelector<HTMLElement>('[data-board-card][data-row="r3"]') as HTMLElement;
		const target = v.container.querySelector<HTMLElement>(`[data-col="${CSS.escape(subKey(d.bug, d.b))}"]`) as HTMLElement;
		const box = target.getBoundingClientRect();
		await dragTo(card, box.left + box.width / 2, box.top + box.height / 2)();
		await frames(2);
		expect(v.rows.store.stored('r3', d.kindProp)).toEqual({ options: [d.bug] });
		expect(v.rows.store.stored('r3', d.tags)).toEqual({ options: [d.b] });
	});
});

describe('ten thousand rows in two levels', () => {
	it('draws the lines near the window only', async () => {
		// Mutation caught: the groups within drawn whole (no window), or their heads left out of the window's lines.
		const t = mountTable({ rows: [], group: 'kind' });
		const ids = t.base.ids;
		t.base.edit.setSubgroup(t.view().id, ids.tags);
		t.setRows(Array.from({ length: 10_000 }, (_, i) => makeRow(`r${i}`, `Row ${i}`, i % 2 === 0 ? { [ids.kind]: { options: [ids.bug] }, [ids.tags]: { options: [i % 4 === 0 ? ids.a : ids.b] } } : {})));
		await frames(3);
		expect(t.box.querySelectorAll('[role="row"][data-row]').length).toBeGreaterThan(0);
		expect(t.box.querySelectorAll('[role="row"][data-row]').length).toBeLessThanOrEqual(300);
		expect(t.box.querySelectorAll('.ghc[data-depth="1"]').length).toBeGreaterThan(0);
		expect(t.box.scrollHeight).toBeGreaterThan(10_000 * 30);
	});
});
