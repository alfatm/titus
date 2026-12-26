/**
 * The Chromium project: a database's board as a member uses it. The owner is played by the test: it keeps the rows,
 * writes what `onset` and `onplace` hand it, groups them again as a view does, and records every call. Pointer drags are
 * dispatched as the browser sends them. Each test names in a comment the mutation it catches.
 */
import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { flushSync, mount, tick, unmount } from 'svelte';
import { SvelteMap } from 'svelte/reactivity';

import '../../../../app.css';
import { menuState } from '#lib/ui/menu-state.svelte';
import { DatabaseEdit } from '../../edit';
import { groupRows } from '../../group';
import { applySorts, byPosition } from '../../sort';
import type { Database, Property, Row, Value, View } from '../../types';
import DatabaseBoard, { focusCard } from '../DatabaseBoard.svelte';
import { wordsOf } from '../labels';
import { plainClick } from '../table/table-harness';

const words = wordsOf([], new Date(2026, 11, 25, 12), 'en');

const STAGE: Property = {
	id: 'st',
	name: 'Stage',
	type: 'status',
	options: [
		{ id: 'o1', name: 'Open', group: 'todo' },
		{ id: 'o2', name: 'Busy', group: 'doing' },
		{ id: 'o3', name: 'Shipped', group: 'done' }
	]
};
const NOTE: Property = { id: 'note', name: 'Note', type: 'text', options: [] };
const DUE: Property = { id: 'due', name: 'Due', type: 'date', options: [] };
const SITE: Property = { id: 'site', name: 'Site', type: 'url', options: [] };
const SIZE: Property = { id: 'size', name: 'Size', type: 'number', options: [] };
const DB: Database = { titleName: 'Name', properties: [STAGE, NOTE, DUE, SITE, SIZE], views: [] };

function boardView(over: Partial<View> = {}): View {
	return {
		id: 'v',
		name: '',
		kind: 'board',
		columns: ['title', 'st', 'note', 'due'].map((prop) => ({ prop, hidden: false, wrap: false })),
		group: 'st',
		hideEmpty: false,
		filter: null,
		sorts: [],
		...over
	};
}

let seq = 0;
function row(id: string, values: Record<string, Value> = {}, title = id.toUpperCase()): Row {
	seq++;
	return {
		id,
		title,
		icon: null,
		position: `a${String(seq).padStart(6, '0')}`,
		createdBy: '',
		createdAt: '2026-12-01T10:00:00Z',
		editedBy: '',
		editedAt: '2026-12-01T10:00:00Z',
		number: null,
		values: new Map(Object.entries(values))
	};
}

/** a, b open; c busy; d without a stage: their own order a, b, c, d. */
function fourRows(): Row[] {
	return [row('a', { st: { options: ['o1'] }, note: { text: 'alpha' } }), row('b', { st: { options: ['o1'] } }), row('c', { st: { options: ['o2'] } }), row('d')];
}

interface Calls {
	set: Array<{ row: string; prop: string; value: Value | null }>;
	place: Array<[string, string | null]>;
	open: string[];
	add: string[];
	retry: Array<[string, string]>;
	giveup: Array<[string, string]>;
	group: number;
}

const cleanups: Array<() => void> = [];
afterEach(async () => {
	for (const drop of cleanups.splice(0)) drop();
	await tick();
});

interface Options {
	rows?: Row[];
	view?: View;
	/** The owner sorts by the title. */
	sorted?: boolean;
	readonly?: boolean;
	edit?: DatabaseEdit | null;
	unstored?: ReadonlyMap<string, ReadonlyMap<string, { fault: string | null }>>;
	total?: number;
}

