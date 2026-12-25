/**
 * The Chromium project: the table of a database as a member uses it from the keyboard and the mouse. The owner is
 * played by `table-harness.ts`: it stores what `onset` hands it into its rows and records every callback. Each test
 * names in a comment the mutation it catches.
 */
import { userEvent } from 'vitest/browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { tick } from 'svelte';

import '../../../../app.css';
import { menuState } from '#lib/ui/menu-state.svelte';
import { cell, cellInput, clip, dropTables, frames, makeRow, mountTable, rowCell } from './table-harness';

const toastStub = vi.hoisted(() => vi.fn());
vi.mock('#lib/ui/toast.svelte', () => ({ toast: toastStub }));

afterEach(async () => {
	await dropTables();
	toastStub.mockReset();
});

const three = () => [makeRow('r1', 'One'), makeRow('r2', 'Two'), makeRow('r3', 'Three')];

describe('editing from the keyboard', () => {
	it('types over a cell, Enter writing it and going down', async () => {
		// Mutation caught: the first key's default prevented (its letter lost), the edit begun a tick late, or Enter
		// staying in the cell.
		const t = mountTable({ rows: three() });
		await tick();
		expect(t.app.focusCell('r1', 'title')).toBe(true);
		await userEvent.keyboard('Hello{Enter}');
		expect(t.seen.sets).toHaveLength(1);
		expect(t.seen.sets[0][0]).toMatchObject({ row: 'r1', value: { text: 'Hello' } });
		await expect.poll(() => document.activeElement).toBe(cell(t.box, 'r:r2', 0));
		expect(t.rows()[0].title).toBe('Hello');
	});

	it('walks the cells by Tab and Shift+Tab, writing what was typed, and leaves the grid at its end', async () => {
		// Mutation caught: Tab after an edit staying put, Shift+Tab going on, or Tab kept in the grid at its last cell.
		const t = mountTable({ rows: three() });
		await tick();
		t.app.focusCell('r1', t.base.ids.cost);
		await userEvent.keyboard('5{Tab}');
		expect(t.seen.sets[0][0]).toMatchObject({ row: 'r1', value: { number: 5 } });
		await expect.poll(() => document.activeElement).toBe(cell(t.box, 'r:r1', 2));
		await userEvent.keyboard('{Shift>}{Tab}{/Shift}');
		expect(document.activeElement).toBe(cell(t.box, 'r:r1', 1));
		await userEvent.keyboard('{Control>}{End}{/Control}');
		const last = document.activeElement as HTMLElement;
		expect(last.dataset.line).toBe('foot');
		await userEvent.keyboard('{Tab}');
		expect(document.activeElement).toBe(t.after);
	});

	it('leaves a cell as it is on Escape, the focus back on it', async () => {
		// Mutation caught: Escape writing what was typed, or the focus lost to the page after the editor closed.
		const t = mountTable({ rows: three() });
		await tick();
		t.app.focusCell('r2', t.base.ids.notes);
		await userEvent.keyboard('draft');
		expect(cellInput()?.value).toBe('draft');
		await userEvent.keyboard('{Escape}');
		expect(t.seen.sets).toHaveLength(0);
		await expect.poll(() => document.activeElement).toBe(rowCell(t.box, 'r2', t.base.ids.notes));
		expect(cellInput()).toBeNull();
	});

	it('begins an edit on a character typed with AltGr, not on one with Alt', async () => {
		// Mutation caught: AltGr read as Ctrl+Alt (its characters do nothing on Windows), or Alt's shortcuts beginning an edit.
		const t = mountTable({ rows: three() });
		await tick();
		t.app.focusCell('r1', t.base.ids.notes);
		const notes = rowCell(t.box, 'r1', t.base.ids.notes) as HTMLElement;
		const press = (init: KeyboardEventInit) => notes.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
		press({ key: 'a', altKey: true });
		expect(cellInput()).toBeNull();
		press({ key: 'ą', altKey: true, ctrlKey: true, modifierAltGraph: true });
		expect(cellInput()).not.toBeNull();
	});

	it('leaves the member where they edit when a row made before shows only then', async () => {
		// Mutation caught: the row awaited still taking the focus after an edit begun elsewhere.
		const t = mountTable({ rows: three(), late: true });
		await tick();
		(cell(t.box, 'add', 0)?.querySelector('button') as HTMLElement).click();
		expect(t.seen.adds).toHaveLength(1);
		t.app.focusCell('r1', t.base.ids.notes);
		await userEvent.keyboard('mine');
		t.setRows([...t.rows(), makeRow('new1')]);
		await frames();
		expect(cellInput()?.value).toBe('mine');
	});

	it('begins an edit on a composition\'s first key and lets the composition go on in the editor', async () => {
		// Mutation caught: the composition's key prevented or read as a move, or the editor opened after the key (the
		// composition begun on the cell lost).
		const t = mountTable({ rows: three() });
		await tick();
		const notes = rowCell(t.box, 'r1', t.base.ids.notes) as HTMLElement;
		t.app.focusCell('r1', t.base.ids.notes);
		const key = new KeyboardEvent('keydown', { key: 'Process', keyCode: 229, isComposing: true, bubbles: true, cancelable: true });
		notes.dispatchEvent(key);
		expect(key.defaultPrevented).toBe(false);
		const input = cellInput() as HTMLInputElement;
		expect(document.activeElement).toBe(input);
		input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
		input.value = '한';
		input.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true, data: '한' }));
		input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '한' }));
		expect(t.seen.sets).toHaveLength(0);
		await userEvent.keyboard('{Enter}');
		expect(t.seen.sets[0][0]).toMatchObject({ row: 'r1', value: { text: '한' } });
	});

	it('clears by Delete, opens the row by Ctrl+Enter, and takes the arrows, Home and End', async () => {
		// Mutation caught: Delete writing a cell that holds nothing, Ctrl+Enter beginning an edit, or End stopping short.
		const t = mountTable({ rows: [makeRow('r1', 'One', { n: { text: 'x' } }), makeRow('r2', 'Two')] });
		await tick();
		t.app.focusCell('r1', t.base.ids.cost);
		await userEvent.keyboard('{Delete}');
		expect(t.seen.sets).toHaveLength(0);
		await userEvent.keyboard('{Control>}{Enter}{/Control}');
		expect(t.seen.opened).toEqual(['r1']);
		expect(cellInput()).toBeNull();
		await userEvent.keyboard('{End}');
		expect(document.activeElement).toBe(cell(t.box, 'r:r1', 5));
		await userEvent.keyboard('{Home}{ArrowDown}');
		expect(document.activeElement).toBe(cell(t.box, 'r:r2', 0));
		await userEvent.keyboard('{ArrowUp}{ArrowUp}');
		expect((document.activeElement as HTMLElement).getAttribute('role')).toBe('columnheader');
		await userEvent.keyboard('{ArrowDown}{Delete}');
		expect(t.seen.sets[0][0]).toMatchObject({ row: 'r1', value: null });
		expect(t.rows()[0].title).toBe('');
	});
});

