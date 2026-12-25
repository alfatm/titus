// The templates every workspace has without making them (offidia's `BUILTIN_TEMPLATES`, page-templates.js:78-146):
// written here, in the member's language at the moment they are used, as the blocks the server takes. A date in them
// is a date chip of the day they are used (D-044), never its words. *Project plan* keeps its tasks as to-dos and has
// no sub-page: a board waits for databases, and so does *Reading list*, which is not here at all.

import type { PageBlockInput } from '#lib/api/generated';
import { dateHtml } from '#lib/editor/model/date';
import * as m from '#lib/paraglide/messages.js';

/** One built-in template: what the dialog and the hint show, and what using it writes. */
export interface BuiltinTemplate {
	/** Stable among the built-ins: the key a row and a test name it by. */
	key: 'meeting' | 'todo' | 'journal' | 'project' | 'weekly';
	icon: string;
	/** Its name in the member's language. */
	name: () => string;
	/** The line under its name: what it holds. */
	desc: () => string;
	/** The title of a page made from it on `today`, in `locale`. */
	title: (today: Date, locale: string) => string;
	/** The blocks of a page made from it on `today`, in `locale`. */
	blocks: (today: Date, locale: string) => PageBlockInput[];
}

/** A block of `type` holding `html` at `indent`, with the fields given. */
function block(type: string, html = '', extra: Partial<PageBlockInput> = {}): PageBlockInput {
	return { type, indent: 0, html, ...extra };
}

