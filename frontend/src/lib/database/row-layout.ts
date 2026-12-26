// The layout of a row's page (D-070): which properties stand pinned under the title, which in the first group and which
// in a named section, their order there, which hide, and the page's four switches. Each property keeps its own place on
// its own entry in `props` (`place`, `rowPos`, `hide`), so two members arranging two properties at once keep both; the
// sections are a root map of the database's document, kept and deleted as views are; the switches stand in the root map
// `page` beside the default row template. What is malformed or names what is gone reads as the default: a property in a
// section deleted stands in the first group, and comes back to the section with it.

import * as Y from 'yjs';

import { byPos, drawKeys, rekeyed, validKey } from '#lib/editor/model/order';
import { liveEntries } from './read';
import { NAME_MAX, TITLE, validId } from './types';
import type { Field, Row } from './types';
import { momentOf, rowValue } from './values';

/** The most properties pinned under the title. */
export const PINS_MAX = 15;
/** The most sections that stand. */
export const SECTIONS_MAX = 30;

/** A property's `place` when it is pinned under the title. */
export const PIN = 'pin';
/** The first group: a property with no `place`. */
export const FIRST = '';

/** The keys a property's entry keeps its layout under. */
export const PLACE_KEY = 'place';
export const ROW_POS_KEY = 'rowPos';
export const HIDE_KEY = 'hide';
/** The root map of the sections. */
export const SECTIONS = 'sections';

/** When a property hides on a row's page; absent: always shown. */
export type Hide = 'empty' | 'always';
export const HIDES: readonly Hide[] = ['empty', 'always'];

/** The four switches, each its key in the map `page` and the value it is stored as; absent, the other. */
export const SWITCHES = {
	pinNames: { key: 'pin_names', stored: false },
	icons: { key: 'row_icons', stored: false },
	side: { key: 'row_side', stored: true },
	wide: { key: 'row_wide', stored: true }
} as const;
export type Switch = keyof typeof SWITCHES;

/** The origin of a change of a switch: the database's undo takes it, the page's undo (which takes `LOCAL` changes of the
 * map `page`, the title's look and lock among them) does not. */
export const ROW_LAYOUT: unique symbol = Symbol('titus.row-layout');

export interface Section {
	id: string;
	name: string;
}

/** What a property's entry keeps of the layout, as it reads. */
export interface Placed {
	place?: string;
	rowPos?: string;
	hide?: Hide;
}

export interface RowLayout {
	/** By property id: only those with something kept. */
	props: ReadonlyMap<string, Placed>;
	/** The sections that stand, in order. */
	sections: readonly Section[];
	pinNames: boolean;
	icons: boolean;
	side: boolean;
	wide: boolean;
}

export const NO_LAYOUT: RowLayout = { props: new Map(), sections: [], pinNames: true, icons: true, side: false, wide: false };

/** The layout as the database's document keeps it. */
export function readRowLayout(doc: Y.Doc): RowLayout {
	const props = new Map<string, Placed>();
	doc.getMap<unknown>('props').forEach((entry: unknown, id: string) => {
		if (id === TITLE || !validId(id) || !(entry instanceof Y.Map) || entry.get('deleted') === true) return;
		const placed: Placed = {};
		const place = entry.get(PLACE_KEY);
		if (place === PIN || validId(place)) placed.place = place as string;
		const rowPos = entry.get(ROW_POS_KEY);
		if (typeof rowPos === 'string' && validKey(rowPos)) placed.rowPos = rowPos;
		const hide = HIDES.find((one) => one === entry.get(HIDE_KEY));
		if (hide !== undefined) placed.hide = hide;
		if (placed.place !== undefined || placed.rowPos !== undefined || placed.hide !== undefined) props.set(id, placed);
	});
	const sections = liveEntries(doc.getMap(SECTIONS))
		.slice(0, SECTIONS_MAX)
		.map(({ id, map }) => {
			const name = map.get('name');
			return { id, name: typeof name === 'string' ? name.slice(0, NAME_MAX) : '' };
		});
	const page = doc.getMap<unknown>('page');
	return {
		props,
		sections,
		pinNames: page.get(SWITCHES.pinNames.key) !== false,
		icons: page.get(SWITCHES.icons.key) !== false,
		side: page.get(SWITCHES.side.key) === true,
		wide: page.get(SWITCHES.wide.key) === true
	};
}

/** Call `cb` after each transaction that may have changed the layout: of the properties, the sections or the map `page`.
 * Answers the unsubscribe. */
export function observeRowLayout(doc: Y.Doc, cb: () => void): () => void {
	const roots = new Set<unknown>([doc.getMap('props'), doc.getMap(SECTIONS), doc.getMap('page')]);
	const onAfter = (tr: Y.Transaction): void => {
		if ([...tr.changedParentTypes.keys()].some((t) => roots.has(t))) cb();
	};
	doc.on('afterTransaction', onAfter);
	return () => doc.off('afterTransaction', onAfter);
}

/** A group of a row's page: the pinned ones (`PIN`), the first group (`FIRST`) or a section, its properties in order. */
export interface LayoutGroup<F extends { id: string }> {
	id: string;
	section?: Section;
	fields: F[];
}

/** How property `id` hides; undefined: always shown. */
export function hideOf(layout: RowLayout, id: string): Hide | undefined {
	return layout.props.get(id)?.hide;
}

/** The groups of a row's page, every one even when empty: the pinned, the first, then each section; in each, those with
 * an order key by it, then the others in the properties' order. Past `PINS_MAX` pinned, the last stand at the end of
 * the first group. `fields` come in the database's order, the title left out. */
