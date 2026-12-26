// What an editor of one cell is given, and the pure steps its editors take: text typed into a value, an option or a
// member picked or taken off, a date's day, end, time or today changed. No DOM: the components call these and hand the
// answer to `set`, so every rule here is tested without a browser.

import { localDay } from '#lib/editor/date-words';
import { COLOR_NAMES } from '#lib/editor/model/schema';
import { TITLE_MAX_CHARS } from '#lib/import/fit';
import type { PageTarget } from '#lib/editor/page-ops';
import type { DatabaseEdit } from '../edit';
import type { PickRule } from '../sub-items';
import { parseValue } from '../values';
import { PEOPLE_MAX, ROWS_MAX, STATUS_GROUPS, VALUE_OPTIONS_MAX } from '../types';
import type { Database, Field, Option, Property, ReadWords, RelatedState, Row, Value } from '../types';

/** What an editor of one cell is given. The owner stores; an editor never does. */
export interface CellAsk {
	field: Field; // title included; never a computed type
	value: Value | undefined; // what the type reads now (`rowValue`); follows the row while the editor is open
	words: ReadWords;
	members: readonly { id: string; name: string }[];
	edit: DatabaseEdit | null; // null: options cannot be made or changed here (a locked database)
	set(value: Value | null): void; // one change, null clears; never called for no change; stored through `toStore`
	close(to: 'stay' | 'next' | 'back' | 'down'): void; // Tab, Shift+Tab, Enter; Escape is 'stay' with nothing written
	related?: RelatedPick | null; // a relation's rows to pick from; absent or null: none is read here
	unseen?: number; // the rows the value holds that do not show (in the trash, moved out): kept, and counted
	row?: string; // the row edited, where files may be uploaded into it; absent for many rows at once
	rule?: PickRule; // a relation saying the parent (D-064) or what a row waits for (D-065), or its other side: rows never offered, one row at most
}

/** What the picker of a relation is given by the owner, who reads the related databases (D-055). */
export interface RelatedPick {
	/** The rows of `target` outside the trash, in their order; undefined while they are not read. */
	rows(target: string): readonly Row[] | undefined;
	state(target: string): RelatedState;
	/** Make a row titled `title` in `target`, shown at once: its id; null when none can be made there. */
	create(target: string, title: string): string | null;
	/** The most rows any of `rows` keeps unseen in `field` (in the trash, moved out): what `CellAsk.unseen` says. */
	unseen(field: Field, rows: readonly string[]): number;
	/** The rule `field` keeps when it says the parent of `rows` (D-064), what they wait for (D-065), or its other side: what `CellAsk.rule` says. */
	rule?(field: Field, rows: readonly string[]): PickRule | undefined;
}

/** A database a relation may name: its page, title, icon, and the titles of the pages above it. */
export interface RelatedTarget {
	id: string;
	title: string;
	icon: string | null;
	path: string;
}

/** What making a relation and its menu are given by the owner beside picking (D-055). */
export interface Relations extends RelatedPick {
	/** This database's page id. */
	readonly self: string;
	/** The databases a relation may name; undefined while they are being read. */
	databases(): readonly RelatedTarget[] | undefined;
	/** The other side of relation `relation` on `target`, as it stands there: null when there is none, undefined while
	 * `target` is not read. */
	otherSide(target: string, relation: string): Field | null | undefined;
	/** The relation the other side `field` reads, on its database; undefined while that is not read, or it is gone. */
	sideOf(field: Field): Field | undefined;
	/** The properties of `target` as its document holds them, which a rollup reads (D-061); undefined while it is not
	 * here. */
	database(target: string): Database | undefined;
	/** Make on `target` the other side of `relation`, named `name`, once its document is here: made (or already
	 * standing), or why not. */
	showOther(target: string, relation: string, name: string): Promise<'made' | 'locked' | 'refused'>;
	/** Delete the other side `other` of `target`: a function bringing it back; null when that document cannot be
	 * written now. */
	hideOther(target: string, other: string): (() => void) | null;
	/** Have the rows of `targets` read, as a button's editor counts the rows its filter passes (D-071). */
	hold?(targets: readonly string[]): void;
	/** The pages a button may open, as the app's page picker lists them; undefined while they are being read. */
	pages?(): readonly PageTarget[] | undefined;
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

/** The ids of rows a relation's `value` holds. */
export function chosenRows(value: Value | undefined): string[] {
	return value !== undefined && 'rows' in value ? value.rows : [];
}

/** How many rows a relation's value may name beside `unseen` rows it keeps and does not show; an other side holds
 * nothing of its own and has no limit (each holder has its own, said when it is reached). */
export function rowsRoom(field: Field, unseen: number): number {
	return field.mirror !== undefined ? Infinity : Math.max(0, ROWS_MAX - unseen);
}

/** The value after related row `id` was picked or taken off: taken off when chosen, else put last. `'full'` when it
 * would pass the room `rowsRoom` leaves, and nothing changes. */
export function rowPicked(field: Field, value: Value | undefined, id: string, unseen: number): Value | null | 'full' {
	const chosen = chosenRows(value);
	if (chosen.includes(id)) {
		const rest = chosen.filter((one) => one !== id);
		return rest.length === 0 ? null : { rows: rest };
	}
	return chosen.length >= rowsRoom(field, unseen) ? 'full' : { rows: [...chosen, id] };
}

/** How many found rows a picker lists at once. */
export const FOUND_SHOWN = 100;

/** The rows of `rows` whose title holds `query`, case aside, in their order (an untitled one by the untitled word): the
 * first `FOUND_SHOWN`, and how many more there are; and the title *Create* offers, when no row bears it whole. */
export function relatedFound(rows: readonly Row[], query: string, words: Pick<ReadWords, 'locale' | 'untitled'>): { rows: Row[]; more: number; create: string | null } {
	const q = query.trim();
	const lower = q.toLocaleLowerCase(words.locale);
	const titleOf = (row: Row): string => (row.title.trim() === '' ? words.untitled : row.title).toLocaleLowerCase(words.locale);
	const found = lower === '' ? rows : rows.filter((row) => titleOf(row).includes(lower));
	const create = q !== '' && !rows.some((row) => row.title.trim().toLocaleLowerCase(words.locale) === lower) ? q : null;
	return { rows: found.slice(0, FOUND_SHOWN), more: Math.max(0, found.length - FOUND_SHOWN), create };
}
