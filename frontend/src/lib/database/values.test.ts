/**
 * A row's values (D-052): the stored shape, what a type reads after its type changed, the cell as text, and typed text
 * read back. Each test names the mutation it catches.
 */

import { describe, expect, it } from 'vitest';

import { ALICE, BOB, prop, row, unknownRows, words } from './test-rows';
import { currencyIn, formatNumber, parseValue, readValue, rowValue, rowsNamed, sameValue, shown, toStore, typedNumber, unseenRows, valueFor } from './values';
import { CURRENCIES } from './types';
import type { Property, Words } from './types';
import cases from './rows-value-cases.json';

const status: Property = prop('st', 'status', {
	options: [
		{ id: 'o1', name: 'Todo', group: 'todo' },
		{ id: 'o2', name: 'Done', group: 'done' }
	]
});
const tags: Property = prop('tg', 'multi_select', {
	options: [
		{ id: 't1', name: 'red' },
		{ id: 't2', name: 'Blue' }
	]
});

describe('readValue', () => {
	// Mutation: a check of the shape dropped (an empty text, two kinds, a NaN, an unticked box, a twin option, a day
	// that does not exist, a member who is no uuid, a text past its limit read as a value).
	it('takes each kind as the shape allows it and nothing else', () => {
		expect(readValue({ text: 'a' })).toEqual({ text: 'a' });
		expect(readValue({ number: 0 })).toEqual({ number: 0 });
		expect(readValue({ check: true })).toEqual({ check: true });
		expect(readValue({ options: ['a', 'b'] })).toEqual({ options: ['a', 'b'] });
		expect(readValue({ date: '2026-12-25', end: '2026-12-26T10:00' })).toEqual({ date: '2026-12-25', end: '2026-12-26T10:00' });
		expect(readValue({ people: [ALICE] })).toEqual({ people: [ALICE] });
		for (const bad of [
			{ text: '' },
			{ text: 'a', number: 1 },
			{ number: Number.NaN },
			{ check: false },
			{ options: ['a', 'a'] },
			{ options: ['bad id'] },
			{ options: [] },
			{ date: '2026-02-30' },
			{ date: '2026-12-25', end: 'soon' },
			{ people: ['alice'] },
			{ people: ['ABCDEF00-0000-4000-8000-000000000001'] },
			{ text: 'x'.repeat(20_001) },
			null,
			'text'
		]) {
			expect(readValue(bad)).toBeUndefined();
		}
	});

	// Mutation: the limit counted in UTF-16 units, so a text the server took shows as an empty cell.
	it('counts a text in characters, as the server does', () => {
		expect(readValue({ text: '😀'.repeat(20_000) })).toBeDefined();
		expect(readValue({ text: '😀'.repeat(20_001) })).toBeUndefined();
	});

	// Mutation: a range's end left out of the comparison, so a changed end reads as no change.
	it('tells two ranges apart by their end', () => {
		expect(sameValue({ date: '2026-12-25' }, { date: '2026-12-25' })).toBe(true);
		expect(sameValue({ date: '2026-12-25', end: '2026-12-26' }, { date: '2026-12-25' })).toBe(false);
		expect(sameValue(undefined, { check: true })).toBe(false);
	});
});

describe('valueFor', () => {
	// Mutation: a type reading a kind it cannot, or a value it can read shown as empty (the kinship of text, url and
	// e-mail; a whole number in a text; a number read as text).
	it('reads what the new type can after a change of type', () => {
		expect(valueFor(prop('u', 'url'), { text: 'x.org' })).toEqual({ text: 'x.org' });
		expect(valueFor(prop('n', 'number'), { text: ' 42 ' })).toEqual({ number: 42 });
		expect(valueFor(prop('n', 'number'), { text: '42 apples' })).toBeUndefined();
		expect(valueFor(prop('n', 'number'), { text: '0x10' })).toBeUndefined();
		expect(valueFor(prop('t', 'text'), { number: 3.5 })).toEqual({ text: '3.5' });
		expect(valueFor(prop('d', 'date'), { text: '2026-12-25' })).toBeUndefined();
		expect(valueFor(prop('c', 'checkbox'), { text: 'yes' })).toBeUndefined();
	});

	// Mutation: options read without checking the property still has them, or a select reading every id of a
	// multi-select's value.
	it('reads options by id, those still standing, a select the first of them', () => {
		const select = prop('s', 'select', { options: tags.options });
		expect(valueFor(select, { options: ['gone', 't2', 't1'] })).toEqual({ options: ['t2'] });
		expect(valueFor(tags, { options: ['gone', 't2', 't1'] })).toEqual({ options: ['t2', 't1'] });
		expect(valueFor(tags, { options: ['gone'] })).toBeUndefined();
	});

	// Mutation: the title or the creator read from `values` instead of the row's own fields.
	it('reads the title and the creator from the row', () => {
		const r = row('r', {}, { title: 'Hello', createdBy: BOB });
		expect(rowValue({ id: 'title', name: '', type: 'title', options: [] }, r)).toEqual({ text: 'Hello' });
		expect(rowValue(prop('cb', 'created_by'), r)).toEqual({ people: [BOB] });
	});
});

