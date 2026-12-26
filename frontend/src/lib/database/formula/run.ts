// A checked formula worked out for one row (D-057). An empty number counts as 0 in arithmetic, as in offidia and in
// spreadsheets; a comparison with an empty side is false, so a row with no date is never overdue (offidia reads an
// empty date as before today); two empties are equal, an empty and 0 are not. What is no finite number is empty.
// Texts are ordered as the reader's language orders them. Two branches of different types are made one text here,
// each as `format` writes it, as `check` said they would be.

import { collator } from '../sort';
import type { Words } from '../types';
import { msOf } from './dates';
import { functionNamed } from './functions';
import type { Context } from './functions';
import type { Node } from './parse';
import { asText, isDate, isList, joinCut, num, text } from './value';
import type { FormulaValue } from './value';

export type { FormulaValue } from './value';

/** What a formula reads beside its own text: a property's value by its id, and the reader's words. */
export interface Env {
	value(id: string): FormulaValue;
	words: Words;
}

const n = (v: FormulaValue): number => (typeof v === 'number' ? v : 0);

function equal(a: FormulaValue, b: FormulaValue): boolean {
	if (a === null || b === null) return a === b;
	if (isDate(a) && isDate(b)) {
		const ends = a.end === undefined || b.end === undefined ? a.end === b.end : msOf(a.end) === msOf(b.end);
		return msOf(a.date) === msOf(b.date) && ends;
	}
	if (isList(a) && isList(b)) return a.length === b.length && a.every((item, i) => item === b[i]);
	return a === b;
}

/** Below 0 when `a` comes first; NaN for values that do not compare. */
function order(a: FormulaValue, b: FormulaValue, cx: Context): number {
	if (typeof a === 'number' && typeof b === 'number') return a - b;
	if (typeof a === 'string' && typeof b === 'string') return cx.names.compare(a, b);
	if (isDate(a) && isDate(b)) return msOf(a.date) - msOf(b.date);
	return NaN;
}

class Runner {
	private readonly cx: Context;

	constructor(private readonly env: Env) {
		this.cx = { words: env.words, names: collator(env.words.locale) };
	}

	/** `v` as the part `node` was checked to be: a branch of another type made the text `format` writes. */
	private shaped(node: Node, v: FormulaValue): FormulaValue {
		if (node.type !== 'text' || v === null || typeof v === 'string') return v;
		return text(asText(v, this.cx.words.locale));
	}

	eval(node: Node): FormulaValue {
		switch (node.kind) {
			case 'literal':
				if (typeof node.value === 'string') return text(node.value);
				return typeof node.value === 'number' ? num(node.value) : node.value;
			case 'reference': {
				if (node.bare) return this.call(node, node.ref, []);
				return node.ref.startsWith('#') ? this.env.value(node.ref.slice(1)) : null;
			}
			case 'call':
				return this.call(node, node.name, node.args);
			case 'negation':
				return num(-n(this.eval(node.operand)));
			case 'not':
				return this.eval(node.operand) !== true;
			case 'condition': {
				const test = this.eval(node.test);
				return this.shaped(node, this.eval(test === true ? node.yes : node.no));
			}
			case 'operator':
				return this.operator(node);
		}
	}

	private call(node: Node, name: string, args: readonly Node[]): FormulaValue {
		const fn = functionNamed(name);
		if (fn === undefined) return null;
		const v = fn.run(
			args.map((arg) => () => this.eval(arg)),
			this.cx
		);
		return this.shaped(node, v);
	}

	private operator(node: Node & { kind: 'operator' }): FormulaValue {
		const l = this.eval(node.left);
		switch (node.op) {
			case '&&':
				return l === true && this.eval(node.right) === true;
			case '||':
				return l === true || this.eval(node.right) === true;
			default:
				break;
		}
		const r = this.eval(node.right);
		switch (node.op) {
			case '+': {
				// unchecked, a text or a list on either side still joins, as `check` would have said
				const joins =
					node.type === undefined
						? typeof l === 'string' || typeof r === 'string' || isList(l) || isList(r)
						: node.type === 'text';
				if (!joins) return num(n(l) + n(r));
				const locale = this.cx.words.locale;
				return text(joinCut([asText(l, locale), asText(r, locale)]));
			}
			case '-':
				return num(n(l) - n(r));
			case '*':
				return num(n(l) * n(r));
			case '/':
				return num(n(l) / n(r));
			case '%':
				return num(n(l) % n(r));
			case '^':
				return num(n(l) ** n(r));
			case '==':
				return equal(l, r);
			case '!=':
				return !equal(l, r);
			case '<':
				return order(l, r, this.cx) < 0;
			case '>':
				return order(l, r, this.cx) > 0;
			case '<=':
				return order(l, r, this.cx) <= 0;
			default:
				return order(l, r, this.cx) >= 0;
		}
	}
}

/** The value of the checked formula `node` for one row, whose properties `env.value` answers by id. */
export function run(node: Node, env: Env): FormulaValue {
	return new Runner(env).eval(node);
}
