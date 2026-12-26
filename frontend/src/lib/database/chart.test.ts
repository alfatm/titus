/**
 * A chart's settings, figures and scale (D-066): read and written key by key, what each kind of property counts rows
 * into, what they come to, how many series stand apart, the orders, the colours and the ticks. Each test names the
 * mutation it catches.
 */
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { CHART_MAX_SERIES, chartFigures, chartOf, chartWaits, markOf, niceTicks, readChart, tickLabel, valueRange } from './chart';
import type { ChartStored, Figures } from './chart';
import { DatabaseEdit } from './edit';
import { readDatabase } from './read';
import { ALICE, BOB, database, prop, row, words } from './test-rows';
import type { Database, Field, Option, Row, Words } from './types';

const nameOf = (field: Field): string => field.name;
const en = words();

function figures(rows: readonly Row[], db: Database, stored: ChartStored = {}, w: Words = en): Figures {
	return chartFigures(rows, chartOf(stored, db), w, nameOf);
}

/** Each category's label and total, in order. */
const totals = (f: Figures): Array<[string, number | null]> => f.categories.map((c) => [c.label, c.total]);

const kindOptions: Option[] = [
	{ id: 'a', name: 'Bug', color: 'red' },
	{ id: 'b', name: 'Feature' },
	{ id: 'c', name: 'Chore', color: 'blue' }
];

const kind = prop('kind', 'select', { name: 'Kind', options: kindOptions });
const hours = prop('hours', 'number', { name: 'Hours' });
const tags = prop('tags', 'multi_select', {
	name: 'Tags',
	options: [
		{ id: 'A', name: 'A' },
		{ id: 'B', name: 'B' }
	]
});

