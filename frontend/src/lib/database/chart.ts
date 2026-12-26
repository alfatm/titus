// A view of kind *Chart* (D-066), worked out apart from its drawing: its settings as the view stores them and as they
// read against the database, the figures its rows come to, their colours and the scale they are drawn on. offidia's
// rules (db-view-chart.js) stand: a row holding several options, people or related rows is counted in each; a row
// without a value stands in *No …*, last in the property's order; a row without the number added up counts only in a
// count; a stacked total of a count or a sum is the sum of its parts, of anything else the figure of its rows; more
// than eight series or slices fold their smallest into *Other*, which takes the palette's grey. Nothing here draws.

import * as m from '#lib/paraglide/messages.js';
import { COLOR_NAMES } from '#lib/editor/model/schema';
import { firstWeekday, utcOf } from './calendar';
import { opKind } from './filter';
import { keysOf, monthLabel } from './group';
import type { DateUnit } from './group';
import { collator } from './sort';
import { formatNumber, rowNumberLabel, rowValue } from './values';
import { OPTION_TYPES, STATUS_GROUPS, validId } from './types';
import type { Database, Field, NumberFormat, Row, StatusGroup, Words } from './types';

export type ChartKind = 'bar' | 'hbar' | 'line' | 'donut';
export const CHART_KINDS: readonly ChartKind[] = ['bar', 'hbar', 'line', 'donut'];
export const CHART_UNITS: readonly DateUnit[] = ['day', 'week', 'month', 'year'];
export type ChartAgg = 'sum' | 'avg' | 'min' | 'max';
export const CHART_AGGS: readonly ChartAgg[] = ['sum', 'avg', 'min', 'max'];
/** The order of the categories: the property's own (`natural`), by figure, by name. */
export type ChartSort = 'natural' | 'value_desc' | 'value_asc' | 'name_asc' | 'name_desc';
export const CHART_SORTS: readonly ChartSort[] = ['natural', 'value_desc', 'value_asc', 'name_asc', 'name_desc'];
export type ChartHeight = 'small' | 'medium' | 'large';
export const CHART_HEIGHTS: readonly ChartHeight[] = ['small', 'medium', 'large'];
/** The palette that takes the options' own colours when they have any, else the chart's (the default). */
export const AUTO_PALETTE = 'auto';
/** The chart's own eight colours, in their order (`--ch-1` to `--ch-8`). */
export const CHART_PALETTE = 'chart';
/** The most series or slices drawn apart: past them the smallest fold into *Other*. */
export const CHART_MAX_SERIES = 8;

/** A chart's settings as its view stores them (the view's `chart`): each key its own write, absent for its default. */
export interface ChartStored {
	kind?: Exclude<ChartKind, 'bar'>;
	x?: string;
	unit?: Exclude<DateUnit, 'month'>;
	byGroup?: true;
	y?: string;
	agg?: Exclude<ChartAgg, 'sum'>;
	series?: string;
	sort?: Exclude<ChartSort, 'natural'>;
	omitEmpty?: true;
	noLegend?: true;
	noValues?: true;
	noGrid?: true;
	palette?: string;
	height?: Exclude<ChartHeight, 'medium'>;
}

export type ChartKey = keyof ChartStored;

const FLAG_KEYS: readonly ChartKey[] = ['byGroup', 'omitEmpty', 'noLegend', 'noValues', 'noGrid'];
const PROPERTY_KEYS: readonly ChartKey[] = ['x', 'y', 'series'];
const WORD_KEYS: Readonly<Partial<Record<ChartKey, readonly string[]>>> = {
	kind: ['hbar', 'line', 'donut'],
	unit: ['day', 'week', 'year'],
	agg: ['avg', 'min', 'max'],
	sort: ['value_desc', 'value_asc', 'name_asc', 'name_desc'],
	height: ['small', 'large']
};
export const CHART_KEYS: readonly ChartKey[] = ['kind', 'x', 'unit', 'byGroup', 'y', 'agg', 'series', 'sort', 'omitEmpty', 'noLegend', 'noValues', 'noGrid', 'palette', 'height'];

/** Whether `value` may stand under `key`: a flag only as `true`, a property as an id, a word one of the key's but its
 * default, the palette `chart` or an option colour. A default is never stored: its key is deleted. */
