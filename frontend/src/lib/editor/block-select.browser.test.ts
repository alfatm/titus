/**
 * The block selection in real Chromium: Escape and Ctrl+A into a selection, Shift+click across rows,
 * the paint of the covered rows, and the keys the selection answers while the sink holds the focus —
 * and the mouse drags of it: the rubber band from the page's own area and from the gutter's `+`, the
 * text drag that becomes a selection of the rows it spans, and the autoscroll that stops with the
 * drag. The caret, the selection and the sink's focus exist only in a browser, which is why this file
 * runs in the `browser` project (`*.browser.test.ts`). Each test names the mutation it would catch.
 */

import { page as screen, userEvent } from 'vitest/browser';
import { describe, expect, it, vi } from 'vitest';
import { mount, tick, unmount } from 'svelte';

import '../../app.css';
import MenuHost from '#lib/ui/MenuHost.svelte';
import { closeMenu } from '#lib/ui/menu-state.svelte';
import { caretState, focusAt, mountEditor, setup, shape, type Editor } from './editor-test-utils';

/** The row of a block. */
function blk(ed: Editor, id: string): HTMLElement {
	const el = ed.container.querySelector<HTMLElement>(`.blk[data-id="${CSS.escape(id)}"]`);
	if (el === null) throw new Error(`no row for ${id}`);
	return el;
}

/** The selection's sink, or null when none stands. */
function sink(): HTMLTextAreaElement | null {
	return document.querySelector<HTMLTextAreaElement>('.sel-sink');
}

/** The rows wearing `data-selected`, in page order. */
function selected(ed: Editor): string[] {
	return [...ed.container.querySelectorAll<HTMLElement>('.blk[data-selected]')].map((el) => el.getAttribute('data-id') ?? '');
}

/** The open slash menu's content, or null while none stands. */
function menuBox(): HTMLElement | null {
	return document.querySelector<HTMLElement>('.menu-slash[data-slot="menu-content"]');
}

/** A Shift+click on an element: the raw press the block-selection gate answers (offidia's mousedown). */
function shiftClick(el: HTMLElement): void {
	el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, shiftKey: true }));
}

/** A toggle click on an element — offidia's `blockToggleClickId` rule for Windows and Linux, Alt+Shift
 * (:295-300); the event comes back so a test can read whether the press was prevented. */
function toggleClick(el: HTMLElement): MouseEvent {
	const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, shiftKey: true, altKey: true });
	el.dispatchEvent(event);
	return event;
}

/** The editor's gutter, and its `⋮⋮` button. */
function gutter(ed: Editor): HTMLElement {
	const el = ed.container.querySelector<HTMLElement>('.gutter');
	if (el === null) throw new Error('no gutter');
	return el;
}
function gripBtn(ed: Editor): HTMLElement {
	const el = gutter(ed).querySelector<HTMLElement>('.grip');
	if (el === null) throw new Error('no ⋮⋮ button');
	return el;
}

/** The pointer moves over the middle of `el`, as the gutter's show rule reads it. */
function moveTo(el: HTMLElement): void {
	const rect = el.getBoundingClientRect();
	document
		.querySelector<HTMLElement>('.page')
		?.dispatchEvent(
			new PointerEvent('pointermove', { clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2, bubbles: true })
		);
}

/** The editor's gutter `+` button. */
function addBtn(ed: Editor): HTMLElement {
	const el = gutter(ed).querySelector<HTMLElement>('.add');
	if (el === null) throw new Error('no + button');
	return el;
}

/** A primary press at (`x`, `y`) on `el`, as the page's mousedown gate reads it; the event comes back
 * so a test can read whether the press was prevented. */
function pressAt(el: HTMLElement, x: number, y: number): MouseEvent {
	const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y });
	el.dispatchEvent(event);
	return event;
}

/** The pointer moves with the button held to (`x`, `y`), as the window's mousemove reads it. */
function dragTo(x: number, y: number): void {
	window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, buttons: 1, clientX: x, clientY: y }));
}

/** The button is released at (`x`, `y`), as the window's mouseup reads it. */
function releaseAt(x: number, y: number): void {
	window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: x, clientY: y }));
}

/** One macrotask, as the swallowed click's removal timer runs on. */
function settle(): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, 0));
}

/** The open block menu's content, or null while none stands (the slash menu's own is `menuBox`). */
function blockMenuBox(): HTMLElement | null {
	return document.querySelector<HTMLElement>('.menu[data-slot="menu-content"]');
}

/** The open menu's row drawn with `label`, or null. */
function rowFor(label: string): HTMLElement | null {
	const box = blockMenuBox();
	if (box === null) return null;
	return (
		[...box.querySelectorAll<HTMLElement>('.item')].find(
			(row) => row.querySelector('.lb')?.firstChild?.textContent?.trim() === label
		) ?? null
	);
}

