/**
 * The client project (see `vitest.config.ts`): the slash menu's data — the sections and rows
 * `slashEntries` builds over the block types Titus has, and the seam `slashMenu` keeps for the sections
 * later lanes add (colours, block actions) over hand-made rows. Each test names in a comment the
 * mutation it catches.
 */
import { describe, expect, it, vi } from 'vitest';

import { isSection } from '#lib/ui/menu';
import type { MenuEntry, MenuItemData } from '#lib/ui/menu';
import { slashEntries, slashMenu } from './slash';
import type { SlashKind, SlashRow, SlashSection } from './slash';

/** The entries' shape as one list: section titles and row labels alike. */
const shown = (entries: MenuEntry[]): string[] => entries.map((entry) => (isSection(entry) ? entry.section : entry.label));
/** The rows' labels, sections left out. */
const labels = (entries: MenuEntry[]): string[] => entries.flatMap((entry) => (isSection(entry) ? [] : [entry.label]));
/** The row drawn with `label`, or a failure naming it. */
function rowOf(entries: MenuEntry[], label: string): MenuItemData {
	for (const entry of entries) {
		if (!isSection(entry) && entry.label === label) return entry;
	}
	throw new Error(`no row ${label}`);
}

const HEADINGS = ['Heading 1', 'Heading 2', 'Heading 3', 'Toggle heading 1', 'Toggle heading 2', 'Toggle heading 3'];

describe('the block rows', () => {
	it('an empty query shows Basic blocks with its twelve rows in order, then Advanced blocks with the toggle headings', () => {
		// Mutation caught: a section missing; the rows' order changed.
		expect(shown(slashEntries('', () => {}))).toEqual([
			'Basic blocks',
			'Text',
			'Heading 1',
			'Heading 2',
			'Heading 3',
			'Bulleted list',
			'Numbered list',
			'To-do list',
			'Toggle list',
			'Quote',
			'Callout',
			'Code',
			'Divider',
			'Advanced blocks',
			'Toggle heading 1',
			'Toggle heading 2',
			'Toggle heading 3'
		]);
	});

	it('a query matches the labels, the keywords and the kinds — trimmed and lower-cased, flat, no sections', () => {
		// Mutation caught: no trim or lower-case; the keywords or the kind left out of the haystack; the
		// sections kept while filtering; D2's aliases missing.
		expect(labels(slashEntries('head', () => {}))).toEqual(HEADINGS);
		expect(labels(slashEntries('заголов', () => {}))).toEqual(HEADINGS);
		expect(labels(slashEntries('  LIST ', () => {}))).toEqual([
			'Bulleted list',
			'Numbered list',
			'To-do list',
			'Toggle list'
		]);
		expect(labels(slashEntries('th2', () => {}))).toEqual(['Toggle heading 2']);
		expect(labels(slashEntries('plain', () => {}))).toEqual(['Text']);
		expect(labels(slashEntries('##', () => {}))).toEqual(['Heading 2', 'Heading 3']);
		expect(labels(slashEntries('zzz', () => {}))).toEqual([]);
	});

	it('a row runs its kind through `pick`', () => {
		// Mutation caught: a row wired to the wrong kind.
		const pick = vi.fn<(kind: SlashKind) => void>();
		const entries = slashEntries('', pick);
		rowOf(entries, 'Quote').action?.();
		rowOf(entries, 'Toggle heading 1').action?.();
		expect(pick.mock.calls).toEqual([['quote'], ['th1']]);
	});
});

describe('the seam for later sections', () => {
	it('a later lane’s rows come through: titles with no query, a flat match list with one', () => {
		// Mutation caught: a later section's rows left out of the flat list; the words left out of the
		// match; the titles kept under a query.
		const alpha: SlashRow = { item: { label: 'Alpha' }, words: ['one'] };
		const beta: SlashRow = { item: { label: 'Beta' }, words: ['alphabet'] };
		const sections: SlashSection[] = [
			{ title: 'S1', rows: [alpha] },
			{ title: 'S2', rows: [beta] }
		];
		expect(shown(slashMenu('', sections))).toEqual(['S1', 'Alpha', 'S2', 'Beta']);
		expect(shown(slashMenu('alpha', sections))).toEqual(['Alpha', 'Beta']);
		expect(labels(slashMenu('one', sections))).toEqual(['Alpha']);
		expect(slashMenu('zzz', sections)).toEqual([]);
	});
});