describe('a chart as stored', () => {
	it('keeps each key that fits and reads anything else as absent', () => {
		// Mutation caught: a kind no chart draws kept, a default stored as a value ('sum', 'month'), a flag kept as a word,
		// an id that is no id kept, a palette that is no option colour kept.
		expect(
			readChart({
				kind: 'pie',
				x: 'no id!',
				unit: 'month',
				byGroup: 'yes',
				y: 'hours',
				agg: 'sum',
				series: 3,
				sort: 'value_desc',
				omitEmpty: true,
				noLegend: false,
				palette: 'teal',
				height: 'huge'
			})
		).toEqual({ y: 'hours', sort: 'value_desc', omitEmpty: true });
		expect(readChart({ kind: 'donut', unit: 'week', agg: 'max', palette: 'chart', height: 'small', noGrid: true })).toEqual({
			kind: 'donut',
			unit: 'week',
			agg: 'max',
			palette: 'chart',
			height: 'small',
			noGrid: true
		});
		expect(readChart(null)).toEqual({});
		expect(readChart('bar')).toEqual({});
	});

	it('reads each default: the first status, else the first with options, else the first but the title', () => {
		// Mutation caught: the axis defaulting to the title's place (the first property whatever its type) when a status
		// stands, a select passed over for a later status, a count turned into a sum, the legend or the values off.
		const status = prop('st', 'status', { options: [{ id: 's1', name: 'Open' }] });
		const chart = chartOf(undefined, database([prop('t', 'text'), kind, status, hours]));
		expect(chart).toMatchObject({ kind: 'bar', unit: 'month', byGroup: false, agg: 'sum', sort: 'natural', omitEmpty: false });
		expect(chart).toMatchObject({ legend: true, values: true, grid: true, palette: 'auto', height: 'medium' });
		expect(chart.x?.id).toBe('st');
		expect(chart.y).toBeUndefined();
		expect(chart.series).toBeUndefined();
		expect(chartOf(undefined, database([prop('t', 'text'), tags, kind])).x?.id).toBe('tags');
		expect(chartOf(undefined, database([prop('t', 'text'), hours])).x?.id).toBe('t');
		expect(chartOf(undefined, database([])).x).toBeUndefined();
	});

	it('reads a property gone, of a type that does not fit, or the axis itself as the default', () => {
		// Mutation caught: a deleted property kept as the axis (a chart of nothing), a text or a row number worked out as a
		// number, the series equal to the axis kept (every bar one colour per part of itself), a donut split in series.
		const db = database([kind, hours, tags, prop('t', 'text'), prop('no', 'row_number')]);
		expect(chartOf({ x: 'gone' }, db).x?.id).toBe('kind');
		expect(chartOf({ y: 't' }, db).y).toBeUndefined();
		expect(chartOf({ y: 'no' }, db).y).toBeUndefined();
		expect(chartOf({ y: 'hours' }, db).y?.id).toBe('hours');
		expect(chartOf({ x: 'tags', series: 'tags' }, db).series).toBeUndefined();
		expect(chartOf({ series: 'tags' }, db).series?.id).toBe('tags');
		expect(chartOf({ series: 'gone' }, db).series).toBeUndefined();
		expect(chartOf({ kind: 'donut', series: 'tags' }, db).series).toBeUndefined();
	});

	it('is written key by key: a default deletes its key, a value that does not fit or a property gone is refused', () => {
		// Mutation caught: the whole chart written at once (one member's change undoing another's), a default stored as a
		// value, a word no chart knows or a deleted property written, a copy of the view losing its chart.
		const doc = new Y.Doc();
		const edit = new DatabaseEdit(doc);
		const h = edit.addProperty({ type: 'number', name: 'Hours' }) as string;
		const view = edit.addView('chart', '') as string;
		const chart = (id = view): ChartStored | undefined => readDatabase(doc).views.find((v) => v.id === id)?.chart;
		expect(chart()).toEqual({});
		expect(edit.setChart(view, 'kind', 'line')).toBe(true);
		expect(edit.setChart(view, 'y', h)).toBe(true);
		expect(edit.setChart(view, 'kind', 'line')).toBe(false);
		expect(edit.setChart(view, 'kind', 'pie' as never)).toBe(false);
		expect(edit.setChart(view, 'x', 'gone')).toBe(false);
		expect(chart()).toEqual({ kind: 'line', y: h });
		expect(edit.setChart(view, 'kind', null)).toBe(true);
		expect(chart()).toEqual({ y: h });
		const copy = edit.duplicateView(view, 'Copy') as string;
		expect(chart(copy)).toEqual({ y: h });
		edit.setChart(copy, 'noGrid', true);
		expect(chart()).toEqual({ y: h });
	});

	it('keeps two members\' settings changed at once', () => {
		// Mutation caught: the chart's map made at the first setting rather than with the view (two members' first settings
		// each making one, and one map lost whole), or the settings written as one value.
		const a = new Y.Doc();
		const editA = new DatabaseEdit(a);
		const h = editA.addProperty({ type: 'number', name: 'Hours' }) as string;
		const view = editA.addView('table', '') as string;
		editA.setKind(view, 'chart');
		const b = new Y.Doc();
		Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
		editA.setChart(view, 'kind', 'donut');
		new DatabaseEdit(b).setChart(view, 'y', h);
		Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
		Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
		for (const doc of [a, b]) expect(readDatabase(doc).views.find((v) => v.id === view)?.chart).toEqual({ kind: 'donut', y: h });
	});
});

