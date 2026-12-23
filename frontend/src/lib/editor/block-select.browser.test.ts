/**
 * The block selection in real Chromium: Escape and Ctrl+A into a selection, Shift+click across rows,
 * the paint of the covered rows, and the keys the selection answers while the sink holds the focus.
 * The caret, the selection and the sink's focus exist only in a browser, which is why this file runs
 * in the `browser` project (`*.browser.test.ts`). Each test names the mutation it would catch.
 */

import { userEvent } from 'vitest/browser';
import { describe, expect, it, vi } from 'vitest';
import { mount, tick, unmount } from 'svelte';

import '../../app.css';
import MenuHost from '#lib/ui/MenuHost.svelte';
import { closeMenu } from '#lib/ui/menu-state.svelte';
import { caretState, focusAt, setup, shape, type Editor } from './editor-test-utils';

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
});