/** A board over the owner's rows; `root` is where it is drawn. */
function makeBoard(options: Options = {}) {
	const view = options.view ?? boardView();
	const state = new SvelteMap<string, Row[]>([['rows', options.rows ?? fourRows()]]);
	const rows = (): Row[] => state.get('rows') ?? [];
	const calls: Calls = { set: [], place: [], open: [], add: [], retry: [], giveup: [], group: 0 };
	const sorted = options.sorted ?? false;
	const target = document.createElement('div');
	target.style.cssText = 'width:1200px;padding:20px';
	document.body.append(target);
	const app = mount(DatabaseBoard, {
		target,
		props: {
			database: DB,
			view,
			get groups() {
				const own = [...rows()].sort(byPosition);
				return groupRows(sorted ? applySorts(own, [{ prop: 'title' }], DB, words) : own, view, DB, words);
			},
			get total() {
				return options.total ?? rows().length;
			},
			words,
			edit: options.edit ?? null,
			readonly: options.readonly ?? false,
			unstored: options.unstored,
			sorted,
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
			onplace: (id, after) => {
				calls.place.push([id, after]);
				const own = [...rows()].sort(byPosition);
				const moved = own.find((r) => r.id === id) as Row;
				const rest = own.filter((r) => r.id !== id);
				rest.splice(after === null ? 0 : rest.findIndex((r) => r.id === after) + 1, 0, moved);
				state.set(
					'rows',
					rest.map((r, i) => ({ ...r, position: `b${String(i).padStart(6, '0')}` }))
				);
			},
			onadd: (group) => calls.add.push(group.key),
			onopen: (id) => calls.open.push(id),
			rowEntries: (id) => [{ label: `Open ${id}`, action: () => {} }],
			onretry: (id, prop) => calls.retry.push([id, prop]),
			ongiveup: (id, prop) => calls.giveup.push([id, prop]),
			ongroup: () => calls.group++
		}
	});
	cleanups.push(() => {
		void unmount(app);
		target.remove();
	});
	flushSync();
	return { calls, root: target, rows };
}

function column(root: HTMLElement, key: string): HTMLElement {
	return root.querySelector(`[data-col="${key}"]`) as HTMLElement;
}

function card(root: HTMLElement, key: string, id: string): HTMLElement {
	return column(root, key).querySelector(`[data-board-card][data-row="${id}"]`) as HTMLElement;
}

function cardIds(root: HTMLElement, key: string): string[] {
	return Array.from(column(root, key).querySelectorAll<HTMLElement>('[data-board-card]')).map((c) => c.dataset.row ?? '');
}

function pointer(type: string, x: number, y: number, at: EventTarget = window): void {
	at.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true, clientX: x, clientY: y }));
}

/** Press `from` and move to (x, y) past the slop; answers what lets go there. */
function dragTo(from: HTMLElement, x: number, y: number): () => void {
	const box = from.getBoundingClientRect();
	pointer('pointerdown', box.left + 20, box.top + 10, from);
	pointer('pointermove', box.left + 30, box.top + 20);
	pointer('pointermove', x, y);
	flushSync();
	return () => {
		pointer('pointerup', x, y);
		flushSync();
	};
}

/** The middle of column `key` across, and `dy` below the top of card `id` in it (or of the column's head). */
function spot(root: HTMLElement, key: string, id: string | null, edge: 'top' | 'bottom'): [number, number] {
	const col = column(root, key).getBoundingClientRect();
	const box = (id === null ? column(root, key) : card(root, key, id)).getBoundingClientRect();
	return [col.left + col.width / 2, edge === 'top' ? box.top + 2 : box.bottom - 2];
}

function line(): HTMLElement | null {
	return document.querySelector<HTMLElement>('[data-drop-line]');
}

