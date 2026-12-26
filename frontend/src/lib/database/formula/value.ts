// What a formula works with (D-057): its six types, known from the formula alone, and the values it makes. The empty
// value joins any type, so `if(empty(x), "", x * 2)` stays a number; two other types meeting make a text. A text is
// cut at the stored limit and a list at `LIST_MAX` while it is being made, so no chain of joins can grow past them.

import { dateWhole } from '#lib/editor/date-words';
import { TEXT_MAX } from '../types';

/** The type of a formula or of a part of it. */
export type FormulaType = 'empty' | 'number' | 'text' | 'check' | 'date' | 'list';

/** A date as stored: a wall clock, `YYYY-MM-DD` or `YYYY-MM-DDTHH:MM`, with an optional end. */
export interface FormulaDate {
	date: string;
	end?: string;
}

/** What a formula answers: empty (null), a number, a text, a check, a date, a list of texts. */
export type FormulaValue = null | number | string | boolean | FormulaDate | readonly string[];

/** The most items a list holds. */
export const LIST_MAX = 1_000;

/** The type two branches make together: the same type, the other one beside an empty, else a text. */
export function joinTypes(a: FormulaType, b: FormulaType): FormulaType {
	if (a === b || b === 'empty') return a;
	if (a === 'empty') return b;
	return 'text';
}

export function isDate(v: FormulaValue): v is FormulaDate {
	return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function isList(v: FormulaValue): v is readonly string[] {
	return Array.isArray(v);
}

/** A number as a formula keeps it: what 15 significant digits leave, empty when it is no finite number. */
export function num(n: number): number | null {
	return Number.isFinite(n) ? +n.toPrecision(15) + 0 : null;
}

/** A text as a formula answers it: the empty text is the empty value. */
export function text(s: string): string | null {
	return s === '' ? null : s;
}

/** A list as a formula answers it: cut at `LIST_MAX`, empty when it holds nothing. */
export function list(items: readonly string[]): readonly string[] | null {
	if (items.length === 0) return null;
	return items.length > LIST_MAX ? items.slice(0, LIST_MAX) : items;
}

/** How many characters `s` holds, not UTF-16 units. */
export function chars(s: string): number {
	let n = 0;
	for (let i = 0; i < s.length; i++) {
		const c = s.charCodeAt(i);
		if (c < 0xdc00 || c > 0xdfff || i === 0 || s.charCodeAt(i - 1) < 0xd800 || s.charCodeAt(i - 1) > 0xdbff) n++;
	}
	return n;
}

/** The first `n` characters of `s`, never half of one. */
export function firstChars(s: string, n: number): string {
	let count = 0;
	let i = 0;
	while (i < s.length && count < n) {
		const c = s.charCodeAt(i);
		i += c >= 0xd800 && c <= 0xdbff && i + 1 < s.length ? 2 : 1;
		count++;
	}
	return s.slice(0, i);
}

/** `parts` joined by `sep`, stopping once `TEXT_MAX` characters are there: what does not fit is never made. */
export function joinCut(parts: Iterable<string>, sep = ''): string {
	let out = '';
	let room = TEXT_MAX;
	let first = true;
	for (const part of parts) {
		const piece = first ? part : sep + part;
		first = false;
		// a character is one or two units, so a piece past twice the room cannot fit and is not counted whole
		const size = piece.length > 2 * room ? room + 1 : chars(piece);
		if (size > room) return out + firstChars(piece, room);
		out += piece;
		room -= size;
	}
	return out;
}

/** A value as `format` writes it: a number plainly, a check as `true` or `false`, a date as the language says it
 * whole, a list its items joined by `, `; empty for the empty value. */
export function asText(v: FormulaValue, locale: string): string {
	if (v === null) return '';
	if (typeof v === 'string') return v;
	if (typeof v === 'number') return String(v);
	if (typeof v === 'boolean') return v ? 'true' : 'false';
	if (isList(v)) return joinCut(v, ', ');
	const start = dateWhole(v.date, locale);
	return v.end === undefined ? start : `${start} → ${dateWhole(v.end, locale)}`;
}
