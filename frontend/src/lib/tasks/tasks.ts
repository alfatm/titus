// The Tasks page's reading of a list (D-046): which section an open task stands under by this browser's day, and the
// words a row shows. Nothing here asks the server or reads the clock: `now` is handed in.

import type { Task } from '#lib/api/generated';
import { datesInWords } from '#lib/editor/date-text';
import { localDay } from '#lib/editor/date-words';
import { dateText, validDate } from '#lib/editor/model/date';

/** The sections open tasks stand under, in the page's order. */
export const SECTIONS = ['overdue', 'today', 'week', 'later', 'none'] as const;
export type Section = (typeof SECTIONS)[number];

/** How many days after today "the next 7 days" reach. */
const WEEK_DAYS = 7;

/** A task's day as the server answered it; anything that is no stored date reads as none. */
export function dueOf(task: Task): string | undefined {
	return validDate(task.due ?? undefined);
}

/** The section of a task whose day is `due`, the reader's day being `now`'s: a day before today, today, one of the
 * next seven days, any later one, or none. A time does not move a day out of today. */
export function sectionOf(due: string | undefined, now: Date): Section {
	if (due === undefined) return 'none';
	const day = due.slice(0, 10);
	if (day < localDay(now)) return 'overdue';
	if (day === localDay(now)) return 'today';
	return day <= localDay(now, WEEK_DAYS) ? 'week' : 'later';
}

/** `tasks`, in the order they came, under their sections; a section with none is left out. */
export function sectioned(tasks: readonly Task[], now: Date): Array<{ section: Section; tasks: Task[] }> {
	const by = new Map<Section, Task[]>(SECTIONS.map((section) => [section, []]));
	for (const task of tasks) by.get(sectionOf(dueOf(task), now))?.push(task);
	return SECTIONS.map((section) => ({ section, tasks: by.get(section) ?? [] })).filter((one) => one.tasks.length > 0);
}

/** The text a row shows: its day taken out where the row says it apart — the first date the text holds, when it is the
 * task's day — and every other date in words. */
export function rowText(task: Task, now: Date, locale: string): string {
	const due = dueOf(task);
	let text = task.text;
	if (due !== undefined) {
		const at = text.indexOf(dateText(due));
		if (at >= 0) text = `${text.slice(0, at)} ${text.slice(at + dateText(due).length)}`;
	}
	return datesInWords(text, now, locale).replace(/\s+/g, ' ').trim();
}

/** One to-do's key across lists: its page and its block. */
export function taskKey(task: { page_id: string; block_id: string }): string {
	return `${task.page_id} ${task.block_id}`;
}

/** How many a list asks for, step by step: the first, then each *Show more*; the last is the most a list answers. */
export const LIMIT_STEPS = [100, 500, 2000, 5000] as const;

/** The limit *Show more* asks for after `limit`: the next step; null once the most a list answers is asked. */
export function nextLimit(limit: number): number | null {
	return LIMIT_STEPS.find((step) => step > limit) ?? null;
}
