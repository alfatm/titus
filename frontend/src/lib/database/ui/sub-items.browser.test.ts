/**
 * The Chromium project: sub-items (D-064) in a table and in the view's settings. The table's owner is played here: the
 * tree is read from the rows after each change, as the database's page reads it, and the rows are written as the rows'
 * store would. Each test names in a comment the mutation it catches.
 */
import { userEvent } from 'vitest/browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import { SvelteMap, SvelteSet } from 'svelte/reactivity';
import * as Y from 'yjs';

import '../../../app.css';
import { DatabaseEdit } from '../edit';
import { observeDatabase, readDatabase } from '../read';
import { doneField, doneOf, parentProperty, subLines, treeOf } from '../sub-items';
import { groupRows } from '../group';
import type { Database, Field, Row, Value } from '../types';
import DatabaseBoard from './DatabaseBoard.svelte';
import DatabaseTable from './DatabaseTable.svelte';
import type { SubView } from './sub-rows';
import { MEMBERS, dragTo, frames, makeRow, placed, words } from './table/table-harness';
import ViewMenu from './ViewMenu.svelte';

vi.mock('#lib/ui/toast.svelte', () => ({ toast: vi.fn() }));

const SELF = '0c1d2e3f-4a5b-4c6d-8e7f-8091a2b3c4d5';
const cleanups: Array<() => void> = [];

afterEach(async () => {
	for (const drop of cleanups.splice(0)) drop();
	await tick();
});

/** A database with sub-items on and a checkbox *Done*; its parent property's id. */
function makeDatabase() {
	const doc = new Y.Doc();
	const edit = new DatabaseEdit(doc);
	edit.addProperty({ type: 'checkbox', name: 'Done' });
	const parent = edit.turnOnSubItems(SELF, { parent: 'Parent item', children: 'Sub-items' }) as string;
	return { doc, edit, parent };
}

/** Rows `a` (with `a1` under it), `b`; `a1x` under `a1`. */
function family(parent: string): Row[] {
	const under = (id: string): Record<string, Value> => ({ [parent]: { rows: [id] } });
	return [makeRow('a', 'Alpha'), makeRow('a1', 'Alpha one', under('a')), makeRow('a1x', 'Deep', under('a1')), makeRow('b', 'Beta')];
}