describe('the board', () => {
	// Mutation: the no-value column put last, the grouped property shown on the card, an empty value drawn, or a
	// property not named to a screen reader.
	it('draws a column a group, no value first, and a card its shown values', () => {
		const { root } = makeBoard();
		expect(Array.from(root.querySelectorAll<HTMLElement>('[data-col]')).map((c) => c.dataset.col)).toEqual(['', 'o1', 'o2', 'o3']);
		expect(column(root, '').querySelector('.ch')?.textContent).toContain('No Stage');
		expect(column(root, 'o1').getAttribute('aria-label')).toBe('Open, cards: 2');
		const a = card(root, 'o1', 'a');
		expect(Array.from(a.querySelectorAll<HTMLElement>('[data-card-prop]')).map((p) => p.dataset.cardProp)).toEqual(['note']);
		expect(a.querySelector('[data-card-prop]')?.getAttribute('title')).toBe('Note');
		expect(a.querySelector('[data-card-prop]')?.textContent).toContain('Note: ');
		expect(card(root, 'o1', 'b').querySelectorAll('[data-card-prop]')).toHaveLength(0);
	});

	// Mutation: a drop writing no value, the old value kept, the place taken from the card above instead of the one it
	// lands behind, or the line not drawn where no sort stands.
	it('drags a card into another column behind the card it lands after', () => {
		const { root, calls } = makeBoard();
		const up = dragTo(card(root, 'o1', 'a'), ...spot(root, 'o2', 'c', 'bottom'));
		expect(document.querySelector('[data-drag-ghost]')?.textContent).toBe('A');
		expect(column(root, 'o2').hasAttribute('data-drop-on')).toBe(true);
		expect(line()?.hidden).toBe(false);
		up();
		expect(calls.set).toEqual([{ row: 'a', prop: 'st', value: { options: ['o2'] } }]);
		expect(calls.place).toEqual([['a', 'c']]);
		expect(cardIds(root, 'o2')).toEqual(['c', 'a']);
		expect(document.querySelector('[data-drag-ghost]')).toBeNull();
		expect(line()).toBeNull();
		expect(column(root, 'o2').hasAttribute('data-drop-on')).toBe(false);
	});

	// Mutation: a card dropped before a column's first card placed first among all the rows, or behind itself.
	it('places a card dropped before a column’s first card after the row standing before that card', () => {
		const { root, calls } = makeBoard();
		dragTo(card(root, 'o1', 'b'), ...spot(root, 'o2', 'c', 'top'))();
		expect(calls.place).toEqual([['b', 'a']]);
		dragTo(card(root, 'o2', 'b'), ...spot(root, 'o1', 'a', 'top'))();
		expect(calls.place.at(-1)).toEqual(['b', null]);
	});

	// Mutation: a move within a column writing the value again, or a card dropped where it stood calling the owner.
	it('moves a card within its column by its place alone, and not at all where it stood', () => {
		const { root, calls } = makeBoard();
		dragTo(card(root, 'o1', 'a'), ...spot(root, 'o1', 'a', 'top'))();
		expect(calls.place).toEqual([]);
		dragTo(card(root, 'o1', 'b'), ...spot(root, 'o1', 'a', 'top'))();
		expect(calls.set).toEqual([]);
		expect(calls.place).toEqual([['b', null]]);
		expect(cardIds(root, 'o1')).toEqual(['b', 'a']);
	});

	// Mutation: a sorted board placing the row or drawing the line, or moving it within its column.
	it('writes the group alone where a sort stands', () => {
		const { root, calls } = makeBoard({ sorted: true });
		const up = dragTo(card(root, 'o1', 'a'), ...spot(root, 'o2', 'c', 'top'));
		expect(line()?.hidden).toBe(true);
		up();
		expect(calls.set).toEqual([{ row: 'a', prop: 'st', value: { options: ['o2'] } }]);
		dragTo(card(root, 'o1', 'b'), ...spot(root, 'o1', null, 'top'))();
		expect(calls.place).toEqual([]);
	});

	// Mutation: Escape not ending the drag, or the drop still made when the pointer is let go after it.
	it('drops nothing after Escape', () => {
		const { root, calls } = makeBoard();
		const up = dragTo(card(root, 'o1', 'a'), ...spot(root, 'o2', 'c', 'bottom'));
		window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
		expect(document.querySelector('[data-drag-ghost]')).toBeNull();
		up();
		expect(calls.set).toEqual([]);
		expect(calls.place).toEqual([]);
	});

	// Mutation: a press let go without moving dragging the card instead of opening it, or opening after a drag.
	it('opens a card on a press without a drag, not after one', () => {
		const { root, calls } = makeBoard();
		const a = card(root, 'o1', 'a');
		const box = a.getBoundingClientRect();
		pointer('pointerdown', box.left + 20, box.top + 10, a);
		pointer('pointermove', box.left + 22, box.top + 11);
		pointer('pointerup', box.left + 22, box.top + 11);
		expect(calls.open).toEqual(['a']);
		expect(document.querySelector('[data-drag-ghost]')).toBeNull();
		dragTo(card(root, 'o1', 'b'), ...spot(root, 'o3', null, 'top'))();
		expect(calls.open).toEqual(['a']);
	});

	// Mutation: a card opened by the pointer's press alone.
	it('opens a card once by a screen reader’s click, which no pointer made', () => {
		const { root, calls } = makeBoard();
		plainClick(card(root, 'o1', 'a'));
		expect(calls.open).toEqual(['a']);
	});

	// Mutation: a range's column taking a drop (a value made up), its title not saying why, or the column of no value
	// refusing what it can say (a cleared number).
	it('refuses a column whose value cannot be said, and says why', () => {
		const rows = [row('x', { size: { number: 5 } }), row('y', { size: { number: 12 } })];
		const { root, calls } = makeBoard({ rows, view: boardView({ group: 'size', grouping: { step: 10 } }) });
		const up = dragTo(card(root, '0', 'x'), ...spot(root, '10', 'y', 'bottom'));
		const refused = column(root, '10');
		expect(refused.hasAttribute('data-drop-on')).toBe(true);
		expect(refused.hasAttribute('data-refuses')).toBe(true);
		expect(refused.title).toBe('Cards do not move between ranges: change the number on the card');
		up();
		expect(calls.set).toEqual([]);
		expect(refused.title).toBe('');
		dragTo(card(root, '0', 'x'), ...spot(root, '', null, 'top'))();
		expect(calls.set).toEqual([{ row: 'x', prop: 'size', value: null }]);
	});

	// Mutation: a card dropped into another week landing on the week's first day, losing its time, or the weeks counted
	// from Monday for an English reader.
	it('drags a card between weeks, its weekday and its time kept', () => {
		const rows = [row('x', { due: { date: '2026-12-23T18:00' } }), row('y', { due: { date: '2027-01-04' } })];
		const { root, calls } = makeBoard({ rows, view: boardView({ group: 'due', grouping: { by: 'week' } }) });
		expect(Array.from(root.querySelectorAll<HTMLElement>('[data-col]')).map((c) => c.dataset.col)).toEqual(['', '2026-12-20', '2027-01-03']);
		expect(column(root, '2027-01-03').querySelector('.ch')?.textContent).toContain('Week of Jan 3, 2027');
		dragTo(card(root, '2026-12-20', 'x'), ...spot(root, '2027-01-03', 'y', 'bottom'))();
		expect(calls.set).toEqual([{ row: 'x', prop: 'due', value: { date: '2027-01-06T18:00' } }]);
		expect(cardIds(root, '2027-01-03')).toEqual(['y', 'x']);
	});
});

