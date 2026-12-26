// The lines of a table or a list, in the order they stand: its rows, and when grouped each group's heading, its rows
// unless folded, its calculations and its *New*, in two levels (D-072) each of its own groups so under its heading;
// then *New* when not grouped, the note of an empty view and the calculations of all. A list has no calculations. A
// row standing in two groups is a line in each. A line keeps its identity while its row does, so a change of one row
// redraws that row alone. Nested (D-064), the rows are laid as their sub-item lines say: each at its depth, with its
// toggle, a parent the filter hides dimmed, and *+ New sub-item* under an open parent's children, an `add` line naming
// its parent.

import type { Group } from '../group';
import type { SubLine } from '../sub-items';
import type { Row } from '../types';

/** Where a nested row stands: its depth, how many children stand under it in the lines, whether they are open, and
 * whether it is drawn only as the parent of a row shown (`dimmed`: not counted, ticked, edited, copied). */
export interface SubPlace {
	depth: number;
	children: number;
	open: boolean;
	dimmed: boolean;
}

export type Line =
	| { kind: 'row'; key: string; row: Row; group: string | null; sub?: SubPlace }
	| { kind: 'head'; key: string; group: Group; folded: boolean; depth?: 1 }
	| { kind: 'add'; key: string; group: Group | null; parent?: string; depth?: number }
	| { kind: 'foot'; key: string; group: Group | null; rows: readonly Row[] }
	| { kind: 'empty'; key: string };

/** What the view shows beside its rows. */
export interface LineParts {
	/** *New* lines: none in the trash. */
	add: boolean;
	/** The calculations under each open group that has rows. */
	groupFoot: boolean;
	/** The calculations of all. */
	foot: boolean;
}

/** Row lines made before, by key: one is used again while its row is the same. */
export type LineCache = Map<string, Line & { kind: 'row' }>;

function samePlace(a: SubPlace | undefined, b: SubPlace | undefined): boolean {
	if (a === undefined || b === undefined) return a === b;
	return a.depth === b.depth && a.children === b.children && a.open === b.open && a.dimmed === b.dimmed;
}

/** The line of `row` in group `group` (null: not grouped), the one made before when its row and place are the same. */
function rowLine(row: Row, group: string | null, cache: LineCache, next: LineCache, sub?: SubPlace): Line {
	const key = group === null ? `r:${row.id}` : `g:${group}:r:${row.id}`;
	const was = cache.get(key);
	const line = was !== undefined && was.row === row && samePlace(was.sub, sub) ? was : { kind: 'row' as const, key, row, group, ...(sub === undefined ? {} : { sub }) };
	next.set(key, line);
	return line;
}

/** The lines of one run of nested rows, in group `group` (null: not grouped). */
function nestedLines(subs: readonly SubLine[], group: Group | null, cache: LineCache, next: LineCache, add: boolean): Line[] {
	const key = group === null ? null : group.key;
	const out: Line[] = [];
	for (const one of subs) {
		if (one.kind === 'new') {
			if (add) out.push({ kind: 'add', key: `s:${key ?? ''}:${one.parent}`, group, parent: one.parent, depth: one.depth });
			continue;
		}
		out.push(rowLine(one.row, key, cache, next, { depth: one.depth, children: one.children, open: one.open, dimmed: one.dimmed }));
	}
	return out;
}

/**
 * The lines of a view of `rows`, grouped as `groups` (empty: not grouped; in two levels each holding its own), the
 * groups of `folded` showing their heading alone. `cache` holds the row lines of the last call and is replaced by this call's. `nest`, by group key
 * (null: not grouped), lays the rows nested instead.
 */
export function viewLines(
	rows: readonly Row[],
	groups: readonly Group[],
	folded: ReadonlySet<string>,
	parts: LineParts,
	cache: LineCache,
	nest?: ReadonlyMap<string | null, readonly SubLine[]> | null
): Line[] {
	const next: LineCache = new Map();
	const out: Line[] = [];
	if (groups.length === 0) {
		const subs = nest?.get(null);
		if (subs !== undefined) out.push(...nestedLines(subs, null, cache, next, parts.add));
		else for (const row of rows) out.push(rowLine(row, null, cache, next));
		if (rows.length === 0) out.push({ kind: 'empty', key: 'empty' });
		if (parts.add) out.push({ kind: 'add', key: 'add', group: null });
	} else {
		const leaf = (group: Group) => {
			const subs = nest?.get(group.key);
			if (subs !== undefined) out.push(...nestedLines(subs, group, cache, next, parts.add));
			else for (const row of group.rows) out.push(rowLine(row, group.key, cache, next));
			if (parts.groupFoot && group.rows.length > 0) out.push({ kind: 'foot', key: `f:${group.key}`, group, rows: group.rows });
			if (parts.add) out.push({ kind: 'add', key: `a:${group.key}`, group });
		};
		for (const group of groups) {
			const shut = folded.has(group.key);
			out.push({ kind: 'head', key: `h:${group.key}`, group, folded: shut });
			if (shut) continue;
			if (group.subgroups === undefined) {
				leaf(group);
				continue;
			}
			// in two levels each group's own groups stand under its heading, each folded on its own (D-072)
			for (const sub of group.subgroups) {
				const subShut = folded.has(sub.key);
				out.push({ kind: 'head', key: `h:${sub.key}`, group: sub, folded: subShut, depth: 1 });
				if (!subShut) leaf(sub);
			}
		}
		if (rows.length === 0) out.push({ kind: 'empty', key: 'empty' });
	}
	if (parts.foot) out.push({ kind: 'foot', key: 'foot', group: null, rows });
	cache.clear();
	for (const [key, line] of next) cache.set(key, line);
	return out;
}

/** What a line of each kind is estimated to stand at, in pixels, before it is drawn. */
export const LINE_HEIGHT: Readonly<Record<Line['kind'], number>> = {
	row: 34,
	head: 42,
	add: 32,
	foot: 32,
	empty: 48
};
