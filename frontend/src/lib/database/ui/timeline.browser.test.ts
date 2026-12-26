/**
 * The Chromium project: a database as a timeline, as a member uses it. The owner is played by the test: it keeps the
 * rows, the folded groups, the scale and the place looked at, writes what `onset` hands it, and records every call.
 * Pointer drags are dispatched as the browser sends them. Each test names in a comment the mutation it catches.
 */
import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { flushSync, mount, tick, unmount } from 'svelte';
import { SvelteMap, SvelteSet } from 'svelte/reactivity';

import '../../../app.css';
import * as m from '#lib/paraglide/messages.js';
import { DatabaseEdit } from '../edit';
import { groupRows } from '../group';
import type { Group } from '../group';
import type { Place, Scale } from '../timeline';
import { subLines, treeOf } from '../sub-items';
import type { Database, Property, Row, Value, View } from '../types';
import DatabaseTimeline from './DatabaseTimeline.svelte';
import { closeMenu, menuState } from '#lib/ui/menu-state.svelte';
import { wordsOf } from './labels';
import type { SubView } from './sub-rows';

/** Today is Friday, 25 December 2026. */
const words = wordsOf([], new Date(2026, 11, 25, 12), 'en');

const KIND: Property = {
	id: 'kind',
	name: 'Kind',
	type: 'select',
	options: [
		{ id: 'a', name: 'Alpha', color: 'blue' },
		{ id: 'b', name: 'Beta' }
	]
};
const DUE: Property = { id: 'due', name: 'Due', type: 'date', options: [] };
const CALC: Property = { id: 'calc', name: 'Calc', type: 'date', options: [], computed: true };
const DB: Database = { titleName: 'Name', properties: [KIND, DUE, CALC], views: [] };
/** The rows a row waits for. */
const BLK: Property = { id: 'blk', name: 'Blocked by', type: 'relation', options: [], target: 'self', role: 'blocked_by' };
/** The row a row stands under (D-064). */
const PAR: Property = { id: 'par', name: 'Parent item', type: 'relation', options: [], target: 'self', role: 'parent' };
const DB_DEPS: Database = { ...DB, properties: [...DB.properties, BLK, PAR] };

function timelineView(over: Partial<View> = {}): View {
	return {
		id: 'v',
		name: '',
		kind: 'timeline',
		columns: ['title', 'kind', 'due', 'calc'].map((prop) => ({ prop, hidden: false, wrap: false })),
		hideEmpty: false,
		filter: null,
		sorts: [],
		date: 'due',
		...over
	};
}

function row(id: string, values: Record<string, Value> = {}, title = id.toUpperCase()): Row {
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
		values: new Map(Object.entries(values))
	};
}

interface Calls {
	/** Each `onset`, its cells in order. */
	set: Array<Array<{ row: string; prop: string; value: Value | null }>>;
	open: string[];
	add: Array<{ group: string | null; day: string }>;
	scale: Scale[];
	link: Array<[string, string]>;
	addsub: Array<{ parent: string; day: string }>;
	unlink: Array<[string, string]>;
}

const cleanups: Array<() => void> = [];
afterEach(async () => {
	for (const drop of cleanups.splice(0)) drop();
	await tick();
});

interface Options {
	rows?: Row[];
	view?: View;
	scale?: Scale;
	readonly?: boolean;
	edit?: DatabaseEdit | null;
	place?: Place;
	/** Dependencies drawn over the relation `blk` of `DB_DEPS`, each link and unlink recorded. */
	deps?: boolean;
	/** Nested over the relation `par` of `DB_DEPS` (D-064): the rows opened; each *+ New sub-item* recorded. */
	nest?: { open?: string[] };
	/** The ids the filter passes; absent: all. */
	shown?: string[];
}

const DEFAULT_ROWS = (): Row[] => [row('r', { due: { date: '2026-12-20', end: '2026-12-22' } }), row('t', { due: { date: '2026-12-09T15:00' } }), row('n')];

