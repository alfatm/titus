// Grouping (D-053, D-072), offidia's rules (db-group.js): what a group is by and the one reading of a row's groups,
// which every layout draws and none works out on its own. A select and a status by option (every option a group, in
// the options' order, empty ones too), a status by its group too; a checkbox ticked then not; a date or a moment by day,
// week, month, year or how far it stands from today; a number by value or by a range; a text, a link, an e-mail or a
// phone by value or by its first letter; people by member; a relation by each related row. A formula and a rollup group
// by their result's type. The group of rows without a value comes first; a row holding several options, people or
// related rows stands in each of theirs. What a row moved into a group, or made there, comes to hold is
// `group-move.ts`'s, read from the same keys.

import * as m from '#lib/paraglide/messages.js';
import { addDays, daysBetween, firstWeekday, todayOf, utcOf, weekdayOf } from './calendar';
import { opKind } from './filter';
import { collator } from './sort';
import { formatNumber, momentDay, momentOf, rowValue } from './values';
import { STATUS_GROUPS, fieldOf } from './types';
import type { Database, Field, Option, PropertyType, RelatedShow, Row, StatusGroup, View, Words } from './types';

/** The types a view may be grouped by: every one but the title, files and a row's number (D-072). */
export const GROUPED_TYPES: ReadonlySet<PropertyType> = new Set([
	'text',
	'number',
	'checkbox',
	'select',
	'multi_select',
	'status',
	'date',
	'person',
	'url',
	'email',
	'phone',
	'created_at',
	'created_by',
	'edited_at',
	'edited_by',
	'relation'
]);

/** What a day is counted under: itself, the week holding it, its month, its year. */
export type DateUnit = 'day' | 'week' | 'month' | 'year';

/** What a level's groups are by beyond the default: a date's unit (month being the default) or how far from today
 * (`relative`), a text's first letter, a status's group. */
export type GroupBy = 'relative' | 'day' | 'week' | 'year' | 'alpha' | 'group';
export const GROUP_BYS: readonly GroupBy[] = ['relative', 'day', 'week', 'year', 'alpha', 'group'];
/** The units a date is grouped by, as the settings offer them; month stored as none. */
export const DATE_BYS: readonly (GroupBy | 'month')[] = ['relative', 'day', 'week', 'month', 'year'];

/** The size of a number's ranges; absent: by value. */
export type GroupStep = 1 | 10 | 100 | 1000 | 10000;
export const GROUP_STEPS: readonly GroupStep[] = [1, 10, 100, 1000, 10000];

/** The groups' order beyond the default. */
export type GroupSort = 'asc' | 'desc';
export const GROUP_SORTS: readonly GroupSort[] = ['asc', 'desc'];

/** A level's settings as the view stores them (D-072), each its own key, absent for its default; read against the
 * property by `levelOf`. */
export interface GroupSettings {
	by?: GroupBy;
	step?: GroupStep;
	sort?: GroupSort;
	/** The keys of the groups hidden one by one. */
	hidden?: readonly string[];
}

/** Which level's settings: the groups', or the groups' within them. */
export type LevelKey = 'group' | 'subgroup';

/** The keys a level's settings are stored under on its view, each its own (D-072): `<level>By`, `<level>Step`,
 * `<level>Sort`, and a hidden group as `<level>Hide:<its key>` holding `true`. */
export function settingKeys(level: LevelKey): { by: string; step: string; sort: string; hide: string } {
	return { by: `${level}By`, step: `${level}Step`, sort: `${level}Sort`, hide: `${level}Hide:` };
}

/** A level's settings read from a view's stored `entries`: each that is one of its words kept, anything else the
 * default; undefined when none is stored. */