export function groupsOf<F extends { id: string }>(layout: RowLayout, fields: readonly F[]): LayoutGroup<F>[] {
	const sectionIds = new Set(layout.sections.map((s) => s.id));
	const placeOf = (id: string): string => {
		const place = layout.props.get(id)?.place;
		return place === PIN || (place !== undefined && sectionIds.has(place)) ? place : FIRST;
	};
	const ordered = (group: string): F[] => {
		const all = fields.filter((f) => placeOf(f.id) === group);
		const keyed = all.filter((f) => layout.props.get(f.id)?.rowPos !== undefined);
		keyed.sort((a, b) => byPos({ id: a.id, pos: layout.props.get(a.id)?.rowPos ?? '' }, { id: b.id, pos: layout.props.get(b.id)?.rowPos ?? '' }));
		return [...keyed, ...all.filter((f) => layout.props.get(f.id)?.rowPos === undefined)];
	};
	const pins = ordered(PIN);
	return [
		{ id: PIN, fields: pins.slice(0, PINS_MAX) },
		{ id: FIRST, fields: [...ordered(FIRST), ...pins.slice(PINS_MAX)] },
		...layout.sections.map((section) => ({ id: section.id, section, fields: ordered(section.id) }))
	];
}

/** The group property `id` stands in. */
export function groupOfProperty<F extends { id: string }>(groups: readonly LayoutGroup<F>[], id: string): LayoutGroup<F> | undefined {
	return groups.find((g) => g.fields.some((f) => f.id === id));
}

/** Whether `field` holds nothing in `row`: what *Hide when empty* hides. An unticked checkbox holds nothing; a button,
 * which holds no value, is never empty (D-071). */
export function emptyIn(field: Field, row: Row): boolean {
	if (field.type === 'button') return false;
	return rowValue(field, row) === undefined && momentOf(field, row) === undefined;
}

/** What a row's page shows: the pinned, the first group and the sections, each without what hides; what hides, in the
 * groups' order, for *N more properties*. */
export interface RowPlan<F extends Field> {
	pins: F[];
	first: F[];
	sections: Array<{ section: Section; fields: F[] }>;
	hidden: F[];
}

export function planRow<F extends Field>(layout: RowLayout, fields: readonly F[], row: Row): RowPlan<F> {
	const groups = groupsOf(layout, fields);
	const hidden: F[] = [];
	const shown = (list: readonly F[]): F[] =>
		list.filter((f) => {
			const hide = hideOf(layout, f.id);
			const hides = hide === 'always' || (hide === 'empty' && emptyIn(f, row));
			if (hides) hidden.push(f);
			return !hides;
		});
	const [pinGroup, firstGroup, ...rest] = groups;
	return {
		pins: shown(pinGroup.fields),
		first: shown(firstGroup.fields),
		sections: rest.map((g) => ({ section: g.section as Section, fields: shown(g.fields) })),
		hidden
	};
}

/** What moving a property writes: its `place` (undefined: the first group) and the order keys, its own among them; the
 * others are those of its new group that had none, or a twin, keyed the same on every client, and each keyed one takes
 * the group's `place` too (one pinned past the limit comes to stand where it is read). */
export interface LayoutMove {
	place: string | undefined;
	keys: ReadonlyMap<string, string>;
}

/** Property `id` placed at index `to` of group `group` (among the group's others); null when it stands there already, the
 * group or the property is none, or the pinned are full. */
export function layoutMove(layout: RowLayout, fields: readonly { id: string }[], id: string, group: string, to: number): LayoutMove | null {
	const groups = groupsOf(layout, fields);
	const target = groups.find((g) => g.id === group);
	const from = groupOfProperty(groups, id);
	if (target === undefined || from === undefined) return null;
	const others = target.fields.filter((f) => f.id !== id);
	const at = Math.max(0, Math.min(to, others.length));
	if (from.id === group && target.fields.findIndex((f) => f.id === id) === at) return null;
	if (group === PIN && from.id !== PIN && others.length >= PINS_MAX) return null;
	const keys = new Map<string, string>();
	// one pinned past the limit stands in the first group unkeyed: its key is the pinned order's
	const keyed = others.map((f) => {
		const stored = layout.props.get(f.id);
		return { id: f.id, pos: group === FIRST && stored?.place === PIN ? '' : (stored?.rowPos ?? '') };
	});
	rekeyed(keyed, (eid, pos) => keys.set(eid, pos));
	const [key] = drawKeys(at > 0 ? keyed[at - 1].pos : null, at < keyed.length ? keyed[at].pos : null, 1);
	keys.set(id, key);
	return { place: group === FIRST ? undefined : group, keys };
}

/** Where property `id` goes one step up (-1) or down (1): within its group, or past its edge to the end of the group above
 * or the start of the group below. Null at the first group's top while the pinned are full, and at the ends. */
export function layoutStep<F extends { id: string }>(layout: RowLayout, fields: readonly F[], id: string, way: -1 | 1): { group: string; to: number } | null {
	const groups = groupsOf(layout, fields);
	const gi = groups.findIndex((g) => g.fields.some((f) => f.id === id));
	if (gi < 0) return null;
	const group = groups[gi];
	const i = group.fields.findIndex((f) => f.id === id);
	const to = i + way;
	if (to >= 0 && to < group.fields.length) return { group: group.id, to };
	const next = groups[gi + way];
	if (next === undefined) return null;
	if (next.id === PIN && next.fields.length >= PINS_MAX) return null;
	return { group: next.id, to: way < 0 ? next.fields.length : 0 };
}
