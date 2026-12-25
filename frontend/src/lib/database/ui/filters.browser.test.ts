/**
 * The Chromium project: a view's filter and sorts as a member edits them, and the chips that show them. The owner is
 * played by the test: it keeps every `onchange` and hands the value back, as a view does with the member's own; the chips
 * work over a real database document and a real `OwnView`. Each test names in a comment the mutation it catches.
 */
import { userEvent } from 'vitest/browser';
import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { flushSync, mount, tick, unmount } from 'svelte';
import { SvelteMap } from 'svelte/reactivity';

import '../../../app.css';
import { DatabaseEdit } from '../edit';
import { OwnView } from '../own-view.svelte';
import { observeDatabase, readDatabase } from '../read';
import type { Database, Filter, Sort } from '../types';
import FilterPopover from './FilterPopover.svelte';
import { wordsOf } from './labels';
import SortPopover from './SortPopover.svelte';
import ViewChips from './ViewChips.svelte';

const ADA = '11111111-1111-4111-8111-111111111111';
const MEMBERS = [{ id: ADA, name: 'Ada' }];
const words = wordsOf(MEMBERS, new Date(2026, 11, 25, 12), 'en');

const cleanups: Array<() => void> = [];
afterEach(async () => {
	for (const drop of cleanups.splice(0)) drop();
	localStorage.clear();
	await tick();
});

/** A database with a number, a status and a date, and its edit. */
function makeDatabase(): { doc: Y.Doc; edit: DatabaseEdit; ids: Record<string, string> } {
	const doc = new Y.Doc();
	const edit = new DatabaseEdit(doc);
	const cost = edit.addProperty({ type: 'number', name: 'Cost' }) as string;
	const stage = edit.addProperty({ type: 'status', name: 'Stage', statusNames: { todo: 'Open', doing: 'Busy', done: 'Shipped' } }) as string;
	const due = edit.addProperty({ type: 'date', name: 'Due' }) as string;
	return { doc, edit, ids: { cost, stage, due } };
}

function host(): HTMLElement {
	const target = document.createElement('div');
	document.body.append(target);
	return target;
}

/** The filter popover over `database`, its owner keeping each change. */
function openFilter(database: Database, filter: Filter | null = null): { changes: Array<Filter | null>; root: () => HTMLElement } {
	const state = new SvelteMap<string, Filter | null>([['filter', filter]]);
	const changes: Array<Filter | null> = [];
	const target = host();
	const app = mount(FilterPopover, {
		target,
		props: {
			get filter() {
				return state.get('filter') ?? null;
			},
			database,
			words,
			members: MEMBERS,
			onchange: (next: Filter | null) => {
				changes.push(next);
				state.set('filter', next);
			}
		}
	});
	cleanups.push(() => {
		void unmount(app);
		target.remove();
	});
	flushSync();
	return { changes, root: () => target.querySelector('[data-filter-popover]') as HTMLElement };
}

const button = (root: HTMLElement, name: string): HTMLButtonElement =>
	[...root.querySelectorAll<HTMLButtonElement>('button')].find((b) => (b.textContent ?? '').trim() === name || b.getAttribute('aria-label') === name) as HTMLButtonElement;
const selects = (root: HTMLElement, label: string): HTMLSelectElement[] => [...root.querySelectorAll<HTMLSelectElement>(`select[aria-label="${label}"]`)];