export function readGrouping(entries: Iterable<[string, unknown]>, level: LevelKey): GroupSettings | undefined {
	const keys = settingKeys(level);
	const out: { by?: GroupBy; step?: GroupStep; sort?: GroupSort; hidden?: string[] } = {};
	const hidden: string[] = [];
	for (const [key, value] of entries) {
		if (key === keys.by) out.by = GROUP_BYS.find((by) => by === value);
		else if (key === keys.step) out.step = GROUP_STEPS.find((step) => step === value);
		else if (key === keys.sort) out.sort = GROUP_SORTS.find((sort) => sort === value);
		else if (key.startsWith(keys.hide) && value === true) hidden.push(key.slice(keys.hide.length));
	}
	if (hidden.length > 0) out.hidden = hidden.sort();
	for (const key of ['by', 'step', 'sort'] as const) if (out[key] === undefined) delete out[key];
	return Object.keys(out).length === 0 ? undefined : out;
}

/** One level of grouping as it reads against the database: the property, the settings that fit its type (anything
 * else the default), and the reader's today and first day of the week. */
export interface Level {
	field: Field;
	by?: GroupBy;
	step?: GroupStep;
	sort?: GroupSort;
	hidden: ReadonlySet<string>;
	/** `YYYY-MM-DD`: what *Relative* counts from. */
	today: string;
	first: 0 | 1;
}

/** What a group stands for: no value, an option (a status's group as an option of its own, keyed `g:<group>`), or
 * any other value, its name in the group's label. */
export type GroupOf = { kind: 'none' } | { kind: 'option'; option: Option } | { kind: 'value' };

/** A group: its key (`''` for no value; an option's, a member's or a related row's id; `1`/`0`; a day, a week's first
 * day, a month, a year or a word of `RELATIVE`; a number, a range's start; a text or its first letter), what it stands
 * for, its name in words (empty for no value: the layout names it after the property), its rows in the order given. */
export interface Group {
	key: string;
	of: GroupOf;
	label: string;
	rows: Row[];
	/** Its key at each level: its own alone, or, within a group of the first level, that group's then its own. */
	path: readonly string[];
	/** Grouped in two levels: the groups of its rows by the second (D-072), each keyed by `subKey`. */
	subgroups?: Group[];
	/** A group of the second level: the group of the first it stands within. */
	within?: Group;
}

/** The key of the group `sub` of the second level within group `top` of the first: one key a pair, for folding, the
 * lines and the drops. */
export function subKey(top: string, sub: string): string {
	return `${top}${SUB_MARK}${sub}`;
}

/** What parts a key of the second level (`subKey`): no key of a group holds it. */
export const SUB_MARK = '\u001f';

/** The key a board's lane of group `sub` of the second level is folded by: apart from any group's key. */
export function laneKey(sub: string): string {
	return `${SUB_MARK}${SUB_MARK}${sub}`;
}

/** The groups that hold rows themselves, in order: each group's own groups when grouped in two levels, else the
 * groups. */
export function leavesOf(groups: readonly Group[]): Group[] {
	return groups.flatMap((g) => g.subgroups ?? [g]);
}

/** The words of a status's groups, and offidia's colours of them. */
export const STATUS_WORDS: Readonly<Record<StatusGroup, () => string>> = { todo: m.db_status_todo, doing: m.db_status_doing, done: m.db_status_done };
export const STATUS_COLORS: Readonly<Record<StatusGroup, string | undefined>> = { todo: undefined, doing: 'blue', done: 'green' };

/** offidia's groups of *Relative*: the days from today a group is ordered by, and the day a row moved into it takes. */
export const RELATIVE: Readonly<Record<string, readonly [order: number, moveTo: number]>> = {
	last30: [-30, -30],
	last7: [-7, -7],
	yesterday: [-1, -1],
	today: [0, 0],
	tomorrow: [1, 1],
	next7: [2, 7],
	next30: [8, 30]
};
const RELATIVE_WORDS: Readonly<Record<string, () => string>> = {
	last30: m.db_group_last30,
	last7: m.db_group_last7,
	yesterday: m.db_rel_yesterday,
	today: m.db_rel_today,
	tomorrow: m.db_rel_tomorrow,
	next7: m.db_group_next7,
	next30: m.db_group_next30
};