/** A timeline over the owner's rows, by day (36 pixels a day) unless told otherwise. */
function makeTimeline(options: Options = {}) {
	const state = new SvelteMap<string, unknown>([
		['rows', options.rows ?? DEFAULT_ROWS()],
		['view', options.view ?? timelineView()],
		['scale', options.scale ?? 'day']
	]);
	const rows = (): Row[] => state.get('rows') as Row[];
	const view = (): View => state.get('view') as View;
	const folded = new SvelteSet<string>();
	const place: Place = options.place ?? {};
	const calls: Calls = { set: [], open: [], add: [], scale: [], link: [], unlink: [], addsub: [] };
	const database = options.deps === true || options.nest !== undefined ? DB_DEPS : DB;
	const shown = (): Row[] => (options.shown === undefined ? rows() : rows().filter((r) => options.shown?.includes(r.id)));
	const open = new SvelteSet<string>(options.nest?.open ?? []);
	const sub = (): SubView | null => {
		if (options.nest === undefined) return null;
		const tree = treeOf(rows(), PAR.id);
		const lines = subLines({ shown: shown(), rows: new Map(rows().map((r) => [r.id, r])), tree, open, dim: true, add: options.readonly !== true });
		return { lines: new Map([[null, lines]]), tree, field: PAR, toggle: (r, on) => void (on ? open.add(r) : open.delete(r)), add: () => null };
	};
	const target = document.createElement('div');
	target.style.cssText = 'width:1000px;padding:20px';
	document.body.append(target);
	const props = {
		get database() {
			return database;
		},
		get view() {
			return view();
		},
		get rows() {
			return shown();
		},
		get groups() {
			return view().group === undefined ? [] : groupRows(shown(), view(), database, words);
		},
		get total() {
			return rows().length;
		},
		words,
		members: [],
		edit: options.edit ?? null,
		readonly: options.readonly ?? false,
		folded,
		onfold: (key: string, fold: boolean) => void (fold ? folded.add(key) : folded.delete(key)),
		onset: (cells: ReadonlyArray<{ row: string; field: { id: string }; value: Value | null }>) => {
			calls.set.push(cells.map((cell) => ({ row: cell.row, prop: cell.field.id, value: cell.value })));
			state.set(
				'rows',
				rows().map((r) => {
					const mine = cells.filter((c) => c.row === r.id);
					if (mine.length === 0) return r;
					const values = new Map(r.values);
					for (const c of mine) {
						if (c.value === null) values.delete(c.field.id);
						else values.set(c.field.id, c.value);
					}
					return { ...r, values };
				})
			);
		},
		onadd: (group: Group | null, day: string) => void calls.add.push({ group: group === null ? null : group.key, day }),
		onopen: (id: string) => void calls.open.push(id),
		rowEntries: (id: string) => [{ label: `Open ${id}`, action: () => {} }],
		onretry: () => {},
		ongiveup: () => {},
		onhold: () => {},
		get scale() {
			return state.get('scale') as Scale;
		},
		onscale: (next: Scale) => {
			calls.scale.push(next);
			state.set('scale', next);
		},
		place,
		deps: options.deps === true ? { field: BLK, link: (from: string, to: string) => void calls.link.push([from, to]), unlink: (from: string, to: string) => void calls.unlink.push([from, to]) } : null,
		get sub() {
			return sub();
		},
		onaddsub: (parent: string, _group: Group | null, day: string) => void calls.addsub.push({ parent, day })
	};
	let app = mount(DatabaseTimeline, { target, props });
	const drop = (): void => {
		void unmount(app);
	};
	cleanups.push(() => {
		drop();
		target.remove();
	});
	flushSync();
	return {
		calls,
		root: target,
		app: () => app,
		place,
		folded,
		state,
		open,
		/** Draw it again from nothing, as a view shown anew does, over the same place. */
		redraw: () => {
			drop();
			app = mount(DatabaseTimeline, { target, props });
			flushSync();
		}
	};
}

function bar(root: HTMLElement, id: string): HTMLElement {
	return root.querySelector(`[data-timeline-bar][data-row="${id}"]`) as HTMLElement;
}

function track(root: HTMLElement, id: string): HTMLElement {
	return root.querySelector(`[data-timeline-row][data-row="${id}"] [data-track]`) as HTMLElement;
}

/** The x of the middle of today on the screen. */
function todayX(root: HTMLElement): number {
	return (root.querySelector('[data-today-line]') as HTMLElement).getBoundingClientRect().left;
}

function pointer(type: string, x: number, y: number, at: EventTarget = window): void {
	at.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true, clientX: x, clientY: y }));
}

/** The middle of `el`. */
function middle(el: HTMLElement): [number, number] {
	const box = el.getBoundingClientRect();
	return [box.left + box.width / 2, box.top + box.height / 2];
}

