/**
 * Reading a formula's text (D-057): offidia's precedence, every fault with its span, the limits, and that no text makes
 * `parse` throw. Each test names the mutation it catches.
 */

import { describe, expect, it } from 'vitest';

import { DEPTH_MAX, FORMULA_MAX, parse } from './parse';
import type { Node } from './parse';
import { rng } from './test-formula';

/** The tree as a short prefix text. */
function show(n: Node): string {
	switch (n.kind) {
		case 'literal':
			return JSON.stringify(n.value);
		case 'reference':
			return n.bare ? n.ref : `prop:${n.ref}`;
		case 'call':
			return `${n.name}(${n.args.map(show).join(' ')})`;
		case 'operator':
			return `(${n.op} ${show(n.left)} ${show(n.right)})`;
		case 'negation':
			return `(- ${show(n.operand)})`;
		case 'not':
			return `(! ${show(n.operand)})`;
		case 'condition':
			return `(? ${show(n.test)} ${show(n.yes)} ${show(n.no)})`;
	}
}

function tree(text: string): string {
	const read = parse(text);
	if ('fault' in read) throw new Error(`${text}: ${JSON.stringify(read.fault)}`);
	return show(read.node);
}

function fault(text: string): unknown {
	const read = parse(text);
	return 'fault' in read ? read.fault : undefined;
}

describe('precedence', () => {
	// Mutation: unary minus binding tighter than `^`, or `^` left-binding.
	it('binds ^ to the right and above unary minus', () => {
		expect(tree('-2^2')).toBe('(- (^ 2 2))');
		expect(tree('2^3^2')).toBe('(^ 2 (^ 3 2))');
		expect(tree('2^-1')).toBe('(^ 2 (- 1))');
		expect(tree('-x.abs()')).toBe('(- abs(x))');
	});

	// Mutation: one level of the ladder swapped with its neighbour, or left-binding lost.
	it('orders the levels as offidia does, each binding to the left', () => {
		expect(tree('1 + 2 * 3 % 4')).toBe('(+ 1 (% (* 2 3) 4))');
		expect(tree('1 - 2 - 3')).toBe('(- (- 1 2) 3)');
		expect(tree('a < b == c > d')).toBe('(== (< a b) (> c d))');
		expect(tree('a || b && c == d')).toBe('(|| a (&& b (== c d)))');
		expect(tree('a or b and not c')).toBe('(|| a (&& b (! c)))');
		expect(tree('!a == b')).toBe('(== (! a) b)');
	});

	// Mutation: the condition left-binding, or its test taking less than an `or`.
	it('reads a condition right-binding, below every operator', () => {
		expect(tree('a || b ? 1 : c ? 2 : 3')).toBe('(? (|| a b) 1 (? c 2 3))');
	});

	// Mutation: `x.f(y)` not read as `f(x, y)`, or a call without parentheses after a dot refused.
	it('reads x.f(y) as f(x, y), and x.f as f(x)', () => {
		expect(tree('prop("Name").length() + x.upper')).toBe('(+ length(prop:Name) upper(x))');
		expect(tree('dateAdd(d, 1, "days").year()')).toBe('year(dateAdd(d 1 "days"))');
	});
});

describe('words', () => {
	// Mutation: one quote not opening a text, a text cut at an escaped quote, an escape kept as written, `TRUE` read as
	// a name.
	it('keeps what is quoted whole', () => {
		const read = parse(`"a\\"b" + «c\\»d» + 'e\\nf'`);
		if ('fault' in read) throw new Error('read');
		expect(show(read.node)).toBe('(+ (+ "a\\"b" "c»d") "e\\nf")');
		expect(tree('TRUE && False')).toBe('(&& true false)');
		expect(tree('1.5e3 + .5')).toBe('(+ 1500 0.5)');
		expect(tree('“x” + ”y”')).toBe('(+ "x" "y")');
	});

	// Mutation: `prop("…")` read as a call, or a bare name as a call of nothing.
	it('reads prop("…") and a bare name as references, a function in any case as a call', () => {
		expect(tree('PROP("Due date") + Price + SUM(1)')).toBe('(+ (+ prop:Due date Price) SUM(1))');
	});
});

