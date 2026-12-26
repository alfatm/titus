/**
 * The Chromium project: a database's list as a member uses it. The owner is played by the test: a real database
 * document, rows kept in a reactive store, written by `onset` and placed by `onplace`, grouped again as a view does, and
 * every call recorded. Pointer drags are dispatched as the browser sends them. Each test names in a comment the mutation
 * it catches.
 */
import { userEvent } from 'vitest/browser';
import { afterEach, describe, expect, it } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import { SvelteMap, SvelteSet } from 'svelte/reactivity';

import '../../../../app.css';
import { groupRows } from '../../group';
import type { Group } from '../../group';
import { observeDatabase, readDatabase } from '../../read';
import type { Database, Field, Row, Value, View } from '../../types';
import DatabaseList from '../DatabaseList.svelte';
import { dragTo, frames, makeDatabase, makeRow, placed, plainClick, pointer, words } from '../table/table-harness';

interface Options {
	rows?: (ids: ReturnType<typeof makeDatabase>['ids'] & { due: string; site: string }) => Row[];
	readonly?: boolean;
	sorted?: boolean;
	group?: 'kind' | 'due' | 'site';
	height?: number;
	unstored?: Map<string, Map<string, { fault: string | null }>>;
}

interface Seen {
	sets: Array<[string, string, Value | null]>;
	places: Array<[string, string | null]>;
	opened: string[];
	adds: Array<string | null>;
	menus: string[];
	holds: Array<string | null>;
}

const cleanups: Array<() => void> = [];
afterEach(async () => {
	for (const drop of cleanups.splice(0)) drop();
	await tick();
});