describe('what rows are counted into', () => {
	it('options in their order with *No …* last, a multi-select\'s row in each of its options', () => {
		// Mutation caught: a row with no value dropped or put first, options by name or by first seen, a multi-select row
		// counted in its first option only, a deleted option's rows kept apart under an empty name rather than in *No …*.
		const rows = [
			row('r1', { kind: { options: ['b'] } }),
			row('r2', { kind: { options: ['a'] } }),
			row('r3', {}),
			row('r4', { kind: { options: ['a'] } }),
			row('r5', { kind: { options: ['gone'] } })
		];
		const f = figures(rows, database([kind]));
		expect(totals(f)).toEqual([
			['Bug', 2],
			['Feature', 1],
			['No Kind', 2]
		]);
		expect(f.categories[2].none).toBe(true);
		const multi = figures([row('m1', { tags: { options: ['A', 'B'] } }), row('m2', { tags: { options: ['B'] } })], database([tags]));
		expect(totals(multi)).toEqual([
			['A', 1],
			['B', 2]
		]);
		expect(multi.categories[1].rows.map((r) => r.id)).toEqual(['m1', 'm2']);
	});

	it('each kind of property: ticks, numbers, texts, people, related rows, dates by month, day and year', () => {
		// Mutation caught: a checkbox's unticked rows read as no value, numbers ordered as text (10 before 9), texts in the
		// rows' order, people by id, a related row in the trash counted, a date's day or year read as its month.
		const done = prop('done', 'checkbox', { name: 'Done' });
		expect(totals(figures([row('1', { done: { check: true } }), row('2', {})], database([done])))).toEqual([
			['Checked', 1],
			['Not checked', 1]
		]);
		const n = prop('n', 'number', { name: 'N' });
		expect(totals(figures([row('1', { n: { number: 10 } }), row('2', { n: { number: 9 } }), row('3', { n: { number: 10 } })], database([n])))).toEqual([
			['9', 1],
			['10', 2]
		]);
		const t = prop('t', 'text', { name: 'T' });
		expect(totals(figures([row('1', { t: { text: 'pear' } }), row('2', { t: { text: 'apple' } })], database([t]))).map(([l]) => l)).toEqual(['apple', 'pear']);
		const who = prop('who', 'person', { name: 'Who' });
		expect(totals(figures([row('1', { who: { people: [BOB] } }), row('2', { who: { people: [ALICE, BOB] } })], database([who])))).toEqual([
			['Alice', 1],
			['Bob', 2]
		]);
		const rel = prop('rel', 'relation', { name: 'Rel', target: 'db2' });
		const related: Words = { ...en, row: (_t, id) => (id === 'p1' ? { title: 'Alpha', icon: null } : id === 'p2' ? null : undefined) };
		expect(totals(figures([row('1', { rel: { rows: ['p1', 'p2'] } }), row('2', { rel: { rows: ['p2'] } })], database([rel]), {}, related))).toEqual([
			['Alpha', 1],
			['No Rel', 1]
		]);
		const due = prop('due', 'date', { name: 'Due' });
		const dated = [row('1', { due: { date: '2026-03-20' } }), row('2', { due: { date: '2025-12-31' } }), row('3', { due: { date: '2026-03-05T10:00' } })];
		const keys = (stored: ChartStored): string[] => figures(dated, database([due]), stored).categories.map((c) => c.key);
		expect(totals(figures(dated, database([due])))).toEqual([
			['December 2025', 1],
			['March 2026', 2]
		]);
		expect(keys({ unit: 'day' })).toEqual(['2025-12-31', '2026-03-05', '2026-03-20']);
		expect(keys({ unit: 'year' })).toEqual(['2025', '2026']);
	});

	it('a week across a year\'s turn keeps its first day, the week starting as the reader\'s language starts it', () => {
		// Mutation caught: a week keyed by the ISO week number or by its year (the days of one week split in two at the
		// turn), the week starting on Monday in English or on Sunday in Russian.
		const due = prop('due', 'date', { name: 'Due' });
		const rows = [row('1', { due: { date: '2026-12-31' } }), row('2', { due: { date: '2027-01-02' } }), row('3', { due: { date: '2027-01-04' } })];
		const f = figures(rows, database([due]), { unit: 'week' });
		expect(f.categories.map((c) => [c.key, c.total])).toEqual([
			['2026-12-27', 2],
			['2027-01-03', 1]
		]);
		expect(f.categories[0].label).toBe('Week of Dec 27, 2026');
		const ru = figures(rows, database([due]), { unit: 'week' }, { ...en, locale: 'ru' });
		expect(ru.categories.map((c) => [c.key, c.total])).toEqual([
			['2026-12-28', 2],
			['2027-01-04', 1]
		]);
	});

	it('a status by its group, in the groups\' order and colours', () => {
		// Mutation caught: the groups by name or first seen, an option without a group read as none rather than to do,
		// the groups' colours lost.
		const st = prop('st', 'status', {
			name: 'Status',
			options: [
				{ id: 'o1', name: 'Shipped', group: 'done' },
				{ id: 'o2', name: 'Open' },
				{ id: 'o3', name: 'Doing', group: 'doing' }
			]
		});
		const rows = [row('1', { st: { options: ['o1'] } }), row('2', { st: { options: ['o2'] } }), row('3', { st: { options: ['o1'] } })];
		const f = figures(rows, database([st]), { byGroup: true });
		expect(f.categories.map((c) => [c.label, c.total, c.color])).toEqual([
			['Not started', 1, undefined],
			['Done', 2, 'green']
		]);
	});

	it('leaves out the rows without a value when asked, and those without the number from anything but a count', () => {
		// Mutation caught: *Omit empty values* ignored, a row without the number counted as 0 in a sum or an average (its
		// category shown, its average lowered), or left out of a count.
		const rows = [row('1', { kind: { options: ['a'] }, hours: { number: 2 } }), row('2', { kind: { options: ['a'] } }), row('3', {}), row('4', { hours: { number: 4 } })];
		const db = database([kind, hours]);
		expect(totals(figures(rows, db, { omitEmpty: true }))).toEqual([['Bug', 2]]);
		expect(totals(figures(rows, db))).toEqual([
			['Bug', 2],
			['No Kind', 2]
		]);
		const sum = figures(rows, db, { y: 'hours' });
		expect(totals(sum)).toEqual([
			['Bug', 2],
			['No Kind', 4]
		]);
		expect(sum.categories[0].rows.map((r) => r.id)).toEqual(['1']);
		expect(totals(figures(rows, db, { y: 'hours', agg: 'avg' }))).toEqual([
			['Bug', 2],
			['No Kind', 4]
		]);
	});

	it('works out the sum, the average, the smallest and the largest', () => {
		// Mutation caught: one aggregate swapped for another, the average over every row rather than those with the number,
		// a sum left with floating noise (0.1 + 0.2).
		const rows = [2, 4, 9].map((h, i) => row(`r${i}`, { kind: { options: ['a'] }, hours: { number: h } }));
		const db = database([kind, hours]);
		expect(figures(rows, db, { y: 'hours' }).categories[0].total).toBe(15);
		expect(figures(rows, db, { y: 'hours', agg: 'avg' }).categories[0].total).toBe(5);
		expect(figures(rows, db, { y: 'hours', agg: 'min' }).categories[0].total).toBe(2);
		expect(figures(rows, db, { y: 'hours', agg: 'max' }).categories[0].total).toBe(9);
		const noisy = [0.1, 0.2].map((h, i) => row(`n${i}`, { kind: { options: ['a'] }, hours: { number: h } }));
		expect(figures(noisy, db, { y: 'hours' }).categories[0].total).toBe(0.3);
		expect(figures(rows, db, { y: 'hours' }).measure).toBe('Sum of Hours');
		expect(figures(rows, db).measure).toBe('Count');
	});

	it('stacks a multi-select\'s row in each of its series: a count or a sum adds its parts, an average does not', () => {
		// Mutation caught: a stacked count's total taken as its rows (shorter than its parts), an average's total taken as
		// the sum of its parts, a row of two options counted in one series.
		const rows = [row('1', { kind: { options: ['a'] }, tags: { options: ['A', 'B'] }, hours: { number: 2 } }), row('2', { kind: { options: ['a'] }, tags: { options: ['A'] }, hours: { number: 4 } })];
		const db = database([kind, tags, hours]);
		const count = figures(rows, db, { series: 'tags' });
		const cat = count.categories[0];
		expect([cat.cells.get('A')?.value, cat.cells.get('B')?.value, cat.total, cat.rows.length]).toEqual([2, 1, 3, 2]);
		expect(count.multi && count.additive).toBe(true);
		const avg = figures(rows, db, { series: 'tags', y: 'hours', agg: 'avg' }).categories[0];
		expect([avg.cells.get('A')?.value, avg.cells.get('B')?.value, avg.total]).toEqual([3, 2, 3]);
		const said = markOf(count, cat, 'A', String);
		expect(said.lines.map((l) => [l.label, l.value, l.on])).toEqual([
			['A', '2', true],
			['B', '1', false],
			['Total', '3', false]
		]);
		expect(said.name).toBe('Bug · A: A 2, Total 3');
		expect(said.rows.map((r) => r.id)).toEqual(['1', '2']);
		expect(markOf(count, cat, 'B', String).rows.map((r) => r.id)).toEqual(['1']);
	});

	it('folds series past eight into *Other*, adding them up for a count and working them out anew for the largest', () => {
		// Mutation caught: a ninth series drawn in a colour used twice, the largest folded rather than the smallest, *Other*
		// of a maximum taken as the sum of the folded maxima, a row of two folded series counted twice in *Other*'s count or
		// its rows.
		const many = prop('many', 'multi_select', { name: 'Many', options: Array.from({ length: 10 }, (_, i) => ({ id: `t${i}`, name: `T${i}` })) });
		const rows: Row[] = [];
		for (let i = 0; i < 10; i++) for (let k = 0; k <= i; k++) rows.push(row(`r${i}-${k}`, { kind: { options: ['a'] }, many: { options: [`t${i}`] }, hours: { number: i + 1 } }));
		rows.push(row('both', { kind: { options: ['a'] }, many: { options: ['t0', 't1'] }, hours: { number: 1 } }));
		const db = database([kind, many, hours]);
		const count = figures(rows, db, { series: 'many' });
		expect(count.series).toHaveLength(CHART_MAX_SERIES);
		expect(count.series.map((s) => s.label)).toEqual(['T3', 'T4', 'T5', 'T6', 'T7', 'T8', 'T9', 'Other']);
		expect(count.series[7].fill).toBe('var(--t-gray)');
		const other = count.categories[0].cells.get('~other');
		expect(other?.rows.filter((r) => r.id === 'both')).toHaveLength(1);
		expect(other?.value).toBe(7);
		const max = figures(rows, db, { series: 'many', y: 'hours', agg: 'max' });
		expect(max.categories[0].cells.get('~other')?.value).toBe(3);
	});

	it('a donut drops slices of nothing and folds those past eight into *Other*', () => {
		// Mutation caught: a slice of zero or less drawn, *Other* of an average taken as the sum of the folded averages,
		// the slices folded by their order rather than their size.
		const many = prop('many', 'select', { name: 'Many', options: Array.from({ length: 11 }, (_, i) => ({ id: `t${i}`, name: `T${i}` })) });
		const rows = Array.from({ length: 10 }, (_, i) => row(`r${i}`, { many: { options: [`t${i}`] }, hours: { number: 10 - i } }));
		rows.push(row('zero', { many: { options: ['t10'] }, hours: { number: 0 } }));
		const db = database([many, hours]);
		const sum = figures(rows, db, { kind: 'donut', y: 'hours' });
		expect(totals(sum)).toEqual([...Array.from({ length: 7 }, (_, i): [string, number] => [`T${i}`, 10 - i]), ['Other', 6]]);
		const avg = figures(rows, db, { kind: 'donut', y: 'hours', agg: 'avg' });
		expect(avg.categories.at(-1)?.total).toBe(2);
	});

	it('orders the categories by their own order, by figure, by name', () => {
		// Mutation caught: a sort's direction turned, a tie of figures broken by name rather than the property's order, a
		// sort by name comparing ids.
		const rows = [row('1', { kind: { options: ['a'] } }), row('2', { kind: { options: ['b'] } }), row('3', { kind: { options: ['b'] } }), row('4', { kind: { options: ['c'] } })];
		const db = database([kind]);
		const order = (sort: ChartStored['sort']): string[] => figures(rows, db, sort === undefined ? {} : { sort }).categories.map((c) => c.label);
		expect(order(undefined)).toEqual(['Bug', 'Feature', 'Chore']);
		expect(order('value_desc')).toEqual(['Feature', 'Bug', 'Chore']);
		expect(order('value_asc')).toEqual(['Bug', 'Chore', 'Feature']);
		expect(order('name_asc')).toEqual(['Bug', 'Chore', 'Feature']);
		expect(order('name_desc')).toEqual(['Feature', 'Chore', 'Bug']);
	});

	it('paints options their own colours, else the chart\'s, or shades of the colour named', () => {
		// Mutation caught: options with colours painted the chart's palette under *Auto*, an option without one painted a
		// colour of its own, a donut's slices one colour, a monochrome palette ignored.
		const rows = [row('1', { kind: { options: ['a'] } }), row('2', { kind: { options: ['b'] } })];
		const db = database([kind]);
		expect(figures(rows, db).categories.map((c) => c.fill)).toEqual(['var(--t-red)', 'var(--t-gray)']);
		expect(figures(rows, db, { palette: 'chart' }).categories.map((c) => c.fill)).toEqual(['var(--ch-1)', 'var(--ch-1)']);
		expect(figures(rows, db, { palette: 'chart', kind: 'donut' }).categories.map((c) => c.fill)).toEqual(['var(--ch-1)', 'var(--ch-2)']);
		expect(figures(rows, db, { palette: 'blue', kind: 'donut' }).categories.map((c) => c.fill)).toEqual(['color-mix(in srgb, var(--t-blue) 100%, var(--bg))', 'color-mix(in srgb, var(--t-blue) 40%, var(--bg))']);
	});

	it('waits for a related database still being read, its relation or a rollup over it counted by', () => {
		// Mutation caught: a chart over a relation drawn while its rows are read (every row under *No …*), or waiting on a
		// database already read.
		const rel = prop('rel', 'relation', { name: 'Rel', target: 'db2' });
		const roll = prop('roll', 'number', { name: 'Roll', relation: 'rel', computed: true });
		const db = database([kind, rel, roll]);
		const reading: Words = { ...en, related: () => 'reading' };
		expect(chartWaits(chartOf({ x: 'rel' }, db), db, reading)).toBe(true);
		expect(chartWaits(chartOf({ y: 'roll' }, db), db, reading)).toBe(true);
		expect(chartWaits(chartOf({}, db), db, reading)).toBe(false);
		expect(chartWaits(chartOf({ x: 'rel' }, db), db, { ...en, related: () => 'ready' })).toBe(false);
	});

	it('works 10 000 rows of two properties out at once', () => {
		// Mutation caught: a row dropped or counted twice on the way through a large view.
		const rows = Array.from({ length: 10_000 }, (_, i) => row(`big${i}`, { kind: { options: [['a', 'b', 'c'][i % 3]] }, hours: { number: i % 7 } }));
		const f = figures(rows, database([kind, hours]), { y: 'hours' });
		const expected = [0, 1, 2].map((k) => rows.filter((_, i) => i % 3 === k).reduce((a, _, j) => a + ((k + 3 * j) % 7), 0));
		expect(f.categories.map((c) => c.total)).toEqual(expected);
	});
});

