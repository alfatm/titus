// A database's document read (D-052): its `props` and `views` roots as the shape stores them, read tolerantly. An entry
// that is malformed is skipped and nothing is thrown; a property or an option or a view marked `deleted` reads as
// absent; ties of order fall to the id. What a view points at that is gone (a property deleted, an option deleted, a
// type no longer grouped by or filtered so) is left out of what is read and stays in the document, so an undo of the
// deletion brings the view back whole. Every view belongs to a place (D-056): the database's own, shown on its page and
// by a block without a `set`, or one block's, under the `set` it carries; `viewsOf` chooses one place's. A place with
// no view that stands reads one table over every property, under the id a first change of it writes (`defaultViewId`).
// A relation names the database it points at by its page's id, and its other side names the relation it reads (D-055);
// one naming neither as the shape writes them is skipped, as a malformed entry is, so nothing writes into what it cannot
// point at. A formula's or a rollup's result type is not known here (D-057, D-061): what a view sets on one is kept when
// it fits any result type, and cleaned by the result's own once they are worked out (`withResults`). A relation's role
// and a view's way of showing sub-items are read as stored (D-064); whether the role acts is `parentProperty`'s, or for
// dependencies `blockedByProperty`'s, whose settings stand beside the role (D-065).

import * as Y from 'yjs';

import { byPos } from '#lib/editor/model/order';
import { COLOR_NAMES } from '#lib/editor/model/schema';
import { readButton } from './buttons';
import { calcsFor } from './calc';
import { readChart } from './chart';
import { cleanFilter, cleanSorts } from './filter';
import { readForm } from './form';
import { FORMULA_MAX } from './formula/parse';
import { GROUPED_TYPES, readGrouping } from './group';
import { ROLES, SUB_MODES } from './sub-items';
import type { Role, SubMode } from './sub-items';
import { readPrefix, validPageId } from './values';
import {
	CARD_SIZES,
	NAME_MAX,
	NUMBER_FORMATS,
	NO_COVER,
	OPTIONS_MAX,
	OPTION_TYPES,
	PROPERTIES_MAX,
	PROPERTY_TYPES,
	ROLLUP_CALCS,
	STATUS_GROUPS,
	TIMELINE_SCALES,
	TITLE,
	VIEWS_ALL_MAX,
	VIEWS_MAX,
	VIEW_KINDS,
	WIDTH_MAX,
	WIDTH_MIN,
	asSeen,
	fieldMap,
	validId
} from './types';
import type { Calc, CardSize, Column, Database, NumberFormat, Option, Property, PropertyType, RollupCalc, StatusGroup, View, ViewKind } from './types';

type YEntry = Y.Map<unknown>;

/** The live entries of `root` (a map of maps by id): valid ids, maps, not marked deleted, in `(pos, id)` order. */
export function liveEntries(root: unknown): Array<{ id: string; pos: string; map: YEntry }> {
	if (!(root instanceof Y.Map)) return [];
	const out: Array<{ id: string; pos: string; map: YEntry }> = [];
	root.forEach((value: unknown, id: string) => {
		if (!validId(id) || !(value instanceof Y.Map) || value.get('deleted') === true) return;
		const pos = value.get('pos');
		out.push({ id, pos: typeof pos === 'string' ? pos : '', map: value });
	});
	return out.sort(byPos);
}

function nameOf(map: YEntry): string {
	const name = map.get('name');
	return typeof name === 'string' ? name.slice(0, NAME_MAX) : '';
}

function readOptions(map: YEntry, status: boolean): Option[] {
	return liveEntries(map.get('options'))
		.slice(0, OPTIONS_MAX)
		.map(({ id, map: o }) => {
			const option: Option = { id, name: nameOf(o) };
			const color = o.get('color');
			if (typeof color === 'string' && COLOR_NAMES.includes(color)) option.color = color;
			if (status) {
				const group = o.get('group');
				option.group = STATUS_GROUPS.includes(group as StatusGroup) ? (group as StatusGroup) : 'todo';
			}
			return option;
		});
}