export function chartValueFits(key: ChartKey, value: unknown): boolean {
	if (FLAG_KEYS.includes(key)) return value === true;
	if (PROPERTY_KEYS.includes(key)) return validId(value);
	if (key === 'palette') return value === CHART_PALETTE || (typeof value === 'string' && COLOR_NAMES.includes(value));
	return typeof value === 'string' && (WORD_KEYS[key] ?? []).includes(value);
}

/** A stored chart (plain JSON) read: each key that fits kept, anything else absent. */
export function readChart(raw: unknown): ChartStored {
	const out: Record<string, unknown> = {};
	if (raw === null || typeof raw !== 'object') return out;
	for (const key of CHART_KEYS) {
		const value = (raw as Record<string, unknown>)[key];
		if (chartValueFits(key, value)) out[key] = value;
	}
	return out as ChartStored;
}

/** A chart's settings as they read against the database: each property standing and of a type that fits, else the
 * default. */
export interface Chart {
	kind: ChartKind;
	/** What the categories (a donut's slices) are counted by; undefined when the database has no property. */
	x: Field | undefined;
	unit: DateUnit;
	/** A status counted by its group (to do, in progress, done) rather than by its option. */
	byGroup: boolean;
	/** The number worked out; undefined: the rows are counted. */
	y: Field | undefined;
	agg: ChartAgg;
	/** What each category is split by; never the categories' own property, never in a donut. */
	series: Field | undefined;
	sort: ChartSort;
	omitEmpty: boolean;
	legend: boolean;
	values: boolean;
	grid: boolean;
	/** `auto`, `chart` or an option colour drawn in shades. */
	palette: string;
	height: ChartHeight;
}

/** Whether `field` may be worked out as a chart's number: a number, a formula's or a rollup's among them, never a row's
 * number, whose sum means nothing (D-058). */
export function yFits(field: Field): boolean {
	return field.type !== 'row_number' && opKind(field.type) === 'number';
}

/** `stored` read against `database` (as its readers see it: each formula and rollup under its result's type). */
export function chartOf(stored: ChartStored | undefined, database: Database): Chart {
	const s = stored ?? {};
	// a button holds nothing to count by (D-071)
	const props = database.properties.filter((p) => p.type !== 'button');
	const named = (id: string | undefined): Field | undefined => (id === undefined ? undefined : props.find((p) => p.id === id));
	const x = named(s.x) ?? props.find((p) => p.type === 'status') ?? props.find((p) => OPTION_TYPES.has(p.type)) ?? props[0];
	const kind = s.kind ?? 'bar';
	const y = named(s.y);
	const series = kind === 'donut' ? undefined : named(s.series);
	return {
		kind,
		x,
		unit: s.unit ?? 'month',
		byGroup: s.byGroup === true,
		y: y !== undefined && yFits(y) ? y : undefined,
		agg: s.agg ?? 'sum',
		series: series === undefined || series.id === x?.id ? undefined : series,
		sort: s.sort ?? 'natural',
		omitEmpty: s.omitEmpty === true,
		legend: s.noLegend !== true,
		values: s.noValues !== true,
		grid: s.noGrid !== true,
		palette: s.palette ?? AUTO_PALETTE,
		height: s.height ?? 'medium'
	};
}

/** Whether the chart waits for a related database still being read: a relation it counts by or works out, or a rollup
 * over one. Until then it says so, as a rollup does (D-061), never a chart of *No …*. */
export function chartWaits(chart: Chart, database: Database, words: Words): boolean {
	const waits = (field: Field | undefined): boolean => {
		if (field === undefined || words.related === undefined) return false;
		const relation = field.type === 'relation' ? field : database.properties.find((p) => p.id === field.relation && p.type === 'relation');
		return relation !== undefined && words.related(relation) === 'reading';
	};
	return waits(chart.x) || waits(chart.series) || waits(chart.y);
}

// ---- The figures -----------------------------------------------------------------------------------------------------

