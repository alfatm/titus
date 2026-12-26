// A CSV's lines into a database that stands (D-053), worked out before anything is made: which column fills which
// property (matched by name, then as the member chooses), and the way: every line a new row, or the rows bearing a
// line's key updated and the other lines added. Following the rules of an import (D-051), whatever does not fit, a
// cell or a whole line, is counted with its reason, never dropped unsaid. Nothing here writes: the caller shows the
// plan, and makes what it says once the member answers.

import { TITLE_MAX_CHARS } from '#lib/import/fit';
import { DATABASE_ROWS_MAX } from '#lib/import/read';
import { TITLE_NAMES, cellValue, csvPlain, cutText, guessFormat, guessType } from './csv';
import type { LeftWhy } from './csv';
import { NAME_MAX, PROPERTIES_MAX, TITLE, isComputed, newId } from './types';
import type { Database, Field, Option, Property, PropertyType, ReadWords, Row, Value } from './types';
import { filesText, parseValue, rowValue, sameValue } from './values';

/** A column made a new property of a guessed type. */
export const NEW_PROPERTY = '+';
/** A column left out. */
export const LEAVE_OUT = '';

/** Every line a new row, or the rows bearing a line's key updated and the rest added. */
export type CsvWay = 'add' | 'merge';

/** What the member chose. A column goes to `TITLE`, a property's id, `NEW_PROPERTY` or `LEAVE_OUT`; one not picked, or
 * picked for a property that no longer stands, goes where its name matches as the database stands now. `key`: the
 * title or a property; one no column fills as a key gives way to the first that does. */
export interface CsvChoices {
	picked: ReadonlyMap<number, string>;
	way: CsvWay;
	key: string | null;
}

export const FIRST_CHOICES: CsvChoices = { picked: new Map(), way: 'add', key: null };

/** The types a key may be of: a text, a number, a date, one option, a row's number; never a formula, whose result no line
 * can be read as. */
const KEY_TYPES: ReadonlySet<PropertyType | 'title'> = new Set([
	'title',
	'text',
	'url',
	'email',
	'phone',
	'number',
	'date',
	'select',
	'status',
	'row_number'
]);

/** What does not fit, one line a reason and column, with how many cells of the lines taken. */
export interface IntoLine {
	why: LeftWhy;
	/** The column's name as the file's first row gives it. */
	column: string;
	count: number;
}

/** Why a whole line is left out: an ID that names no number, an ID no row has, a key two rows bear. */
export type LineWhy = 'key_unreadable' | 'key_none' | 'key_shared';

/** A column of the file as the dialog lists it. */
export interface PlanColumn {
	/** As the file's first row gives it, trimmed. */
	name: string;
	/** Its first filled cell. */
	sample: string;
	/** Where it goes. */
	to: string;
	/** Another column goes to the same property: refused. */
	clash: boolean;
}

/** What a CSV's lines come to in a database, before anything is made. */
export interface CsvPlan {
	file: string;
	columns: PlanColumn[];
	/** Two columns go to one property: nothing can be made. */
	clash: boolean;
	way: CsvWay;
	/** What may be the key: the title or properties, in the order of their columns. */
	keys: string[];
	/** The key the lines are matched by; null when every line is added. */
	key: string | null;
	/** The rows to make, in the file's order: at most what the database can still hold. */
	rows: Array<{ title: string; values: Map<string, Value> }>;
	/** The rows to change and their cells that change (`TITLE` for the title). */
	updates: Array<{ row: string; cells: Map<string, Value> }>;
	/** Lines that name a row and change nothing in it. */
	unchanged: number;
	/** Of the rows to change, those not shown now (a filter, the search). */
	hidden: number;
	/** Lines that would be rows past what the database can still hold: not made. */
	over: number;
	/** The new properties, with their options; ids drawn. */
	properties: Property[];
	/** New options of the database's own properties. */
	options: Array<{ prop: string; option: Option }>;
	/** Cells that do not fit. */
	left: IntoLine[];
	/** Lines left out whole. */
	lines: Array<{ why: LineWhy; count: number }>;
}

/** How many options the new properties bring and the database's own gain. */
export function newOptions(plan: Pick<CsvPlan, 'options' | 'properties'>): number {
	return plan.options.length + plan.properties.reduce((n, p) => n + p.options.length, 0);
}

