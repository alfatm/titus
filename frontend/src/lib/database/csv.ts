// CSV of a database (D-053). Export writes a view's shown columns in its order (RFC 4180, CRLF, a BOM for spreadsheet
// programs), each cell as it reads back in; a cell a spreadsheet would run as a formula is written after an apostrophe.
// Import takes a table already read (`import/csv.ts` reads the text): the first row names the properties, the column
// named as the title (else the first) becomes the titles, a column named as a property of the database fills it, and
// any other becomes a new property of a guessed type, offidia's guesses (db-csv.js). Following the rules of an import
// (D-051), whatever does not fit is listed with its reason, never dropped unsaid.

import { dateText } from '#lib/editor/model/date';
import { exportName } from '#lib/editor/model/markdown';
import { COLOR_NAMES } from '#lib/editor/model/schema';
import { NO, YES, currencyIn, filesText, momentOf, numberIn, parseValue, relatedTitles, rowNumberLabel, rowValue, typedDate, typedNumber } from './values';
import { NAME_MAX, OPTIONS_MAX, OPTION_TYPES, PROPERTIES_MAX, TEXT_MAX, fieldOf, isComputed, newId } from './types';
import type { Database, Field, NumberFormat, Option, Property, PropertyType, ReadWords, Row, Value, View, Words } from './types';

/** A cell's text as it reads back in: a checkbox `Yes`/`No`, a number as it is stored, a date as stored with a
 * range's end after an arrow, options and people by name, a moment as the server sent it; a relation's rows by their
 * titles, which do not read back in yet; a row's number as shown, after its prefix (D-058); files as `filesText`
 * says them, an upload by its name, which does not read back in, a link by its address, which does (D-059). */
function csvText(field: Field, row: Row, words: Words): string {
	const moment = momentOf(field, row);
	if (moment !== undefined) return moment;
	const v = rowValue(field, row);
	if (field.type === 'checkbox') return v === undefined ? 'No' : 'Yes';
	if (v === undefined) return '';
	if ('text' in v) return v.text;
	if (field.type === 'row_number' && 'number' in v) return rowNumberLabel(field, v.number);
	if ('number' in v) return String(v.number);
	if ('check' in v) return 'Yes';
	if ('options' in v) {
		const names = new Map(field.options.map((o) => [o.id, o.name]));
		return v.options.map((id) => names.get(id) ?? '').join(', ');
	}
	if ('date' in v) return v.end === undefined ? dateText(v.date) : `${dateText(v.date)} → ${dateText(v.end)}`;
	if ('rows' in v) return relatedTitles(field, v.rows, words).join(', ');
	if ('files' in v) return filesText(v.files);
	return v.people.map((id) => words.member(id)).join(', ');
}

/** One cell of the file: after an apostrophe when it starts as a formula and is no number, quoted when it holds a
 * quote, a comma or a line break. */
