/**
 * The index's text in the reader's words (D-044): each whole stored date of an excerpt said as the editor draws it, and
 * nothing else touched. The clock is a fixed local moment, Friday 25 December 2026 at noon. Each test names in a comment
 * the mutation it catches.
 */
import { describe, expect, it } from 'vitest';

import { datesInWords } from './date-text';

const NOW = new Date(2026, 11, 25, 12, 0);
/** Every space a language writes (a narrow no-break one in `3:00 PM`) as a plain one. */
const plain = (s: string): string => s.replace(/\s/gu, ' ');

describe('datesInWords', () => {
	it('says a stored day and a stored day with its time in the reader\'s words and language', () => {
		// Mutation caught: the time left behind as digits after the day's words; one language for both; the dates read
		// against a fixed year (the year written for this one).
		expect(plain(datesInWords('call 2026-12-26 15:00 about 2026-12-28', NOW, 'en'))).toBe(
			'call Tomorrow 3:00 PM about December 28'
		);
		expect(datesInWords('позвонить 2026-12-26 15:00, потом 2027-01-05', NOW, 'ru')).toBe(
			'позвонить Завтра 15:00, потом 5 января 2027 г.'
		);
		expect(datesInWords('due 2026-12-24.', NOW, 'en')).toBe('due Yesterday.');
	});

	it('leaves alone what is not a whole stored date', () => {
		// Mutation caught: a day that does not exist said in words; a date inside a longer run of digits or a version
		// replaced; the `T` form (an attribute's, never a text's) replaced; a day whose time is cut short said without it.
		for (const text of [
			'2026-02-30',
			'12026-12-26',
			'2026-12-261',
			'v2026-12-26',
			'2026-12-26T15:00',
			'2026-12-26 15:0',
			'2026-12-26 25:00',
			'2026-12-26-1',
			'1.2026-12-26',
			'2026-12-26.5'
		]) {
			expect(datesInWords(text, NOW, 'en'), text).toBe(text);
		}
		expect(datesInWords('no dates here', NOW, 'en')).toBe('no dates here');
	});
});
