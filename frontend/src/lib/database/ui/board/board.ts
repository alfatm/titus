// What a board (D-053) works out beside its drawing: a column's name in words, why a column takes no card, the
// properties a card shows, and where among all the rows a card dropped behind another lands.

import * as m from '#lib/paraglide/messages.js';
import { monthLabel } from '../../group';
import type { Group } from '../../group';
import { byPosition } from '../../sort';
import { TITLE, fieldOf } from '../../types';
import type { Database, Field, Row, View, Words } from '../../types';
import { momentOf, rowValue } from '../../values';
import { fieldName } from '../labels';

/** The cards a column draws at first, and the more each *Show more* adds. */
export const PAGE = 100;

/** A column's name in words: its option's, *No …*, ticked or not, its month, its member. */
export function groupName(field: Field, group: Group, words: Words): string {
	switch (group.of.kind) {
		case 'none':
			return m.db_board_no_value({ name: fieldName(field) });
		case 'option':
			return group.of.option.name;
		case 'check':
			return group.of.checked ? m.db_checked() : m.db_unchecked();
		case 'month':
			return monthLabel(group.of.month, words.locale);
		case 'member':
			return words.member(group.of.member);
	}
}

/** Why no card can be dropped into a column of `field` (`movedValue` says nothing for it). */
export function refusal(field: Field): string {
	if (field.type === 'date') return m.db_board_drop_date();
	if (field.type === 'created_at' || field.type === 'created_by' || field.type === 'edited_at' || field.type === 'edited_by')
		return m.db_board_drop_own({ name: fieldName(field) });
	return m.db_board_drop_none();
}

/** The properties a card may show, in the view's order: those shown, the title and the one grouped by left out. */
export function cardFields(database: Database, view: View): Field[] {
	const out: Field[] = [];
	for (const column of view.columns) {
		if (column.hidden || column.prop === TITLE || column.prop === view.group) continue;
		const field = fieldOf(database, column.prop);
		if (field !== undefined) out.push(field);
	}
	return out;
}

/** Whether `row` holds something in `field`, as a card shows it. */
export function holds(field: Field, row: Row): boolean {
	return rowValue(field, row) !== undefined || momentOf(field, row) !== undefined;
}

/**
 * What a card of `row` placed at `index` among `others` (the cards of its new column, itself left out, in their order)
 * is placed after among the rows: the card it lands behind; before the first, the row standing before that first card
 * among all the rows of `groups` by their own order (null when none does). Undefined: no card to stand by.
 */
export function placeAfter(groups: readonly Group[], row: string, others: readonly Row[], index: number): string | null | undefined {
	if (others.length === 0) return undefined;
	const behind = others[index - 1];
	if (index > 0 && behind !== undefined) return behind.id;
	const first = others[0];
	const seen = new Map<string, Row>();
	for (const g of groups) for (const r of g.rows) if (r.id !== row) seen.set(r.id, r);
	let before: Row | null = null;
	for (const r of seen.values()) {
		if (byPosition(r, first) < 0 && (before === null || byPosition(r, before) > 0)) before = r;
	}
	return before === null ? null : before.id;
}
