/**
 * The Chromium project: a range of cells in the table, made by the keys and the mouse, copied, cut, pasted, cleared and
 * filled. The owner is played by `table-harness.ts`. Each test names in a comment the mutation it catches.
 */
import { userEvent } from 'vitest/browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, tick } from 'svelte';

import '../../../../app.css';
import { cell, cellInput, dropTables, frames, makeRow, mountTable, rowCell } from './table-harness';

const toastStub = vi.hoisted(() => vi.fn());
vi.mock('#lib/ui/toast.svelte', () => ({ toast: toastStub }));

afterEach(async () => {
	await dropTables();
	toastStub.mockReset();
});

const three = () => [makeRow('r1', 'One'), makeRow('r2', 'Two'), makeRow('r3', 'Three')];
const selected = (box: HTMLElement): string[] =>
	Array.from(box.querySelectorAll<HTMLElement>('[data-cell][aria-selected="true"]'), (el) => `${el.dataset.line}/${el.dataset.col}`);
const said = (box: HTMLElement): string => box.querySelector('[data-table-said]')?.textContent ?? '';

/** A clipboard event of `kind` on the focused cell, its clipboard holding `text` and `html`. */
function clipAt(kind: 'copy' | 'cut' | 'paste', text = '', html = ''): DataTransfer {
	const data = new DataTransfer();
	if (text !== '') data.setData('text/plain', text);
	if (html !== '') data.setData('text/html', html);
	(document.activeElement as HTMLElement).dispatchEvent(new ClipboardEvent(kind, { bubbles: true, cancelable: true, clipboardData: data }));
	flushSync();
	return data;
}

/** A mouse's pointer event over `el`'s middle, its first button held. */
function press(type: string, el: Element, init: PointerEventInit = {}): void {
	const box = el.getBoundingClientRect();
	const at = type === 'pointerdown' ? el : window;
	at.dispatchEvent(
		new PointerEvent(type, {
			bubbles: true,
			cancelable: true,
			button: 0,
			buttons: type === 'pointerup' ? 0 : 1,
			pointerId: 1,
			pointerType: 'mouse',
			isPrimary: true,
			clientX: box.left + box.width / 2,
			clientY: box.top + box.height / 2,
			...init
		})
	);
}

