// A property in a formula (D-057): named as the member types it, by its id as it is stored. A rename then changes no
// formula, and two properties of one name are never mixed: a typed name borne by two is refused, and a stored id
// whose name is shared is shown by its id. Only references change in the text; its spaces, case and quotes stay.

import type { Field } from '../types';
import { functionNamed } from './functions';
import { FORMULA_MAX, closing, parse, tokenize } from './parse';
import type { FormulaFault, Token } from './parse';

/** Words that are never a property's bare name. */
const KEYWORDS = new Set(['true', 'false', 'and', 'or', 'not']);

/** Whether `tokens[i]` is a name written bare: not a keyword, not a function's name, not called, not after a dot. */
function bareAt(tokens: readonly Token[], i: number): boolean {
	const t = tokens[i];
	if (t.t !== 'id' || KEYWORDS.has(t.v.toLowerCase()) || functionNamed(t.v) !== undefined) return false;
	const next = tokens[i + 1];
	const prev = tokens[i - 1];
	if (next !== undefined && next.t === 'op' && next.v === '(') return false;
	return prev === undefined || prev.t !== 'op' || prev.v !== '.';
}

/** The quoted text of `prop("…")` starting at `tokens[i]`; undefined where none starts. */
function propAt(tokens: readonly Token[], i: number): (Token & { t: 'str' }) | undefined {
	const [t, open, arg, close] = [tokens[i], tokens[i + 1], tokens[i + 2], tokens[i + 3]];
	if (t.t !== 'id' || t.v.toLowerCase() !== 'prop') return undefined;
	if (open === undefined || open.t !== 'op' || open.v !== '(') return undefined;
	if (arg === undefined || arg.t !== 'str') return undefined;
	return close !== undefined && close.t === 'op' && close.v === ')' ? arg : undefined;
}

/** `name` quoted by `quote` so that it reads back as it is. */
function quoted(name: string, quote: string): string {
	const close = closing(quote);
	let out = '';
	for (const c of name) out += c === '\\' || c === close ? `\\${c}` : c;
	return quote + out + close;
}

function byName(fields: readonly Field[]): Map<string, Field[]> {
	const out = new Map<string, Field[]>();
	for (const field of fields) {
		const same = out.get(field.name);
		if (same === undefined) out.set(field.name, [field]);
		else same.push(field);
	}
	return out;
}

/** `text` with its edits made, the last first so the offsets before stay true. */
function edited(text: string, edits: ReadonlyArray<{ at: number; end: number; by: string }>): string {
	let out = text;
	for (const e of [...edits].reverse()) out = out.slice(0, e.at) + e.by + out.slice(e.end);
	return out;
}

/** What the member typed, as it is stored: every property, `prop("Name")` or a bare name, as `prop("#<id>")`. A
 * typed `prop("#<id>")` is already stored and stays. A fault for text that does not read, a name no live property
 * bears (`missing` quoted, `unknown` bare), or one two bear (`ambiguous`). */
export function toStored(text: string, fields: readonly Field[]): { text: string } | { fault: FormulaFault } {
	const read = parse(text);
	if ('fault' in read) return read;
	const lexed = tokenize(text);
	if ('fault' in lexed) return lexed;
	const tokens = lexed.tokens;
	const names = byName(fields);
	const edits: Array<{ at: number; end: number; by: string }> = [];
	for (let i = 0; i < tokens.length; i++) {
		const t = tokens[i];
		const arg = propAt(tokens, i);
		if (arg !== undefined) {
			i += 3;
			if (arg.v.startsWith('#')) continue;
			const span = { at: t.at, end: tokens[i].end };
			const same = names.get(arg.v) ?? [];
			if (same.length === 0) return { fault: { code: 'missing', ref: arg.v, ...span } };
			if (same.length > 1) return { fault: { code: 'ambiguous', name: arg.v, ...span } };
			edits.push({ at: arg.at, end: arg.end, by: `${arg.quote}#${same[0].id}${closing(arg.quote)}` });
		} else if (t.t === 'id' && bareAt(tokens, i)) {
			const same = names.get(t.v) ?? [];
			if (same.length === 0) return { fault: { code: 'unknown', name: t.v, at: t.at, end: t.end } };
			if (same.length > 1) return { fault: { code: 'ambiguous', name: t.v, at: t.at, end: t.end } };
			edits.push({ at: t.at, end: t.end, by: `prop("#${same[0].id}")` });
		}
	}
	const out = edited(text, edits);
	// an id may be longer than the name it stands for, so the stored text may pass the limit the typed one kept
	const again = out.length > FORMULA_MAX ? parse(out) : undefined;
	if (again !== undefined && 'fault' in again) {
		return { fault: { code: 'long', max: FORMULA_MAX, at: 0, end: text.length } };
	}
	return { text: out };
}

/** A stored formula as the member reads it: `prop("#<id>")` as `prop("Name")` where one live property alone bears
 * that name and it does not itself begin with `#`, else as it is. Text that does not read is answered as it is. */
export function toTyped(stored: string, fields: readonly Field[]): string {
	const lexed = tokenize(stored);
	if ('fault' in lexed) return stored;
	const tokens = lexed.tokens;
	const names = byName(fields);
	const byId = new Map(fields.map((field) => [field.id, field]));
	const edits: Array<{ at: number; end: number; by: string }> = [];
	for (let i = 0; i < tokens.length; i++) {
		const arg = propAt(tokens, i);
		if (arg === undefined || !arg.v.startsWith('#')) continue;
		i += 3;
		const field = byId.get(arg.v.slice(1));
		if (field === undefined || field.name.startsWith('#') || names.get(field.name)?.length !== 1) continue;
		edits.push({ at: arg.at, end: arg.end, by: quoted(field.name, arg.quote) });
	}
	return edited(stored, edits);
}
