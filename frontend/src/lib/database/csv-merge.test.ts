/**
 * A CSV's lines planned into a database that stands (D-053): the columns as matched and as chosen, the lines added or
 * matched by a key, and what does not fit. Each test names the mutation it catches.
 */

import { describe, expect, it } from 'vitest';

import { FIRST_CHOICES, LEAVE_OUT, NEW_PROPERTY, matchColumns, newOptions, planCsv } from './csv-merge';
import type { CsvChoices } from './csv-merge';
import { ALICE, database, prop, row, words } from './test-rows';
import { TITLE } from './types';
import type { Database, Row } from './types';

const kind = prop('k', 'select', { name: 'Kind', options: [{ id: 'o1', name: 'Bug' }] });
const db = database([prop('n', 'text', { name: 'Notes' }), kind, prop('at', 'created_at', { name: 'Created' })]);

/** Merging by `key`, the columns picked as `picked` says. */
function merge(key: string | null, picked: Record<number, string> = {}): CsvChoices {
	return { picked: new Map(Object.entries(picked).map(([col, to]) => [Number(col), to])), way: 'merge', key };
}

/** The plan of `table` into `of` over `rows`, every row shown. */
function plan(table: string[][], of: Database, rows: Row[], choices: CsvChoices = FIRST_CHOICES, locked = false) {
	return planCsv('t.csv', table, of, rows, null, choices, words(), locked);
}

/** The cells a plan changes, by row. */
function updates(p: ReturnType<typeof plan>): Array<[string, Array<[string, unknown]>]> {
	return p.updates.map((u) => [u.row, [...u.cells]]);
}

describe('planCsv, every line added', () => {
	it('lists the columns that fill properties, the new ones with their type, the new options, and what does not fit by reason and column', () => {
		// Mutation: a column matched to no property though named as one, a new property's type unguessed, a new option of
		// an own property not counted, a cell left out unsaid, a line a cell instead of a reason and column.
		const table = [
			['Name', 'notes', 'Kind', 'Size', 'Created'],
			['One', 'a', 'Bug', '3', 'x'],
			['Two', 'b', 'Idea', '4', 'y'],
			['Three', '', 'Idea', '5', '']
		];
		const into = plan(table, db, []);
		expect(into.columns.map((c) => [c.name, c.sample, c.to])).toEqual([
			['Name', 'One', TITLE],
			['notes', 'a', 'n'],
			['Kind', 'Bug', 'k'],
			['Size', '3', NEW_PROPERTY],
			['Created', 'x', 'at']
		]);
		expect(into.properties.map((p) => [p.name, p.type])).toEqual([['Size', 'number']]);
		expect(into.options.map((o) => o.option.name)).toEqual(['Idea']);
		expect(newOptions(into)).toBe(1);
		expect(into.left).toEqual([{ why: 'computed', column: 'Created', count: 2 }]);
		expect(into.rows.map((r) => r.title)).toEqual(['One', 'Two', 'Three']);
		expect(into.rows[1].values.get('k')).toEqual({ options: [into.options[0].option.id] });
		expect(into.over).toBe(0);
		expect(into.key).toBeNull();
	});

	it('takes no new property and no new option into a locked database, and still makes the rows', () => {
		// Mutation: the flag unread (a property or an option made on a locked database), the column or the cell left out
		// unsaid, the rows dropped with them.
		const table = [
			['Name', 'Size', 'Kind'],
			['One', '3', 'Bug'],
			['Two', '', 'Idea']
		];
		const into = plan(table, db, [], FIRST_CHOICES, true);
		expect(into.properties).toEqual([]);
		expect(into.options).toEqual([]);
		expect(into.left).toEqual([
			{ why: 'locked', column: 'Size', count: 1 },
			{ why: 'locked', column: 'Kind', count: 1 }
		]);
		expect(into.rows.map((r) => [r.title, [...r.values]])).toEqual([
			['One', [['k', { options: ['o1'] }]]],
			['Two', []]
		]);
	});

	it('names the rows past what the database can still hold by their count, makes none of them, and counts no cell of theirs', () => {
		// Mutation: the rows the database holds not counted against its 10 000, the rows past it made (refused whole by
		// the server), their count unsaid, or their cells counted among what does not fit.
		const table = [['Name', 'Created'], ...Array.from({ length: 5 }, (_, i) => [`r${i}`, 'x'])];
		const held = Array.from({ length: 9_998 }, (_, i) => row(`h${i}`));
		const into = plan(table, db, held);
		expect(into.rows.map((r) => r.title)).toEqual(['r0', 'r1']);
		expect(into.over).toBe(3);
		expect(into.left).toEqual([{ why: 'computed', column: 'Created', count: 2 }]);
		expect(plan(table, db, [...held, row('x1'), row('x2')]).rows).toEqual([]);
	});

	it('cuts a title past its limit and says so on the title’s column; finds a person by name', () => {
		// Mutation: a long title sent whole (`title_too_long` refuses the whole call), the cut unsaid, a person's name not
		// read as the member.
		const who = database([prop('w', 'person', { name: 'Who' })]);
		const into = plan([['Title', 'Who'], ['x'.repeat(501), 'alice']], who, []);
		expect(Array.from(into.rows[0].title)).toHaveLength(500);
		expect(into.left).toEqual([{ why: 'cut', column: 'Title', count: 1 }]);
		expect(into.rows[0].values.get('w')).toEqual({ people: [ALICE] });
	});
});

