// A formula's text read into a tree (D-057), with no `eval` and no `Function`: offidia's language (db-formula.js),
// its precedence and its spellings. A formula is at most `FORMULA_MAX` characters and `DEPTH_MAX` deep, so neither a
// long text nor a deep one can overflow the stack here or in what reads the tree after. Every fault says where it is
// and what its sentence needs, never the sentence itself: the interface words it in the reader's language.

import type { FormulaType } from './value';

/** The most characters a formula holds. */
export const FORMULA_MAX = 5_000;
/** The deepest a formula's tree may be, parentheses counted. */
export const DEPTH_MAX = 100;

/** Where a part of the text stands: UTF-16 offsets, `end` past its last unit. */
export interface Span {
	at: number;
	end: number;
}

export type BinaryOp = '+' | '-' | '*' | '/' | '%' | '^' | '==' | '!=' | '<' | '>' | '<=' | '>=' | '&&' | '||';

/**
 * A part of a formula. A reference names a property: `prop("…")` holds what is quoted, a bare name (`bare`) what is
 * written; a bare name that is a function's calls it with nothing. `type` is what `check` found the part to be, which
 * `run` reads where the values alone cannot tell (an empty beside an empty, two branches made one text).
 */
export type Node = Span & { type?: FormulaType } & (
		| { kind: 'literal'; value: number | string | boolean }
		| { kind: 'reference'; ref: string; bare: boolean }
		| { kind: 'call'; name: string; args: Node[] }
		| { kind: 'operator'; op: BinaryOp; left: Node; right: Node }
		| { kind: 'negation'; operand: Node }
		| { kind: 'not'; operand: Node }
		| { kind: 'condition'; test: Node; yes: Node; no: Node }
	);

/** Why a formula cannot be read, checked or worked out: a closed list, each with what its sentence needs. */
export type FormulaFault = Span &
	(
		| { code: 'long'; max: number }
		| { code: 'deep'; max: number }
		| { code: 'unclosed'; quote: string }
		| { code: 'char'; char: string }
		| { code: 'equals' }
		| { code: 'unexpected'; token: string }
		| { code: 'end' }
		| { code: 'expected'; token: string }
		| { code: 'prop' }
		| { code: 'unknown'; name: string }
		| { code: 'missing'; ref: string }
		| { code: 'ambiguous'; name: string }
		| { code: 'function'; name: string }
		| { code: 'arguments'; name: string; min: number; max: number | null }
		| { code: 'type'; wanted: readonly FormulaType[]; found: FormulaType; use?: string }
		| { code: 'unit'; unit: string | null; units: readonly string[] }
		| { code: 'cycle'; id: string }
		| { code: 'broken'; id: string }
	);

/** A word of the text. A quoted text keeps its opening quote, so a name written back is quoted the same. */
export type Token = Span &
	(
		| { t: 'num'; v: number }
		| { t: 'str'; v: string; quote: string }
		| { t: 'id'; v: string }
		| { t: 'op'; v: string }
	);

/** Each opening quote and the one that closes it. */
const QUOTES: ReadonlyMap<string, string> = new Map([
	['"', '"'],
	["'", "'"],
	['“', '”'],
	['”', '”'],
	['«', '»']
]);

/** The quote that closes a text opened by `open`. */
export function closing(open: string): string {
	return QUOTES.get(open) ?? open;
}

const NUMBER = /(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?/y;
const NAME = /[\p{L}_$][\p{L}\p{N}_$]*/uy;
const TWO = new Set(['==', '!=', '>=', '<=', '&&', '||']);
const ONE = '+-*/%^<>!(),.?:';

/** The words of `text`, or the first thing in it that is no word. */
export function tokenize(text: string): { tokens: Token[] } | { fault: FormulaFault } {
	const out: Token[] = [];
	let i = 0;
	while (i < text.length) {
		const c = text.charAt(i);
		if (/\s/.test(c)) {
			i++;
			continue;
		}
		if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(text.charAt(i + 1)))) {
			NUMBER.lastIndex = i;
			const hit = NUMBER.exec(text);
			const word = hit === null ? c : hit[0];
			out.push({ t: 'num', v: parseFloat(word), at: i, end: i + word.length });
			i += word.length;
			continue;
		}
		const close = QUOTES.get(c);
		if (close !== undefined) {
			let j = i + 1;
			let s = '';
			for (;;) {
				if (j >= text.length) return { fault: { code: 'unclosed', quote: c, at: i, end: text.length } };
				const d = text.charAt(j);
				if (d === '\\' && j + 1 < text.length) {
					const e = text.charAt(j + 1);
					s += e === 'n' ? '\n' : e === 't' ? '\t' : e;
					j += 2;
					continue;
				}
				if (d === close) break;
				s += d;
				j++;
			}
			out.push({ t: 'str', v: s, quote: c, at: i, end: j + 1 });
			i = j + 1;
			continue;
		}
		NAME.lastIndex = i;
		const name = NAME.exec(text);
		if (name !== null) {
			out.push({ t: 'id', v: name[0], at: i, end: i + name[0].length });
			i += name[0].length;
			continue;
		}
		const two = text.slice(i, i + 2);
		if (TWO.has(two)) {
			out.push({ t: 'op', v: two, at: i, end: i + 2 });
			i += 2;
			continue;
		}
		if (ONE.includes(c)) {
			out.push({ t: 'op', v: c, at: i, end: i + 1 });
			i++;
			continue;
		}
		const code = text.codePointAt(i) ?? 0;
		const char = String.fromCodePoint(code);
		const span = { at: i, end: i + char.length };
		return { fault: c === '=' ? { code: 'equals', ...span } : { code: 'char', char, ...span } };
	}
	return { tokens: out };
}

