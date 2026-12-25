// Dates in a plain text the index answers (D-044): the text holds each date in its stored form, `2026-12-26` or
// `2026-12-26 15:00`, and the reader sees it in words. Only a whole stored date is replaced: a run of digits that only
// looks like one (`12026-12-26`, `2026-12-261`, a day that does not exist) stays as it was typed.

import { dateLabel } from './date-words';
import { validDate } from './model/date';

/** A stored date's text: a day, and the time after one space when there is one, standing alone among digits. */
const STORED = /(?<![\d:-])(\d{4}-\d{2}-\d{2})(?: (\d{2}:\d{2}))?(?![\d:-])/g;

/** `text` with every whole stored date in it said in `locale` for a reader whose day is `now`'s (`dateLabel`). A day
 * whose time does not exist is said without it, the time staying as typed. */
export function datesInWords(text: string, now: Date, locale: string): string {
	return text.replace(STORED, (whole: string, day: string, time: string | undefined) => {
		const timed = time === undefined ? undefined : validDate(`${day}T${time}`);
		if (timed !== undefined) return dateLabel(timed, now, locale);
		const plain = validDate(day);
		if (plain === undefined) return whole;
		return time === undefined ? dateLabel(plain, now, locale) : `${dateLabel(plain, now, locale)} ${time}`;
	});
}