describe('the board from the keyboard', () => {
	// Mutation: more than one Tab stop among the cards, arrows not crossing columns, Home and End not reaching the
	// column's ends, or Enter not opening.
	it('walks the cards with the arrows and opens with Enter', async () => {
		const { root, calls } = makeBoard();
		expect(root.querySelectorAll('[data-item][tabindex="0"]')).toHaveLength(1);
		expect(focusCard('a')).toBe(true);
		const key = (k: string, more: KeyboardEventInit = {}): void => {
			document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...more }));
			flushSync();
		};
		key('ArrowDown');
		expect(document.activeElement).toBe(card(root, 'o1', 'b'));
		key('ArrowRight');
		expect(document.activeElement).toBe(card(root, 'o2', 'c'));
		key('ArrowLeft');
		expect((document.activeElement as HTMLElement).dataset.row).toMatch(/^[ab]$/);
		key('End');
		expect((document.activeElement as HTMLElement).getAttribute('aria-label')).toBe('New in Open');
		key('Home');
		expect(document.activeElement).toBe(card(root, 'o1', 'a'));
		expect(root.querySelectorAll('[data-item][tabindex="0"]')).toHaveLength(1);
		key('Enter');
		expect(calls.open).toEqual(['a']);
		key('F10', { shiftKey: true });
		expect(menuState.entries).toEqual([expect.objectContaining({ label: 'Open a' })]);
		await tick();
	});

	// Mutation: every card's link a Tab stop of its own, or the focused card's link out of Tab's reach.
	it('reaches a value\'s link by Tab from the card focused alone', () => {
		const site = (id: string): Row => row(id, { st: { options: ['o1'] }, site: { text: `https://example.com/${id}` } });
		const view = boardView({ columns: ['title', 'site'].map((prop) => ({ prop, hidden: false, wrap: false })) });
		const { root } = makeBoard({ rows: [site('a'), site('b')], view });
		const stops = (): string[] =>
			Array.from(root.querySelectorAll<HTMLElement>('a[href]'))
				.filter((a) => a.tabIndex === 0)
				.map((a) => a.closest<HTMLElement>('[data-row]')?.dataset.row ?? '');
		expect(root.querySelectorAll('a[href]')).toHaveLength(2);
		// The board's stop is the first column's *New*: no card's.
		expect(stops()).toEqual([]);
		focusCard('a');
		flushSync();
		expect(stops()).toEqual(['a']);
		focusCard('b');
		flushSync();
		expect(stops()).toEqual(['b']);
	});

	// Mutation: Alt+arrow not moving the card, the focus lost with it, the move not said, or up and down moving it
	// where a sort stands.
	it('moves a card with Alt+arrows, the focus with it, and says so', async () => {
		const { root, calls } = makeBoard();
		focusCard('a');
		const key = (k: string): void => {
			document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: k, altKey: true, bubbles: true, cancelable: true }));
			flushSync();
		};
		key('ArrowRight');
		await tick();
		flushSync();
		expect(calls.set).toEqual([{ row: 'a', prop: 'st', value: { options: ['o2'] } }]);
		expect(document.activeElement).toBe(card(root, 'o2', 'a'));
		expect(root.querySelector('[data-board-said]')?.textContent).toBe('Moved to Busy');
		expect(calls.place).toEqual([['a', 'b']]);
		expect(cardIds(root, 'o2')).toEqual(['a', 'c']);
		key('ArrowDown');
		await tick();
		flushSync();
		expect(cardIds(root, 'o2')).toEqual(['c', 'a']);
		expect(calls.place.at(-1)).toEqual(['a', 'c']);
		expect(document.activeElement).toBe(card(root, 'o2', 'a'));
		expect(root.querySelector('[data-board-said]')?.textContent).toBe('2 of 2 in Busy');
	});

	// Mutation: Alt+↑ moving a card on a sorted board.
	it('keeps a sorted column’s order from the keyboard', () => {
		const { calls } = makeBoard({ sorted: true });
		focusCard('b');
		document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true, cancelable: true }));
		expect(calls.place).toEqual([]);
	});
});