/** The key of `day` (`YYYY-MM-DD`) by `unit`: the day, the first day of its week (`first`: Sunday 0, Monday 1),
 * `YYYY-MM`, `YYYY`. A week is counted on the calendar, so one across a year's turn keeps its first day's year. */
export function dayKey(day: string, unit: DateUnit, first: 0 | 1): string {
	if (unit === 'year') return day.slice(0, 4);
	if (unit === 'month') return day.slice(0, 7);
	return unit === 'week' ? addDays(day, -weekdayOf(day, first)) : day;
}

/** The group of *Relative* `day` stands in, seen from `today`: a word of `RELATIVE`, else its month (`YYYY-MM`). */
export function relativeKey(day: string, today: string): string {
	const n = daysBetween(today, day);
	if (n === 0) return 'today';
	if (n === 1) return 'tomorrow';
	if (n === -1) return 'yesterday';
	if (n > 1 && n <= 7) return 'next7';
	if (n < -1 && n >= -7) return 'last7';
	if (n > 7 && n <= 30) return 'next30';
	if (n < -7 && n >= -30) return 'last30';
	return day.slice(0, 7);
}

/**
 * The keys `row` stands under by `field`, any type: each option, member, related row and file (by its name) apart; a
 * date or a moment by `unit`; a checkbox `1` ticked and `0` not; a number as written in JavaScript; a text whole. Empty
 * for no value. What a group and a chart read of a row, one reading of each kind of value.
 */
export function keysOf(field: Field, row: Row, unit: DateUnit, first: 0 | 1): string[] {
	const day = dayOf(field, row);
	if (day !== null) return day === undefined ? [] : [dayKey(day, unit, first)];
	const v = rowValue(field, row);
	if (field.type === 'checkbox') return [v === undefined ? '0' : '1'];
	if (v === undefined) return [];
	if ('options' in v) return v.options;
	if ('people' in v) return v.people;
	if ('rows' in v) return v.rows;
	if ('files' in v) return v.files.map((f) => f.name);
	if ('number' in v) return [String(v.number)];
	if ('text' in v) return [v.text];
	return ['1'];
}

/** The day `field` holds for `row` (a moment's in the reader's time zone, a range's start); undefined for none; null
 * when `field` holds no day at all. */
function dayOf(field: Field, row: Row): string | undefined | null {
	const moment = momentOf(field, row);
	if (moment !== undefined) return momentDay(moment);
	const v = rowValue(field, row);
	if (v !== undefined && 'date' in v) return v.date.slice(0, 10);
	return opKind(field.type) === 'date' ? undefined : null;
}

/** A month (`YYYY-MM`) as `locale` names it: `December 2026`, `декабрь 2026 г.`. */
export function monthLabel(month: string, locale: string): string {
	const [y, mo] = month.split('-').map(Number);
	return new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(y, mo - 1, 1)));
}

/** A day key's words by `unit`: the day, *Week of* its first day, the month, the year. */
export function dayLabel(key: string, unit: DateUnit, locale: string): string {
	if (unit === 'year') return key;
	if (unit === 'month') return monthLabel(key, locale);
	const day = new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' }).format(utcOf(key));
	return unit === 'week' ? m.db_chart_week({ date: day }) : day;
}

/** The family a level's settings are read by: a date, a number, a text, a status; anything else takes none. */
export function familyOf(field: Field): 'date' | 'number' | 'text' | 'status' | null {
	if (field.type === 'status') return 'status';
	const kind = opKind(field.type);
	return kind === 'date' || kind === 'number' || kind === 'text' ? kind : null;
}

/** Whether `field` may be grouped by: of a type grouped by, the title, files and a row's number never. */
export function groupable(field: Field): boolean {
	return field.type !== 'title' && GROUPED_TYPES.has(field.type);
}

/** `by` when it fits `field`'s family (a unit a date's, the first letter a text's, the group a status's). */
export function byFits(field: Field, by: GroupBy): boolean {
	const family = familyOf(field);
	if (family === 'date') return by !== 'alpha' && by !== 'group';
	return (family === 'text' && by === 'alpha') || (family === 'status' && by === 'group');
}

