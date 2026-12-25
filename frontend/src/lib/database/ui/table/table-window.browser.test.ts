/**
 * The Chromium project: a long table's window, its printing, its widths, and what a change redraws. The owner is played
 * by `table-harness.ts`. Each test names in a comment the mutation it catches.
 */
import { userEvent } from 'vitest/browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { tick } from 'svelte';

import '../../../../app.css';
import { cell, cellInput, dropTables, frames, makeRow, mountTable, rowCell } from './table-harness';

vi.mock('#lib/ui/toast.svelte', () => ({ toast: vi.fn() }));

afterEach(dropTables);

/** `n` rows `r0`… titled by their number; every seventh has a long note. */
function many(n: number, notes?: string) {
	return Array.from({ length: n }, (_, i) => makeRow(`r${i}`, `Row ${i}`, notes !== undefined && i % 7 === 0 ? { [notes]: { text: 'word '.repeat(60) } } : {}));
}

const drawnRows = (box: HTMLElement): number => box.querySelectorAll('[role="row"][data-row]').length;

/** Scroll `box` to its end and let the window settle there. */
async function toEnd(box: HTMLElement): Promise<void> {
	for (let i = 0; i < 6; i++) {
		box.scrollTop = box.scrollHeight;
		box.dispatchEvent(new Event('scroll'));
		await frames(2);
	}
}

describe('ten thousand rows', () => {
	it('mounts within a generous bound, drawing a few hundred rows at most, the grid counting them all', async () => {
		// Mutation caught: every row drawn (no window), or the counts told of the drawn rows only.
		const started = performance.now();
		const t = mountTable({ rows: many(10_000) });
		await frames(2);
		expect(performance.now() - started).toBeLessThan(5_000);
		expect(drawnRows(t.box)).toBeGreaterThan(0);
		expect(drawnRows(t.box)).toBeLessThanOrEqual(300);
		expect(t.box.querySelector('[role="grid"]')?.getAttribute('aria-rowcount')).toBe('10003');
		expect(t.box.scrollHeight).toBeGreaterThan(10_000 * 30);
	});

	it('scrolls by a screen drawing a few hundred rows at most, and a jump to the end lands on the end', async () => {
		// Mutation caught: the window not moved with the scroller, every row up to the window drawn, or the end lost as
		// the drawn rows came out at another height than guessed.
		const t = mountTable({ rows: many(10_000) });
		await frames(2);
		t.box.scrollTop = 2_000;
		t.box.dispatchEvent(new Event('scroll'));
		await frames(3);
		expect(drawnRows(t.box)).toBeLessThanOrEqual(300);
		const seen = t.box.querySelector('[data-row="r60"]');
		expect(seen).not.toBeNull();

		await toEnd(t.box);
		expect(t.box.querySelector('[data-row="r9999"]')).not.toBeNull();
		expect(t.box.scrollTop + t.box.clientHeight).toBeGreaterThanOrEqual(t.box.scrollHeight - 2);
		expect(drawnRows(t.box)).toBeLessThanOrEqual(300);
	});

	it('goes to the last cell by Ctrl+End, drawn and in view', async () => {
		// Mutation caught: the last line's chunk not drawn before it is focused (the focus lost), or not scrolled to.
		const t = mountTable({ rows: many(10_000) });
		await frames(2);
		t.app.focusCell('r0', 'title');
		await userEvent.keyboard('{Control>}{End}{/Control}');
		await frames(2);
		const last = document.activeElement as HTMLElement;
		expect(last.dataset.line).toBe('foot');
		const box = t.box.getBoundingClientRect();
		const at = last.getBoundingClientRect();
		expect(at.bottom).toBeLessThanOrEqual(box.bottom + 1);
		expect(at.top).toBeGreaterThanOrEqual(box.top - 1);
	});

	it('keeps wrapped rows of uneven height from making the scroll jump', async () => {
		// Mutation caught: no move of the scroller for chunks above the window measured at another height (what is read
		// jumps as one scrolls up).
		const t = mountTable({ rows: [] });
		const notes = t.base.ids.notes;
		t.base.edit.setWrap(t.view().id, notes, true);
		t.setRows(many(3_000, notes));
		await frames(2);
		t.box.scrollTop = 40_000;
		t.box.dispatchEvent(new Event('scroll'));
		await frames(4);
		const read = [...t.box.querySelectorAll<HTMLElement>('[role="row"][data-row]')].find((r) => {
			const y = r.getBoundingClientRect().top - t.box.getBoundingClientRect().top;
			return y >= 0 && y < 100;
		});
		expect(read).toBeDefined();
		const before = (read as HTMLElement).getBoundingClientRect().top;
		// up by a little more than a screen: the chunks above are drawn and measured, and what was read stays put
		t.box.scrollTop -= 500;
		t.box.dispatchEvent(new Event('scroll'));
		await frames(4);
		const after = (read as HTMLElement).getBoundingClientRect().top;
		expect(Math.abs(after - (before + 500))).toBeLessThan(2);
	});

	it('keeps the edited row drawn when scrolled away, and `settle` writes what stands', async () => {
		// Mutation caught: the edited row's chunk dropped with the window (its editor torn down unasked), or `settle`
		// closing the editor without writing.
		const t = mountTable({ rows: many(10_000) });
		await frames(2);
		t.app.focusCell('r3', 'title');
		await userEvent.keyboard('Kept');
		expect(cellInput()?.value).toBe('Kept');
		t.box.scrollTop = 150_000;
		t.box.dispatchEvent(new Event('scroll'));
		await frames(3);
		expect(t.box.querySelector('[data-row="r3"]')).not.toBeNull();
		// its chunk stays drawn; the next one is not
		expect(t.box.querySelector('[data-row="r60"]')).toBeNull();
		expect(cellInput()).not.toBeNull();
		expect(t.seen.sets).toHaveLength(0);
		t.app.settle();
		expect(t.seen.sets).toHaveLength(1);
		expect(t.seen.sets[0][0]).toMatchObject({ row: 'r3', value: { text: 'Kept' } });
		expect(cellInput()).toBeNull();
	});

	it('closes the editor of a row gone, handing on what was typed first', async () => {
		// Mutation caught: the editor left standing on a row gone, or what was typed in it lost.
		const t = mountTable({ rows: many(5) });
		await tick();
		t.app.focusCell('r2', t.base.ids.notes);
		await userEvent.keyboard('typed');
		t.setRows(t.rows().filter((r) => r.id !== 'r2'));
		await tick();
		await tick();
		expect(cellInput()).toBeNull();
		expect(t.seen.sets[0]?.[0]).toMatchObject({ row: 'r2', value: { text: 'typed' } });
	});
});

