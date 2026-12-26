/**
 * The Chromium project: a database as a calendar, as a member uses it. The owner is played by the test: it keeps the
 * rows and the month shown, writes what `onset` hands it, and records every call. Pointer drags are dispatched as the
 * browser sends them. Each test names in a comment the mutation it catches.
 */
import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { flushSync, mount, tick, unmount } from 'svelte';
import { SvelteMap } from 'svelte/reactivity';

import '../../../app.css';
import { DatabaseEdit } from '../edit';
import { readDatabase } from '../read';
import type { Database, Property, Row, Value, View } from '../types';
import DatabaseCalendar from './DatabaseCalendar.svelte';
import { wordsOf } from './labels';
import { plainClick } from './table/table-harness';

/** Today is Friday, 25 December 2026; weeks start on Sunday. */
const words = wordsOf([], new Date(2026, 11, 25, 12), 'en');

const DUE: Property = { id: 'due', name: 'Due', type: 'date', options: [] };
const NOTE: Property = { id: 'note', name: 'Note', type: 'text', options: [] };
const DB: Database = { titleName: 'Name', properties: [NOTE, DUE], views: [] };

function calendarView(over: Partial<View> = {}): View {
	return {
		id: 'v',
		name: '',
		kind: 'calendar',
		columns: ['title', 'note', 'due'].map((prop) => ({ prop, hidden: false, wrap: false })),
		hideEmpty: false,
		filter: null,
		sorts: [],
		date: 'due',
		...over
	};
}

function row(id: string, due?: Value, title = id.toUpperCase()): Row {
	return {
		id,
		title,
		icon: null,
		position: id,
		createdBy: '',
		createdAt: '2026-12-01T10:00:00Z',
		editedBy: '',
		editedAt: '2026-12-01T10:00:00Z',
		number: null,
		values: new Map(due === undefined ? [] : [['due', due]])
	};
}

interface Calls {
	set: Array<{ row: string; prop: string; value: Value | null }>;
	open: string[];
	add: string[];
}

const cleanups: Array<() => void> = [];
afterEach(async () => {
	for (const drop of cleanups.splice(0)) drop();
	await tick();
});

interface Options {
	rows?: Row[];
	view?: View;
	database?: Database;
	readonly?: boolean;
	edit?: DatabaseEdit | null;
	unstored?: ReadonlyMap<string, ReadonlyMap<string, { fault: string | null }>>;
	width?: number;
}

/** A calendar over the owner's rows, showing December 2026. */
function makeCalendar(options: Options = {}) {
	const state = new SvelteMap<string, unknown>([
		['rows', options.rows ?? [row('t', { date: '2026-12-09T15:00' }), row('r', { date: '2026-12-14', end: '2026-12-16' }), row('n')]],
		['month', '2026-12-01']
	]);
	const rows = (): Row[] => state.get('rows') as Row[];
	const calls: Calls = { set: [], open: [], add: [] };
	const target = document.createElement('div');
	target.style.cssText = `width:${options.width ?? 1000}px;padding:20px`;
	document.body.append(target);
	const app = mount(DatabaseCalendar, {
		target,
		props: {
			get database() {
				return options.database ?? DB;
			},
			view: options.view ?? calendarView(),
			get rows() {
				return rows();
			},
			get total() {
				return rows().length;
			},
			words,
			edit: options.edit ?? null,
			readonly: options.readonly ?? false,
			unstored: options.unstored,
			get month() {
				return state.get('month') as string;
			},
			set month(next: string) {
				state.set('month', next);
			},
			onset: (cells) => {
				for (const cell of cells) {
					calls.set.push({ row: cell.row, prop: cell.field.id, value: cell.value });
					state.set(
						'rows',
						rows().map((r) => {
							if (r.id !== cell.row) return r;
							const values = new Map(r.values);
							if (cell.value === null) values.delete(cell.field.id);
							else values.set(cell.field.id, cell.value);
							return { ...r, values };
						})
					);
				}
			},
			onadd: (day) => calls.add.push(day),
			onopen: (id) => calls.open.push(id),
			rowEntries: (id) => [{ label: `Open ${id}`, action: () => {} }],
			onretry: () => {},
			ongiveup: () => {}
		}
	});
	cleanups.push(() => {
		void unmount(app);
		target.remove();
	});
	flushSync();
	return { calls, root: target, app, month: () => state.get('month') as string };
}