/** `settings` read against `field`, as the reader `words` sees it. */
export function levelFor(field: Field, settings: GroupSettings | undefined, words: Pick<Words, 'now' | 'locale'>): Level {
	const s = settings ?? {};
	const level: Level = { field, hidden: new Set(s.hidden ?? []), today: todayOf(words.now), first: firstWeekday(words.locale) };
	if (s.by !== undefined && byFits(field, s.by)) level.by = s.by;
	if (s.step !== undefined && familyOf(field) === 'number') level.step = s.step;
	if (s.sort !== undefined) level.sort = s.sort;
	return level;
}

/** The level `view` groups by: its property when it stands and may be grouped by, with its settings; undefined
 * when it groups by nothing. */
export function levelOf(view: View, database: Database, words: Pick<Words, 'now' | 'locale'>): Level | undefined {
	const field = view.group === undefined ? undefined : fieldOf(database, view.group);
	if (field === undefined || !groupable(field)) return undefined;
	return levelFor(field, view.grouping, words);
}

/** The kinds that group in two levels (D-072): a table, a list and a gallery a head under a head, a board lanes across
 * its columns. Any other keeps what is stored and groups once. */
export const TWO_LEVELS: ReadonlySet<View['kind']> = new Set(['table', 'list', 'gallery', 'board']);

/** The levels `view` groups by, in order: none, its first, or its first and second when its kind groups in two and the
 * second stands, may be grouped by and is not the first's property. */
export function levelsOf(view: View, database: Database, words: Pick<Words, 'now' | 'locale'>): Level[] {
	const first = levelOf(view, database, words);
	if (first === undefined) return [];
	const field = view.subgroup === undefined || !TWO_LEVELS.has(view.kind) ? undefined : fieldOf(database, view.subgroup);
	if (field === undefined || !groupable(field) || field.id === first.field.id) return [first];
	return [first, levelFor(field, view.subgrouping, words)];
}

/** The date unit of a level: its own, month by default; null for *Relative*. */
function unitOf(level: Level): DateUnit | null {
	const by = level.by;
	if (by === 'relative') return null;
	return by === 'day' || by === 'week' || by === 'year' ? by : 'month';
}

const segmenters = new Map<string, Intl.Segmenter>();

/** The first character of `text` as a reader sees one (a letter with its marks, an emoji whole), upper case in
 * `locale`. */
export function firstLetter(text: string, locale: string): string {
	let seg = segmenters.get(locale);
	if (seg === undefined) {
		seg = new Intl.Segmenter(locale, { granularity: 'grapheme' });
		segmenters.set(locale, seg);
	}
	const first = seg.segment(text)[Symbol.iterator]().next();
	const char = first.done === true ? '' : first.value.segment;
	return char.toLocaleUpperCase(locale);
}

/** The keys of the groups `row` stands in at `level`; empty for no value. An option no longer standing, and a related
 * row in the trash or not read, are no group. */
export function levelKeys(level: Level, row: Row, words: Words): string[] {
	const { field } = level;
	const family = familyOf(field);
	if (family === 'status' && level.by === 'group') {
		const v = rowValue(field, row);
		const option = v !== undefined && 'options' in v ? field.options.find((o) => o.id === v.options[0]) : undefined;
		return option === undefined ? [] : [`g:${option.group ?? 'todo'}`];
	}
	if (family === 'date') {
		const day = dayOf(field, row);
		if (day === undefined || day === null) return [];
		const unit = unitOf(level);
		return [unit === null ? relativeKey(day, level.today) : dayKey(day, unit, level.first)];
	}
	if (family === 'number') {
		const v = rowValue(field, row);
		if (v === undefined || !('number' in v)) return [];
		const step = level.step;
		return [step === undefined ? String(v.number) : String(Number((Math.floor(v.number / step) * step).toPrecision(12)))];
	}
	if (family === 'text') {
		const v = rowValue(field, row);
		const text = v !== undefined && 'text' in v ? v.text.trim() : '';
		if (text === '') return [];
		return [level.by === 'alpha' ? firstLetter(text, words.locale) : text];
	}
	const keys = keysOf(field, row, 'month', level.first);
	if (field.type === 'relation') {
		const target = field.target ?? '';
		return keys.filter((id) => {
			const related = words.row(target, id);
			return related !== null && related !== undefined;
		});
	}
	if (field.options.length > 0 || opKind(field.type) === 'option' || field.type === 'multi_select') {
		const standing = new Set(field.options.map((o) => o.id));
		return keys.filter((key) => standing.has(key));
	}
	return keys;
}

