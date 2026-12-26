// The owner of a table in its browser tests: a real database document read again after each change, rows kept in a
// reactive store and written by `onset` as the rows' store would (a changed row a new object, the others as they
// were), placed again by `onplace` in their own order, and a record of every callback. No server.

import { flushSync, mount, tick, unmount } from 'svelte';
import { SvelteMap, SvelteSet } from 'svelte/reactivity';
import * as Y from 'yjs';

import { DatabaseEdit } from '../../edit';
import { groupRows } from '../../group';
import type { Group } from '../../group';
import { observeDatabase, readDatabase } from '../../read';
import type { Database, Field, Row, Sort, Value, View } from '../../types';
import DatabaseTable from '../DatabaseTable.svelte';
import { wordsOf } from '../labels';

export const ALICE = '11111111-1111-4111-8111-111111111111';
export const MEMBERS = [{ id: ALICE, name: 'Alice' }];
export const words = wordsOf(MEMBERS, new Date(2026, 11, 25, 12), 'en');

/** A row as the server answers it. */
export function makeRow(id: string, title = '', values: Record<string, Value> = {}): Row {
	return {
		id,
		title,
		icon: null,
		position: id,
		createdBy: ALICE,
		createdAt: '2026-12-01T10:00:00Z',
		editedBy: ALICE,
		editedAt: '2026-12-01T10:00:00Z',
		number: 1,
		values: new Map(Object.entries(values))
	};
}

/** The database: a number, a checkbox, a select with *Bug*, a text, a multi-select with *A* and *B*. */
export function makeDatabase() {
	const doc = new Y.Doc();
	const edit = new DatabaseEdit(doc);
	const cost = edit.addProperty({ type: 'number', name: 'Cost' }) as string;
	const done = edit.addProperty({ type: 'checkbox', name: 'Done' }) as string;
	const kind = edit.addProperty({ type: 'select', name: 'Kind' }) as string;
	const bug = edit.addOption(kind, 'Bug') as string;
	const notes = edit.addProperty({ type: 'text', name: 'Notes' }) as string;
	const tags = edit.addProperty({ type: 'multi_select', name: 'Tags' }) as string;
	const a = edit.addOption(tags, 'A') as string;
	const b = edit.addOption(tags, 'B') as string;
	return { doc, edit, ids: { cost, done, kind, bug, notes, tags, a, b } };
}

/** What the owner was handed. */
export interface Seen {
	sets: Array<ReadonlyArray<{ row: string; field: Field; value: Value | null }>>;
	opened: string[];
	holds: Array<string | null>;
	adds: Array<Group | null>;
	/** Rows a paste made past the last, by call. */
	made: Array<{ group: Group | null; rows: ReadonlyArray<{ title: string; values: ReadonlyMap<string, Value> }> }>;
	/** How many steps `onstep` gathered. */
	steps: number;
	retries: string[][];
	giveups: string[][];
	sorts: Sort[];
	menus: string[];
	places: Array<[string, string | null]>;
}

export interface TableOptions {
	rows?: Row[];
	readonly?: boolean;
	locked?: boolean;
	/** The property grouped by. */
	group?: 'kind' | 'tags';
	/** The scroller's height, px. */
	height?: number;
	unstored?: Map<string, Map<string, { fault: string | null }>>;
	/** A row made shows only when the test puts it into the rows. */
	late?: boolean;
	/** A sort stands: the rows keep the order the test gives them. */
	sorted?: boolean;
}

const cleanups: Array<() => void> = [];

/** Unmount every table mounted so far. */
export async function dropTables(): Promise<void> {
	for (const drop of cleanups.splice(0)) drop();
	await tick();
}