/** Where the `max`th character of `text` ends, in UTF-16 units; undefined when the text is no longer. */
function pastChars(text: string, max: number): number | undefined {
	if (text.length <= max) return undefined;
	let count = 0;
	for (let i = 0; i < text.length; i++) {
		const c = text.charCodeAt(i);
		if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length) i++;
		count++;
		if (count === max) return i + 1 < text.length ? i + 1 : undefined;
	}
	return undefined;
}

/** A fault met deep in the parser, carried out to `parse`. */
class Stop {
	constructor(readonly fault: FormulaFault) {}
}

const LEVELS: ReadonlyArray<{ ops: readonly BinaryOp[]; words?: Readonly<Record<string, BinaryOp>> }> = [
	{ ops: ['||'], words: { or: '||' } },
	{ ops: ['&&'], words: { and: '&&' } },
	{ ops: ['==', '!='] },
	{ ops: ['<', '>', '<=', '>='] },
	{ ops: ['+', '-'] },
	{ ops: ['*', '/', '%'] }
];

class Parser {
	private k = 0;
	private nest = 0;
	private readonly depths = new WeakMap<Node, number>();

	constructor(
		private readonly text: string,
		private readonly toks: readonly Token[]
	) {}

	formula(): Node {
		const node = this.cond();
		const t = this.toks[this.k];
		if (t !== undefined) throw this.unexpected(t);
		return node;
	}

	private unexpected(t: Token): Stop {
		return new Stop({ code: 'unexpected', token: this.text.slice(t.at, t.end), at: t.at, end: t.end });
	}

	/** The fault of a part missing here: the word that stands instead, or the end. */
	private wanting(token?: string): Stop {
		const t = this.toks[this.k];
		const end = this.text.length;
		if (token !== undefined) {
			return new Stop({ code: 'expected', token, at: t?.at ?? end, end: t?.end ?? end });
		}
		return t === undefined ? new Stop({ code: 'end', at: end, end }) : this.unexpected(t);
	}

	private isOp(v: string): boolean {
		const t = this.toks[this.k];
		return t !== undefined && t.t === 'op' && t.v === v;
	}

	private isWord(v: string): boolean {
		const t = this.toks[this.k];
		return t !== undefined && t.t === 'id' && t.v.toLowerCase() === v;
	}

	private eat(v: string): Token {
		const t = this.toks[this.k];
		if (t === undefined || t.t !== 'op' || t.v !== v) throw this.wanting(v);
		this.k++;
		return t;
	}

	/** One level deeper in the parser: past `DEPTH_MAX` a fault, before the stack is anywhere near its end. */
	private enter(at: Span): void {
		this.nest++;
		if (this.nest > DEPTH_MAX) throw new Stop({ code: 'deep', max: DEPTH_MAX, at: at.at, end: at.end });
	}

	/** `node` with its depth, one more than its deepest child's; past `DEPTH_MAX` a fault. */
	private made(node: Node, children: readonly Node[]): Node {
		let deepest = 0;
		for (const child of children) deepest = Math.max(deepest, this.depths.get(child) ?? 1);
		if (deepest + 1 > DEPTH_MAX) throw new Stop({ code: 'deep', max: DEPTH_MAX, at: node.at, end: node.end });
		this.depths.set(node, deepest + 1);
		return node;
	}

	private here(): Span {
		const t = this.toks[this.k];
		return t ?? { at: this.text.length, end: this.text.length };
	}

	private cond(): Node {
		this.enter(this.here());
		const test = this.binary(0);
		if (!this.isOp('?')) {
			this.nest--;
			return test;
		}
		this.k++;
		const yes = this.cond();
		this.eat(':');
		const no = this.cond();
		this.nest--;
		return this.made({ kind: 'condition', test, yes, no, at: test.at, end: no.end }, [test, yes, no]);
	}

	/** The operator of level `i` standing here, by its sign or its word; undefined for none. */
	private opHere(i: number): BinaryOp | undefined {
		const t = this.toks[this.k];
		const level = LEVELS[i];
		if (t === undefined) return undefined;
		if (t.t === 'op') return level.ops.find((op) => op === t.v);
		const words = level.words;
		if (t.t !== 'id' || words === undefined) return undefined;
		const word = t.v.toLowerCase();
		return Object.hasOwn(words, word) ? words[word] : undefined;
	}

