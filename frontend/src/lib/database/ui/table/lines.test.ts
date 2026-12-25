// The lines of a table under its header. Each test names in a comment the mutation it catches.
import { describe, expect, it } from 'vitest';

import type { Group } from '../../group';
import { database, prop, row } from '../../test-rows';
import type { View } from '../../types';
import { columnsOf, tableLines } from './lines';
import type { LineCache } from './lines';

const all = { add: true, groupFoot: true, foot: true };

describe('the lines of a table', () => {
	it('stands the rows, *New*, then the calculations when not grouped, and the note of an empty table', () => {
		// Mutation: *New* shown in the trash, or the empty note missing.
		const a = row('a');
		expect(tableLines([a], [], new Set(), all, new Map()).map((l) => l.key)).toEqual(['r:a', 'add', 'foot']);
		expect(tableLines([], [], new Set(), { add: false, groupFoot: false, foot: false }, new Map()).map((l) => l.kind)).toEqual(['empty']);
	});

	it('heads each group, its rows unless folded, its calculations when it has rows, its *New*', () => {
		// Mutation: a folded group's rows drawn, a calculations line under an empty group, or a row in two groups drawn once.
		const a = row('a');
		const b = row('b');
		const groups: Group[] = [
			{ key: 'x', of: { kind: 'none' }, rows: [a, b] },
			{ key: 'y', of: { kind: 'none' }, rows: [a] },
			{ key: 'z', of: { kind: 'none' }, rows: [] }
		];
		const keys = tableLines([a, b], groups, new Set(['y']), all, new Map()).map((l) => l.key);
		expect(keys).toEqual(['h:x', 'g:x:r:a', 'g:x:r:b', 'f:x', 'a:x', 'h:y', 'h:z', 'a:z', 'foot']);
		const open = tableLines([a, b], groups, new Set(), all, new Map()).map((l) => l.key);
		expect(open.filter((k) => k.endsWith(':r:a'))).toEqual(['g:x:r:a', 'g:y:r:a']);
	});

	it('keeps a row\'s line while its row is the same, and makes a new one for a changed row', () => {
		// Mutation: a line made anew for every row each time (every row redrawn), or a stale line kept for a changed row.
		const cache: LineCache = new Map();
		const a = row('a');
		const b = row('b');
		const first = tableLines([a, b], [], new Set(), all, cache);
		const b2 = { ...b, title: 'changed' };
		const second = tableLines([a, b2], [], new Set(), all, cache);
		expect(second[0]).toBe(first[0]);
		expect(second[1]).not.toBe(first[1]);
		expect(second[1].kind === 'row' && second[1].row).toBe(b2);
	});
});

describe('the columns of a table', () => {
	it('shows the view\'s columns not hidden, in its order, the title 260 wide and the others 170 unless set', () => {
		// Mutation caught: a hidden column drawn, the title given a property's width, or a set width ignored.
		const db = database([prop('n', 'number'), prop('t', 'text')]);
		const view: View = {
			id: 'v',
			name: '',
			kind: 'table',
			columns: [
				{ prop: 'n', hidden: false, wrap: false, width: 90 },
				{ prop: 'title', hidden: false, wrap: true },
				{ prop: 't', hidden: true, wrap: false },
				{ prop: 'gone', hidden: false, wrap: false }
			],
			hideEmpty: false,
			filter: null,
			sorts: []
		};
		expect(columnsOf(db, view).map((c) => [c.field.id, c.width, c.wrap])).toEqual([
			['n', 90, false],
			['title', 260, true]
		]);
	});
});