/** Mount a table over `rows` in a scroller of its own, a button after it to Tab out to. */
export function mountTable(options: TableOptions = {}) {
	const base = makeDatabase();
	const state = new SvelteMap<string, unknown>();
	state.set('db', readDatabase(base.doc));
	const stop = observeDatabase(base.doc, () => state.set('db', readDatabase(base.doc)));
	if (options.group !== undefined) {
		const view = (state.get('db') as Database).views[0];
		base.edit.setGroup(view.id, options.group === 'kind' ? base.ids.kind : base.ids.tags);
	}
	state.set('rows', options.rows ?? []);
	state.set('unstored', options.unstored ?? new Map());
	const folded = new SvelteSet<string>();
	const seen: Seen = { sets: [], opened: [], holds: [], adds: [], made: [], steps: 0, retries: [], giveups: [], sorts: [], menus: [], places: [] };
	let made = 0;

	const db = (): Database => state.get('db') as Database;
	const view = (): View => db().views[0];
	const rows = (): Row[] => state.get('rows') as Row[];
	const setRows = (next: Row[]): void => void state.set('rows', next);

	const box = document.createElement('div');
	box.style.cssText = `height:${options.height ?? 400}px;width:900px;overflow:auto;position:relative;padding-left:40px`;
	const after = document.createElement('button');
	after.textContent = 'after';
	document.body.append(box, after);

	const app = mount(DatabaseTable, {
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
				return groupRows(rows(), view(), db(), words);
			},
			get total() {
				return Number(state.get('total') ?? rows().length);
			},
			words,
			members: MEMBERS,
			edit: options.locked === true ? null : base.edit,
			readonly: options.readonly === true,
			get unstored() {
				return state.get('unstored') as Map<string, Map<string, { fault: string | null }>>;
			},
			folded,
			onfold: (key: string, fold: boolean) => (fold ? folded.add(key) : folded.delete(key)),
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
			onadd: (group: Group | null) => {
				seen.adds.push(group);
				made++;
				const id = `new${made}`;
				if (options.late !== true) setRows([...rows(), makeRow(id)]);
				return id;
			},
			onaddrows: (group: Group | null, made: ReadonlyArray<{ title: string; values: ReadonlyMap<string, Value> }>) => {
				seen.made.push({ group, rows: made });
				setRows([...rows(), ...made.map((one, i) => makeRow(`pasted${seen.made.length}-${i}`, one.title, Object.fromEntries(one.values)))]);
			},
			onstep: (write: () => void) => {
				seen.steps++;
				write();
			},
			onopen: (id: string) => void seen.opened.push(id),
			rowEntries: (id: string) => {
				seen.menus.push(id);
				return [{ label: `Open ${id}`, action: () => {} }];
			},
			onretry: (row: string, prop: string) => void seen.retries.push([row, prop]),
			ongiveup: (row: string, prop: string) => void seen.giveups.push([row, prop]),
			onsort: (s: Sort) => void seen.sorts.push(s),
			onfilter: () => {},
			onhold: (row: string | null) => void seen.holds.push(row),
			sorted: options.sorted === true,
			onplace: (id: string, after: string | null) => {
				seen.places.push([id, after]);
				setRows(placed(rows(), id, after));
			}
		}
	});
	cleanups.push(() => {
		void unmount(app);
		stop();
		box.remove();
		after.remove();
	});
	return { app, box, after, base, seen, state, db, view, rows, setRows, folded };
}

/** `rows` with row `id` placed after `after` (null: first), every row given its place anew as the server would. */
export function placed(rows: readonly Row[], id: string, after: string | null): Row[] {
	const moved = rows.find((r) => r.id === id);
	if (moved === undefined) return [...rows];
	const rest = rows.filter((r) => r.id !== id);
	rest.splice(after === null ? 0 : rest.findIndex((r) => r.id === after) + 1, 0, moved);
	return rest.map((r, i) => ({ ...r, position: `b${String(i).padStart(6, '0')}` }));
}

/** A pointer event of `type` at (x, y), as a mouse's first button sends it. */
export function pointer(type: string, x: number, y: number, at: EventTarget = window): void {
	at.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true, clientX: x, clientY: y }));
}

/** Press `from` and move to (x, y) past the slop; answers what lets go there. */
export function dragTo(from: HTMLElement, x: number, y: number): () => Promise<void> {
	const box = from.getBoundingClientRect();
	pointer('pointerdown', box.left + box.width / 2, box.top + box.height / 2, from);
	pointer('pointermove', box.left + box.width / 2 + 8, box.top + box.height / 2 + 8);
	pointer('pointermove', x, y);
	flushSync();
	return async () => {
		pointer('pointerup', x, y);
		flushSync();
		await tick();
	};
}

/** The cell of line `line` (a row's line is `r:<id>`) at column `col`. */
export function cell(box: HTMLElement, line: string, col: number): HTMLElement | null {
	return box.querySelector<HTMLElement>(`[data-cell][data-line="${CSS.escape(line)}"][data-col="${col}"]`);
}

/** The cell of row `row` for property `prop`, its first line. */
export function rowCell(box: HTMLElement, row: string, prop: string): HTMLElement | null {
	return box.querySelector<HTMLElement>(`[data-row="${CSS.escape(row)}"] [data-cell][data-prop="${CSS.escape(prop)}"]`);
}

/** The open text editor of a cell. */
export function cellInput(): HTMLInputElement | HTMLTextAreaElement | null {
	return document.querySelector<HTMLInputElement | HTMLTextAreaElement>('[data-cell-input] :is(input, textarea)');
}

/** A click no pointer made, as a screen reader sends it: no press before it, `detail` 0. */
export function plainClick(el: HTMLElement): void {
	el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 0 }));
}

/** Wait `n` frames of the browser. */
export async function frames(n = 2): Promise<void> {
	for (let i = 0; i < n; i++) await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
	await tick();
}

/** A clipboard event of `kind` on `el`, its clipboard holding `text`; answers the clipboard after it ran. */
export function clip(kind: 'copy' | 'paste', el: HTMLElement, text = ''): { event: ClipboardEvent; data: DataTransfer } {
	const data = new DataTransfer();
	if (text !== '') data.setData('text/plain', text);
	const event = new ClipboardEvent(kind, { bubbles: true, cancelable: true, clipboardData: data });
	el.dispatchEvent(event);
	return { event, data };
}
