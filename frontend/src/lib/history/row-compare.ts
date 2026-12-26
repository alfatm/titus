// What a version of a row, or of a database, changed against the version before it (D-073), as the history panel marks
// it beside the blocks `compare.ts` marks. A row's values are read with today's database: what each property's type
// reads of them now, so a value of a property deleted since is no value here, and an option deleted since is read as a
// cell reads it now. Worked-out values (formulas, rollups, the facts of the page, the other side of a relation) are
// today's, never a version's, and are not compared. A database is compared by its properties and its views alone; its
// rows each have a history of their own. Pure: nothing here reads a document.

import type { DiffMark } from '#lib/editor/model/diff';
import { TITLE, isComputed } from '#lib/database/types';
import type { Database, Field, Property, PropertyType, Value, View, ViewKind } from '#lib/database/types';
import { sameValue, valueFor } from '#lib/database/values';

/** A property's value in a version against the version before it: set where nothing stood, cleared (its old value),
 * replaced whole (its old value), or a list changed by what came into it and what went (each null for none), what stayed
 * in it with them. */
export type ValueChange =
	| { mark: 'add' }
	| { mark: 'del'; was: Value }
	| { mark: 'chg'; was: Value }
	| { mark: 'chg'; kept: Value | null; came: Value | null; went: Value | null };

export interface RowChanges {
	/** The marked properties, by id. */
	marks: Map<string, ValueChange>;
	counts: Record<DiffMark, number>;
}

/** The properties a version of a row shows: today's live ones that hold a value written by a member, the title (the
 * page's own) left out. */
export function versionFields(database: Database): Property[] {
	return database.properties.filter((p) => p.id !== TITLE && !isComputed(p) && p.mirror === undefined);
}

/** How many of a version's values belong to no property of today's database: deleted since, or never one of it. */
export function valuesGone(database: Database, values: ReadonlyMap<string, Value>): number {
	const live = new Set(database.properties.map((p) => p.id));
	let n = 0;
	for (const key of values.keys()) if (!live.has(key)) n += 1;
	return n;
}

/** The ids a list value names, by its kind; null for a value that is no list. */
function itemsOf(field: Field, value: Value): readonly unknown[] | null {
	if ('options' in value) return field.type === 'multi_select' ? value.options : null;
	if ('people' in value) return value.people;
	if ('rows' in value) return value.rows;
	if ('files' in value) return value.files;
	return null;
}

/** The key one item of a list is compared by: an id, or a file whole (its keys stand in one order). */
function itemKey(item: unknown): string {
	return typeof item === 'string' ? item : JSON.stringify(item);
}

/** A list value of `like`'s kind holding `items`; null for none. */
function listOf(like: Value, items: readonly unknown[]): Value | null {
	if (items.length === 0) return null;
	if ('options' in like) return { options: items as string[] };
	if ('people' in like) return { people: items as string[] };
	if ('rows' in like) return { rows: items as string[] };
	return { files: items as Extract<Value, { files: unknown }>['files'] };
}

/** `now` against `was`, both as `field`'s type reads them; null when they read the same. */
function changeOf(field: Field, now: Value | undefined, was: Value | undefined): ValueChange | null {
	if (sameValue(now, was)) return null;
	if (was === undefined) return { mark: 'add' };
	if (now === undefined) return { mark: 'del', was };
	const after = itemsOf(field, now);
	const before = itemsOf(field, was);
	// a list compared item by item, unless a change of type turned it into another kind (nothing would line up)
	if (after === null || before === null || Object.keys(now)[0] !== Object.keys(was)[0]) return { mark: 'chg', was };
	const had = new Set(before.map(itemKey));
	const has = new Set(after.map(itemKey));
	const kept = after.filter((one) => had.has(itemKey(one)));
	const came = after.filter((one) => !had.has(itemKey(one)));
	const went = before.filter((one) => !has.has(itemKey(one)));
	// the same items in another order: one change, the old order beside the new
	if (came.length === 0 && went.length === 0) return { mark: 'chg', was };
	return { mark: 'chg', kept: listOf(now, kept), came: listOf(now, came), went: listOf(now, went) };
}

/** A version's values `now` against `before`, the version before it's (null: the row's first version, where every value
 * is set), each read by its property of `fields` as today's database reads it. */
export function compareRow(fields: readonly Field[], now: ReadonlyMap<string, Value>, before: ReadonlyMap<string, Value> | null): RowChanges {
	const marks = new Map<string, ValueChange>();
	const counts: Record<DiffMark, number> = { add: 0, del: 0, chg: 0 };
	for (const field of fields) {
		const one = changeOf(field, valueFor(field, now.get(field.id)), valueFor(field, before?.get(field.id)));
		if (one === null) continue;
		marks.set(field.id, one);
		counts[one.mark] += 1;
	}
	return { marks, counts };
}

// ---- A database -----------------------------------------------------------------------------------------------------

/** One option of a property in a version of a database, marked when it came or went. */
export interface OptionLine {
	id: string;
	name: string;
	mark: 'add' | 'del' | null;
}

/** One property of a version of a database: its name, type and options, marked against the version before it; a rename
 * or a change of type keeps what it was. The title's column stands first, under the id `title`. */
export interface PropertyLine {
	id: string;
	name: string;
	type: PropertyType | 'title';
	options: OptionLine[];
	mark: DiffMark | null;
	/** Its name before, when renamed. */
	wasName?: string;
	/** Its type before, when retyped. */
	wasType?: PropertyType | 'title';
}