function csvCell(text: string): string {
	const safe = /^[=+\-@]/.test(text) && numberIn(text) === undefined ? `'${text}` : text;
	return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** A cell without the apostrophe `csvCell` defused it with, so a phone (`+7 900…`) comes back as it was. */
export function csvPlain(text: string): string {
	return /^'[=+\-@]/.test(text) ? text.slice(1) : text;
}

/** `rows` as a CSV of `view`'s shown columns in its order, the first line their names (the title's is
 * `database.titleName`, which the caller fills with its word when empty). */
export function toCsv(rows: readonly Row[], view: View, database: Database, words: Words): string {
	const fields = view.columns
		.filter((c) => !c.hidden)
		.map((c) => fieldOf(database, c.prop))
		// a button holds nothing to write (D-071)
		.filter((f): f is Field => f !== undefined && f.type !== 'button');
	const lines = [fields.map((f) => csvCell(f.name)), ...rows.map((row) => fields.map((f) => csvCell(csvText(f, row, words))))];
	return `﻿${lines.map((cells) => cells.join(',')).join('\r\n')}`;
}

/** The rows of a grouped view in the order it shows them, group after group, each once: a row standing in several
 * groups (options of a multi-select, people) is written where it first shows. */
export function groupedOnce(groups: readonly { rows: readonly Row[] }[]): Row[] {
	const seen = new Set<string>();
	const out: Row[] = [];
	for (const group of groups) {
		for (const row of group.rows) {
			if (seen.has(row.id)) continue;
			seen.add(row.id);
			out.push(row);
		}
	}
	return out;
}

/** The file a view's CSV is saved as: `<database's title> – <view's name>.csv`, each part made safe for a file's name
 * (`exportName`), an untitled database under `untitled`. */
export function csvFileName(title: string, viewName: string, untitled: string): string {
	const view = exportName(viewName, '');
	const base = exportName(title, untitled);
	return `${[base, view].filter((part) => part !== '').join(' – ')}.csv`;
}

/** Why a cell of an import fits nowhere. */
export type LeftWhy =
	/** The text is no value of its column's type. */
	| 'unreadable'
	/** The column is a property no member writes (created, edited). */
	| 'computed'
	/** A column past `PROPERTIES_MAX` properties: its name (row 0), then each of its cells. */
	| 'too_many_properties'
	/** A new option past `OPTIONS_MAX` of its property. */
	| 'too_many_options'
	/** A column's name past `NAME_MAX`: the property takes it cut. */
	| 'name_cut'
	/** A text past `TEXT_MAX` characters: the value holds its first ones. */
	| 'cut'
	/** The database is locked: a column that would be a new property (its name, row 0, then each of its cells), or a
	 * cell naming an option its property has not. */
	| 'locked';

/** A cell that fits nowhere: its row in the table (0 the names), its column, its text, the reason. */
export interface Left {
	row: number;
	column: number;
	text: string;
	why: LeftWhy;
}

export interface CsvImport {
	/** The new properties, ids drawn, options with them. */
	properties: Property[];
	/** New options of the database's own properties. */
	options: Array<{ prop: string; option: Option }>;
	/** For a new database: the name of the title's column. */
	titleName: string | null;
	/** The column that gives the rows' titles; -1 for an empty table. */
	titleColumn: number;
	/** The columns that fill a property the database has, by the column's place; one it fills by itself is none. */
	matched: Array<{ column: number; prop: string }>;
	rows: Array<{ title: string; values: Map<string, Value> }>;
	left: Left[];
}

export const TITLE_NAMES = /^(?:name|title|название|имя|заголовок)$/i;
/** A day with its year, in digits or with its month's name (`December 25, 2026`, as Notion exports one), and a time. */
const DAY_LIKE = String.raw`(?:\d{4}[-./]\d{1,2}[-./]\d{1,2}|\d{1,2}\.\d{1,2}\.\d{4}|\p{L}{3,}\.?\s\d{1,2},?\s\d{4}|\d{1,2}\s\p{L}{3,}\.?\s\d{4}(?:\sг\.?)?)(?:[T\s]\d{1,2}:\d{2}(?:\s?[AaPp][Mm])?)?`;
const DATE_LIKE = new RegExp(`^${DAY_LIKE}(?:\\s*→\\s*${DAY_LIKE})?$`, 'u');
/** What reads a day that names its year: neither today nor the language changes it. */
const ANY_DAY = { now: new Date(0), locale: 'en' };

/** Whether `text` is a date that exists, written with its year. */
function isDate(text: string): boolean {
	return DATE_LIKE.test(text) && typedDate(text, ANY_DAY) !== undefined;
}

/** Whether `text` is a number that a number's value says whole: not a code or a phone (`007`, `+7900`, `8 900 12`), nor
 * one of more digits than a number keeps. */
function isAmount(text: string): boolean {
	if (typedNumber(text) === undefined || /^\+|^-?0\d/.test(text)) return false;
	const grouped = !/\d\s+\d/.test(text) || /^\D*\d{1,3}(?:\s\d{3})+(?:[.,]\d+)?\D*$/.test(text);
	return grouped && text.replace(/\D/g, '').length <= 15;
}

/** The format a new number column of `cells` (its filled ones) is shown in: the currency every cell names by one sign
 * or code, a percent where every cell ends in `%`; plain otherwise, mixed signs among them. */
export function guessFormat(cells: readonly string[]): NumberFormat | undefined {
	const currency = cells.length === 0 ? undefined : currencyIn(cells[0] ?? '');
	if (currency !== undefined && cells.every((text) => currencyIn(text) === currency)) return currency;
	if (cells.length > 0 && cells.every((text) => text.endsWith('%'))) return 'percent';
	return undefined;
}

/** offidia's `inferType`, the first wave's types: numbers, ticks, dates, links, addresses, short comma lists, few
 * repeated words; else text. A type is guessed only when every cell reads as its value. */
export function guessType(cells: readonly string[]): PropertyType {
	const xs = cells.map((c) => c.trim()).filter((c) => c !== '');
	if (xs.length === 0) return 'text';
	if (xs.every(isAmount)) return 'number';
	if (xs.every((v) => YES.test(v) || NO.test(v))) return 'checkbox';
	if (xs.every(isDate)) return 'date';
	if (xs.every((v) => /^https?:\/\/\S+$/i.test(v))) return 'url';
	if (xs.every((v) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v))) return 'email';
	const parts = xs.flatMap((v) => v.split(/\s*,\s*/));
	if (xs.some((v) => /,\s/.test(v)) && parts.every((s) => s.length <= 30) && new Set(parts).size <= Math.max(12, xs.length)) {
		return 'multi_select';
	}
	const distinct = new Set(xs);
	if (xs.length >= 3 && distinct.size <= Math.max(2, Math.min(20, Math.ceil(xs.length / 2))) && xs.every((v) => v.length <= 40)) {
		return 'select';
	}
	return 'text';
}

