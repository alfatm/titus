/**
 * The client project (see `vitest.config.ts`): the block colour's rows and value — `colorRows` and
 * `blockColor`, and the *Color* section `slashMenu` ranks with the block rows over a hand-made row.
 * The tests read the English interface. Each test names in a comment the mutation it catches.
 */
import { describe, expect, it, vi } from 'vitest';

import { isRow, isSection } from '#lib/ui/menu';
import type { MenuEntry, MenuItemData } from '#lib/ui/menu';
import { blockColor, colorRows, colorSection } from './color';
import { slashMenu } from './slash';
import type { SlashRow } from './slash';

/** The entries' shape as one list: section titles and row labels alike. */
const shown = (entries: MenuEntry[]): string[] => entries.map((entry) => (isSection(entry) ? entry.section : isRow(entry) ? entry.label : entry.note));
/** The row drawn with `label`, or a failure naming it. */
function rowOf(entries: MenuEntry[], label: string): MenuItemData {
	for (const entry of entries) {
		if (isRow(entry) && entry.label === label) return entry;
	}
	throw new Error(`no row ${label}`);
}

const NAMES = ['Gray', 'Brown', 'Orange', 'Yellow', 'Green', 'Blue', 'Purple', 'Pink', 'Red'];
const BACKGROUNDS = NAMES.map((name) => `${name} background`);
const ALL_ROWS = ['Default', ...NAMES, ...BACKGROUNDS];

describe('the colour rows', () => {
	it('colorRows: Default, the nine text colours, the nine backgrounds, each applying its own value in its swatch', () => {
		// Mutation caught: text and background swapped; Default not clearing.
		const apply = vi.fn<(color: string) => void>();
		const rows = colorRows(apply);
		expect(rows.map((row) => row.label)).toEqual(ALL_ROWS);
		const red = rowOf(rows, 'Red');
		expect(red.iconStyle).toContain('color: var(--t-red)');
		expect(red.iconStyle).not.toContain('background:');
		const redBg = rowOf(rows, 'Red background');
		expect(redBg.iconStyle).toContain('background: var(--b-red)');
		const clear = rowOf(rows, 'Default');
		expect(clear.iconStyle).not.toContain('var(--');
		clear.action?.();
		red.action?.();
		redBg.action?.();
		expect(apply.mock.calls).toEqual([[''], ['red'], ['red_bg']]);
	});

	it('blockColor splits a colour value into the part a block wears', () => {
		// Mutation caught: the `_bg` suffix kept in the name.
		expect(blockColor('red')).toEqual({ fg: 'red' });
		expect(blockColor('red_bg')).toEqual({ bg: 'red' });
		expect(blockColor(undefined)).toEqual({});
	});

	it('the Color section shows with its hints and ranks with the block rows by names and generic words', () => {
		// Mutation caught: *Red background* ranked over *Red*; spaces not folded; the generic words
		// matched inside; the Russian names or `none` missing; the hints missing.
		const b1: SlashRow = { item: { label: 'Numbered list' }, words: ['ordered'] };
		const sections = [{ title: 'Blocks', rows: [b1] }, colorSection(() => {})];
		const empty = slashMenu('', sections);
		expect(shown(empty)).toEqual(['Blocks', 'Numbered list', 'Color', ...ALL_ROWS]);
		expect(rowOf(empty, 'Default').hint).toBe('Clear text and background color');
		expect(rowOf(empty, 'Red').hint).toBe('Text color');
		expect(rowOf(empty, 'Red background').hint).toBe('Background color');
		expect(shown(slashMenu('red', sections))).toEqual(['Red', 'Red background', 'Numbered list']);
		expect(shown(slashMenu('Red  Background', sections))).toEqual(['Red background']);
		expect(shown(slashMenu('default', sections))).toEqual(['Default']);
		expect(shown(slashMenu('none', sections))).toEqual(['Default']);
		expect(shown(slashMenu('красн', sections))).toEqual(['Red', 'Red background']);
		expect(shown(slashMenu('фон', sections))).toEqual(BACKGROUNDS);
		expect(shown(slashMenu('col', sections))).toEqual(ALL_ROWS);
		expect(slashMenu('olor', sections)).toEqual([]);
		expect(slashMenu('zzz', sections)).toEqual([]);
	});
});