/** The live properties of a `props` root, in order, with their `pos`. */
function readProperties(root: Y.Map<unknown>): Array<Property & { pos: string }> {
	const out: Array<Property & { pos: string }> = [];
	for (const { id, pos, map } of liveEntries(root)) {
		if (id === TITLE) continue;
		const type = map.get('type');
		if (!PROPERTY_TYPES.includes(type as PropertyType)) continue;
		const t = type as PropertyType;
		const property: Property & { pos: string } = {
			id,
			name: nameOf(map),
			type: t,
			options: OPTION_TYPES.has(t) ? readOptions(map, t === 'status') : [],
			pos
		};
		const format = map.get('format');
		// a formula keeps a number's format whatever its result, acting while the result is a number
		if ((t === 'number' || t === 'formula' || t === 'rollup') && NUMBER_FORMATS.includes(format as NumberFormat)) property.format = format as NumberFormat;
		if (t === 'formula') {
			const expr = map.get('expr');
			property.expr = typeof expr === 'string' && expr.length <= FORMULA_MAX ? expr : '';
		}
		if (t === 'rollup') {
			// a setting missing or in no shape is none: the column says what to choose
			const relation = map.get('relation');
			const of = map.get('of');
			const calc = map.get('calc');
			if (validId(relation)) property.relation = relation;
			if (validId(of)) property.of = of;
			property.rollup = ROLLUP_CALCS.includes(calc as RollupCalc) ? (calc as RollupCalc) : 'show';
		}
		const prefix = t === 'row_number' ? readPrefix(map.get('prefix')) : undefined;
		if (prefix !== undefined) property.prefix = prefix;
		if (t === 'relation') {
			const target = map.get('target');
			const mirror = map.get('mirror');
			if (!validPageId(target) || (mirror !== undefined && !validId(mirror))) continue;
			property.target = target;
			if (mirror !== undefined) property.mirror = mirror;
			const role = roleOf(map.get('role'));
			if (role !== undefined) property.role = role;
			if (role === 'blocked_by') readDepSettings(map, property);
		}
		// a button's label, colour and steps (D-071)
		if (t === 'button') property.button = readButton(map);
		out.push(property);
		if (out.length >= PROPERTIES_MAX) break;
	}
	return out;
}

/** The id a place's first view is written under, and its table read under while none stands: `default` for the
 * database's own (`<set>` for a block's), else the first of `default-1`, `default-2`… no entry holds. Two members writing
 * it at once write the same entry. */
export function defaultViewId(taken: { has(id: string): boolean }, set?: string): string {
	const base = set ?? 'default';
	if (!taken.has(base)) return base;
	let n = 1;
	while (taken.has(`${base}-${n}`)) n++;
	return `${base}-${n}`;
}

/** The place a stored view belongs to: its `set` when it is an id's shape, undefined for the database's own; null for
 * one that names a place in no shape, which no place shows. */
function setOf(map: YEntry): string | undefined | null {
	const set = map.get('set');
	if (set === undefined) return undefined;
	return validId(set) ? set : null;
}

/** The live entries of a `views` root that belong to place `set` (undefined: the database's own), in order. */
export function placeEntries(root: unknown, set: string | undefined): ReturnType<typeof liveEntries> {
	return liveEntries(root).filter((e) => setOf(e.map) === set);
}

/** The columns of a view: the title and every live property, each with this view's settings, in this view's order
 * (a column's own `pos`, else its property's), the title first unless it was moved. */
export function readColumns(cols: unknown, properties: ReadonlyArray<Property & { pos: string }>): Column[] {
	const settings = cols instanceof Y.Map ? (cols as Y.Map<unknown>) : undefined;
	const all: Array<{ id: string; pos: string | undefined }> = [{ id: TITLE, pos: undefined }, ...properties];
	const fields = new Map(properties.map((p) => [p.id, p]));
	const placed = all.map((f) => {
		const s = settings?.get(f.id);
		const own = s instanceof Y.Map ? (s as YEntry) : undefined;
		const pos = own?.get('pos');
		const key = typeof pos === 'string' && pos !== '' ? pos : f.pos;
		const column: Column = { prop: f.id, hidden: f.id !== TITLE && own?.get('hidden') === true, wrap: own?.get('wrap') === true };
		const width = own?.get('width');
		if (typeof width === 'number' && Number.isFinite(width)) column.width = Math.min(WIDTH_MAX, Math.max(WIDTH_MIN, Math.round(width)));
		const calc = own?.get('calc');
		const field = f.id === TITLE ? { id: TITLE, name: '', type: 'title' as const, options: [] } : fields.get(f.id);
		if (typeof calc === 'string' && field !== undefined && calcsFor(field).includes(calc as Calc)) column.calc = calc as Calc;
		if (f.id !== TITLE && own?.get('side') === true) column.side = true;
		return { column, key, id: f.id };
	});
	placed.sort((a, b) => {
		if (a.key === undefined || b.key === undefined) return a.key === b.key ? 0 : a.key === undefined ? -1 : 1;
		return byPos({ id: a.id, pos: a.key }, { id: b.id, pos: b.key });
	});
	return placed.map((p) => p.column);
}

