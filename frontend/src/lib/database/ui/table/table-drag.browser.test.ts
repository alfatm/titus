/**
 * The Chromium project: rows dragged by their handle and moved by the keys, columns dragged by their header and moved by
 * the keys. The owner is played by `table-harness.ts`; pointer drags are dispatched as the browser sends them. Each test
 * names in a comment the mutation it catches.
 */
import { userEvent } from 'vitest/browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { tick } from 'svelte';

import '../../../../app.css';
import { dragTo, dropTables, frames, makeRow, mountTable, plainClick, pointer } from './table-harness';

vi.mock('#lib/ui/toast.svelte', () => ({ toast: vi.fn() }));

afterEach(dropTables);

const three = () => [makeRow('r1', 'One'), makeRow('r2', 'Two'), makeRow('r3', 'Three')];

function line(box: HTMLElement, key: string): HTMLElement {
	return box.querySelector(`[data-key="${CSS.escape(key)}"]`) as HTMLElement;
}

function handle(box: HTMLElement, row: string, group?: string): HTMLElement {
	return line(box, group === undefined ? `r:${row}` : `g:${group}:r:${row}`).querySelector('.rh') as HTMLElement;
}

/** A point over line `key`: near its top, or near its bottom. */
function at(box: HTMLElement, key: string, edge: 'top' | 'bottom'): [number, number] {
	const b = line(box, key).getBoundingClientRect();
	return [b.left + 120, edge === 'top' ? b.top + 3 : b.bottom - 3];
}

const dropLine = (): HTMLElement | null => document.querySelector('[data-drop-line]');
const order = (box: HTMLElement): string[] => Array.from(box.querySelectorAll<HTMLElement>('[data-row]')).map((r) => r.dataset.row ?? '');

describe('a row dragged by its handle', () => {
	it('lands behind the row it is let go under, the line showing where', async () => {
		// Mutation caught: the place taken from the row above the pointer's line instead of the one it lands behind, no line
		// drawn, or the ghost not naming the row.
		const t = mountTable({ rows: three() });
		await tick();
		const up = dragTo(handle(t.box, 'r1'), ...at(t.box, 'r:r3', 'bottom'));
		expect(document.querySelector('[data-drag-ghost]')?.textContent).toBe('One');
		expect(dropLine()?.hidden).toBe(false);
		await up();
		expect(t.seen.places).toEqual([['r1', 'r3']]);
		expect(order(t.box)).toEqual(['r2', 'r3', 'r1']);
		expect(dropLine()).toBeNull();
	});

	it('goes first when let go above the first row, and nowhere when let go where it stood', async () => {
		// Mutation caught: a drop before the first row placed after it, or a drop on its own place handed to the owner.
		const t = mountTable({ rows: three() });
		await tick();
		await dragTo(handle(t.box, 'r2'), ...at(t.box, 'r:r1', 'bottom'))();
		await dragTo(handle(t.box, 'r2'), ...at(t.box, 'r:r3', 'top'))();
		expect(t.seen.places).toEqual([]);
		await dragTo(handle(t.box, 'r3'), ...at(t.box, 'r:r1', 'top'))();
		expect(t.seen.places).toEqual([['r3', null]]);
	});

	it('drops nothing after Escape', async () => {
		// Mutation caught: Escape not ending the drag, or the drop still made when the pointer is let go after it.
		const t = mountTable({ rows: three() });
		await tick();
		const up = dragTo(handle(t.box, 'r1'), ...at(t.box, 'r:r3', 'bottom'));
		window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
		expect(document.querySelector('[data-drag-ghost]')).toBeNull();
		await up();
		expect(t.seen.places).toEqual([]);
		expect(t.seen.menus).toEqual([]);
	});

	it('opens the row’s menu on a press without a drag, and not after a drag', async () => {
		// Mutation caught: the handle's press dragging nothing and opening nothing, or a drag let go on it opening the menu.
		const t = mountTable({ rows: three() });
		await tick();
		const h = handle(t.box, 'r2');
		const b = h.getBoundingClientRect();
		pointer('pointerdown', b.left + 5, b.top + 5, h);
		pointer('pointerup', b.left + 6, b.top + 6);
		expect(t.seen.menus).toEqual(['r2']);
		await dragTo(handle(t.box, 'r1'), ...at(t.box, 'r:r3', 'bottom'))();
		expect(t.seen.menus).toEqual(['r2']);
	});

	it('where a sort stands and nothing is grouped, does not drag: a press opens the menu', async () => {
		// Mutation caught: a sorted table placing the row, or its handle no longer opening the menu.
		const t = mountTable({ rows: three(), sorted: true });
		await tick();
		await dragTo(handle(t.box, 'r1'), ...at(t.box, 'r:r3', 'bottom'))();
		expect(t.seen.places).toEqual([]);
		expect(document.querySelector('[data-drag-ghost]')).toBeNull();
		await userEvent.click(handle(t.box, 'r2'));
		expect(t.seen.menus).toEqual(['r2']);
	});
});

