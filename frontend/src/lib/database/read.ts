// A database's document read (D-052): its `props` and `views` roots as the shape stores them, read tolerantly. An entry
// that is malformed is skipped and nothing is thrown; a property or an option or a view marked `deleted` reads as
// absent; ties of order fall to the id. What a view points at that is gone (a property deleted, an option deleted, a
// type no longer grouped by or filtered so) is left out of what is read and stays in the document, so an undo of the
// deletion brings the view back whole. A database with no view that stands reads one table over every property, under
// the id a first change of it writes (`defaultViewId`). A relation names the database it points at by its page's id,
// and its other side names the relation it reads (D-055); one naming neither as the shape writes them is skipped, as a
// malformed entry is, so nothing writes into what it cannot point at.

import * as Y from 'yjs';

import { byPos } from '#lib/editor/model/order';
import { COLOR_NAMES } from '#lib/editor/model/schema';
import { calcsFor } from './calc';
import { cleanFilter, cleanSorts } from './filter';
import { GROUPED_TYPES } from './group';
import { validPageId } from './values';
import {
	NAME_MAX,
	NUMBER_FORMATS,
	OPTIONS_MAX,
	OPTION_TYPES,
	PROPERTIES_MAX,
	PROPERTY_TYPES,
	STATUS_GROUPS,
	TITLE,
	VIEWS_MAX,
	VIEW_KINDS,
	WIDTH_MAX,
	WIDTH_MIN,
	fieldMap,
	validId
} from './types';
import type { Calc, Column, Database, NumberFormat, Option, Property, PropertyType, StatusGroup, View, ViewKind } from './types';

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
		if (t === 'number' && NUMBER_FORMATS.includes(format as NumberFormat)) property.format = format as NumberFormat;
		if (t === 'relation') {
			const target = map.get('target');
			const mirror = map.get('mirror');
			if (!validPageId(target) || (mirror !== undefined && !validId(mirror))) continue;
			property.target = target;
			if (mirror !== undefined) property.mirror = mirror;
		}
		out.push(property);
		if (out.length >= PROPERTIES_MAX) break;
	}
	return out;
}

/** The id a database's first view is written under, and its table read under while none stands: `default`, else the
 * first of `default-1`, `default-2`… no entry holds. Two members writing it at once write the same entry. */
export function defaultViewId(views: Y.Map<unknown>): string {
	if (!views.has('default')) return 'default';
	let n = 1;
	while (views.has(`default-${n}`)) n++;
	return `default-${n}`;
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
	const own = properties.find((p) => p.id === stored && GROUPED_TYPES.has(p.type));
	if (own !== undefined) return own.id;
	if (kind !== 'board') return undefined;
	return (properties.find((p) => p.type === 'status') ?? properties.find((p) => p.type === 'select'))?.id;
}

/** The date property a view lays its days by: its own when it stands and is a date, else the first date property. */
function dateOf(stored: unknown, properties: readonly Property[]): string | undefined {
	return (properties.find((p) => p.id === stored && p.type === 'date') ?? properties.find((p) => p.type === 'date'))?.id;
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
	const views: View[] = liveEntries(viewsRoot)
		.slice(0, VIEWS_MAX)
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
			const date = dateOf(map.get('date'), properties);
			if (date !== undefined) view.date = date;
			return view;
		});
	if (views.length === 0) {
		views.push({
			id: defaultViewId(viewsRoot),
			name: '',
			kind: 'table',
			columns: readColumns(undefined, placed),
			hideEmpty: false,
			filter: null,
			sorts: []
		});
	}
	database.views = views;
	return database;
}

/** Call `cb` once after each transaction that changed the database's properties or views, whoever made it. Returns
 * the unsubscribe. */
export function observeDatabase(doc: Y.Doc, cb: () => void): () => void {
	// a change deep inside a root lists the root among the transaction's changed parents
	const roots = new Set<unknown>([doc.getMap('props'), doc.getMap('views')]);
	const onAfter = (tr: Y.Transaction): void => {
		const touched = [...tr.changedParentTypes.keys()].some((t) => roots.has(t));
		if (touched) cb();
	};
	doc.on('afterTransaction', onAfter);
	return () => doc.off('afterTransaction', onAfter);
}