describe('ticking, copying and pasting', () => {
	it('ticks a checkbox by Space and by a press, and unticks it again', async () => {
		// Mutation caught: Space typed into an editor, a press opening nothing, or a second Space ticking again.
		const t = mountTable({ rows: three() });
		await tick();
		t.app.focusCell('r1', t.base.ids.done);
		await userEvent.keyboard(' ');
		expect(t.seen.sets[0][0]).toMatchObject({ row: 'r1', value: { check: true } });
		await userEvent.keyboard(' ');
		expect(t.seen.sets[1][0]).toMatchObject({ row: 'r1', value: null });
		await userEvent.click(rowCell(t.box, 'r2', t.base.ids.done) as HTMLElement);
		expect(t.seen.sets[2][0]).toMatchObject({ row: 'r2', value: { check: true } });
		expect(cellInput()).toBeNull();
	});

	it('copies a cell\'s shown text and pastes what can be read, saying what cannot', async () => {
		// Mutation caught: a pasted number read as text, an unreadable paste written, a multi-line text cut at its first
		// line, or an option named in the paste chosen before it is made.
		const t = mountTable({ rows: [makeRow('r1', 'One', {}), makeRow('r2', 'Two')] });
		await tick();
		t.app.focusCell('r1', t.base.ids.cost);
		const cost = document.activeElement as HTMLElement;
		expect(clip('paste', cost, '1,250.5').event.defaultPrevented).toBe(true);
		expect(t.seen.sets[0][0]).toMatchObject({ row: 'r1', value: { number: 1250.5 } });
		await tick();
		const copied = clip('copy', document.activeElement as HTMLElement);
		expect(copied.data.getData('text/plain')).toBe('1250.5');

		clip('paste', document.activeElement as HTMLElement, 'twelve');
		expect(t.seen.sets).toHaveLength(1);
		expect(toastStub).toHaveBeenCalledTimes(1);

		t.app.focusCell('r1', t.base.ids.notes);
		clip('paste', document.activeElement as HTMLElement, 'first line\nsecond line');
		expect(t.seen.sets[1][0]).toMatchObject({ value: { text: 'first line\nsecond line' } });

		t.app.focusCell('r2', t.base.ids.kind);
		clip('paste', document.activeElement as HTMLElement, 'Feature');
		const kind = t.db().properties.find((p) => p.id === t.base.ids.kind);
		const feature = kind?.options.find((o) => o.name === 'Feature');
		expect(feature).toBeDefined();
		expect(t.seen.sets[2][0]).toMatchObject({ row: 'r2', value: { options: [feature?.id] } });
	});

	it('pastes no new option into a locked database, and nothing in the trash', async () => {
		// Mutation caught: a locked database making an option, or a paste written in the trash.
		const locked = mountTable({ rows: three(), locked: true });
		await tick();
		locked.app.focusCell('r1', locked.base.ids.kind);
		clip('paste', document.activeElement as HTMLElement, 'Feature');
		expect(locked.seen.sets).toHaveLength(0);
		expect(toastStub).toHaveBeenCalledTimes(1);
		clip('paste', document.activeElement as HTMLElement, 'Bug');
		expect(locked.seen.sets[0][0]).toMatchObject({ value: { options: [locked.base.ids.bug] } });
		await dropTables();

		const trash = mountTable({ rows: three(), readonly: true });
		await tick();
		trash.app.focusCell('r1', trash.base.ids.notes);
		clip('paste', document.activeElement as HTMLElement, 'words');
		await userEvent.keyboard('x{Delete}{Enter}');
		expect(trash.seen.sets).toHaveLength(0);
		expect(cellInput()).toBeNull();
	});
});

