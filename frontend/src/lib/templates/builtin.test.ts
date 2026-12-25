/**
 * The node project (see `vitest.config.ts`): the built-in templates as the server receives them — the five of them in
 * offidia's order, only block types the server takes, today's date as a date chip (D-044) and never as words, *Project
 * plan* without a board or a sub-page. Each test names in a comment the mutation it catches.
 */
import { describe, expect, it } from 'vitest';

import { BLOCK_TYPES } from '#lib/editor/model/schema';
import * as m from '#lib/paraglide/messages.js';
import { BUILTIN_TEMPLATES, dayOf, weekdayName } from './builtin';

const TODAY = new Date(2026, 11, 25, 10, 30);

function builtin(key: string): (typeof BUILTIN_TEMPLATES)[number] {
	const found = BUILTIN_TEMPLATES.find((one) => one.key === key);
	if (found === undefined) throw new Error(`no built-in ${key}`);
	return found;
}

describe('the built-in templates', () => {
	it('are the five of offidia\'s that need no database, each of blocks the server takes, at the edge or one step in', () => {
		// Mutation caught: *Reading list* or a board brought in; a block type the server refuses; an indent past the
		// server's range.
		expect(BUILTIN_TEMPLATES.map((one) => one.key)).toEqual(['meeting', 'todo', 'journal', 'project', 'weekly']);
		for (const one of BUILTIN_TEMPLATES) {
			const blocks = one.blocks(TODAY, 'en');
			expect(blocks.length).toBeGreaterThan(0);
			for (const block of blocks) {
				expect(BLOCK_TYPES.has(block.type)).toBe(true);
				expect(block.indent).toBeGreaterThanOrEqual(0);
				expect(block.indent).toBeLessThanOrEqual(1);
			}
		}
	});

	it('write today as a date chip of the member\'s own day, never as its words', () => {
		// Mutation caught: the date written as text (`December 25, 2026`) in a block; the day read in UTC, a day off
		// before dawn east of Greenwich; the chip's stored form not the editor's.
		expect(dayOf(new Date(2026, 0, 2, 0, 5))).toBe('2026-01-02');
		const first = builtin('meeting').blocks(TODAY, 'en')[0];
		expect(first?.html).toBe(`<b>${m.tpl_meeting_date()}</b> <span data-date="2026-12-25">2026-12-25</span>`);
	});

	it('keep the project\'s tasks as to-dos with no page block, and name the weekdays in the member\'s language', () => {
		// Mutation caught: the project's tasks as a database or a sub-page block; the weekdays hard-coded in English or
		// left lower case as Russian writes them in a sentence; the journal's title without the day.
		const project = builtin('project').blocks(TODAY, 'en');
		expect(project.some((one) => one.type === 'page')).toBe(false);
		expect(project.filter((one) => one.type === 'todo').map((one) => one.html)).toEqual([
			m.tpl_project_task_requirements(),
			m.tpl_project_task_schedule(),
			m.tpl_project_task_kickoff()
		]);
		const weekly = builtin('weekly').blocks(TODAY, 'en');
		expect(weekly.filter((one) => one.type === 'h3').map((one) => one.html).slice(0, 5)).toEqual([
			'Monday',
			'Tuesday',
			'Wednesday',
			'Thursday',
			'Friday'
		]);
		expect(weekdayName(1, 'ru')).toBe('Понедельник');
		expect(builtin('journal').title(TODAY, 'en')).toContain('December 25, 2026');
	});
});
