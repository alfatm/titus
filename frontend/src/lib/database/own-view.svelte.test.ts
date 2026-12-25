/**
 * The client project: a member's own filter and sorts of a view (D-054), kept in this browser's `localStorage` under the
 * member, the database and the view, read back as a reload would, dropped once set back to the view's, kept in memory
 * while the storage throws, and heard from another tab of the member. Each test names in a comment the mutation it
 * catches.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { OwnView } from './own-view.svelte';
import type { Database, Filter, View } from './types';

const view = (filter: Filter | null = null, sorts: View['sorts'] = []): View => ({
	id: 'v1',
	name: '',
	kind: 'table',
	columns: [],
	hideEmpty: false,
	filter,
	sorts
});

const mine: Filter = { op: 'and', items: [{ prop: 'p1', is: 'contains', value: 'x' }] };

const opened: OwnView[] = [];
function own(member: string, database = 'db1'): OwnView {
	const one = new OwnView(member, database);
	opened.push(one);
	return one;
}

afterEach(() => {
	for (const one of opened.splice(0)) one.close();
	localStorage.clear();
	vi.restoreAllMocks();
});

describe('a member\'s own filter', () => {
	it('acts for the member alone, outlives a reload, and differs from the view\'s', () => {
		// Mutations caught: nothing kept (a reload loses it), the member left out of the key (another member on this
		// browser reads it), the database or the view left out (it shows in another), `differs` true with nothing own.
		const v = view();
		const ada = own('ada');
		expect(ada.differs(v)).toBe(false);
		ada.set(v, mine, [{ prop: 'p1', desc: true }]);
		expect(ada.effective(v)).toEqual({ filter: mine, sorts: [{ prop: 'p1', desc: true }] });
		expect(ada.differs(v)).toBe(true);
		expect(Object.keys(localStorage)).toEqual(['titus:db-view:ada:db1:v1']);

		expect(own('ada').effective(v).filter).toEqual(mine);
		expect(own('ben').effective(v).filter).toBeNull();
		expect(own('ada', 'db2').effective(v).filter).toBeNull();
		expect(own('ada').effective({ ...v, id: 'v2' }).filter).toBeNull();
	});

	it('set back to the view\'s is no longer the member\'s own, so a filter saved later shows', () => {
		// Mutation caught: a value equal to the view's kept as the member's own, which would then hide the filter someone
		// saves for everyone later, the member still seeing the old one with no mark that it differs.
		const v = view(mine);
		const ada = own('ada');
		ada.set(v, null, []);
		expect(ada.differs(v)).toBe(true);
		ada.set(v, mine, []);
		expect(ada.differs(v)).toBe(false);
		expect(localStorage.length).toBe(0);
		const saved = view({ op: 'or', items: [{ prop: 'p2', is: 'empty' }] });
		expect(ada.effective(saved).filter).toEqual(saved.filter);
	});

	it('reset goes back to the view\'s', () => {
		// Mutation caught: *Reset* clearing the memory and not the storage (the own filter back after a reload).
		const v = view();
		const ada = own('ada');
		ada.set(v, mine, []);
		ada.reset(v);
		expect(ada.differs(v)).toBe(false);
		expect(own('ada').effective(v).filter).toBeNull();
	});

	it('reads what is kept through the shape\'s cleaning, and leaves out what is gone from the database', () => {
		// Mutation caught: a kept value of no known shape thrown on or applied raw (a broken page for one bad key), or a
		// condition on a deleted property still shown when the database is given.
		localStorage.setItem('titus:db-view:ada:db1:v1', '{not json');
		localStorage.setItem('titus:db-view:ada:db1:v2', JSON.stringify({ filter: { op: 'and', items: [{ prop: 'gone', is: 'empty' }, { prop: 'title', is: 'empty' }] }, sorts: [{ prop: 'gone' }] }));
		const ada = own('ada');
		expect(ada.effective(view()).filter).toBeNull();
		const v2 = { ...view(), id: 'v2' };
		expect(ada.effective(v2).filter?.items).toHaveLength(2);
		const database: Database = { titleName: '', properties: [], views: [] };
		expect(ada.effective(v2, database)).toEqual({ filter: { op: 'and', items: [{ prop: 'title', is: 'empty' }] }, sorts: [] });
	});

	it('lives in memory while the storage refuses it', () => {
		// Mutation caught: a full or blocked storage throwing out of `set` (the popover breaks) or losing the change.
		vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
			throw new DOMException('full', 'QuotaExceededError');
		});
		const v = view();
		const ada = own('ada');
		ada.set(v, mine, []);
		expect(ada.effective(v).filter).toEqual(mine);
		expect(ada.differs(v)).toBe(true);
	});

	it('hears another tab of the member', () => {
		// Mutation caught: the other tab's change not read (two tabs showing different rows under one mark), or a key of
		// another database taken for this one's.
		const v = view();
		const ada = own('ada');
		localStorage.setItem('titus:db-view:ada:db1:v1', JSON.stringify({ filter: mine, sorts: [] }));
		window.dispatchEvent(new StorageEvent('storage', { key: 'titus:db-view:ada:db1:v1', newValue: localStorage.getItem('titus:db-view:ada:db1:v1') }));
		expect(ada.effective(v).filter).toEqual(mine);
		window.dispatchEvent(new StorageEvent('storage', { key: 'titus:db-view:ada:db2:v1', newValue: null }));
		expect(ada.differs(v)).toBe(true);
		window.dispatchEvent(new StorageEvent('storage', { key: 'titus:db-view:ada:db1:v1', newValue: null }));
		expect(ada.differs(v)).toBe(false);
	});
});