describe('many cards', () => {
	// Mutation: every card drawn at once, *Show more* not adding the next ones, or the count left wrong.
	it('draws 100 cards a column and the next 100 on Show more', () => {
		const rows = Array.from({ length: 105 }, (_, i) => row(`r${i}`, { st: { options: ['o1'] } }));
		const { root } = makeBoard({ rows });
		expect(cardIds(root, 'o1')).toHaveLength(100);
		const more = column(root, 'o1').querySelector('.more') as HTMLButtonElement;
		expect(more.textContent).toBe('Show more (5 left)');
		more.click();
		flushSync();
		expect(cardIds(root, 'o1')).toHaveLength(105);
		expect(column(root, 'o1').querySelector('.more')).toBeNull();
	});

	// Mutation: a card moved into a column past its first 100 not drawn there.
	it('shows a card moved in wherever it lands', async () => {
		const rows = [...Array.from({ length: 120 }, (_, i) => row(`r${i}`, { st: { options: ['o1'] } }, `M${i}`)), row('z', { st: { options: ['o2'] } }, 'Z')];
		const { root } = makeBoard({ rows, sorted: true });
		focusCard('z');
		document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', altKey: true, bubbles: true, cancelable: true }));
		flushSync();
		await tick();
		expect(cardIds(root, 'o1')).toHaveLength(101);
		expect(cardIds(root, 'o1').at(-1)).toBe('z');
	});
});