/** `today` as a stored day, `YYYY-MM-DD`, by the member's own clock. */
export function dayOf(today: Date): string {
	const pad = (n: number): string => String(n).padStart(2, '0');
	return `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
}

/** `today` as a date chip (D-044). */
function chip(today: Date): string {
	return dateHtml({ date: dayOf(today) });
}

/** The words of a bold label followed by a space, as offidia writes them: `<b>Date</b> `. */
function label(words: string): string {
	return `<b>${escapeHtml(words)}</b> `;
}

/** `text` safe as the text of stored HTML. */
function escapeHtml(text: string): string {
	return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

/** The name of weekday `n` (1 Monday … 7 Sunday) in `locale`, its first letter upper case as a heading writes it. */
export function weekdayName(n: number, locale: string): string {
	// 1 January 2024 was a Monday.
	const day = new Date(2024, 0, n);
	const name = new Intl.DateTimeFormat(locale, { weekday: 'long' }).format(day);
	return name.charAt(0).toLocaleUpperCase(locale) + name.slice(1);
}

/** `today` in words, as a title holds it: titles are plain text, so the date cannot be a chip there. */
function dayWords(today: Date, locale: string): string {
	return new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long', year: 'numeric' }).format(today);
}

/** The built-ins, in offidia's order. */
export const BUILTIN_TEMPLATES: readonly BuiltinTemplate[] = [
	{
		key: 'meeting',
		icon: '📝',
		name: () => m.tpl_meeting(),
		desc: () => m.tpl_meeting_desc(),
		title: () => m.tpl_meeting(),
		blocks: (today) => [
			block('p', label(m.tpl_meeting_date()) + chip(today)),
			block('p', label(m.tpl_meeting_attendees())),
			block('p', label(m.tpl_meeting_location())),
			block('h2', escapeHtml(m.tpl_meeting_agenda())),
			block('number', escapeHtml(m.tpl_meeting_topic_1())),
			block('number', escapeHtml(m.tpl_meeting_topic_2())),
			block('h2', escapeHtml(m.tpl_meeting_discussion())),
			block('bullet'),
			block('h2', escapeHtml(m.tpl_meeting_decisions())),
			block('bullet'),
			block('h2', escapeHtml(m.tpl_meeting_actions())),
			block('todo', escapeHtml(m.tpl_meeting_owner_task()), { checked: false }),
			block('todo', '', { checked: false }),
			block('callout', escapeHtml(m.tpl_meeting_next()), { icon: '🗓️' })
		]
	},
	{
		key: 'todo',
		icon: '✅',
		name: () => m.tpl_todo(),
		desc: () => m.tpl_todo_desc(),
		title: () => m.tpl_todo(),
		blocks: () => [
			block('h2', escapeHtml(m.tpl_todo_today())),
			block('todo', escapeHtml(m.tpl_todo_most()), { checked: false }),
			block('todo', '', { checked: false }),
			block('todo', '', { checked: false }),
			block('h2', escapeHtml(m.tpl_todo_week())),
			block('todo', '', { checked: false }),
			block('todo', '', { checked: false }),
			block('h2', escapeHtml(m.tpl_todo_later())),
			block('todo', '', { checked: false }),
			block('divider'),
			block('callout', escapeHtml(m.tpl_todo_tip()), { icon: '💡' })
		]
	},
	{
		key: 'journal',
		icon: '📔',
		name: () => m.tpl_journal(),
		desc: () => m.tpl_journal_desc(),
		title: (today, locale) => m.tpl_journal_title({ date: dayWords(today, locale) }),
		blocks: () => [
			block('quote', escapeHtml(m.tpl_journal_line())),
			block('h3', escapeHtml(m.tpl_journal_happened())),
			block('p'),
			block('h3', escapeHtml(m.tpl_journal_good())),
			block('bullet'),
			block('h3', escapeHtml(m.tpl_journal_better())),
			block('bullet'),
			block('h3', escapeHtml(m.tpl_journal_tomorrow())),
			block('todo', '', { checked: false })
		]
	},
	{
		key: 'project',
		icon: '🚀',
		name: () => m.tpl_project(),
		desc: () => m.tpl_project_desc(),
		title: () => m.tpl_project(),
		blocks: () => [
			block('callout', label(m.tpl_project_goal()) + escapeHtml(m.tpl_project_goal_ask()), { icon: '🎯' }),
			block('h2', escapeHtml(m.tpl_project_overview())),
			block('bullet', label(m.tpl_project_background())),
			block('bullet', label(m.tpl_project_scope())),
			block('bullet', label(m.tpl_project_people())),
			block('h2', escapeHtml(m.tpl_project_timeline())),
			block('number', escapeHtml(m.tpl_project_prepare())),
			block('number', escapeHtml(m.tpl_project_execute())),
			block('number', escapeHtml(m.tpl_project_wrap())),
			block('h2', escapeHtml(m.tpl_project_tasks())),
			block('todo', escapeHtml(m.tpl_project_task_requirements()), { checked: false }),
			block('todo', escapeHtml(m.tpl_project_task_schedule()), { checked: false }),
			block('todo', escapeHtml(m.tpl_project_task_kickoff()), { checked: false }),
			block('h2', escapeHtml(m.tpl_project_risks())),
			block('toggle', escapeHtml(m.tpl_project_risk_slip()), { open: true }),
			block('p', escapeHtml(m.tpl_project_risk_answer()), { indent: 1 })
		]
	},
	{
		key: 'weekly',
		icon: '🗓️',
		name: () => m.tpl_weekly(),
		desc: () => m.tpl_weekly_desc(),
		title: () => m.tpl_weekly(),
		blocks: (_today, locale) => [
			block('callout', label(m.tpl_weekly_goals()), { icon: '🎯' }),
			...[1, 2, 3, 4, 5].flatMap((n) => [
				block('h3', escapeHtml(weekdayName(n, locale))),
				block('todo', '', { checked: false })
			]),
			block('h3', escapeHtml(m.tpl_weekly_weekend())),
			block('bullet'),
			block('h2', escapeHtml(m.tpl_weekly_reflection())),
			block('bullet', escapeHtml(m.tpl_weekly_well())),
			block('bullet', escapeHtml(m.tpl_weekly_change()))
		]
	}
];