/** Where each column of `head` goes by its name in `database`: the column named as the title (else one named as titles
 * are, else the first) to the title, a column named as a property (the same name, else in another case) to it, any
 * other to a new property; the same as a new database's import reads it (`fromCsv`). */
export function matchColumns(head: readonly string[], database: Database): string[] {
	let titleCol = head.findIndex((h) => database.titleName !== '' && h.trim().toLocaleLowerCase() === database.titleName.toLocaleLowerCase());
	if (titleCol < 0) titleCol = head.findIndex((h) => TITLE_NAMES.test(h.trim()));
	if (titleCol < 0) titleCol = 0;
	const used = new Set<string>();
	return head.map((raw, col) => {
		if (col === titleCol) return TITLE;
		const cut = raw.trim().slice(0, NAME_MAX);
		const match =
			database.properties.find((p) => !used.has(p.id) && p.name === cut) ??
			database.properties.find((p) => !used.has(p.id) && p.name.toLocaleLowerCase() === cut.toLocaleLowerCase());
		if (match === undefined) return NEW_PROPERTY;
		used.add(match.id);
		return match.id;
	});
}

/** Whether a property is written by no member: the row's own facts, a row's number, the other side of a relation. */
function unwritten(property: Property): boolean {
	return isComputed(property) || property.mirror !== undefined;
}

/** Whether a cell says what the row holds: files by their text, so a link's own name, which no text carries, stays. */
function sameCell(held: Value | undefined, said: Value): boolean {
	if (held !== undefined && 'files' in held && 'files' in said) return filesText(held.files) === filesText(said.files);
	return sameValue(held, said);
}

/** A key as a text compares: trimmed, case aside. */
function textKey(text: string): string {
	return text.trim().toLocaleLowerCase();
}

/** A row's number as a line names it: `12`, or after the property's prefix and a hyphen (`TASK-12`), case aside. */
function numberNamed(field: Field, text: string): number | undefined {
	const named = /^(?:(.*)-)?(\d+)$/.exec(text.trim());
	if (named === null) return undefined;
	if (named[1] !== undefined && textKey(named[1]) !== textKey(field.prefix ?? '')) return undefined;
	const n = Number(named[2]);
	return Number.isSafeInteger(n) ? n : undefined;
}

/** The key a value says: texts by their trimmed text case aside, numbers and dates by their value, options by name. */
function valueKey(field: Field, value: Value | undefined): string | undefined {
	if (value === undefined) return undefined;
	if ('text' in value) return textKey(value.text) || undefined;
	if ('number' in value) return String(value.number);
	if ('date' in value) return JSON.stringify([value.date, value.end ?? null]);
	if ('options' in value) {
		const id = value.options[0];
		const name = field.options.find((o) => o.id === id)?.name;
		return name === undefined ? undefined : textKey(name) || undefined;
	}
	return undefined;
}

/** The key a row bears; undefined for none. */
function rowKey(field: Field, row: Row): string | undefined {
	if (field.type === 'row_number') return row.number === null ? undefined : String(row.number);
	return valueKey(field, rowValue(field, row));
}

/** The key a line's cell says: '' for an empty cell, undefined for one that does not read as the key's type. */
function lineKey(field: Field, text: string, words: ReadWords): string | undefined {
	const t = text.trim();
	if (t === '') return '';
	if (field.type === 'row_number') {
		const n = numberNamed(field, t);
		return n === undefined ? undefined : String(n);
	}
	if (field.type === 'title' || field.type === 'select' || field.type === 'status') return textKey(t);
	const parsed = parseValue({ ...field, type: field.type }, t, words);
	if (parsed === 'unreadable') return undefined;
	return parsed.value === null ? '' : valueKey(field, parsed.value);
}

/** A column of the plan: the title, a property it fills (a working copy whose options grow) and whether it is new, the
 * key alone (a property no member writes), or why its cells fit nowhere. */
type Target =
	| { title: true }
	| { property: Property; fresh: boolean }
	| { key: true }
	| { why: 'computed' | 'too_many_properties' | 'locked' };

/** Where a line's cells go: a row that stands, or a row to make. */
interface Gathered {
	title: string | null;
	values: Map<string, Value>;
	lines: number;
}