describe('a cell not stored', () => {
	it('wears a mark tied to the cell, with *Try again* and *Give up*, and none while on its way', async () => {
		// Mutation caught: the fault told by colour alone (no mark, no words for a screen reader), a cell on its way
		// marked, or *Try again* and *Give up* calling the wrong one.
		const t = mountTable({ rows: three() });
		const notes = t.base.ids.notes;
		t.state.set(
			'unstored',
			new Map<string, Map<string, { fault: string | null }>>([
				['r1', new Map([[notes, { fault: 'The row is locked' }]])],
				['r2', new Map([[notes, { fault: null }]])]
			])
		);
		await tick();
		const failed = rowCell(t.box, 'r1', notes) as HTMLElement;
		const words = document.getElementById(failed.getAttribute('aria-describedby') ?? '');
		expect(words?.textContent).toContain('The row is locked');
		expect(rowCell(t.box, 'r2', notes)?.hasAttribute('aria-describedby')).toBe(false);
		expect(rowCell(t.box, 'r2', notes)?.querySelector('[data-fault]')).toBeNull();

		await userEvent.click(failed.querySelector('[data-fault]') as HTMLElement);
		const pop = (): HTMLElement | null => document.querySelector('[data-fault-pop]');
		await expect.poll(() => pop()).not.toBeNull();
		await userEvent.click([...(pop()?.querySelectorAll('button') ?? [])].find((b) => b.textContent === 'Try again') as HTMLElement);
		expect(t.seen.retries).toEqual([['r1', notes]]);
		await expect.poll(() => pop()).toBeNull();

		await userEvent.click(failed.querySelector('[data-fault]') as HTMLElement);
		await expect.poll(() => pop()).not.toBeNull();
		await userEvent.click([...(pop()?.querySelectorAll('button') ?? [])].find((b) => b.textContent === 'Give up') as HTMLElement);
		expect(t.seen.giveups).toEqual([['r1', notes]]);

		// The row's menu by the keyboard offers them too, before the owner's own.
		t.app.focusCell('r1', notes);
		await userEvent.keyboard('{Shift>}{F10}{/Shift}');
		expect(menuState.entries.map((e) => ('label' in e ? e.label : ''))).toEqual(['Try again', 'Give up', 'Open r1']);
	});
});