/** Mount a nested table over `rows`; `shown` the ids the filter passes (absent: all). */
function mountNested(options: { rows?: (parent: string) => Row[]; shown?: string[]; open?: string[] } = {}) {
	const base = makeDatabase();
	const state = new SvelteMap<string, unknown>();
	state.set('db', readDatabase(base.doc));
	const stop = observeDatabase(base.doc, () => state.set('db', readDatabase(base.doc)));
	state.set('rows', (options.rows ?? family)(base.parent));
	const open = new SvelteSet<string>(options.open ?? []);
	const seen = { sets: [] as Array<ReadonlyArray<{ row: string; field: Field; value: Value | null }>>, places: [] as Array<[string, string | null]>, subs: [] as string[], ticks: [] as string[] };
	const db = (): Database => state.get('db') as Database;
	const rows = (): Row[] => state.get('rows') as Row[];
	const shown = (): Row[] => (options.shown === undefined ? rows() : rows().filter((r) => options.shown?.includes(r.id)));
	const setRows = (next: Row[]): void => void state.set('rows', next);
	const field = (): Field => parentProperty(db(), SELF) as Field;
	const sub = (): SubView => {
		const tree = treeOf(rows(), field().id);
		return {
			lines: new Map([[null, subLines({ shown: shown(), rows: new Map(rows().map((r) => [r.id, r])), tree, open, dim: true, add: true })]]),
			tree,
			field: field(),
			toggle: (row, on) => void (on ? open.add(row) : open.delete(row)),
			add: (parentRow) => {
				seen.subs.push(parentRow);
				const id = `new${seen.subs.length}`;
				setRows([...rows(), makeRow(id, '', { [field().id]: { rows: [parentRow] } })]);
				open.add(parentRow);
				return id;
			}
		};
	};
	const box = document.createElement('div');
	box.style.cssText = 'height:400px;width:900px;overflow:auto;position:relative;padding-left:60px';
	document.body.append(box);
	const app = mount(DatabaseTable, {
		target: box,
		props: {
			get database() {
				return db();
			},
			get view() {
				return db().views[0];
			},
			get rows() {
				return shown();
			},
			groups: [],
			get total() {
				return rows().length;
			},
			words,
			members: MEMBERS,
			edit: base.edit,
			folded: new Set<string>(),
			onfold: () => {},
			onset: (cells: ReadonlyArray<{ row: string; field: Field; value: Value | null }>) => {
				seen.sets.push(cells);
				setRows(
					rows().map((r) => {
						const mine = cells.filter((c) => c.row === r.id);
						if (mine.length === 0) return r;
						const next: Row = { ...r, values: new Map(r.values) };
						for (const c of mine) {
							if (c.field.type === 'title') next.title = c.value !== null && 'text' in c.value ? c.value.text : '';
							else if (c.value === null) (next.values as Map<string, Value>).delete(c.field.id);
							else (next.values as Map<string, Value>).set(c.field.id, c.value);
						}
						return next;
					})
				);
			},
			onadd: () => null,
			onaddrows: () => {},
			onstep: (write: () => void) => write(),
			onopen: () => {},
			rowEntries: () => [],
			onretry: () => {},
			ongiveup: () => {},
			onsort: () => {},
			onfilter: () => {},
			onhold: () => {},
			sorted: false,
			onplace: (id: string, after: string | null) => {
				seen.places.push([id, after]);
				setRows(placed(rows(), id, after));
			},
			get ticked() {
				return new Set(seen.ticks);
			},
			ontick: (row: string) => void seen.ticks.push(row),
			ontickall: () => {},
			get sub() {
				return sub();
			}
		}
	});
	cleanups.push(() => {
		void unmount(app);
		stop();
		box.remove();
	});
	return { box, base, seen, rows, open, field };
}

const drawn = (box: HTMLElement): string[] => Array.from(box.querySelectorAll<HTMLElement>('[data-row]')).map((r) => r.dataset.row ?? '');
const rowEl = (box: HTMLElement, id: string): HTMLElement => box.querySelector(`[data-row="${CSS.escape(id)}"]`) as HTMLElement;
const title = (box: HTMLElement, id: string): HTMLElement => rowEl(box, id).querySelector('[data-cell][data-prop="title"]') as HTMLElement;
const handle = (box: HTMLElement, id: string): HTMLElement => rowEl(box, id).querySelector('.rh') as HTMLElement;
/** A point over row `id`'s line: its middle, or near its top. */
function over(box: HTMLElement, id: string, where: 'middle' | 'top'): [number, number] {
	const b = rowEl(box, id).getBoundingClientRect();
	return [b.left + 160, where === 'middle' ? b.top + b.height / 2 : b.top + 2];
}

