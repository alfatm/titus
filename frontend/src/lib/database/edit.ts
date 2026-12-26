// Changes to a database's properties and views (D-052, D-054). Every change is one transaction with the `LOCAL` origin,
// so it is one undo step of this member's (D-006) and never another's; a change that changes nothing writes nothing.
// A property, an option or a view deleted is marked, never removed (as a block, D-011): the values stay in the rows and
// the views keep pointing at it, so an undo brings all of it back. Order is a fractional key with a random tail, as
// blocks have it, so two members placing at one spot at once keep both; keys that are invalid or twins are re-keyed
// first, the same on every client. A database showing no view of its own writes its table the first time a member
// changes it, under the id it is read under (`defaultViewId`). An edit speaks of one place's views (D-056): the database's
// own, or those of the block whose `set` it was made with; at most `VIEWS_MAX` a place, `VIEWS_ALL_MAX` in all, and the
// last view of a place is never deleted. A relation is made by `addRelation` alone, since it needs the database it
// points at; no type is changed to or from it. A formula's text is written as stored, its properties by id (D-057); a
// rollup's settings name properties by id too (D-061). The default row template (D-060) is written beside
// them, as one step of the same undo. Sub-items (D-064) are a role on a relation of the database to itself: turning them
// on, off, or adding their progress is one step each. Dependencies (D-065) are the other role, its settings beside it on
// the same entry, and whether a timeline draws their arrows on the view: each change one step. The layout of a row's page
// (D-070) is kept on each property's entry, in the root map of sections and, for its switches, in the map `page` under an
// origin of its own: one step each.

import * as Y from 'yjs';

import { drawKeys, rekeyed } from '#lib/editor/model/order';
import type { Keyed } from '#lib/editor/model/order';
import { LOCAL } from '#lib/editor/model/page';
import { COLOR_NAMES } from '#lib/editor/model/schema';
import { AUTOMATIONS, AUTOMATIONS_MAX, SETS_MAX, storedSet } from './automations';
import { ButtonEdit, STEPS, copySteps } from './buttons';
import type { SetTo, Trigger } from './automations';
import { calcsFor } from './calc';
import { chartValueFits } from './chart';
import type { ChartKey, ChartStored } from './chart';
import { cleanFilter, cleanSorts } from './filter';
import { FORM_DESC_MAX, askable, formOf, readForm } from './form';
import { FORMULA_MAX } from './formula/parse';
import { GROUPED_TYPES, byFits, settingKeys } from './group';
import type { GroupBy, GroupSort, GroupStep, LevelKey } from './group';
import { defaultViewId, liveEntries, placeEntries, readDatabase, viewsOf } from './read';
import { ROW_TEMPLATE, ROW_TEMPLATE_KEY } from './row-templates';
import { DEP_SHIFTS, blockedByCandidates, blockedByProperty, depSettings } from './dependencies';
import type { DepShift } from './dependencies';
import { HIDE_KEY, PLACE_KEY, ROW_LAYOUT, ROW_POS_KEY, SECTIONS, SECTIONS_MAX, SWITCHES, groupOfProperty, groupsOf, layoutMove, readRowLayout } from './row-layout';
import type { Hide, Switch } from './row-layout';
import { childrenProperty, doneField, parentCandidates, parentProperty, progressOf, SUB_MODES } from './sub-items';
import type { SubMode } from './sub-items';
import { cleanPrefix, validPageId } from './values';
import {
	NAME_MAX,
	NO_COVER,
	OPTIONS_MAX,
	OPTION_TYPES,
	PROPERTIES_MAX,
	ROLLUP_CALCS,
	STATUS_GROUPS,
	TITLE,
	VIEWS_ALL_MAX,
	VIEWS_MAX,
	WIDTH_MAX,
	WIDTH_MIN,
	asSeen,
	fieldOf,
	newId,
	validId
} from './types';
import type { Calc, CardSize, Column, Database, Field, Filter, NumberFormat, PropertyType, RollupCalc, Sort, StatusGroup, TimelineScale, View, ViewKind } from './types';

type YEntry = Y.Map<unknown>;

/** The names of a new status's three options, in the member's language. */
export type StatusNames = Readonly<Record<StatusGroup, string>>;

/** offidia's colours of a new status's options (`statusDefault`); `todo`'s is the default one. */
export const STATUS_COLORS: Readonly<Record<StatusGroup, string | undefined>> = { todo: undefined, doing: 'blue', done: 'green' };

function cut(name: string): string {
	return name.slice(0, NAME_MAX);
}

