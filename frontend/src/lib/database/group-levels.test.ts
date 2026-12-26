/**
 * Groups within groups (D-072): the groups of two levels, which kinds draw them, what a row made in one starts with,
 * a move across both refused whole, the lines of a table in two levels nested by sub-items, and the order a CSV takes.
 * Each test names the mutation it catches.
 */

import { describe, expect, it } from 'vitest';

import { groupedOnce } from './csv';
import { groupRows, leavesOf, levelsOf } from './group';
import { movedCells, presetValues } from './group-move';
import { subLines, treeOf } from './sub-items';
import { database, prop, row, words } from './test-rows';
import type { Row, View } from './types';
import { viewLines } from './ui/lines';
import type { LineCache } from './ui/lines';

const kind = prop('k', 'select', { options: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }] });
const tags = prop('tg', 'multi_select', { options: [{ id: 'x', name: 'x' }, { id: 'y', name: 'y' }] });
const parent = prop('up', 'relation', { name: 'Parent' });
const size = prop('n', 'number', { name: 'Size' });
const db = database([kind, tags, parent, size]);

function view(over: Partial<View>): View {
	return { id: 'v', name: '', kind: 'table', columns: [], hideEmpty: false, filter: null, sorts: [], group: 'k', subgroup: 'tg', ...over };
}

function shape(groups: ReturnType<typeof groupRows>): Array<[string, Array<[string, string[]]>]> {
	return groups.map((g) => [g.key, (g.subgroups ?? []).map((s) => [s.path[1] ?? '', s.rows.map((r: Row) => r.id)])]);
}

const rows = [
	row('r1', { k: { options: ['a'] }, tg: { options: ['x'] } }),
	row('r2', { k: { options: ['a'] }, tg: { options: ['x', 'y'] } }),
	row('r3', { k: { options: ['b'] } }),
	row('r4', { k: { options: ['b'] }, tg: { options: ['y'] } })
];

describe('the groups of two levels', () => {
	// Mutation: a table's group holding a value only another group's rows hold, or losing an option none of its rows does.
	it('groups each group of a table by its own rows, every option standing', () => {
		expect(shape(groupRows(rows, view({}), db, words()))).toEqual([
			['a', [['x', ['r1', 'r2']], ['y', ['r2']]]],
			['b', [['', ['r3']], ['x', []], ['y', ['r4']]]]
		]);
		const sized = [row('s1', { k: { options: ['a'] }, n: { number: 1 } }), row('s2', { k: { options: ['b'] }, n: { number: 2 } })];
		expect(shape(groupRows(sized, view({ subgroup: 'n' }), db, words()))).toEqual([
			['a', [['1', ['s1']]]],
			['b', [['2', ['s2']]]]
		]);
	});

	// Mutation: a column's own groups in an order of its rows (lanes not crossing the columns), a row with two tags in
	// one of them only, or the second level drawn on a kind that groups once.
	it('gives every column of a board the same lanes, a row in each it stands in', () => {
		expect(shape(groupRows(rows, view({ kind: 'board' }), db, words()))).toEqual([
			['', [['', []], ['x', []], ['y', []]]],
			[
				'a',
				[
					['', []],
					['x', ['r1', 'r2']],
					['y', ['r2']]
				]
			],
			[
				'b',
				[
					['', ['r3']],
					['x', []],
					['y', ['r4']]
				]
			]
		]);
		expect(levelsOf(view({ kind: 'timeline' }), db, words())).toHaveLength(1);
		expect(groupRows(rows, view({ kind: 'feed' }), db, words())[0].subgroups).toBeUndefined();
		expect(levelsOf(view({ subgroup: 'k' }), db, words())).toHaveLength(1);
	});

	// Mutation: empty groups of the second level kept in a table with *Hide empty*, or a board's lane dropped where one
	// column holds none (lanes no longer crossing every column).
	it('hides a group’s empty ones in a table, and on a board only the lanes no row holds', () => {
		const table = shape(groupRows(rows, view({ hideEmpty: true }), db, words()));
		expect(table).toEqual([
			['a', [['x', ['r1', 'r2']], ['y', ['r2']]]],
			['b', [['', ['r3']], ['y', ['r4']]]]
		]);
		const two = [rows[0], rows[3]];
		const board = groupRows(two, view({ kind: 'board', hideEmpty: true }), db, words());
		expect(board.map((g) => [g.key, (g.subgroups ?? []).map((s) => s.path[1])])).toEqual([
			['a', ['x', 'y']],
			['b', ['x', 'y']]
		]);
		expect(shape(groupRows(two, view({ hideEmpty: true }), db, words()))).toEqual([
			['a', [['x', ['r1']]]],
			['b', [['y', ['r4']]]]
		]);
	});
});