describe('a nested table', () => {
	it('folds rows at first and opens one by its toggle, said to a screen reader', async () => {
		// Mutation caught: rows open at first, a toggle that does not open, or the row's level and state not said.
		const t = mountNested();
		await tick();
		expect(drawn(t.box)).toEqual(['a', 'b']);
		expect(t.box.querySelector('[role="treegrid"]')).not.toBeNull();
		expect(rowEl(t.box, 'a').getAttribute('aria-expanded')).toBe('false');
		(rowEl(t.box, 'a').querySelector('[data-sub-toggle]') as HTMLElement).click();
		await tick();
		expect(drawn(t.box)).toEqual(['a', 'a1', 'b']);
		expect(rowEl(t.box, 'a1').getAttribute('aria-level')).toBe('2');
		expect(rowEl(t.box, 'a').getAttribute('aria-expanded')).toBe('true');
	});

	it('makes a sub-item from + New sub-item and edits its title at once', async () => {
		// Mutation caught: the line missing under an open parent, the row made at the top level, or its title not in the
		// editor.
		const t = mountNested({ open: ['a'] });
		await tick();
		const add = t.box.querySelector<HTMLElement>('[data-sub-add]');
		expect(add?.textContent).toContain('New sub-item');
		add?.click();
		await frames();
		expect(t.seen.subs).toEqual(['a']);
		expect(drawn(t.box)).toEqual(['a', 'a1', 'new1', 'b']);
		await expect.poll(() => document.querySelector('[data-cell-input] input')).not.toBeNull();
	});

	it("takes a row dragged onto another's middle under it, and beside one at its edge", async () => {
		// Mutation caught: a drop on a middle placing the row instead of nesting it, a drop near an edge nesting it, or the
		// parent and its value written in two steps.
		const t = mountNested({ open: ['a'] });
		await tick();
		await dragTo(handle(t.box, 'b'), ...over(t.box, 'a1', 'middle'))();
		expect(t.seen.sets.at(-1)).toEqual([{ row: 'b', field: t.field(), value: { rows: ['a1'] } }]);
		await tick();
		expect(t.open.has('a1')).toBe(true);
		await dragTo(handle(t.box, 'b'), ...over(t.box, 'a', 'top'))();
		expect(t.seen.sets.at(-1)).toEqual([{ row: 'b', field: t.field(), value: null }]);
		expect(t.seen.places.at(-1)).toEqual(['b', null]);
	});

	it('refuses a row dropped under its own sub-item, saying why', async () => {
		// Mutation caught: a loop written (a row under what stands under it), or the refusal not marked on the row.
		const t = mountNested({ open: ['a'] });
		await tick();
		const up = dragTo(handle(t.box, 'a'), ...over(t.box, 'a1', 'middle'));
		const target = t.box.querySelector<HTMLElement>('[data-key="r:a1"]');
		expect(target?.hasAttribute('data-refuses')).toBe(true);
		expect(target?.title).toContain('cannot go under itself');
		await up();
		expect(t.seen.sets).toEqual([]);
	});

	it('opens, folds, moves in and out by the keys on a title', async () => {
		// Mutation caught: Alt+→ not opening, Alt+Shift+→ nesting under a row of another level, Alt+Shift+← not letting the
		// parent go or not placing the row after it.
		const t = mountNested();
		await tick();
		title(t.box, 'a').focus();
		await userEvent.keyboard('{Alt>}{ArrowRight}{/Alt}');
		expect(t.open.has('a')).toBe(true);
		await userEvent.keyboard('{Alt>}{ArrowLeft}{/Alt}');
		expect(t.open.has('a')).toBe(false);
		title(t.box, 'b').focus();
		await userEvent.keyboard('{Alt>}{Shift>}{ArrowRight}{/Shift}{/Alt}');
		expect(t.seen.sets.at(-1)).toEqual([{ row: 'b', field: t.field(), value: { rows: ['a'] } }]);
		await tick();
		expect(drawn(t.box)).toEqual(['a', 'a1', 'b']);
		title(t.box, 'a1').focus();
		await userEvent.keyboard('{Alt>}{Shift>}{ArrowLeft}{/Shift}{/Alt}');
		expect(t.seen.sets.at(-1)).toEqual([{ row: 'a1', field: t.field(), value: null }]);
		expect(t.seen.places.at(-1)).toEqual(['a1', 'a']);
	});

	it('draws a parent the filter hides dimmed, with no tick and no edit', async () => {
		// Mutation caught: the hidden parent left out, given a checkbox (ticked by Select all), or edited on a press.
		const t = mountNested({ shown: ['a1', 'b'] });
		await tick();
		expect(drawn(t.box)).toEqual(['a', 'a1', 'b']);
		const ghost = rowEl(t.box, 'a');
		expect(ghost.hasAttribute('data-dimmed')).toBe(true);
		expect(ghost.title).toContain("Doesn't match the filter");
		expect(ghost.querySelector('[data-tick]')).toBeNull();
		expect(rowEl(t.box, 'a1').querySelector('[data-tick]')).not.toBeNull();
		title(t.box, 'a').click();
		flushSync();
		expect(document.querySelector('[data-cell-input]')).toBeNull();
	});
});

