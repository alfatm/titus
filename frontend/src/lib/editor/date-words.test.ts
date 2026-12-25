/**
 * A date in words (D-044): what a member types after `@` read as a date in either language, whatever the app's, and a
 * stored date said in the reader's. The clock is a fixed local moment, Friday 25 December 2026 at noon, so no test
 * reads today or the machine's time zone. Each test names in a comment the mutation it catches.
 */
import { describe, expect, it } from 'vitest';

import { dateLabel, dateTitle, dateWhole, mayBeDate, parseDate } from './date-words';

const NOW = new Date(2026, 11, 25, 12, 0);
/** `parseDate` at `NOW` in both languages: what each reads. */
const both = (query: string): [string | undefined, string | undefined] => [parseDate(query, NOW, 'en'), parseDate(query, NOW, 'ru')];
/** Every space a language writes (a narrow no-break one in `3:00 PM`) as a plain one. */
const plain = (s: string): string => s.replace(/\s/gu, ' ');

describe('parseDate', () => {
	it('reads the relative days of both languages whole or from their first letters, whatever the app speaks', () => {
		// Mutation caught: the words read only in the app's language; only a whole word taken; the days counted from the
		// wrong today.
		expect(both('сегодня')).toEqual(['2026-12-25', '2026-12-25']);
		expect(both('завтра')).toEqual(['2026-12-26', '2026-12-26']);
		expect(both('Вчера')).toEqual(['2026-12-24', '2026-12-24']);
		expect(both('послезавтра')).toEqual(['2026-12-27', '2026-12-27']);
		expect(both('позавчера')).toEqual(['2026-12-23', '2026-12-23']);
		expect(both('today')).toEqual(['2026-12-25', '2026-12-25']);
		expect(both('tom')).toEqual(['2026-12-26', '2026-12-26']);
		expect(both('yesterday')).toEqual(['2026-12-24', '2026-12-24']);
		expect(both('зав')).toEqual(['2026-12-26', '2026-12-26']);
	});

	it('reads a weekday as the next such day, today left out, whole or from two letters, short names too', () => {
		// Mutation caught: today taken for its own weekday (Friday giving today); one letter taken; the short names missed.
		expect(both('пятница')).toEqual(['2027-01-01', '2027-01-01']);
		expect(both('fri')).toEqual(['2027-01-01', '2027-01-01']);
		expect(both('пн')).toEqual(['2026-12-28', '2026-12-28']);
		expect(both('mo')).toEqual(['2026-12-28', '2026-12-28']);
		expect(both('сб')).toEqual(['2026-12-26', '2026-12-26']);
		expect(both('Sunday')).toEqual(['2026-12-27', '2026-12-27']);
		expect(both('m')).toEqual([undefined, undefined]);
	});

	it('reads dates of digits and of month names in both languages', () => {
		// Mutation caught: a form dropped; the Russian month in its day's case (`декабря`) missed; the comma before the
		// year refused.
		expect(both('2026-12-25')).toEqual(['2026-12-25', '2026-12-25']);
		expect(both('25.12')).toEqual(['2026-12-25', '2026-12-25']);
		expect(both('25.12.2027')).toEqual(['2027-12-25', '2027-12-25']);
		expect(both('25 дек')).toEqual(['2026-12-25', '2026-12-25']);
		expect(both('25 декабря 2026')).toEqual(['2026-12-25', '2026-12-25']);
		expect(both('Dec 25')).toEqual(['2026-12-25', '2026-12-25']);
		expect(both('December 25, 2026')).toEqual(['2026-12-25', '2026-12-25']);
		expect(both('31.02')).toEqual([undefined, undefined]);
	});

	it('reads 12/25 month first in English and day first in Russian, the other way round when only that is a date', () => {
		// Mutation caught: one order for both languages; no turn when the language's order names no day.
		expect(both('12/25')).toEqual(['2026-12-25', '2026-12-25']);
		expect(both('05/06')).toEqual(['2027-05-06', '2027-06-05']);
	});

	it('gives a day with no year this year, or next year when this one is more than 90 days gone', () => {
		// Mutation caught: the next year never taken, or taken for any day gone by.
		expect(both('01.10')).toEqual(['2026-10-01', '2026-10-01']);
		expect(both('20.09')).toEqual(['2027-09-20', '2027-09-20']);
	});

	it('reads a time after any date, in either language, and refuses one that does not exist', () => {
		// Mutation caught: `в` or `at` refused; pm not added; 12am read as noon; an hour 25 taken; a time alone read as a
		// date; a bare hour after `в` or `at` refused, or taken with no word before it.
		expect(both('завтра в 15:00')).toEqual(['2026-12-26T15:00', '2026-12-26T15:00']);
		expect(both('tomorrow at 3pm')).toEqual(['2026-12-26T15:00', '2026-12-26T15:00']);
		expect(both('25.12 3:30 pm')).toEqual(['2026-12-25T15:30', '2026-12-25T15:30']);
		expect(both('today 12am')).toEqual(['2026-12-25T00:00', '2026-12-25T00:00']);
		expect(both('пн 9:05')).toEqual(['2026-12-28T09:05', '2026-12-28T09:05']);
		expect(both('завтра в 9')).toEqual(['2026-12-26T09:00', '2026-12-26T09:00']);
		expect(both('tomorrow at 9')).toEqual(['2026-12-26T09:00', '2026-12-26T09:00']);
		expect(both('tomorrow 9')).toEqual([undefined, undefined]);
		expect(both('today 25:00')).toEqual([undefined, undefined]);
		expect(both('15:00')).toEqual([undefined, undefined]);
		expect(both('Anna')).toEqual([undefined, undefined]);
	});
});