describe('toStore', () => {
	// Mutation: the ids of deleted options dropped by a pick or a clearing, so undoing the deletion brings nothing back;
	// a live option taken off put back; the value past its limit.
	it('keeps the deleted options a row holds unseen', () => {
		const stored = { options: ['gone', 't1', 't2'] };
		expect(toStore(tags, stored, { options: ['t2'] }, unknownRows)).toEqual({ options: ['t2', 'gone'] });
		expect(toStore(tags, stored, null, unknownRows)).toEqual({ options: ['gone'] });
		expect(toStore(tags, { options: ['t1'] }, null, unknownRows)).toBeNull();
		expect(toStore(tags, undefined, { options: ['t1'] }, unknownRows)).toEqual({ options: ['t1'] });
		expect(toStore(status, { options: ['gone'] }, { options: ['o1'] }, unknownRows)).toEqual({ options: ['o1'] });
		const full = Array.from({ length: 99 }, (_, i) => `gone${i}`);
		expect(toStore(tags, { options: full }, { options: ['t1', 't2'] }, unknownRows)).toEqual({ options: ['t1', 't2', ...full.slice(0, 98)] });
	});
});

describe('shown', () => {
	// Mutation: a format ignored, option ids shown instead of names, members by id, a date not in the reader's words.
	it("says each cell as plain text in the reader's language", () => {
		const w = words();
		const r = row('r', {
			n: { number: 1234.5 },
			p: { number: 12 },
			st: { options: ['o2'] },
			tg: { options: ['t1', 't2'] },
			who: { people: [ALICE, BOB] },
			d: { date: '2026-12-25', end: '2027-01-02' },
			c: { check: true }
		});
		expect(shown(prop('n', 'number', { format: 'comma' }), r, w)).toBe('1,234.5');
		expect(shown(prop('n', 'number'), r, w)).toBe('1234.5');
		// Mutation: the language's own three digits after the point, so a cell shows another number than it holds.
		expect(shown(prop('n', 'number', { format: 'comma' }), row('s', { n: { number: 1234.56789 } }), w)).toBe('1,234.56789');
		expect(shown(prop('p', 'number', { format: 'percent' }), r, w)).toBe('12%');
		expect(shown(status, r, w)).toBe('Done');
		expect(shown(tags, r, w)).toBe('red, Blue');
		expect(shown(prop('who', 'person'), r, w)).toBe('Alice, Bob');
		expect(shown(prop('d', 'date'), r, w)).toBe('Today → January 2, 2027');
		expect(shown(prop('c', 'checkbox'), r, w)).toBe('✓');
		expect(shown(prop('none', 'text'), r, w)).toBe('');
	});
});