describe('the rows the owner holds', () => {
	it('keeps the focused cell while the rows around it are filtered away, and lets the row go when the focus leaves', async () => {
		// Mutation caught: the focus's row not told to the owner, the focused cell redrawn (the focus lost) when rows go,
		// or the row still held after the focus left the table.
		const t = mountTable({ rows: [makeRow('r1'), makeRow('r2'), makeRow('r3'), makeRow('r4')] });
		await tick();
		t.app.focusCell('r3', t.base.ids.notes);
		const focused = document.activeElement;
		await tick();
		expect(t.seen.holds.at(-1)).toBe('r3');
		t.setRows([t.rows()[2]]);
		await tick();
		expect(document.activeElement).toBe(focused);
		expect(t.box.querySelectorAll('[role="row"][data-row]')).toHaveLength(1);
		t.after.focus();
		await tick();
		expect(t.seen.holds.at(-1)).toBeNull();
	});
});

describe('groups', () => {
	it('heads each group, folds it from its button and from the keyboard, and adds a row under it', async () => {
		// Mutation caught: a folded group's rows still drawn, `aria-expanded` not following the fold, or *New* under a
		// group made without its group.
		const t = mountTable({ rows: [makeRow('r1', 'One', {}), makeRow('r2', 'Two', {})], group: 'kind' });
		t.setRows([makeRow('r1', 'One', { [t.base.ids.kind]: { options: [t.base.ids.bug] } }), makeRow('r2', 'Two')]);
		await tick();
		const head = cell(t.box, `h:${t.base.ids.bug}`, 0) as HTMLElement;
		const fold = head.querySelector('button') as HTMLButtonElement;
		expect(fold.getAttribute('aria-expanded')).toBe('true');
		expect(head.textContent).toContain('Bug');
		expect(t.box.querySelector(`[data-line="g:${t.base.ids.bug}:r:r1"]`)).not.toBeNull();
		await userEvent.click(fold);
		await tick();
		expect(t.folded.has(t.base.ids.bug)).toBe(true);
		expect(t.box.querySelector(`[data-line="g:${t.base.ids.bug}:r:r1"]`)).toBeNull();
		expect(fold.getAttribute('aria-expanded')).toBe('false');
		head.focus();
		await userEvent.keyboard('{Enter}');
		expect(t.folded.has(t.base.ids.bug)).toBe(false);

		const add = cell(t.box, `a:${t.base.ids.bug}`, 0)?.querySelector('button') as HTMLButtonElement;
		expect(add.getAttribute('aria-label')).toBe('New in Bug');
		await userEvent.click(add);
		expect(t.seen.adds[0]?.key).toBe(t.base.ids.bug);
		await expect.poll(() => cellInput()).not.toBeNull();
		await userEvent.keyboard('Fresh{Enter}');
		expect(t.seen.sets.at(-1)?.[0]).toMatchObject({ row: 'new1', value: { text: 'Fresh' } });
	});

	it('draws a row standing in two groups in both, the focus in one', async () => {
		// Mutation caught: a row in two groups drawn once, or both its lines taking Tab.
		const t = mountTable({ group: 'tags' });
		t.setRows([makeRow('r1', 'Both', { [t.base.ids.tags]: { options: [t.base.ids.a, t.base.ids.b] } })]);
		await tick();
		expect(t.box.querySelectorAll('[role="row"][data-row="r1"]')).toHaveLength(2);
		t.app.focusCell('r1', 'title');
		await tick();
		expect(t.box.querySelectorAll('[data-row="r1"] [tabindex="0"]')).toHaveLength(1);
		expect(t.box.querySelectorAll('[role="grid"] [tabindex="0"]')).toHaveLength(1);
	});
});