describe('the filter popover', () => {
	it('adds a condition, keeps what fits when its property changes, and hands on the whole filter', async () => {
		// Mutation caught: a change handed on as a part instead of the whole filter, the operator reset when the new family
		// has it, or a typed value lost on the property's change.
		const { doc, ids } = makeDatabase();
		const database = readDatabase(doc);
		const { changes, root } = openFilter(database);
		expect(root().textContent).toContain('No filters');
		await userEvent.click(button(root(), 'Add filter'));
		expect(changes.at(-1)).toEqual({ op: 'and', items: [{ prop: 'title', is: 'contains' }] });
		await userEvent.selectOptions(selects(root(), 'Condition')[0], 'Is not');
		const value = root().querySelector<HTMLInputElement>('input[aria-label="Value"]') as HTMLInputElement;
		await userEvent.type(value, '42');
		expect(changes.at(-1)).toEqual({ op: 'and', items: [{ prop: 'title', is: 'is_not', value: '42' }] });
		await userEvent.selectOptions(selects(root(), 'Property')[0], 'Cost');
		expect(changes.at(-1)).toEqual({ op: 'and', items: [{ prop: ids.cost, is: 'eq', value: 42 }] });
	});

	it('forgets what was typed wrong when the conditions change places', async () => {
		// Mutation caught: the mark of a wrong number kept by place, so the next condition to stand there is called wrong.
		const { doc, ids } = makeDatabase();
		const two: Filter = { op: 'and', items: [{ prop: ids.cost, is: 'eq', value: 1 }, { prop: ids.cost, is: 'eq', value: 2 }] };
		const { root } = openFilter(readDatabase(doc), two);
		const fields = (): HTMLInputElement[] => [...root().querySelectorAll<HTMLInputElement>('input[aria-label="Value"]')];
		await userEvent.fill(fields()[1], 'abc');
		await userEvent.keyboard('{Enter}');
		expect(fields().map((f) => f.getAttribute('aria-invalid'))).toEqual(['false', 'true']);
		await userEvent.click(button(root(), 'Duplicate'));
		expect(fields().map((f) => f.getAttribute('aria-invalid'))).toEqual(['false', 'false', 'false']);
	});

	it('adds a group, joins by and or or once two stand, and deletes all', async () => {
		// Mutation caught: the join offered before a second condition (nothing to join), set on the wrong group, or *Delete
		// all* leaving an empty filter that still marks the view as differing.
		const { doc } = makeDatabase();
		const { changes, root } = openFilter(readDatabase(doc));
		await userEvent.click(button(root(), 'Add filter'));
		expect(selects(root(), 'Join the conditions with')).toHaveLength(0);
		await userEvent.click(button(root(), 'Add filter group'));
		const joins = selects(root(), 'Join the conditions with');
		expect(joins).toHaveLength(1);
		await userEvent.selectOptions(joins[0], 'Or');
		expect((changes.at(-1) as Filter).op).toBe('or');
		expect(((changes.at(-1) as Filter).items[1] as Filter).op).toBe('or');
		await userEvent.click(button(root(), 'Delete all filters'));
		expect(changes.at(-1)).toBeNull();
	});

	it("picks a status's option or group by its pill, said as a radio", async () => {
		// Mutation caught: the value list offering ids, a status's groups missing, or the chosen value not told as checked.
		const { doc, ids } = makeDatabase();
		const database = readDatabase(doc);
		const shipped = database.properties.find((p) => p.id === ids.stage)?.options.find((o) => o.name === 'Shipped');
		const { changes, root } = openFilter(database, { op: 'and', items: [{ prop: ids.stage, is: 'is' }] });
		await userEvent.click(root().querySelector('button[aria-expanded]') as HTMLButtonElement);
		const radios = [...root().querySelectorAll<HTMLElement>('[role="radio"]')].map((r) => (r.textContent ?? '').replace(/\s+/g, ' ').trim());
		expect(radios.slice(0, 3)).toEqual(['Group: To-do', 'Group: In progress', 'Group: Done']);
		expect(radios.some((r) => r.includes('Shipped'))).toBe(true);
		const pick = [...root().querySelectorAll<HTMLElement>('[role="radio"]')].find((r) => r.textContent?.includes('Shipped')) as HTMLElement;
		await userEvent.click(pick);
		expect(changes.at(-1)).toEqual({ op: 'and', items: [{ prop: ids.stage, is: 'is', value: shipped?.id }] });
		await userEvent.click(root().querySelector('button[aria-expanded]') as HTMLButtonElement);
		expect(root().querySelector('[role="radio"][aria-checked="true"]')?.textContent).toContain('Shipped');
	});

	it('keeps a number that is none in its field, said wrong, and hands it on once it reads', async () => {
		// Mutation caught: an unreadable number handed on (a condition that silently matches nothing) or the words not tied
		// to the field.
		const { doc, ids } = makeDatabase();
		const { changes, root } = openFilter(readDatabase(doc), { op: 'and', items: [{ prop: ids.cost, is: 'gt' }] });
		const field = root().querySelector<HTMLInputElement>('input[aria-label="Value"]') as HTMLInputElement;
		await userEvent.type(field, 'ten{Enter}');
		expect(changes).toEqual([]);
		expect(field.getAttribute('aria-invalid')).toBe('true');
		expect(document.getElementById(field.getAttribute('aria-describedby') ?? '')?.textContent).toContain('Not a number');
		await userEvent.clear(field);
		await userEvent.type(field, '1 250{Enter}');
		expect(changes.at(-1)).toEqual({ op: 'and', items: [{ prop: ids.cost, is: 'gt', value: 1250 }] });
	});

	it('takes a day relative to today, typed in words, or picked in the calendar', async () => {
		// Mutation caught: a relative day stored as the day it stood for today (the filter stops following the calendar), a
		// typed day not read in words, or the calendar's pick not handed on.
		const { doc, ids } = makeDatabase();
		const { changes, root } = openFilter(readDatabase(doc), { op: 'and', items: [{ prop: ids.due, is: 'before' }] });
		await userEvent.selectOptions(selects(root(), 'Which day')[0], 'Tomorrow');
		expect(changes.at(-1)).toEqual({ op: 'and', items: [{ prop: ids.due, is: 'before', value: 'tomorrow' }] });
		await userEvent.selectOptions(selects(root(), 'Which day')[0], 'Exact date');
		expect(changes.at(-1)).toEqual({ op: 'and', items: [{ prop: ids.due, is: 'before', value: '2026-12-26' }] });
		const field = root().querySelector<HTMLInputElement>('input[aria-label="Date in words"]') as HTMLInputElement;
		await userEvent.clear(field);
		await userEvent.type(field, '01.02.2027{Enter}');
		expect(changes.at(-1)).toEqual({ op: 'and', items: [{ prop: ids.due, is: 'before', value: '2027-02-01' }] });
		await userEvent.click(button(root(), 'Pick in the calendar'));
		await userEvent.click(root().querySelector('[data-day="2027-02-14"]') as HTMLElement);
		expect(changes.at(-1)).toEqual({ op: 'and', items: [{ prop: ids.due, is: 'before', value: '2027-02-14' }] });
	});
});

