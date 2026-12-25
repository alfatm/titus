/**
 * The Tasks page's reading of a list (D-046): the section an open task stands under by this browser's day, and the text
 * a row shows with its day taken out. The clock is a fixed local moment, Friday 25 December 2026 at noon. Each test
 * names in a comment the mutation it catches.
 */
import { describe, expect, it } from 'vitest';

import type { Task } from '#lib/api/generated';
import { nextLimit, rowText, sectioned, sectionOf } from './tasks';

const NOW = new Date(2026, 11, 25, 12, 0);
/** Every space a language writes (a narrow no-break one in `3:00 PM`) as a plain one. */
const plain = (s: string): string => s.replace(/\s/gu, ' ');

function task(block: string, text: string, due: string | null = null): Task {
	return { page_id: 'p1', page_title: 'Plan', page_icon: null, block_id: block, text, done: false, due, people: [] };
}

describe('sectionOf', () => {
	it('cuts by the reader day: before today, today whatever the hour, the next seven days, later, none', () => {
		// Mutation caught: a time gone by today counted overdue; the week one day short or long; a day read in UTC
		// rather than the reader's own; no day put anywhere but last.
		expect(sectionOf('2026-12-24T23:59', NOW)).toBe('overdue');
		expect(sectionOf('2026-12-25T08:00', NOW)).toBe('today');
		expect(sectionOf('2026-12-25', NOW)).toBe('today');
		expect(sectionOf('2026-12-26', NOW)).toBe('week');
		expect(sectionOf('2027-01-01T09:00', NOW)).toBe('week');
		expect(sectionOf('2027-01-02', NOW)).toBe('later');
		expect(sectionOf(undefined, NOW)).toBe('none');
		expect(sectionOf('2026-12-26', new Date(2026, 11, 26, 0, 0))).toBe('today');
	});

	it('keeps the server order inside a section and leaves an empty one out', () => {
		// Mutation caught: the rows re-sorted inside a section; an empty section drawn as a bare heading; a day that is
		// no stored date taken as one.
		const groups = sectioned(
			[task('b1', 'a', '2026-12-20'), task('b2', 'b', '2027-03-01'), task('b3', 'c'), task('b4', 'd', '2026-12-19'), task('b5', 'e', 'soon')],
			NOW
		);
		expect(groups.map((one) => [one.section, one.tasks.map((t) => t.block_id)])).toEqual([
			['overdue', ['b1', 'b4']],
			['later', ['b2']],
			['none', ['b3', 'b5']]
		]);
	});
});

describe('rowText', () => {
	it('takes the day out of the text and says every other date in words', () => {
		// Mutation caught: the day said twice, in the text and beside it; a later date of the text taken out in its
		// place; the other dates left in their stored form.
		const row = task('b1', 'Call 2026-12-26 15:00 about 2026-12-28 report', '2026-12-26T15:00');
		expect(rowText(row, NOW, 'en')).toBe('Call about December 28 report');
		expect(plain(rowText(task('b2', 'See 2026-12-25 then 2026-12-26 15:00', '2026-12-25'), NOW, 'en'))).toBe(
			'See then Tomorrow 3:00 PM'
		);
		expect(rowText(task('b3', '2026-12-26', '2026-12-26'), NOW, 'ru')).toBe('');
		expect(rowText(task('b4', 'Plain 2026-12-24'), NOW, 'ru')).toBe('Plain Вчера');
	});
});

describe('nextLimit', () => {
	it('steps 100, 500, 2 000, 5 000, then stops', () => {
		// Mutation caught: a step skipped or added; a limit past 5 000 asked (the server refuses it); no end, so *Show
		// more* never gives way to the line that says the list is cut.
		expect(nextLimit(100)).toBe(500);
		expect(nextLimit(500)).toBe(2000);
		expect(nextLimit(2000)).toBe(5000);
		expect(nextLimit(5000)).toBeNull();
	});
});