describe('planCsv, the columns as chosen', () => {
	it('sends a column where it is picked, leaves one out, makes one a new property, and matches the rest by name as the database stands', () => {
		// Mutation: a pick ignored (the column filled by its name), a column left out still written, a column picked as
		// new matched by its name instead, a pick of a property that no longer stands kept (values of nothing).
		const table = [
			['Name', 'Notes', 'Extra', 'Kind'],
			['One', 'a', 'b', 'Bug']
		];
		const choices: CsvChoices = { picked: new Map([[1, LEAVE_OUT], [2, 'n'], [3, NEW_PROPERTY]]), way: 'add', key: null };
		const into = plan(table, db, [], choices);
		expect(into.columns.map((c) => c.to)).toEqual([TITLE, LEAVE_OUT, 'n', NEW_PROPERTY]);
		expect(into.properties.map((p) => [p.name, p.type])).toEqual([['Kind', 'text']]);
		expect([...into.rows[0].values]).toEqual([
			['n', { text: 'b' }],
			[into.properties[0].id, { text: 'Bug' }]
		]);
		const gone = plan(table, db, [], { ...choices, picked: new Map([[2, 'deleted']]) });
		expect(gone.columns.map((c) => c.to)).toEqual([TITLE, 'n', NEW_PROPERTY, 'k']);
	});

	it('refuses two columns on one property, said at both, and writes neither of them', () => {
		// Mutation: the clash said at one column only (offidia keeps the later one unsaid), *Import* left open, a clashing
		// column's cells written.
		const table = [
			['Name', 'Notes', 'More'],
			['One', 'a', 'b']
		];
		const into = plan(table, db, [], { picked: new Map([[2, 'n']]), way: 'add', key: null });
		expect(into.columns.map((c) => c.clash)).toEqual([false, true, true]);
		expect(into.clash).toBe(true);
		expect([...into.rows[0].values]).toEqual([]);
		const titles = plan(table, db, [], { picked: new Map([[1, TITLE]]), way: 'add', key: null });
		expect(titles.columns.map((c) => c.clash)).toEqual([true, true, false]);
	});
});