function day(root: HTMLElement, d: string): HTMLElement {
	return root.querySelector(`[data-day="${d}"]`) as HTMLElement;
}

function events(root: HTMLElement, id: string): HTMLElement[] {
	return Array.from(root.querySelectorAll<HTMLElement>(`[data-event][data-row="${id}"]`));
}

function pointer(type: string, x: number, y: number, at: EventTarget = window): void {
	at.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true, clientX: x, clientY: y }));
}

/** The middle of day `d`'s column, a little under its number. */
function spot(root: HTMLElement, d: string): [number, number] {
	const box = day(root, d).getBoundingClientRect();
	return [box.left + box.width / 2, box.top + 40];
}

/** Press `from` at (x0, y0), move to (x, y) and let go. */
function drag(from: HTMLElement, [x0, y0]: [number, number], [x, y]: [number, number]): void {
	pointer('pointerdown', x0, y0, from);
	pointer('pointermove', x0 + 10, y0 + 6);
	pointer('pointermove', x, y);
	flushSync();
	pointer('pointerup', x, y);
	flushSync();
}

/** A point on `el` over day `d`'s column. */
function on(el: HTMLElement, root: HTMLElement, d: string): [number, number] {
	const col = day(root, d).getBoundingClientRect();
	const box = el.getBoundingClientRect();
	return [col.left + col.width / 2, box.top + box.height / 2];
}

function key(k: string, more: KeyboardEventInit = {}): void {
	document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...more }));
	flushSync();
}

