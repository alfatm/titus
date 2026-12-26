// The functions of a formula (D-057), one table that `check`, `run` and the help all read: a function's name, the
// types of its arguments, its result and what it does. Texts are plain: `replace` and `contains` take no regular
// expression, since a formula one member writes runs in every reader's browser, over every row, and one pattern can
// hang the tab. No function reads a moment's milliseconds or a row's id: a formula works with what the table shows.

import type { Words } from '../types';
import { typedDate, typedNumber } from '../values';
import { addTo, between, dayOf, formatWith, partOf, unitOf, wallOf } from './dates';
import type { DatePart } from './dates';
import {
	LIST_MAX,
	asText,
	chars,
	firstChars,
	isDate,
	isList,
	joinCut,
	joinTypes,
	list,
	num,
	text
} from './value';
import type { FormulaDate, FormulaType, FormulaValue } from './value';
import { TEXT_MAX } from '../types';

/** What one argument takes: some types, any type, or a unit written as a literal text (`"days"`). The empty value is
 * taken wherever a value is. */
export interface Arg {
	of: readonly FormulaType[] | 'any' | 'unit';
	optional?: true;
	repeat?: true;
}

/** What a function is given beside its arguments. */
export interface Context {
	words: Words;
	names: Intl.Collator;
}

/** An argument not worked out until the function asks for it. */
export type Lazy = () => FormulaValue;

export interface FormulaFunction {
	/** As the help writes it; a formula may write it in any case. */
	name: string;
	args: readonly Arg[];
	/** What an argument at `i` of `count` takes, where the list above cannot say it (`ifs`' pairs). */
	argAt?: (i: number, count: number) => Arg;
	/** The least arguments, where the list above cannot say it. */
	min?: number;
	result: FormulaType | ((args: readonly FormulaType[]) => FormulaType);
	/** What it does, for the help. */
	does: string;
	run: (args: readonly Lazy[], cx: Context) => FormulaValue;
}

const NUMBER: Arg = { of: ['number'] };
const TEXT: Arg = { of: ['text'] };
const CHECK: Arg = { of: ['check'] };
const DATE: Arg = { of: ['date'] };
const LIST: Arg = { of: ['list'] };
const ANY: Arg = { of: 'any' };
const UNIT: Arg = { of: 'unit' };
const optional = (arg: Arg): Arg => ({ ...arg, optional: true });
const repeat = (arg: Arg): Arg => ({ ...arg, repeat: true });

/** A body given every argument worked out. */
const eager =
	(body: (a: readonly FormulaValue[], cx: Context) => FormulaValue): FormulaFunction['run'] =>
	(args, cx) =>
		body(
			args.map((arg) => arg()),
			cx
		);

/** A number argument: the empty value counts as 0. */
const n = (v: FormulaValue): number => (typeof v === 'number' ? v : 0);
/** A text argument: the empty value is the empty text. */
const s = (v: FormulaValue): string => (typeof v === 'string' ? v : '');
/** A check argument: the empty value is false. */
const b = (v: FormulaValue): boolean => v === true;
/** A list argument: the empty value holds nothing. */
const items = (v: FormulaValue): readonly string[] => (isList(v) ? v : []);
/** A date argument, or none. */
const d = (v: FormulaValue): FormulaDate | null => (isDate(v) ? v : null);

/** The numbers among `values`, the empty ones left out. */
const numbers = (values: readonly FormulaValue[]): number[] => values.filter((v): v is number => typeof v === 'number');

const math = (f: (x: number) => number): FormulaFunction['run'] => eager(([x]) => (x === null ? null : num(f(n(x)))));

/** The characters of `t`, each whole. */
const charsOf = (t: string): string[] => Array.from(t);

/** `from`…`to` of `whole`, JavaScript's `slice` with indices cut to whole numbers. */
function sliced<T>(whole: readonly T[], from: FormulaValue, to: FormulaValue): T[] {
	return whole.slice(Math.trunc(n(from)), to === null ? undefined : Math.trunc(n(to)));
}

/** `x` in capitals or small letters, within `TEXT_MAX` characters. */
function cased(x: FormulaValue, upper: boolean): FormulaValue {
	const t = s(x);
	return text(firstChars(upper ? t.toUpperCase() : t.toLowerCase(), TEXT_MAX));
}