describe('a number as money (D-053)', () => {
	const plain = (s: string): string => s.replace(/[\u00a0\u202f]/g, ' ');
	// Mutation: a currency written with its code or plain symbol (`RUB`, `CN¥`), with decimals on a whole amount or
	// without them on cents, the yen or the won given decimals, the minus lost, or the language's order of sign and
	// number ignored.
	it("writes each currency as the page's language does, two decimals where it has any", () => {
		const en: Record<string, [string, string, string]> = {
			rub: ['₽1,234', '₽1,234.50', '-₽0.25'],
			usd: ['$1,234', '$1,234.50', '-$0.25'],
			eur: ['€1,234', '€1,234.50', '-€0.25'],
			gbp: ['£1,234', '£1,234.50', '-£0.25'],
			jpy: ['¥1,234', '¥1,235', '-¥0'],
			cny: ['¥1,234', '¥1,234.50', '-¥0.25'],
			krw: ['₩1,234', '₩1,235', '-₩0'],
			kzt: ['₸1,234', '₸1,234.50', '-₸0.25'],
			try: ['₺1,234', '₺1,234.50', '-₺0.25'],
			inr: ['₹1,234', '₹1,234.50', '-₹0.25'],
			chf: ['CHF 1,234', 'CHF 1,234.50', '-CHF 0.25']
		};
		const ru: Record<string, [string, string, string]> = {
			rub: ['1 234 ₽', '1 234,50 ₽', '-0,25 ₽'],
			usd: ['1 234 $', '1 234,50 $', '-0,25 $'],
			eur: ['1 234 €', '1 234,50 €', '-0,25 €'],
			gbp: ['1 234 £', '1 234,50 £', '-0,25 £'],
			jpy: ['1 234 ¥', '1 235 ¥', '-0 ¥'],
			cny: ['1 234 ¥', '1 234,50 ¥', '-0,25 ¥'],
			krw: ['1 234 ₩', '1 235 ₩', '-0 ₩'],
			kzt: ['1 234 ₸', '1 234,50 ₸', '-0,25 ₸'],
			try: ['1 234 ₺', '1 234,50 ₺', '-0,25 ₺'],
			inr: ['1 234 ₹', '1 234,50 ₹', '-0,25 ₹'],
			chf: ['1 234 CHF', '1 234,50 CHF', '-0,25 CHF']
		};
		for (const c of CURRENCIES) {
			expect([1234, 1234.5, -0.25].map((n) => plain(formatNumber(n, c, 'en')))).toEqual(en[c]);
			expect([1234, 1234.5, -0.25].map((n) => plain(formatNumber(n, c, 'ru')))).toEqual(ru[c]);
		}
	});

	// Mutation: a currency's sign or code left in, read only before the number or only after it, a minus before the
	// sign lost, or a code read only in capitals.
	it('reads a typed or pasted amount without its sign or code, before the number or after it', () => {
		expect(typedNumber('$1,234.50')).toBe(1234.5);
		expect(typedNumber('-$5')).toBe(-5);
		expect(typedNumber('$-5')).toBe(-5);
		expect(typedNumber('1 234,50 ₽')).toBe(1234.5);
		expect(typedNumber('1\u202f234,50\u00a0₽')).toBe(1234.5);
		expect(typedNumber('¥1,200')).toBe(1200);
		expect(typedNumber('CN¥12')).toBe(12);
		expect(typedNumber('US$7')).toBe(7);
		for (const c of CURRENCIES) {
			expect(typedNumber(`${c.toUpperCase()} 12.5`)).toBe(12.5);
			expect(typedNumber(`12.5 ${c}`)).toBe(12.5);
		}
		for (const sign of ['₽', '€', '£', '₩', '₸', '₺', '₹']) expect(typedNumber(`${sign}3`)).toBe(3);
		expect(typedNumber('USD')).toBeUndefined();
		expect(typedNumber('12 dollars')).toBeUndefined();
		const w = words();
		expect(parseValue(prop('n', 'number'), '€ 3,5', w)).toEqual({ value: { number: 3.5 }, newOptions: [] });
	});

	// Mutation: `¥` read as the yuan, `CN¥` as the yen, `US$` as no currency, a code not known, a sign in the
	// middle of a text taken for one.
	it('names the currency an amount bears, the yen for ¥ alone', () => {
		expect(currencyIn('¥100')).toBe('jpy');
		expect(currencyIn('CN¥100')).toBe('cny');
		expect(currencyIn('US$7')).toBe('usd');
		expect(currencyIn('7 $')).toBe('usd');
		expect(currencyIn('-₽3')).toBe('rub');
		expect(currencyIn('3 kzt')).toBe('kzt');
		expect(currencyIn('CHF 3')).toBe('chf');
		expect(currencyIn('100')).toBeUndefined();
		expect(currencyIn('a $ b')).toBeUndefined();
	});
});