describe('a row dragged in a grouped table', () => {
	/** r1 and r2 are bugs; r3 has no kind: its group `''` stands first. */
	function grouped(sorted = false) {
		const t = mountTable({ rows: [], group: 'kind', sorted });
		const bug = t.base.ids.bug;
		t.setRows([makeRow('r1', 'One', { [t.base.ids.kind]: { options: [bug] } }), makeRow('r2', 'Two', { [t.base.ids.kind]: { options: [bug] } }), makeRow('r3', 'Three')]);
		return { t, bug, kind: t.base.ids.kind };
	}

	it('takes the value of the group it lands in, and its place there', async () => {
		// Mutation caught: no value written, the old one kept, the place not handed on, or the heading not marked.
		const { t, bug, kind } = grouped();
		await tick();
		const up = dragTo(handle(t.box, 'r3', ''), ...at(t.box, `g:${bug}:r:r1`, 'bottom'));
		expect(line(t.box, `h:${bug}`).hasAttribute('data-drop-on')).toBe(true);
		await up();
		expect(t.seen.sets.map((s) => s.map((c) => [c.row, c.field.id, c.value]))).toEqual([[['r3', kind, { options: [bug] }]]]);
		expect(t.seen.places).toEqual([['r3', 'r1']]);
		expect(line(t.box, `h:${bug}`).hasAttribute('data-drop-on')).toBe(false);
	});

	it('dropped on a folded group’s heading, takes the group alone', async () => {
		// Mutation caught: a folded heading taking no drop, or a place made up for a row dropped on it.
		const { t, bug, kind } = grouped();
		t.folded.add(bug);
		await tick();
		await dragTo(handle(t.box, 'r3', ''), ...at(t.box, `h:${bug}`, 'bottom'))();
		expect(t.seen.sets.map((s) => s.map((c) => [c.row, c.field.id, c.value]))).toEqual([[['r3', kind, { options: [bug] }]]]);
		expect(t.seen.places).toEqual([]);
	});

	it('where a sort stands, changes the group alone and draws no line', async () => {
		// Mutation caught: a sorted table placing the row or drawing a line, or no longer changing its group.
		const { t, bug } = grouped(true);
		await tick();
		const up = dragTo(handle(t.box, 'r3', ''), ...at(t.box, `g:${bug}:r:r1`, 'bottom'));
		expect(dropLine()?.hidden).toBe(true);
		await up();
		expect(t.seen.sets).toHaveLength(1);
		expect(t.seen.places).toEqual([]);
	});

	it('scrolls past the edge and lands on a row drawn only then', async () => {
		// Mutation caught: no scroll near the scroller's edge, or a row drawn during the drag not found as a target.
		const rows = Array.from({ length: 400 }, (_, i) => makeRow(`r${i}`, `Row ${i}`));
		const t = mountTable({ rows, height: 300 });
		await frames(2);
		expect(line(t.box, 'r:r80')).toBeNull();
		const box = t.box.getBoundingClientRect();
		const up = dragTo(handle(t.box, 'r0'), box.left + 200, box.bottom - 4);
		for (let i = 0; i < 400 && t.box.scrollTop < 2_000; i++) await frames(1);
		pointer('pointermove', box.left + 200, box.bottom - 4);
		await up();
		expect(t.box.scrollTop).toBeGreaterThan(0);
		expect(t.seen.places.at(-1)?.[0]).toBe('r0');
		expect(t.seen.places.at(-1)?.[1]).toMatch(/^r\d+$/);
		expect(Number(t.seen.places.at(-1)?.[1]?.slice(1))).toBeGreaterThan(50);
	});
});