	private binary(i: number): Node {
		const next = (): Node => (i + 1 < LEVELS.length ? this.binary(i + 1) : this.unary());
		let left = next();
		for (;;) {
			const op = this.opHere(i);
			if (op === undefined) return left;
			this.k++;
			const right = next();
			left = this.made({ kind: 'operator', op, left, right, at: left.at, end: right.end }, [left, right]);
		}
	}

	private unary(): Node {
		const t = this.toks[this.k];
		if (t !== undefined && (this.isOp('-') || this.isOp('+') || this.isOp('!') || this.isWord('not'))) {
			this.k++;
			this.enter(t);
			const operand = this.unary();
			this.nest--;
			if (t.v === '+') return operand;
			const at = t.at;
			const node: Node =
				t.v === '-' ? { kind: 'negation', operand, at, end: operand.end } : { kind: 'not', operand, at, end: operand.end };
			return this.made(node, [operand]);
		}
		const base = this.postfix();
		if (!this.isOp('^')) return base;
		const caret = this.eat('^');
		this.enter(caret);
		const right = this.unary();
		this.nest--;
		return this.made({ kind: 'operator', op: '^', left: base, right, at: base.at, end: right.end }, [base, right]);
	}

	/** `x.f(y)` read as `f(x, y)`, and `x.f` as `f(x)`. */
	private postfix(): Node {
		let node = this.primary();
		while (this.isOp('.')) {
			this.k++;
			const t = this.toks[this.k];
			if (t === undefined || t.t !== 'id') throw this.wanting();
			this.k++;
			if (t.v.toLowerCase() === 'prop') throw new Stop({ code: 'prop', at: t.at, end: t.end });
			const rest = this.isOp('(') ? this.args() : { args: [], end: t.end };
			const args = [node, ...rest.args];
			node = this.made({ kind: 'call', name: t.v, args, at: node.at, end: rest.end }, args);
		}
		return node;
	}

	private args(): { args: Node[]; end: number } {
		this.eat('(');
		const args: Node[] = [];
		if (!this.isOp(')')) {
			for (;;) {
				args.push(this.cond());
				if (!this.isOp(',')) break;
				this.k++;
			}
		}
		const close = this.eat(')');
		return { args, end: close.end };
	}

	private primary(): Node {
		const t = this.toks[this.k];
		if (t === undefined) throw this.wanting();
		if (t.t === 'num' || t.t === 'str') {
			this.k++;
			return { kind: 'literal', value: t.v, at: t.at, end: t.end };
		}
		if (t.t === 'op') {
			if (t.v !== '(') throw this.unexpected(t);
			this.k++;
			const inner = this.cond();
			this.eat(')');
			return inner;
		}
		const lower = t.v.toLowerCase();
		this.k++;
		if (this.isOp('(')) {
			const { args, end } = this.args();
			if (lower !== 'prop') return this.made({ kind: 'call', name: t.v, args, at: t.at, end }, args);
			const [arg] = args;
			if (args.length !== 1 || arg.kind !== 'literal' || typeof arg.value !== 'string') {
				throw new Stop({ code: 'prop', at: t.at, end });
			}
			return { kind: 'reference', ref: arg.value, bare: false, at: t.at, end };
		}
		if (lower === 'true' || lower === 'false') return { kind: 'literal', value: lower === 'true', at: t.at, end: t.end };
		if (lower === 'and' || lower === 'or') throw this.unexpected(t);
		return { kind: 'reference', ref: t.v, bare: true, at: t.at, end: t.end };
	}
}

/** `text` read into a tree, or the first fault in it. Never throws, whatever the text. */
export function parse(text: string): { node: Node } | { fault: FormulaFault } {
	const past = pastChars(text, FORMULA_MAX);
	if (past !== undefined) return { fault: { code: 'long', max: FORMULA_MAX, at: past, end: text.length } };
	const read = tokenize(text);
	if ('fault' in read) return read;
	try {
		return { node: new Parser(text, read.tokens).formula() };
	} catch (e) {
		if (e instanceof Stop) return { fault: e.fault };
		throw e;
	}
}

/** Every reference of `node`, in the text's order. */
export function references(node: Node): Array<Node & { kind: 'reference' }> {
	const out: Array<Node & { kind: 'reference' }> = [];
	const walk = (n: Node): void => {
		switch (n.kind) {
			case 'reference':
				out.push(n);
				break;
			case 'call':
				n.args.forEach(walk);
				break;
			case 'operator':
				walk(n.left);
				walk(n.right);
				break;
			case 'negation':
			case 'not':
				walk(n.operand);
				break;
			case 'condition':
				walk(n.test);
				walk(n.yes);
				walk(n.no);
				break;
			case 'literal':
				break;
		}
	};
	walk(node);
	return out;
}