/** A column of the import: the property it fills (a working copy whose options grow), whether it is new, or why it
 * fills none. */
type Target = { property: Property; fresh: boolean } | { why: 'computed' | 'too_many_properties' | 'locked' };

/**
 * A table read from a CSV as rows of `database` (null: of a new one). See the file's head for the rules; the
 * caller makes the new properties and options, then the rows, and tells the member what `left` lists. `locked`: the
 * database takes no new property and no new option (D-039), so a column that would be one and a cell naming one are
 * listed as `locked`, and the rows still come.
 */
export function fromCsv(table: readonly string[][], database: Database | null, words: ReadWords, locked = false): CsvImport {
	const out: CsvImport = { properties: [], options: [], titleName: null, titleColumn: -1, matched: [], rows: [], left: [] };
	if (table.length === 0) return out;
	const [head, ...body] = table.map((cells) => cells.map(csvPlain));
	const own = database?.properties ?? [];
	let titleCol = head.findIndex((h) =>
		database !== null && database.titleName !== '' ? h.trim().toLocaleLowerCase() === database.titleName.toLocaleLowerCase() : false
	);
	if (titleCol < 0) titleCol = head.findIndex((h) => TITLE_NAMES.test(h.trim()));
	if (titleCol < 0) titleCol = 0;
	out.titleColumn = titleCol;
	if (database === null) out.titleName = (head[titleCol] ?? '').trim().slice(0, NAME_MAX);
	const used = new Set<string>();
	const targets = new Map<number, Target>();
	head.forEach((raw, col) => {
		if (col === titleCol) return;
		const name = raw.trim();
		if (name.length > NAME_MAX) out.left.push({ row: 0, column: col, text: raw, why: 'name_cut' });
		const cut = name.slice(0, NAME_MAX);
		const match =
			own.find((p) => !used.has(p.id) && p.name === cut) ??
			own.find((p) => !used.has(p.id) && p.name.toLocaleLowerCase() === cut.toLocaleLowerCase());
		if (match !== undefined) {
			used.add(match.id);
			// the other side of a relation is read from the rows that hold it, never written (D-055)
			if (isComputed(match) || match.mirror !== undefined) {
				targets.set(col, { why: 'computed' });
				return;
			}
			out.matched.push({ column: col, prop: match.id });
			targets.set(col, { property: { ...match, options: [...match.options] }, fresh: false });
			return;
		}
		if (locked) {
			out.left.push({ row: 0, column: col, text: raw, why: 'locked' });
			targets.set(col, { why: 'locked' });
			return;
		}
		if (own.length + out.properties.length >= PROPERTIES_MAX) {
			// named by its name too, so that a column of blank cells is not left out unsaid
			out.left.push({ row: 0, column: col, text: raw, why: 'too_many_properties' });
			targets.set(col, { why: 'too_many_properties' });
			return;
		}
		const cells = body.map((r) => (r[col] ?? '').trim()).filter((text) => text !== '');
		const property: Property = { id: newId(), name: cut, type: guessType(cells), options: [] };
		const format = property.type === 'number' ? guessFormat(cells) : undefined;
		if (format !== undefined) property.format = format;
		out.properties.push(property);
		targets.set(col, { property, fresh: true });
	});
	body.forEach((cells, i) => {
		const row = i + 1;
		const values = new Map<string, Value>();
		for (const [col, target] of targets) {
			const text = cells[col] ?? '';
			if (text.trim() === '') continue;
			if (!('property' in target)) {
				out.left.push({ row, column: col, text, why: target.why });
				continue;
			}
			const cut = cutText(target.property, text);
			if (cut !== null) {
				values.set(target.property.id, { text: cut });
				out.left.push({ row, column: col, text, why: 'cut' });
				continue;
			}
			const value = cellValue(target.property, target.fresh, text, words, out, locked);
			if (value === 'unreadable' || value === 'too_many_options' || value === 'locked') out.left.push({ row, column: col, text, why: value });
			else if (value !== null) values.set(target.property.id, value);
		}
		out.rows.push({ title: (cells[titleCol] ?? '').trim(), values });
	});
	return out;
}