function key(k: string, more: KeyboardEventInit = {}): void {
	document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...more }));
	flushSync();
}

const DAY = 36;

describe('the timeline', () => {
	// Mutation: a bar a day short or long, drawn from the wrong day, a time moving its edge, its title not saying the
	// days, today not in the middle when first drawn, or rows without a date not counted.
	it('draws each bar over its days, today in the middle, and counts the rows without a date', () => {
		const { root } = makeTimeline();
		const r = bar(root, 'r').getBoundingClientRect();
		expect(r.width).toBeCloseTo(3 * DAY, 0);
		expect(Math.abs(r.left - todayX(root) - (20 - 25 - 0.5) * DAY)).toBeLessThan(1.5);
		const t = bar(root, 't').getBoundingClientRect();
		expect(t.width).toBeCloseTo(DAY, 0);
		expect(Math.abs(t.left - todayX(root) - (9 - 25 - 0.5) * DAY)).toBeLessThan(1.5);
		expect(bar(root, 'r').title).toBe('R\nDecember 20, 2026 → December 22, 2026');
		expect(track(root, 'n').getAttribute('aria-label')).toBe('N, no date');
		const scroller = root.querySelector('[data-timeline-scroll]') as HTMLElement;
		const box = scroller.getBoundingClientRect();
		const side = (root.querySelector('[data-database-timeline] .side') as HTMLElement).getBoundingClientRect().width;
		expect(Math.abs(todayX(root) - (box.left + side + (scroller.clientWidth - side) / 2))).toBeLessThan(2);
		expect(root.querySelector('[data-undated]')?.textContent).toBe('Rows without a date: 1');
	});

	// Mutation: the shift counted from the bar's first day, the days not said as it goes, a range's end left behind, the
	// cells handed in more than one step, or a drop where it was writing anything.
	it('moves a dragged bar by the days between, saying them as it goes, in one step', () => {
		const { root, calls } = makeTimeline();
		const [x, y] = middle(bar(root, 'r'));
		pointer('pointerdown', x, y, bar(root, 'r'));
		pointer('pointermove', x + 10, y);
		pointer('pointermove', x + 2 * DAY, y);
		flushSync();
		expect(root.querySelector('[data-drag-days]')?.textContent).toBe('December 22, 2026 → December 24, 2026');
		pointer('pointerup', x + 2 * DAY, y);
		flushSync();
		expect(calls.set).toEqual([[{ row: 'r', prop: 'due', value: { date: '2026-12-22', end: '2026-12-24' } }]]);
		expect(root.querySelector('[data-drag-days]')).toBeNull();
		const [x2, y2] = middle(bar(root, 'r'));
		pointer('pointerdown', x2, y2, bar(root, 'r'));
		pointer('pointermove', x2 + 10, y2);
		pointer('pointermove', x2 + 3, y2);
		pointer('pointerup', x2 + 3, y2);
		flushSync();
		expect(calls.set).toHaveLength(1);
		expect(calls.open).toEqual([]);
	});

	// Mutation: an edge moving the whole bar, a single day stretched not becoming a range or losing its time, or Escape
	// still writing what was dragged.
	it('stretches a bar by its edge, and writes nothing on Escape', () => {
		const { root, calls } = makeTimeline();
		const grip = bar(root, 't').querySelector('[data-grip="end"]') as HTMLElement;
		const [x, y] = middle(grip);
		pointer('pointerdown', x, y, grip);
		pointer('pointermove', x + 10, y);
		pointer('pointermove', x + 2 * DAY, y);
		pointer('pointerup', x + 2 * DAY, y);
		flushSync();
		expect(calls.set).toEqual([[{ row: 't', prop: 'due', value: { date: '2026-12-09T15:00', end: '2026-12-11' } }]]);
		const start = bar(root, 'r').querySelector('[data-grip="start"]') as HTMLElement;
		const [sx, sy] = middle(start);
		pointer('pointerdown', sx, sy, start);
		pointer('pointermove', sx - 10, sy);
		pointer('pointermove', sx - 3 * DAY, sy);
		flushSync();
		expect(root.querySelector('[data-drag-days]')?.textContent).toBe('December 17, 2026 → December 22, 2026');
		window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
		pointer('pointerup', sx - 3 * DAY, sy);
		flushSync();
		expect(calls.set).toHaveLength(1);
		expect(root.querySelector('[data-drag-days]')).toBeNull();
	});

	// Mutation: a press let go without moving dragging instead of opening, or a screen reader's click doing nothing.
	it('opens a bar on a press, and on a click no pointer made', () => {
		const { root, calls } = makeTimeline();
		const [x, y] = middle(bar(root, 'r'));
		pointer('pointerdown', x, y, bar(root, 'r'));
		pointer('pointerup', x + 1, y);
		expect(calls.open).toEqual(['r']);
		bar(root, 'r').click();
		expect(calls.open).toEqual(['r', 'r']);
	});

	// Mutation: a worked-out date's bar dragged or moved by keys, not told apart, or not saying why it stands still.
	it("keeps a worked-out date's bar still, saying why", async () => {
		const { root, calls, app } = makeTimeline({ view: timelineView({ date: 'calc' }), rows: [row('c', { calc: { date: '2026-12-20' } })] });
		const c = bar(root, 'c');
		expect(c.hasAttribute('data-fixed')).toBe(true);
		expect(c.querySelector('[data-grip]')).toBeNull();
		expect(c.title).toBe('C\nDecember 20, 2026\nCalc fills itself in: the bar does not move');
		const [x, y] = middle(c);
		pointer('pointerdown', x, y, c);
		pointer('pointermove', x + 10, y);
		pointer('pointermove', x + 2 * DAY, y);
		pointer('pointerup', x + 2 * DAY, y);
		flushSync();
		expect(calls.set).toEqual([]);
		c.click();
		expect(calls.open).toEqual(['c']);
		expect(app().focusRow('c')).toBe(true);
		key('ArrowRight', { altKey: true });
		expect(calls.set).toEqual([]);
		await expect.poll(() => root.querySelector('[data-timeline-said]')?.textContent).toBe('Calc fills itself in: the bar does not move');
	});

	// Mutation: a press in an empty track writing another day, or nothing; or a track with a bar taking a press as a date.
	it('dates a row by a press in its empty track', () => {
		const { root, calls } = makeTimeline();
		const n = track(root, 'n');
		const y = n.getBoundingClientRect().top + 10;
		n.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: todayX(root) + 2 * DAY, clientY: y }));
		flushSync();
		expect(calls.set).toEqual([[{ row: 'n', prop: 'due', value: { date: '2026-12-27' } }]]);
		expect(bar(root, 'n')).not.toBeNull();
		expect(track(root, 'n').getAttribute('aria-label')).toBe('N, December 27, 2026');
	});

	// Mutation: *+ New* in the track handing another day than the one under the pointer, no ghost showing it, or *+ New*
	// at the left not making the row on today.
	it('makes a row on the day under the pointer, a ghost showing it, or on today', () => {
		const { root, calls } = makeTimeline();
		const add = root.querySelector('[data-add-track]') as HTMLElement;
		const y = add.getBoundingClientRect().top + 10;
		const x = todayX(root) + 3 * DAY;
		pointer('pointermove', x, y, add);
		flushSync();
		expect(root.querySelector('[data-ghost]')?.getAttribute('data-ghost')).toBe('2026-12-28');
		expect(add.title).toBe('New on December 28, 2026');
		add.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: x, clientY: y }));
		expect(calls.add).toEqual([{ group: null, day: '2026-12-28' }]);
		(root.querySelector('.add button.new') as HTMLButtonElement).click();
		expect(calls.add.at(-1)).toEqual({ group: null, day: '2026-12-25' });
	});

	// Mutation: a scale button writing into the document or not handing the scale to the owner, or a change of scale not
	// keeping the middle of what is looked at.
	it('changes the scale by its buttons, writing nothing into the document, its middle kept', () => {
		const doc = new Y.Doc();
		const edit = new DatabaseEdit(doc);
		edit.addProperty({ type: 'date', name: 'Due' });
		const before = Y.encodeStateAsUpdate(doc);
		const { root, calls } = makeTimeline({ edit });
		const x0 = todayX(root);
		(root.querySelector('[data-scale="week"]') as HTMLButtonElement).click();
		flushSync();
		expect(calls.scale).toEqual(['week']);
		expect(root.querySelector('[data-scale="week"]')?.getAttribute('aria-pressed')).toBe('true');
		expect(bar(root, 'r').getBoundingClientRect().width).toBeCloseTo(3 * 14, 0);
		expect(Math.abs(todayX(root) - x0)).toBeLessThan(2);
		expect(calls.set).toEqual([]);
		expect(Y.encodeStateAsUpdate(doc)).toEqual(before);
	});

	// Mutation: the place looked at kept in pixels, so that a peer's row lengthening the span to the left shifts it; or
	// lost when the view is drawn again.
	it("keeps the place looked at through a peer's edit and a redraw", () => {
		const t = makeTimeline();
		const scroller = (): HTMLElement => t.root.querySelector('[data-timeline-scroll]') as HTMLElement;
		scroller().scrollLeft += 300;
		scroller().dispatchEvent(new Event('scroll'));
		flushSync();
		const x0 = todayX(t.root);
		t.state.set('rows', [...(t.state.get('rows') as Row[]), row('p', { due: { date: '2026-10-01' } })]);
		flushSync();
		expect(bar(t.root, 'p')).not.toBeNull();
		expect(Math.abs(todayX(t.root) - x0)).toBeLessThan(2);
		t.redraw();
		expect(Math.abs(todayX(t.root) - x0)).toBeLessThan(2);
		expect(t.place.left).toBeDefined();
	});

	// Mutation: a group's rows drawn under a folded heading, a bar not in its group's colour, or *+ New* of a group not
	// handing that group.
	it('groups the rows under headings that fold, each bar in its group colour', () => {
		const rows = [row('x', { kind: { options: ['a'] }, due: { date: '2026-12-20' } }), row('y', { kind: { options: ['b'] }, due: { date: '2026-12-21' } })];
		const { root, calls, folded } = makeTimeline({ rows, view: timelineView({ group: 'kind' }) });
		expect(bar(root, 'x').style.getPropertyValue('--pc')).toBe('var(--t-blue)');
		expect(bar(root, 'y').style.getPropertyValue('--pc')).toBe('');
		const head = root.querySelector('[data-line="h:a"]') as HTMLElement;
		head.focus();
		key('Enter');
		expect(folded.has('a')).toBe(true);
		expect(bar(root, 'x')).toBeNull();
		expect(bar(root, 'y')).not.toBeNull();
		const add = root.querySelector('[data-line="a:b"]') as HTMLButtonElement;
		add.click();
		expect(calls.add).toEqual([{ group: 'b', day: '2026-12-25' }]);
	});

	// Mutation: more than one Tab stop, ↑ ↓ not walking the bars, Enter not opening, Alt+← → not moving the bar a day or
	// Alt+Shift not moving its end alone, nothing said, or the menu key opening no menu.
	it('walks the bars and moves them from the keyboard', async () => {
		const { root, app, calls } = makeTimeline();
		const body = root.querySelector('[data-timeline-body]') as HTMLElement;
		expect(app().focusFirst()).toBe(true);
		await expect.poll(() => (document.activeElement as HTMLElement | null)?.closest('[data-timeline-row]')?.getAttribute('data-row')).toBe('r');
		expect(body.querySelectorAll('[tabindex="0"]')).toHaveLength(1);
		key('ArrowDown');
		await expect.poll(() => (document.activeElement as HTMLElement | null)?.closest('[data-timeline-row]')?.getAttribute('data-row')).toBe('t');
		key('ArrowUp');
		key('Enter');
		expect(calls.open).toEqual(['r']);
		key('ArrowRight', { altKey: true });
		expect(calls.set).toEqual([[{ row: 'r', prop: 'due', value: { date: '2026-12-21', end: '2026-12-23' } }]]);
		await expect.poll(() => root.querySelector('[data-timeline-said]')?.textContent).toBe('Now December 21, 2026 → December 23, 2026');
		key('ArrowLeft', { altKey: true, shiftKey: true });
		expect(calls.set.at(-1)).toEqual([{ row: 'r', prop: 'due', value: { date: '2026-12-21', end: '2026-12-22' } }]);
		key('ArrowLeft');
		expect((document.activeElement as HTMLElement | null)?.dataset.prop).toBe('title');
		key('F10', { shiftKey: true });
		expect(menuState.entries).toEqual([expect.objectContaining({ label: 'Open r' })]);
		closeMenu();
	});

	// Mutation: a timeline in the trash dragging, moving by keys, dating an empty track, offering *+ New*, or not opening.
	it('only opens rows when read-only', () => {
		const { root, calls, app } = makeTimeline({ readonly: true });
		expect(root.querySelector('[data-add-track]')).toBeNull();
		const [x, y] = middle(bar(root, 'r'));
		pointer('pointerdown', x, y, bar(root, 'r'));
		pointer('pointermove', x + 2 * DAY, y);
		pointer('pointerup', x + 2 * DAY, y);
		const n = track(root, 'n');
		n.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: todayX(root), clientY: n.getBoundingClientRect().top + 10 }));
		expect(calls.set).toEqual([]);
		bar(root, 'r').click();
		expect(calls.open).toEqual(['r']);
		expect(app().focusRow('r')).toBe(true);
		key('ArrowRight', { altKey: true });
		expect(calls.set).toEqual([]);
	});
});

