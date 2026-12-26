// Formulas read, checked and worked out for the formula tests, over properties named by a letter of their type.

import { words } from '../test-rows';
import { check } from './check';
import { parse } from './parse';
import type { FormulaFault, Node } from './parse';
import { run } from './run';
import type { FormulaType, FormulaValue } from './value';

/** The properties every test formula may name, by id: `#n` and `#m` numbers, `#t` and `#u` texts, `#c` a check, `#d`
 * and `#e` dates, `#l` a list. */
export const TYPES: Readonly<Record<string, FormulaType>> = {
	n: 'number',
	m: 'number',
	t: 'text',
	u: 'text',
	c: 'check',
	d: 'date',
	e: 'date',
	l: 'list'
};

export const typeOf = (id: string): FormulaType | undefined => (Object.hasOwn(TYPES, id) ? TYPES[id] : undefined);

/** The fault of `text`, read or checked; undefined when it has none. */
export function faultOf(text: string): FormulaFault | undefined {
	const read = parse(text);
	if ('fault' in read) return read.fault;
	const checked = check(read.node, typeOf);
	return 'fault' in checked ? checked.fault : undefined;
}

/** The type of `text`, which must read and check. */
export function typeOfText(text: string): FormulaType {
	const read = parse(text);
	if ('fault' in read) throw new Error(`${text}: ${read.fault.code}`);
	const checked = check(read.node, typeOf);
	if ('fault' in checked) throw new Error(`${text}: ${JSON.stringify(checked.fault)}`);
	return checked.type;
}

/** The checked tree of `text`. */
export function checked(text: string): Node {
	const read = parse(text);
	if ('fault' in read) throw new Error(`${text}: ${read.fault.code}`);
	const result = check(read.node, typeOf);
	if ('fault' in result) throw new Error(`${text}: ${JSON.stringify(result.fault)}`);
	return read.node;
}

/** What `text` answers for a row holding `values` (by property id), for a reader whose now is `now`. */
export function valueOf(text: string, values: Record<string, FormulaValue> = {}, now?: Date): FormulaValue {
	return run(checked(text), {
		value: (id) => (Object.hasOwn(values, id) ? values[id] : null),
		words: words(now)
	});
}

/** mulberry32: a small seeded generator. */
export function rng(seed: number): () => number {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}