/** The sort popover over `database`, its owner keeping each change. */
function openSorts(database: Database, sorts: Sort[]): { changes: Sort[][]; root: () => HTMLElement } {
	const state = new SvelteMap<string, Sort[]>([['sorts', sorts]]);
	const changes: Sort[][] = [];
	const target = host();
	const app = mount(SortPopover, {
		target,
		props: {
			get sorts() {
				return state.get('sorts') ?? [];
			},
			database,
			onchange: (next: Sort[]) => {
				changes.push(next);
				state.set('sorts', next);
			}
		}
	});
	cleanups.push(() => {
		void unmount(app);
		target.remove();
	});
	flushSync();
	return { changes, root: () => target.querySelector('[data-sort-popover]') as HTMLElement };
}

describe('the sort popover', () => {
	it('adds a sort on a free property, turns it, reorders by the keyboard and by dragging, and deletes all', async () => {
		// Mutation caught: a sort added on a property already sorted by, ↑ on the grip moving the wrong way, a drop counted
		// with the dragged row still among the others, or *Delete all* leaving one.
		const { doc, ids } = makeDatabase();
		const { changes, root } = openSorts(readDatabase(doc), [{ prop: 'title' }]);
		await userEvent.click(button(root(), 'Add sort'));
		expect(changes.at(-1)).toEqual([{ prop: 'title' }, { prop: ids.cost }]);
		await userEvent.selectOptions(selects(root(), 'Direction')[1], 'Descending');
		expect(changes.at(-1)).toEqual([{ prop: 'title' }, { prop: ids.cost, desc: true }]);
		const grips = root().querySelectorAll<HTMLButtonElement>('.grip');
		grips[1].focus();
		await userEvent.keyboard('{ArrowUp}');
		expect(changes.at(-1)).toEqual([{ prop: ids.cost, desc: true }, { prop: 'title' }]);
		await expect.poll(() => document.activeElement === root().querySelectorAll('.grip')[0]).toBe(true);

		const rows = root().querySelectorAll<HTMLElement>('[data-sort-row]');
		const below = rows[1].getBoundingClientRect();
		const grip = root().querySelectorAll<HTMLElement>('.grip')[0];
		grip.dispatchEvent(new PointerEvent('pointerdown', { button: 0, bubbles: true, clientY: rows[0].getBoundingClientRect().top + 2 }));
		window.dispatchEvent(new PointerEvent('pointermove', { clientY: below.bottom - 2 }));
		window.dispatchEvent(new PointerEvent('pointerup', {}));
		expect(changes.at(-1)).toEqual([{ prop: 'title' }, { prop: ids.cost, desc: true }]);

		await userEvent.click(button(root(), 'Delete all sorts'));
		expect(changes.at(-1)).toEqual([]);
		expect(root().textContent).toContain('No sorts');
	});
});