describe('the block selection', () => {
	let host: ReturnType<typeof mount> | null = null;

	const before = (): void => {
		host = mount(MenuHost, { target: document.body });
	};
	const after = async (): Promise<void> => {
		closeMenu();
		if (host !== null) void unmount(host);
		host = null;
	};

	it('Escape in a paragraph selects it, and Escape again clears', async () => {
		// Mutation caught: the Escape branch dropped (nothing painted, the sink never focused), or the
		// window route treating the sink as a text field (the second Escape never reaches the selection).
		before();
		try {
			let a = '';
			let b = '';
			const ed = setup((model) => {
				[a] = model.insert({}, [{ type: 'p', html: 'one', indent: 0 }]);
				[b] = model.insert({ after: a }, [{ type: 'p', html: 'two', indent: 0 }]);
			});
			const user = userEvent.setup();
			await tick();
			await focusAt(user, ed.txt(a), 0);
			await user.keyboard('{Escape}');
			expect(selected(ed)).toEqual([a]);
			expect(document.activeElement).toBe(sink());
			await user.keyboard('{Escape}');
			expect(selected(ed)).toEqual([]);
			expect(document.activeElement).not.toBe(sink());
		} finally {
			await after();
		}
	});

	it('with the slash menu open, Escape closes the menu and selects nothing', async () => {
		// Mutation caught: the selection answering Escape ahead of the open menu (the menu would stay
		// open over a selection, or close while the block got selected).
		before();
		try {
			let a = '';
			const ed = setup((model) => {
				[a] = model.insert({}, [{ type: 'p', html: 'ab', indent: 0 }]);
			});
			const user = userEvent.setup();
			await tick();
			await focusAt(user, ed.txt(a), 2);
			await user.keyboard('/');
			await expect.poll(() => menuBox() !== null).toBe(true);
			await user.keyboard('{Escape}');
			await expect.poll(() => menuBox() === null).toBe(true);
			expect(selected(ed)).toEqual([]);
		} finally {
			await after();
		}
	});

	it('Shift+click from a caret in block 1 to block 3 selects 1–3; Shift+↓ extends to 4, Shift+↑ back', async () => {
		// Mutation caught: the range read from the wrong end (the click's block instead of the caret's),
		// the press not prevented (the sink would lose the focus), or the Shift+arrow moving the anchor.
		before();
		try {
			const ids: string[] = [];
			const ed = setup((model) => {
				for (const text of ['one', 'two', 'three', 'four']) ids.push(model.insert({}, [{ type: 'p', html: text, indent: 0 }])[0] ?? '');
			});
			const [a, b, c, d] = ids;
			const user = userEvent.setup();
			await tick();
			await focusAt(user, ed.txt(a), 0);
			shiftClick(blk(ed, c));
			await tick();
			expect(selected(ed)).toEqual([a, b, c]);
			expect(document.activeElement).toBe(sink());
			await user.keyboard('{Shift>}{ArrowDown}{/Shift}');
			expect(selected(ed)).toEqual([a, b, c, d]);
			await user.keyboard('{Shift>}{ArrowUp}{/Shift}');
			expect(selected(ed)).toEqual([a, b, c]);
		} finally {
			await after();
		}
	});

	it('a selected parent covers its indented children, and Backspace removes them together', async () => {
		// Mutation caught: `covered()` stopping at the heads (the child unpainted), or the delete taking
		// only the heads (the child left behind).
		before();
		try {
			let head = '';
			let kid = '';
			let afterId = '';
			const ed = setup((model) => {
				[head] = model.insert({}, [{ type: 'p', html: 'head', indent: 0 }]);
				[kid] = model.insert({ after: head }, [{ type: 'p', html: 'kid', indent: 1 }]);
				[afterId] = model.insert({ after: kid }, [{ type: 'p', html: 'after', indent: 0 }]);
			});
			const user = userEvent.setup();
			await tick();
			await focusAt(user, ed.txt(head), 0);
			await user.keyboard('{Escape}');
			expect(selected(ed)).toEqual([head, kid]);
			await user.keyboard('{Backspace}');
			expect(shape(ed.model)).toEqual([['p', 'after', 0]]);
			expect(caretState()).toEqual([afterId, 0]);
		} finally {
			await after();
		}
	});

	it('Backspace removes the selected blocks in one step, and Ctrl+Z brings them back selected', async () => {
		// Mutation caught: the delete split into steps, or the selection dropped from the undo point
		// (Ctrl+Z would restore the blocks without selecting them).
		before();
		try {
			const ids: string[] = [];
			const ed = setup((model) => {
				for (const text of ['one', 'two', 'three']) ids.push(model.insert({}, [{ type: 'p', html: text, indent: 0 }])[0] ?? '');
			});
			const [a] = ids;
			const user = userEvent.setup();
			await tick();
			await focusAt(user, ed.txt(a), 0);
			await user.keyboard('{Escape}');
			await user.keyboard('{Backspace}');
			expect(shape(ed.model)).toEqual([['p', 'two', 0], ['p', 'three', 0]]);
			await user.keyboard('{Control>}z{/Control}');
			await vi.waitFor(() => expect(selected(ed)).toEqual([a]));
			expect(document.activeElement).toBe(sink());
		} finally {
			await after();
		}
	});

	it('deleting every block leaves one empty paragraph with the caret in it', async () => {
		// Mutation caught: the refill dropped (the page left empty, the caret nowhere).
		before();
		try {
			const ids: string[] = [];
			const ed = setup((model) => {
				ids.push(model.insert({}, [{ type: 'p', html: 'one', indent: 0 }])[0] ?? '');
				ids.push(model.insert({}, [{ type: 'p', html: 'two', indent: 0 }])[0] ?? '');
			});
			const user = userEvent.setup();
			await tick();
			await focusAt(user, ed.txt(ids[0]), 0);
			await user.keyboard('{Escape}');
			shiftClick(blk(ed, ids[1]));
			await tick();
			expect(selected(ed)).toEqual(ids);
			await user.keyboard('{Backspace}');
			const fresh = ed.model.blocks();
			expect(fresh.length).toBe(1);
			expect(caretState()).toEqual([fresh[0].id, 0]);
		} finally {
			await after();
		}
	});

	it('Ctrl+A in an empty block selects every row; over unselected text the browser takes it', async () => {
		// Mutation caught: the first press selecting rows over text the browser could take, or the empty
		// block answering nothing.
		before();
		try {
			let a = '';
			let b = '';
			const ed = setup((model) => {
				[a] = model.insert({}, [{ type: 'p', html: 'text', indent: 0 }]);
				[b] = model.insert({ after: a }, [{ type: 'p', html: '', indent: 0 }]);
			});
			const user = userEvent.setup();
			await tick();
			await focusAt(user, ed.txt(a), 0);
			await user.keyboard('{Control>}a{/Control}');
			expect(selected(ed)).toEqual([]);
			const sel = document.getSelection();
			expect(sel?.isCollapsed).toBe(false);
			expect(ed.txt(a).contains(sel?.anchorNode ?? null)).toBe(true);
			await user.keyboard('{Escape}'); // the block is selected now
			await user.keyboard('{Escape}'); // and clears again
			await focusAt(user, ed.txt(b), 0);
			await user.keyboard('{Control>}a{/Control}');
			expect(selected(ed)).toEqual([a, b]);
		} finally {
			await after();
		}
	});

	it('↓ moves a single selection to the next row, and a printable key changes no text', async () => {
		// Mutation caught: the arrow stretching the selection instead of moving it, or the printable key
		// reaching the sink (a space into the page's text).
		before();
		try {
			const ids: string[] = [];
			const ed = setup((model) => {
				for (const text of ['one', 'two', 'three']) ids.push(model.insert({}, [{ type: 'p', html: text, indent: 0 }])[0] ?? '');
			});
			const [a, b] = ids;
			const user = userEvent.setup();
			await tick();
			await focusAt(user, ed.txt(a), 0);
			await user.keyboard('{Escape}');
			await user.keyboard('{ArrowDown}');
			expect(selected(ed)).toEqual([b]);
			const was = shape(ed.model);
			await user.keyboard('x');
			expect(shape(ed.model)).toEqual(was);
		} finally {
			await after();
		}
	});

	it('Enter clears and puts the caret at the end of the focus block', async () => {
		// Mutation caught: the caret left in the sink (the block's end never focused), or the selection
		// left standing.
		before();
		try {
			let a = '';
			let b = '';
			const ed = setup((model) => {
				[a] = model.insert({}, [{ type: 'p', html: 'one', indent: 0 }]);
				[b] = model.insert({ after: a }, [{ type: 'p', html: 'ab', indent: 0 }]);
			});
			const user = userEvent.setup();
			await tick();
			await focusAt(user, ed.txt(b), 2);
			await user.keyboard('{Escape}');
			expect(selected(ed)).toEqual([b]);
			await user.keyboard('{Enter}');
			expect(selected(ed)).toEqual([]);
			expect(caretState()).toEqual([b, 2]);
			expect(document.activeElement).not.toBe(sink());
		} finally {
			await after();
		}
	});

	it('a plain click into a block\'s text clears the selection', async () => {
		// Mutation caught: the sink's blur not clearing (the selection would stand over a caret in text).
		before();
		try {
			let a = '';
			let b = '';
			const ed = setup((model) => {
				[a] = model.insert({}, [{ type: 'p', html: 'one', indent: 0 }]);
				[b] = model.insert({ after: a }, [{ type: 'p', html: 'two', indent: 0 }]);
			});
			const user = userEvent.setup();
			await tick();
			await focusAt(user, ed.txt(a), 0);
			await user.keyboard('{Escape}');
			expect(selected(ed)).toEqual([a]);
			await user.click(ed.txt(b));
			await vi.waitFor(() => expect(selected(ed)).toEqual([]));
		} finally {
			await after();
		}
	});

	it('Tab indents every head of a 2-block selection, Shift+Tab outdents it, and one Ctrl+Z restores both selected', async () => {
		// Mutation caught: the indent taking only the first head, Shift+Tab reading as indent, the step
		// split per block (one Ctrl+Z would take back one block only), or the selection dropped from the
		// undo point (Ctrl+Z would restore the indents without selecting them).
		before();
		try {
			const ids: string[] = [];
			const ed = setup((model) => {
				for (const text of ['one', 'two', 'three']) ids.push(model.insert({}, [{ type: 'p', html: text, indent: 0 }])[0] ?? '');
			});
			const [b, c] = ids.slice(1);
			const user = userEvent.setup();
			await tick();
			await focusAt(user, ed.txt(b), 0);
			shiftClick(blk(ed, c));
			await tick();
			expect(selected(ed)).toEqual([b, c]);
			await user.keyboard('{Tab}');
			expect(shape(ed.model)).toEqual([
				['p', 'one', 0],
				['p', 'two', 1],
				['p', 'three', 1]
			]);
			expect(selected(ed)).toEqual([b, c]);
			await user.keyboard('{Shift>}{Tab}{/Shift}');
			expect(shape(ed.model)).toEqual([
				['p', 'one', 0],
				['p', 'two', 0],
				['p', 'three', 0]
			]);
			expect(selected(ed)).toEqual([b, c]);
			await user.keyboard('{Control>}z{/Control}');
			await vi.waitFor(() =>
				expect(shape(ed.model)).toEqual([
					['p', 'one', 0],
					['p', 'two', 1],
					['p', 'three', 1]
				])
			);
			expect(selected(ed)).toEqual([b, c]);
			expect(document.activeElement).toBe(sink());
		} finally {
			await after();
		}
	});

	it('Ctrl+D duplicates a 2-block selection after itself and selects the copies', async () => {
		// Mutation caught: the copies landing after the whole selection instead of right after each
		// original run, or the selection left on the originals (offidia selects the copies,
		// select-blocks.js:169-172).
		before();
		try {
			const ids: string[] = [];
			const ed = setup((model) => {
				for (const text of ['one', 'two', 'three']) ids.push(model.insert({}, [{ type: 'p', html: text, indent: 0 }])[0] ?? '');
			});
			const [a, b] = ids;
			const user = userEvent.setup();
			await tick();
			await focusAt(user, ed.txt(a), 0);
			shiftClick(blk(ed, b));
			await tick();
			await user.keyboard('{Control>}d{/Control}');
			await tick();
			const order = ed.model.blocks().map((v) => v.id);
			expect(shape(ed.model)).toEqual([
				['p', 'one', 0],
				['p', 'one', 0],
				['p', 'two', 0],
				['p', 'two', 0],
				['p', 'three', 0]
			]);
			expect(order.slice(0, 1)).toEqual([a]);
			expect(order.slice(2, 3)).toEqual([b]);
			expect(order.slice(4)).toEqual([ids[2]]);
			expect(selected(ed)).toEqual([order[1], order[3]]);
			expect(document.activeElement).toBe(sink());
		} finally {
			await after();
		}
	});

	it('Ctrl+Shift+↓ moves a 2-block run below the next block; at the page\'s end nothing moves and no step is recorded', async () => {
		// Mutation caught: the run moving one row per block instead of as one, the run landing before the
		// next block instead of below its whole subtree, or the edge move recording a step.
		before();
		try {
			const ids: string[] = [];
			const ed = setup((model) => {
				for (const text of ['one', 'two', 'three', 'four']) ids.push(model.insert({}, [{ type: 'p', html: text, indent: 0 }])[0] ?? '');
			});
			const [a, b, c, d] = ids;
			const user = userEvent.setup();
			await tick();
			await focusAt(user, ed.txt(a), 0);
			shiftClick(blk(ed, b));
			await tick();
			await user.keyboard('{Control>}{Shift>}{ArrowDown}{/Shift}{/Control}');
			await tick();
			expect(ed.model.blocks().map((v) => v.id)).toEqual([c, a, b, d]);
			expect(selected(ed)).toEqual([a, b]);
			await user.keyboard('{Control>}z{/Control}');
			await vi.waitFor(() => expect(ed.model.blocks().map((v) => v.id)).toEqual([a, b, c, d]));
			await focusAt(user, ed.txt(c), 0);
			shiftClick(blk(ed, d));
			await tick();
			await user.keyboard('{Control>}{Shift>}{ArrowDown}{/Shift}{/Control}');
			await tick();
			expect(ed.model.blocks().map((v) => v.id)).toEqual([a, b, c, d]);
			expect(ed.undo.canUndo()).toBe(false);
		} finally {
			await after();
		}
	});

	it('Ctrl+Shift+↓ on a run in a column moves it below the column’s last block and keeps it in that column', async () => {
		// Mutation caught: the run placed "before the next block" — at a column's end that is the next column's first
		// block, so the run would land in the next column.
		before();
		try {
			const ids: string[] = [];
			const ed = setup((model) => {
				ids.push(
					...model.insert({}, [
						{ type: 'p', html: 'one', indent: 0, col: 'r/a' },
						{ type: 'p', html: 'two', indent: 0, col: 'r/a' },
						{ type: 'p', html: 'three', indent: 0, col: 'r/a' },
						{ type: 'p', html: 'four', indent: 0, col: 'r/b' }
					])
				);
			});
			const [a, b, c, d] = ids;
			const user = userEvent.setup();
			await tick();
			await focusAt(user, ed.txt(a), 0);
			shiftClick(blk(ed, b));
			await tick();
			await user.keyboard('{Control>}{Shift>}{ArrowDown}{/Shift}{/Control}');
			await tick();
			expect(ed.model.blocks().map((v) => v.id)).toEqual([c, a, b, d]);
			const left = ed.model.block(c)?.col;
			expect([ed.model.block(a)?.col, ed.model.block(b)?.col]).toEqual([left, left]);
			expect(ed.model.block(d)?.col).not.toBe(left);
		} finally {
			await after();
		}
	});

	it('Ctrl+Alt+1 turns a 2-block selection into headings 1, and one Ctrl+Z restores both and the selection', async () => {
		// Mutation caught: the turn taking only the first head, the step split per block, the selection
		// dropped from the undo point, or the AltGr check dropped (a typed character would turn a block).
		before();
		try {
			const ids: string[] = [];
			const ed = setup((model) => {
				for (const text of ['one', 'two']) ids.push(model.insert({}, [{ type: 'p', html: text, indent: 0 }])[0] ?? '');
			});
			const [a, b] = ids;
			const user = userEvent.setup();
			await tick();
			await focusAt(user, ed.txt(a), 0);
			shiftClick(blk(ed, b));
			await tick();
			await user.keyboard('{Control>}{Alt>}{Digit1}{/Alt}{/Control}');
			await tick();
			expect(shape(ed.model)).toEqual([
				['h1', 'one', 0],
				['h1', 'two', 0]
			]);
			expect(selected(ed)).toEqual([a, b]);
			await user.keyboard('{Control>}z{/Control}');
			await vi.waitFor(() =>
				expect(shape(ed.model)).toEqual([
					['p', 'one', 0],
					['p', 'two', 0]
				])
			);
			expect(selected(ed)).toEqual([a, b]);
			expect(document.activeElement).toBe(sink());
		} finally {
			await after();
		}
	});

	it('the toggle click adds a block to the selection and a second click on a selected one takes it out', async () => {
		// Mutation caught: the press not prevented (the sink would lose the focus), the toggle only ever
		// adding, or the selection left standing empty instead of cleared.
		before();
		try {
			const ids: string[] = [];
			const ed = setup((model) => {
				for (const text of ['one', 'two', 'three']) ids.push(model.insert({}, [{ type: 'p', html: text, indent: 0 }])[0] ?? '');
			});
			const [a, b] = ids;
			await tick();
			expect(toggleClick(blk(ed, a)).defaultPrevented).toBe(true);
			await tick();
			expect(selected(ed)).toEqual([a]);
			expect(document.activeElement).toBe(sink());
			toggleClick(blk(ed, b));
			await tick();
			expect(selected(ed)).toEqual([a, b]);
			toggleClick(blk(ed, b));
			await tick();
			expect(selected(ed)).toEqual([a]);
			toggleClick(blk(ed, a));
			await tick();
			expect(selected(ed)).toEqual([]);
			expect(document.activeElement).not.toBe(sink());
		} finally {
			await after();
		}
	});

	it('the ⋮⋮ menu on a covered row deletes every selected block in one step', async () => {
		// Mutation caught: the menu acting on the hovered row alone instead of every head of the
		// selection, the delete split into steps, or a `data-picked` mark added over the painted rows.
		before();
		try {
			const ids: string[] = [];
			const ed = setup((model) => {
				for (const text of ['one', 'two', 'three']) ids.push(model.insert({}, [{ type: 'p', html: text, indent: 0 }])[0] ?? '');
			});
			const [a, b, c] = ids;
			const user = userEvent.setup();
			await tick();
			await focusAt(user, ed.txt(a), 0);
			shiftClick(blk(ed, b));
			await tick();
			expect(selected(ed)).toEqual([a, b]);
			moveTo(blk(ed, b));
			await expect.poll(() => !gutter(ed).hasAttribute('hidden')).toBe(true);
			await user.click(gripBtn(ed));
			await expect.poll(() => blockMenuBox() !== null).toBe(true);
			expect(ed.container.querySelector('[data-picked]')).toBeNull();
			const del = rowFor('Delete');
			expect(del).not.toBeNull();
			await user.click(del as HTMLElement);
			await expect.poll(() => ed.model.blocks().map((v) => v.id)).toEqual([c]);
			await user.keyboard('{Control>}z{/Control}');
			await vi.waitFor(() => expect(ed.model.blocks().map((v) => v.id)).toEqual([a, b, c]));
			expect(selected(ed)).toEqual([a, b]);
		} finally {
			await after();
		}
	});

	it('Ctrl+/ with a selection opens the command over its heads; Delete in it removes every selected block', async () => {
		// Mutation caught: the command opening over one block instead of the selection's heads, the
		// restore dropping the selection (Escape would leave it unselected and the sink unfocused), or
		// Delete acting on one block only.
		before();
		try {
			const ids: string[] = [];
			const ed = setup((model) => {
				for (const text of ['one', 'two', 'three']) ids.push(model.insert({}, [{ type: 'p', html: text, indent: 0 }])[0] ?? '');
			});
			const [a, b, c] = ids;
			const user = userEvent.setup();
			await tick();
			await focusAt(user, ed.txt(a), 0);
			shiftClick(blk(ed, b));
			await tick();
			await user.keyboard('{Control>}/{/Control}');
			await expect.poll(() => document.querySelector('.menu-filter') !== null).toBe(true);
			await user.keyboard('{Escape}');
			await expect.poll(() => document.querySelector('.menu-filter') === null).toBe(true);
			expect(selected(ed)).toEqual([a, b]);
			expect(document.activeElement).toBe(sink());
			await user.keyboard('{Control>}/{/Control}');
			await expect.poll(() => document.querySelector('.menu-filter') !== null).toBe(true);
			await user.keyboard('delete');
			await expect
				.poll(() => blockMenuBox()?.querySelector('.item .lb')?.firstChild?.textContent?.trim())
				.toBe('Delete');
			await user.keyboard('{Enter}');
			await expect.poll(() => ed.model.blocks().map((v) => v.id)).toEqual([c]);
		} finally {
			await after();
		}
	});

	it('a press on the empty page area dragged across three rows selects them, and the release keeps them with the sink focused', async () => {
		// Mutation caught: the band starting under the 5px move (a plain click would select), the rows
		// read from the horizontal span instead of the vertical one, the sink not taking the focus on
		// the release, or the release clearing what the band selected.
		before();
		try {
			const ids: string[] = [];
			const ed = setup((model) => {
				for (const text of ['one', 'two', 'three']) ids.push(model.insert({}, [{ type: 'p', html: text, indent: 0 }])[0] ?? '');
			});
			const [a, , c] = ids;
			await tick();
			const page = ed.container.querySelector<HTMLElement>('.page');
			if (page === null) throw new Error('no page');
			const x = page.getBoundingClientRect().left + 10;
			const yPress = blk(ed, c).getBoundingClientRect().bottom + 30; // the page's own empty area
			const yEnd = blk(ed, a).getBoundingClientRect().top + 2;
			expect(pressAt(page, x, yPress).defaultPrevented).toBe(true);
			dragTo(x, yEnd); // across all three rows
			await tick();
			expect(document.querySelector('.rubber')).not.toBeNull();
			expect(selected(ed)).toEqual(ids);
			releaseAt(x, yEnd);
			await tick();
			expect(document.querySelector('.rubber')).toBeNull();
			expect(selected(ed)).toEqual(ids);
			expect(document.activeElement).toBe(sink());
		} finally {
			await after();
		}
	});

	it('a band over part of a row of columns takes the rows it touches in the column it crosses, and the whole row once it covers it', async () => {
		// Mutation caught: the band reading heights alone (`three` taken with `one` from the first column), or a row
		// covered from top to bottom not taken whole (D-049).
		before();
		await screen.viewport(1200, 900);
		try {
			let ids: string[] = [];
			const ed = setup((model) => {
				ids = model.insert({}, [
					{ type: 'p', html: 'one', indent: 0, col: 'r/ka' },
					{ type: 'p', html: 'two', indent: 0, col: 'r/ka' },
					{ type: 'p', html: 'three', indent: 0, col: 'r/kb' },
					{ type: 'p', html: 'end', indent: 0 }
				]);
			});
			await tick();
			const page = ed.container.querySelector<HTMLElement>('.page');
			if (page === null) throw new Error('no page');
			const b = blk(ed, ids[2]).getBoundingClientRect();
			const x = b.right - 4; // beside the second column's text, on the column's own area
			const yPress = blk(ed, ids[3]).getBoundingClientRect().bottom + 30;
			pressAt(page, x, yPress);
			dragTo(x + 20, b.top + b.height / 2); // up into the row, not over its top
			await tick();
			expect(selected(ed)).toEqual([ids[2], ids[3]]);
			dragTo(x + 20, blk(ed, ids[0]).getBoundingClientRect().top - 4); // past the row's top: the row whole
			await tick();
			expect(selected(ed)).toEqual(ids);
			releaseAt(x + 20, blk(ed, ids[0]).getBoundingClientRect().top - 4);
			await tick();
		} finally {
			await after();
		}
	});

	it('a press and release without movement selects nothing and clears a standing selection', async () => {
		// Mutation caught: the band appearing without the move, or the release without a drag not
		// clearing the selection standing at the press (offidia's `had` rule, select-blocks.js:429-433).
		before();
		try {
			const ids: string[] = [];
			const ed = setup((model) => {
				for (const text of ['one', 'two']) ids.push(model.insert({}, [{ type: 'p', html: text, indent: 0 }])[0] ?? '');
			});
			const [a, b] = ids;
			const user = userEvent.setup();
			await tick();
			await focusAt(user, ed.txt(a), 0);
			await user.keyboard('{Escape}');
			expect(selected(ed)).toEqual([a]);
			const page = ed.container.querySelector<HTMLElement>('.page');
			if (page === null) throw new Error('no page');
			const x = page.getBoundingClientRect().left + 10;
			const y = blk(ed, b).getBoundingClientRect().bottom + 30;
			expect(pressAt(page, x, y).defaultPrevented).toBe(true);
			releaseAt(x, y);
			await tick();
			expect(document.querySelector('.rubber')).toBeNull();
			expect(selected(ed)).toEqual([]);
			expect(document.activeElement).not.toBe(sink());
		} finally {
			await after();
		}
	});

	it('Escape during a band drag cancels it: the box goes and the selection clears', async () => {
		// Mutation caught: the Escape listener missing (the box would stand over a selection nobody
		// keeps), the selection left standing, or the `sel-dragging` class left on the body.
		before();
		try {
			const ids: string[] = [];
			const ed = setup((model) => {
				for (const text of ['one', 'two', 'three']) ids.push(model.insert({}, [{ type: 'p', html: text, indent: 0 }])[0] ?? '');
			});
			const [a, , c] = ids;
			await tick();
			const page = ed.container.querySelector<HTMLElement>('.page');
			if (page === null) throw new Error('no page');
			const x = page.getBoundingClientRect().left + 10;
			pressAt(page, x, blk(ed, c).getBoundingClientRect().bottom + 30);
			dragTo(x, blk(ed, a).getBoundingClientRect().top + 2);
			await tick();
			expect(selected(ed)).toEqual(ids);
			window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
			await tick();
			expect(document.querySelector('.rubber')).toBeNull();
			expect(document.body.classList.contains('sel-dragging')).toBe(false);
			expect(selected(ed)).toEqual([]);
		} finally {
			await after();
		}
	});

	it('a text drag from block 1 into block 3 selects rows 1–3; back inside block 1 the block selection clears', async () => {
		// Mutation caught: the drag picking the row the press stood on instead of the one under the
		// pointer, the `sel-dragging` class missing, or the return to the press row leaving the
		// selection standing.
		before();
		try {
			const ids: string[] = [];
			const ed = setup((model) => {
				for (const text of ['one', 'two', 'three']) ids.push(model.insert({}, [{ type: 'p', html: text, indent: 0 }])[0] ?? '');
			});
			const [a, , c] = ids;
			await tick();
			const aBox = blk(ed, a).getBoundingClientRect();
			const cBox = blk(ed, c).getBoundingClientRect();
			pressAt(ed.txt(a), aBox.left + 4, aBox.top + 4);
			dragTo(aBox.left + 4, cBox.top + 4); // into the last row
			await tick();
			expect(selected(ed)).toEqual(ids);
			expect(document.body.classList.contains('sel-dragging')).toBe(true);
			dragTo(aBox.left + 4, aBox.top + 4); // back inside the first row
			await tick();
			expect(selected(ed)).toEqual([]);
			releaseAt(aBox.left + 4, aBox.top + 4);
			await tick();
			expect(document.body.classList.contains('sel-dragging')).toBe(false);
		} finally {
			await after();
		}
	});

	it('a text drag over other rows keeps the focus and the scroll until the release, where the sink takes the focus', async () => {
		// Mutation caught: the text drag's `range` without `keepFocus` (the caret's block would lose the focus to the
		// sink on the first move) or without `scroll: false` (the focus row scrolled into view on every move).
		before();
		const spy = vi.spyOn(Element.prototype, 'scrollIntoView');
		try {
			const ids: string[] = [];
			const ed = setup((model) => {
				for (const text of ['one', 'two', 'three']) ids.push(model.insert({}, [{ type: 'p', html: text, indent: 0 }])[0] ?? '');
			});
			const [a, b, c] = ids;
			const user = userEvent.setup();
			await tick();
			await focusAt(user, ed.txt(a), 1);
			spy.mockClear();
			const aBox = blk(ed, a).getBoundingClientRect();
			pressAt(ed.txt(a), aBox.left + 4, aBox.top + 4);
			dragTo(aBox.left + 4, blk(ed, b).getBoundingClientRect().top + 4);
			dragTo(aBox.left + 4, blk(ed, c).getBoundingClientRect().top + 4);
			await tick();
			expect(selected(ed)).toEqual(ids);
			expect(document.activeElement).toBe(ed.txt(a));
			expect(spy).not.toHaveBeenCalled();
			releaseAt(aBox.left + 4, blk(ed, c).getBoundingClientRect().top + 4);
			await tick();
			expect(selected(ed)).toEqual(ids);
			expect(document.activeElement).toBe(sink());
		} finally {
			spy.mockRestore();
			await after();
		}
	});

	it('after a text drag or a band the gutter stays hidden until the pointer moves, then stands at the row under it', async () => {
		// Mutation caught: the drag's start not hiding the gutter (it would come back on the row the drag began on at
		// the release, before any move), or the hide kept past the next move (no gutter at all).
		before();
		try {
			const ids: string[] = [];
			const ed = setup((model) => {
				for (const text of ['one', 'two', 'three']) ids.push(model.insert({}, [{ type: 'p', html: text, indent: 0 }])[0] ?? '');
			});
			const [a, b, c] = ids;
			await tick();
			const hidden = (): boolean => gutter(ed).hasAttribute('hidden');
			const gutterRow = (): number => gutter(ed).getBoundingClientRect().top;

			// the text drag
			moveTo(ed.txt(a));
			await expect.poll(hidden).toBe(false);
			const aBox = blk(ed, a).getBoundingClientRect();
			const cBox = blk(ed, c).getBoundingClientRect();
			pressAt(ed.txt(a), aBox.left + 4, aBox.top + 4);
			dragTo(aBox.left + 4, cBox.top + 4);
			releaseAt(aBox.left + 4, cBox.top + 4);
			await tick();
			expect(hidden()).toBe(true);
			moveTo(ed.txt(c));
			await expect.poll(hidden).toBe(false);
			const atC = gutterRow();
			expect(atC).toBeGreaterThan(cBox.top - 12);

			// the band from the page's own area, the gutter standing at `a`
			moveTo(ed.txt(a));
			await expect.poll(gutterRow).toBeLessThan(atC);
			const page = ed.container.querySelector<HTMLElement>('.page');
			if (page === null) throw new Error('no page');
			const x = page.getBoundingClientRect().left + 10;
			pressAt(page, x, cBox.bottom + 30);
			dragTo(x, aBox.top + 2);
			releaseAt(x, aBox.top + 2);
			await tick();
			await settle();
			expect(hidden()).toBe(true);
			moveTo(ed.txt(b));
			await expect.poll(hidden).toBe(false);
			const bBox = blk(ed, b).getBoundingClientRect();
			expect(gutterRow()).toBeGreaterThan(bBox.top - 12);
			expect(gutterRow()).toBeLessThan(bBox.bottom);
		} finally {
			await after();
		}
	});

	it('a drag from the gutter `+` selects the rows it crosses; a plain `+` click still adds and opens the menu', async () => {
		// Mutation caught: the `+` press reaching the page's own rubber gate as well (two watches on one
		// press), the click after a band drag not swallowed (the `+` would add a block), or the plain
		// press losing its click.
		before();
		try {
			const ids: string[] = [];
			const ed = setup((model) => {
				for (const text of ['one', 'two', 'three']) ids.push(model.insert({}, [{ type: 'p', html: text, indent: 0 }])[0] ?? '');
			});
			const [a, , c] = ids;
			await tick();
			moveTo(blk(ed, a));
			await expect.poll(() => !gutter(ed).hasAttribute('hidden')).toBe(true);
			const add = addBtn(ed);
			const addBox = add.getBoundingClientRect();
			const x = addBox.left + addBox.width / 2;
			const y = addBox.top + addBox.height / 2;
			const yEnd = blk(ed, c).getBoundingClientRect().top + 4;
			expect(pressAt(add, x, y).defaultPrevented).toBe(true);
			dragTo(x, yEnd); // the 5px move, down across the rows
			await tick();
			expect(document.querySelector('.rubber')).not.toBeNull();
			expect(selected(ed)).toEqual(ids);
			releaseAt(x, yEnd);
			await tick();
			expect(selected(ed)).toEqual(ids);
			await settle(); // the swallowed click's removal timer runs out
			// The band hid the gutter: the pointer's next move stands it again by the first row.
			expect(gutter(ed).hasAttribute('hidden')).toBe(true);
			moveTo(blk(ed, a));
			await expect.poll(() => !gutter(ed).hasAttribute('hidden')).toBe(true);
			// The plain press: no move, so the click stands and `+` does what it does today.
			expect(pressAt(add, x, y).defaultPrevented).toBe(true);
			releaseAt(x, y);
			add.dispatchEvent(new MouseEvent('click', { bubbles: true }));
			await tick();
			expect(ed.model.blocks().length).toBe(4);
			await expect.poll(() => menuBox() !== null).toBe(true);
		} finally {
			await after();
		}
	});

	it('an editor destroyed during a band from the page’s area or a text drag leaves no listener, box or `sel-dragging`', async () => {
		// Mutation caught: the destroy not ending the press — the band's box and `sel-dragging` (no text selectable
		// anywhere) left on the body until the next mouseup or Escape, and the window's listeners picking rows of a gone
		// editor on the next move.
		for (const kind of ['band', 'text'] as const) {
			const ids: string[] = [];
			const ed = mountEditor((model) => {
				for (const text of ['one', 'two', 'three']) ids.push(model.insert({}, [{ type: 'p', html: text, indent: 0 }])[0] ?? '');
			});
			let mounted = true;
			try {
				await tick();
				const [a, , c] = ids;
				const aBox = blk(ed, a).getBoundingClientRect();
				const cBox = blk(ed, c).getBoundingClientRect();
				const page = ed.container.querySelector<HTMLElement>('.page');
				if (page === null) throw new Error('no page');
				if (kind === 'band') {
					const x = page.getBoundingClientRect().left + 10;
					pressAt(page, x, cBox.bottom + 30);
					dragTo(x, aBox.top + 2);
					expect(document.querySelector('.rubber')).not.toBeNull();
				} else {
					pressAt(ed.txt(a), aBox.left + 4, aBox.top + 4);
					dragTo(aBox.left + 4, cBox.top + 4);
				}
				expect(document.body.classList.contains('sel-dragging')).toBe(true);
				await unmount(ed.app);
				mounted = false;
				expect(document.querySelector('.rubber')).toBeNull();
				expect(document.body.classList.contains('sel-dragging')).toBe(false);
				dragTo(aBox.left + 4, cBox.top + 8); // a drag still listening would draw its box or take `sel-dragging` again
				expect(document.querySelector('.rubber')).toBeNull();
				expect(document.body.classList.contains('sel-dragging')).toBe(false);
				releaseAt(aBox.left + 4, cBox.top + 8);
			} finally {
				if (mounted) await unmount(ed.app);
				ed.undo.destroy();
				ed.doc.destroy();
				ed.container.remove();
			}
		}
	});

	it('the autoscroll loop stops on release: no frame is scheduled after it', async () => {
		// Mutation caught: `stopAutoScroll` not cancelling the pending frame (the loop would keep
		// scrolling a page nobody drags any more), or the loop left running past the release.
		before();
		try {
			const ed = setup((model) => {
				model.insert({}, [{ type: 'p', html: 'one', indent: 0 }]);
			});
			await tick();
			const page = ed.container.querySelector<HTMLElement>('.page');
			if (page === null) throw new Error('no page');
			const raf = vi.spyOn(window, 'requestAnimationFrame');
			const x = page.getBoundingClientRect().left + 10;
			const y = window.innerHeight - 10; // within the 48px of the scroller's bottom edge
			pressAt(page, x, y);
			dragTo(x + 40, y); // the 5px move, the pointer resting in the edge zone
			expect(raf.mock.calls.length).toBeGreaterThan(0); // the loop runs while it rests there
			releaseAt(x + 40, y);
			await tick();
			const scheduled = raf.mock.calls.length;
			await new Promise((resolve) => setTimeout(resolve, 100));
			expect(raf.mock.calls.length).toBe(scheduled);
			raf.mockRestore();
		} finally {
			await after();
		}
	});
});