describe('the calendar', () => {
	// Mutation: the week starting on Monday in English, a range drawn day by day, the time
	// not first, an event not saying its date, or rows without a date not counted.
	it('draws the month, an event its time first, a range one bar a week, and counts the rows without a date', () => {
		const { root } = makeCalendar({ rows: [row('t', { date: '2026-12-09T15:00' }), row('r', { date: '2026-12-12', end: '2026-12-16' }), row('n'), row('m')] });
		expect(root.querySelector('[data-month]')?.textContent).toBe('December 2026');
		const days = Array.from(root.querySelectorAll<HTMLElement>('[data-day]')).map((d) => d.dataset.day);
		expect([days[0], days.at(-1), days.length]).toEqual(['2026-11-29', '2027-01-02', 35]);
		const [t] = events(root, 't');
		expect(t.textContent?.trim().startsWith('3:00')).toBe(true);
		expect(t.textContent).toContain('T');
		expect(t.getAttribute('aria-label')).toMatch(/^T, /);
		expect(events(root, 'r').map((e) => e.dataset.week)).toEqual(['2026-12-06', '2026-12-13']);
		expect(root.querySelector('[data-undated]')?.textContent).toBe('Rows without a date: 2');
		expect(day(root, '2026-12-25').getAttribute('aria-current')).toBe('date');
	});

	// Mutation: the shift counted from the bar's first day instead of the day grabbed, the time dropped, a range's end
	// left behind, more than one write, or a drop where it stood writing anything.
	it('shifts a dragged event by the days between, its time and its length kept, in one write', () => {
		const { root, calls } = makeCalendar();
		const [t] = events(root, 't');
		drag(t, on(t, root, '2026-12-09'), spot(root, '2026-12-11'));
		expect(calls.set).toEqual([{ row: 't', prop: 'due', value: { date: '2026-12-11T15:00' } }]);
		const [r] = events(root, 'r');
		drag(r, on(r, root, '2026-12-15'), spot(root, '2026-12-22'));
		expect(calls.set.at(-1)).toEqual({ row: 'r', prop: 'due', value: { date: '2026-12-21', end: '2026-12-23' } });
		const [moved] = events(root, 't');
		drag(moved, on(moved, root, '2026-12-11'), spot(root, '2026-12-11'));
		expect(calls.set).toHaveLength(2);
		expect(calls.open).toEqual([]);
	});

	// Mutation: a press let go without moving dragging instead of opening, or a screen reader's click doing nothing.
	it('opens an event on a press, and on a click no pointer made', () => {
		const { root, calls } = makeCalendar();
		const [t] = events(root, 't');
		const box = t.getBoundingClientRect();
		pointer('pointerdown', box.left + 10, box.top + 5, t);
		pointer('pointerup', box.left + 11, box.top + 5);
		expect(calls.open).toEqual(['t']);
		plainClick(t);
		expect(calls.open).toEqual(['t', 't']);
	});

	// Mutation: `+` handing another day, or not named by its day.
	it('makes a row on the day of its `+`', () => {
		const { root, calls } = makeCalendar();
		(day(root, '2026-12-03').querySelector('[data-add]') as HTMLButtonElement).click();
		expect(calls.add).toEqual(['2026-12-03']);
		expect(day(root, '2026-12-03').querySelector('[data-add]')?.getAttribute('aria-label')).toBe('New on Thursday, December 3, 2026');
	});

	// Mutation: more than five lines drawn, *+N more* counting what is drawn, or it not opening its week whole.
	it('draws five lines a day, then *+N more*, which opens the week whole', () => {
		const rows = Array.from({ length: 7 }, (_, i) => row(`e${i}`, { date: '2026-12-02' }));
		const { root } = makeCalendar({ rows });
		expect(day(root, '2026-12-02').querySelectorAll('[data-event]')).toHaveLength(5);
		const more = day(root, '2026-12-02').querySelector('[data-more]') as HTMLButtonElement;
		expect(more.getAttribute('aria-label')).toBe('2 more');
		expect(more.getAttribute('aria-expanded')).toBe('false');
		more.click();
		flushSync();
		expect(day(root, '2026-12-02').querySelectorAll('[data-event]')).toHaveLength(7);
		expect((day(root, '2026-12-02').querySelector('[data-more]') as HTMLElement).textContent?.trim()).toBe('Show less');
	});

	// Mutation: the count of *+N more* or the mark of a cell not stored cut away in a narrow calendar.
	it('keeps the count and the mark in a narrow one', () => {
		const rows = [...Array.from({ length: 6 }, (_, i) => row(`e${i}`, { date: '2026-12-02' }, `A rather long title number ${i}`))];
		const unstored = new Map([['e0', new Map([['due', { fault: 'Not sent' }]])]]);
		const { root } = makeCalendar({ rows, unstored, width: 340 });
		const cell = day(root, '2026-12-02');
		const more = cell.querySelector('[data-more]') as HTMLElement;
		expect(more.innerText.trim()).toBe('+1');
		expect(more.getBoundingClientRect().width).toBeGreaterThan(0);
		const mark = cell.querySelector('[data-event][data-row="e0"] [data-row-fault]') as HTMLElement;
		const box = mark.getBoundingClientRect();
		const ev = (cell.querySelector('[data-event][data-row="e0"]') as HTMLElement).getBoundingClientRect();
		expect(box.width).toBeGreaterThan(0);
		expect(box.right).toBeLessThanOrEqual(ev.right + 1);
	});

	// Mutation: no words when the view has no date property, its button offered without an edit, or the button
	// making no date property.
	it('says there is no date property, with a button that makes one', () => {
		const doc = new Y.Doc();
		const edit = new DatabaseEdit(doc);
		edit.addProperty({ type: 'text', name: 'Note' });
		const { root } = makeCalendar({ database: readDatabase(doc), view: calendarView({ date: undefined }), edit });
		expect(root.querySelector('[data-calendar-no-date]')?.textContent).toContain('No date property');
		(root.querySelector('[data-calendar-no-date] button') as HTMLButtonElement).click();
		expect(readDatabase(doc).properties.map((p) => [p.name, p.type])).toEqual([
			['Note', 'text'],
			['Date', 'date']
		]);
		const locked = makeCalendar({ view: calendarView({ date: undefined }), database: { ...DB, properties: [NOTE] } });
		expect(locked.root.querySelector('[data-calendar-no-date] button')).toBeNull();
	});

	// Mutation: a read-only calendar dragging, moving by keys, offering `+` or a menu, or not opening on a press.
	it('only opens rows when read-only', () => {
		const { root, calls } = makeCalendar({ readonly: true });
		expect(root.querySelector('[data-add]')).toBeNull();
		const [t] = events(root, 't');
		drag(t, on(t, root, '2026-12-09'), spot(root, '2026-12-11'));
		expect(calls.set).toEqual([]);
		t.click();
		expect(calls.open).toEqual(['t']);
		t.focus();
		key('ArrowRight', { altKey: true });
		expect(calls.set).toEqual([]);
		t.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
		expect(document.querySelector('[role="menu"]')).toBeNull();
	});

	// Mutation: a crowded month drawing every event instead of five lines a day.
	it('opens ten thousand rows of one month within a generous bound', () => {
		const rows = Array.from({ length: 10_000 }, (_, i) => row(`r${i}`, { date: `2026-12-${String((i % 31) + 1).padStart(2, '0')}` }));
		const t0 = performance.now();
		const { root } = makeCalendar({ rows });
		expect(performance.now() - t0).toBeLessThan(3000);
		expect(root.querySelectorAll('[data-event]').length).toBeLessThanOrEqual(35 * 5);
		expect(day(root, '2026-12-01').querySelector('[data-more]')?.getAttribute('aria-label')).toBe(`${Math.ceil(10_000 / 31) - 5} more`);
	});
});