/** One place rows are counted in: a category along the axis (a slice), or a series. */
export interface Slot {
	key: string;
	label: string;
	/** An option's colour, or a status group's: what the palette `auto` paints it with. */
	color?: string;
	/** The rows without a value. */
	none?: true;
	/** The smallest series or slices folded together. */
	other?: true;
	/** Its colour as CSS: a token, an option colour, a shade of one. */
	fill: string;
}

/** The rows of one category in one series and what they come to. */
export interface Cell {
	value: number | null;
	rows: Row[];
}

export interface Category extends Slot {
	/** Its rows, each once. */
	rows: Row[];
	/** What its rows come to: the sum of its cells for a count or a sum split in series; null when no row holds the
	 * number. */
	total: number | null;
	/** By series key. */
	cells: Map<string, Cell>;
}

/** A series: its figures stand in the categories' cells. */
export type Series = Slot;

export interface Figures {
	categories: Category[];
	/** One, named after what is worked out, when the chart is split by nothing. */
	series: Series[];
	/** Split by a second property. */
	multi: boolean;
	/** The parts of a category add up to it: a count or a sum. */
	additive: boolean;
	count: boolean;
	/** What is worked out, in words: *Count*, *Sum of Hours*. */
	measure: string;
}

const AGG_WORDS: Readonly<Record<ChartAgg, () => string>> = {
	sum: m.db_chart_agg_sum,
	avg: m.db_chart_agg_avg,
	min: m.db_chart_agg_min,
	max: m.db_chart_agg_max
};
const GROUP_WORDS: Readonly<Record<StatusGroup, () => string>> = { todo: m.db_status_todo, doing: m.db_status_doing, done: m.db_status_done };
/** offidia's colours of a status's groups. */
const GROUP_COLORS: Readonly<Record<StatusGroup, string | undefined>> = { todo: undefined, doing: 'blue', done: 'green' };

/** The words of `agg`. */
export function aggLabel(agg: ChartAgg): string {
	return AGG_WORDS[agg]();
}

/** A slot as counted, before it is painted: `ord` orders it in its property's own order (a number, a text compared
 * as is, or by its name when absent). */
interface Counted {
	key: string;
	label: string;
	color?: string;
	none?: true;
	other?: true;
	ord?: number | string;
	seq: number;
}

/** A day key's words by `unit`: the day, *Week of* its first day, the month, the year. */
function dayLabel(key: string, unit: DateUnit, locale: string): string {
	if (unit === 'year') return key;
	if (unit === 'month') return monthLabel(key, locale);
	const day = new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' }).format(utcOf(key));
	return unit === 'week' ? m.db_chart_week({ date: day }) : day;
}

/** The slot `key` of `field` names; null when it names nothing that stands (an option deleted, a related row in the
 * trash or not read yet). */
function slotOf(field: Field, key: string, unit: DateUnit, words: Words): Omit<Counted, 'seq'> | null {
	if (field.options.length > 0 || (field.type !== 'title' && OPTION_TYPES.has(field.type))) {
		const at = field.options.findIndex((o) => o.id === key);
		if (at < 0) return null;
		const option = field.options[at];
		return { key, label: option.name === '' ? ' ' : option.name, color: option.color, ord: at };
	}
	if (field.type === 'person' || field.type === 'created_by' || field.type === 'edited_by') return { key, label: words.member(key) };
	if (field.type === 'relation') {
		const related = words.row(field.target ?? '', key);
		return related === null || related === undefined ? null : { key, label: related.title === '' ? words.untitled : related.title };
	}
	if (field.type === 'checkbox') return key === '1' ? { key, label: m.db_checked(), ord: 0 } : { key, label: m.db_unchecked(), ord: 1 };
	const kind = opKind(field.type);
	if (kind === 'date') return { key, label: dayLabel(key, unit, words.locale), ord: key };
	if (kind === 'number') {
		const n = Number(key);
		return { key, label: field.type === 'row_number' ? rowNumberLabel(field, n) : formatNumber(n, field.format, words.locale), ord: n };
	}
	return { key, label: key };
}

const NONE = '';
const OTHER = '~other';
const ONE = '~one';

