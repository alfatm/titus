/**
 * The server project (see `vitest.config.ts`): the menu's plain data model. Each test names in a comment
 * the mutation it catches.
 */
import { describe, expect, it } from 'vitest';
import { isNote, isRow, isSection, menuBlocks, sdkAnchor, shortcutLabel, tileRuns } from './menu';
import type { MenuEntry } from './menu';

describe('menuBlocks', () => {
	it('cuts the entries at each section and numbers every entry by its index', () => {
		// Mutation: the leading rows dropped (no heading-less block before the first section); orders
		// counted over rows only (a row's stagger position skips ahead past the headings); a section
		// with no rows after it swallowed instead of standing as offidia draws it.
		const row = (label: string): MenuEntry => ({ label });
		const entries: MenuEntry[] = [
			row('first'),
			{ section: 'One' },
			row('second'),
			row('third'),
			{ section: 'Empty' },
			{ section: 'Two' },
			row('fourth')
		];

		const blocks = menuBlocks(entries);
		expect(blocks.map((block) => block.heading)).toEqual([null, 'One', 'Empty', 'Two']);
		expect(blocks.map((block) => block.order)).toEqual([-1, 1, 4, 5]);
		expect(blocks.map((block) => block.rows.map((one) => [one.item.label, one.order]))).toEqual([
			[['first', 0]],
			[['second', 2], ['third', 3]],
			[],
			[['fourth', 6]]
		]);
		expect(blocks[2]?.rows).toEqual([]); // the empty section still stands
	});

	it('makes no heading-less block when the list starts with a section', () => {
		// Mutation: a heading-less block made even when no row stands before the first section — an
		// empty nothing above the first heading.
		const blocks = menuBlocks([{ section: 'Only' }, { label: 'one' }]);
		expect(blocks.map((block) => block.heading)).toEqual(['Only']);
		expect(blocks[0]?.rows.map((one) => one.order)).toEqual([1]);
	});

	it('numbers the rows over the rows alone, sections not counted', () => {
		// Mutation caught: `index` taken from the entry order — a heading between rows would skip a
		// number, and a keyboard menu's `active` would name the row after it off.
		const entries: MenuEntry[] = [{ label: 'a' }, { section: 'S' }, { label: 'b' }, { label: 'c' }];

		const rows = menuBlocks(entries).flatMap((block) => block.rows);
		expect(rows.map((row) => row.index)).toEqual([0, 1, 2]);
		expect(rows.map((row) => row.order)).toEqual([0, 2, 3]);
	});

	it('isSection reads the entry by its shape', () => {
		// Mutation: a heading read as a row (or the other way round).
		expect(isSection({ section: 'Heading' })).toBe(true);
		expect(isSection({ label: 'Row' })).toBe(false);
	});

	it('puts notes under their block’s rows, counts them in no row index, and keeps the order around them', () => {
		// Mutation caught: a note made a row (a key would stop at it, `active` would name it); a note numbered among the
		// rows; a row after a note drawn above it in the same block.
		const entries: MenuEntry[] = [{ label: 'a' }, { note: 'one' }, { note: 'two' }, { label: 'b' }, { section: 'S' }, { note: 'three' }];

		const blocks = menuBlocks(entries);
		expect(blocks.map((block) => [block.heading, block.rows.map((row) => row.item.label), block.notes])).toEqual([
			[null, ['a'], ['one', 'two']],
			[null, ['b'], []],
			['S', [], ['three']]
		]);
		expect(blocks.flatMap((block) => block.rows).map((row) => [row.index, row.order])).toEqual([
			[0, 0],
			[1, 3]
		]);
	});

	it('isNote and isRow read the entry by its shape', () => {
		// Mutation caught: a note or a heading read as a row to pick.
		expect(isNote({ note: 'Words' })).toBe(true);
		expect(isNote({ label: 'Row' })).toBe(false);
		expect(isRow({ label: 'Row' })).toBe(true);
		expect(isRow({ note: 'Words' })).toBe(false);
		expect(isRow({ section: 'Heading' })).toBe(false);
	});
});

describe('tileRuns', () => {
	it('gathers each run of consecutive tile rows, every other row alone and in order', () => {
		// Mutation: tiles split by a plain row joined into one run, a lone tile left out of an array, or the order lost.
		const [block] = menuBlocks([
			{ label: 'A', tile: {} },
			{ label: 'B', tile: { style: 'font-family: serif' } },
			{ label: 'Plain' },
			{ label: 'C', tile: {} }
		]);
		const runs = tileRuns(block?.rows ?? []);
		const labels = runs.map((run) => (Array.isArray(run) ? run.map((row) => row.item.label) : run.item.label));
		expect(labels).toEqual([['A', 'B'], 'Plain', ['C']]);
	});
});

describe('sdkAnchor', () => {
	it('wraps a rectangle, passes an element and a point through', () => {
		// Mutation: the rectangle passed through bare — with its own `x` and `y` it would read as a
		// point at its corner, and the menu would open at the caret's top-left instead of under it.
		const rect = { x: 40, y: 50, width: 6, height: 20, top: 50, left: 40, right: 46, bottom: 70 };
		const fromRect = sdkAnchor(rect);
		expect('getBoundingClientRect' in fromRect).toBe(true);
		if (!('getBoundingClientRect' in fromRect)) return;
		expect(fromRect.getBoundingClientRect()).toEqual(rect);

		expect(sdkAnchor({ x: 40, y: 50 })).toEqual({ x: 40, y: 50 });

		// Anything with `getBoundingClientRect` — the SDK's virtual anchor — passes through as is.
		const element = { getBoundingClientRect: () => rect } as unknown as HTMLElement;
		expect(sdkAnchor(element)).toBe(element);
	});
});

describe('shortcutLabel', () => {
	it('writes the modifiers Apple-style on Apple platforms', () => {
		// Mutation: a replace without the global flag — only the first `Ctrl+` of a label becomes ⌘
		// and a second `Ctrl+` in the same label stays plain.
		expect(shortcutLabel('Ctrl+Shift+↑', true)).toBe('⌘⇧↑');
		expect(shortcutLabel('Alt+Ctrl+K', true)).toBe('⌥⌘K');
		expect(shortcutLabel('Ctrl+D Ctrl+K', true)).toBe('⌘D ⌘K');
		expect(shortcutLabel('Ctrl+Shift+↑', false)).toBe('Ctrl+Shift+↑');
		expect(shortcutLabel('Alt+Ctrl+K', false)).toBe('Alt+Ctrl+K');
	});
});