describe('a range made', () => {
	it('grows by Shift and the arrows, says its size and its cells, and goes back to one cell by an arrow or Escape', async () => {
		// Mutation caught: Shift+arrows moving the focus alone (no range), `aria-selected` not following it, the size not
		// said, or an arrow alone or Escape leaving the range standing.
		const t = mountTable({ rows: three() });
		await tick();
		t.app.focusCell('r1', 'title');
		await userEvent.keyboard('{Shift>}{ArrowDown}{ArrowRight}{/Shift}');
		expect(selected(t.box)).toEqual(['r:r1/0', 'r:r1/1', 'r:r2/0', 'r:r2/1']);
		expect(t.box.querySelector('[role="grid"]')?.getAttribute('aria-multiselectable')).toBe('true');
		await expect.poll(() => said(t.box)).toBe('Selected: 2 × 2');
		await userEvent.keyboard('{Escape}');
		expect(selected(t.box)).toEqual([]);
		await userEvent.keyboard('{Shift>}{End}{/Shift}');
		expect(selected(t.box)).toHaveLength(5);
		await userEvent.keyboard('{ArrowDown}');
		expect(selected(t.box)).toEqual([]);
		expect(document.activeElement).toBe(cell(t.box, 'r:r3', 5));
	});

	it('takes the column by Ctrl+A, then every cell', async () => {
		// Mutation caught: Ctrl+A left to the page (its text selected), the column skipped, or a second press staying on it.
		const t = mountTable({ rows: three() });
		await tick();
		t.app.focusCell('r2', t.base.ids.cost);
		await userEvent.keyboard('{Control>}a{/Control}');
		expect(selected(t.box)).toEqual(['r:r1/1', 'r:r2/1', 'r:r3/1']);
		await userEvent.keyboard('{Control>}a{/Control}');
		expect(selected(t.box)).toHaveLength(18);
	});

	it('is made by a drag from one cell to another and by Shift with a press, neither opening an editor', async () => {
		// Mutation caught: the drag ignored (no range), the click after it opening an editor, or Shift+press ranging from
		// the pressed cell instead of the focused one.
		const t = mountTable({ rows: three() });
		await tick();
		const from = rowCell(t.box, 'r1', t.base.ids.cost) as HTMLElement;
		const to = rowCell(t.box, 'r3', t.base.ids.kind) as HTMLElement;
		press('pointerdown', from);
		press('pointermove', to);
		press('pointerup', to);
		flushSync();
		to.closest('.body')?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
		await tick();
		expect(selected(t.box)).toHaveLength(9);
		expect(cellInput()).toBeNull();

		t.app.focusCell('r1', 'title');
		await tick();
		await userEvent.click(rowCell(t.box, 'r2', t.base.ids.cost) as HTMLElement, { modifiers: ['Shift'] });
		expect(selected(t.box)).toEqual(['r:r1/0', 'r:r1/1', 'r:r2/0', 'r:r2/1']);
		expect(cellInput()).toBeNull();
	});

	it('runs over the lines of a grouped table past a heading, a row in two groups written once', async () => {
		// Mutation caught: the range stopped at a heading, a heading or *New* counted as a row, or a row standing in two
		// groups cleared twice.
		const t = mountTable({ group: 'tags' });
		const { tags, a, b, notes } = t.base.ids;
		t.setRows([
			makeRow('r1', 'Both', { [tags]: { options: [a, b] }, [notes]: { text: 'x' } }),
			makeRow('r2', 'A', { [tags]: { options: [a] }, [notes]: { text: 'y' } })
		]);
		await tick();
		expect(t.app.focusCell('r1', notes)).toBe(true);
		await userEvent.keyboard('{Shift>}{ArrowDown}{ArrowDown}{/Shift}');
		expect(selected(t.box)).toEqual([`g:${a}:r:r1/4`, `g:${a}:r:r2/4`, `g:${b}:r:r1/4`]);
		await expect.poll(() => said(t.box)).toBe('Selected: 3 × 1');
		await userEvent.keyboard('{Delete}');
		expect(t.seen.sets).toHaveLength(1);
		expect(t.seen.sets[0].map((c) => c.row)).toEqual(['r1', 'r2']);
	});

	it('holds the rows not drawn: copied and cleared all the same', async () => {
		// Mutation caught: the range read from the cells drawn (rows past the window left out of the copy or the clear).
		const rows = Array.from({ length: 120 }, (_, i) => makeRow(`r${i}`, `Row ${i}`));
		const t = mountTable({ rows, height: 240 });
		await frames(2);
		t.app.focusCell('r0', 'title');
		await userEvent.keyboard('{Control>}a{/Control}');
		expect(t.box.querySelectorAll('[role="row"][data-row]').length).toBeLessThan(120);
		const copied = clipAt('copy');
		const lines = copied.getData('text/plain').split('\n');
		expect(lines).toHaveLength(120);
		expect(lines.at(-1)).toBe('Row 119');
		expect(copied.getData('text/html')).toContain('<td>Row 119</td>');
	});
});