describe('a row made or moved in two levels', () => {
	// Mutation: a row made in a group within a group given the first level's value alone.
	it('starts a row with both values', () => {
		const [first, second] = levelsOf(view({}), db, words());
		const leaf = leavesOf(groupRows(rows, view({}), db, words())).find((g) => g.path[0] === 'b' && g.path[1] === 'y');
		expect(leaf).toBeDefined();
		const keys = (leaf?.path ?? []).map((key, i) => ({ level: [first, second][i], key }));
		expect(Object.fromEntries(presetValues(null, keys, db))).toEqual({ k: { options: ['b'] }, tg: { options: ['y'] } });
	});

	// Mutation: a move one level refuses written in part (the other level's value alone), or a level whose group did
	// not change written again.
	it('writes each level whose group changes, and refuses a move either refuses whole', () => {
		const levels = levelsOf(view({}), db, words());
		expect(movedCells(levels, rows[0], ['a', 'x'], ['b', 'x'])).toEqual([{ field: kind, value: { options: ['b'] } }]);
		expect(movedCells(levels, rows[0], ['a', 'x'], ['b', 'y'])).toEqual([
			{ field: kind, value: { options: ['b'] } },
			{ field: tags, value: { options: ['y'] } }
		]);
		const ranged = levelsOf(view({ subgroup: 'n', subgrouping: { step: 10 } }), db, words());
		expect(movedCells(ranged, rows[0], ['a', ''], ['b', '10'])).toBe(ranged[1]);
	});
});

describe('the lines and the export of two levels', () => {
	// Mutation: a group's own groups drawn without their heads, a folded group of the second level drawing its rows, a
	// folded group of the first drawing its own groups, or sub-items laid by the first level's key.
	it('lays each group’s own groups under its head, nested by sub-items, each folded on its own', () => {
		const kid = row('r5', { k: { options: ['a'] }, tg: { options: ['x'] }, up: { rows: ['r1'] } });
		const all = [...rows, kid];
		const groups = groupRows(all, view({ hideEmpty: true }), db, words());
		const tree = treeOf(all, 'up');
		const byId = new Map(all.map((r) => [r.id, r]));
		const nest = new Map(leavesOf(groups).map((g) => [g.key, subLines({ shown: g.rows, rows: byId, tree, open: new Set(['r1']), dim: false, add: false })]));
		const leafA = leavesOf(groups).find((g) => g.path[0] === 'a' && g.path[1] === 'y')?.key ?? '';
		const cache: LineCache = new Map();
		const lines = viewLines(all, groups, new Set([leafA, 'b']), { add: false, groupFoot: false, foot: false }, cache, nest);
		expect(lines.map((l) => (l.kind === 'head' ? `${l.depth ?? 0}:${l.group.label}${l.folded ? '-' : ''}` : l.kind === 'row' ? `${l.row.id}@${l.sub?.depth ?? 0}` : l.kind))).toEqual([
			'0:A',
			'1:x',
			'r1@0',
			'r5@1',
			'r2@0',
			'1:y-',
			'0:B-'
		]);
	});

	// Mutation: a row standing in two groups exported twice, or the rows exported by the first level's order alone.
	it('exports the rows in the order they show, each once', () => {
		const groups = groupRows(rows, view({}), db, words());
		expect(groupedOnce(leavesOf(groups)).map((r) => r.id)).toEqual(['r1', 'r2', 'r3', 'r4']);
		const flipped = groupRows(rows, view({ group: 'tg', subgroup: 'k' }), db, words());
		expect(groupedOnce(leavesOf(flipped)).map((r) => r.id)).toEqual(['r3', 'r1', 'r2', 'r4']);
	});
});
