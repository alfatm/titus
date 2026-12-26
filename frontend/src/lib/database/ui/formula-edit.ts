// What the editor of a formula works out as the member types (D-057), with no DOM: the draft read and checked as it
// would be stored, the first row's result, the text a property is put in as, and the names completion offers at the
// caret. A draft is stored only when it reads, names live properties and checks; anything else is said, never stored.

import { withFormulas } from '../formula/columns';
import type { FormulaColumn } from '../formula/columns';
import { FUNCTIONS } from '../formula/functions';
import type { FormulaFunction } from '../formula/functions';
import { toStored, toTyped } from '../formula/names';
import type { FormulaFault } from '../formula/parse';
import { tokenize } from '../formula/parse';
import type { Field, Row, Value, Words } from '../types';

/** What a draft is: blank (stored as none), faulty (never stored), or right, with its stored text, its result's type
 * and the first row's value (undefined: no value, or no row). */
export type Review =
	| { blank: true; stored: '' }
	| { fault: FormulaFault }
	| { stored: string; type: Extract<FormulaColumn, { type: unknown }>['type']; value: Value | undefined; row: boolean };

/** The draft `text` of formula `self`, as it would be stored and worked out among `fields` (the title and every
 * property, other formulas with their text), over `sample` when there is a row. */
export function review(text: string, self: string, fields: readonly Field[], sample: Row | undefined, words: Words): Review {
	if (text.trim() === '') return { blank: true, stored: '' };
	const stored = toStored(text, fields);
	if ('fault' in stored) return stored;
	const formulas = fields.flatMap((f) => (f.expr === undefined || f.id === self ? [] : [{ id: f.id, expr: f.expr }]));
	formulas.push({ id: self, expr: stored.text });
	const worked = withFormulas(sample === undefined ? [] : [sample], fields, formulas, words);
	const column = worked.columns.get(self);
	if (column === undefined) return { blank: true, stored: '' };
	if ('fault' in column) return { fault: column.fault };
	const value = sample === undefined ? undefined : worked.rows[0]?.values.get(self);
	return { stored: stored.text, type: column.type, value, row: sample !== undefined };
}

/** How property `field` is put into a formula's text: as `toTyped` writes it, by its name where that is plain, else by
 * its id. */
export function refOf(field: Field, fields: readonly Field[]): string {
	return toTyped(`prop("#${field.id}")`, fields);
}

/** One name completion offers: a property, or a function. */
export type Suggestion = { field: Field } | { fn: FormulaFunction };

/** What completion offers at `caret` in `text`: the names starting with or holding what is typed, at most `max`, and
 * the span it replaces with the one picked. After `prop("` the properties alone; after a letter the properties and
 * the functions; inside a text, after a dot or a digit, nothing. */
export function suggestAt(
	text: string,
	caret: number,
	fields: readonly Field[],
	self: string,
	max = 8
): { from: number; items: Suggestion[]; quoted: boolean } | null {
	const before = text.slice(0, caret);
	const inProp = /prop\(\s*(["'“«])([^"'”»]*)$/i.exec(before);
	const others = fields.filter((f) => f.id !== self);
	const rank = (name: string, q: string): number => {
		const n = name.toLocaleLowerCase();
		return n.startsWith(q) ? 0 : n.includes(q) ? 1 : -1;
	};
	const ranked = <T>(items: readonly T[], name: (item: T) => string, q: string): T[] =>
		items
			.map((item) => ({ item, r: rank(name(item), q) }))
			.filter((one) => one.r >= 0)
			.sort((a, b) => a.r - b.r)
			.map((one) => one.item);
	if (inProp !== null) {
		const q = inProp[2].toLocaleLowerCase();
		const items = ranked(others, (f) => f.name, q).slice(0, max);
		return items.length === 0 ? null : { from: caret - inProp[2].length - 1, items: items.map((field) => ({ field })), quoted: true };
	}
	const lexed = tokenize(before);
	if ('fault' in lexed && lexed.fault.code === 'unclosed') return null;
	const word = /(^|[^\p{L}\p{N}_$.])([\p{L}_$][\p{L}\p{N}_$]*)$/u.exec(before);
	if (word === null) return null;
	const q = word[2].toLocaleLowerCase();
	const props = ranked(others, (f) => f.name, q).map((field): Suggestion => ({ field }));
	const fns = ranked(FUNCTIONS, (fn) => fn.name, q).map((fn): Suggestion => ({ fn }));
	const items = [...props, ...fns].slice(0, max);
	if (items.length === 0) return null;
	// a name typed whole and nothing else to offer needs no list
	if (items.length === 1 && 'fn' in items[0] && items[0].fn.name.toLowerCase() === q) return null;
	return { from: caret - word[2].length, items, quoted: false };
}

/** The text a suggestion puts in place of what was typed, and where the caret goes in it. */
export function insertion(item: Suggestion, fields: readonly Field[], quoted: boolean): { text: string; caret: number } {
	if ('fn' in item) {
		const text = `${item.fn.name}()`;
		return { text, caret: text.length - 1 };
	}
	const ref = refOf(item.field, fields);
	// after `prop("` what was typed is replaced from its quote on: the quote and the bracket close it
	const text = quoted ? ref.slice('prop('.length) : ref;
	return { text, caret: text.length };
}