/** `t` repeated `times` times, made only as far as `TEXT_MAX` characters. */
function repeated(t: string, times: number): string {
	const size = chars(t);
	if (size === 0 || times <= 0) return '';
	const count = Math.min(Math.trunc(times), Math.ceil(TEXT_MAX / size));
	return firstChars(t.repeat(count), TEXT_MAX);
}

/** `t` with `find` replaced by `by`, the first time or every time; an empty `find` replaces nothing. */
function replaced(t: string, find: string, by: string, every: boolean): string {
	if (find === '') return t;
	if (!every) {
		const at = t.indexOf(find);
		return at < 0 ? t : joinCut([t.slice(0, at), by, t.slice(at + find.length)]);
	}
	return joinCut(t.split(find), by);
}

function median(xs: number[]): number | null {
	if (xs.length === 0) return null;
	const sorted = [...xs].sort((x, y) => x - y);
	const mid = Math.floor(sorted.length / 2);
	return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function mean(xs: number[]): number | null {
	return xs.length === 0 ? null : num(xs.reduce((sum, x) => sum + x, 0) / xs.length);
}

/** `round(x, digits)`, offidia's: the digits held to -10…10. */
function rounded(x: number, digits: number): number | null {
	const f = 10 ** Math.max(-10, Math.min(10, Math.trunc(digits)));
	return num(Math.round((x + Number.EPSILON) * f) / f);
}

/** A date moved by `count` units, a range's end with it. */
function moved(date: FormulaDate | null, count: number, unit: FormulaValue): FormulaValue {
	const u = unitOf(s(unit));
	if (date === null || u === undefined) return null;
	const start = addTo(date.date, count, u);
	if (start === null) return null;
	if (date.end === undefined) return { date: start };
	const end = addTo(date.end, count, u);
	return end === null ? null : { date: start, end };
}

const part = (which: DatePart): FormulaFunction['run'] =>
	eager(([x]) => {
		const date = d(x);
		return date === null ? null : partOf(date.date, which);
	});

/** The type of the first argument, the empty one taking the given type. */
const firstOr =
	(fallback: FormulaType) =>
	(args: readonly FormulaType[]): FormulaType =>
		args[0] === 'empty' || args[0] === undefined ? fallback : args[0];

export const FUNCTIONS: readonly FormulaFunction[] = [
	// logic
	{
		name: 'if',
		args: [CHECK, ANY, optional(ANY)],
		result: (a) => joinTypes(a[1] ?? 'empty', a[2] ?? 'empty'),
		does: 'the second argument when the first is true, else the third',
		run: ([test, yes, no]) => (b(test()) ? yes() : no === undefined ? null : no())
	},
	{
		name: 'ifs',
		args: [CHECK, ANY, repeat(ANY)],
		argAt: (i, count) => (i % 2 === 0 && i !== count - 1 ? CHECK : ANY),
		min: 2,
		result: (a) => {
			let out: FormulaType = 'empty';
			for (let i = 1; i < a.length; i += 2) out = joinTypes(out, a[i]);
			return a.length % 2 === 1 ? joinTypes(out, a[a.length - 1]) : out;
		},
		does: 'the value after the first condition that is true, else the last value',
		run: (a) => {
			for (let i = 0; i + 1 < a.length; i += 2) {
				const hit = b(a[i]());
				if (hit) return a[i + 1]();
			}
			return a.length % 2 === 1 ? a[a.length - 1]() : null;
		}
	},
	{
		name: 'and',
		args: [CHECK, repeat(CHECK)],
		result: 'check',
		does: 'true when every argument is',
		run: (a) => a.every((arg) => b(arg()))
	},
	{
		name: 'or',
		args: [CHECK, repeat(CHECK)],
		result: 'check',
		does: 'true when any argument is',
		run: (a) => a.some((arg) => b(arg()))
	},
	{ name: 'not', args: [CHECK], result: 'check', does: 'true when the argument is false', run: eager(([x]) => !b(x)) },
	{ name: 'empty', args: [ANY], result: 'check', does: 'true when the value is empty', run: eager(([x]) => x === null) },
	// text
	{
		name: 'concat',
		args: [ANY, repeat(ANY)],
		result: (a) => (a.every((t) => t === 'list' || t === 'empty') && a.includes('list') ? 'list' : 'text'),
		does: 'lists joined into one list, or values joined into one text',
		run: eager((a, cx) => {
			if (a.every((v) => v === null || isList(v))) {
				// made only as far as the limit, so many long lists joined never build a longer one first
				const out: string[] = [];
				for (const v of a) out.push(...items(v).slice(0, LIST_MAX - out.length));
				return list(out);
			}
			return text(joinCut(a.map((v) => asText(v, cx.words.locale))));
		})
	},
	{
		name: 'join',
		args: [LIST, optional(TEXT)],
		result: 'text',
		does: "a list's items in one text, the second argument between them (`, ` when none)",
		run: (a) => {
			const sep = a[1] === undefined ? ', ' : s(a[1]());
			return text(joinCut(items(a[0]()), sep));
		}
	},
	{
		name: 'format',
		args: [ANY],
		result: 'text',
		does: 'the value as a text',
		run: eager(([x], cx) => text(asText(x, cx.words.locale)))
	},
	{
		name: 'length',
		args: [{ of: ['text', 'list'] }],
		result: 'number',
		does: "a text's characters, or a list's items",
		run: eager(([x]) => (isList(x) ? x.length : chars(s(x))))
	},
	{
		name: 'contains',
		args: [{ of: ['text', 'list'] }, TEXT],
		result: 'check',
		does: 'whether a text holds the second, or a list has it as an item',
		run: eager(([x, find]) => (isList(x) ? x.includes(s(find)) : s(x).includes(s(find))))
	},
	{
		name: 'startsWith',
		args: [TEXT, TEXT],
		result: 'check',
		does: 'whether a text begins with the second',
		run: eager(([x, y]) => s(x).startsWith(s(y)))
	},
	{
		name: 'endsWith',
		args: [TEXT, TEXT],
		result: 'check',
		does: 'whether a text ends with the second',
		run: eager(([x, y]) => s(x).endsWith(s(y)))
	},
	{
		name: 'replace',
		args: [TEXT, TEXT, TEXT],
		result: 'text',
		does: 'the text with the first place it holds the second replaced by the third',
		run: eager(([x, find, by]) => text(replaced(s(x), s(find), s(by), false)))
	},
	{
		name: 'replaceAll',
		args: [TEXT, TEXT, TEXT],
		result: 'text',
		does: 'the text with every place it holds the second replaced by the third',
		run: eager(([x, find, by]) => text(replaced(s(x), s(find), s(by), true)))
	},
	// a change of case may lengthen a text (ß is SS), so it is cut again
	{ name: 'lower', args: [TEXT], result: 'text', does: 'the text in small letters', run: eager(([x]) => cased(x, false)) },
	{ name: 'upper', args: [TEXT], result: 'text', does: 'the text in capitals', run: eager(([x]) => cased(x, true)) },
	{
		name: 'trim',
		args: [TEXT],
		result: 'text',
		does: 'the text without spaces around it',
		run: eager(([x]) => text(s(x).trim()))
	},
	{
		name: 'repeat',
		args: [TEXT, NUMBER],
		result: 'text',
		does: 'the text so many times over',
		run: eager(([x, times]) => text(repeated(s(x), n(times))))
	},
	{
		name: 'substring',
		args: [TEXT, NUMBER, optional(NUMBER)],
		result: 'text',
		does: "the characters from the second argument up to the third, counted from 0",
		run: eager(([x, from, to]) => text(sliced(charsOf(s(x)), from, to ?? null).join('')))
	},
	{
		name: 'slice',
		args: [{ of: ['text', 'list'] }, NUMBER, optional(NUMBER)],
		result: firstOr('text'),
		does: "a text's characters or a list's items from the second argument up to the third",
		run: eager(([x, from, to]) =>
			isList(x) ? list(sliced(x, from, to ?? null)) : text(sliced(charsOf(s(x)), from, to ?? null).join(''))
		)
	},
	// lists
	{
		name: 'first',
		args: [LIST],
		result: 'text',
		does: "a list's first item",
		run: eager(([x]) => items(x)[0] ?? null)
	},
	{
		name: 'last',
		args: [LIST],
		result: 'text',
		does: "a list's last item",
		run: eager(([x]) => items(x).at(-1) ?? null)
	},
	{
		name: 'at',
		args: [LIST, NUMBER],
		result: 'text',
		does: "a list's item at the second argument, counted from 0, from the end when below 0",
		run: eager(([x, i]) => items(x).at(Math.trunc(n(i))) ?? null)
	},
	{
		name: 'unique',
		args: [LIST],
		result: 'list',
		does: "a list's items, each once",
		run: eager(([x]) => list([...new Set(items(x))]))
	},
	// numbers
	{
		name: 'toNumber',
		args: [{ of: ['text', 'number', 'check'] }],
		result: 'number',
		does: 'a text read as a number (empty when it is none), true as 1 and false as 0',
		run: eager(([x]) => {
			if (typeof x === 'number') return x;
			if (typeof x === 'boolean') return x ? 1 : 0;
			const read = typedNumber(s(x));
			return read === undefined ? null : num(read);
		})
	},
	{ name: 'abs', args: [NUMBER], result: 'number', does: 'the number without its sign', run: math(Math.abs) },
	{ name: 'ceil', args: [NUMBER], result: 'number', does: 'the number rounded up', run: math(Math.ceil) },
	{ name: 'floor', args: [NUMBER], result: 'number', does: 'the number rounded down', run: math(Math.floor) },
	{
		name: 'round',
		args: [NUMBER, optional(NUMBER)],
		result: 'number',
		does: 'the number rounded to so many digits after the point (none when not given)',
		run: eager(([x, digits]) => (x === null ? null : rounded(n(x), n(digits ?? 0))))
	},
	{ name: 'sqrt', args: [NUMBER], result: 'number', does: 'the square root', run: math(Math.sqrt) },
	{ name: 'cbrt', args: [NUMBER], result: 'number', does: 'the cube root', run: math(Math.cbrt) },
	{
		name: 'pow',
		args: [NUMBER, NUMBER],
		result: 'number',
		does: 'the first number to the power of the second',
		run: eager(([x, y]) => num(n(x) ** n(y)))
	},
	{ name: 'exp', args: [NUMBER], result: 'number', does: 'e to the power of the number', run: math(Math.exp) },
	{ name: 'ln', args: [NUMBER], result: 'number', does: 'the natural logarithm', run: math(Math.log) },
	{ name: 'log10', args: [NUMBER], result: 'number', does: 'the logarithm to base 10', run: math(Math.log10) },
	{ name: 'log2', args: [NUMBER], result: 'number', does: 'the logarithm to base 2', run: math(Math.log2) },
	{ name: 'sign', args: [NUMBER], result: 'number', does: '1, 0 or -1 by the sign of the number', run: math(Math.sign) },
	{
		name: 'mod',
		args: [NUMBER, NUMBER],
		result: 'number',
		does: 'what is left of the first number divided by the second',
		run: eager(([x, y]) => num(n(x) % n(y)))
	},
	{
		name: 'min',
		args: [NUMBER, repeat(NUMBER)],
		result: 'number',
		does: 'the least of the numbers, empty ones left out',
		run: eager((a) => {
			const xs = numbers(a);
			return xs.length === 0 ? null : Math.min(...xs);
		})
	},
	{
		name: 'max',
		args: [NUMBER, repeat(NUMBER)],
		result: 'number',
		does: 'the greatest of the numbers, empty ones left out',
		run: eager((a) => {
			const xs = numbers(a);
			return xs.length === 0 ? null : Math.max(...xs);
		})
	},
	{
		name: 'sum',
		args: [NUMBER, repeat(NUMBER)],
		result: 'number',
		does: 'the numbers added up',
		run: eager((a) => num(numbers(a).reduce((sum, x) => sum + x, 0)))
	},
	{
		name: 'mean',
		args: [NUMBER, repeat(NUMBER)],
		result: 'number',
		does: 'the average of the numbers, empty ones left out',
		run: eager((a) => mean(numbers(a)))
	},
	{
		name: 'average',
		args: [NUMBER, repeat(NUMBER)],
		result: 'number',
		does: 'the same as mean',
		run: eager((a) => mean(numbers(a)))
	},
	{
		name: 'median',
		args: [NUMBER, repeat(NUMBER)],
		result: 'number',
		does: 'the middle of the numbers, empty ones left out',
		run: eager((a) => median(numbers(a)))
	},
	{ name: 'pi', args: [], result: 'number', does: 'the number π', run: () => Math.PI },
	{ name: 'e', args: [], result: 'number', does: 'the number e', run: () => Math.E },
	// dates
	{
		name: 'now',
		args: [],
		result: 'date',
		does: "the reader's date and time now",
		run: (_, cx) => dated(wallOf(cx.words.now))
	},
	{ name: 'today', args: [], result: 'date', does: "the reader's day today", run: (_, cx) => dated(dayOf(cx.words.now)) },
	{
		name: 'dateAdd',
		args: [DATE, NUMBER, UNIT],
		result: 'date',
		does: 'the date moved forward by so many units ("days", "months", …)',
		run: eager(([x, count, unit]) => moved(d(x), n(count), unit))
	},
	{
		name: 'dateSubtract',
		args: [DATE, NUMBER, UNIT],
		result: 'date',
		does: 'the date moved back by so many units',
		run: eager(([x, count, unit]) => moved(d(x), -n(count), unit))
	},
	{
		name: 'dateBetween',
		args: [DATE, DATE, UNIT],
		result: 'number',
		does: 'the first date less the second, in whole units',
		run: eager(([x, y, unit]) => {
			const one = d(x);
			const two = d(y);
			const u = unitOf(s(unit));
			return one === null || two === null || u === undefined ? null : between(one.date, two.date, u);
		})
	},
	{
		name: 'formatDate',
		args: [DATE, optional(TEXT)],
		result: 'text',
		does: 'the date written by a pattern ("YYYY-MM-DD" when none)',
		run: eager(([x, pattern], cx) => {
			const date = d(x);
			if (date === null) return null;
			const by = pattern === undefined ? 'YYYY-MM-DD' : s(pattern);
			return text(firstChars(formatWith(date.date, by, cx.words.locale), TEXT_MAX));
		})
	},
	{
		name: 'parseDate',
		args: [TEXT],
		result: 'date',
		does: 'a text read as a date or a range, as one is typed into a date (empty when it is none)',
		run: eager(([x], cx) => {
			const read = typedDate(s(x), cx.words);
			return read !== undefined && 'date' in read ? read : null;
		})
	},
	{
		name: 'dateStart',
		args: [DATE],
		result: 'date',
		does: "a range's start, or the date",
		run: eager(([x]) => {
			const date = d(x);
			return date === null ? null : { date: date.date };
		})
	},
	{
		name: 'dateEnd',
		args: [DATE],
		result: 'date',
		does: "a range's end, or the date",
		run: eager(([x]) => {
			const date = d(x);
			return date === null ? null : { date: date.end ?? date.date };
		})
	},
	{
		name: 'dateRange',
		args: [DATE, DATE],
		result: 'date',
		does: 'a range from the first date to the second',
		run: eager(([x, y]) => {
			const start = d(x);
			const end = d(y);
			if (start === null || end === null) return start ?? end;
			const [from, to] = end.date < start.date ? [end.date, start.date] : [start.date, end.date];
			return { date: from, end: to };
		})
	},
	{ name: 'year', args: [DATE], result: 'number', does: "the date's year", run: part('year') },
	{ name: 'month', args: [DATE], result: 'number', does: "the date's month, 1 to 12", run: part('month') },
	{ name: 'date', args: [DATE], result: 'number', does: "the date's day of the month", run: part('date') },
	{ name: 'day', args: [DATE], result: 'number', does: "the date's weekday, 1 (Monday) to 7 (Sunday)", run: part('day') },
	{ name: 'hour', args: [DATE], result: 'number', does: "the date's hour, 0 to 23", run: part('hour') },
	{ name: 'minute', args: [DATE], result: 'number', does: "the date's minute", run: part('minute') }
];

/** A date made, or none. */
function dated(date: string | null): FormulaValue {
	return date === null ? null : { date };
}

const BY_NAME: ReadonlyMap<string, FormulaFunction> = new Map(FUNCTIONS.map((f) => [f.name.toLowerCase(), f]));

/** The function `name` names, in any case. */
export function functionNamed(name: string): FormulaFunction | undefined {
	return BY_NAME.get(name.toLowerCase());
}

/** What argument `i` of `count` given to `fn` takes; undefined past the last it takes. */
export function argOf(fn: FormulaFunction, i: number, count: number): Arg | undefined {
	if (fn.argAt !== undefined) return fn.argAt(i, count);
	const last = fn.args.at(-1);
	if (i < fn.args.length) return fn.args[i];
	return last?.repeat === true ? last : undefined;
}

/** The fewest and the most arguments `fn` takes; null: no most. */
export function arityOf(fn: FormulaFunction): { min: number; max: number | null } {
	const min = fn.min ?? fn.args.filter((arg) => arg.optional !== true && arg.repeat !== true).length;
	return { min, max: fn.args.some((arg) => arg.repeat === true) ? null : fn.args.length };
}