/** The chips of the database's first view, read again after each change of the document, over a real `OwnView`. */
async function openChips(locked = false) {
	const { doc, edit, ids } = makeDatabase();
	const state = new SvelteMap<string, Database>([['db', readDatabase(doc)]]);
	const stop = observeDatabase(doc, () => state.set('db', readDatabase(doc)));
	const own = new OwnView(ADA, 'db1');
	const target = host();
	const app = mount(ViewChips, {
		target,
		props: {
			get view() {
				return (state.get('db') as Database).views[0];
			},
			own,
			get database() {
				return state.get('db') as Database;
			},
			words,
			members: MEMBERS,
			edit: locked ? null : edit
		}
	});
	cleanups.push(() => {
		void unmount(app);
		stop();
		own.close();
		target.remove();
	});
	await tick();
	const root = (): HTMLElement => target.querySelector('[data-view-chips]') as HTMLElement;
	return { doc, edit, ids, own, root, db: () => state.get('db') as Database };
}

describe('the chips of a view', () => {
	it("shows the member's own as chips, marked as theirs, and saves them for everyone", async () => {
		// Mutation caught: the member's own filter written into the view (every member's rows narrowed), the mark not shown
		// while it differs, or *Save for everyone* leaving the own copy behind (a filter saved later by another unseen).
		const { ids, own, root, db } = await openChips();
		own.set(db().views[0], { op: 'and', items: [{ prop: ids.cost, is: 'ge', value: 5 }] }, [{ prop: ids.cost, desc: true }]);
		await tick();
		const chips = [...root().querySelectorAll<HTMLElement>('.db-chip')].map((c) => (c.textContent ?? '').trim());
		expect(chips).toEqual(['Cost', 'Cost: ≥ 5', 'Add filter', 'Save for everyone', 'Reset']);
		expect(root().querySelector('.db-chip')?.getAttribute('aria-label')).toBe('Sorted by Cost, descending');
		expect(root().textContent).toContain('Only you see this');
		expect(db().views[0].filter).toBeNull();

		await userEvent.click(button(root(), 'Save for everyone'));
		expect(db().views[0].filter).toEqual({ op: 'and', items: [{ prop: ids.cost, is: 'ge', value: 5 }] });
		expect(db().views[0].sorts).toEqual([{ prop: ids.cost, desc: true }]);
		expect(localStorage.length).toBe(0);
		expect(root().textContent).not.toContain('Only you see this');
	});

	it("opens a chip's popover, keeps a change as the member's own, and resets it", async () => {
		// Mutation caught: a change in the popover written into the view, or *Reset* not taking the own filter away.
		const { ids, own, root, db, edit } = await openChips();
		edit.saveFilters(db().views[0].id, { op: 'and', items: [{ prop: ids.cost, is: 'gt', value: 1 }] }, []);
		await tick();
		await userEvent.click(button(root(), 'Cost: > 1'));
		await expect.poll(() => document.querySelector('[data-chips-popover]')).not.toBeNull();
		await userEvent.click(button(document.querySelector('[data-chips-popover]') as HTMLElement, 'Delete'));
		expect(db().views[0].filter).not.toBeNull();
		expect(own.differs(db().views[0])).toBe(true);
		await userEvent.keyboard('{Escape}');
		await expect.poll(() => document.querySelector('[data-chips-popover]')).toBeNull();
		expect(root().textContent).toContain('Only you see this');
		await userEvent.click(button(root(), 'Reset'));
		expect(own.differs(db().views[0])).toBe(false);
		expect([...root().querySelectorAll('.db-chip')].map((c) => (c.textContent ?? '').trim())).toEqual(['Cost: > 1', 'Add filter']);
	});

	it('offers no saving on a locked database, and the own filter still works', async () => {
		// Mutation caught: *Save for everyone* shown on a locked database (a write the lock forbids), or the own filter
		// refused there too.
		const { ids, own, root, db } = await openChips(true);
		own.set(db().views[0], { op: 'and', items: [{ prop: ids.cost, is: 'empty' }] }, []);
		await tick();
		expect(root().textContent).toContain('Only you see this');
		expect(button(root(), 'Save for everyone')).toBeUndefined();
		expect(button(root(), 'Reset')).toBeDefined();
	});
});