describe('dependencies on the timeline', () => {
	/** `r` on 20–22 December; `w` waits for it from the 21st (late), `x` from the 24th; `n` has no date. */
	const linked = (): Row[] => [
		row('r', { due: { date: '2026-12-20', end: '2026-12-22' } }),
		row('w', { due: { date: '2026-12-21', end: '2026-12-23' }, blk: { rows: ['r'] } }),
		row('x', { due: { date: '2026-12-24' }, blk: { rows: ['r'] } }),
		row('n')
	];
	const arrow = (root: HTMLElement, from: string, to: string): SVGGElement | null => root.querySelector(`[data-dep-arrows] [data-dep-from="${from}"][data-dep-to="${to}"]`);
	/** Where an arrow starts and ends on the screen: its path starts at its first point and ends on a run across. */
	function ends(root: HTMLElement, from: string, to: string): { x1: number; x2: number } {
		const svg = (root.querySelector('[data-dep-arrows]') as SVGSVGElement).getBoundingClientRect();
		const d = (arrow(root, from, to)?.querySelector('.dep-ln') as SVGPathElement).getAttribute('d') ?? '';
		const nums = (d.match(/-?\d+(\.\d+)?/g) ?? []).map(Number);
		return { x1: svg.left + nums[0], x2: svg.left + nums[nums.length - 1] };
	}

	// Mutation: an arrow drawn from the start of the bar waited for or to the end of the one waiting, a late follower not
	// marked (or one in time marked), the arrow not saying what it links, or arrows drawn where dependencies are off.
	it("draws an arrow from a bar's end to the start of what waits for it, red and said when late", () => {
		const { root } = makeTimeline({ rows: linked(), deps: true });
		const late = arrow(root, 'r', 'w');
		expect(late?.hasAttribute('data-late')).toBe(true);
		expect(arrow(root, 'r', 'x')?.hasAttribute('data-late')).toBe(false);
		expect(late?.querySelector('title')?.textContent).toBe('R → W\nThis row starts before what it waits for ends\nPress to remove the dependency');
		const { x1, x2 } = ends(root, 'r', 'x');
		expect(Math.abs(x1 - bar(root, 'r').getBoundingClientRect().right)).toBeLessThan(1.5);
		expect(Math.abs(x2 - bar(root, 'x').getBoundingClientRect().left)).toBeLessThan(1.5);
		const off = makeTimeline({ rows: linked() });
		expect(off.root.querySelector('[data-dep-arrows]')).toBeNull();
		expect(off.root.querySelector('[data-dep-dot]')).toBeNull();
	});

	// Mutation: the arrow left where the bar was while it is dragged, or the follower moved with it before it is let go.
	it('follows a bar while it is dragged, its followers staying put', () => {
		const { root } = makeTimeline({ rows: linked(), deps: true });
		const before = ends(root, 'r', 'x');
		const xLeft = bar(root, 'x').getBoundingClientRect().left;
		const [x, y] = middle(bar(root, 'r'));
		pointer('pointerdown', x, y, bar(root, 'r'));
		pointer('pointermove', x + 10, y);
		pointer('pointermove', x + 2 * DAY, y);
		flushSync();
		expect(ends(root, 'r', 'x').x1 - before.x1).toBeCloseTo(2 * DAY, 0);
		expect(bar(root, 'x').getBoundingClientRect().left).toBeCloseTo(xLeft, 0);
		pointer('pointerup', x + 2 * DAY, y);
		flushSync();
	});

	// Mutation: the dot linking the wrong way round, the line under it not marked, a drop on its own line linking it to
	// itself, or Escape still linking.
	it("links a row by the dot dragged onto its line, marks that line, and links nothing on Escape", () => {
		const { root, calls } = makeTimeline({ rows: linked(), deps: true });
		const dot = root.querySelector('[data-dep-dot="x"]') as HTMLElement;
		const [x, y] = middle(dot);
		// the frame is narrower than the timeline: let go over the part of the track it shows
		const side = (root.querySelector('[data-database-timeline] .side') as HTMLElement).getBoundingClientRect().right;
		const nx = (side + window.innerWidth) / 2;
		const ny = middle(track(root, 'n'))[1];
		pointer('pointerdown', x, y, dot);
		pointer('pointermove', nx, ny);
		flushSync();
		expect(root.querySelector('[data-timeline-row][data-row="n"]')?.classList.contains('dep-on')).toBe(true);
		expect(root.querySelector('[data-dep-new]')).not.toBeNull();
		pointer('pointerup', nx, ny);
		flushSync();
		expect(calls.link).toEqual([['x', 'n']]);
		expect(root.querySelector('[data-dep-new]')).toBeNull();
		expect(root.querySelector('.dep-on')).toBeNull();

		const again = root.querySelector('[data-dep-dot="x"]') as HTMLElement;
		pointer('pointerdown', x, y, again);
		pointer('pointermove', x - 5, y);
		pointer('pointerup', x - 5, y);
		pointer('pointerdown', x, y, again);
		pointer('pointermove', nx, ny);
		window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
		pointer('pointerup', nx, ny);
		flushSync();
		expect(calls.link).toEqual([['x', 'n']]);
		expect(root.querySelector('[data-dep-new]')).toBeNull();
	});

	// Mutation: a press on an arrow taking apart another link or none, or one in the trash taking it apart or offering the dot.
	it('takes a link apart on a press on its arrow, and only reads in the trash', () => {
		const { root, calls } = makeTimeline({ rows: linked(), deps: true });
		arrow(root, 'r', 'x')?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
		expect(calls.unlink).toEqual([['r', 'x']]);
		const trash = makeTimeline({ rows: linked(), deps: true, readonly: true });
		expect(arrow(trash.root, 'r', 'w')).not.toBeNull();
		expect(trash.root.querySelector('[data-dep-dot]')).toBeNull();
		arrow(trash.root, 'r', 'w')?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
		expect(trash.calls.unlink).toEqual([]);
	});
});

