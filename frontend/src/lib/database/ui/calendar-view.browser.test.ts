/**
 * A calendar inside its database's page in real Chromium, over the real rows' store with its calls stood in for: a row
 * made from the bar or on a day takes its date and opens beside the database, and the side panel walks the month shown.
 * Each test names the mutation it catches.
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
import { panelRows } from '#lib/shell/row-panel.svelte';
import { testQueryClient } from '#lib/test-support/QueryClientWrapper.svelte';
import { DatabaseEdit } from '../edit';
import { readDatabase } from '../read';
import type { NewRow, RowsCalls } from '../rows-api';
import type { Row, Value } from '../types';
import DatabaseView, { PageRows } from './DatabaseView.svelte';
import { RelatedDatabases } from '../related.svelte';

const gotoStub = vi.hoisted(() => vi.fn(async (_url: string | URL) => {}));
vi.mock('$app/navigation', () => ({ goto: gotoStub, replaceState: vi.fn(), beforeNavigate: vi.fn() }));

const ID = 'db-1';
const MEMBER = 'u-1';

function stored(id: string, values: Record<string, Value> = {}, position = `a${id}`): Row {
	return {
		id,
		title: id,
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

/** Stand-ins of the rows' calls: `rows` read, rows made kept in `made` and answered as stored. */
function fakeCalls(rows: Row[]): RowsCalls & { made: NewRow[] } {
	const made: NewRow[] = [];
	return {
		made,
		read: async () => rows.map((r) => ({ ...r })),
		setValues: () => new Promise<Row>(() => {}),
		setTitle: async (_row, title) => title,
		create: async (_after, given) => {
			made.push(...given);
			const answered = given.map((r, i) => stored(r.id, Object.fromEntries(r.values), `z${made.length}-${i}`));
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

let close: (() => Promise<void>) | null = null;

/** The database *Plans* shown as a calendar by its *Due*, today Friday 25 December 2026. */
function mountCalendar(rowsOf: (due: string) => Row[]): { container: HTMLElement; calls: ReturnType<typeof fakeCalls>; due: string } {
	const doc = new Y.Doc();
	const edit = new DatabaseEdit(doc);
	const due = edit.addProperty({ type: 'date', name: 'Due' }) as string;
	edit.setKind(readDatabase(doc).views[0].id, 'calendar');
	const calls = fakeCalls(rowsOf(due));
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
	const app = mount(frame, { target: container, props: { client: testQueryClient(), viewProps: { doc, id: ID, rows, related, today: new Date(2026, 11, 25, 12) } } });
	close = async () => {
		await unmount(app);
		container.remove();
		rows.destroy();
	};
	return { container, calls, due };
}

afterEach(async () => {
	await close?.();
	close = null;
	vi.restoreAllMocks();
	gotoStub.mockClear();
	localStorage.clear();
});

const day = (at: HTMLElement, one: string): HTMLElement | null => at.querySelector<HTMLElement>(`[data-day="${one}"]`);
const button = (at: HTMLElement, words: string): HTMLButtonElement | null => at.querySelector<HTMLButtonElement>(`button[aria-label="${words}"]`);

describe('A calendar on its database page', () => {
	it("makes the bar's row on today, on the month's first day once another month is shown, and a day's on that day, each opened", async () => {
		// Mutation: a row made with no date, today's date taken while another month is shown, a day's `+` making its row on
		// another day, or the row made and never opened.
		const v = mountCalendar(() => []);
		await expect.poll(() => day(v.container, '2026-12-25')).not.toBeNull();
		const fresh = v.container.querySelector<HTMLButtonElement>('.db-new');
		fresh?.click();
		await expect.poll(() => v.calls.made.length).toBe(1);
		expect(v.calls.made[0].values.get(v.due)).toEqual({ date: '2026-12-25' });
		await expect.poll(() => gotoStub.mock.calls.some(([url]) => String(url).includes(v.calls.made[0].id))).toBe(true);
		button(v.container, m.calendar_next())?.click();
		await expect.poll(() => day(v.container, '2027-01-20')).not.toBeNull();
		fresh?.click();
		await expect.poll(() => v.calls.made.length).toBe(2);
		expect(v.calls.made[1].values.get(v.due)).toEqual({ date: '2027-01-01' });
		day(v.container, '2027-01-20')?.querySelector<HTMLButtonElement>('[data-add]')?.click();
		await expect.poll(() => v.calls.made.length).toBe(3);
		expect(v.calls.made[2].values.get(v.due)).toEqual({ date: '2027-01-20' });
		await expect.poll(() => gotoStub.mock.calls.some(([url]) => String(url).includes(v.calls.made[2].id))).toBe(true);
	});

	it('hands the side panel the rows of the month shown, in the order drawn', async () => {
		// Mutation: every row handed on (another month's and one without a date among them), or the rows' own order kept.
		const v = mountCalendar((due) => [
			stored('r1', { [due]: { date: '2026-12-20' } }),
			stored('r2', { [due]: { date: '2026-12-03' } }),
			stored('r3', { [due]: { date: '2027-02-10' } }),
			stored('r4')
		]);
		await expect.poll(() => v.container.querySelectorAll('[data-event]').length).toBe(2);
		await expect.poll(() => panelRows.ids).toEqual(['r2', 'r1']);
	});
});