/** A list over the owner's rows, in a scroller of its own; a button after it to Tab out to. */
function mountList(options: Options = {}) {
	const base = makeDatabase();
	const due = base.edit.addProperty({ type: 'date', name: 'Due' }) as string;
	const site = base.edit.addProperty({ type: 'url', name: 'Site' }) as string;
	const ids = { ...base.ids, due, site };
	const state = new SvelteMap<string, unknown>();
	state.set('db', readDatabase(base.doc));
	const stop = observeDatabase(base.doc, () => state.set('db', readDatabase(base.doc)));
	if (options.group !== undefined) base.edit.setGroup((state.get('db') as Database).views[0].id, options.group === 'kind' ? ids.kind : options.group === 'site' ? site : due);
	if (options.group === 'site') base.edit.setGroupBy((state.get('db') as Database).views[0].id, 'alpha');
	state.set('rows', options.rows?.(ids) ?? [makeRow('r1', 'One'), makeRow('r2', 'Two'), makeRow('r3', 'Three')]);
	const folded = new SvelteSet<string>();
	const seen: Seen = { sets: [], places: [], opened: [], adds: [], menus: [], holds: [] };
	const db = (): Database => state.get('db') as Database;
	const view = (): View => db().views[0];
	const rows = (): Row[] => state.get('rows') as Row[];
	const setRows = (next: Row[]): void => void state.set('rows', next);
	let made = 0;

	const box = document.createElement('div');
	box.style.cssText = `height:${options.height ?? 400}px;width:800px;overflow:auto;position:relative`;
	const after = document.createElement('button');
	after.textContent = 'after';
	document.body.append(box, after);
	const app = mount(DatabaseList, {
		target: box,
		props: {
			get database() {
				return db();
			},
			get view() {
				return view();
			},
			get rows() {
				return rows();
			},
			get groups() {
				return view().group === undefined ? [] : groupRows(rows(), view(), db(), words);
			},
			get total() {
				return Number(state.get('total') ?? rows().length);
			},
			words,
			readonly: options.readonly === true,
			unstored: options.unstored,
			folded,
			sorted: options.sorted === true,
			onfold: (key: string, fold: boolean) => (fold ? folded.add(key) : folded.delete(key)),
			onset: (cells: ReadonlyArray<{ row: string; field: Field; value: Value | null }>) => {
				for (const c of cells) seen.sets.push([c.row, c.field.id, c.value]);
				setRows(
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
			onplace: (id: string, to: string | null) => {
				seen.places.push([id, to]);
				setRows(placed(rows(), id, to));
			},
			onadd: (group: Group | null) => {
				seen.adds.push(group === null ? null : group.key);
				made++;
				const id = `new${made}`;
				setRows([...rows(), makeRow(id)]);
				return id;
			},
			onopen: (id: string) => void seen.opened.push(id),
			rowEntries: (id: string) => {
				seen.menus.push(id);
				return [{ label: `Open ${id}`, action: () => {} }];
			},
			onretry: () => {},
			ongiveup: () => {},
			onhold: (row: string | null) => void seen.holds.push(row)
		}
	});
	cleanups.push(() => {
		void unmount(app);
		stop();
		box.remove();
		after.remove();
	});
	flushSync();
	return { app, box, after, base, ids, seen, state, rows, setRows, folded, view };
}

const lineOf = (box: HTMLElement, row: string): HTMLElement => box.querySelector(`[data-list-row][data-row="${CSS.escape(row)}"]`) as HTMLElement;
const wrapper = (box: HTMLElement, key: string): HTMLElement => box.querySelector(`[data-key="${CSS.escape(key)}"]`) as HTMLElement;
const order = (box: HTMLElement): string[] => Array.from(box.querySelectorAll<HTMLElement>('[data-list-row]')).map((l) => l.dataset.row ?? '');
const said = (box: HTMLElement): string => box.querySelector('[data-list-said]')?.textContent ?? '';
const dropLine = (): HTMLElement | null => document.querySelector('[data-drop-line]');

/** A point over line `key`: near its top, or near its bottom. */
function at(box: HTMLElement, key: string, edge: 'top' | 'bottom'): [number, number] {
	const b = wrapper(box, key).getBoundingClientRect();
	return [b.left + 200, edge === 'top' ? b.top + 3 : b.bottom - 3];
}

async function key(k: string): Promise<void> {
	await userEvent.keyboard(k);
	await frames(1);
}

describe('the lines', () => {
	it('show the icon and title, the untitled word faint, then the values held at the right, named, in the view’s order', () => {
		// Mutation caught: an empty value drawn, the view's order not kept, a value not named to a screen reader or in a
		// title, or a row without a title left blank.
		const t = mountList({
			rows: (ids) => [
				makeRow('r1', 'One', { [ids.notes]: { text: 'alpha' }, [ids.cost]: { number: 3 } }),
				{ ...makeRow('r2', ''), icon: '🙂' }
			]
		});
		const one = lineOf(t.box, 'r1');
		expect(one.querySelector('.lt')?.textContent?.trim()).toBe('One');
		const props = Array.from(one.querySelectorAll<HTMLElement>('[data-list-prop]'));
		expect(props.map((p) => p.dataset.listProp)).toEqual([t.ids.cost, t.ids.notes]);
		expect(props[1].title).toBe('Notes');
		expect(props[1].textContent).toBe('Notes: alpha');
		const two = lineOf(t.box, 'r2');
		expect(two.querySelector('.lt .faint')?.textContent).toBe('Untitled');
		expect(two.querySelector('.lt')?.textContent).toContain('🙂');
		expect(two.querySelectorAll('[data-list-prop]')).toHaveLength(0);
		expect(getComputedStyle(props[1]).whiteSpace).toBe('nowrap');
	});

	it('open their row on a press; a value’s link and the ⋯ answer their own', async () => {
		// Mutation caught: a press opening nothing, a link's press opening the row, or the ⋯ opening the row.
		const t = mountList({ rows: (ids) => [makeRow('r1', 'One', { [ids.site]: { text: 'https://example.com' } })] });
		await userEvent.click(lineOf(t.box, 'r1').querySelector('.lt') as HTMLElement);
		expect(t.seen.opened).toEqual(['r1']);
		const link = lineOf(t.box, 'r1').querySelector('a') as HTMLAnchorElement;
		const stop = (e: Event): void => e.preventDefault();
		document.addEventListener('click', stop, true);
		try {
			await userEvent.click(link);
		} finally {
			document.removeEventListener('click', stop, true);
		}
		expect(t.seen.opened).toEqual(['r1']);
		const more = lineOf(t.box, 'r1').querySelector('.more') as HTMLElement;
		more.click();
		expect(t.seen.menus).toEqual(['r1']);
		expect(t.seen.opened).toEqual(['r1']);
	});

	it('open their row once by a screen reader’s click, which no pointer made', () => {
		// Mutation caught: a line opened by the pointer's press alone, or twice by a pointer's press and its click.
		const t = mountList();
		plainClick(lineOf(t.box, 'r2'));
		expect(t.seen.opened).toEqual(['r2']);
	});

	it('say *No rows yet* apart from *No rows match*, with *New* at the end; in the trash no *New*, a press still opens', async () => {
		// Mutation caught: one note for both, *New* shown in the trash, or a line in the trash opening nothing.
		const t = mountList({ rows: () => [] });
		expect(t.box.textContent).toContain('No rows yet');
		expect(t.box.textContent).toContain('+ New');
		t.state.set('total', 3);
		await tick();
		expect(t.box.textContent).toContain('No rows match');
		const trash = mountList({ readonly: true });
		expect(trash.box.textContent).not.toContain('+ New');
		await userEvent.click(lineOf(trash.box, 'r2'));
		expect(trash.seen.opened).toEqual(['r2']);
	});

	it('mark a row whose cell was not stored, the fault said in its popover', async () => {
		// Mutation caught: no mark, a mark for a cell still on its way, or the fault's words not shown.
		const t = mountList({
			unstored: new Map([
				['r1', new Map<string, { fault: string | null }>([['title', { fault: 'Refused: locked' }]])],
				['r2', new Map<string, { fault: string | null }>([['title', { fault: null }]])]
			])
		});
		expect(lineOf(t.box, 'r2').querySelector('[data-row-fault]')).toBeNull();
		await userEvent.click(lineOf(t.box, 'r1').querySelector('[data-row-fault]') as HTMLElement);
		await expect.poll(() => document.querySelector('[data-fault-prop="title"]')?.textContent).toContain('Refused: locked');
		expect(t.seen.opened).toEqual([]);
	});
});

describe('the keyboard', () => {
	it('is one Tab stop walked by the arrows, Home, End and pages, Enter opening, the focused row held', async () => {
		// Mutation caught: every line a Tab stop, an arrow not moving, Home or End not reaching the ends, Enter not
		// opening, or the focused row not handed to the owner to keep.
		const t = mountList({ rows: () => Array.from({ length: 30 }, (_, i) => makeRow(`r${i}`, `Row ${i}`)), height: 200 });
		await frames(2);
		expect(t.box.querySelectorAll('[data-line][tabindex="0"]')).toHaveLength(1);
		lineOf(t.box, 'r0').focus();
		await tick();
		expect(t.seen.holds.at(-1)).toBe('r0');
		await key('{ArrowDown}');
		expect((document.activeElement as HTMLElement).dataset.row).toBe('r1');
		await key('{End}');
		expect((document.activeElement as HTMLElement).dataset.line).toBe('add');
		await key('{ArrowUp}');
		expect((document.activeElement as HTMLElement).dataset.row).toBe('r29');
		await key('{Home}');
		expect((document.activeElement as HTMLElement).dataset.row).toBe('r0');
		await key('{PageDown}');
		expect(Number((document.activeElement as HTMLElement).dataset.row?.slice(1))).toBeGreaterThan(1);
		await key('{Home}');
		await key('{Enter}');
		expect(t.seen.opened).toEqual(['r0']);
		await userEvent.tab();
		expect(document.activeElement).toBe(t.after);
		await tick();
		expect(t.seen.holds.at(-1)).toBeNull();
	});

	it('folds a heading and makes a row on *New* by Enter, the row made focused', async () => {
		// Mutation caught: Enter on a heading or *New* doing nothing, the group's *New* not naming its group, or the row
		// made not taking the focus.
		const t = mountList({ group: 'kind', rows: (ids) => [makeRow('r1', 'One', { [ids.kind]: { options: [ids.bug] } }), makeRow('r2', 'Two')] });
		await tick();
		(t.box.querySelector(`[data-line="h:${t.ids.bug}"]`) as HTMLElement).focus();
		await key('{Enter}');
		expect(t.folded.has(t.ids.bug)).toBe(true);
		expect(lineOf(t.box, 'r1')).toBeNull();
		(t.box.querySelector('[data-line="a:"]') as HTMLElement).focus();
		await key('{Enter}');
		expect(t.seen.adds).toEqual(['']);
		await frames(2);
		expect((document.activeElement as HTMLElement).dataset.row).toBe('new1');
	});

	it('opens the row’s menu by Shift+F10 and links on the focused line alone are Tab stops', async () => {
		// Mutation caught: the menu key opening nothing, or a link of another line taking Tab.
		const t = mountList({
			rows: (ids) => [makeRow('r1', 'One', { [ids.site]: { text: 'https://one.example' } }), makeRow('r2', 'Two', { [ids.site]: { text: 'https://two.example' } })]
		});
		lineOf(t.box, 'r1').focus();
		await key('{Shift>}{F10}{/Shift}');
		expect(t.seen.menus).toEqual(['r1']);
		await key('{Escape}');
		lineOf(t.box, 'r2').focus();
		await frames(1);
		expect((lineOf(t.box, 'r1').querySelector('a') as HTMLElement).tabIndex).toBe(-1);
		expect((lineOf(t.box, 'r2').querySelector('a') as HTMLElement).tabIndex).toBe(0);
	});

	it('moves a row by Alt+arrows, the focus with it, said; across into the next group past its edge', async () => {
		// Mutation caught: Alt+arrows moving nothing, the focus left on the row now standing there, nothing said, or a
		// row at its group's edge going nowhere.
		const t = mountList();
		lineOf(t.box, 'r1').focus();
		await key('{Alt>}{ArrowDown}{/Alt}');
		await frames(1);
		expect(t.seen.places).toEqual([['r1', 'r2']]);
		expect(order(t.box)).toEqual(['r2', 'r1', 'r3']);
		expect((document.activeElement as HTMLElement).dataset.row).toBe('r1');
		await expect.poll(() => said(t.box)).toBe('2 of 3');

		const g = mountList({ group: 'kind', rows: (ids) => [makeRow('a', 'A'), makeRow('b', 'B', { [ids.kind]: { options: [ids.bug] } })] });
		lineOf(g.box, 'a').focus();
		await key('{Alt>}{ArrowDown}{/Alt}');
		await frames(1);
		expect(g.seen.sets).toEqual([['a', g.ids.kind, { options: [g.ids.bug] }]]);
		expect((document.activeElement as HTMLElement).closest('[data-key]')?.getAttribute('data-key')).toBe(`g:${g.ids.bug}:r:a`);
		await expect.poll(() => said(g.box)).toBe('Moved to Bug');
	});
});

describe('groups and long lists', () => {
	it('shows a folded group by its heading alone, its count kept', () => {
		// Mutation caught: a folded group's rows drawn, or its heading not saying how many rows it holds.
		const t = mountList({ group: 'kind', rows: (ids) => [makeRow('r1', 'One', { [ids.kind]: { options: [ids.bug] } }), makeRow('r2', 'Two')] });
		t.folded.add(t.ids.bug);
		flushSync();
		expect(order(t.box)).toEqual(['r2']);
		expect(wrapper(t.box, `h:${t.ids.bug}`).textContent).toContain('1');
		expect(wrapper(t.box, `h:${t.ids.bug}`).querySelector('[aria-expanded="false"]')).not.toBeNull();
	});

	it('draws a few hundred of ten thousand rows at most, the grid counting them all, and focuses one far down', async () => {
		// Mutation caught: every row drawn (no window), the count told of the drawn lines only, or `focusRow` not drawing
		// a row out of the window before focusing it.
		const started = performance.now();
		const t = mountList({ rows: () => Array.from({ length: 10_000 }, (_, i) => makeRow(`r${i}`, `Row ${i}`)) });
		await frames(2);
		expect(performance.now() - started).toBeLessThan(5_000);
		const drawn = t.box.querySelectorAll('[data-list-row]').length;
		expect(drawn).toBeGreaterThan(0);
		expect(drawn).toBeLessThanOrEqual(300);
		expect(t.box.querySelector('[role="grid"]')?.getAttribute('aria-rowcount')).toBe('10001');
		expect(t.app.focusRow('r9000')).toBe(true);
		expect((document.activeElement as HTMLElement).dataset.row).toBe('r9000');
	});
});

describe('a line dragged', () => {
	it('lands behind the row it is let go under, the line showing where, and not where it stood', async () => {
		// Mutation caught: the place taken from the wrong row, no line drawn, a drop on its own place handed on, or the
		// row opened after a drag.
		const t = mountList();
		await dragTo(lineOf(t.box, 'r2'), ...at(t.box, 'r:r1', 'bottom'))();
		expect(t.seen.places).toEqual([]);
		const up = dragTo(lineOf(t.box, 'r1'), ...at(t.box, 'r:r3', 'bottom'));
		expect(dropLine()?.hidden).toBe(false);
		await up();
		expect(t.seen.places).toEqual([['r1', 'r3']]);
		expect(order(t.box)).toEqual(['r2', 'r3', 'r1']);
		expect(t.seen.opened).toEqual([]);
	});

	it('takes the value of another group, its place there; on a folded heading the group alone', async () => {
		// Mutation caught: no value written, the place not handed on, a folded heading taking no drop, or a place made up
		// for a drop on it.
		const t = mountList({
			group: 'kind',
			rows: (ids) => [makeRow('r1', 'One', { [ids.kind]: { options: [ids.bug] } }), makeRow('r2', 'Two'), makeRow('r3', 'Three')]
		});
		const { bug, kind } = t.ids;
		await dragTo(lineOf(t.box, 'r2'), ...at(t.box, `g:${bug}:r:r1`, 'top'))();
		expect(t.seen.sets).toEqual([['r2', kind, { options: [bug] }]]);
		expect(t.seen.places).toEqual([['r2', null]]);
		t.folded.add(bug);
		flushSync();
		await dragTo(lineOf(t.box, 'r3'), ...at(t.box, `h:${bug}`, 'bottom'))();
		expect(t.seen.sets.at(-1)).toEqual(['r3', kind, { options: [bug] }]);
		expect(t.seen.places).toHaveLength(1);
	});

	it('where a sort stands, changes the group alone; not grouped, a press opens and a drag does nothing', async () => {
		// Mutation caught: a sorted list placing the row or drawing a line, or a sorted list no longer opening on a press.
		const g = mountList({ group: 'kind', sorted: true, rows: (ids) => [makeRow('r1', 'One', { [ids.kind]: { options: [ids.bug] } }), makeRow('r2', 'Two')] });
		const up = dragTo(lineOf(g.box, 'r2'), ...at(g.box, `g:${g.ids.bug}:r:r1`, 'bottom'));
		expect(dropLine()?.hidden).toBe(true);
		await up();
		expect(g.seen.sets).toHaveLength(1);
		expect(g.seen.places).toEqual([]);

		const t = mountList({ sorted: true });
		await dragTo(lineOf(t.box, 'r1'), ...at(t.box, 'r:r3', 'bottom'))();
		expect(t.seen.places).toEqual([]);
		await userEvent.click(lineOf(t.box, 'r2'));
		expect(t.seen.opened).toEqual(['r2']);
	});

	it('refuses a group whose value cannot be said, its heading saying why', async () => {
		// Mutation caught: a first letter taking a drop (a text made up), or its heading not saying why.
		const t = mountList({
			group: 'site',
			rows: (ids) => [makeRow('x', 'X', { [ids.site]: { text: 'apple.example' } }), makeRow('y', 'Y', { [ids.site]: { text: 'berry.example' } })]
		});
		const up = dragTo(lineOf(t.box, 'x'), ...at(t.box, 'g:B:r:y', 'bottom'));
		const head = wrapper(t.box, 'h:B');
		expect(head.hasAttribute('data-drop-on')).toBe(true);
		expect(head.hasAttribute('data-refuses')).toBe(true);
		expect(head.title).toBe('Rows do not move between first letters: change the text in the row');
		await up();
		expect(t.seen.sets).toEqual([]);
		expect(head.title).toBe('');
	});

	it('drops nothing after Escape', async () => {
		// Mutation caught: Escape not ending the drag, or the drop still made when the pointer is let go after it.
		const t = mountList();
		const up = dragTo(lineOf(t.box, 'r1'), ...at(t.box, 'r:r3', 'bottom'));
		window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
		expect(document.querySelector('[data-drag-ghost]')).toBeNull();
		await up();
		expect(t.seen.places).toEqual([]);
		expect(t.seen.opened).toEqual([]);
	});

	it('opens on a press let go within the slop', () => {
		// Mutation caught: a press without a drag dragging instead of opening.
		const t = mountList();
		const l = lineOf(t.box, 'r2');
		const b = l.getBoundingClientRect();
		pointer('pointerdown', b.left + 30, b.top + 10, l);
		pointer('pointermove', b.left + 31, b.top + 11);
		pointer('pointerup', b.left + 31, b.top + 11);
		expect(t.seen.opened).toEqual(['r2']);
		expect(document.activeElement).toBe(l);
	});
});