describe('the grid for a screen reader', () => {
	it('counts its rows and columns, sorts its headers, and offers one Tab stop', async () => {
		// Mutation caught: the counts of what is drawn only, `aria-sort` missing on the sorted column, more than one cell
		// taking Tab, or the count hidden while no calculation is picked.
		const t = mountTable({ rows: three() });
		t.base.edit.saveFilters(t.view().id, null, [{ prop: t.base.ids.cost, desc: true }]);
		await tick();
		const grid = t.box.querySelector('[role="grid"]') as HTMLElement;
		// the header, three rows, *New*, the calculations
		expect(grid.getAttribute('aria-rowcount')).toBe('6');
		expect(grid.getAttribute('aria-colcount')).toBe('7');
		const headers = [...grid.querySelectorAll('[role="columnheader"]')];
		expect(headers.map((h) => h.textContent?.trim())).toEqual(['Title', 'Cost', 'Done', 'Kind', 'Notes', 'Tags', '']);
		expect(headers[1].getAttribute('aria-sort')).toBe('descending');
		expect(headers[2].getAttribute('aria-sort')).toBe('none');
		expect(grid.querySelectorAll('[tabindex="0"]')).toHaveLength(1);
		expect(grid.querySelector('[data-row="r2"]')?.getAttribute('aria-rowindex')).toBe('3');
		expect(t.box.textContent).toContain('Count 3');
	});

	it('says *No rows yet* apart from *No rows match*, and the count when no calculation shows', async () => {
		// Mutation caught: one note for both, or the count shown beside a calculation.
		const t = mountTable({ rows: [], locked: true });
		await tick();
		expect(t.box.textContent).toContain('No rows yet');
		expect(t.box.textContent).toContain('Count 0');
		t.state.set('total', 4);
		await tick();
		expect(t.box.textContent).toContain('No rows match');
	});
});

describe('menus and the trash', () => {
	it('opens the row\'s menu on its handle and a right click, and a property\'s menu on its header', async () => {
		// Mutation caught: the right click left to the browser, the handle opening nothing, or the header's press lost.
		const t = mountTable({ rows: three() });
		await tick();
		const handle = t.box.querySelector('[data-row="r2"] .rh') as HTMLElement;
		await userEvent.click(handle);
		expect(t.seen.menus).toEqual(['r2']);
		const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 50, clientY: 50 });
		rowCell(t.box, 'r3', t.base.ids.notes)?.dispatchEvent(event);
		expect(event.defaultPrevented).toBe(true);
		expect(t.seen.menus).toEqual(['r2', 'r3']);
		await userEvent.click(t.box.querySelectorAll('[role="columnheader"]')[1] as HTMLElement);
		await expect.poll(() => document.querySelector('[data-property-menu]')).not.toBeNull();
	});

	it('in the trash: no *New*, no `+`, no editor, the title opening the row, the menus still open', async () => {
		// Mutation caught: an editor opened in the trash, *New* or `+` shown there, or the title's press not opening the row.
		const t = mountTable({ rows: three(), readonly: true });
		await tick();
		expect(t.box.textContent).not.toContain('+ New');
		expect(t.box.querySelector('.th.add')).toBeNull();
		expect(t.box.querySelector('.rz')).toBeNull();
		await userEvent.click(rowCell(t.box, 'r1', t.base.ids.notes) as HTMLElement);
		expect(cellInput()).toBeNull();
		await userEvent.click(rowCell(t.box, 'r1', 'title') as HTMLElement);
		expect(t.seen.opened).toEqual(['r1']);
		await userEvent.click(t.box.querySelectorAll('[role="columnheader"]')[1] as HTMLElement);
		await expect.poll(() => document.querySelector('[data-property-menu]')).not.toBeNull();
	});

	it('opens a link in a cell on its own press, not the cell\'s editor', async () => {
		// Mutation caught: a press on a link beginning an edit of its cell.
		const t = mountTable({ rows: [] });
		const site = t.base.edit.addProperty({ type: 'url', name: 'Site' }) as string;
		t.setRows([makeRow('r1', 'One', { [site]: { text: 'https://example.com' } })]);
		await tick();
		const link = rowCell(t.box, 'r1', site)?.querySelector('a') as HTMLAnchorElement;
		const stop = (e: Event): void => e.preventDefault();
		document.addEventListener('click', stop, true);
		try {
			await userEvent.click(link);
		} finally {
			document.removeEventListener('click', stop, true);
		}
		expect(cellInput()).toBeNull();
		expect(link.tabIndex).toBe(-1);
		await frames(1);
	});
});