describe('what the board says', () => {
	// Mutation: a cell on its way marked as failed, the mark told by colour alone, or its actions handing the wrong
	// row or property.
	it('marks a card whose cell was not stored, with Try again and Give up', async () => {
		const unstored = new Map([
			[
				'a',
				new Map<string, { fault: string | null }>([
					['note', { fault: 'Refused: too long' }],
					['st', { fault: null }]
				])
			],
			['b', new Map<string, { fault: string | null }>([['st', { fault: null }]])]
		]);
		const { root, calls } = makeBoard({ unstored });
		expect(card(root, 'o1', 'b').querySelector('[data-row-fault]')).toBeNull();
		const mark = card(root, 'o1', 'a').querySelector('[data-row-fault]') as HTMLButtonElement;
		expect(mark.getAttribute('aria-label')).toBe('Not saved');
		expect(mark.querySelector('svg')).not.toBeNull();
		mark.click();
		await tick();
		await new Promise((r) => setTimeout(r, 50));
		const items = Array.from(document.querySelectorAll<HTMLElement>('[data-fault-prop]'));
		expect(items.map((i) => i.dataset.faultProp)).toEqual(['note']);
		expect(items[0].textContent).toContain('Refused: too long');
		(items[0].querySelector('[aria-label="Try again to save Note"]') as HTMLButtonElement).click();
		expect(calls.retry).toEqual([['a', 'note']]);
		(items[0].querySelector('[aria-label="Give up the change of Note"]') as HTMLButtonElement).click();
		expect(calls.giveup).toEqual([['a', 'note']]);
		expect(calls.open).toEqual([]);
	});

	// Mutation: *No rows match* and *No rows yet* swapped or merged.
	it('tells no rows yet apart from no rows matching', () => {
		expect(makeBoard({ rows: [] }).root.querySelector('[data-board-empty]')?.textContent).toBe('No rows yet');
		expect(makeBoard({ rows: [], total: 4 }).root.querySelector('[data-board-empty]')?.textContent).toBe('No rows match');
		expect(makeBoard().root.querySelector('[data-board-empty]')).toBeNull();
	});

	// Mutation: the choice of a property offered on a locked database, or not offered where one can group.
	it('asks for a property to group by when the view has none', () => {
		const { root, calls } = makeBoard({ view: boardView({ group: undefined }), edit: new DatabaseEdit(new Y.Doc()) });
		expect(root.textContent).toContain('No property to group by.');
		(Array.from(root.querySelectorAll('button')).find((b) => b.textContent === 'Choose a property to group by') as HTMLButtonElement).click();
		expect(calls.group).toBe(1);
		const locked = makeBoard({ view: boardView({ group: undefined }) });
		expect(locked.root.querySelectorAll('button')).toHaveLength(0);
	});

	// Mutation: *New* handing another column's group, or a locked database losing *New* (rows are still made, D-052).
	it('makes a row in a column from New, locked too', () => {
		const { root, calls } = makeBoard();
		(column(root, 'o2').querySelector('.add') as HTMLButtonElement).click();
		expect(calls.add).toEqual(['o2']);
	});

	// Mutation: the trash's board dragging, moving by keys, offering New or the card's menu, or not opening a card.
	it('only opens cards in the trash', () => {
		const { root, calls } = makeBoard({ readonly: true });
		expect(root.querySelectorAll('.add')).toHaveLength(0);
		expect(root.querySelectorAll('[aria-label="Card actions"]')).toHaveLength(0);
		const up = dragTo(card(root, 'o1', 'a'), ...spot(root, 'o2', 'c', 'bottom'));
		expect(document.querySelector('[data-drag-ghost]')).toBeNull();
		up();
		card(root, 'o1', 'a').click();
		expect(calls.open).toEqual(['a']);
		focusCard('a');
		document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, bubbles: true, cancelable: true }));
		expect(calls.set).toEqual([]);
		expect(calls.place).toEqual([]);
	});
});
