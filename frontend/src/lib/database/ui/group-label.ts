// A group's name in words (offidia's `groupLabel`): the words the group carries (an option's name, ticked or not, a
// day, a week, a month or a year, how far from today, a range, a member, a related row's title, a text or its first
// letter), or no value of the property grouped by. A table's heading and a board's column show it, and *New* in the
// group is named by it.

import * as m from '#lib/paraglide/messages.js';
import type { Group } from '../group';
import type { Field } from '../types';
import { fieldName } from './labels';

export function groupLabel(group: Group, field: Field | undefined): string {
	if (group.of.kind !== 'none') return group.label;
	return m.db_group_none({ name: field === undefined ? '' : fieldName(field) });
}
