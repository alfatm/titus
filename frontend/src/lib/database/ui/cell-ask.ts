// What an editor of one cell is given, and the pure steps its editors take: text typed into a value, an option or a
// member picked or taken off, a date's day, end, time or today changed. No DOM: the components call these and hand the
// answer to `set`, so every rule here is tested without a browser.

import { localDay } from '#lib/editor/date-words';
import { COLOR_NAMES } from '#lib/editor/model/schema';
import { TITLE_MAX_CHARS } from '#lib/import/fit';
import type { DatabaseEdit } from '../edit';
import { parseValue } from '../values';
import { PEOPLE_MAX, STATUS_GROUPS, VALUE_OPTIONS_MAX } from '../types';
import type { Field, Option, Property, ReadWords, Value } from '../types';

/** What an editor of one cell is given. The owner stores; an editor never does. */
export interface CellAsk {
	field: Field; // title included; never a computed type
	value: Value | undefined; // what the type reads now (`rowValue`); follows the row while the editor is open
	words: ReadWords;
	members: readonly { id: string; name: string }[];
	edit: DatabaseEdit | null; // null: options cannot be made or changed here (a locked database)
	set(value: Value | null): void; // one change, null clears; never called for no change; stored through `toStore`
	close(to: 'stay' | 'next' | 'back' | 'down'): void; // Tab, Shift+Tab, Enter; Escape is 'stay' with nothing written
}

/** Where an editor's close sends the owner. */
export type CloseTo = Parameters<CellAsk['close']>[0];

/** What typed text is: a value to write (null clears), or why it cannot be one. */
export type Typed = { value: Value | null } | { wrong: 'number' | 'long' };

/** The text a field shows while it is edited: a text as it is, a number in plain digits, nothing for anything else. */
export function cellText(value: Value | undefined): string {
	if (value === undefined) return '';
	if ('text' in value) return value.text;
	if ('number' in value) return String(value.number);
	return '';
}

/** Text typed into the cell of `field` (title, text, URL, e-mail, phone or number). The title is the page's own: its
 * line breaks become spaces, and blank clears it; a title past the page's limit, a text past `TEXT_MAX` or a number
 * that is none is `wrong`, and nothing is written. */
export function typedCell(field: Field, text: string, words: ReadWords): Typed {
	if (field.type === 'title') {
		const title = text.replace(/\r\n|\r|\n/g, ' ');
		if (title.trim() === '') return { value: null };
		return [...title].length > TITLE_MAX_CHARS ? { wrong: 'long' } : { value: { text: title } };
	}
	const parsed = parseValue(field as Property, text, words);
	if (parsed === 'unreadable') return { wrong: field.type === 'number' ? 'number' : 'long' };
	return { value: parsed.value };
}

/** The ids of options `value` holds. */
export function chosenOptions(value: Value | undefined): string[] {
	return value !== undefined && 'options' in value ? value.options : [];
}

/** The value after option `id` was picked: a multi-select's gains it or loses it, within `VALUE_OPTIONS_MAX`; a select's
 * or a status's becomes it, or nothing when it already was. Undefined when nothing changes. */
export function optionPicked(field: Field, value: Value | undefined, id: string): Value | null | undefined {
	const chosen = chosenOptions(value);
	if (field.type !== 'multi_select') return chosen[0] === id ? null : { options: [id] };
	if (chosen.includes(id)) {
		const rest = chosen.filter((one) => one !== id);
		return rest.length === 0 ? null : { options: rest };
	}
	return chosen.length >= VALUE_OPTIONS_MAX ? undefined : { options: [...chosen, id] };
}

/** The colour a new option of `field` gets (offidia's `nextOptColor`): the editor's colours in turn by how many it has. */
export function nextOptionColor(field: Field): string {
	return COLOR_NAMES[field.options.length % COLOR_NAMES.length];
}

/** The options a picker lists for `query`: those whose name holds it, case aside, in their order, a status's under its
 * groups in the groups' order; and whether *Create* is offered, when no option bears the name exactly (offidia). */
export function optionRows(field: Field, query: string): { options: Option[]; create: string | null } {
	const q = query.trim();
	const lower = q.toLocaleLowerCase();
	let options = field.options.filter((o) => lower === '' || o.name.toLocaleLowerCase().includes(lower));
	if (field.type === 'status') {
		const at = (o: Option): number => STATUS_GROUPS.indexOf(o.group ?? 'todo');
		options = options.map((o, i) => ({ o, i })).sort((a, b) => at(a.o) - at(b.o) || a.i - b.i).map(({ o }) => o);
	}
	const create = q !== '' && !field.options.some((o) => o.name === q) ? q : null;
	return { options, create };
}

