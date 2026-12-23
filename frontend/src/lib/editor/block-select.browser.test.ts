/**
 * The block selection in real Chromium: Escape and Ctrl+A into a selection, Shift+click across rows,
 * the paint of the covered rows, and the keys the selection answers while the sink holds the focus.
 * The caret, the selection and the sink's focus exist only in a browser, which is why this file runs
 * in the `browser` project (`*.browser.test.ts`). Each test names the mutation it would catch.
 */

import { userEvent } from 'vitest/browser';
import { describe, expect, it, vi } from 'vitest';
import { mount, tick, unmount } from 'svelte';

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
});