describe('parseValue', () => {
	const w = words();

	// Mutation: thousands marks, a decimal comma or a trailing percent misread, or a word taken as a number.
	it('reads numbers as people type them', () => {
		expect(parseValue(prop('n', 'number'), '1,234.5', w)).toEqual({ value: { number: 1234.5 }, newOptions: [] });
		expect(parseValue(prop('n', 'number'), '1,5', w)).toEqual({ value: { number: 1.5 }, newOptions: [] });
		expect(parseValue(prop('n', 'number'), '12 %', w)).toEqual({ value: { number: 12 }, newOptions: [] });
		expect(parseValue(prop('n', 'number'), 'twelve', w)).toBe('unreadable');
	});

	// Mutation: blank text kept as a value, or an unknown word in a checkbox taken as unticked.
	it('clears on blank text and refuses what is no tick', () => {
		expect(parseValue(prop('t', 'text'), '   ', w)).toEqual({ value: null, newOptions: [] });
		expect(parseValue(prop('c', 'checkbox'), 'Yes', w)).toEqual({ value: { check: true }, newOptions: [] });
		expect(parseValue(prop('c', 'checkbox'), 'no', w)).toEqual({ value: null, newOptions: [] });
		expect(parseValue(prop('c', 'checkbox'), 'maybe', w)).toBe('unreadable');
	});

	// Mutation: a time dropped, a dotted day read month first, a range kept backwards, words not read, a day that does
	// not exist accepted.
	it('reads dates, ranges and words as wall clocks', () => {
		const d = prop('d', 'date');
		expect(parseValue(d, '2026-12-25 9:05', w)).toEqual({ value: { date: '2026-12-25T09:05' }, newOptions: [] });
		expect(parseValue(d, '25.12.2026', w)).toEqual({ value: { date: '2026-12-25' }, newOptions: [] });
		expect(parseValue(d, '2026-12-30 → 2026-12-25', w)).toEqual({ value: { date: '2026-12-25', end: '2026-12-30' }, newOptions: [] });
		expect(parseValue(d, 'tomorrow', w)).toEqual({ value: { date: '2026-12-26' }, newOptions: [] });
		expect(parseValue(d, '2026-02-30', w)).toBe('unreadable');
	});

	// Mutation: options matched only by exact case, a new name dropped instead of handed back, or a repeated name made
	// twice.
	it('finds options by name and hands back the names no option bears', () => {
		expect(parseValue(status, 'done', w)).toEqual({ value: { options: ['o2'] }, newOptions: [] });
		expect(parseValue(status, 'Blocked', w)).toEqual({ value: null, newOptions: ['Blocked'] });
		expect(parseValue(tags, 'RED, green, green, Blue', w)).toEqual({ value: { options: ['t1', 't2'] }, newOptions: ['green'] });
	});

	// Mutation: an unknown name skipped silently, or a computed property written.
	it("refuses a name of nobody and the row's own facts", () => {
		expect(parseValue(prop('p', 'person'), 'alice, Bob', w)).toEqual({ value: { people: [ALICE, BOB] }, newOptions: [] });
		expect(parseValue(prop('p', 'person'), 'Carol', w)).toBe('unreadable');
		expect(parseValue(prop('c', 'created_at'), '2026-12-25', w)).toBe('unreadable');
		expect(parseValue(prop('t', 'text'), 'x'.repeat(20_001), w)).toBe('unreadable');
	});
});