describe('the calendar from the keyboard', () => {
	// Mutation: more than one Tab stop, arrows not walking the days, Enter not going into the day's events, Alt+arrows
	// not moving the event a day or a week with its time, the focus not following, nothing said, Escape not coming back
	// to the day, or PageDown not turning the month.
	it('walks the days, goes into one, moves an event by Alt+arrows and comes back', async () => {
		const { root, app, calls, month } = makeCalendar();
		expect(root.querySelectorAll('[data-calendar-grid] [tabindex="0"]')).toHaveLength(1);
		expect(app.focusFirst()).toBe(true);
		await expect.poll(() => (document.activeElement as HTMLElement | null)?.dataset.day).toBe('2026-12-25');
		for (const k of ['ArrowUp', 'ArrowUp', 'ArrowLeft', 'ArrowLeft']) key(k);
		await expect.poll(() => (document.activeElement as HTMLElement | null)?.dataset.day).toBe('2026-12-09');
		key('Enter');
		await expect.poll(() => (document.activeElement as HTMLElement | null)?.dataset.row).toBe('t');
		expect(root.querySelectorAll('[data-calendar-grid] [tabindex="0"]')).toHaveLength(1);
		key('ArrowRight', { altKey: true });
		expect(calls.set).toEqual([{ row: 't', prop: 'due', value: { date: '2026-12-10T15:00' } }]);
		await expect.poll(() => document.querySelector('[data-calendar-said]')?.textContent).toBe('Moved to Thursday, December 10, 2026');
		await expect.poll(() => document.activeElement === events(root, 't')[0]).toBe(true);
		key('ArrowDown', { altKey: true });
		expect(calls.set.at(-1)?.value).toEqual({ date: '2026-12-17T15:00' });
		await expect.poll(() => document.activeElement === events(root, 't')[0]).toBe(true);
		key('Enter');
		expect(calls.open).toEqual(['t']);
		key('Escape');
		await expect.poll(() => (document.activeElement as HTMLElement | null)?.dataset.day).toBe('2026-12-17');
		key('PageDown');
		expect(month()).toBe('2027-01-01');
		await expect.poll(() => root.querySelector('[data-month]')?.textContent).toBe('January 2027');
		await expect.poll(() => (document.activeElement as HTMLElement | null)?.dataset.day).toBe('2027-01-17');
	});

	// Mutation: a range moved by keys losing its length, or the panel's order not the order drawn.
	it('moves a range whole by keys, and answers the rows in the order drawn', async () => {
		const { root, app, calls } = makeCalendar();
		expect(app.order()).toEqual(['t', 'r']);
		expect(app.focusRow('r')).toBe(true);
		await expect.poll(() => document.activeElement === events(root, 'r')[0]).toBe(true);
		key('ArrowLeft', { altKey: true });
		expect(calls.set).toEqual([{ row: 'r', prop: 'due', value: { date: '2026-12-13', end: '2026-12-15' } }]);
		expect(app.dayForNew()).toBe('2026-12-25');
	});
});