/** The types whose value is a text. */
const TEXT_VALUE_TYPES: ReadonlySet<PropertyType> = new Set(['text', 'url', 'email', 'phone']);

/** A cell of a text's type past `TEXT_MAX` characters (code points, as the server counts them), trimmed and cut to
 * them; null for any other. */
export function cutText(property: Property, text: string): string | null {
	const t = text.trim();
	if (!TEXT_VALUE_TYPES.has(property.type) || t.length <= TEXT_MAX) return null;
	const chars = Array.from(t);
	return chars.length > TEXT_MAX ? chars.slice(0, TEXT_MAX).join('') : null;
}

/** One cell as a value of `property`, making the options it names that the property has not, within its limit and
 * unless the database is `locked`. */
export function cellValue(
	property: Property,
	fresh: boolean,
	text: string,
	words: ReadWords,
	out: Pick<CsvImport, 'options'>,
	locked: boolean
): Value | null | 'unreadable' | 'too_many_options' | 'locked' {
	const parsed = parseValue(property, text, words);
	if (parsed === 'unreadable') return parsed;
	if (parsed.newOptions.length === 0) return parsed.value;
	if (locked) return 'locked';
	if (!OPTION_TYPES.has(property.type) || property.options.length + parsed.newOptions.length > OPTIONS_MAX) return 'too_many_options';
	const ids = parsed.value !== null && 'options' in parsed.value ? [...parsed.value.options] : [];
	for (const name of parsed.newOptions) {
		const option: Option = { id: newId(), name: name.slice(0, NAME_MAX), color: COLOR_NAMES[property.options.length % COLOR_NAMES.length] };
		if (property.type === 'status') option.group = 'todo';
		property.options.push(option);
		if (!fresh) out.options.push({ prop: property.id, option });
		ids.push(option.id);
	}
	return { options: property.type === 'multi_select' ? ids : ids.slice(0, 1) };
}
