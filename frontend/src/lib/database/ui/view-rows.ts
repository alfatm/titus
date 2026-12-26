// What a board, a table and a list share about their rows beside the drawing: the properties a card or a line shows,
// the cells a row could not store, why a group takes no row dropped in it, and what a row moved by a drag or by the
// keyboard writes: its new value in the group it lands in, its place among the rows.

import * as m from '#lib/paraglide/messages.js';
import { SUB_MARK, subKey } from '../group';
import type { Group, Level } from '../group';
import { movedCells } from '../group-move';
import type { GroupCell } from '../group-move';
import { byPosition } from '../sort';
import { TITLE, fieldOf } from '../types';
import type { Database, Field, Row, View } from '../types';
import { momentOf, rowValue } from '../values';
import { fieldName } from './labels';

/** Why no row can be dropped into a group of `level` (`movedValue` says nothing for it): a board's card or a row. */
export function refusal(level: Level, what: 'card' | 'row'): string {
	const field = level.field;
	if (field.type === 'created_at' || field.type === 'created_by' || field.type === 'edited_at' || field.type === 'edited_by')
		return m.db_board_drop_own({ name: fieldName(field) });
	if (field.computed !== true && level.by === 'alpha') return what === 'card' ? m.db_board_drop_letter() : m.db_row_drop_letter();
	if (field.computed !== true && level.step !== undefined) return what === 'card' ? m.db_board_drop_range() : m.db_row_drop_range();
	return what === 'card' ? m.db_board_drop_none() : m.db_row_drop_none();
}

/** The properties a row's card or line may show, in the view's order: those shown, the title and `leave` left out. */
export function rowFields(database: Database, view: View, leave?: string): Field[] {
	const out: Field[] = [];
	for (const column of view.columns) {
		if (column.hidden || column.prop === TITLE || column.prop === leave) continue;
		const field = fieldOf(database, column.prop);
		if (field !== undefined) out.push(field);
	}
	return out;
}

/** Whether `row` holds something in `field`, as a card or a line shows it; a button, holding nothing, always shows
 * (D-071). */
export function holds(field: Field, row: Row): boolean {
	return field.type === 'button' || rowValue(field, row) !== undefined || momentOf(field, row) !== undefined;
}

/** A cell of a row not stored: its property, the property's name and the fault in words. */
export interface RowFault {
	prop: string;
	name: string;
	fault: string;
}

/** The cells of `row` not stored, those still on their way left out. */
export function faultsOf(
	unstored: ReadonlyMap<string, ReadonlyMap<string, { fault: string | null }>> | undefined,
	database: Database,
	row: string
): RowFault[] {
	const cells = unstored?.get(row);
	if (cells === undefined) return [];
	const out: RowFault[] = [];
	for (const [prop, cell] of cells) {
		if (cell.fault === null) continue;
		const f = fieldOf(database, prop);
		out.push({ prop, name: f === undefined ? prop : fieldName(f), fault: cell.fault });
	}
	return out;
}

/**
 * What a row `row` placed at `index` among `others` (the rows it lands among, itself left out, in their order) is
 * placed after among the rows: the row it lands behind; before the first, the row standing before that first one among
 * `all` (the rows the view was handed) by their own order, null when none does. Undefined: no row to stand by. A row
 * a filter hides is not among `all`: a row dropped before the first shown one lands before the hidden ones too.
 */
export function placeAfter(all: readonly Row[], row: string, others: readonly Row[], index: number): string | null | undefined {
	if (others.length === 0) return undefined;
	const behind = others[index - 1];
	if (index > 0 && behind !== undefined) return behind.id;
	const first = others[0];
	let before: Row | null = null;
	for (const r of all) {
		if (r.id === row) continue;
		if (byPosition(r, first) < 0 && (before === null || byPosition(r, before) > 0)) before = r;
	}
	return before === null ? null : before.id;
}

/** What a table or a list is grouped and ordered by, for moving its rows. */
export interface MoveScope {
	/** The rows shown, in their order. */
	rows: readonly Row[];
	/** The groups that hold rows (`leavesOf` of `groupRows`), in order; empty: not grouped. */
	groups: readonly Group[];
	/** The levels grouped by (`levelsOf`). */
	levels: readonly Level[];
	/** A sort stands: no place is chosen. */
	sorted: boolean;
}

/** What a row moved writes: the value of each property grouped by whose group changes, its place after a row (null:
 * first). */
export interface RowMove {
	cells?: GroupCell[];
	after?: string | null;
}

/** The cells moving `row` from group `from` (null: none) into group `to` of `scope` writes, or the level that refuses
 * the move whole (`movedCells`). The same group: no cell. */