describe('faults', () => {
	// Mutation: any fault's code or span changed.
	it('says what is wrong and where', () => {
		expect(fault('"abc')).toEqual({ code: 'unclosed', quote: '"', at: 0, end: 4 });
		expect(fault('1 # 2')).toEqual({ code: 'char', char: '#', at: 2, end: 3 });
		expect(fault('1 🙂 2')).toEqual({ code: 'char', char: '🙂', at: 2, end: 4 });
		expect(fault('a = b')).toEqual({ code: 'equals', at: 2, end: 3 });
		expect(fault('1 2')).toEqual({ code: 'unexpected', token: '2', at: 2, end: 3 });
		expect(fault('1 + )')).toEqual({ code: 'unexpected', token: ')', at: 4, end: 5 });
		expect(fault('f(1,)')).toEqual({ code: 'unexpected', token: ')', at: 4, end: 5 });
		expect(fault('a and')).toEqual({ code: 'end', at: 5, end: 5 });
		expect(fault('')).toEqual({ code: 'end', at: 0, end: 0 });
		expect(fault('(1 + 2')).toEqual({ code: 'expected', token: ')', at: 6, end: 6 });
		expect(fault('a ? 1 2')).toEqual({ code: 'expected', token: ':', at: 6, end: 7 });
		expect(fault('x.+')).toEqual({ code: 'unexpected', token: '+', at: 2, end: 3 });
		expect(fault('prop(x)')).toEqual({ code: 'prop', at: 0, end: 7 });
		expect(fault('prop("a", "b")')).toEqual({ code: 'prop', at: 0, end: 14 });
		expect(fault('x.prop("a")')).toEqual({ code: 'prop', at: 2, end: 6 });
		expect(fault('and(1) or')).toEqual({ code: 'end', at: 9, end: 9 });
		expect(fault('or')).toEqual({ code: 'unexpected', token: 'or', at: 0, end: 2 });
	});
});

describe('limits', () => {
	// Mutation: the length counted in UTF-16 units, or not checked.
	it('takes 5 000 characters and no more, counting characters', () => {
		const long = `"${'a'.repeat(FORMULA_MAX - 2)}"`;
		expect('node' in parse(long)).toBe(true);
		expect(fault(long + ' ')).toEqual({ code: 'long', max: FORMULA_MAX, at: FORMULA_MAX, end: FORMULA_MAX + 1 });
		const emoji = `"${'🙂'.repeat(FORMULA_MAX - 2)}"`;
		expect('node' in parse(emoji)).toBe(true);
	});

	// Mutation: nesting not counted, so a deep text overflows the stack instead of faulting.
	it('refuses past 100 deep, nested, chained or unary, with no stack overflow', () => {
		const nested = (n: number): string => '('.repeat(n) + '1' + ')'.repeat(n);
		expect('node' in parse(nested(DEPTH_MAX - 1))).toBe(true);
		expect(fault(nested(DEPTH_MAX + 1))).toMatchObject({ code: 'deep', max: DEPTH_MAX });
		expect(fault(nested(2400))).toMatchObject({ code: 'deep' });
		expect(fault('-'.repeat(2400) + '1')).toMatchObject({ code: 'deep' });
		expect(fault(Array.from({ length: 2400 }, () => '1').join('+'))).toMatchObject({ code: 'deep' });
		expect(fault('f('.repeat(1600) + ')'.repeat(1600))).toMatchObject({ code: 'deep' });
		expect('node' in parse(Array.from({ length: DEPTH_MAX - 1 }, () => '1').join('+'))).toBe(true);
	});
});

describe('any text', () => {
	// Mutation: a path of the reader that throws (an index past the tokens, a regex on a lone surrogate) on some text.
	it('never throws, whatever it is given', () => {
		const random = rng(7);
		const alphabet = [
			'(', ')', '"', "'", '“', '”', '«', '»', '\\', ',', '.', '?', ':', '+', '-', '*', '/', '%', '^', '!', '=', '<',
			'>', '&', '|', ' ', '1', '.5', 'e3', 'a', 'prop', 'not', 'and', 'or', 'true', '\ud800', '🙂', '\n', '#', 'if',
			'$', '_'
		];
		for (let i = 0; i < 3000; i++) {
			const size = Math.floor(random() * 60);
			let text = '';
			for (let j = 0; j < size; j++) text += alphabet[Math.floor(random() * alphabet.length)];
			expect(() => parse(text)).not.toThrow();
		}
		for (let i = 0; i < 20; i++) {
			const size = 4000 + Math.floor(random() * 2000);
			let text = '';
			for (let j = 0; j < size; j++) text += alphabet[Math.floor(random() * 6)];
			expect(() => parse(text)).not.toThrow();
		}
	});
});