/** The ids of members `value` holds. */
export function chosenPeople(value: Value | undefined): string[] {
	return value !== undefined && 'people' in value ? value.people : [];
}

/** The value after member `id` was picked or taken off; undefined past `PEOPLE_MAX`. */
export function personPicked(value: Value | undefined, id: string): Value | null | undefined {
	const chosen = chosenPeople(value);
	if (chosen.includes(id)) {
		const rest = chosen.filter((one) => one !== id);
		return rest.length === 0 ? null : { people: rest };
	}
	return chosen.length >= PEOPLE_MAX ? undefined : { people: [...chosen, id] };
}

/** A date value, or none. */
export type DateValue = { date: string; end?: string } | undefined;

/** The date `value` holds. */
export function dateOf(value: Value | undefined): DateValue {
	return value !== undefined && 'date' in value ? value : undefined;
}

const timeOf = (date: string): string => date.slice(11, 16);
const dayOf = (date: string): string => date.slice(0, 10);
const at = (day: string, time: string): string => (time === '' ? day : `${day}T${time}`);

/** A date whose end is not before its start: an end before it swaps with it. */
function ordered(date: string, end: string | undefined): Value {
	if (end === undefined) return { date };
	return end < date ? { date: end, end: date } : { date, end };
}

/** Day `day` picked for the start or the end, each keeping its time; with no date, it starts one. */
export function dayPicked(value: DateValue, which: 'start' | 'end', day: string): Value {
	if (value === undefined) return { date: day };
	if (which === 'start') return ordered(at(day, timeOf(value.date)), value.end);
	return ordered(value.date, at(day, timeOf(value.end ?? value.date)));
}

/** A time `HH:MM` set on the start or the end. */
export function timePicked(value: DateValue, which: 'start' | 'end', time: string): Value | undefined {
	if (value === undefined || !/^\d{2}:\d{2}$/.test(time)) return undefined;
	if (which === 'start') return ordered(at(dayOf(value.date), time), value.end);
	if (value.end === undefined) return undefined;
	return ordered(value.date, at(dayOf(value.end), time));
}

const pad2 = (n: number): string => String(n).padStart(2, '0');

/** *End date* ticked or not: ticked, the end is the start's day, an hour later when it has a time (offidia), and a
 * date with none starts today; unticked, the end goes. */
export function endSet(value: DateValue, on: boolean, now: Date): Value | null {
	if (!on) return value === undefined ? null : { date: value.date };
	const start = value?.date ?? localDay(now);
	if (value?.end !== undefined) return value;
	const time = timeOf(start);
	if (time === '') return { date: start, end: start };
	const [y, mo, d] = dayOf(start).split('-').map(Number);
	const [h, mi] = time.split(':').map(Number);
	const later = new Date(y, mo - 1, d, h + 1, mi);
	const end = `${later.getFullYear()}-${pad2(later.getMonth() + 1)}-${pad2(later.getDate())}T${pad2(later.getHours())}:${pad2(later.getMinutes())}`;
	return { date: start, end };
}

/** *Include time* ticked or not, for both ends at once: ticked, the start at 09:00 and the end at 09:00, or 10:00 on the
 * start's day (offidia), a date with none starting today; unticked, both lose their time. */
export function timeSet(value: DateValue, on: boolean, now: Date): Value | null {
	if (!on) {
		if (value === undefined) return null;
		return ordered(dayOf(value.date), value.end === undefined ? undefined : dayOf(value.end));
	}
	const day = value === undefined ? localDay(now) : dayOf(value.date);
	if (value !== undefined && timeOf(value.date) !== '') return value;
	const start = `${day}T09:00`;
	if (value?.end === undefined) return { date: start };
	const endDay = dayOf(value.end);
	return ordered(start, `${endDay}T${endDay === day ? '10:00' : '09:00'}`);
}

/** *Today*: the start moves to the reader's today, its time kept; an end before it goes. */
export function todayPicked(value: DateValue, now: Date): Value {
	const start = at(localDay(now), value === undefined ? '' : timeOf(value.date));
	const end = value?.end;
	return end !== undefined && end >= start ? { date: start, end } : { date: start };
}
