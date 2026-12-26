// A group's name in words (offidia's `groupLabel`): the words the group carries (an option's name, ticked or not, a
// day, a week, a month or a year, how far from today, a range, a member, a related row's title, a text or its first
// letter), or no value of the property grouped by. A table's heading and a board's column show it, and *New* in the
// group is named by it, within a group of the first level by both.

import * as m from '#lib/paraglide/messages.js';
import type { Group } from '../group';
import type { Field } from '../types';
import { fieldName } from './labels';

export function groupLabel(group: Group, field: Field | undefined): string {
	if (group.of.kind !== 'none') return group.label;
	return m.db_group_none({ name: field === undefined ? '' : fieldName(field) });
}

/** The name of a group that holds rows: its own, or within a group of the first level that group's and its own
 * (D-072); `fields` are the properties grouped by at each level. *New* in it and a row moved into it are named by it. */
export function leafLabel(group: Group, fields: readonly (Field | undefined)[]): string {
	if (group.within === undefined) return groupLabel(group, fields[0]);
	return m.db_group_pair({ group: groupLabel(group.within, fields[0]), sub: groupLabel(group, fields[1]) });
}