describe('printing', () => {
	it('draws every row for print and goes back after', async () => {
		// Mutation caught: printing the window only, or every row kept drawn after printing.
		const t = mountTable({ rows: many(1_000) });
		await frames(2);
		const few = drawnRows(t.box);
		expect(few).toBeLessThan(1_000);
		window.dispatchEvent(new Event('beforeprint'));
		expect(drawnRows(t.box)).toBe(1_000);
		window.dispatchEvent(new Event('afterprint'));
		await frames(2);
		expect(drawnRows(t.box)).toBe(few);
	});
});

describe('widths', () => {
	/** A pointer event of `type` at `x` on `el`. */
	function pointer(el: EventTarget, type: string, x: number): void {
		el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: 10, button: 0, pointerId: 1 }));
	}

	it('follows the pointer while an edge is dragged and writes one width at the drop', async () => {
		// Mutation caught: a width written on every move, the column not following the pointer, a twitch under 2 px
		// written, or a cancelled drag written.
		const t = mountTable({ rows: many(3) });
		await tick();
		const writes: number[] = [];
		t.base.doc.on('update', () => writes.push(1));
		const header = t.box.querySelectorAll<HTMLElement>('[role="columnheader"]')[1];
		const edge = header.querySelector('.rz') as HTMLElement;
		const x = header.getBoundingClientRect().right;
		pointer(edge, 'pointerdown', x);
		pointer(window, 'pointermove', x + 30);
		pointer(window, 'pointermove', x + 50);
		await tick();
		expect(header.getBoundingClientRect().width).toBe(220);
		expect(rowCell(t.box, 'r1', t.base.ids.cost)?.getBoundingClientRect().width).toBe(220);
		expect(writes).toHaveLength(0);
		pointer(window, 'pointerup', x + 50);
		await tick();
		expect(writes).toHaveLength(1);
		expect(t.view().columns.find((c) => c.prop === t.base.ids.cost)?.width).toBe(220);

		const x2 = header.getBoundingClientRect().right;
		pointer(edge, 'pointerdown', x2);
		pointer(window, 'pointermove', x2 + 1);
		pointer(window, 'pointerup', x2 + 1);
		pointer(edge, 'pointerdown', x2);
		pointer(window, 'pointermove', x2 + 80);
		pointer(window, 'pointercancel', x2 + 80);
		await tick();
		expect(writes).toHaveLength(1);
		expect(header.getBoundingClientRect().width).toBe(220);
	});

	it('fits a column to what is drawn in it on a double click, and offers no edge on a locked database', async () => {
		// Mutation caught: the fit measuring the header alone, or a locked database's widths changed.
		const t = mountTable({ rows: [makeRow('r1', 'A title long enough to need more than the default width of a column')] });
		await tick();
		const header = t.box.querySelectorAll<HTMLElement>('[role="columnheader"]')[0];
		const edge = header.querySelector('.rz') as HTMLElement;
		edge.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
		await tick();
		const width = t.view().columns.find((c) => c.prop === 'title')?.width ?? 0;
		expect(width).toBeGreaterThan(300);
		expect(width).toBeLessThanOrEqual(1200);
		await dropTables();

		const locked = mountTable({ rows: many(2), locked: true });
		await tick();
		expect(locked.box.querySelector('.rz')).toBeNull();
		expect(locked.box.querySelector('.th.add')).toBeNull();
	});
});

describe('what a change redraws', () => {
	it('redraws the changed row alone', async () => {
		// Mutation caught: a line made anew for every row on each change (every drawn row redrawn).
		const t = mountTable({ rows: many(40) });
		await frames(2);
		const body = t.box.querySelector('[role="rowgroup"]') as HTMLElement;
		const touched: Node[] = [];
		const watch = new MutationObserver((records) => touched.push(...records.map((r) => r.target)));
		watch.observe(body, { subtree: true, childList: true, characterData: true, attributes: true });
		t.setRows(t.rows().map((r) => (r.id === 'r5' ? { ...r, title: 'Changed' } : r)));
		await frames(2);
		watch.disconnect();
		const r5 = t.box.querySelector('[data-row="r5"]') as HTMLElement;
		expect(touched.length).toBeGreaterThan(0);
		expect(touched.every((n) => r5.contains(n))).toBe(true);
		expect(cell(t.box, 'r:r5', 0)?.textContent).toContain('Changed');
	});
});