describe("the view's settings", () => {
	it('turns sub-items on with a new pair, then shows how this view shows them', async () => {
		// Mutation caught: the button writing nothing, or the settings not following the database once they are on.
		const doc = new Y.Doc();
		const edit = new DatabaseEdit(doc);
		const state = new SvelteMap<string, Database>([['db', readDatabase(doc)]]);
		const stop = observeDatabase(doc, () => state.set('db', readDatabase(doc)));
		const anchor = document.createElement('button');
		const target = document.createElement('div');
		document.body.append(anchor, target);
		const app = mount(ViewMenu, {
			target,
			props: {
				get database() {
					return state.get('db') as Database;
				},
				view: (state.get('db') as Database).views[0],
				edit,
				anchor,
				onclose: () => {},
				self: SELF
			}
		});
		cleanups.push(() => {
			void unmount(app);
			stop();
			anchor.remove();
			target.remove();
		});
		await expect.poll(() => document.querySelector('[data-sub-on]')).not.toBeNull();
		(document.querySelector('[data-sub-on]') as HTMLElement).click();
		await tick();
		expect(parentProperty(readDatabase(doc), SELF)?.name).toBe('Parent item');
		await expect.poll(() => document.querySelector('[data-sub-pair]')?.textContent).toContain('Parent item (parent)');
		expect(document.querySelector('[data-sub-mode]')).not.toBeNull();
		expect(document.querySelector('[data-sub-progress]')).not.toBeNull();
	});
});

describe("a board's cards", () => {
	it('show how many sub-items are done, with a bar, and the count alone where nothing says done', async () => {
		// Mutation caught: the badge on a card without sub-items, done counted from another property, or the bar drawn
		// where nothing says done.
		const base = makeDatabase();
		const db = readDatabase(base.doc);
		const field = parentProperty(db, SELF) as Field;
		const done = db.properties.find((p) => p.name === 'Done') as Field;
		const under = (id: string, check = false): Record<string, Value> => ({ [field.id]: { rows: [id] }, ...(check ? { [done.id]: { check: true } } : {}) });
		const rows = [makeRow('a', 'Alpha'), makeRow('a1', 'One', under('a', true)), makeRow('a2', 'Two', under('a')), makeRow('b', 'Beta')];
		const tree = treeOf(rows, field.id);
		const byId = new Map(rows.map((r) => [r.id, r]));
		const badge = (by: Field | undefined) => (row: string) => {
			const ids = tree.children.get(row);
			return ids === undefined ? null : doneOf(ids.map((id) => byId.get(id) as Row), by);
		};
		const view = { ...db.views[0], kind: 'board' as const, group: done.id };
		const draw = (by: Field | undefined) => {
			const target = document.createElement('div');
			document.body.append(target);
			const app = mount(DatabaseBoard, {
				target,
				props: {
					database: db,
					view,
					groups: groupRows(rows, view, db, words),
					total: rows.length,
					words,
					edit: null,
					sorted: false,
					onset: () => {},
					onplace: () => {},
					onadd: () => {},
					onopen: () => {},
					rowEntries: () => [],
					onretry: () => {},
					ongiveup: () => {},
					ongroup: () => {},
					subOf: badge(by)
				}
			});
			cleanups.push(() => {
				void unmount(app);
				target.remove();
			});
			return target;
		};
		const box = draw(doneField(db));
		await tick();
		const card = (id: string) => box.querySelector(`[data-board-card][data-row="${id}"]`) as HTMLElement;
		expect(card('a').querySelector('[data-sub-badge]')?.textContent).toContain('↳ 1/2');
		expect(card('a').querySelector('[data-sub-badge] .bar')).not.toBeNull();
		expect(card('b').querySelector('[data-sub-badge]')).toBeNull();
		const bare = draw(undefined);
		await tick();
		const plain = bare.querySelector('[data-board-card][data-row="a"] [data-sub-badge]') as HTMLElement;
		expect(plain.textContent).toContain('↳ 2');
		expect(plain.querySelector('.bar')).toBeNull();
	});
});