describe('a row moved by the keys', () => {
	it('goes down and up by Alt+Shift+arrows, the focus with it, said in the live region', async () => {
		// Mutation caught: the keys moving nothing, the focus left on the row now standing there, or nothing said.
		const t = mountTable({ rows: three() });
		await tick();
		t.app.focusCell('r1', t.base.ids.notes);
		await userEvent.keyboard('{Alt>}{Shift>}{ArrowDown}{/Shift}{/Alt}');
		await frames(2);
		expect(t.seen.places).toEqual([['r1', 'r2']]);
		expect(order(t.box)).toEqual(['r2', 'r1', 'r3']);
		expect((document.activeElement as HTMLElement).closest('[data-row]')?.getAttribute('data-row')).toBe('r1');
		expect((document.activeElement as HTMLElement).dataset.prop).toBe(t.base.ids.notes);
		await expect.poll(() => t.box.querySelector('[data-table-said]')?.textContent).toBe('2 of 3');
		await userEvent.keyboard('{Alt>}{Shift>}{ArrowUp}{/Shift}{/Alt}');
		await frames(2);
		expect(t.seen.places.at(-1)).toEqual(['r1', null]);
	});

	it('crosses into the next group past its group’s edge, taking its value', async () => {
		// Mutation caught: a row at its group's edge going nowhere, or crossing without the group's value.
		const t = mountTable({ rows: [], group: 'kind' });
		const bug = t.base.ids.bug;
		t.setRows([makeRow('r1', 'One'), makeRow('r2', 'Two', { [t.base.ids.kind]: { options: [bug] } })]);
		await tick();
		t.app.focusCell('r1', 'title');
		await userEvent.keyboard('{Alt>}{Shift>}{ArrowDown}{/Shift}{/Alt}');
		await frames(2);
		expect(t.seen.sets.map((s) => s.map((c) => c.value))).toEqual([[{ options: [bug] }]]);
		expect(t.seen.places).toEqual([['r1', null]]);
		expect((document.activeElement as HTMLElement).closest('[data-key]')?.getAttribute('data-key')).toBe(`g:${bug}:r:r1`);
	});
});

describe('a column', () => {
	const header = (box: HTMLElement, prop: string): HTMLElement => box.querySelector(`[role="columnheader"][data-prop="${CSS.escape(prop)}"]`) as HTMLElement;
	const props = (box: HTMLElement): string[] => Array.from(box.querySelectorAll<HTMLElement>('[role="columnheader"][data-prop]')).map((h) => h.dataset.prop ?? '');

	it('dragged by its header lands between the columns the line stands between', async () => {
		// Mutation caught: the drop landing before the column it passed, no line drawn from the header down, or the
		// property's menu opened after the drag.
		const t = mountTable({ rows: three() });
		await tick();
		const { cost, done, kind } = t.base.ids;
		const to = header(t.box, kind).getBoundingClientRect();
		const up = dragTo(header(t.box, cost), to.left + to.width * 0.75, to.top + 10);
		const l = dropLine();
		expect(l?.hidden).toBe(false);
		expect(Number.parseFloat(l?.style.height ?? '0')).toBeGreaterThan(to.height);
		await up();
		expect(props(t.box).slice(0, 4)).toEqual(['title', done, kind, cost]);
		await frames(1);
		expect(document.querySelector('[data-property-menu]')).toBeNull();
	});

	it('still opens the property’s menu on a press, the title moving as any other column', async () => {
		// Mutation caught: the header's press lost to the drag, or the title refused a move.
		const t = mountTable({ rows: three() });
		await tick();
		const cost = header(t.box, t.base.ids.cost).getBoundingClientRect();
		await dragTo(header(t.box, 'title'), cost.right - 5, cost.top + 10)();
		expect(props(t.box).slice(0, 2)).toEqual([t.base.ids.cost, 'title']);
		await userEvent.click(header(t.box, t.base.ids.done));
		await expect.poll(() => document.querySelector('[data-property-menu]')).not.toBeNull();
	});

	it('opens the property’s menu by a screen reader’s click, which no pointer made', async () => {
		// Mutation caught: the menu opened by the pointer's press alone.
		const t = mountTable({ rows: three() });
		await tick();
		plainClick(header(t.box, t.base.ids.done));
		await expect.poll(() => document.querySelector('[data-property-menu]')).not.toBeNull();
	});

	it('moves by Alt+Shift+arrows on its header, the focus with it, said', async () => {
		// Mutation caught: the keys moving nothing, the focus left on the column now standing there, or nothing said.
		const t = mountTable({ rows: three() });
		await tick();
		const { cost, done } = t.base.ids;
		header(t.box, cost).focus();
		await userEvent.keyboard('{Alt>}{Shift>}{ArrowRight}{/Shift}{/Alt}');
		await frames(2);
		expect(props(t.box).slice(0, 3)).toEqual(['title', done, cost]);
		expect(document.activeElement).toBe(header(t.box, cost));
		await expect.poll(() => t.box.querySelector('[data-table-said]')?.textContent).toBe('Cost: column 3 of 6');
	});

	it('does not move on a locked database, its press still a menu', async () => {
		// Mutation caught: a column moved where `edit` is null, or the locked header's press opening nothing.
		const t = mountTable({ rows: three(), locked: true });
		await tick();
		const { cost, done } = t.base.ids;
		const to = header(t.box, done).getBoundingClientRect();
		await dragTo(header(t.box, cost), to.right - 5, to.top + 10)();
		header(t.box, cost).focus();
		await userEvent.keyboard('{Alt>}{Shift>}{ArrowRight}{/Shift}{/Alt}');
		expect(props(t.box).slice(0, 3)).toEqual(['title', cost, done]);
		await userEvent.click(header(t.box, cost));
		await expect.poll(() => document.querySelector('[data-property-menu]')).not.toBeNull();
	});
});