describe('a range copied, pasted, cleared and filled', () => {
	it('copies cells quoted as spreadsheets quote them and reads them back, in one step', async () => {
		// Mutation caught: a tab or a line break inside a cell copied bare (read back into the wrong cells), the copy
		// not as cells show, or a paste of many cells split into several steps.
		const t = mountTable();
		const { notes } = t.base.ids;
		t.setRows([makeRow('r1', 'One', { [notes]: { text: 'a\tb' } }), makeRow('r2', 'Two', { [notes]: { text: 'two\nlines' } }), makeRow('r3', 'Three')]);
		await tick();
		t.app.focusCell('r1', notes);
		await userEvent.keyboard('{Shift>}{ArrowDown}{/Shift}');
		const copied = clipAt('copy');
		expect(copied.getData('text/plain')).toBe('"a\tb"\n"two\nlines"');
		expect(copied.getData('text/html')).toBe('<table><tr><td>a\tb</td></tr><tr><td>two<br>lines</td></tr></table>');
		await userEvent.keyboard('{ArrowUp}{ArrowRight}');
		clipAt('paste', copied.getData('text/plain'));
		expect(t.seen.steps).toBe(1);
		expect(t.seen.sets).toHaveLength(1);
		expect(t.seen.sets[0].map((c) => [c.row, c.value])).toEqual([
			['r1', { options: [expect.any(String)] }],
			['r2', { options: [expect.any(String)] }]
		]);
		const tagNames = t.db().properties.find((p) => p.id === t.base.ids.tags)?.options.map((o) => o.name);
		expect(tagNames).toEqual(['A', 'B', 'a\tb', 'two\nlines']);
	});

	it('cuts a range: copies it, then clears it, the title left', async () => {
		// Mutation caught: a cut copying nothing, clearing nothing, or clearing the titles.
		const t = mountTable();
		const { notes } = t.base.ids;
		t.setRows([makeRow('r1', 'One', { [notes]: { text: 'x' } }), makeRow('r2', 'Two', { [notes]: { text: 'y' } })]);
		await tick();
		t.app.focusCell('r1', 'title');
		await userEvent.keyboard('{Shift>}{ArrowDown}{/Shift}');
		for (let i = 0; i < 4; i++) await userEvent.keyboard('{Shift>}{ArrowRight}{/Shift}');
		const cut = clipAt('cut');
		expect(cut.getData('text/plain')).toBe('One\t\t\t\tx\nTwo\t\t\t\ty');
		expect(t.seen.sets).toHaveLength(1);
		expect(t.seen.sets[0].map((c) => [c.row, c.field.id, c.value])).toEqual([
			['r1', notes, null],
			['r2', notes, null]
		]);
		expect(t.rows().map((r) => r.title)).toEqual(['One', 'Two']);
	});

	it('says when a range holds only what Delete leaves: the title', async () => {
		// Mutation caught: the title cleared in a range, or nothing said when nothing could be cleared.
		const t = mountTable({ rows: three() });
		await tick();
		t.app.focusCell('r1', 'title');
		await userEvent.keyboard('{Shift>}{ArrowDown}{/Shift}{Delete}');
		expect(t.seen.sets).toHaveLength(0);
		await expect.poll(() => said(t.box)).toBe('Nothing to clear: the title and computed cells are kept');
	});

	it('fills a range with one value, and repeats a smaller table a whole number of times', async () => {
		// Mutation caught: one value written into the first cell alone, or a table that fits twice laid once.
		const t = mountTable({ rows: [...three(), makeRow('r4', 'Four')] });
		await tick();
		t.app.focusCell('r1', t.base.ids.kind);
		await userEvent.keyboard('{Shift>}{ArrowDown}{ArrowDown}{/Shift}');
		clipAt('paste', 'Bug');
		expect(t.seen.sets[0].map((c) => [c.row, c.value])).toEqual([
			['r1', { options: [t.base.ids.bug] }],
			['r2', { options: [t.base.ids.bug] }],
			['r3', { options: [t.base.ids.bug] }]
		]);
		await expect.poll(() => said(t.box)).toBe('Cells pasted: 3');

		t.app.focusCell('r1', t.base.ids.cost);
		await userEvent.keyboard('{Shift>}{ArrowDown}{ArrowDown}{ArrowDown}{/Shift}');
		clipAt('paste', '1\n2', '<table><tr><td>1</td></tr><tr><td>2</td></tr></table>');
		expect(t.seen.sets[1].map((c) => c.value)).toEqual([{ number: 1 }, { number: 2 }, { number: 1 }, { number: 2 }]);
	});

	it('makes the rows a paste lays past the last, in one creation, and leaves out the columns past the last', async () => {
		// Mutation caught: rows past the last dropped, made one call each, or columns past the last written elsewhere or
		// left out unsaid.
		const t = mountTable({ rows: [makeRow('r1', 'One'), makeRow('r2', 'Two')] });
		await tick();
		t.app.focusCell('r2', t.base.ids.notes);
		clipAt('paste', 'a\tA\textra\nb\tB\textra\nc\tA\textra');
		expect(t.seen.sets[0].map((c) => [c.row, c.field.id])).toEqual([
			['r2', t.base.ids.notes],
			['r2', t.base.ids.tags]
		]);
		expect(t.seen.made).toHaveLength(1);
		expect(t.seen.made[0].rows.map((r) => [...r.values.values()])).toEqual([
			[{ text: 'b' }, { options: [t.base.ids.b] }],
			[{ text: 'c' }, { options: [t.base.ids.a] }]
		]);
		expect(toastStub).toHaveBeenCalledWith('Cells pasted: 6, not pasted: 3. columns past the last left out: 1');
	});

	it('writes what it can read of a paste and names what it cannot, in one message', async () => {
		// Mutation caught: the whole paste refused for one cell, the unreadable cell written, or a message a cell.
		const t = mountTable({ rows: three() });
		await tick();
		t.app.focusCell('r1', t.base.ids.cost);
		await userEvent.keyboard('{Shift>}{ArrowDown}{ArrowDown}{/Shift}');
		clipAt('paste', '1\ttwo', '<table><tr><td>1</td></tr><tr><td>twelve</td></tr><tr><td>3</td></tr></table>');
		expect(t.seen.sets).toHaveLength(1);
		expect(t.seen.sets[0].map((c) => [c.row, c.value])).toEqual([
			['r1', { number: 1 }],
			['r3', { number: 3 }]
		]);
		expect(toastStub).toHaveBeenCalledTimes(1);
		expect(toastStub).toHaveBeenCalledWith('Cells pasted: 2, not pasted: 1. Cost is no number in “twelve”');
	});

	it('fills a typed value into every cell of its column within the range, Escape writing nothing', async () => {
		// Mutation caught: the edit written into the focused cell alone, the range kept after the edit, or Escape writing.
		const t = mountTable({ rows: three() });
		await tick();
		t.app.focusCell('r1', t.base.ids.notes);
		await userEvent.keyboard('{Shift>}{ArrowDown}{ArrowDown}{/Shift}');
		await userEvent.keyboard('draft');
		await userEvent.keyboard('{Escape}');
		expect(t.seen.sets).toHaveLength(0);
		await userEvent.keyboard('{Shift>}{ArrowUp}{ArrowUp}{/Shift}same{Enter}');
		expect(t.seen.sets).toHaveLength(1);
		expect(t.seen.sets[0].map((c) => [c.row, c.value])).toEqual([
			['r1', { text: 'same' }],
			['r2', { text: 'same' }],
			['r3', { text: 'same' }]
		]);
		expect(selected(t.box)).toEqual([]);
	});

	it('copies a range in the trash, writing nothing', async () => {
		// Mutation caught: a range refused in the trash, or a paste or a cut written there.
		const t = mountTable({ rows: three(), readonly: true });
		await tick();
		t.app.focusCell('r1', 'title');
		await userEvent.keyboard('{Shift>}{ArrowDown}{/Shift}');
		expect(clipAt('copy').getData('text/plain')).toBe('One\nTwo');
		clipAt('cut');
		clipAt('paste', 'x\ty');
		expect(t.seen.sets).toHaveLength(0);
		expect(t.seen.made).toHaveLength(0);
	});
});