describe('sub-items on the timeline', () => {
	const under = (id: string): Record<string, Value> => ({ par: { rows: [id] } });
	/** `a` with `a1` under it, `a1x` under that; `b` at the top. */
	const family = (more: Record<string, Record<string, Value>> = {}): Row[] => [
		row('a', { due: { date: '2026-12-20', end: '2026-12-22' }, ...more.a }),
		row('a1', { due: { date: '2026-12-23' }, ...under('a'), ...more.a1 }),
		row('a1x', { due: { date: '2026-12-24' }, ...under('a1') }),
		row('b', { due: { date: '2026-12-21' }, ...more.b })
	];
	const drawnRows = (root: HTMLElement): string[] => [...root.querySelectorAll<HTMLElement>('[data-timeline-row]')].map((el) => el.dataset.row ?? '');
	const lineOf = (root: HTMLElement, id: string): HTMLElement => root.querySelector(`[data-timeline-row][data-row="${id}"]`) as HTMLElement;
	const titleOf = (root: HTMLElement, id: string): HTMLElement => lineOf(root, id).querySelector('[data-prop="title"]') as HTMLElement;

	// Mutation: the rows laid flat, a folded row's sub-items drawn, the toggle opening nothing, a sub-item not indented at
	// its depth, *+ New sub-item* missing under an open parent, handing a day other than today or the one pressed, or
	// handing *+ New* instead.
	it('nests the rows under a toggle, and makes a sub-item on today or on the day pressed', () => {
		const { root, calls } = makeTimeline({ rows: family(), nest: {} });
		expect(drawnRows(root)).toEqual(['a', 'b']);
		expect(lineOf(root, 'a').getAttribute('aria-expanded')).toBe('false');
		(titleOf(root, 'a').querySelector('[data-sub-toggle]') as HTMLElement).click();
		flushSync();
		expect(drawnRows(root)).toEqual(['a', 'a1', 'b']);
		expect(lineOf(root, 'a1').getAttribute('aria-level')).toBe('2');
		expect((titleOf(root, 'a1').querySelector('.ind') as HTMLElement).getBoundingClientRect().width).toBeCloseTo(18, 0);
		expect(calls.set).toEqual([]);
		const add = root.querySelector('[data-sub-add="a"]') as HTMLElement;
		add.click();
		expect(calls.addsub).toEqual([{ parent: 'a', day: '2026-12-25' }]);
		const addTrack = add.closest('[role="row"]')?.querySelector('[data-add-track]') as HTMLElement;
		addTrack.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: todayX(root) - 2 * DAY, clientY: addTrack.getBoundingClientRect().top + 10 }));
		expect(calls.addsub.at(-1)).toEqual({ parent: 'a', day: '2026-12-23' });
		expect(calls.add).toEqual([]);
	});

	// Mutation: Alt+→ or Alt+← on a title not opening or folding its row, Alt+Shift+→ not moving it under the row above,
	// the focus lost with the move, or Alt+→ on the track no longer moving the bar.
	it('opens, folds and moves a row by the keys on its title, its bar still moved by those on its track', async () => {
		const { root, calls, app } = makeTimeline({ rows: family(), nest: {} });
		expect(app().focusRow('a')).toBe(true);
		key('ArrowLeft');
		key('ArrowRight', { altKey: true });
		expect(drawnRows(root)).toEqual(['a', 'a1', 'b']);
		key('ArrowLeft', { altKey: true });
		expect(drawnRows(root)).toEqual(['a', 'b']);
		expect(calls.set).toEqual([]);

		expect(app().focusRow('b')).toBe(true);
		key('ArrowLeft');
		key('ArrowRight', { altKey: true, shiftKey: true });
		expect(calls.set).toEqual([[{ row: 'b', prop: 'par', value: { rows: ['a'] } }]]);
		await tick();
		flushSync();
		expect(drawnRows(root)).toEqual(['a', 'a1', 'b']);
		expect((document.activeElement as HTMLElement | null)?.closest('[data-timeline-row]')?.getAttribute('data-row')).toBe('b');
		expect((document.activeElement as HTMLElement | null)?.dataset.prop).toBe('title');
		key('ArrowRight');
		key('ArrowRight', { altKey: true });
		expect(calls.set.at(-1)).toEqual([{ row: 'b', prop: 'due', value: { date: '2026-12-22' } }]);
	});

	// Mutation: a parent the filter hides left out (its sub-item at the top) or drawn as a row of its own, not saying
	// why, its bar dragged or stretched, its side cell edited.
	it('draws a parent the filter hides dimmed, its bar never moved by hand', () => {
		const { root, calls } = makeTimeline({ rows: family(), nest: {}, shown: ['a1', 'b'] });
		expect(drawnRows(root)).toEqual(['a', 'a1', 'b']);
		expect(lineOf(root, 'a').hasAttribute('data-dimmed')).toBe(true);
		expect(lineOf(root, 'a').title).toBe(m.db_sub_dimmed());
		expect(lineOf(root, 'a1').hasAttribute('data-dimmed')).toBe(false);
		expect(bar(root, 'a').querySelector('[data-grip]')).toBeNull();
		const [x, y] = middle(bar(root, 'a'));
		pointer('pointerdown', x, y, bar(root, 'a'));
		pointer('pointermove', x + 10, y);
		pointer('pointermove', x + 2 * DAY, y);
		pointer('pointerup', x + 2 * DAY, y);
		flushSync();
		expect(calls.set).toEqual([]);
		expect(root.querySelector('[data-undated]')).toBeNull();
	});

	// Mutation: an arrow drawn to a row folded away (to nowhere), or none once it is opened.
	it('draws no arrow to a row folded away', () => {
		const { root, open } = makeTimeline({ rows: family({ a1: { blk: { rows: ['b'] } } }), nest: {}, deps: true });
		expect(root.querySelector('[data-dep-from="b"][data-dep-to="a1"]')).toBeNull();
		open.add('a');
		flushSync();
		expect(root.querySelector('[data-dep-from="b"][data-dep-to="a1"]')).not.toBeNull();
	});

	// Mutation: no toggle without the table at the left, or a press on it dating the row or opening it.
	it("stands the toggle in the track's corner without the table at the left", () => {
		const { root, calls } = makeTimeline({ rows: family(), nest: {}, view: timelineView({ noSide: true }) });
		const toggle = lineOf(root, 'a').querySelector('[data-track] .corner [data-sub-toggle]') as HTMLElement;
		toggle.click();
		flushSync();
		expect(drawnRows(root)).toEqual(['a', 'a1', 'b']);
		expect(calls.set).toEqual([]);
		expect(calls.open).toEqual([]);
	});
});
