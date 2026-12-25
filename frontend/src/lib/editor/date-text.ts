// The index's text in the reader's words (D-044): a date's stored text is the plain date (`2026-12-26`,
// `2026-12-26 15:00`), so an excerpt the server answers holds it so. Wherever the client shows such a text (the Inbox,
// search hits, backlinks, a block mention's label), each whole stored date is said as the editor draws it. A date
// that runs into other digits or letters, or a day that does not exist, is left as it stands.

import { dateLabel } from './date-words';
import { validDate } from './model/date';

/** A stored date's text standing on its own: the day, and its time when one follows; never part of a longer run of
 * digits, nor a day whose time is cut short. */
const STORED =
	/(?<![\p{L}\p{N}\-:/]|\p{N}\.)(\d{4}-\d{2}-\d{2})(?:( \d{2}:\d{2})(?![\p{L}\p{N}:]|\.\p{N})|(?![\p{L}\p{N}\-:/]|\.\p{N}| \d{1,2}:\d))/gu;

/** `text` with each whole stored date in it said for a reader whose day is `now`'s, in `locale` (`dateLabel`). */
export function datesInWords(text: string, now: Date, locale: string): string {
	return text.replace(STORED, (whole: string, day: string, time: string | undefined) => {
		const date = validDate(time === undefined ? day : `${day}T${time.slice(1)}`);
		return date === undefined ? whole : dateLabel(date, now, locale);
	});
}