/** One view of a version of a database: its name and kind, marked against the version before it; `settings`: something
 * else of it changed (its columns, filter, sorts, groups…). */
export interface ViewLine {
	id: string;
	name: string;
	kind: ViewKind;
	mark: DiffMark | null;
	wasName?: string;
	wasKind?: ViewKind;
	settings: boolean;
}

export interface DatabaseChanges {
	properties: PropertyLine[];
	views: ViewLine[];
	counts: Record<DiffMark, number>;
}

interface Keyed {
	id: string;
}

/** `now` with what `before` held and `now` does not put back after the one it followed there (first when none). */
function withGone<T extends Keyed>(now: readonly T[], before: readonly T[]): { item: T; gone: boolean }[] {
	const out = now.map((item) => ({ item, gone: false }));
	const has = new Set(now.map((one) => one.id));
	let after: string | null = null;
	for (const item of before) {
		if (has.has(item.id)) {
			after = item.id;
			continue;
		}
		const at: number = after === null ? 0 : out.findIndex((one) => one.item.id === after) + 1;
		out.splice(at, 0, { item, gone: true });
		after = item.id;
	}
	return out;
}

/** The title's column and the properties, as the lists show them. */
function propertiesOf(database: Database): Property[] {
	return [{ id: TITLE, name: database.titleName, type: 'title' as PropertyType, options: [] }, ...database.properties];
}

/** A view's settings past its name and kind, as one text; its columns only of the properties in `props`, since every
 * view reads a column for each property, so a property added or removed is no change of a view's own. */
function settingsOf(view: View, props: ReadonlySet<string>): string {
	const { id: _id, name: _name, kind: _kind, columns, ...rest } = view;
	return JSON.stringify({ ...rest, columns: columns.filter((c) => props.has(c.prop)) });
}

/** Database `now`, a version, against `before`, the version before it: null for the database's first version, where
 * everything is added; undefined for no comparison (no mark at all). */
export function compareDatabase(now: Database, before: Database | null | undefined): DatabaseChanges {
	const counts: Record<DiffMark, number> = { add: 0, del: 0, chg: 0 };
	const count = (mark: DiffMark | null): void => {
		if (mark !== null) counts[mark] += 1;
	};
	const nowProps = propertiesOf(now);
	if (before === undefined) {
		return {
			properties: nowProps.map((p) => ({ id: p.id, name: p.name, type: p.id === TITLE ? 'title' : p.type, options: p.options.map((o) => ({ id: o.id, name: o.name, mark: null })), mark: null })),
			views: now.views.map((v) => ({ id: v.id, name: v.name, kind: v.kind, mark: null, settings: false })),
			counts
		};
	}
	const wasProps = before === null ? [] : propertiesOf(before);
	const wasProp = new Map(wasProps.map((p) => [p.id, p]));
	const properties: PropertyLine[] = withGone(nowProps, wasProps).map(({ item: p, gone }) => {
		const type = p.id === TITLE ? 'title' : p.type;
		const old = wasProp.get(p.id);
		if (gone || old === undefined) {
			// the title's column is no property a version adds: its first name is the column's own
			const mark: DiffMark | null = gone ? 'del' : p.id === TITLE && p.name === '' ? null : 'add';
			count(mark);
			return { id: p.id, name: p.name, type, options: p.options.map((o) => ({ id: o.id, name: o.name, mark: null })), mark };
		}
		const oldType = old.id === TITLE ? 'title' : old.type;
		const had = new Set(old.options.map((o) => o.id));
		const options: OptionLine[] = withGone(p.options, old.options).map(({ item: o, gone: optionGone }) => ({
			id: o.id,
			name: o.name,
			mark: optionGone ? 'del' : had.has(o.id) ? null : 'add'
		}));
		const renamed = old.name !== p.name;
		const retyped = oldType !== type;
		const optionsChanged = options.some((o) => o.mark !== null);
		const mark: DiffMark | null = renamed || retyped || optionsChanged ? 'chg' : null;
		count(mark);
		return {
			id: p.id,
			name: p.name,
			type,
			options,
			mark,
			...(renamed ? { wasName: old.name } : {}),
			...(retyped ? { wasType: oldType } : {})
		};
	});
	const both = new Set(nowProps.filter((p) => wasProp.has(p.id)).map((p) => p.id));
	const wasViews = before === null ? [] : before.views;
	const wasView = new Map(wasViews.map((v) => [v.id, v]));
	const views: ViewLine[] = withGone(now.views, wasViews).map(({ item: v, gone }) => {
		const old = wasView.get(v.id);
		if (gone || old === undefined) {
			const mark: DiffMark = gone ? 'del' : 'add';
			count(mark);
			return { id: v.id, name: v.name, kind: v.kind, mark, settings: false };
		}
		const renamed = old.name !== v.name;
		const rekinded = old.kind !== v.kind;
		const settings = settingsOf(old, both) !== settingsOf(v, both);
		const mark: DiffMark | null = renamed || rekinded || settings ? 'chg' : null;
		count(mark);
		return {
			id: v.id,
			name: v.name,
			kind: v.kind,
			mark,
			settings,
			...(renamed ? { wasName: old.name } : {}),
			...(rekinded ? { wasKind: old.kind } : {})
		};
	});
	return { properties, views, counts };
}