export function groupCells(scope: Pick<MoveScope, 'groups' | 'levels'>, row: Row, from: string | null, to: string): GroupCell[] | Level {
	if (from === to) return [];
	return movedCells(scope.levels, row, pathOf(scope.groups, from), pathOf(scope.groups, landing(scope.groups, from, to)));
}

/** The keys at each level of the group keyed `key` among `groups` (null: none). */
function pathOf(groups: readonly Group[], key: string | null): readonly string[] {
	if (key === null) return [];
	return groups.find((g) => g.key === key)?.path ?? key.split(SUB_MARK);
}

/** The group that holds rows a row of group `from` lands in when dropped on group `to`: `to` itself, or for a group of
 * the first level holding its own (D-072), the one of them by the group of the second level the row stood in. */
export function landing(groups: readonly Group[], from: string | null, to: string): string {
	if (to.includes(SUB_MARK) || groups.some((g) => g.key === to)) return to;
	const sub = pathOf(groups, from)[1];
	return sub === undefined ? to : subKey(to, sub);
}

/** Why group `to` of `scope` takes no `row` from group `from`, in words for a card or a row; undefined: it takes it. */
export function refusalOf(scope: Pick<MoveScope, 'groups' | 'levels'>, row: Row, from: string | null, to: string, what: 'card' | 'row'): string | undefined {
	if (scope.levels.length === 0) return undefined;
	const cells = groupCells(scope, row, from, to);
	return Array.isArray(cells) ? undefined : refusal(cells, what);
}

/**
 * What moving `row` from group `from` to slot `index` of group `to` (among its rows, itself left out; null: the group
 * alone, as on a folded heading) writes; groups are null when not grouped, and a group of the first level holding its
 * own lands it as `landing` says. Null: nothing (where it stood, a place where a sort stands); 'refused': a level
 * takes no row from `from`, and the move is refused whole.
 */
export function rowMove(scope: MoveScope, row: Row, from: string | null, to: string | null, index: number | null): RowMove | 'refused' | null {
	if (scope.groups.length === 0 || to === null) {
		if (scope.sorted || index === null) return null;
		const others = scope.rows.filter((r) => r.id !== row.id);
		if (scope.rows.findIndex((r) => r.id === row.id) === index) return null;
		const after = placeAfter(scope.rows, row.id, others, index);
		return after === undefined ? null : { after };
	}
	if (scope.levels.length === 0) return null;
	const into = landing(scope.groups, from, to);
	const group = scope.groups.find((g) => g.key === into);
	// a group of the second level a row lands in may hold none of a group of the first and not be drawn
	if (group === undefined && !into.includes(SUB_MARK)) return null;
	const others = (group?.rows ?? []).filter((r) => r.id !== row.id);
	if (from === into) {
		if (scope.sorted || index === null || group === undefined || group.rows.findIndex((r) => r.id === row.id) === index) return null;
		const after = placeAfter(scope.rows, row.id, others, index);
		return after === undefined ? null : { after };
	}
	const cells = groupCells(scope, row, from, to);
	if (!Array.isArray(cells)) return 'refused';
	if (scope.sorted || index === null) return { cells };
	const after = placeAfter(scope.rows, row.id, others, Math.min(index, others.length));
	return after === undefined ? { cells } : { cells, after };
}

/**
 * Where a row moved one step by the keyboard (`dir` -1 up, 1 down) goes: one place within its group, or past the
 * group's edge (and wherever a sort stands) into the next group, at its end going up and its start going down, its
 * place left alone where a sort stands. Null: nowhere to go.
 */
export function rowStep(scope: MoveScope, row: Row, from: string | null, dir: -1 | 1): { to: string | null; index: number | null } | null {
	if (scope.groups.length === 0 || from === null) {
		const at = scope.rows.findIndex((r) => r.id === row.id);
		const index = at + dir;
		if (scope.sorted || at < 0 || index < 0 || index > scope.rows.length - 1) return null;
		return { to: null, index };
	}
	const gi = scope.groups.findIndex((g) => g.key === from);
	const group = scope.groups[gi];
	if (group === undefined) return null;
	const at = group.rows.findIndex((r) => r.id === row.id);
	const index = at + dir;
	if (!scope.sorted && at >= 0 && index >= 0 && index <= group.rows.length - 1) return { to: from, index };
	const next = scope.groups[gi + dir];
	if (next === undefined) return null;
	if (scope.sorted) return { to: next.key, index: null };
	return { to: next.key, index: dir < 0 ? next.rows.filter((r) => r.id !== row.id).length : 0 };
}
