/**
 * The node project (see `vitest.config.ts`): the templates' pure parts — which pages of the `templates` answer are
 * templates, how many pages each holds, the dialog's search, the hint's choices and a blank page — over hand-made
 * values, no server, no DOM. Each test names in a comment the mutation it catches.
 */
import { describe, expect, it } from 'vitest';

import type { Page } from '#lib/api/generated';
import type { BlockView } from '#lib/editor/model/schema';
import { BUILTIN_TEMPLATES } from './builtin';
import { HINT_MAX, hintRows, isBlank, pageCount, templateOf, templateRoots, templateRows } from './templates';

function wire(id: string, opts: { parent?: string | null; title?: string; template?: boolean } = {}): Page {
	return {
		id,
		parent_id: opts.parent ?? null,
		position: `pos-${id}`,
		template: opts.template ?? false,
		database: false,
		title: opts.title ?? id,
		icon: null,
		created_by: { id: 'm1', name: 'Ada Lovelace' },
		edited_by: { id: 'm1', name: 'Ada Lovelace' },
		created_at: '2026-12-17T08:00:00.000Z',
		edited_at: '2026-12-17T08:00:00.000Z'
	};
}

/** Two templates — *Plan* with a sub-page and its sub-sub-page, and an untitled one — as `templates` answers them. */
const PLAN = wire('t1', { title: 'Plan', template: true });
const BLANK = wire('t2', { title: '', template: true });
const NOTES = wire('s1', { parent: 't1', title: 'Notes' });
const DEEP = wire('s2', { parent: 's1', title: 'Deep' });
const ANSWER: Page[] = [PLAN, BLANK, NOTES, DEEP];

function para(html = '', indent = 0): BlockView {
	return { id: crypto.randomUUID(), type: 'p', pos: 'a', indent, html };
}

describe('the templates answer', () => {
	it('names the templates themselves, counts each one\'s pages and finds the template a page stands in', () => {
		// Mutation caught: the pages under a template listed as templates; a count that leaves the template itself or a
		// sub-sub-page out; a page under a template not traced to it, or an ordinary page taken for one.
		expect(templateRoots(ANSWER).map((one) => one.id)).toEqual(['t1', 't2']);
		expect(pageCount(ANSWER, 't1')).toBe(3);
		expect(pageCount(ANSWER, 't2')).toBe(1);
		expect(templateOf(ANSWER, 's2')?.id).toBe('t1');
		expect(templateOf(ANSWER, 't1')?.id).toBe('t1');
		expect(templateOf(ANSWER, 'elsewhere')).toBeNull();
		expect(templateOf(undefined, 't1')).toBeNull();
	});
});

describe('the dialog\'s search', () => {
	it('filters ours by title and the built-ins by name and description, an untitled one by the placeholder', () => {
		// Mutation caught: the built-ins left unfiltered; their description not searched; the case kept; an untitled
		// template never found by its placeholder.
		const all = templateRows(templateRoots(ANSWER), BUILTIN_TEMPLATES, '', 'Untitled template');
		expect(all.ours.map((one) => one.id)).toEqual(['t1', 't2']);
		expect(all.builtins.map((one) => one.key)).toEqual(['meeting', 'todo', 'journal', 'project', 'weekly']);
		const plan = templateRows(templateRoots(ANSWER), BUILTIN_TEMPLATES, '  PLAN ', 'Untitled template');
		expect(plan.ours.map((one) => one.id)).toEqual(['t1']);
		expect(plan.builtins.map((one) => one.key)).toEqual(['project', 'weekly']);
		const desc = templateRows([], BUILTIN_TEMPLATES, 'agenda', 'Untitled template');
		expect(desc.builtins.map((one) => one.key)).toEqual(['meeting']);
		const untitled = templateRows(templateRoots(ANSWER), [], 'untitled', 'Untitled template');
		expect(untitled.ours.map((one) => one.id)).toEqual(['t2']);
	});
});

describe('the hint\'s choices', () => {
	it('offers ours first, then the built-ins, five in all', () => {
		// Mutation caught: the built-ins first; no cap, or a cap other than five; ours dropped once built-ins fill it.
		const rows = hintRows(templateRoots(ANSWER), BUILTIN_TEMPLATES);
		expect(HINT_MAX).toBe(5);
		expect(rows.map((one) => (one.kind === 'ours' ? one.page.id : one.builtin.key))).toEqual([
			't1',
			't2',
			'meeting',
			'todo',
			'journal'
		]);
		expect(hintRows([], BUILTIN_TEMPLATES)).toHaveLength(5);
	});
});

describe('a blank page', () => {
	it('is one empty paragraph at the edge, or nothing; text, an indent, another type or a second block is not', () => {
		// Mutation caught: a page with one character, an indented line, a heading or two empty lines read as blank;
		// a page with no block read as not blank.
		expect(isBlank([])).toBe(true);
		expect(isBlank([para()])).toBe(true);
		expect(isBlank([para('x')])).toBe(false);
		expect(isBlank([para('', 1)])).toBe(false);
		expect(isBlank([{ ...para(), type: 'h1' }])).toBe(false);
		expect(isBlank([para(), para()])).toBe(false);
	});
});
