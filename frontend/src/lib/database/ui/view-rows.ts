// What a board, a table and a list share about their rows beside the drawing: the properties a card or a line shows,
// the cells a row could not store, why a group takes no row dropped in it, and what a row moved by a drag or by the
// keyboard writes: its new value in the group it lands in, its place among the rows.

import * as m from '#lib/paraglide/messages.js';
import type { Group, Level } from '../group';
import { movedValue } from '../group-move';
import { byPosition } from '../sort';
import { TITLE, fieldOf } from '../types';
import type { Database, Field, Row, Value, View } from '../types';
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

/** Whether `row` holds something in `field`, as a card or a line shows it. */
export function holds(field: Field, row: Row): boolean {
	return rowValue(field, row) !== undefined || momentOf(field, row) !== undefined;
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
	/** `groupRows` of them; empty: not grouped. */
	groups: readonly Group[];
	/** The level grouped by. */
	level: Level | undefined;
	/** A sort stands: no place is chosen. */
	sorted: boolean;
}

/** What a row moved writes: the value of the property grouped by, its place after a row (null: first). */
export interface RowMove {
	value?: Value | null;
	after?: string | null;
}

/**
 * What moving `row` from group `from` to slot `index` of group `to` (among its rows, itself left out; null: the group
 * alone, as on a folded heading) writes; groups are null when not grouped. Null: nothing (where it stood, a place
 * where a sort stands); 'refused': the group takes no row from `from`.
 */
export function rowMove(scope: MoveScope, row: Row, from: string | null, to: string | null, index: number | null): RowMove | 'refused' | null {
	if (scope.groups.length === 0 || to === null) {
		if (scope.sorted || index === null) return null;
		const others = scope.rows.filter((r) => r.id !== row.id);
		if (scope.rows.findIndex((r) => r.id === row.id) === index) return null;
		const after = placeAfter(scope.rows, row.id, others, index);
		return after === undefined ? null : { after };
	}
	const group = scope.groups.find((g) => g.key === to);
	if (group === undefined || scope.level === undefined) return null;
	const others = group.rows.filter((r) => r.id !== row.id);
	if (from === to) {
		if (scope.sorted || index === null || group.rows.findIndex((r) => r.id === row.id) === index) return null;
		const after = placeAfter(scope.rows, row.id, others, index);
		return after === undefined ? null : { after };
	}
	const value = movedValue(scope.level, row, from ?? '', to);
	if (value === undefined) return 'refused';
	if (scope.sorted || index === null) return { value };
	const after = placeAfter(scope.rows, row.id, others, Math.min(index, others.length));
	return after === undefined ? { value } : { value, after };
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