/** What `values` (of `n` rows) come to by `agg`; a count is the rows'. Null when no value is there to work out. */
function aggregate(values: readonly number[], n: number, agg: ChartAgg, count: boolean): number | null {
	if (count) return n;
	if (values.length === 0) return null;
	let out = agg === 'sum' || agg === 'avg' ? 0 : values[0];
	for (const v of values) {
		if (agg === 'min') out = Math.min(out, v);
		else if (agg === 'max') out = Math.max(out, v);
		else out += v;
	}
	return Number((agg === 'avg' ? out / values.length : out).toPrecision(12));
}

interface CellAcc {
	values: number[];
	rows: Row[];
}

interface CategoryAcc extends Counted {
	values: number[];
	rows: Row[];
	cells: Map<string, CellAcc>;
}

interface SeriesAcc extends Counted {
	values: number[];
	n: number;
}

/** A category worked out, before it is painted. */
interface CategoryOut extends Counted {
	values: number[];
	rows: Row[];
	cells: Map<string, Cell>;
	total: number | null;
}

/**
 * What `rows` come to by `chart`: the categories in their order with what each comes to, in each series too, and
 * painted. `nameOf` names a property in words (the type's word when it has no name).
 */
export function chartFigures(rows: readonly Row[], chart: Chart, words: Words, nameOf: (field: Field) => string): Figures {
	const { x, y, series } = chart;
	const count = y === undefined;
	const additive = count || chart.agg === 'sum';
	const measure = y === undefined ? m.db_chart_count() : m.db_chart_measure({ agg: aggLabel(chart.agg), prop: nameOf(y) });
	if (x === undefined) return { categories: [], series: [], multi: false, additive, count, measure };
	const first = firstWeekday(words.locale);
	const names = collator(words.locale);
	let seq = 0;
	// each key of each property is worded once, not once a row
	const known = new Map<string, Map<string, Omit<Counted, 'seq'> | null>>();
	const slotsOf = (field: Field, row: Row): Array<Omit<Counted, 'seq'>> => {
		if (chart.byGroup && field.type === 'status') {
			const v = rowValue(field, row);
			const option = v !== undefined && 'options' in v ? field.options.find((o) => o.id === v.options[0]) : undefined;
			if (option === undefined) return [];
			const group = option.group ?? 'todo';
			return [{ key: `g:${group}`, label: GROUP_WORDS[group](), color: GROUP_COLORS[group], ord: STATUS_GROUPS.indexOf(group) }];
		}
		let byKey = known.get(field.id);
		if (byKey === undefined) {
			byKey = new Map();
			known.set(field.id, byKey);
		}
		const out: Array<Omit<Counted, 'seq'>> = [];
		for (const key of new Set(keysOf(field, row, chart.unit, first))) {
			let slot = byKey.get(key);
			if (slot === undefined) {
				slot = slotOf(field, key, chart.unit, words);
				byKey.set(key, slot);
			}
			if (slot !== null) out.push(slot);
		}
		return out;
	};
	const noneOf = (field: Field): Omit<Counted, 'seq'> => ({ key: NONE, label: m.db_chart_none({ prop: nameOf(field) }), none: true });
	const one: Omit<Counted, 'seq'> = { key: ONE, label: measure, ord: 0 };

	const cats = new Map<string, CategoryAcc>();
	const sers = new Map<string, SeriesAcc>();
	for (const row of rows) {
		let n = 1;
		if (y !== undefined) {
			const v = rowValue(y, row);
			if (v === undefined || !('number' in v)) continue;
			n = v.number;
		}
		let xs = slotsOf(x, row);
		if (xs.length === 0) {
			if (chart.omitEmpty) continue;
			xs = [noneOf(x)];
		}
		let ss = series === undefined ? [one] : slotsOf(series, row);
		if (ss.length === 0 && series !== undefined) ss = [noneOf(series)];
		for (const at of xs) {
			let cat = cats.get(at.key);
			if (cat === undefined) {
				cat = { ...at, seq: seq++, values: [], rows: [], cells: new Map() };
				cats.set(at.key, cat);
			}
			cat.rows.push(row);
			cat.values.push(n);
			for (const s of ss) {
				let sr = sers.get(s.key);
				if (sr === undefined) {
					sr = { ...s, seq: seq++, values: [], n: 0 };
					sers.set(s.key, sr);
				}
				sr.values.push(n);
				sr.n++;
				let cell = cat.cells.get(s.key);
				if (cell === undefined) {
					cell = { values: [], rows: [] };
					cat.cells.set(s.key, cell);
				}
				cell.rows.push(row);
				cell.values.push(n);
			}
		}
	}

	const natural = (a: Counted, b: Counted): number => {
		const none = (a.none === true ? 1 : 0) - (b.none === true ? 1 : 0);
		if (none !== 0) return none;
		if (typeof a.ord === 'number' && typeof b.ord === 'number' && a.ord !== b.ord) return a.ord - b.ord;
		if (typeof a.ord === 'string' && typeof b.ord === 'string' && a.ord !== b.ord) return a.ord < b.ord ? -1 : 1;
		if (a.ord === undefined && b.ord === undefined) {
			const byName = names.compare(a.label, b.label);
			if (byName !== 0) return byName;
		}
		return a.seq - b.seq;
	};

	let serList: Counted[] = [...sers.values()].sort(natural);
	// past eight series the smallest by what they come to fold into *Other*, every category's cells of them with them
	if (serList.length > CHART_MAX_SERIES) {
		const totals = new Map([...sers.values()].map((s) => [s.key, Math.abs(aggregate(s.values, s.n, chart.agg, count) ?? 0)]));
		const keep = new Set(
			[...serList]
				.sort((a, b) => (totals.get(b.key) ?? 0) - (totals.get(a.key) ?? 0))
				.slice(0, CHART_MAX_SERIES - 1)
				.map((s) => s.key)
		);
		const folded = serList.filter((s) => !keep.has(s.key));
		serList = [...serList.filter((s) => keep.has(s.key)), { key: OTHER, label: m.db_chart_other(), other: true as const, seq: seq++ }];
		for (const cat of cats.values()) {
			const merged: CellAcc = { values: [], rows: [] };
			const inMerged = new Set<string>();
			for (const s of folded) {
				const cell = cat.cells.get(s.key);
				if (cell === undefined) continue;
				cat.cells.delete(s.key);
				merged.values.push(...cell.values);
				for (const r of cell.rows) {
					if (inMerged.has(r.id)) continue;
					inMerged.add(r.id);
					merged.rows.push(r);
				}
			}
			if (merged.rows.length > 0) cat.cells.set(OTHER, merged);
		}
	}

	const multi = series !== undefined;
	let catList: CategoryOut[] = [...cats.values()].map((cat) => {
		const cells = new Map<string, Cell>();
		for (const [key, cell] of cat.cells) cells.set(key, { value: aggregate(cell.values, cell.rows.length, chart.agg, count), rows: cell.rows });
		const total = multi && additive ? [...cells.values()].reduce((a, c) => a + (c.value ?? 0), 0) : aggregate(cat.values, cat.rows.length, chart.agg, count);
		return { ...cat, cells, total: total === null ? null : Number(total.toPrecision(12)) };
	});
	const byName = (a: Counted, b: Counted): number => names.compare(a.label, b.label) || natural(a, b);
	const orders: Record<ChartSort, (a: CategoryOut, b: CategoryOut) => number> = {
		natural,
		value_desc: (a, b) => (b.total ?? 0) - (a.total ?? 0) || natural(a, b),
		value_asc: (a, b) => (a.total ?? 0) - (b.total ?? 0) || natural(a, b),
		name_asc: byName,
		name_desc: (a, b) => byName(b, a)
	};
	catList.sort(orders[chart.sort]);
	// a donut's slices: none of nothing or less; past eight the smallest fold into *Other*
	if (chart.kind === 'donut') {
		catList = catList.filter((cat) => (cat.total ?? 0) > 0);
		if (catList.length > CHART_MAX_SERIES) {
			const keep = new Set([...catList].sort((a, b) => (b.total ?? 0) - (a.total ?? 0)).slice(0, CHART_MAX_SERIES - 1));
			const rest = catList.filter((cat) => !keep.has(cat));
			const restRows = [...new Map(rest.flatMap((cat) => cat.rows).map((r) => [r.id, r])).values()];
			const restValues = rest.flatMap((cat) => cat.values);
			const total = additive ? rest.reduce((a, cat) => a + (cat.total ?? 0), 0) : aggregate(restValues, restRows.length, chart.agg, count);
			const other = { key: OTHER, label: m.db_chart_other(), other: true as const, seq: seq++, rows: restRows, values: restValues, cells: new Map<string, Cell>(), total };
			catList = [...catList.filter((cat) => keep.has(cat)), other];
		}
	}

	const painted = paint(
		catList.map((c) => ({ ...c, fill: '' })),
		serList.map((s) => ({ ...s, fill: '' })),
		chart,
		multi
	);
	return {
		categories: painted.categories.map(({ key, label, color, none, other, fill, rows: catRows, total, cells }) => strip({ key, label, color, none, other, fill, rows: catRows, total, cells })),
		series: painted.series.map(({ key, label, color, none, other, fill }) => strip({ key, label, color, none, other, fill })),
		multi,
		additive,
		count,
		measure
	};
}

