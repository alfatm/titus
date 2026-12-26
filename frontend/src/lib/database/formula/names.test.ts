/**
 * Properties named in what is typed, by id in what is stored (D-057): a rename, two of one name, names with quotes,
 * a name that is a function's, and that a stored formula reads back whole. Each test names the mutation it catches.
 */

import { describe, expect, it } from 'vitest';

import type { Field } from '../types';
import { toStored, toTyped } from './names';
import { rng } from './test-formula';

const field = (id: string, name: string, type: Field['type'] = 'number'): Field => ({ id, name, type, options: [] });

const PRICE = field('p1', 'Price');
const TAX = field('p2', 'Tax rate');

function stored(text: string, fields: readonly Field[]): string {
	const out = toStored(text, fields);
	if ('fault' in out) throw new Error(`${text}: ${JSON.stringify(out.fault)}`);
	return out.text;
}

describe('toStored', () => {
	// Mutation: a name kept in the stored text, or the text around a reference touched.
	it('stores every property by id, the rest of the text as typed', () => {
		expect(stored('prop("Price") * (1 + prop("Tax rate"))', [PRICE, TAX])).toBe('prop("#p1") * (1 + prop("#p2"))');
		expect(stored('Price*2', [PRICE])).toBe('prop("#p1")*2');
		expect(stored("PROP( 'Price' )  +  Price.round()", [PRICE])).toBe("PROP( '#p1' )  +  prop(\"#p1\").round()");
		expect(stored('prop(«Price») + prop(“Price”)', [PRICE])).toBe('prop(«#p1») + prop(“#p1”)');
		expect(stored('prop("#p9") + 1', [PRICE])).toBe('prop("#p9") + 1');
		expect(stored('"Price" + Price', [PRICE])).toBe('"Price" + prop("#p1")');
	});

	// Mutation: a name no property bears stored as it is, or the fault's span wrong.
	it('refuses a name no live property bears', () => {
		expect(toStored('1 + prop("Cost")', [PRICE])).toEqual({ fault: { code: 'missing', ref: 'Cost', at: 4, end: 16 } });
		expect(toStored('1 + Cost', [PRICE])).toEqual({ fault: { code: 'unknown', name: 'Cost', at: 4, end: 8 } });
		expect(toStored('1 +', [PRICE])).toEqual({ fault: { code: 'end', at: 3, end: 3 } });
	});

	// Mutation: the first of two properties of one name taken.
	it('refuses a name two properties bear', () => {
		const twins = [field('a', 'Price'), field('b', 'Price')];
		expect(toStored('prop("Price")', twins)).toEqual({ fault: { code: 'ambiguous', name: 'Price', at: 0, end: 13 } });
		expect(toStored('Price', twins)).toEqual({ fault: { code: 'ambiguous', name: 'Price', at: 0, end: 5 } });
		expect(stored('prop("#b")', twins)).toBe('prop("#b")');
	});

	// Mutation: a bare name that is a function's read as the property, or `prop("…")` of it read as the function.
	it('reads a bare function name as the function, and prop("…") of it as the property', () => {
		const pi = field('x', 'pi');
		expect(stored('pi + prop("pi") + sum(1)', [pi, field('s', 'sum')])).toBe('pi + prop("#x") + sum(1)');
		expect(stored('true and not Done', [field('d', 'Done', 'checkbox'), field('t', 'true')])).toBe('true and not prop("#d")');
	});
});

describe('toTyped', () => {
	// Mutation: a stored id shown by a name it no longer has, so a rename changes the formula.
	it('shows the name a property bears now, the stored text unchanged by a rename', () => {
		const s = stored('prop("Price") * 2', [PRICE]);
		expect(toTyped(s, [field('p1', 'Cost')])).toBe('prop("Cost") * 2');
		expect(toTyped("PROP( '#p1' )", [PRICE])).toBe("PROP( 'Price' )");
	});

	// Mutation: two properties of one name shown by that name, so the formula reads back as the other.
	it('shows by its id a property whose name another bears, or that is gone, or whose name starts with #', () => {
		const twins = [field('a', 'Price'), field('b', 'Price')];
		expect(toTyped('prop("#a") + prop("#b")', twins)).toBe('prop("#a") + prop("#b")');
		expect(toTyped('prop("#gone")', twins)).toBe('prop("#gone")');
		expect(toTyped('prop("#h")', [field('h', '#1')])).toBe('prop("#h")');
	});

	// Mutation: a quote or a backslash in a name left unescaped, so it does not read back.
	it('quotes and escapes a name so that it reads back', () => {
		const odd = [field('q', 'Say "hi"'), field('r', "It's \\ «x»")];
		expect(toTyped('prop("#q")', odd)).toBe('prop("Say \\"hi\\"")');
		expect(toTyped("prop('#r') + prop(«#r»)", odd)).toBe("prop('It\\'s \\\\ «x»') + prop(«It's \\\\ «x\\»»)");
		expect(stored(toTyped("prop('#r') + prop(«#r») + prop(\"#q\")", odd), odd)).toBe("prop('#r') + prop(«#r») + prop(\"#q\")");
	});

	// Mutation: text that does not read rewritten.
	it('answers a text that does not read as it is', () => {
		expect(toTyped('prop("#p1") + "', [PRICE])).toBe('prop("#p1") + "');
	});
});

describe('round trip', () => {
	// Mutation: any reference written back in a form that `toStored` reads otherwise.
	it('reads back what toTyped shows as what was stored', () => {
		const random = rng(11);
		const pick = <T>(xs: readonly T[]): T => xs[Math.floor(random() * xs.length)];
		const names = ['Price', 'Price', 'Tax rate', 'pi', 'Say "hi"', "It's", 'a\\b', '#x', '«»', 'Done', 'Ünïcode 🙂', ''];
		const quotes = ['"', "'", '“', '«'];
		for (let round = 0; round < 300; round++) {
			const fields = Array.from({ length: 1 + Math.floor(random() * 6) }, (_, i) => field(`f${i}`, pick(names)));
			const parts: string[] = [];
			for (let i = 0; i < 1 + Math.floor(random() * 5); i++) {
				const f = pick(fields);
				const q = pick(quotes);
				const close = q === '“' ? '”' : q === '«' ? '»' : q;
				parts.push(random() < 0.5 ? `prop(${q}#${f.id}${close})` : pick(['1', 'pi', '"t"', 'now()']));
			}
			const typed = parts.join(pick([' + ', '+', ' == ', ' * ']));
			const first = toStored(typed, fields);
			if ('fault' in first) continue;
			expect(stored(toTyped(first.text, fields), fields)).toBe(first.text);
		}
	});
});