/**
 * The lines of `table` (its first row the names) into `database`, whose standing rows are `rows` (`shown` of them shown
 * now; null: all), as `choices` say; a person found by name as `memberNamed` finds one; no new property or option when
 * `locked` (D-039), each named among what does not fit. Rows are indexed by their key once, so ten thousand lines
 * against ten thousand rows are a lookup a line.
 */
export function planCsv(
	file: string,
	table: readonly string[][],
	database: Database,
	rows: readonly Row[],
	shown: ReadonlySet<string> | null,
	choices: CsvChoices,
	words: ReadWords,
	locked: boolean
): CsvPlan {
	const [head = [], ...body] = table.map((cells) => cells.map(csvPlain));
	const own = new Map(database.properties.map((p) => [p.id, p]));
	const matched = matchColumns(head, database);
	const to = head.map((_, col) => {
		const picked = choices.picked.get(col);
		const stands = picked !== undefined && (picked === TITLE || picked === NEW_PROPERTY || picked === LEAVE_OUT || own.has(picked));
		return stands ? picked : (matched[col] ?? LEAVE_OUT);
	});
	const taken = new Map<string, number>();
	for (const one of to) if (one !== NEW_PROPERTY && one !== LEAVE_OUT) taken.set(one, (taken.get(one) ?? 0) + 1);
	const clashes = (one: string): boolean => (taken.get(one) ?? 0) > 1;
	const columns = head.map((raw, col) => ({
		name: raw.trim(),
		sample: body.map((cells) => (cells[col] ?? '').trim()).find((text) => text !== '') ?? '',
		to: to[col],
		clash: clashes(to[col])
	}));

	// The key: among the columns that go, alone, to the title or a property of a key's type.
	const keyCols = new Map<string, number>();
	to.forEach((one, col) => {
		if (one === NEW_PROPERTY || one === LEAVE_OUT || clashes(one)) return;
		const field = one === TITLE ? { type: 'title' as const } : own.get(one);
		if (field !== undefined && KEY_TYPES.has(field.type) && (field.type === 'row_number' || !isComputed(field))) keyCols.set(one, col);
	});
	const keys = [...keyCols.keys()];
	const key = choices.way === 'add' ? null : choices.key !== null && keyCols.has(choices.key) ? choices.key : (keys[0] ?? null);
	const keyCol = key === null ? -1 : (keyCols.get(key) ?? -1);
	const keyField: Field | undefined = key === null ? undefined : key === TITLE ? { id: TITLE, name: database.titleName, type: 'title', options: [] } : own.get(key);

	const plan: CsvPlan = {
		file,
		columns,
		clash: columns.some((c) => c.clash),
		way: choices.way,
		keys,
		key,
		rows: [],
		updates: [],
		unchanged: 0,
		hidden: 0,
		over: 0,
		properties: [],
		options: [],
		left: [],
		lines: []
	};

	const lines = new Map<string, IntoLine>();
	const leftOf = (why: LeftWhy, col: number): IntoLine => {
		const name = (head[col] ?? '').trim();
		const k = `${why}\u0000${name}`;
		let one = lines.get(k);
		if (one === undefined) {
			one = { why, column: name, count: 0 };
			lines.set(k, one);
		}
		return one;
	};

	const targets = new Map<number, Target>();
	to.forEach((one, col) => {
		if (one === LEAVE_OUT || clashes(one)) return;
		if (one === TITLE) {
			targets.set(col, { title: true });
			return;
		}
		const property = own.get(one);
		if (property !== undefined) {
			if (!unwritten(property)) targets.set(col, { property: { ...property, options: [...property.options] }, fresh: false });
			else targets.set(col, col === keyCol ? { key: true } : { why: 'computed' });
			return;
		}
		const raw = head[col] ?? '';
		if (locked) {
			leftOf('locked', col);
			targets.set(col, { why: 'locked' });
			return;
		}
		if (database.properties.length + plan.properties.length >= PROPERTIES_MAX) {
			// named by its name too, so that a column of blank cells is not left out unsaid
			leftOf('too_many_properties', col);
			targets.set(col, { why: 'too_many_properties' });
			return;
		}
		const name = raw.trim();
		if (name.length > NAME_MAX) leftOf('name_cut', col);
		const cells = body.map((r) => (r[col] ?? '').trim()).filter((text) => text !== '');
		const made: Property = { id: newId(), name: name.slice(0, NAME_MAX), type: guessType(cells), options: [] };
		const format = made.type === 'number' ? guessFormat(cells) : undefined;
		if (format !== undefined) made.format = format;
		plan.properties.push(made);
		targets.set(col, { property: made, fresh: true });
	});

	// Each standing row by its key; a key two rows bear names neither.
	const index = new Map<string, string | null>();
	if (keyField !== undefined) {
		for (const row of rows) {
			const k = rowKey(keyField, row);
			if (k === undefined) continue;
			index.set(k, index.has(k) ? null : row.id);
		}
	}

	const room = Math.max(0, DATABASE_ROWS_MAX - rows.length);
	const made: Gathered[] = [];
	const madeBy = new Map<string, Gathered>();
	const touched = new Map<string, Gathered>();
	const faults = new Map<LineWhy, number>();
	const fault = (why: LineWhy): void => {
		faults.set(why, (faults.get(why) ?? 0) + 1);
	};

	for (const cells of body) {
		let into: Gathered | undefined;
		let fresh: string | null = null;
		// A row that stands is named by its key: the key's cell is not written over what it matched.
		let named = -1;
		if (keyField !== undefined) {
			const k = lineKey(keyField, cells[keyCol] ?? '', words);
			const hit = k === undefined || k === '' ? undefined : index.get(k);
			if (keyField.type === 'row_number' && (k === undefined || k === '')) {
				fault('key_unreadable');
				continue;
			}
			if (keyField.type === 'row_number' && hit === undefined) {
				fault('key_none');
				continue;
			}
			if (hit === null) {
				fault('key_shared');
				continue;
			}
			if (hit !== undefined) {
				named = keyCol;
				into = touched.get(hit);
				if (into === undefined) {
					into = { title: null, values: new Map(), lines: 0 };
					touched.set(hit, into);
				}
			} else if (k !== undefined && k !== '') {
				into = madeBy.get(k);
				fresh = k;
			}
		}
		if (into === undefined) {
			if (made.length >= room) {
				plan.over += 1;
				continue;
			}
			into = { title: null, values: new Map(), lines: 0 };
			made.push(into);
			if (fresh !== null) madeBy.set(fresh, into);
		}
		into.lines += 1;
		for (const [col, target] of targets) {
			const text = cells[col] ?? '';
			if (text.trim() === '' || col === named || 'key' in target) continue;
			if ('why' in target) {
				leftOf(target.why, col).count += 1;
				continue;
			}
			if ('title' in target) {
				const chars = Array.from(text.trim());
				if (chars.length > TITLE_MAX_CHARS) leftOf('cut', col).count += 1;
				into.title = chars.slice(0, TITLE_MAX_CHARS).join('');
				continue;
			}
			const cut = cutText(target.property, text);
			if (cut !== null) {
				into.values.set(target.property.id, { text: cut });
				leftOf('cut', col).count += 1;
				continue;
			}
			const value = cellValue(target.property, target.fresh, text, words, plan, locked);
			if (value === 'unreadable' || value === 'too_many_options' || value === 'locked') leftOf(value, col).count += 1;
			else if (value !== null) into.values.set(target.property.id, value);
		}
	}

	plan.rows = made.map((one) => ({ title: one.title ?? '', values: one.values }));
	const byId = new Map(rows.map((row) => [row.id, row]));
	for (const [id, one] of touched) {
		const row = byId.get(id);
		if (row === undefined) continue;
		const changed = new Map<string, Value>();
		if (one.title !== null && one.title !== row.title) changed.set(TITLE, { text: one.title });
		for (const [prop, value] of one.values) if (!sameCell(row.values.get(prop), value)) changed.set(prop, value);
		if (changed.size === 0) {
			plan.unchanged += one.lines;
			continue;
		}
		plan.updates.push({ row: id, cells: changed });
		if (shown !== null && !shown.has(id)) plan.hidden += 1;
	}
	plan.left = [...lines.values()];
	plan.lines = [...faults].map(([why, count]) => ({ why, count }));
	return plan;
}