/** `o` with its undefined keys left out. */
function strip<T extends object>(o: T): T {
	for (const k of Object.keys(o) as Array<keyof T>) if (o[k] === undefined) delete o[k];
	return o;
}

/** Whether `color` is an option colour that paints (the default does not). */
const painting = (color: string | undefined): color is string => color !== undefined && color !== 'default' && COLOR_NAMES.includes(color);

/**
 * The colours of the categories and the series, offidia's: split in series, each series a colour and the categories
 * none of their own; else one colour for every bar, or a colour a category when they are a donut's slices or options
 * with colours of their own and the palette is `auto`. A colour is the chart's own (`--ch-1` to `--ch-8`, in order),
 * an option's (an option without one grey), or shades of one colour when the palette names it; *Other* is grey.
 */
function paint<C extends { color?: string; other?: true; fill: string }, S extends { color?: string; other?: true; fill: string }>(
	categories: C[],
	series: S[],
	chart: Chart,
	multi: boolean
): { categories: C[]; series: S[] } {
	const mono = COLOR_NAMES.includes(chart.palette) ? chart.palette : undefined;
	const optionColored = (items: ReadonlyArray<{ color?: string }>): boolean => chart.palette === AUTO_PALETTE && items.some((it) => painting(it.color));
	const each = <T extends { color?: string; other?: true; fill: string }>(items: T[]): T[] => {
		const byOption = optionColored(items);
		return items.map((it, i) => {
			let fill: string;
			if (it.other === true) fill = 'var(--t-gray)';
			else if (mono !== undefined) fill = items.length <= 1 ? `var(--t-${mono})` : `color-mix(in srgb, var(--t-${mono}) ${Math.round(100 - i * (60 / (items.length - 1)))}%, var(--bg))`;
			else if (byOption) fill = painting(it.color) ? `var(--t-${it.color})` : 'var(--t-gray)';
			else fill = `var(--ch-${(i % CHART_MAX_SERIES) + 1})`;
			return { ...it, fill };
		});
	};
	if (multi) return { categories: categories.map((c) => ({ ...c, fill: '' })), series: each(series) };
	const single = mono !== undefined ? `var(--t-${mono})` : 'var(--ch-1)';
	const ser = series.map((s) => ({ ...s, fill: single }));
	if (chart.kind === 'donut' || (mono === undefined && optionColored(categories))) return { categories: each(categories), series: ser };
	return { categories: categories.map((c) => ({ ...c, fill: single })), series: ser };
}

