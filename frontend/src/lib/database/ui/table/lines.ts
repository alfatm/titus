// The lines of a table under its header, in the order they stand: its rows, and when grouped each group's heading, its
// rows unless folded, its calculations and its *New*; then *New* when not grouped, the note of an empty table and the
// calculations of all. A row standing in two groups is a line in each. A line keeps its identity while its row does,
// so a change of one row redraws that row alone.

import type { Group } from '../../group';
import { fieldMap } from '../../types';
import type { Calc, Database, Field, Row, View } from '../../types';

export type Line =
	| { kind: 'row'; key: string; row: Row; group: string | null }
	| { kind: 'head'; key: string; group: Group; folded: boolean }
	| { kind: 'add'; key: string; group: Group | null }
	| { kind: 'foot'; key: string; group: Group | null; rows: readonly Row[] }
	| { kind: 'empty'; key: string };

/** What the table shows beside its rows. */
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

/** The line of `row` in group `group` (null: not grouped), the one made before when its row is the same. */
function rowLine(row: Row, group: string | null, cache: LineCache, next: LineCache): Line {
	const key = group === null ? `r:${row.id}` : `g:${group}:r:${row.id}`;
	const was = cache.get(key);
	const line = was !== undefined && was.row === row ? was : { kind: 'row' as const, key, row, group };
	next.set(key, line);
	return line;
}

/**
 * The lines of a table of `rows`, grouped as `groups` (empty: not grouped), the groups of `folded` showing their
 * heading alone. `cache` holds the row lines of the last call and is replaced by this call's.
 */
export function tableLines(
	rows: readonly Row[],
	groups: readonly Group[],
	folded: ReadonlySet<string>,
	parts: LineParts,
	cache: LineCache
): Line[] {
	const next: LineCache = new Map();
	const out: Line[] = [];
	if (groups.length === 0) {
		for (const row of rows) out.push(rowLine(row, null, cache, next));
		if (rows.length === 0) out.push({ kind: 'empty', key: 'empty' });
		if (parts.add) out.push({ kind: 'add', key: 'add', group: null });
	} else {
		for (const group of groups) {
			const shut = folded.has(group.key);
			out.push({ kind: 'head', key: `h:${group.key}`, group, folded: shut });
			if (shut) continue;
			for (const row of group.rows) out.push(rowLine(row, group.key, cache, next));
			if (parts.groupFoot && group.rows.length > 0) out.push({ kind: 'foot', key: `f:${group.key}`, group, rows: group.rows });
			if (parts.add) out.push({ kind: 'add', key: `a:${group.key}`, group });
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

/** A column the table draws: its field, its width, whether it wraps, its calculation. */
export interface TableColumn {
	field: Field;
	width: number;
	wrap: boolean;
	calc?: Calc;
}

/** offidia's widths of a column the view gives none: the title wider. */
export const TITLE_WIDTH = 260;
export const COLUMN_WIDTH = 170;

/** The columns `view` shows, in its order: every live property and the title not hidden. */
export function columnsOf(database: Database, view: View): TableColumn[] {
	const fields = fieldMap(database);
	return view.columns.flatMap((c) => {
		const field = fields.get(c.prop);
		if (field === undefined || c.hidden) return [];
		return [{ field, width: c.width ?? (field.type === 'title' ? TITLE_WIDTH : COLUMN_WIDTH), wrap: c.wrap, calc: c.calc }];
	});
}
