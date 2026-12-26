// The lines of a table or a list. Each test names in a comment the mutation it catches.
import { describe, expect, it } from 'vitest';

import type { Group } from '../group';
import { row } from '../test-rows';
import { viewLines } from './lines';
import type { LineCache } from './lines';

const all = { add: true, groupFoot: true, foot: true };

describe('the lines of a table', () => {
	it('stands the rows, *New*, then the calculations when not grouped, and the note of an empty table', () => {
		// Mutation: *New* shown in the trash, or the empty note missing.
		const a = row('a');
		expect(viewLines([a], [], new Set(), all, new Map()).map((l) => l.key)).toEqual(['r:a', 'add', 'foot']);
		expect(viewLines([], [], new Set(), { add: false, groupFoot: false, foot: false }, new Map()).map((l) => l.kind)).toEqual(['empty']);
	});

	it('heads each group, its rows unless folded, its calculations when it has rows, its *New*', () => {
		// Mutation: a folded group's rows drawn, a calculations line under an empty group, or a row in two groups drawn once.
		const a = row('a');
		const b = row('b');
		const groups: Group[] = [
			{ key: 'x', of: { kind: 'none' }, label: '', path: ['x'], rows: [a, b] },
			{ key: 'y', of: { kind: 'none' }, label: '', path: ['y'], rows: [a] },
			{ key: 'z', of: { kind: 'none' }, label: '', path: ['z'], rows: [] }
		];
		const keys = viewLines([a, b], groups, new Set(['y']), all, new Map()).map((l) => l.key);
		expect(keys).toEqual(['h:x', 'g:x:r:a', 'g:x:r:b', 'f:x', 'a:x', 'h:y', 'h:z', 'a:z', 'foot']);
		const open = viewLines([a, b], groups, new Set(), all, new Map()).map((l) => l.key);
		expect(open.filter((k) => k.endsWith(':r:a'))).toEqual(['g:x:r:a', 'g:y:r:a']);
	});

	it('keeps a row\'s line while its row is the same, and makes a new one for a changed row', () => {
		// Mutation: a line made anew for every row each time (every row redrawn), or a stale line kept for a changed row.
		const cache: LineCache = new Map();
		const a = row('a');
		const b = row('b');
		const first = viewLines([a, b], [], new Set(), all, cache);
		const b2 = { ...b, title: 'changed' };
		const second = viewLines([a, b2], [], new Set(), all, cache);
		expect(second[0]).toBe(first[0]);
		expect(second[1]).not.toBe(first[1]);
		expect(second[1].kind === 'row' && second[1].row).toBe(b2);
	});
});