// ---- The scale -------------------------------------------------------------------------------------------------------

/** The lowest and highest figure the chart draws, zero always among them: a category's total, each cell apart for
 * lines and for bars split in series of what does not add up, a stacked bar's positive and negative parts apart. */
export function valueRange(figures: Figures, kind: ChartKind): [number, number] {
	let lo = 0;
	let hi = 0;
	const stacked = figures.multi && kind !== 'line';
	for (const cat of figures.categories) {
		if (stacked) {
			let up = 0;
			let down = 0;
			for (const cell of cat.cells.values()) {
				const v = cell.value ?? 0;
				if (v >= 0) up += v;
				else down += v;
			}
			hi = Math.max(hi, up);
			lo = Math.min(lo, down);
		} else if (figures.multi) {
			for (const cell of cat.cells.values()) {
				hi = Math.max(hi, cell.value ?? 0);
				lo = Math.min(lo, cell.value ?? 0);
			}
		} else {
			hi = Math.max(hi, cat.total ?? 0);
			lo = Math.min(lo, cat.total ?? 0);
		}
	}
	return [lo, hi];
}

/** About `n` round ticks from below `min` to above `max` (steps of 1, 2 or 5 of a power of ten), offidia's: an empty
 * span opens to zero (or to 1 when both are zero). */