/** The property a view groups by: its own when it stands and is grouped by, else on a board the first status, then
 * the first select. */
function groupOf(stored: unknown, kind: ViewKind, properties: readonly Property[]): string | undefined {
	const own = properties.find((p) => p.id === stored && asSeen(p).some((f) => f.type !== 'title' && GROUPED_TYPES.has(f.type)));
	if (own !== undefined) return own.id;
	if (kind !== 'board') return undefined;
	return (properties.find((p) => p.type === 'status') ?? properties.find((p) => p.type === 'select'))?.id;
}

/** The date property a view lays its days by: its own when it stands and is a date, else the first date property. */
function dateOf(stored: unknown, properties: readonly Property[]): string | undefined {
	const own = properties.find((p) => p.id === stored && asSeen(p).some((f) => f.type === 'date'));
	return (own ?? properties.find((p) => p.type === 'date'))?.id;
}

/** What a gallery's cards preview: `NO_COVER`, or the id of a live property that shows files or may; anything else reads as the page's own. */
function cardCoverOf(stored: unknown, properties: readonly Property[]): string | undefined {
	if (stored === NO_COVER) return NO_COVER;
	return properties.find((p) => p.id === stored && asSeen(p).some((f) => f.type === 'files'))?.id;
}

/** A gallery's card size: one of `CARD_SIZES`; anything else reads as medium. */
function cardSizeOf(stored: unknown): CardSize | undefined {
	return CARD_SIZES.find((size) => size === stored);
}

/** A timeline's end property: a live one that is a date and not `date`; anything else reads as none. */
function dateEndOf(stored: unknown, date: string | undefined, properties: readonly Property[]): string | undefined {
	if (stored === date) return undefined;
	return properties.find((p) => p.id === stored && asSeen(p).some((f) => f.type === 'date'))?.id;
}

/** A relation's role (D-064): one of `ROLES`; anything else reads as none. Whether it acts is `parentProperty`'s. */
function roleOf(stored: unknown): Role | undefined {
	return ROLES.find((role) => role === stored);
}

/** The plan's settings beside the role `blocked_by` (D-065), into `property`: a shift other than `gap` or `none` reads
 * as `overlap` (none kept), weekends skipped only when `true`, a date property named by an id's shape; anything else
 * reads as none. Whether `dates` names a date standing is `depDates`'s. */
function readDepSettings(map: YEntry, property: Property): void {
	const shift = map.get('shift');
	if (shift === 'gap' || shift === 'none') property.shift = shift;
	if (map.get('weekends') === true) property.weekends = true;
	const dates = map.get('dates');
	if (validId(dates)) property.dates = dates;
}

/** How a view shows sub-items: one of `SUB_MODES`; anything else reads as nested. */
function subOf(stored: unknown): SubMode | undefined {
	return SUB_MODES.find((mode) => mode === stored);
}