/** What group `key` (never `''`) of `level` stands for and its words, and what orders it by default: a number, or a
 * string compared as is, or, absent, its words by the language. */
function groupOf(level: Level, key: string, words: Words): { of: GroupOf; label: string; ord?: number | string; named: boolean } {
	const { field } = level;
	const family = familyOf(field);
	if (family === 'status' && level.by === 'group') {
		const group = key.slice(2) as StatusGroup;
		const option: Option = { id: key, name: STATUS_WORDS[group](), group };
		const color = STATUS_COLORS[group];
		if (color !== undefined) option.color = color;
		return { of: { kind: 'option', option }, label: option.name, ord: STATUS_GROUPS.indexOf(group), named: true };
	}
	if (family === 'date') {
		const unit = unitOf(level);
		if (unit !== null) return { of: { kind: 'value' }, label: dayLabel(key, unit, words.locale), ord: key, named: false };
		const rel = RELATIVE[key];
		if (rel !== undefined) return { of: { kind: 'value' }, label: RELATIVE_WORDS[key](), ord: addDays(level.today, rel[0]), named: false };
		// a month beyond the thirty days either side: before every word when past, after them when to come
		const ord = key < level.today.slice(0, 7) ? `${key}-01` : `${key}-32`;
		return { of: { kind: 'value' }, label: monthLabel(key, words.locale), ord, named: false };
	}
	if (family === 'number') {
		const n = Number(key);
		const say = (x: number): string => formatNumber(x, field.format, words.locale);
		const label = level.step === undefined ? say(n) : `${say(n)} – ${say(Number((n + level.step).toPrecision(12)))}`;
		return { of: { kind: 'value' }, label, ord: n, named: false };
	}
	if (family === 'text') return { of: { kind: 'value' }, label: key, named: true };
	if (field.type === 'checkbox') return { of: { kind: 'value' }, label: key === '1' ? m.db_checked() : m.db_unchecked(), ord: key === '1' ? 0 : 1, named: false };
	if (field.type === 'relation') {
		const related = words.row(field.target ?? '', key);
		const title = related?.title ?? '';
		return { of: { kind: 'value' }, label: title === '' ? words.untitled : title, named: true };
	}
	const at = field.options.findIndex((o) => o.id === key);
	const option = field.options[at];
	if (option !== undefined) return { of: { kind: 'option', option }, label: option.name, ord: at, named: true };
	return { of: { kind: 'value' }, label: words.member(key), named: true };
}

/**
 * Every group of `rows` at `level`, in the order they show, hidden and empty ones too: no value first when a row has
 * none or `none` says so (a board's), then by the level's order: by default the options' order, ticked before not,
 * days forward, numbers and names up; `asc` and `desc` order options, members, related rows and texts by their words
 * and the rest by their value. Every option, a status's three groups and both states of a checkbox are a group even
 * with no row.
 */