describe('mayBeDate', () => {
	it('says a half typed date may become one, and a name may not', () => {
		// Mutation caught: digits or a month's first letters refused (the menu giving up mid-date); a word that is no
		// date kept (the keep-typing row over every name); a whole date taken for a half one.
		for (const q of ['2026-1', '25.', '12/', 'dec', 'декаб', 'dec 25,', 'завтра в', 'tomorrow at 3:', '25 д']) {
			expect(mayBeDate(q, NOW, 'en'), q).toBe(true);
		}
		for (const q of ['anna', 'tomorrow', '', 'xyz 12']) expect(mayBeDate(q, NOW, 'en'), q).toBe(false);
	});
});

describe('dateLabel, dateWhole and dateTitle', () => {
	it('say a date relative to the reader and in their language, the year only when it is not this one', () => {
		// Mutation caught: the relative words missed; the year always written or never; the time in one language's
		// form for both; the date shifted by a time zone.
		expect(dateLabel('2026-12-25', NOW, 'en')).toBe('Today');
		expect(dateLabel('2026-12-25', NOW, 'ru')).toBe('Сегодня');
		expect(plain(dateLabel('2026-12-26T15:00', NOW, 'en'))).toBe('Tomorrow 3:00 PM');
		expect(dateLabel('2026-12-26T15:00', NOW, 'ru')).toBe('Завтра 15:00');
		expect(dateLabel('2026-12-24', NOW, 'en')).toBe('Yesterday');
		expect(dateLabel('2026-12-28', NOW, 'ru')).toBe('28 декабря');
		expect(dateLabel('2026-12-28', NOW, 'en')).toBe('December 28');
		expect(plain(dateLabel('2027-01-03', NOW, 'en'))).toBe('January 3, 2027');
		expect(plain(dateLabel('2027-01-03', NOW, 'ru'))).toMatch(/^3 января 2027/);
	});

	it('write the whole date, the title with its weekday', () => {
		// Mutation caught: the weekday missing from the title; the time left out of a timed date.
		expect(plain(dateTitle('2026-12-26T15:00', 'en'))).toMatch(/^Saturday, December 26, 2026.*3:00 PM$/);
		expect(dateTitle('2026-12-26', 'ru')).toMatch(/^Суббота, 26 декабря 2026/);
		expect(plain(dateWhole('2026-12-26', 'en'))).toBe('December 26, 2026');
	});
});