describe('planCsv, matched by a key', () => {
	const tasks = database([
		prop('n', 'text', { name: 'Notes' }),
		prop('num', 'number', { name: 'Size' }),
		prop('d', 'date', { name: 'Due' }),
		prop('k', 'select', { name: 'Kind', options: [{ id: 'o1', name: 'Bug' }] }),
		prop('tags', 'multi_select', { name: 'Tags', options: [{ id: 't1', name: 'a' }, { id: 't2', name: 'b' }] }),
		prop('id', 'row_number', { name: 'ID', prefix: 'TASK' })
	]);

	it('offers as keys the columns on the title and on properties of a key’s type, an ID among them, and takes the first by default', () => {
		// Mutation: a multi-select or a new column offered as a key, an ID left out of the keys, no key taken when none
		// was picked, a key picked that no column fills kept (every line added unsaid).
		const table = [['Tags', 'Name', 'Size', 'New', 'ID'], ['a', 'One', '1', 'x', '1']];
		const into = plan(table, tasks, [], merge(null));
		expect(into.keys).toEqual([TITLE, 'num', 'id']);
		expect(into.key).toBe(TITLE);
		expect(plan(table, tasks, [], merge('num')).key).toBe('num');
		expect(plan(table, tasks, [], merge('tags')).key).toBe(TITLE);
		expect(plan(table, tasks, [], FIRST_CHOICES).key).toBeNull();
	});

	it('updates the row bearing a line’s key and adds the rest; texts alike trimmed and case aside', () => {
		// Mutation: a matched line added as a new row, a line no row bears dropped, keys compared case and blanks and all.
		const rows = [row('r1', { n: { text: 'old' } }, { title: 'Alpha' }), row('r2', {}, { title: 'Beta' })];
		const into = plan([['Name', 'Notes'], ['  alpha ', 'new'], ['Gamma', 'g']], tasks, rows, merge(TITLE));
		expect(updates(into)).toEqual([['r1', [['n', { text: 'new' }]]]]);
		expect(into.rows.map((r) => [r.title, [...r.values]])).toEqual([['Gamma', [['n', { text: 'g' }]]]]);
	});

	it('matches numbers and dates by their value as the import reads them, and options by name', () => {
		// Mutation: a number or a date compared as the text typed (`1,000` against 1000, `25.12.2026` against 2026-12-25),
		// an option compared by its id or its case.
		const rows = [
			row('r1', { num: { number: 1000 }, d: { date: '2026-12-25' }, k: { options: ['o1'] } }, { title: 'A' }),
			row('r2', {}, { title: 'B' })
		];
		const by = (key: string, cell: string, column: string) => updates(plan([['Name', column, 'Notes'], ['A', cell, 'hit']], tasks, rows, merge(key)));
		expect(by('num', '1,000', 'Size')).toEqual([['r1', [['n', { text: 'hit' }]]]]);
		expect(by('d', '25.12.2026', 'Due')).toEqual([['r1', [['n', { text: 'hit' }]]]]);
		expect(by('k', 'bug', 'Kind')).toEqual([['r1', [['n', { text: 'hit' }]]]]);
	});

	it('adds a line whose key is empty or does not read, each its own row', () => {
		// Mutation: two lines of no key merged into one row, a line of a number key that does not read dropped.
		const rows = [row('r1', { num: { number: 1 } })];
		const into = plan([['Size', 'Name'], ['', 'One'], ['', 'Two'], ['many', 'Three']], tasks, rows, merge('num'));
		expect(into.rows.map((r) => r.title)).toEqual(['One', 'Two', 'Three']);
		expect(into.updates).toEqual([]);
		expect(into.left).toEqual([{ why: 'unreadable', column: 'Size', count: 1 }]);
	});

	it('matches by a row’s number, with its prefix or without, and leaves out a line whose ID does not read or no row has', () => {
		// Mutation: the prefix not read (`TASK-12` found nothing), another prefix taken for it, a line of an ID no row has
		// made a row (a number cannot be chosen), such lines dropped unsaid, the ID written as a value.
		const rows = [row('r1', {}, { title: 'A', number: 12 }), row('r2', {}, { title: 'B', number: 13 })];
		const table = [['ID', 'Notes'], ['TASK-12', 'x'], ['13', 'y'], ['BUG-12', 'z'], ['', 'w'], ['99', 'v']];
		const into = plan(table, tasks, rows, merge('id', { 0: 'id' }));
		expect(updates(into)).toEqual([
			['r1', [['n', { text: 'x' }]]],
			['r2', [['n', { text: 'y' }]]]
		]);
		expect(into.rows).toEqual([]);
		expect(into.lines).toEqual([
			{ why: 'key_unreadable', count: 2 },
			{ why: 'key_none', count: 1 }
		]);
		expect(into.left).toEqual([]);
		// added, not matched: the ID's column fits nowhere
		const added = plan(table, tasks, rows, { ...FIRST_CHOICES, picked: new Map([[0, 'id']]) });
		expect(added.left).toEqual([{ why: 'computed', column: 'ID', count: 4 }]);
	});

	it('leaves out and names the lines of a key two rows bear, guessing neither', () => {
		// Mutation: the first row taken (offidia's way), the line added as a new row, the lines unsaid.
		const rows = [row('r1', {}, { title: 'Twin' }), row('r2', {}, { title: 'twin' }), row('r3', {}, { title: 'One' })];
		const into = plan([['Name', 'Notes'], ['Twin', 'a'], ['TWIN', 'b'], ['One', 'c']], tasks, rows, merge(TITLE));
		expect(into.lines).toEqual([{ why: 'key_shared', count: 2 }]);
		expect(updates(into)).toEqual([['r3', [['n', { text: 'c' }]]]]);
		expect(into.rows).toEqual([]);
	});

	it('lays a later line of one key over the earlier, its filled cells only, and counts the row once', () => {
		// Mutation: the earlier line's cells winning, an empty later cell clearing an earlier one, the row counted or made
		// twice (a second row for a key no row bore).
		const rows = [row('r1', {}, { title: 'A' })];
		const table = [['Name', 'Notes', 'Size'], ['A', 'one', '1'], ['A', 'two', ''], ['New', 'x', '5'], ['new', '', '6']];
		const into = plan(table, tasks, rows, merge(TITLE));
		expect(updates(into)).toEqual([['r1', [['n', { text: 'two' }], ['num', { number: 1 }]]]]);
		expect(into.rows.map((r) => [r.title, [...r.values]])).toEqual([['new', [['n', { text: 'x' }], ['num', { number: 6 }]]]]);
	});

	it('leaves what a row holds under an empty cell or one that does not read, writes not the key over what it matched, and counts lines that change nothing', () => {
		// Mutation: an empty cell clearing the value, an unreadable cell clearing it or unsaid, the key's cell writing its
		// case over the title it matched, a line changing nothing counted as an update.
		const rows = [row('r1', { n: { text: 'keep' }, num: { number: 3 } }, { title: 'Alpha' }), row('r2', { num: { number: 4 } }, { title: 'Beta' })];
		const table = [['Name', 'Notes', 'Size'], ['alpha', '', 'lots'], ['Beta', '', '4']];
		const into = plan(table, tasks, rows, merge(TITLE));
		expect(into.updates).toEqual([]);
		expect(into.unchanged).toBe(2);
		expect(into.left).toEqual([{ why: 'unreadable', column: 'Size', count: 1 }]);
	});

	it('replaces a multi-select by the line’s options, not adding to them', () => {
		// Mutation: the line's options added to the row's.
		const rows = [row('r1', { tags: { options: ['t1'] } }, { title: 'A' })];
		const into = plan([['Name', 'Tags'], ['A', 'b']], tasks, rows, merge(TITLE));
		expect(updates(into)).toEqual([['r1', [['tags', { options: ['t2'] }]]]]);
	});

	it('counts the rows updated that are hidden now', () => {
		// Mutation: hidden rows not matched, or their count unsaid.
		const rows = [row('r1', {}, { title: 'A' }), row('r2', {}, { title: 'B' })];
		const into = planCsv('t.csv', [['Name', 'Notes'], ['A', 'x'], ['B', 'y']], tasks, rows, new Set(['r1']), merge(TITLE), words(), false);
		expect(into.updates.map((u) => u.row)).toEqual(['r1', 'r2']);
		expect(into.hidden).toBe(1);
	});

	it('updates rows of a locked database, naming the new options it cannot make', () => {
		// Mutation: a locked database refusing the updates, or an option made on it.
		const rows = [row('r1', {}, { title: 'A' })];
		const into = plan([['Name', 'Notes', 'Kind'], ['A', 'x', 'Idea']], tasks, rows, merge(TITLE), true);
		expect(updates(into)).toEqual([['r1', [['n', { text: 'x' }]]]]);
		expect(into.options).toEqual([]);
		expect(into.left).toEqual([{ why: 'locked', column: 'Kind', count: 1 }]);
	});

	it('offers no formula as a key, whose result no line can be read as', () => {
		// Mutation: a worked-out text taken for a key, each line unreadable by it and added as a new row.
		const of = database([prop('fx', 'text', { name: 'Sum', computed: true }), prop('n', 'text', { name: 'Notes' })]);
		const rows = [row('r1', { fx: { text: 'x' } }, { title: 'A' })];
		const into = plan([['Sum', 'Name', 'Notes'], ['x', 'A', 'b']], of, rows, merge('fx'));
		expect(into.keys).toEqual([TITLE, 'n']);
		expect(updates(into)).toEqual([['r1', [['n', { text: 'b' }]]]]);
		expect(into.rows).toEqual([]);
	});

	it('leaves files alone where the cell says them as they stand, a link renamed here among them, and unreadable where it names an upload', () => {
		// Mutation: a link's own name lost to the one its address gives, an upload dropped for the link beside it.
		const of = database([prop('f', 'files', { name: 'Files' })]);
		const link = { src: 'https://example.com/a.png', name: 'Our photo' };
		const upload = { src: `asset:${'0a'.repeat(32)}`, name: 'plan.pdf' };
		const rows = [row('r1', { f: { files: [link] } }, { title: 'A' }), row('r2', { f: { files: [upload, link] } }, { title: 'B' })];
		const into = plan([['Name', 'Files'], ['A', link.src], ['B', `plan.pdf, ${link.src}`]], of, rows, merge(TITLE));
		expect(updates(into)).toEqual([]);
		expect(into.left).toEqual([{ why: 'unreadable', column: 'Files', count: 1 }]);
	});

	it('plans ten thousand lines against ten thousand rows in well under a second', () => {
		// Mutation: a nested search of the rows for each line (a hundred million comparisons).
		const rows = Array.from({ length: 10_000 }, (_, i) => row(`r${i}`, { n: { text: 'old' }, num: { number: i } }, { title: `Row ${i}` }));
		const table = [['Name', 'Notes', 'Size', 'Due'], ...Array.from({ length: 10_000 }, (_, i) => [`row ${i}`, 'new', String(i), '2026-12-25'])];
		const start = performance.now();
		const into = plan(table, tasks, rows, merge(TITLE));
		const took = performance.now() - start;
		expect(into.updates).toHaveLength(10_000);
		expect(into.rows).toHaveLength(0);
		expect(took).toBeLessThan(1_000);
	});
});

describe('matchColumns', () => {
	it('takes the column named as the database’s title, else one named as titles are, else the first', () => {
		// Mutation: the title's own name not looked for first, or the first column taken while one is named `Name`.
		expect(matchColumns(['x', 'Thing'], { ...db, titleName: 'Thing' })).toEqual([NEW_PROPERTY, TITLE]);
		expect(matchColumns(['x', 'Title'], db)).toEqual([NEW_PROPERTY, TITLE]);
		expect(matchColumns(['x', 'y'], db)).toEqual([TITLE, NEW_PROPERTY]);
	});
});