function sameJson(a: unknown, b: unknown): boolean {
	return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/** Set `key` of `map` to `value`, or delete it for undefined; false when it already is so. */
function put(map: YEntry, key: string, value: unknown): boolean {
	const was = map.get(key);
	if (value === undefined ? !map.has(key) : was === value) return false;
	if (value === undefined) map.delete(key);
	else map.set(key, value);
	return true;
}

/** Delete every group of `view` hidden at `level` (D-072). */
function dropHidden(view: YEntry, level: LevelKey): void {
	const prefix = settingKeys(level).hide;
	const hidden = [...view.keys()].filter((key) => key.startsWith(prefix));
	for (const key of hidden) view.delete(key);
}

/** Delete the property `view` groups by at `level` and every setting of it (D-072). */
function dropLevel(view: YEntry, level: LevelKey): void {
	const keys = settingKeys(level);
	put(view, level, undefined);
	put(view, keys.by, undefined);
	put(view, keys.step, undefined);
	put(view, keys.sort, undefined);
	dropHidden(view, level);
}

/** A child map of `parent` under `key`, made when absent. */
function child(parent: YEntry, key: string): YEntry {
	const was = parent.get(key);
	if (was instanceof Y.Map) return was as YEntry;
	const made = new Y.Map<unknown>();
	parent.set(key, made);
	return made;
}

/**
 * The key for an entry placed after `after` among `others` (live, in order, the entry itself left out): `null` first,
 * undefined last; undefined when `after` is not among them. Invalid and twin keys of `others` are re-keyed by `write`.
 */
function keyAfter(others: Keyed[], after: string | null | undefined, write: (id: string, pos: string) => void): string | undefined {
	rekeyed(others, write);
	let i = others.length;
	if (after === null) i = 0;
	else if (after !== undefined) {
		const at = others.findIndex((e) => e.id === after);
		if (at < 0) return undefined;
		i = at + 1;
	}
	return drawKeys(i > 0 ? others[i - 1].pos : null, i < others.length ? others[i].pos : null, 1)[0];
}

/** Whether `id` already stands right after `after` (null: first) in `order`. */
function standsAfter(order: readonly string[], id: string, after: string | null): boolean {
	const at = order.indexOf(id);
	return after === null ? at === 0 : at > 0 && order[at - 1] === after;
}

export class DatabaseEdit {
	private readonly doc: Y.Doc;
	private readonly props: Y.Map<unknown>;
	private readonly views: Y.Map<unknown>;
	/** The place whose views this edit changes: a block's `set`, undefined for the database's own. */
	private readonly set: string | undefined;

	constructor(doc: Y.Doc, set?: string) {
		this.doc = doc;
		this.set = set;
		this.props = doc.getMap('props');
		this.views = doc.getMap('views');
	}

	/** The changes of this database's buttons' labels, colours and steps (D-071). */
	buttons(): ButtonEdit {
		return new ButtonEdit(this.doc);
	}

	/** Run `fn` as one local transaction; its answer is the method's. */
	private write<T>(fn: () => T): T {
		let out: T | undefined;
		this.doc.transact(() => {
			out = fn();
		}, LOCAL);
		return out as T;
	}

	private live(root: unknown, id: string): YEntry | undefined {
		if (!(root instanceof Y.Map)) return undefined;
		const entry = root.get(id);
		return entry instanceof Y.Map && entry.get('deleted') !== true ? (entry as YEntry) : undefined;
	}

	private property(id: string): YEntry | undefined {
		return id === TITLE ? undefined : this.live(this.props, id);
	}

	private option(propId: string, optionId: string): YEntry | undefined {
		const prop = this.property(propId);
		return prop === undefined ? undefined : this.live(prop.get('options'), optionId);
	}

	/** Place entry `id` of `root` after `after` (null: first) among `among` (absent: every live entry of `root`); false when
	 * it stands there already or `after` is none. */
	private move(root: unknown, id: string, after: string | null, among?: ReturnType<typeof liveEntries>): boolean {
		const entries = (among ?? liveEntries(root)).filter((e) => !(root === this.props && e.id === TITLE));
		const entry = entries.find((e) => e.id === id);
		if (entry === undefined || after === id) return false;
		if (standsAfter(entries.map((e) => e.id), id, after)) return false;
		const others = entries.filter((e) => e.id !== id);
		if (after !== null && !others.some((e) => e.id === after)) return false;
		return this.write(() => {
			const key = keyAfter(others, after, (eid, pos) => others.find((e) => e.id === eid)?.map.set('pos', pos));
			if (key === undefined) return false;
			entry.map.set('pos', key);
			return true;
		});
	}

	private writeOptions(prop: YEntry, names: StatusNames): void {
		const options = child(prop, 'options');
		const keys = drawKeys(null, null, STATUS_GROUPS.length);
		STATUS_GROUPS.forEach((group, i) => {
			const option = new Y.Map<unknown>();
			options.set(newId(), option);
			option.set('name', cut(names[group]));
			option.set('pos', keys[i]);
			option.set('group', group);
			const color = STATUS_COLORS[group];
			if (color !== undefined) option.set('color', color);
		});
	}

	// ---- properties ----

	/** A new property of `type` named `name`, after the property `after` (null: first; absent: last); a status starts with
	 * three options named by `statusNames`. Its id; null past `PROPERTIES_MAX`, when `after` is none, or for a relation,
	 * which `addRelation` makes. */
	addProperty(input: { type: PropertyType; name: string; after?: string | null; statusNames?: StatusNames }): string | null {
		if (input.type === 'relation') return null;
		const entries = this.placeable(input.after);
		if (entries === null) return null;
		return this.write(() => {
			const { id, prop } = this.insertProperty(entries, input.after, input.type, input.name);
			if (input.type === 'status' && input.statusNames !== undefined) this.writeOptions(prop, input.statusNames);
			// a button's map of steps stands from the start, so two members' first steps land in one map (D-071)
			if (input.type === 'button') prop.set(STEPS, new Y.Map<unknown>());
			return id;
		});
	}

	/** A new relation to the database whose page is `target` (D-055), named `name`, after the property `after` (null:
	 * first; absent: last); with `mirror`, the other side of that database's relation `mirror`, which holds no value of
	 * its own. Its id; null past `PROPERTIES_MAX`, when `after` is none, or for a target or a mirror the shape does not
	 * write. */
	addRelation(input: { target: string; name: string; after?: string | null; mirror?: string }): string | null {
		if (!validPageId(input.target) || (input.mirror !== undefined && !validId(input.mirror))) return null;
		const entries = this.placeable(input.after);
		if (entries === null) return null;
		return this.write(() => {
			const { id, prop } = this.insertProperty(entries, input.after, 'relation', input.name);
			prop.set('target', input.target);
			if (input.mirror !== undefined) prop.set('mirror', input.mirror);
			return id;
		});
	}

	/** The live properties a new one is placed among; null past `PROPERTIES_MAX` or when `after` is none of them. */
	private placeable(after: string | null | undefined): ReturnType<typeof liveEntries> | null {
		const entries = liveEntries(this.props).filter((e) => e.id !== TITLE);
		if (entries.length >= PROPERTIES_MAX) return null;
		return typeof after === 'string' && !entries.some((e) => e.id === after) ? null : entries;
	}

	/** Write a new property among `entries` after `after`. Call inside `write`. */
	private insertProperty(
		entries: ReturnType<typeof liveEntries>,
		after: string | null | undefined,
		type: PropertyType,
		name: string
	): { id: string; prop: YEntry } {
		const key = keyAfter(entries, after, (eid, pos) => entries.find((e) => e.id === eid)?.map.set('pos', pos));
		const id = newId();
		const prop = new Y.Map<unknown>();
		this.props.set(id, prop);
		prop.set('name', cut(name));
		prop.set('type', type);
		prop.set('pos', key);
		return { id, prop };
	}

	/** Rename property `id`, or the title's column (`title`). */
	renameProperty(id: string, name: string): boolean {
		const next = cut(name);
		if (id === TITLE) {
			if (readDatabase(this.doc).titleName === next) return false;
			return this.write(() => {
				const entry = child(this.props, TITLE);
				put(entry, 'deleted', undefined);
				put(entry, 'name', next);
				return true;
			});
		}
		const prop = this.property(id);
		if (prop === undefined || prop.get('name') === next) return false;
		return this.write(() => put(prop, 'name', next));
	}

	/** Change property `id`'s type. No row is written (D-052): values the new type cannot read show empty and are
	 * kept, and so are its options and format, so changing back brings all back. A status with no option left gets
	 * three named by `statusNames`. Refused to or from a relation: one needs the database it points at, and is made by
	 * `addRelation`; and to or from a button, whose steps no other type reads (D-071). */
	setType(id: string, type: PropertyType, statusNames?: StatusNames): boolean {
		const prop = this.property(id);
		if (prop === undefined || prop.get('type') === type) return false;
		if (type === 'relation' || prop.get('type') === 'relation') return false;
		// a button's steps mean nothing to another type, and a value nothing to a button (D-071)
		if (type === 'button' || prop.get('type') === 'button') return false;
		return this.write(() => {
			prop.set('type', type);
			if (type === 'status' && statusNames !== undefined && liveEntries(prop.get('options')).length === 0) this.writeOptions(prop, statusNames);
			return true;
		});
	}

	/** Set a number's format; null: plain. */
	setFormat(id: string, format: NumberFormat | null): boolean {
		const prop = this.property(id);
		if (prop === undefined || (prop.get('format') ?? null) === format) return false;
		return this.write(() => put(prop, 'format', format ?? undefined));
	}

	/** Set formula `id`'s text, as stored (`prop("#<id>")`, `toStored`); blank text: none. False for no formula, a text
	 * past `FORMULA_MAX` or the text it holds already. */
	setExpr(id: string, stored: string): boolean {
		const prop = this.property(id);
		if (prop === undefined || prop.get('type') !== 'formula' || stored.length > FORMULA_MAX) return false;
		const next = stored.trim() === '' ? undefined : stored;
		if (next === undefined ? !prop.has('expr') : prop.get('expr') === next) return false;
		return this.write(() => put(prop, 'expr', next));
	}

	/** Set rollup `id`'s settings (D-061), one step: the relation of this database it reads, the property of the related
	 * database (or `title`) and what it works out; a key left out stays as it is. False for no rollup, an id in no
	 * shape, a calculation that is none, or settings it holds already. */
	setRollup(id: string, input: { relation?: string; of?: string; rollup?: RollupCalc }): boolean {
		const prop = this.property(id);
		if (prop === undefined || prop.get('type') !== 'rollup') return false;
		const { relation, of, rollup } = input;
		if ((relation !== undefined && !validId(relation)) || (of !== undefined && !validId(of))) return false;
		if (rollup !== undefined && !ROLLUP_CALCS.includes(rollup)) return false;
		const next: Array<[string, string | undefined]> = [
			['relation', relation],
			['of', of],
			['calc', rollup]
		];
		const changes = next.filter(([key, value]) => value !== undefined && prop.get(key) !== value);
		if (changes.length === 0) return false;
		return this.write(() => {
			for (const [key, value] of changes) put(prop, key, value);
			return true;
		});
	}

	/** Set a row number's prefix (D-058), as `cleanPrefix` leaves it; empty: none. Kept through a change of type, as a
	 * format is. */
	setPrefix(id: string, prefix: string): boolean {
		const prop = this.property(id);
		const next = cleanPrefix(prefix);
		if (prop === undefined || (prop.get('prefix') ?? '') === next) return false;
		return this.write(() => put(prop, 'prefix', next === '' ? undefined : next));
	}

	/** Delete property `id`: marked, its values left in the rows and the views left pointing at it. */
	deleteProperty(id: string): boolean {
		const prop = this.property(id);
		if (prop === undefined) return false;
		return this.write(() => put(prop, 'deleted', true));
	}

	/** Bring back property `id`, deleted: what its deletion's *Undo* does where no undo of this document's runs (the
	 * other side of a relation, deleted from the database it points from). False when it is none or stands. */
	restoreProperty(id: string): boolean {
		const prop = this.props.get(id);
		if (!(prop instanceof Y.Map) || prop.get('deleted') !== true) return false;
		return this.write(() => {
			prop.delete('deleted');
			return true;
		});
	}

	/** A copy of property `id` named `name` right after it: its type, format, prefix and live options (their ids kept, as
	 * they are the property's own), a relation's target and the relation its other side reads, a formula's text, a
	 * rollup's settings, its group on a row's page right after it and how it hides there (D-070), no values. Its id; null
	 * when there is none or past `PROPERTIES_MAX`. */
	duplicateProperty(id: string, name: string): string | null {
		const source = this.property(id);
		const entries = this.placeable(id);
		if (source === undefined || entries === null) return null;
		return this.write(() => {
			const { id: added, prop: copy } = this.insertProperty(entries, id, source.get('type') as PropertyType, name);
			for (const key of ['format', 'prefix', 'target', 'mirror', 'expr', 'relation', 'of', 'calc', 'label', 'color', PLACE_KEY, HIDE_KEY]) {
				const v = source.get(key);
				if (v !== undefined) copy.set(key, v);
			}
			// a button's steps, copied whole (D-071)
			if (source.get('type') === 'button') copy.set(STEPS, copySteps(source.get(STEPS)));
			this.keyAfterSource(id, added);
			const live = liveEntries(source.get('options'));
			if (live.length === 0) return added;
			const options = child(copy, 'options');
			for (const { id: oid, map } of live) {
				const option = new Y.Map<unknown>();
				options.set(oid, option);
				for (const key of ['name', 'pos', 'color', 'group']) {
					const v = map.get(key);
					if (v !== undefined) option.set(key, v);
				}
			}
			return added;
		});
	}

	/** Place property `id` after `after` (null: first). */
	moveProperty(id: string, after: string | null): boolean {
		return id !== TITLE && this.move(this.props, id, after);
	}

	// ---- options ----

	/** A new option of property `propId` at the end of its options; a status's in `group` (absent: `todo`). Its id;
	 * null when the property keeps no options or past `OPTIONS_MAX`. */
	addOption(propId: string, name: string, color?: string, group?: StatusGroup): string | null {
		const prop = this.property(propId);
		if (prop === undefined || !OPTION_TYPES.has(prop.get('type') as PropertyType)) return null;
		const entries = liveEntries(prop.get('options'));
		if (entries.length >= OPTIONS_MAX) return null;
		return this.write(() => {
			const key = keyAfter(entries, undefined, (eid, pos) => entries.find((e) => e.id === eid)?.map.set('pos', pos));
			const id = newId();
			const option = new Y.Map<unknown>();
			child(prop, 'options').set(id, option);
			option.set('name', cut(name));
			option.set('pos', key);
			if (color !== undefined && COLOR_NAMES.includes(color)) option.set('color', color);
			if (prop.get('type') === 'status') option.set('group', group ?? 'todo');
			return id;
		});
	}

	renameOption(propId: string, optionId: string, name: string): boolean {
		const option = this.option(propId, optionId);
		if (option === undefined || option.get('name') === cut(name)) return false;
		return this.write(() => put(option, 'name', cut(name)));
	}

	/** Set an option's colour, a name of the editor's colours; null: the default one. */
	recolorOption(propId: string, optionId: string, color: string | null): boolean {
		const option = this.option(propId, optionId);
		if (option === undefined || (color !== null && !COLOR_NAMES.includes(color))) return false;
		if ((option.get('color') ?? null) === color) return false;
		return this.write(() => put(option, 'color', color ?? undefined));
	}

	moveOption(propId: string, optionId: string, after: string | null): boolean {
		const prop = this.property(propId);
		return prop !== undefined && this.move(prop.get('options'), optionId, after);
	}

	setOptionGroup(propId: string, optionId: string, group: StatusGroup): boolean {
		const option = this.option(propId, optionId);
		if (option === undefined || option.get('group') === group) return false;
		return this.write(() => put(option, 'group', group));
	}

	/** Delete an option: marked; the rows keep its id, read as no value until an undo brings it back. */
	deleteOption(propId: string, optionId: string): boolean {
		const option = this.option(propId, optionId);
		if (option === undefined) return false;
		return this.write(() => put(option, 'deleted', true));
	}

	// ---- views ----

	/** This place's live views, in order. */
	private placed(): ReturnType<typeof liveEntries> {
		return placeEntries(this.views, this.set);
	}

	/** View `viewId`'s entry, one of this place's, written first when it is the table read while the place has no view
	 * standing. Call inside `write`. */
	private viewEntry(viewId: string): YEntry | undefined {
		const placed = this.placed();
		const own = placed.find((e) => e.id === viewId);
		if (own !== undefined) return own.map;
		if (placed.length > 0 || viewId !== defaultViewId(this.views, this.set)) return undefined;
		const made = new Y.Map<unknown>();
		this.views.set(viewId, made);
		made.set('kind', 'table');
		made.set('name', '');
		made.set('pos', drawKeys(null, null, 1)[0]);
		if (this.set !== undefined) made.set('set', this.set);
		return made;
	}

	/** Whether one more view fits: this place's and the database's limits. */
	private roomForView(database: Database): boolean {
		return database.views.length < VIEWS_MAX && liveEntries(this.views).length < VIEWS_ALL_MAX;
	}

	/** The database as this place shows it now, and view `viewId` of it. */
	private shown(viewId: string): { database: Database; view: View } | undefined {
		const database = viewsOf(readDatabase(this.doc), this.set);
		const view = database.views.find((v) => v.id === viewId);
		return view === undefined ? undefined : { database, view };
	}

	/** A new view of this place, of `kind` named `name`, after the view `after` (absent: last). The table shown while no
	 * view stands is written first, so it stays. Its id; null past the limits or when `after` is none. */
	addView(kind: ViewKind, name: string, after?: string): string | null {
		const database = viewsOf(readDatabase(this.doc), this.set);
		if (!this.roomForView(database)) return null;
		if (after !== undefined && !database.views.some((v) => v.id === after)) return null;
		return this.write(() => {
			const first = database.views[0];
			if (this.placed().length === 0) this.viewEntry(first.id);
			const entries = this.placed();
			const key = keyAfter(entries, after, (eid, pos) => entries.find((e) => e.id === eid)?.map.set('pos', pos));
			const id = newId();
			const view = new Y.Map<unknown>();
			this.views.set(id, view);
			view.set('kind', kind);
			view.set('name', cut(name));
			view.set('pos', key);
			if (this.set !== undefined) view.set('set', this.set);
			if (kind === 'chart') child(view, 'chart');
			return id;
		});
	}

	renameView(viewId: string, name: string): boolean {
		const shown = this.shown(viewId);
		if (shown === undefined || shown.view.name === cut(name)) return false;
		return this.write(() => {
			const view = this.viewEntry(viewId);
			return view !== undefined && put(view, 'name', cut(name));
		});
	}

	setKind(viewId: string, kind: ViewKind): boolean {
		const shown = this.shown(viewId);
		if (shown === undefined || shown.view.kind === kind) return false;
		return this.write(() => {
			const view = this.viewEntry(viewId);
			if (view !== undefined && kind === 'chart') child(view, 'chart');
			return view !== undefined && put(view, 'kind', kind);
		});
	}

	/** A copy of view `viewId` named `name` right after it, in its place, every setting with it. Its id; null when there
	 * is none or past the limits. */
	duplicateView(viewId: string, name: string): string | null {
		const shown = this.shown(viewId);
		if (shown === undefined || !this.roomForView(shown.database)) return null;
		return this.write(() => {
			const source = this.viewEntry(viewId);
			if (source === undefined) return null;
			const entries = this.placed();
			const key = keyAfter(entries, viewId, (eid, pos) => entries.find((e) => e.id === eid)?.map.set('pos', pos));
			const id = newId();
			const view = new Y.Map<unknown>();
			this.views.set(id, view);
			source.forEach((value: unknown, k: string) => {
				if (k === 'pos' || k === 'name' || k === 'cols') return;
				// a map of the source cannot stand in two places: a chart's (D-066) and a form's (D-067) are copied whole
				view.set(k, value instanceof Y.Map ? copyMap(value as YEntry) : value);
			});
			view.set('name', cut(name));
			view.set('pos', key);
			const cols = source.get('cols');
			if (cols instanceof Y.Map) {
				const copy = child(view, 'cols');
				cols.forEach((settings: unknown, prop: string) => {
					if (!(settings instanceof Y.Map)) return;
					const c = new Y.Map<unknown>();
					copy.set(prop, c);
					settings.forEach((v: unknown, k: string) => c.set(k, v));
				});
			}
			return id;
		});
	}

	moveView(viewId: string, after: string | null): boolean {
		return this.move(this.views, viewId, after, this.placed());
	}

	/** Delete a view of this place: marked; the last one standing is kept. Two deleted at once by two members leave the
	 * place none, and it shows its table again. */
	deleteView(viewId: string): boolean {
		const placed = this.placed();
		const view = placed.find((e) => e.id === viewId);
		if (view === undefined || placed.length <= 1) return false;
		return this.write(() => put(view.map, 'deleted', true));
	}

	// ---- columns ----

	/** Change the settings of column `prop` of view `viewId` by `fn`, when `differs` says the view shows otherwise. */
	private column(
		viewId: string,
		prop: string,
		differs: (c: Column) => boolean,
		fn: (settings: YEntry) => boolean
	): boolean {
		const shown = this.shown(viewId);
		const column = shown?.view.columns.find((c) => c.prop === prop);
		if (column === undefined || !differs(column)) return false;
		return this.write(() => {
			const view = this.viewEntry(viewId);
			return view !== undefined && fn(child(child(view, 'cols'), prop));
		});
	}

	/** Place column `prop` of view `viewId` after column `after` (null: first), in this view alone. */
	moveColumn(viewId: string, prop: string, after: string | null): boolean {
		const shown = this.shown(viewId);
		if (shown === undefined) return false;
		const order = shown.view.columns.map((c) => c.prop);
		if (!order.includes(prop) || after === prop || (after !== null && !order.includes(after))) return false;
		if (standsAfter(order, prop, after)) return false;
		return this.write(() => {
			const view = this.viewEntry(viewId);
			if (view === undefined) return false;
			const cols = child(view, 'cols');
			const props = new Map(liveEntries(this.props).map((e) => [e.id, e.pos]));
			const keyOf = (id: string): string => {
				const s = cols.get(id);
				const own = s instanceof Y.Map ? s.get('pos') : undefined;
				return typeof own === 'string' && own !== '' ? own : id === TITLE ? '' : (props.get(id) ?? '');
			};
			const others: Keyed[] = order.filter((id) => id !== prop).map((id) => ({ id, pos: keyOf(id) }));
			const key = keyAfter(others, after, (id, pos) => child(cols, id).set('pos', pos));
			if (key === undefined) return false;
			child(cols, prop).set('pos', key);
			return true;
		});
	}

	/** Hide or show column `prop` in view `viewId`; the title always shows. */
	setHidden(viewId: string, prop: string, hidden: boolean): boolean {
		if (prop === TITLE) return false;
		return this.column(viewId, prop, (c) => c.hidden !== hidden, (s) => put(s, 'hidden', hidden ? true : undefined));
	}

	/** Set column `prop`'s width in pixels, kept within 60 to 1200; null: the default one. */
	setWidth(viewId: string, prop: string, width: number | null): boolean {
		const next = width === null || !Number.isFinite(width) ? undefined : Math.min(WIDTH_MAX, Math.max(WIDTH_MIN, Math.round(width)));
		return this.column(viewId, prop, (c) => c.width !== next, (s) => put(s, 'width', next));
	}

	setWrap(viewId: string, prop: string, wrap: boolean): boolean {
		return this.column(viewId, prop, (c) => c.wrap !== wrap, (s) => put(s, 'wrap', wrap ? true : undefined));
	}

	/** Set column `prop`'s calculation, one its type takes; null: none. */
	setCalc(viewId: string, prop: string, calc: Calc | null): boolean {
		const field = fieldOf(readDatabase(this.doc), prop);
		if (field === undefined || (calc !== null && !calcsFor(field).includes(calc))) return false;
		return this.column(viewId, prop, (c) => (c.calc ?? null) !== calc, (s) => put(s, 'calc', calc ?? undefined));
	}

	// ---- grouping, filters, sorts ----

	/** Group view `viewId` by property `prop`, one of a type grouped by; null: by nothing (a board still falls back to
	 * its first status, then select). */
	setGroup(viewId: string, prop: string | null): boolean {
		const shown = this.shown(viewId);
		if (shown === undefined) return false;
		if (prop !== null) {
			const p = shown.database.properties.find((x) => x.id === prop);
			if (p === undefined || !asSeen(p).some((f) => f.type !== 'title' && GROUPED_TYPES.has(f.type))) return false;
		}
		const stored = this.live(this.views, viewId)?.get('group');
		if ((stored ?? null) === prop) return false;
		return this.write(() => {
			const view = this.viewEntry(viewId);
			if (view === undefined) return false;
			// the groups are by something else now: what they were by, and the ones hidden, go with it (D-072)
			const keys = settingKeys('group');
			put(view, keys.by, undefined);
			put(view, keys.step, undefined);
			dropHidden(view, 'group');
			// grouped by nothing, or by what the groups within were by: the second level goes whole
			if (prop === null || view.get('subgroup') === prop) dropLevel(view, 'subgroup');
			return put(view, 'group', prop ?? undefined);
		});
	}

	/** Lay view `viewId`'s calendar by property `prop`, a date one. Kept whatever kind the view is turned into. */
	setDate(viewId: string, prop: string): boolean {
		const shown = this.shown(viewId);
		const dated = shown?.database.properties.some((p) => p.id === prop && asSeen(p).some((f) => f.type === 'date')) === true;
		if (shown === undefined || !dated) return false;
		if (this.live(this.views, viewId)?.get('date') === prop) return false;
		return this.write(() => {
			const view = this.viewEntry(viewId);
			return view !== undefined && put(view, 'date', prop);
		});
	}

	/** What view `viewId`'s cards preview (D-062): `NO_COVER`, the id of a property that shows files or may, or null for each row's page. Kept
	 * whatever kind the view is turned into. */
	setCover(viewId: string, cover: string | null): boolean {
		const shown = this.shown(viewId);
		const fits = cover === null || cover === NO_COVER || shown?.database.properties.some((p) => p.id === cover && asSeen(p).some((f) => f.type === 'files')) === true;
		if (shown === undefined || !fits || (shown.view.cover ?? null) === cover) return false;
		return this.write(() => {
			const view = this.viewEntry(viewId);
			return view !== undefined && put(view, 'cover', cover ?? undefined);
		});
	}

	/** View `viewId`'s card size; null: medium. */
	setCard(viewId: string, card: CardSize | null): boolean {
		const shown = this.shown(viewId);
		if (shown === undefined || (shown.view.card ?? null) === card) return false;
		return this.write(() => {
			const view = this.viewEntry(viewId);
			return view !== undefined && put(view, 'card', card ?? undefined);
		});
	}

	// ---- a timeline (D-063): kept whatever kind the view is turned into ----

	/** Where view `viewId`'s bars end when a date holds no end of its own: a second date property, not the view's date;
	 * null: none. */
	setDateEnd(viewId: string, prop: string | null): boolean {
		const shown = this.shown(viewId);
		const dated = prop === null || (prop !== shown?.view.date && shown?.database.properties.some((p) => p.id === prop && asSeen(p).some((f) => f.type === 'date')) === true);
		if (shown === undefined || !dated || (shown.view.dateEnd ?? null) === prop) return false;
		return this.write(() => {
			const view = this.viewEntry(viewId);
			return view !== undefined && put(view, 'dateEnd', prop ?? undefined);
		});
	}

	/** View `viewId`'s scale for everyone; null: month. */
	setScale(viewId: string, scale: TimelineScale | null): boolean {
		const shown = this.shown(viewId);
		if (shown === undefined || (shown.view.scale ?? null) === scale) return false;
		return this.write(() => {
			const view = this.viewEntry(viewId);
			return view !== undefined && put(view, 'scale', scale ?? undefined);
		});
	}

	/** Whether view `viewId` shows its table at the left. */
	setSideShown(viewId: string, shown: boolean): boolean {
		const now = this.shown(viewId);
		if (now === undefined || (now.view.noSide !== true) === shown) return false;
		return this.write(() => {
			const view = this.viewEntry(viewId);
			return view !== undefined && put(view, 'noSide', shown ? undefined : true);
		});
	}

	/** Whether property `prop` has a column in view `viewId`'s table at the left; the title always has. */
	setSideColumn(viewId: string, prop: string, side: boolean): boolean {
		if (prop === TITLE) return false;
		return this.column(viewId, prop, (c) => (c.side === true) !== side, (s) => put(s, 'side', side ? true : undefined));
	}

	/** One setting of view `viewId`'s chart (D-066): `value` under `key`, or the key deleted for null, its default. Each
	 * key is its own write, so two members changing two settings at once keep both. A value that does not fit the key, or a
	 * property that does not stand, is refused. Kept whatever kind the view is turned into. */
	setChart<K extends ChartKey>(viewId: string, key: K, value: NonNullable<ChartStored[K]> | null): boolean {
		const shown = this.shown(viewId);
		if (shown === undefined || (value !== null && !chartValueFits(key, value))) return false;
		const property = key === 'x' || key === 'y' || key === 'series';
		if (property && value !== null && !shown.database.properties.some((p) => p.id === value)) return false;
		if ((shown.view.chart?.[key] ?? null) === value) return false;
		return this.write(() => {
			const view = this.viewEntry(viewId);
			return view !== undefined && put(child(view, 'chart'), key, value ?? undefined);
		});
	}

	setHideEmpty(viewId: string, hideEmpty: boolean): boolean {
		const shown = this.shown(viewId);
		if (shown === undefined || shown.view.hideEmpty === hideEmpty) return false;
		return this.write(() => {
			const view = this.viewEntry(viewId);
			return view !== undefined && put(view, 'hideEmpty', hideEmpty ? true : undefined);
		});
	}

	// ---- how a view groups (D-072) ----

	/** The property view `viewId` groups by at `level`, as stored (a formula as every type its result may take). */
	private groupedBy(viewId: string, level: LevelKey): Field[] | undefined {
		const shown = this.shown(viewId);
		const prop = level === 'group' ? shown?.view.group : shown?.view.subgroup;
		const p = prop === undefined ? undefined : shown?.database.properties.find((x) => x.id === prop);
		return p === undefined ? undefined : asSeen(p);
	}

	/** Write `value` under `key` of view `viewId`, and with `rekey` drop the groups hidden at `level` the old way. */
	private groupSetting(viewId: string, key: string, value: unknown, level: LevelKey, rekey: boolean): boolean {
		if ((this.live(this.views, viewId)?.get(key) ?? undefined) === (value ?? undefined)) return false;
		return this.write(() => {
			const view = this.viewEntry(viewId);
			if (view === undefined) return false;
			if (rekey) dropHidden(view, level);
			return put(view, key, value ?? undefined);
		});
	}

	/** Group the groups of view `viewId` by property `prop` within each (D-072); null: by nothing. Refused while the
	 * view groups by nothing, for the property it groups by, and for one of no type grouped by. What the groups within
	 * were by, and the ones hidden, go with a change. */
	setSubgroup(viewId: string, prop: string | null): boolean {
		const shown = this.shown(viewId);
		if (shown?.view.group === undefined || prop === shown.view.group) return false;
		if (prop !== null) {
			const p = shown.database.properties.find((x) => x.id === prop);
			if (p === undefined || !asSeen(p).some((f) => f.type !== 'title' && GROUPED_TYPES.has(f.type))) return false;
		}
		if ((this.live(this.views, viewId)?.get('subgroup') ?? null) === prop) return false;
		return this.write(() => {
			const view = this.viewEntry(viewId);
			if (view === undefined) return false;
			if (prop === null) {
				dropLevel(view, 'subgroup');
				return true;
			}
			const keys = settingKeys('subgroup');
			put(view, keys.by, undefined);
			put(view, keys.step, undefined);
			dropHidden(view, 'subgroup');
			return put(view, 'subgroup', prop);
		});
	}

	/** What view `viewId`'s groups at `level` are by beyond the property: a date's unit or *Relative*, a text's first
	 * letter, a status's group; null for the default. Refused when it fits no type the property may be seen as. The
	 * groups hidden the old way go in the same step. */
	setGroupBy(viewId: string, by: GroupBy | null, level: LevelKey = 'group'): boolean {
		const seen = this.groupedBy(viewId, level);
		if (seen === undefined || (by !== null && !seen.some((f) => byFits(f, by)))) return false;
		return this.groupSetting(viewId, settingKeys(level).by, by, level, true);
	}

	/** The size of view `viewId`'s number ranges at `level`; null: by value. The groups hidden the old way go with it. */
	setGroupStep(viewId: string, step: GroupStep | null, level: LevelKey = 'group'): boolean {
		const seen = this.groupedBy(viewId, level);
		if (seen === undefined || (step !== null && !seen.some((f) => f.type === 'number'))) return false;
		return this.groupSetting(viewId, settingKeys(level).step, step, level, true);
	}

	/** The order of view `viewId`'s groups at `level`; null: the default. */
	setGroupSort(viewId: string, sort: GroupSort | null, level: LevelKey = 'group'): boolean {
		if (this.groupedBy(viewId, level) === undefined) return false;
		return this.groupSetting(viewId, settingKeys(level).sort, sort, level, false);
	}

	/** Hide group `key` of view `viewId` at `level`, or show it again: one key a group, so two members hiding two groups
	 * keep both. */
	setGroupHidden(viewId: string, key: string, hidden: boolean, level: LevelKey = 'group'): boolean {
		if (this.groupedBy(viewId, level) === undefined) return false;
		return this.groupSetting(viewId, settingKeys(level).hide + key, hidden ? true : null, level, false);
	}

	/** *Save for everyone* (D-054): view `viewId`'s filters and sorts replaced by the member's, kept within the shape's
	 * limits, as one edit; nothing written when they are the view's already. */
	saveFilters(viewId: string, filter: Filter | null, sorts: readonly Sort[]): boolean {
		if (this.shown(viewId) === undefined) return false;
		const nextFilter = cleanFilter(filter, null);
		const nextSorts = cleanSorts(sorts, null);
		const own = this.live(this.views, viewId);
		const storedFilter = own?.get('filter');
		const storedSorts = own?.get('sorts');
		const same = sameJson(storedFilter ?? null, nextFilter) && sameJson(Array.isArray(storedSorts) ? storedSorts : [], nextSorts);
		if (same) return false;
		return this.write(() => {
			const view = this.viewEntry(viewId);
			if (view === undefined) return false;
			if (nextFilter === null) view.delete('filter');
			else view.set('filter', nextFilter);
			if (nextSorts.length === 0) view.delete('sorts');
			else view.set('sorts', nextSorts);
			return true;
		});
	}

	// ---- sub-items (D-064) ----

	/** Every live view of every place hides `props`; a place of this edit showing no view of its own writes its table
	 * first, so it hides them too. Call inside `write`. */
	private hideEverywhere(props: readonly string[]): void {
		if (this.placed().length === 0) this.viewEntry(defaultViewId(this.views, this.set));
		for (const { map } of liveEntries(this.views)) {
			const cols = child(map, 'cols');
			for (const prop of props) put(child(cols, prop), 'hidden', true);
		}
	}

	/** Whether sub-items are on in this database, whose page is `self`. */
	private subItemsOn(self: string): boolean {
		return parentProperty(readDatabase(this.doc), self) !== undefined;
	}

	/** Sub-items on with a new pair, one step: the relation *Parent item* of this database (page `self`) to itself with
	 * the role `parent`, its other side *Sub-items*, both last and hidden in every view. The parent's id; null when they
	 * are on already or two more properties do not fit. */
	turnOnSubItems(self: string, names: { parent: string; children: string }): string | null {
		if (!validPageId(self) || this.subItemsOn(self)) return null;
		const entries = this.placeable(undefined);
		if (entries === null || entries.length + 2 > PROPERTIES_MAX) return null;
		return this.write(() => {
			const { id: parent, prop } = this.insertProperty(entries, undefined, 'relation', names.parent);
			prop.set('target', self);
			prop.set('role', 'parent');
			const now = liveEntries(this.props).filter((e) => e.id !== TITLE);
			const { id: children, prop: side } = this.insertProperty(now, undefined, 'relation', names.children);
			side.set('target', self);
			side.set('mirror', parent);
			this.hideEverywhere([parent, children]);
			return parent;
		});
	}

	/** Sub-items on over the relation `prop` standing: one of this database (page `self`) to itself that holds its value.
	 * False when it is none or they are on already. */
	useAsParent(self: string, prop: string): boolean {
		const database = readDatabase(this.doc);
		const entry = this.property(prop);
		if (entry === undefined || this.subItemsOn(self) || !parentCandidates(database, self).some((p) => p.id === prop)) return false;
		return this.write(() => put(entry, 'role', 'parent'));
	}

	/** Sub-items off, one step: no relation of this database (page `self`) keeps the role, the properties staying; or,
	 * `drop`, the relation saying the parent and its other sides here deleted with it, as deleting a property is, the role
	 * kept on it, so an undo brings sub-items back whole. The names of what was deleted; null when they were off. */
	turnOffSubItems(self: string, drop: boolean): string[] | null {
		const database = readDatabase(this.doc);
		const parent = parentProperty(database, self);
		if (parent === undefined) return null;
		const sides = database.properties.filter((p) => p.type === 'relation' && p.mirror === parent.id && p.target === self);
		return this.write(() => {
			for (const p of database.properties) {
				const entry = this.property(p.id);
				if (entry === undefined || p.role !== 'parent' || (drop && p.id === parent.id)) continue;
				entry.delete('role');
			}
			if (!drop) return [];
			for (const p of [parent, ...sides]) {
				const entry = this.property(p.id);
				if (entry !== undefined) put(entry, 'deleted', true);
			}
			return [parent.name, ...sides.map((p) => p.name)];
		});
	}

	/** How view `viewId` shows sub-items; null: nested. */
	setSub(viewId: string, sub: SubMode | null): boolean {
		const shown = this.shown(viewId);
		if (shown === undefined || (shown.view.sub ?? null) === sub || (sub !== null && !SUB_MODES.includes(sub))) return false;
		return this.write(() => {
			const view = this.viewEntry(viewId);
			return view !== undefined && put(view, 'sub', sub ?? undefined);
		});
	}

	/** *Progress*, one step: a rollup over *Sub-items* of this database (page `self`) working out the share done by the
	 * property that says it (`doneField`), a checkbox named `names.done` made first when none does. Its id; null when
	 * sub-items are off, their other side does not stand, such a rollup stands already, or the properties do not fit. */
	addProgress(self: string, names: { progress: string; done: string }): string | null {
		const database = readDatabase(this.doc);
		const parent = parentProperty(database, self);
		const children = parent === undefined ? undefined : childrenProperty(database, parent);
		if (children === undefined || progressOf(database, children.id) !== undefined) return null;
		const done = doneField(database);
		const entries = this.placeable(undefined);
		if (entries === null || entries.length + (done === undefined ? 2 : 1) > PROPERTIES_MAX) return null;
		return this.write(() => {
			let of = done?.id;
			if (of === undefined) of = this.insertProperty(entries, undefined, 'checkbox', names.done).id;
			const now = liveEntries(this.props).filter((e) => e.id !== TITLE);
			const { id, prop } = this.insertProperty(now, undefined, 'rollup', names.progress);
			prop.set('relation', children.id);
			prop.set('of', of);
			prop.set('calc', 'percent_done');
			return id;
		});
	}

	// ---- dependencies (D-065) ----

	/** Dependencies on with a new pair, one step: the relation *Blocked by* of this database (page `self`) to itself with
	 * the role `blocked_by`, its other side *Blocking*, both last and hidden in every view. The relation's id; null when
	 * they are on already or two more properties do not fit. */
	turnOnDependencies(self: string, names: { blockedBy: string; blocking: string }): string | null {
		if (!validPageId(self) || blockedByProperty(readDatabase(this.doc), self) !== undefined) return null;
		const entries = this.placeable(undefined);
		if (entries === null || entries.length + 2 > PROPERTIES_MAX) return null;
		return this.write(() => {
			const { id: held, prop } = this.insertProperty(entries, undefined, 'relation', names.blockedBy);
			prop.set('target', self);
			prop.set('role', 'blocked_by');
			const now = liveEntries(this.props).filter((e) => e.id !== TITLE);
			const { id: blocking, prop: side } = this.insertProperty(now, undefined, 'relation', names.blocking);
			side.set('target', self);
			side.set('mirror', held);
			this.hideEverywhere([held, blocking]);
			return held;
		});
	}

	/** Dependencies on over the relation `prop` standing: one of this database (page `self`) to itself that holds its
	 * value and carries no role. False when it is none or they are on already. */
	useAsBlockedBy(self: string, prop: string): boolean {
		const database = readDatabase(this.doc);
		const entry = this.property(prop);
		if (entry === undefined || blockedByProperty(database, self) !== undefined || !blockedByCandidates(database, self).some((p) => p.id === prop)) return false;
		return this.write(() => put(entry, 'role', 'blocked_by'));
	}

	/** Dependencies off, one step: no relation of this database (page `self`) keeps the role, the properties and the
	 * links staying; or, `drop`, the relation and its other sides here deleted with it, as deleting a property is, the role
	 * and its settings kept on it, so an undo brings them back whole. The names of what was deleted; null when they were
	 * off. */
	turnOffDependencies(self: string, drop: boolean): string[] | null {
		const database = readDatabase(this.doc);
		const held = blockedByProperty(database, self);
		if (held === undefined) return null;
		const sides = database.properties.filter((p) => p.type === 'relation' && p.mirror === held.id && p.target === self);
		return this.write(() => {
			for (const p of database.properties) {
				const entry = this.property(p.id);
				if (entry === undefined || p.role !== 'blocked_by' || (drop && p.id === held.id)) continue;
				for (const key of ['role', 'shift', 'weekends', 'dates']) entry.delete(key);
			}
			if (!drop) return [];
			for (const p of [held, ...sides]) {
				const entry = this.property(p.id);
				if (entry !== undefined) put(entry, 'deleted', true);
			}
			return [held.name, ...sides.map((p) => p.name)];
		});
	}

	/** The plan's settings, on the relation saying what a row waits for in this database (page `self`), one step: how
	 * what waits moves, whether weekends are skipped, the date property it moves (null: automatic). Only what is given
	 * changes; false when dependencies are off, a value is none of its kind, or nothing would change. */
	setDependencies(self: string, settings: { shift?: DepShift; weekends?: boolean; dates?: string | null }): boolean {
		const held = blockedByProperty(readDatabase(this.doc), self);
		const entry = held === undefined ? undefined : this.property(held.id);
		if (held === undefined || entry === undefined) return false;
		const { shift, weekends, dates } = settings;
		if ((shift !== undefined && !DEP_SHIFTS.includes(shift)) || (dates !== undefined && dates !== null && !validId(dates))) return false;
		const next = depSettings(held);
		const same = (shift === undefined || shift === next.shift) && (weekends === undefined || weekends === next.weekends) && (dates === undefined || (dates ?? undefined) === next.dates);
		if (same) return false;
		return this.write(() => {
			if (shift !== undefined) put(entry, 'shift', shift === 'overlap' ? undefined : shift);
			if (weekends !== undefined) put(entry, 'weekends', weekends ? true : undefined);
			if (dates !== undefined) put(entry, 'dates', dates ?? undefined);
			return true;
		});
	}

	// ---- a form (D-067) and a feed (D-068) ----

	/** The questions of view `viewId`'s form, written first when none is stored: every property it asks by default, in
	 * order, the title required. Call inside `write`. */
	private questions(viewId: string): YEntry | undefined {
		const view = this.viewEntry(viewId);
		if (view === undefined) return undefined;
		const form = child(view, 'form');
		const qs = child(form, 'qs');
		if (readForm(form)?.questions !== null) return qs;
		const asked = formOf(undefined, readDatabase(this.doc)).questions;
		const keys = drawKeys(null, null, asked.length);
		asked.forEach((q, i) => {
			const entry = new Y.Map<unknown>();
			qs.set(q.field.id, entry);
			entry.set('pos', keys[i]);
			if (q.required) entry.set('required', true);
		});
		return qs;
	}

	/** The form of view `viewId` as it asks now, read from the properties as stored. */
	private formShown(viewId: string): ReturnType<typeof formOf> | undefined {
		const shown = this.shown(viewId);
		return shown === undefined ? undefined : formOf(shown.view.form, readDatabase(this.doc));
	}

	/** Set the form's title or description; empty: none (the database's title, no description). */
	setFormText(viewId: string, key: 'title' | 'desc', text: string): boolean {
		const form = this.formShown(viewId);
		const next = text.slice(0, key === 'title' ? NAME_MAX : FORM_DESC_MAX);
		if (form === undefined || form[key] === next) return false;
		return this.write(() => {
			const view = this.viewEntry(viewId);
			return view !== undefined && put(child(view, 'form'), key, next === '' ? undefined : next);
		});
	}

	/** Change what the form asks of property `prop`, one it asks: its words and note (empty: none) and whether it is
	 * required; a key left out stays. */
	setQuestion(viewId: string, prop: string, input: { label?: string; desc?: string; required?: boolean }): boolean {
		const asked = this.formShown(viewId)?.questions.find((q) => q.field.id === prop);
		if (asked === undefined) return false;
		const label = input.label?.slice(0, NAME_MAX);
		const desc = input.desc?.slice(0, FORM_DESC_MAX);
		const changes: Array<[string, unknown]> = [];
		if (label !== undefined && label !== asked.label) changes.push(['label', label === '' ? undefined : label]);
		if (desc !== undefined && desc !== asked.desc) changes.push(['desc', desc === '' ? undefined : desc]);
		if (input.required !== undefined && input.required !== asked.required) changes.push(['required', input.required ? true : undefined]);
		if (changes.length === 0) return false;
		return this.write(() => {
			const entry = this.questions(viewId)?.get(prop);
			if (!(entry instanceof Y.Map)) return false;
			for (const [key, value] of changes) put(entry as YEntry, key, value);
			return true;
		});
	}

	/** Ask property `prop` (or the title) last in the form, one it may ask and does not; a question taken off before
	 * comes back with its words. */
	addQuestion(viewId: string, prop: string): boolean {
		const form = this.formShown(viewId);
		const field = fieldOf(readDatabase(this.doc), prop);
		if (form === undefined || field === undefined || !askable(field) || form.questions.some((q) => q.field.id === prop)) return false;
		return this.write(() => this.askLast(viewId, prop));
	}

	/** Put `prop` last among the questions, taken back if it was taken off. Call inside `write`. */
	private askLast(viewId: string, prop: string): boolean {
		const qs = this.questions(viewId);
		if (qs === undefined) return false;
		const others = liveEntries(qs).filter((e) => e.id !== prop);
		const key = keyAfter(others, undefined, (eid, pos) => others.find((e) => e.id === eid)?.map.set('pos', pos));
		const entry = child(qs, prop);
		put(entry, 'deleted', undefined);
		entry.set('pos', key);
		return true;
	}

	/** A new property of `type` named `name`, last, asked last by the form, one step. Its id; null when it does not fit. */
	newQuestion(viewId: string, type: PropertyType, name: string, statusNames?: StatusNames): string | null {
		const entries = this.placeable(undefined);
		if (type === 'relation' || entries === null || this.shown(viewId) === undefined) return null;
		return this.write(() => {
			const { id, prop } = this.insertProperty(entries, undefined, type, name);
			if (type === 'status' && statusNames !== undefined) this.writeOptions(prop, statusNames);
			this.askLast(viewId, id);
			return id;
		});
	}

	/** Stop asking property `prop`: the question is marked, its words kept, and the property stays. */
	removeQuestion(viewId: string, prop: string): boolean {
		if (this.formShown(viewId)?.questions.some((q) => q.field.id === prop) !== true) return false;
		return this.write(() => {
			const entry = this.questions(viewId)?.get(prop);
			return entry instanceof Y.Map && put(entry as YEntry, 'deleted', true);
		});
	}

	/** Place the question of `prop` after the question of `after` (null: first), among those asked. */
	moveQuestion(viewId: string, prop: string, after: string | null): boolean {
		const order = this.formShown(viewId)?.questions.map((q) => q.field.id);
		if (order === undefined || !order.includes(prop) || after === prop || (after !== null && !order.includes(after))) return false;
		if (standsAfter(order, prop, after)) return false;
		return this.write(() => {
			const qs = this.questions(viewId);
			if (qs === undefined) return false;
			// among the questions asked: one stored and not asked (its property gone) keeps its key
			const asked = new Set(order);
			const others = liveEntries(qs).filter((e) => e.id !== prop && asked.has(e.id));
			const key = keyAfter(others, after, (eid, pos) => others.find((e) => e.id === eid)?.map.set('pos', pos));
			const entry = qs.get(prop);
			if (key === undefined || !(entry instanceof Y.Map)) return false;
			entry.set('pos', key);
			return true;
		});
	}

	/** Whether the timeline `viewId` draws the arrows of dependencies; false when it already does so. */
	setArrows(viewId: string, on: boolean): boolean {
		const shown = this.shown(viewId);
		if (shown === undefined || (shown.view.noDeps !== true) === on) return false;
		return this.write(() => {
			const view = this.viewEntry(viewId);
			return view !== undefined && put(view, 'noDeps', on ? undefined : true);
		});
	}

	/** Whether view `viewId`'s feed hides its pages' text (D-068). */
	setNoBody(viewId: string, noBody: boolean): boolean {
		const shown = this.shown(viewId);
		if (shown === undefined || (shown.view.noBody === true) === noBody) return false;
		return this.write(() => {
			const view = this.viewEntry(viewId);
			return view !== undefined && put(view, 'noBody', noBody ? true : undefined);
		});
	}

	// ---- the default row template ----

	/** The template every *New* starts from (D-060), or none; false when it already is so, or `id` is no page's id. Written
	 * under its own origin: one step of the view's Ctrl+Z, none of the title's. */
	setRowTemplate(id: string | null): boolean {
		if (id !== null && !validPageId(id)) return false;
		const page = this.doc.getMap('page');
		if (id === null ? !page.has(ROW_TEMPLATE_KEY) : page.get(ROW_TEMPLATE_KEY) === id) return false;
		this.doc.transact(() => {
			if (id === null) page.delete(ROW_TEMPLATE_KEY);
			else page.set(ROW_TEMPLATE_KEY, id);
		}, ROW_TEMPLATE);
		return true;
	}

	// ---- the layout of a row's page (D-070) ----

	/** Place property `id` at index `to` of the group `group` of a row's page (`PIN`, `FIRST` or a section's id), among
	 * its others: one step. False when it stands there already, or the group, the property or room among the pinned is
	 * none. */
	placeOnRowPage(id: string, group: string, to: number): boolean {
		if (this.property(id) === undefined) return false;
		const move = layoutMove(readRowLayout(this.doc), readDatabase(this.doc).properties, id, group, to);
		if (move === null) return false;
		return this.write(() => {
			this.writeMove(move.keys, move.place);
			return true;
		});
	}

	private writeMove(keys: ReadonlyMap<string, string>, place: string | undefined): void {
		for (const [pid, pos] of keys) {
			const prop = this.property(pid);
			if (prop === undefined) continue;
			put(prop, ROW_POS_KEY, pos);
			put(prop, PLACE_KEY, place);
		}
	}

	/** A copy `added` of property `source`, in its group already, stands right after it there. Call inside `write`. */
	private keyAfterSource(source: string, added: string): void {
		const layout = readRowLayout(this.doc);
		const properties = readDatabase(this.doc).properties;
		const group = groupOfProperty(groupsOf(layout, properties), source);
		if (group === undefined) return;
		const at = group.fields.filter((f) => f.id !== added).findIndex((f) => f.id === source);
		const move = layoutMove(layout, properties, added, group.id, at + 1);
		if (move !== null) this.writeMove(move.keys, move.place);
	}

	/** How property `id` hides on a row's page; null: always shown. */
	setRowHide(id: string, hide: Hide | null): boolean {
		const prop = this.property(id);
		if (prop === undefined || (prop.get(HIDE_KEY) ?? null) === hide) return false;
		return this.write(() => put(prop, HIDE_KEY, hide ?? undefined));
	}

	private get sections(): Y.Map<unknown> {
		return this.doc.getMap(SECTIONS);
	}

	/** A new section of a row's page named `name`, last. Its id; null past `SECTIONS_MAX`. */
	addSection(name: string): string | null {
		const entries = liveEntries(this.sections);
		if (entries.length >= SECTIONS_MAX) return null;
		return this.write(() => {
			const key = keyAfter(entries, undefined, (eid, pos) => entries.find((e) => e.id === eid)?.map.set('pos', pos));
			const id = newId();
			const made = new Y.Map<unknown>();
			this.sections.set(id, made);
			made.set('name', cut(name));
			made.set('pos', key);
			return id;
		});
	}

	/** Rename section `id`. */
	renameSection(id: string, name: string): boolean {
		const entry = this.live(this.sections, id);
		const next = cut(name);
		if (entry === undefined || (entry.get('name') ?? '') === next) return false;
		return this.write(() => put(entry, 'name', next));
	}

	/** Place section `id` after section `after` (null: first) among those standing, one step: its properties go with it,
	 * their place being its id. False when it stands there already, or either is none. */
	moveSection(id: string, after: string | null): boolean {
		return this.move(this.sections, id, after);
	}

	/** Delete section `id`: marked, as a view is; its properties stand in the first group until an undo brings it back. */
	deleteSection(id: string): boolean {
		const entry = this.live(this.sections, id);
		if (entry === undefined) return false;
		return this.write(() => put(entry, 'deleted', true));
	}

	/** Turn a switch of a row's page on or off: one step of the database's undo, none of the title's. */
	setRowSwitch(which: Switch, on: boolean): boolean {
		const { key, stored } = SWITCHES[which];
		const page = this.doc.getMap('page');
		// the stored value is the one away from the default: `on` is the default for the names and the icons
		const next = on === stored ? stored : undefined;
		if (next === undefined ? !page.has(key) : page.get(key) === next) return false;
		this.doc.transact(() => {
			if (next === undefined) page.delete(key);
			else page.set(key, next);
		}, ROW_LAYOUT);
		return true;
	}

	// ---- automations (D-069) ----

	/** The root of the automations, an entry each, kept and deleted as views are. */
	private get automations(): Y.Map<unknown> {
		return this.doc.getMap(AUTOMATIONS);
	}

	/** A new automation named `name`, last, acting when a row is added and setting `prop` to `to`; its map of sets is made
	 * with it, so two members setting two properties of it at once keep both. Its id; null past `AUTOMATIONS_MAX` or for
	 * an id in no shape. */
	addAutomation(name: string, prop: string, to: SetTo): string | null {
		const entries = liveEntries(this.automations);
		if (entries.length >= AUTOMATIONS_MAX || !validId(prop)) return null;
		return this.write(() => {
			const key = keyAfter(entries, undefined, (eid, pos) => entries.find((e) => e.id === eid)?.map.set('pos', pos));
			const id = newId();
			const made = new Y.Map<unknown>();
			this.automations.set(id, made);
			made.set('name', cut(name));
			made.set('pos', key);
			const sets = new Y.Map<unknown>();
			made.set('sets', sets);
			sets.set(prop, storedSet(to));
			return id;
		});
	}

	/** Rename automation `id`. */
	renameAutomation(id: string, name: string): boolean {
		const entry = this.live(this.automations, id);
		const next = cut(name);
		if (entry === undefined || (entry.get('name') ?? '') === next) return false;
		return this.write(() => put(entry, 'name', next));
	}

	/** Turn automation `id` off, or on again. */
	setAutomationOff(id: string, off: boolean): boolean {
		const entry = this.live(this.automations, id);
		if (entry === undefined || (entry.get('off') === true) === off) return false;
		return this.write(() => put(entry, 'off', off ? true : undefined));
	}

	/** When automation `id` acts: as `on` says, or null for a row added. A value to change to is kept only for a type
	 * that names one (`triggersTo`). */
	setTrigger(id: string, on: Trigger | null): boolean {
		const entry = this.live(this.automations, id);
		if (entry === undefined || (on !== null && !validId(on.prop))) return false;
		const next: Array<[string, unknown]> = [
			['on', on === null ? undefined : 'edit'],
			['prop', on?.prop],
			['to', on?.to]
		];
		if (next.every(([key, value]) => entry.get(key) === value)) return false;
		return this.write(() => {
			for (const [key, value] of next) put(entry, key, value);
			return true;
		});
	}

	/** Set what automation `id` writes into `prop`: `to`, or nothing (null). False past `SETS_MAX` properties, or for
	 * what it holds already. */
	setAutomationSet(id: string, prop: string, to: SetTo | null): boolean {
		const entry = this.live(this.automations, id);
		if (entry === undefined || !validId(prop)) return false;
		const sets = entry.get('sets');
		const was = sets instanceof Y.Map ? (sets as YEntry).get(prop) : undefined;
		if (to === null) {
			if (was === undefined || !(sets instanceof Y.Map)) return false;
			return this.write(() => {
				sets.delete(prop);
				return true;
			});
		}
		const stored = storedSet(to);
		if (sameJson(was, stored)) return false;
		if (was === undefined && sets instanceof Y.Map && sets.size >= SETS_MAX) return false;
		return this.write(() => {
			child(entry, 'sets').set(prop, stored);
			return true;
		});
	}

	/** Automation `id` sets `prop` to `to` in place of what it set into `from`: one step. False when it sets `prop`
	 * already, or sets nothing into `from`. */
	retargetAutomationSet(id: string, from: string, prop: string, to: SetTo): boolean {
		const entry = this.live(this.automations, id);
		const sets = entry?.get('sets');
		if (!(sets instanceof Y.Map) || !validId(prop) || !sets.has(from) || sets.has(prop)) return false;
		return this.write(() => {
			sets.delete(from);
			sets.set(prop, storedSet(to));
			return true;
		});
	}

	/** Delete automation `id`: marked, as a view is, so that *Undo* brings it back whole. */
	deleteAutomation(id: string): boolean {
		const entry = this.live(this.automations, id);
		if (entry === undefined) return false;
		return this.write(() => put(entry, 'deleted', true));
	}
}

/** A copy of `map`, its maps copied whole: what stands in one place of a document cannot stand in a second. */
function copyMap(map: YEntry): YEntry {
	const out = new Y.Map<unknown>();
	map.forEach((value: unknown, key: string) => out.set(key, value instanceof Y.Map ? copyMap(value as YEntry) : value));
	return out;
}

/** The undo of a database's properties, views, automations (D-069), default row template and the layout of its rows'
 * pages (D-070): this member's own changes only (D-006), each its own step. The map `page` holds the page's look and lock
 * too, which are the title's to take back: of it, only a change of the default and of the layout's switches is taken. */
export function databaseUndo(doc: Y.Doc): Y.UndoManager {
	const page = doc.getMap('page');
	return new Y.UndoManager([doc.getMap('props'), doc.getMap('views'), page, doc.getMap(AUTOMATIONS), doc.getMap(SECTIONS)], {
		trackedOrigins: new Set<unknown>([LOCAL, ROW_TEMPLATE, ROW_LAYOUT]),
		// an undo's own transaction is taken, so that it can be redone
		captureTransaction: (tr) => tr.origin !== LOCAL || ![...tr.changed.keys()].some((type) => (type as unknown) === page),
		captureTimeout: 0
	});
}