describe('the scale', () => {
	it('ticks round steps over negatives, all equal and zero', () => {
		// Mutation caught: the scale not reaching below zero, an empty span drawn on a scale of nothing (a division by
		// zero), floating noise in a tick (0.6000000000000001).
		expect(niceTicks(0, 10)).toEqual([0, 2, 4, 6, 8, 10]);
		expect(niceTicks(-3, 7)).toEqual([-4, -2, 0, 2, 4, 6, 8]);
		expect(niceTicks(5, 5)).toEqual([0, 1, 2, 3, 4, 5]);
		expect(niceTicks(-5, -5)).toEqual([-5, -4, -3, -2, -1, 0]);
		expect(niceTicks(0, 0)).toEqual([0, 0.2, 0.4, 0.6, 0.8, 1]);
	});

	it('spans zero and the figures drawn, a stack\'s positive and negative parts apart', () => {
		// Mutation caught: a negative total left above the axis, a stack's negative part added to its positive one.
		const rows = [row('1', { kind: { options: ['a'] }, tags: { options: ['A'] }, hours: { number: -4 } }), row('2', { kind: { options: ['a'] }, tags: { options: ['B'] }, hours: { number: 6 } })];
		const db = database([kind, tags, hours]);
		expect(valueRange(figures(rows, db, { y: 'hours' }), 'bar')).toEqual([0, 2]);
		expect(valueRange(figures(rows, db, { y: 'hours', series: 'tags' }), 'bar')).toEqual([-4, 6]);
		expect(valueRange(figures(rows, db, { y: 'hours', x: 'tags' }), 'bar')).toEqual([-4, 6]);
	});
});

describe('an axis of money', () => {
	// Mutation: the currency's sign left off a tick, or a large tick not made compact.
	it("writes its ticks with the currency's sign", () => {
		expect(tickLabel(250, 'en', 'usd')).toBe('$250');
		expect(tickLabel(12_500, 'en', 'eur')).toBe('€12.5K');
		expect(tickLabel(250, 'en', 'comma')).toBe('250');
		expect(tickLabel(250, 'en')).toBe('250');
	});
});
