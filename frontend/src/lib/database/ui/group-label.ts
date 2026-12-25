// A group's name in words (offidia's `groupLabel`): an option's name, ticked or not, a month, a member, or no value of
// the property grouped by. A table's heading and a board's column show it, and *New* in the group is named by it.

import * as m from '#lib/paraglide/messages.js';
import { monthLabel } from '../group';
import type { Group } from '../group';
import type { Field, Words } from '../types';
import { fieldName } from './labels';

export function groupLabel(group: Group, field: Field | undefined, words: Words): string {
	const of = group.of;
	switch (of.kind) {
		case 'option':
			return of.option.name;
		case 'check':
			return of.checked ? m.db_checked() : m.db_unchecked();
		case 'month':
			return monthLabel(of.month, words.locale);
		case 'member':
			return words.member(of.member);
		default:
			return m.db_group_none({ name: field === undefined ? '' : fieldName(field) });
	}
}
