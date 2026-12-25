/**
 * Dates in the index's plain text (D-044): each whole stored date said in the reader's words, anything that only looks
 * like one left as typed. The clock is a fixed local moment, Friday 25 December 2026 at noon. Each test names in a
 * comment the mutation it catches.
 */
import { describe, expect, it } from 'vitest';

import { datesInWords } from './date-text';

const NOW = new Date(2026, 11, 25, 12, 0);
/** Every space a language writes (a narrow no-break one in `3:00 PM`) as a plain one. */
const plain = (s: string): string => s.replace(/\s/gu, ' ');

describe('datesInWords', () => {
	it('says every stored date in the reader language, a day and a day with its time', () => {
		// Mutation caught: only the first date replaced; the time left out or kept as digits; one language for both.
		expect(plain(datesInWords('call 2026-12-26 15:00 then 2026-12-28', NOW, 'en'))).toBe('call Tomorrow 3:00 PM then December 28');
		expect(datesInWords('позвонить 2026-12-26 15:00, потом 2026-12-24', NOW, 'ru')).toBe('позвонить Завтра 15:00, потом Вчера');
	});

	it('leaves alone what only looks like a stored date', () => {
		// Mutation caught: the boundaries dropped, so a longer number or a part of one turns into words; a day that does
		// not exist said anyway; a time that does not exist taken into the date.
		expect(datesInWords('12026-12-26 and 2026-12-261', NOW, 'en')).toBe('12026-12-26 and 2026-12-261');
		expect(datesInWords('2026-02-30 and 2026-12-26-1', NOW, 'en')).toBe('2026-02-30 and 2026-12-26-1');
		expect(datesInWords('2026-12-26 25:00', NOW, 'en')).toBe('Tomorrow 25:00');
		expect(datesInWords('no dates here', NOW, 'en')).toBe('no dates here');
	});
});