export function allGroups(rows: readonly Row[], level: Level, words: Words, none = false): Group[] {
	const { field } = level;
	type Built = Group & { ord?: number | string; named: boolean };
	const groups = new Map<string, Built>();
	const add = (key: string): Built => {
		let g = groups.get(key);
		if (g === undefined) {
			g = { key, ...groupOf(level, key, words), rows: [], path: [key] };
			groups.set(key, g);
		}
		return g;
	};
	if (field.type === 'status' && level.by === 'group') for (const group of STATUS_GROUPS) add(`g:${group}`);
	else if (field.options.length > 0 || opKind(field.type) === 'option' || field.type === 'multi_select') for (const o of field.options) add(o.id);
	if (field.type === 'checkbox') {
		add('1');
		add('0');
	}
	const empty: Group = { key: '', of: { kind: 'none' }, label: '', rows: [], path: [''] };
	for (const row of rows) {
		const keys = levelKeys(level, row, words);
		if (keys.length === 0) empty.rows.push(row);
		for (const key of new Set(keys)) add(key).rows.push(row);
	}
	const names = collator(words.locale);
	const byOrd = (a: Built, b: Built): number => {
		if (typeof a.ord === 'number' && typeof b.ord === 'number') return a.ord - b.ord;
		if (typeof a.ord === 'string' && typeof b.ord === 'string') return a.ord < b.ord ? -1 : a.ord > b.ord ? 1 : 0;
		return names.compare(a.label, b.label);
	};
	const sort = level.sort;
	const order = (a: Built, b: Built): number => {
		const c = sort === undefined || !(a.named && b.named) ? byOrd(a, b) : names.compare(a.label, b.label);
		const tie = c === 0 ? (a.key < b.key ? -1 : a.key > b.key ? 1 : 0) : c;
		return sort === 'desc' ? -tie : tie;
	};
	const list: Group[] = [...groups.values()].sort(order).map(({ ord: _ord, named: _named, ...g }) => g);
	return empty.rows.length > 0 || none ? [empty, ...list] : list;
}

/** `groups` as they show: a hidden group left out, and every empty one when `hideEmpty`. */
export function shownGroups(groups: readonly Group[], level: Level, hideEmpty: boolean): Group[] {
	return groups.filter((g) => !level.hidden.has(g.key) && !(hideEmpty && g.rows.length === 0));
}

/**
 * The rows of `view` in groups by its level, in the order the groups show (`allGroups`), the no-value group always on
 * a board, hidden groups and with `hideEmpty` empty ones left out. Empty when the view groups by nothing.
 */
export function groupRows(rows: readonly Row[], view: View, database: Database, words: Words): Group[] {
	const [level, second] = levelsOf(view, database, words);
	if (level === undefined) return [];
	const board = view.kind === 'board';
	const tops = shownGroups(allGroups(rows, level, words, board), level, view.hideEmpty);
	if (second === undefined) return tops;
	// a board's lanes cross its columns, so every column holds the same ones; elsewhere a group is grouped by its own
	// rows alone, so a week or a text that stands in another group makes no empty one here
	const lanes = board ? shownGroups(allGroups(rows, second, words), second, view.hideEmpty) : [];
	return tops.map((was) => {
		const top: Group = { ...was };
		const own = new Set(board ? top.rows.map((r) => r.id) : []);
		const subs = board
			? lanes.map((lane) => ({ ...lane, rows: lane.rows.filter((r) => own.has(r.id)) }))
			: shownGroups(allGroups(top.rows, second, words), second, view.hideEmpty);
		top.subgroups = subs.map((sub) => ({ ...sub, key: subKey(top.key, sub.key), path: [top.key, sub.key], within: top }));
		return top;
	});
}

/** Where a related database the levels group by stands while it is not read, or cannot be: the view says so in
 * place of its groups, as a chart waits (D-066). Undefined: nothing to wait for. */
export function groupWait(levels: readonly Level[], database: Database, words: Words): Exclude<RelatedShow, 'ready' | 'unlinked'> | undefined {
	for (const { field } of levels) {
		if (words.related === undefined) return undefined;
		const relation = field.type === 'relation' ? field : database.properties.find((p) => p.id === field.relation && p.type === 'relation');
		const state = relation === undefined ? 'ready' : words.related(relation);
		if (state !== 'ready' && state !== 'unlinked') return state;
	}
	return undefined;
}