describe('a relation', () => {
	const target = '0c1d2e3f-4a5b-4c6d-8e7f-8091a2b3c4d5';
	const [r1, r2, r3, r4] = ['1', '2', '3', '4'].map((n) => `00000000-0000-4000-8000-00000000000${n}`);
	const related = prop('rl', 'relation', { target });
	const mirror = prop('mr', 'relation', { target, mirror: 'rl' });
	/** Words knowing `r1` titled `Alpha`, `r2` untitled, `r3` in the trash, nothing of `r4`. */
	const known = (): Words => ({
		...words(),
		row: (t, id) => {
			if (t !== target) return undefined;
			if (id === r1) return { title: 'Alpha', icon: null };
			if (id === r2) return { title: '', icon: '🌱' };
			return id === r3 ? null : undefined;
		}
	});

	// Mutation: either side of the shape checked apart from the other: an id in another spelling, one named twice, an
	// empty list or a field beside `rows` read here and not on the server, or the other way round.
	it('reads its value as the server does, by the one list of cases', () => {
		expect(cases.good.length).toBeGreaterThan(0);
		expect(cases.bad.length).toBeGreaterThan(0);
		for (const good of cases.good) expect(readValue(good)).toEqual(good);
		for (const bad of cases.bad) expect(readValue(bad)).toBeUndefined();
	});

	// Mutation: the limit of people (100) or none applied to rows, or the 500th row refused.
	it('names at most 500 rows', () => {
		const ids = (n: number): string[] => Array.from({ length: n }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
		expect(readValue({ rows: ids(500) })).toBeDefined();
		expect(readValue({ rows: ids(501) })).toBeUndefined();
	});

	// Mutation: a related row in the trash or not yet read dropped from what the relation reads; another kind read as
	// rows; rows read by a type that is no relation.
	it('reads its rows whole, and only a relation reads them', () => {
		const value = { rows: [r3, r1, r4] };
		expect(valueFor(related, value)).toEqual(value);
		expect(valueFor(related, { people: [ALICE] })).toBeUndefined();
		expect(valueFor(prop('t', 'text'), value)).toBeUndefined();
		expect(valueFor(tags, value)).toBeUndefined();
	});

	// Mutation: ids shown instead of titles, an empty title shown as nothing, a row in the trash or not yet read shown.
	it('is shown by the titles of the rows that stand', () => {
		const r = row('x', { rl: { rows: [r3, r1, r2, r4] } });
		expect(shown(related, r, known())).toBe('Alpha, Untitled');
		expect(shown(related, r, words())).toBe('');
	});

	// Mutation: a row in the trash, or of a database not read yet, dropped by a pick or a clearing, so it does not come
	// back with the row; a row the editor showed and took off put back.
	it('keeps the rows the editor could not show', () => {
		const stored = { rows: [r1, r3, r2, r4] };
		const w = known();
		expect(toStore(related, stored, { rows: [r2] }, w.row)).toEqual({ rows: [r2, r3, r4] });
		expect(toStore(related, stored, null, w.row)).toEqual({ rows: [r3, r4] });
		expect(toStore(related, { rows: [r1] }, null, w.row)).toBeNull();
		expect(toStore(related, undefined, { rows: [r1] }, w.row)).toEqual({ rows: [r1] });
		expect(toStore(related, { rows: [r1] }, null, unknownRows)).toEqual({ rows: [r1] });
		expect(unseenRows(related, stored, w.row)).toEqual([r3, r4]);
	});

	// Mutation: the unseen rows cut off by the limit instead of the chosen ones, so a row in the trash is lost by a pick.
	it('gives way with the chosen rows past the limit, never with the unseen', () => {
		const trashed = Array.from({ length: 499 }, (_, i) => `10000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
		const inTrash: Words['row'] = (_t, id) => (id === r1 || id === r2 ? { title: 'x', icon: null } : null);
		expect(toStore(related, { rows: trashed }, { rows: [r1, r2] }, inTrash)).toEqual({ rows: [r1, ...trashed] });
	});

	/** Words finding `Alpha` (`r1`), `Beta, Gamma` (`r2`, a title with a comma), `Gamma` (`r3`); `Twin` two rows bear. */
	const titled = () => {
		const titles = new Map<string, string | null>([
			['alpha', r1],
			['beta, gamma', r2],
			['gamma', r3],
			['twin', null]
		]);
		return { ...words(), rowNamed: (t: string, title: string) => (t === target ? (titles.get(title.trim().toLowerCase()) ?? undefined) : undefined) };
	};

	// Mutation: a title found only as typed (case), the whole cell not tried before its parts (a title holding a comma
	// split), a row named twice kept twice, a title two rows bear taken for one of them, a title no row bears made or
	// dropped in silence, the other side read by another target than its own.
	it('reads typed or pasted titles, the whole cell first, then its parts at commas', () => {
		const w = titled();
		expect(parseValue(related, ' ALPHA ', w)).toEqual({ value: { rows: [r1] }, newOptions: [] });
		expect(parseValue(related, 'Beta, Gamma', w)).toEqual({ value: { rows: [r2] }, newOptions: [] });
		expect(parseValue(related, 'gamma,alpha, Gamma', w)).toEqual({ value: { rows: [r3, r1] }, newOptions: [] });
		expect(parseValue(related, 'Alpha, Twin', w)).toBe('unreadable');
		expect(rowsNamed(related, 'Alpha, Twin, Delta', w)).toEqual({ rows: [r1], missing: ['Twin', 'Delta'] });
		expect(parseValue(mirror, 'Alpha', w)).toEqual({ value: { rows: [r1] }, newOptions: [] });
		expect(parseValue(related, '', w)).toEqual({ value: null, newOptions: [] });
		expect(parseValue(related, 'Alpha', words())).toBe('unreadable');
	});
});