/** A database's document as the client shows it. */
export function readDatabase(doc: Y.Doc): Database {
	const props = doc.getMap<unknown>('props');
	const viewsRoot = doc.getMap<unknown>('views');
	const titleEntry = props.get(TITLE);
	// a version restored from before the column was renamed marks the entry deleted: the column has its own name again
	const renamed = titleEntry instanceof Y.Map && titleEntry.get('deleted') !== true;
	const titleName = renamed ? nameOf(titleEntry as YEntry) : '';
	const placed = readProperties(props);
	const properties: Property[] = placed.map(({ pos: _pos, ...p }) => p);
	const database: Database = { titleName, properties, views: [] };
	const fields = fieldMap(database);
	// at most `VIEWS_MAX` a place and `VIEWS_ALL_MAX` in all, the first in order kept
	const perPlace = new Map<string | undefined, number>();
	const kept = liveEntries(viewsRoot).filter(({ map }) => {
		const set = setOf(map);
		if (set === null) return false;
		const n = perPlace.get(set) ?? 0;
		if (n >= VIEWS_MAX) return false;
		perPlace.set(set, n + 1);
		return true;
	});
	const views: View[] = kept
		.slice(0, VIEWS_ALL_MAX)
		.map(({ id, map }) => {
			const kindRaw = map.get('kind');
			const kind: ViewKind = VIEW_KINDS.includes(kindRaw as ViewKind) ? (kindRaw as ViewKind) : 'table';
			const view: View = {
				id,
				name: nameOf(map),
				kind,
				columns: readColumns(map.get('cols'), placed),
				hideEmpty: map.get('hideEmpty') === true,
				filter: cleanFilter(map.get('filter'), fields),
				sorts: cleanSorts(map.get('sorts'), fields)
			};
			const group = groupOf(map.get('group'), kind, properties);
			if (group !== undefined) view.group = group;
			// how the groups are made (D-072): each setting its own key, read against the property by `levelOf`
			const grouping = readGrouping(map.entries(), 'group');
			if (grouping !== undefined) view.grouping = grouping;
			// groups within groups (D-072): only beside a first level, never by its property
			const subgroup = group === undefined ? undefined : groupOf(map.get('subgroup'), 'table', properties);
			if (subgroup !== undefined && subgroup !== group) view.subgroup = subgroup;
			const subgrouping = readGrouping(map.entries(), 'subgroup');
			if (subgrouping !== undefined) view.subgrouping = subgrouping;
			const date = dateOf(map.get('date'), properties);
			if (date !== undefined) view.date = date;
			const cover = cardCoverOf(map.get('cover'), properties);
			if (cover !== undefined) view.cover = cover;
			const card = cardSizeOf(map.get('card'));
			if (card !== undefined) view.card = card;
			const dateEnd = dateEndOf(map.get('dateEnd'), view.date, properties);
			if (dateEnd !== undefined) view.dateEnd = dateEnd;
			const scale = TIMELINE_SCALES.find((one) => one === map.get('scale'));
			if (scale !== undefined) view.scale = scale;
			if (map.get('noSide') === true) view.noSide = true;
			// a chart's settings (D-066): each key that fits kept, read against the properties by `chartOf`
			const chart = map.get('chart');
			if (chart instanceof Y.Map) view.chart = readChart(chart.toJSON());
			const set = setOf(map);
			if (typeof set === 'string') view.set = set;
			const sub = subOf(map.get('sub'));
			if (sub !== undefined) view.sub = sub;
			if (map.get('noDeps') === true) view.noDeps = true;
			// a form's questions and a feed's setting (D-067, D-068), kept whatever kind the view is turned into
			const form = readForm(map.get('form'));
			if (form !== undefined) view.form = form;
			if (map.get('noBody') === true) view.noBody = true;
			return view;
		});
	const viewIds = new Set(viewsRoot.keys());
	if (!views.some((v) => v.set === undefined)) views.unshift(defaultView(defaultViewId(viewIds), properties));
	database.views = views;
	database.viewIds = viewIds;
	return database;
}

/** The table a place shows while no view of its own stands: the title and every property, in their order. */
function defaultView(id: string, properties: readonly Property[], set?: string): View {
	const columns: Column[] = [TITLE, ...properties.map((p) => p.id)].map((prop) => ({ prop, hidden: false, wrap: false }));
	const view: View = { id, name: '', kind: 'table', columns, hideEmpty: false, filter: null, sorts: [] };
	if (set !== undefined) view.set = set;
	return view;
}

/** The database as place `set` shows it (D-056): its views alone, the database's own for undefined; a place with none
 * standing shows its table, under the id its first change writes. */
export function viewsOf(database: Database, set?: string): Database {
	const views = database.views.filter((v) => v.set === set);
	if (views.length > 0) return { ...database, views };
	return { ...database, views: [defaultView(defaultViewId(database.viewIds ?? new Set<string>(), set), database.properties, set)] };
}

/** Call `cb` once after each transaction that changed the database's properties, views or automations (D-069),
 * whoever made it. Returns the unsubscribe. */
export function observeDatabase(doc: Y.Doc, cb: () => void): () => void {
	// a change deep inside a root lists the root among the transaction's changed parents
	const roots = new Set<unknown>([doc.getMap('props'), doc.getMap('views'), doc.getMap('automations')]);
	const onAfter = (tr: Y.Transaction): void => {
		const touched = [...tr.changedParentTypes.keys()].some((t) => roots.has(t));
		if (touched) cb();
	};
	doc.on('afterTransaction', onAfter);
	return () => doc.off('afterTransaction', onAfter);
}