export function niceTicks(min: number, max: number, n = 5): number[] {
	let lo = Number.isFinite(min) ? min : 0;
	let hi = Number.isFinite(max) ? max : 0;
	if (lo === hi) {
		if (hi === 0) hi = 1;
		else if (hi > 0) lo = 0;
		else hi = 0;
	}
	const raw = (hi - lo) / n;
	const mag = 10 ** Math.floor(Math.log10(raw));
	const f = raw / mag;
	const step = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * mag;
	const from = Math.floor(lo / step) * step;
	const to = Math.ceil(hi / step) * step;
	const out: number[] = [];
	for (let v = from; v <= to + step / 2; v += step) out.push(Number((Math.round(v / step) * step).toPrecision(12)));
	return out;
}

/** A tick's words: grouped, two decimals at most, from ten thousand compact (`12K`); an amount of money with its
 * currency's sign, as `format` names it. */
export function tickLabel(v: number, locale: string, format?: NumberFormat): string {
	const money = format === undefined || format === 'comma' || format === 'percent' ? {} : { style: 'currency', currency: format.toUpperCase(), currencyDisplay: 'narrowSymbol', minimumFractionDigits: 0 } as const;
	return Math.abs(v) >= 10_000
		? v.toLocaleString(locale, { ...money, notation: 'compact', maximumFractionDigits: 1 })
		: v.toLocaleString(locale, { ...money, maximumFractionDigits: 2 });
}

/** A figure's words: a count grouped, any other number in its property's format, two decimals at most. Empty for
 * none. */
export function figureLabel(value: number | null, chart: Chart, locale: string): string {
	if (value === null) return '';
	if (chart.y === undefined) return value.toLocaleString(locale);
	return formatNumber(Math.round(value * 100) / 100, chart.y.format, locale);
}

// ---- A mark ----------------------------------------------------------------------------------------------------------

/** What a mark says: its category, a line a series (`on` the mark's own), the total of a stack, and its rows. */
export interface MarkInfo {
	title: string;
	lines: Array<{ fill: string; label: string; value: string; on: boolean }>;
	/** The rows the mark stands for: its cell's, else its category's. */
	rows: Row[];
	/** The title of its rows' list: the category, and the series of a cell. */
	listTitle: string;
	/** Its name for a screen reader. */
	name: string;
}

/** What the mark of `category` says, of its cell in series `seriesKey` when split in series (null: the whole
 * category), each figure in words by `label`; a donut's slice says its share too. */
export function markOf(figures: Figures, category: Category, seriesKey: string | null, label: (v: number | null) => string, share?: number): MarkInfo {
	const lines: MarkInfo['lines'] = figures.multi
		? figures.series.filter((s) => category.cells.has(s.key)).map((s) => ({ fill: s.fill, label: s.label, value: label(category.cells.get(s.key)?.value ?? null), on: s.key === seriesKey }))
		: [{ fill: category.fill, label: figures.measure, value: share === undefined ? label(category.total) : `${label(category.total)} (${share}%)`, on: true }];
	if (figures.multi && figures.additive && lines.length > 1) lines.push({ fill: 'transparent', label: m.db_chart_total(), value: label(category.total), on: false });
	const cell = figures.multi && seriesKey !== null ? category.cells.get(seriesKey) : undefined;
	const series = cell === undefined ? undefined : figures.series.find((s) => s.key === seriesKey);
	const said = lines.filter((l) => l.on || l.label === m.db_chart_total() || lines.length === 1);
	return {
		title: category.label,
		lines,
		rows: cell?.rows ?? category.rows,
		listTitle: series === undefined ? category.label : `${category.label} · ${series.label}`,
		name: `${series === undefined ? category.label : `${category.label} · ${series.label}`}: ${said.map((l) => `${l.label} ${l.value}`).join(', ')}`
	};
}
