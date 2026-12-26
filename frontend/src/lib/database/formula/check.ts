// A formula's type, worked out from the formula alone (D-057), never from the rows: offidia takes the type of the first
// row that holds something, so a column's type moved with its rows. Strict where offidia guesses: arithmetic takes
// numbers, `and`, `or`, `not` and `if` take checks, a comparison takes two of one type; a fault names the function
// that would have made the value fit (`toNumber`, `dateAdd`). The empty value joins any type.

import { UNIT_WORDS, unitOf } from './dates';
import { argOf, arityOf, functionNamed } from './functions';
import type { FormulaFunction } from './functions';
import type { FormulaFault, Node, Span } from './parse';
import { joinTypes } from './value';
import type { FormulaType } from './value';

export type { FormulaType } from './value';

class Stop {
	constructor(readonly fault: FormulaFault) {}
}

/** The function that would turn `found` into one of `wanted`, where there is one a formula may name. */
function convert(wanted: readonly FormulaType[], found: FormulaType): string | undefined {
	if (wanted.includes('number') && found === 'text') return 'toNumber';
	if (wanted.includes('date') && found === 'text') return 'parseDate';
	if (wanted.includes('text') && found !== 'check') return 'format';
	return undefined;
}

function wrong(at: Span, wanted: readonly FormulaType[], found: FormulaType, use = convert(wanted, found)): Stop {
	const fault: FormulaFault = { code: 'type', wanted, found, at: at.at, end: at.end };
	return new Stop(use === undefined ? fault : { ...fault, use });
}

/** `t` when it is one of `wanted` or empty; a fault at `at` otherwise. */
function want(at: Span, t: FormulaType, wanted: readonly FormulaType[]): FormulaType {
	if (t !== 'empty' && !wanted.includes(t)) throw wrong(at, wanted, t);
	return t;
}

const ORDERED: readonly FormulaType[] = ['number', 'text', 'date'];

class Checker {
	constructor(private readonly typeOf: (id: string) => FormulaType | undefined) {}

	visit(node: Node): FormulaType {
		const type = this.typeHere(node);
		node.type = type;
		return type;
	}

	private typeHere(node: Node): FormulaType {
		switch (node.kind) {
			case 'literal':
				if (typeof node.value === 'number') return 'number';
				if (typeof node.value === 'boolean') return 'check';
				return node.value === '' ? 'empty' : 'text';
			case 'reference':
				return this.reference(node);
			case 'call': {
				const fn = functionNamed(node.name);
				if (fn === undefined) throw new Stop({ code: 'function', name: node.name, at: node.at, end: node.end });
				return this.call(fn, node.args, node);
			}
			case 'negation':
				want(node.operand, this.visit(node.operand), ['number']);
				return 'number';
			case 'not':
				want(node.operand, this.visit(node.operand), ['check']);
				return 'check';
			case 'condition': {
				want(node.test, this.visit(node.test), ['check']);
				return joinTypes(this.visit(node.yes), this.visit(node.no));
			}
			case 'operator':
				return this.operator(node);
		}
	}

	private reference(node: Node & { kind: 'reference' }): FormulaType {
		if (node.bare) {
			const fn = functionNamed(node.ref);
			if (fn === undefined) throw new Stop({ code: 'unknown', name: node.ref, at: node.at, end: node.end });
			return this.call(fn, [], node);
		}
		const type = node.ref.startsWith('#') ? this.typeOf(node.ref.slice(1)) : undefined;
		if (type === undefined) throw new Stop({ code: 'missing', ref: node.ref, at: node.at, end: node.end });
		return type;
	}

	private call(fn: FormulaFunction, args: readonly Node[], at: Span): FormulaType {
		const { min, max } = arityOf(fn);
		if (args.length < min || (max !== null && args.length > max)) {
			throw new Stop({ code: 'arguments', name: fn.name, min, max, at: at.at, end: at.end });
		}
		const types = args.map((arg, i) => {
			const takes = argOf(fn, i, args.length)?.of ?? 'any';
			if (takes === 'unit') return this.unit(arg);
			const t = this.visit(arg);
			return takes === 'any' ? t : want(arg, t, takes);
		});
		return typeof fn.result === 'function' ? fn.result(types) : fn.result;
	}

	/** A unit: a literal text naming one, never a value worked out, so a wrong word is known before any row. */
	private unit(node: Node): FormulaType {
		const word = node.kind === 'literal' && typeof node.value === 'string' ? node.value : null;
		if (word === null || unitOf(word) === undefined) {
			throw new Stop({ code: 'unit', unit: word, units: UNIT_WORDS, at: node.at, end: node.end });
		}
		node.type = 'text';
		return 'text';
	}

	private operator(node: Node & { kind: 'operator' }): FormulaType {
		const l = this.visit(node.left);
		const r = this.visit(node.right);
		switch (node.op) {
			case '+':
				if (l === 'text' || l === 'list' || r === 'text' || r === 'list') return 'text';
				if (l === 'date' || r === 'date') throw wrong(node, ['number'], 'date', 'dateAdd');
				want(node.left, l, ['number']);
				want(node.right, r, ['number']);
				return 'number';
			case '-':
				if (l === 'date') throw wrong(node, ['number'], 'date', r === 'date' ? 'dateBetween' : 'dateSubtract');
				want(node.left, l, ['number']);
				want(node.right, r, ['number']);
				return 'number';
			case '*':
			case '/':
			case '%':
			case '^':
				want(node.left, l, ['number']);
				want(node.right, r, ['number']);
				return 'number';
			case '&&':
			case '||':
				want(node.left, l, ['check']);
				want(node.right, r, ['check']);
				return 'check';
			case '==':
			case '!=':
				if (l !== 'empty' && r !== 'empty' && l !== r) throw wrong(node.right, [l], r);
				return 'check';
			default:
				want(node.left, l, ORDERED);
				want(node.right, r, ORDERED);
				if (l !== 'empty' && r !== 'empty' && l !== r) throw wrong(node.right, [l], r);
				return 'check';
		}
	}
}

/** The type of the formula `node`, or the first fault in it; every part of the tree is given its type, which `run`
 * reads. `typeOf` answers the type of a property by its id, undefined for one that does not stand. */
export function check(
	node: Node,
	typeOf: (id: string) => FormulaType | undefined
): { type: FormulaType } | { fault: FormulaFault } {
	try {
		return { type: new Checker(typeOf).visit(node) };
	} catch (e) {
		if (e instanceof Stop) return { fault: e.fault };
		throw e;
	}
}
