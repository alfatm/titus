/**
 * The structural keys in real Chromium: Enter, Backspace, Delete and Tab splitting, merging and
 * indenting blocks, and the title's Enter / ArrowDown / Escape. The caret, the selection and
 * `execCommand` exist only in a browser, which is why this file runs in the `browser` project
 * (`*.browser.test.ts`). Each test names the mutation it would catch.
 *
 * Every key case pins the same four things (`pinned`, from `editor-test-utils.ts`): the blocks after
 * the key as `(type, html, indent)` in page order; the focused editable and the caret offset; ONE
 * `Ctrl+Z` restoring the blocks exactly, with the caret where it was when the keystroke arrived; and
 * `Ctrl+Shift+Z` re-applying the change.
 */

import { page, userEvent } from 'vitest/browser';
import { beforeEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { tick } from 'svelte';

import {
	caretState,
	focusAt,
	pinned,
	setup,
	shape,
	state,
	syncInto
} from './editor-test-utils';
import { setCaret } from './caret';
import { PageModel } from './model/page';

describe('Enter', () => {
	it('splits mid-text, the bold spanning the caret split with it', async () => {
		// Mutation caught: the split reading `textContent` (the bold dies), the extraction taking the
		// wrong side, or the block's DOM left showing more than the stored head.
		const ed = setup();
		const user = userEvent.setup();
		const [a] = ed.model.insert({}, [{ type: 'p', html: 'a<b>bc</b>d', indent: 0 }]);
		await tick();
		await focusAt(user, ed.txt(a), 2);
		const was = state(ed);
		await user.keyboard('{Enter}');
		const b = ed.model.blocks()[1].id;
		await pinned(ed, user, was, [['p', 'a<b>b</b>', 0], ['p', '<b>c</b>d', 0]], [b, 0]);
		expect(ed.txt(a).innerHTML).toBe('a<b>b</b>'); // the head shown is exactly the head stored
	});

	it('splits at the end into an empty new block', async () => {
		// Mutation caught: an empty tail dropped instead of inserting a row, or the caret left in the
		// old block.
		const ed = setup();
		const user = userEvent.setup();
		const [a] = ed.model.insert({}, [{ type: 'p', html: 'ab', indent: 0 }]);
		await tick();
		await focusAt(user, ed.txt(a), 2);
		const was = state(ed);
		await user.keyboard('{Enter}');
		const b = ed.model.blocks()[1].id;
		await pinned(ed, user, was, [['p', 'ab', 0], ['p', '', 0]], [b, 0]);
	});

	it('at offset 0 in a block with text opens an empty row above and keeps the caret', async () => {
		// Mutation caught: this branch merged with the split (the text would move down), or the caret
		// pulled into the new row.
		const ed = setup();
		const user = userEvent.setup();
		const [a] = ed.model.insert({}, [{ type: 'p', html: 'ab', indent: 0 }]);
		await tick();
		await focusAt(user, ed.txt(a), 0);
		const was = state(ed);
		await user.keyboard('{Enter}');
		await pinned(ed, user, was, [['p', '', 0], ['p', 'ab', 0]], [a, 0]);
	});

	it('in an empty bullet outdents it, and on the left margin turns it into a paragraph', async () => {
		// Mutation caught: the list branch dropped (a bare new bullet would appear below instead), or
		// the convert skipped and the empty bullet never leaves the list.
		const ed = setup();
		const user = userEvent.setup();
		const [b0, b1] = ed.model.insert({}, [
			{ type: 'bullet', html: 'one', indent: 0 },
			{ type: 'bullet', html: '', indent: 1 }
		]);
		await tick();
		await focusAt(user, ed.txt(b1), 0);

		const was1 = state(ed);
		await user.keyboard('{Enter}'); // outdent
		await pinned(ed, user, was1, [['bullet', 'one', 0], ['bullet', '', 0]], [b1, 0]);

		const was2 = state(ed);
		await user.keyboard('{Enter}'); // already at the left margin: become a `p`
		await pinned(ed, user, was2, [['bullet', 'one', 0], ['p', '', 0]], [b1, 0]);
		expect(b0).toBeDefined();
	});

	it('in a bullet holding only a line break splits it as a row with text, neither outdenting nor turning it', async () => {
		// Mutation caught: the empty-row branch reading `text.trim()` alone — a row of one Shift+Enter break
		// would outdent (or turn into a `p`) where it splits.
		const ed = setup();
		const user = userEvent.setup();
		const [, b1] = ed.model.insert({}, [
			{ type: 'bullet', html: 'one', indent: 0 },
			{ type: 'bullet', html: '', indent: 1 }
		]);
		await tick();
		await focusAt(user, ed.txt(b1), 0);
		await user.keyboard('{Shift>}{Enter}{/Shift}');
		await user.keyboard('{Enter}');
		await expect.poll(() => ed.model.blocks().map((b) => [b.type, b.indent])).toEqual([
			['bullet', 0],
			['bullet', 1],
			['bullet', 1]
		]);
	});

	it('in an open toggle sends the tail in as its first child', async () => {
		// Mutation caught: the child rule dropped, placing the tail at the toggle's own indent — off
		// the toggle — or forgetting the indent clamp source (`indent + 1`).
		const ed = setup();
		const user = userEvent.setup();
		const [t] = ed.model.insert({}, [{ type: 'toggle', html: 'head', open: true, indent: 0 }]);
		await tick();
		await focusAt(user, ed.txt(t), 2);
		const was = state(ed);
		await user.keyboard('{Enter}');
		const b = ed.model.blocks()[1].id;
		await pinned(ed, user, was, [['toggle', 'he', 0], ['p', 'ad', 1]], [b, 0]);
	});

	it('in a closed toggle puts the new row after its whole subtree, as a toggle twin', async () => {
		// Mutation caught: the subtree-end placement dropped — the new row would slip INSIDE the hidden
		// subtree, under the closed toggle, and the hidden child would adopt it.
		const ed = setup();
		const user = userEvent.setup();
		const [t] = ed.model.insert({}, [
			{ type: 'toggle', html: 'T1T2', indent: 0 },
			{ type: 'p', html: 'kid', indent: 1 }
		]);
		await tick();
		await focusAt(user, ed.txt(t), 2);
		const was = state(ed);
		await user.keyboard('{Enter}');
		const blocks = ed.model.blocks();
		const b = blocks[2].id;
		await pinned(
			ed,
			user,
			was,
			[
				['toggle', 'T1', 0],
				['p', 'kid', 1],
				['toggle', 'T2', 0]
			],
			[b, 0]
		);
	});

	it('splits a bullet, a number and a todo, each keeping its kind; the checked todo splits unchecked', async () => {
		// Mutation caught: every non-toggle split giving `p` (the list kinds die), or the todo's
		// `checked` copying into the new row.
		const ed = setup();
		const user = userEvent.setup();
		const [bu, num, todo] = ed.model.insert({}, [
			{ type: 'bullet', html: 'ab', indent: 0 },
			{ type: 'number', html: 'ab', indent: 0 },
			{ type: 'todo', html: 'ab', checked: true, indent: 0 }
		]);
		await tick();

		await focusAt(user, ed.txt(bu), 1);
		const was1 = state(ed);
		await user.keyboard('{Enter}');
		const nBu = ed.model.blocks()[1].id;
		await pinned(
			ed,
			user,
			was1,
			[
				['bullet', 'a', 0],
				['bullet', 'b', 0],
				['number', 'ab', 0],
				['todo', 'ab', 0]
			],
			[nBu, 0]
		);

		await focusAt(user, ed.txt(num), 1);
		const was2 = state(ed);
		await user.keyboard('{Enter}');
		const nNum = ed.model.blocks()[3].id;
		await pinned(
			ed,
			user,
			was2,
			[
				['bullet', 'a', 0],
				['bullet', 'b', 0],
				['number', 'a', 0],
				['number', 'b', 0],
				['todo', 'ab', 0]
			],
			[nNum, 0]
		);

		await focusAt(user, ed.txt(todo), 1);
		const was3 = state(ed);
		await user.keyboard('{Enter}');
		const nTodo = ed.model.blocks()[5].id;
		await pinned(
			ed,
			user,
			was3,
			[
				['bullet', 'a', 0],
				['bullet', 'b', 0],
				['number', 'a', 0],
				['number', 'b', 0],
				['todo', 'a', 0],
				['todo', 'b', 0]
			],
			[nTodo, 0]
		);
		expect(ed.model.block(nTodo)?.checked).toBeFalsy(); // the new row starts life unchecked
	});

	it('at offset 0 in a bullet opens a bullet above, not a paragraph', async () => {
		// Mutation caught: this branch always giving `p` — the empty row above would break the list.
		const ed = setup();
		const user = userEvent.setup();
		const [a] = ed.model.insert({}, [{ type: 'bullet', html: 'ab', indent: 0 }]);
		await tick();
		await focusAt(user, ed.txt(a), 0);
		const was = state(ed);
		await user.keyboard('{Enter}');
		await pinned(ed, user, was, [['bullet', '', 0], ['bullet', 'ab', 0]], [a, 0]);
	});

	it('in an open toggle HEADING sends the tail in as its child at indent + 1', async () => {
		// Mutation caught: `isToggle` ignoring the heading half — the tail would land beside the
		// heading at its own indent, outside the toggle.
		const ed = setup();
		const user = userEvent.setup();
		const [t] = ed.model.insert({}, [{ type: 'h2', html: 'head', toggle: true, open: true, indent: 0 }]);
		await tick();
		await focusAt(user, ed.txt(t), 2);
		const was = state(ed);
		await user.keyboard('{Enter}');
		const b = ed.model.blocks()[1].id;
		await pinned(ed, user, was, [['h2', 'he', 0], ['p', 'ad', 1]], [b, 0]);
	});

	it('in a closed toggle HEADING puts the new p after its whole subtree', async () => {
		// Mutation caught: `isToggle` ignoring the heading half — the row would slip between the
		// heading and its hidden child. The heading's tail is a `p`, not a twin heading (offidia's
		// `nextType` map has no heading key).
		const ed = setup();
		const user = userEvent.setup();
		const [t] = ed.model.insert({}, [
			{ type: 'h2', html: 'T1T2', toggle: true, indent: 0 },
			{ type: 'p', html: 'kid', indent: 1 }
		]);
		await tick();
		await focusAt(user, ed.txt(t), 2);
		const was = state(ed);
		await user.keyboard('{Enter}');
		const blocks = ed.model.blocks();
		const b = blocks[2].id;
		await pinned(ed, user, was, [['h2', 'T1', 0], ['p', 'kid', 1], ['p', 'T2', 0]], [b, 0]);
	});

	it('with a non-collapsed selection deletes it instead of moving it into the tail', async () => {
		// Mutation caught: `deleteContents` dropped — the selected text would ride into the new row.
		const ed = setup();
		const user = userEvent.setup();
		const [a] = ed.model.insert({}, [{ type: 'p', html: 'a<b>bc</b>d', indent: 0 }]);
		await tick();
		await focusAt(user, ed.txt(a), 0);
		const node = ed.txt(a);
		const bold = node.querySelector('b');
		const start = node.firstChild;
		if (bold === null || start === null || bold.firstChild === null) throw new Error('no bold');
		const range = document.createRange();
		range.setStart(start, 1); // after the `a`
		range.setEnd(bold.firstChild, 2); // through the bold `bc`
		const sel = document.getSelection();
		if (sel === null) throw new Error('no selection');
		sel.removeAllRanges();
		sel.addRange(range);
		const was = state(ed);
		await user.keyboard('{Enter}');
		const b = ed.model.blocks()[1].id;
		await pinned(ed, user, was, [['p', 'a', 0], ['p', 'd', 0]], [b, 0]);
	});
});

describe('Backspace', () => {
	it('merges into the previous block, the caret at the seam', async () => {
		// Mutation caught: the merge caret at 0 or at the end instead of the previous block's old
		// length; the two rows' html swapped.
		const ed = setup();
		const user = userEvent.setup();
		const [a, b] = ed.model.insert({}, [
			{ type: 'p', html: 'ab', indent: 0 },
			{ type: 'p', html: 'cd', indent: 0 }
		]);
		await tick();
		await focusAt(user, ed.txt(b), 0);
		const was = state(ed);
		await user.keyboard('{Backspace}');
		await pinned(ed, user, was, [['p', 'abcd', 0]], [a, 2]);
	});

	it('at 0 converts a heading to a paragraph, indent and all', async () => {
		// Mutation caught: the order flipped so the indented heading outdents before it gives up the
		// heading (it would land at indent 0 still an `h1`), or the convert branch dropped (then the
		// outdent below alone would run and the heading would stay a heading).
		const ed = setup();
		const user = userEvent.setup();
		const [, h] = ed.model.insert({}, [
			{ type: 'p', html: 'a', indent: 0 },
			{ type: 'h1', html: 'Head', indent: 1 }
		]);
		await tick();
		await focusAt(user, ed.txt(h), 0);
		const was = state(ed);
		await user.keyboard('{Backspace}');
		await pinned(ed, user, was, [['p', 'a', 0], ['p', 'Head', 1]], [h, 0]);
	});

	it('outdents an indented paragraph and its whole subtree', async () => {
		// Mutation caught: the outdent moving only this row and stranding the child deeper than its
		// parent, or the caret lost across the indent change.
		const ed = setup();
		const user = userEvent.setup();
		const [, b] = ed.model.insert({}, [
			{ type: 'p', html: 'a', indent: 0 },
			{ type: 'p', html: 'b', indent: 1 },
			{ type: 'p', html: 'kid', indent: 2 }
		]);
		await tick();
		await focusAt(user, ed.txt(b), 0);
		const was = state(ed);
		await user.keyboard('{Backspace}');
		await pinned(ed, user, was, [['p', 'a', 0], ['p', 'b', 0], ['p', 'kid', 1]], [b, 0]);
	});

	it('removes a divider above instead of merging', async () => {
		// Mutation caught: the non-text branch merging the divider's (empty) html in and leaving the
		// divider on the page, or removing the wrong row.
		const ed = setup();
		const user = userEvent.setup();
		const [, x] = ed.model.insert({}, [
			{ type: 'divider', indent: 0 },
			{ type: 'p', html: 'x', indent: 0 }
		]);
		await tick();
		await focusAt(user, ed.txt(x), 0);
		const was = state(ed);
		await user.keyboard('{Backspace}');
		await pinned(ed, user, was, [['p', 'x', 0]], [x, 0]);
	});

	it('in the first block lifts the caret to the title, and an empty first block with it', async () => {
		// Mutation caught: removing a NON-empty first block (text would die), or the written-first-row
		// branch deleting too and leaving nothing to type into.
		const ed = setup();
		const user = userEvent.setup();
		const [, b] = ed.model.insert({}, [
			{ type: 'p', html: '', indent: 0 },
			{ type: 'p', html: 'b', indent: 0 }
		]);
		const empty = ed.model.blocks()[0].id;
		await tick();
		await focusAt(user, ed.txt(empty), 0);
		const was = state(ed);
		await user.keyboard('{Backspace}');
		await pinned(ed, user, was, [['p', 'b', 0]], ['title', 0]);

		// A written first row only loses the caret to the title. Built through `prepare` so the undo
		// stack is still empty: the key must add no step to it.
		let first = '';
		const fresh = setup((model) => {
			[first] = model.insert({}, [
				{ type: 'p', html: 'a', indent: 0 },
				{ type: 'p', html: 'b', indent: 0 }
			]);
		});
		const user2 = userEvent.setup();
		await tick();
		await focusAt(user2, fresh.txt(first), 0);
		await user2.keyboard('{Backspace}');
		await tick();
		expect(shape(fresh.model)).toEqual([
			['p', 'a', 0],
			['p', 'b', 0]
		]);
		expect(caretState()).toEqual(['title', 0]);
		expect(fresh.undo.canUndo()).toBe(false);
	});

	it('merges formatted halves, the markup of both surviving', async () => {
		// Mutation caught: the merge building the row from `textContent` — bold and italics would die.
		const ed = setup();
		const user = userEvent.setup();
		const [a] = ed.model.insert({}, [
			{ type: 'p', html: 'a<b>b</b>', indent: 0 },
			{ type: 'p', html: '<i>c</i>d', indent: 0 }
		]);
		await tick();
		const b = ed.model.blocks()[1].id;
		await focusAt(user, ed.txt(b), 0);
		const was = state(ed);
		await user.keyboard('{Backspace}');
		await pinned(ed, user, was, [['p', 'a<b>b</b><i>c</i>d', 0]], [a, 2]);
	});

	it('at 0 in the row after a closed toggle merges into the toggle, past its hidden child', async () => {
		// Mutation caught: `neighbor` walking `model.blocks()` instead of the rendered rows — the text
		// would merge into the HIDDEN child, out of everyone’s sight.
		const ed = setup();
		const user = userEvent.setup();
		const [t, , x] = ed.model.insert({}, [
			{ type: 'toggle', html: 'T', indent: 0 },
			{ type: 'p', html: 'kid', indent: 1 },
			{ type: 'p', html: 'x', indent: 0 }
		]);
		await tick();
		await focusAt(user, ed.txt(x), 0);
		const was = state(ed);
		await user.keyboard('{Backspace}');
		await pinned(ed, user, was, [['toggle', 'Tx', 0], ['p', 'kid', 1]], [t, 1]);
	});

	it('in the empty row after a code block removes it and lands at the code’s end', async () => {
		// Mutation caught: the code branch dropped — the empty row would merge code’s text into a
		// rich row (the code loses its block), or the caret stay in the removed row.
		const ed = setup();
		const user = userEvent.setup();
		const [c] = ed.model.insert({}, [
			{ type: 'code', text: 'ab', indent: 0 },
			{ type: 'p', html: '', indent: 0 }
		]);
		await tick();
		const p = ed.model.blocks()[1].id;
		await focusAt(user, ed.txt(p), 0);
		const was = state(ed);
		await user.keyboard('{Backspace}');
		await pinned(ed, user, was, [['code', 'ab', 0]], [c, 2]);
	});

	it('after a code block with text only moves to the code’s end, nothing merges', async () => {
		// Mutation caught: the emptiness test flipped — the written row would be removed (its text
		// dies) instead of only the caret moving.
		let c = '';
		let p = '';
		const ed = setup((model) => {
			[c, p] = model.insert({}, [
				{ type: 'code', text: 'ab', indent: 0 },
				{ type: 'p', html: 'x', indent: 0 }
			]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(p), 0);
		await user.keyboard('{Backspace}');
		await tick();
		expect(shape(ed.model)).toEqual([
			['code', 'ab', 0],
			['p', 'x', 0]
		]);
		expect(caretState()).toEqual([c, 2]);
		expect(ed.undo.canUndo()).toBe(false); // a caret move is no undo step
	});

	it('in an empty code block turns it into a paragraph', async () => {
		// Mutation caught: the code branch dropped — the browser’s own Backspace does nothing in the
		// empty block and it never leaves the code kind.
		const ed = setup();
		const user = userEvent.setup();
		const [c] = ed.model.insert({}, [{ type: 'code', text: '', indent: 0 }]);
		await tick();
		await focusAt(user, ed.txt(c), 0);
		const was = state(ed);
		await user.keyboard('{Backspace}');
		await pinned(ed, user, was, [['p', '', 0]], [c, 0]);
	});

	it('in the first block focuses the title at its end, not at 0', async () => {
		// Mutation caught: `focus('title', 0)` — with a written title the caret would land before its
		// first letter instead of after its last.
		let first = '';
		const ed = setup((model) => {
			model.setTitle('Ti');
			[first] = model.insert({}, [
				{ type: 'p', html: 'x', indent: 0 },
				{ type: 'p', html: 'y', indent: 0 }
			]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(first), 0);
		await user.keyboard('{Backspace}');
		await tick();
		expect(shape(ed.model)).toEqual([
			['p', 'x', 0],
			['p', 'y', 0]
		]);
		expect(caretState()).toEqual(['title', 2]);
		expect(ed.undo.canUndo()).toBe(false);
	});

	it('after a leading <br> does not merge into the row above', async () => {
		// Mutation caught: `caretAtStart` answering true with a line break before the caret — Backspace
		// would rip the row into the one above instead of the browser shortening the line.
		const ed = setup();
		const user = userEvent.setup();
		const [a, b] = ed.model.insert({}, [
			{ type: 'p', html: 'ab', indent: 0 },
			{ type: 'p', html: '<br>abc', indent: 0 }
		]);
		await tick();
		await focusAt(user, ed.txt(b), 0); // the caret lands right behind the break: offset 0, second line
		await user.keyboard('{Backspace}');
		await tick();
		const blocks = ed.model.blocks();
		expect(blocks).toHaveLength(2); // no merge: the break is the browser's to delete
		expect(blocks[0].html).toBe('ab'); // the row above untouched
	});
});

describe('Delete', () => {
	it('merges the next block in, the caret unmoved', async () => {
		// Mutation caught: the merge caret moving to the end, or the html halves swapped.
		const ed = setup();
		const user = userEvent.setup();
		const [a, b] = ed.model.insert({}, [
			{ type: 'p', html: 'ab', indent: 0 },
			{ type: 'p', html: 'cd', indent: 0 }
		]);
		await tick();
		await focusAt(user, ed.txt(a), 2);
		const was = state(ed);
		await user.keyboard('{Delete}');
		await pinned(ed, user, was, [['p', 'abcd', 0]], [a, 2]);
		expect(b).toBeDefined();
	});

	it('removes a divider below instead of merging', async () => {
		// Mutation caught: the non-text branch dropped — the divider stands while its empty html
		// "merges", or the wrong row is removed.
		const ed = setup();
		const user = userEvent.setup();
		const [a] = ed.model.insert({}, [
			{ type: 'p', html: 'ab', indent: 0 },
			{ type: 'divider', indent: 0 }
		]);
		await tick();
		await focusAt(user, ed.txt(a), 2);
		const was = state(ed);
		await user.keyboard('{Delete}');
		await pinned(ed, user, was, [['p', 'ab', 0]], [a, 2]);
	});

	it('merges the next formatted block in, the markup of both surviving', async () => {
		// Mutation caught: a merge built from `textContent` — bold and italics would die.
		const ed = setup();
		const user = userEvent.setup();
		const [a] = ed.model.insert({}, [
			{ type: 'p', html: '<i>c</i>d', indent: 0 },
			{ type: 'p', html: 'a<b>b</b>', indent: 0 }
		]);
		await tick();
		await focusAt(user, ed.txt(a), 2);
		const was = state(ed);
		await user.keyboard('{Delete}');
		await pinned(ed, user, was, [['p', '<i>c</i>da<b>b</b>', 0]], [a, 2]);
	});

	it('before a trailing <br> leaves the break to the browser and merges nothing', async () => {
		// Mutation caught: `caretAtEnd` answering true with a line break right after the caret — the
		// row below would merge up instead of the browser shortening the line.
		const ed = setup();
		const user = userEvent.setup();
		const [a] = ed.model.insert({}, [
			{ type: 'p', html: 'ab<br>', indent: 0 },
			{ type: 'p', html: 'x', indent: 0 }
		]);
		await tick();
		await focusAt(user, ed.txt(a), 2); // the caret sits right before the break
		await user.keyboard('{Delete}');
		await tick();
		const blocks = ed.model.blocks();
		expect(blocks).toHaveLength(2); // no merge: the break is the browser’s to delete
		expect(blocks[1].html).toBe('x'); // the row below untouched
		expect(caretState()[0]).toBe(a); // and the caret never left the row
	});

	it('before a code block merges nothing', async () => {
		// Mutation caught: the code guard dropped — Delete would pull the code block’s text into the
		// rich row and destroy its code kind.
		const ed = setup();
		const user = userEvent.setup();
		const [a] = ed.model.insert({}, [
			{ type: 'p', html: 'ab', indent: 0 },
			{ type: 'code', text: 'cd', indent: 0 }
		]);
		await tick();
		await focusAt(user, ed.txt(a), 2);
		await user.keyboard('{Delete}');
		await tick();
		expect(shape(ed.model)).toEqual([
			['p', 'ab', 0],
			['code', 'cd', 0]
		]);
	});

	it('in the last block changes nothing', async () => {
		// Mutation caught: the no-neighbour guard dropped — the key would reach past the end of the
		// page.
		const ed = setup();
		const user = userEvent.setup();
		const [a] = ed.model.insert({}, [{ type: 'p', html: 'ab', indent: 0 }]);
		await tick();
		await focusAt(user, ed.txt(a), 2);
		await user.keyboard('{Delete}');
		await tick();
		expect(shape(ed.model)).toEqual([['p', 'ab', 0]]);
		expect(caretState()).toEqual([a, 2]);
	});
});

describe('Tab', () => {
	it('indents, Shift+Tab outdents, and the first block refuses to indent without losing focus', async () => {
		// Mutation caught: `preventDefault` dropped (focus would leave the editor), the `canShift`
		// guard dropped (the first row would indent under nothing), or the caret lost across the shift.
		const ed = setup();
		const user = userEvent.setup();
		const [one, two] = ed.model.insert({}, [
			{ type: 'p', html: 'one', indent: 0 },
			{ type: 'p', html: 'two', indent: 0 }
		]);
		await tick();
		await focusAt(user, ed.txt(two), 1); // the SECOND row — the first refuses to indent
		const was1 = state(ed);
		await user.keyboard('{Tab}');
		await pinned(ed, user, was1, [['p', 'one', 0], ['p', 'two', 1]], [two, 1]);

		const was2 = state(ed);
		await user.keyboard('{Shift>}{Tab}{/Shift}');
		await pinned(ed, user, was2, [['p', 'one', 0], ['p', 'two', 0]], [two, 1]);
		expect(one).toBeDefined();

		// The first row: nothing changes, no step, and the caret never leaves.
		let first = '';
		const fresh = setup((model) => {
			[first] = model.insert({}, [{ type: 'p', html: 'only', indent: 0 }]);
		});
		const user2 = userEvent.setup();
		await tick();
		await focusAt(user2, fresh.txt(first), 0);
		await user2.keyboard('{Tab}');
		await tick();
		expect(shape(fresh.model)).toEqual([['p', 'only', 0]]);
		expect(caretState()).toEqual([first, 0]);
		expect(fresh.undo.canUndo()).toBe(false);
	});

	it('at MAX_INDENT refuses to indent further, without an undo step', async () => {
		// Mutation caught: the `canShift` MAX_INDENT guard dropped — the row would gain a step (and
		// on a model without its own clamp, an unrenderable indent) where the page says stop.
		let deep = '';
		const ed = setup((model) => {
			[, deep] = model.insert({}, [
				{ type: 'p', html: 'a', indent: 8 },
				{ type: 'p', html: 'b', indent: 8 }
			]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(deep), 1);
		await user.keyboard('{Tab}');
		await tick();
		expect(shape(ed.model)).toEqual([
			['p', 'a', 8],
			['p', 'b', 8]
		]);
		expect(caretState()).toEqual([deep, 1]);
		expect(ed.undo.canUndo()).toBe(false);
	});

	it('an open-toggle split at MAX_INDENT clamps the child indent', async () => {
		// Mutation caught: the `Math.min(…, MAX_INDENT)` on the child dropped — the row would sit
		// deeper than the page can render.
		const ed = setup();
		const user = userEvent.setup();
		const [t] = ed.model.insert({}, [{ type: 'toggle', html: 'head', open: true, indent: 8 }]);
		await tick();
		await focusAt(user, ed.txt(t), 2);
		const was = state(ed);
		await user.keyboard('{Enter}');
		const b = ed.model.blocks()[1].id;
		await pinned(ed, user, was, [['toggle', 'he', 8], ['p', 'ad', 8]], [b, 0]);
	});
});

describe('code', () => {
	it('Enter on an indented middle line copies that line’s own indent', async () => {
		// Mutation caught: Enter dropping the indent (a bare `\n`) or taking it from another line —
		// the new line must carry the two spaces the caret’s own line starts with, and the caret lands
		// after them: 8 + the break + the indent.
		const ed = setup();
		const user = userEvent.setup();
		const [a] = ed.model.insert({}, [{ type: 'code', text: 'aa\n  b=1\ncc', indent: 0 }]);
		await tick();
		await focusAt(user, ed.txt(a), 8); // the end of `  b=1`, mid-text
		const was = state(ed);
		await user.keyboard('{Enter}');
		await pinned(ed, user, was, [['code', 'aa\n  b=1\n  \ncc', 0]], [a, 11]);
	});

	it('Enter on an empty middle line adds no extra break', async () => {
		// Mutation caught: the indent read as `/^\s*/` over the rest of the text — `\s` matches the
		// empty line’s own `\n`, so Enter would insert TWO newlines and open a blank line too many.
		const ed = setup();
		const user = userEvent.setup();
		const [a] = ed.model.insert({}, [{ type: 'code', text: 'a\n\nb', indent: 0 }]);
		await tick();
		await focusAt(user, ed.txt(a), 2); // the empty line: right after the first `\n`
		const was = state(ed);
		await user.keyboard('{Enter}');
		await pinned(ed, user, was, [['code', 'a\n\n\nb', 0]], [a, 3]);
	});

	it('Enter with the caret inside the indent copies the indent only up to the caret', async () => {
		// Mutation caught: the indent measured from the whole line — the insert would carry all four
		// leading spaces when the caret has passed only two.
		const ed = setup();
		const user = userEvent.setup();
		const [a] = ed.model.insert({}, [{ type: 'code', text: '    x', indent: 0 }]);
		await tick();
		await focusAt(user, ed.txt(a), 2); // inside the four-space indent
		const was = state(ed);
		await user.keyboard('{Enter}');
		await pinned(ed, user, was, [['code', '  \n    x', 0]], [a, 5]);
	});

	it('Enter and Tab mid-text put the caret back where the key arrived, not after the insert', async () => {
		// Mutation caught: the keystroke recording its undo anchor at the caret AFTER the insert —
		// `Ctrl+Z` would put the caret behind the inserted text (3 or 2 here, not 1). Mid-text matters:
		// an end-of-text caret clamps onto the right offset by coincidence.
		const ed = setup();
		const user = userEvent.setup();
		const [a] = ed.model.insert({}, [{ type: 'code', text: 'ab', indent: 0 }]);
		await tick();
		await focusAt(user, ed.txt(a), 1); // a|b
		const wasTab = state(ed);
		await user.keyboard('{Tab}');
		await pinned(ed, user, wasTab, [['code', 'a  b', 0]], [a, 3]);

		const ed2 = setup();
		const user2 = userEvent.setup();
		const [c] = ed2.model.insert({}, [{ type: 'code', text: 'ab', indent: 0 }]);
		await tick();
		await focusAt(user2, ed2.txt(c), 1); // a|b
		const wasEnter = state(ed2);
		await user2.keyboard('{Enter}');
		await pinned(ed2, user2, wasEnter, [['code', 'a\nb', 0]], [c, 2]);
	});

	it('Shift+Enter leaves the code: a p directly after the block, before its deeper row', async () => {
		// Mutation caught: the branch inserting after the subtree (offidia splices at `i + 1`) — the
		// new row would land under the indent-1 row that follows the code block.
		const ed = setup();
		const user = userEvent.setup();
		const [c] = ed.model.insert({}, [
			{ type: 'code', text: 'x', indent: 0 },
			{ type: 'p', html: 'deep', indent: 1 }
		]);
		await tick();
		await focusAt(user, ed.txt(c), 1);
		const was = state(ed);
		await user.keyboard('{Shift>}{Enter}{/Shift}');
		const b = ed.model.blocks()[1].id;
		await pinned(
			ed,
			user,
			was,
			[
				['code', 'x', 0],
				['p', '', 0],
				['p', 'deep', 1]
			],
			[b, 0]
		);
	});

	it('Tab inserts two spaces; Shift+Tab does nothing but never leaves the editor', async () => {
		// Mutation caught: the Tab branch indented the code BLOCK (through `canShift`) instead of
		// inserting text, or Shift+Tab falling through to the browser and moving focus away.
		const ed = setup();
		const user = userEvent.setup();
		const [a] = ed.model.insert({}, [{ type: 'code', text: 'ab', indent: 0 }]);
		await tick();
		await focusAt(user, ed.txt(a), 2);
		const was = state(ed);
		await user.keyboard('{Tab}');
		await pinned(ed, user, was, [['code', 'ab  ', 0]], [a, 4]);

		await user.keyboard('{Shift>}{Tab}{/Shift}');
		await tick();
		expect(shape(ed.model)).toEqual([['code', 'ab  ', 0]]);
		expect(caretState()).toEqual([a, 2]); // Shift+Tab changes nothing: the caret stays where the
		// redo had just put it — at the step's start, the caret as its `before` recorded it
	});

	it('swallows Ctrl+B so the browser cannot bold code', async () => {
		// Mutation caught: the swallow dropped — the event would ride on to the browser's formatting
		// command. A synthetic key cannot trigger that command, so the swallowed `keydown` itself and
		// the empty undo stack are what the test pins.
		let a = '';
		const ed = setup((model) => {
			[a] = model.insert({}, [{ type: 'code', text: 'ab', indent: 0 }]);
		});
		await tick();
		const down = new KeyboardEvent('keydown', {
			key: 'b',
			ctrlKey: true,
			bubbles: true,
			cancelable: true
		});
		expect(ed.txt(a).dispatchEvent(down)).toBe(false); // the editor prevented it
		expect(shape(ed.model)).toEqual([['code', 'ab', 0]]);
		expect(ed.txt(a).innerHTML).toBe('ab'); // and the browser bolded nothing
		expect(ed.undo.canUndo()).toBe(false);
	});
});

describe('the title', () => {
	it('Enter enters an empty first block instead of opening a second one', async () => {
		// Mutation caught: the reuse branch dropped — a second empty row would pile on above the
		// first, and the old empty one stayed.
		let first = '';
		const ed = setup((model) => {
			[first] = model.insert({}, [{ type: 'p', html: '', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.title(), 0);
		await user.keyboard('{Enter}');
		await tick();
		expect(shape(ed.model)).toEqual([['p', '', 0]]);
		expect(caretState()).toEqual([first, 0]);
		expect(ed.undo.canUndo()).toBe(false); // reuse changed nothing: no step
	});

	it('Enter opens a fresh first block over a written one, and undo returns the caret to the title', async () => {
		// Mutation caught: the new row inserted AFTER the first block, or the undo leaving the caret
		// stranded in the removed focus.
		const ed = setup();
		const user = userEvent.setup();
		const [x] = ed.model.insert({}, [{ type: 'p', html: 'x', indent: 0 }]);
		await tick();
		await focusAt(user, ed.title(), 0);
		const was = state(ed);
		await user.keyboard('{Enter}');
		const b = ed.model.blocks()[0].id;
		await pinned(ed, user, was, [['p', '', 0], ['p', 'x', 0]], [b, 0]);
		expect(x).toBeDefined();
	});

	it('Enter in the title over a page opening with columns opens the fresh block at full width', async () => {
		// Mutation caught: the fresh block taking the first column's place (Enter in the title writing into a column).
		const ed = setup();
		const user = userEvent.setup();
		ed.model.insert({}, [
			{ type: 'p', html: 'L', indent: 0, col: 'r/a' },
			{ type: 'p', html: 'R', indent: 0, col: 'r/b' }
		]);
		await tick();
		await focusAt(user, ed.title(), 0);
		await user.keyboard('{Enter}');
		await tick();
		const [fresh, left] = ed.model.blocks();
		expect(fresh).toMatchObject({ html: '' });
		expect(fresh?.col).toBeUndefined();
		expect(left?.col).toBeDefined();
	});

	it('ArrowDown on the title’s last line goes to the first block at the same x, above it it stands', async () => {
		// Mutation caught: the last-line test dropped (ArrowDown on a wrapped title's first line would
		// leave it), the caret landing at 0 instead of under the title's x, or the key left un-prevented.
		let first = '';
		const ed = setup((model) => {
			model.setTitle('ab');
			[first] = model.insert({}, [{ type: 'p', html: 'first', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();

		await focusAt(user, ed.title(), 2);
		await user.keyboard('{ArrowDown}');
		await tick();
		expect(caretState()[0]).toBe(first);
		expect(caretState()[1]).toBeGreaterThan(0); // under the end of `ab`, not at the row's start
		expect(shape(ed.model)).toEqual([['p', 'first', 0]]);
		expect(ed.undo.canUndo()).toBe(false);

		// a title wrapped over several lines: on its first line the key stays the browser's caret move
		ed.model.setTitle('word '.repeat(80).trim());
		await tick();
		await focusAt(user, ed.title(), 1);
		await user.keyboard('{ArrowDown}');
		await tick();
		expect(caretState()[0]).toBe('title'); // the editor did not consume the key
	});

	it('any Enter goes into the page — Shift or Ctrl with it, or bare', async () => {
		// Mutation caught: the Enter branches minding the modifiers — left to the browser, Shift+Enter
		// leaves a newline the title stores as a space and inserts no row; Ctrl+Enter answers nothing.
		const ed = setup();
		const user = userEvent.setup();
		const [x] = ed.model.insert({}, [{ type: 'p', html: 'x', indent: 0 }]);
		await tick();
		await focusAt(user, ed.title(), 0);
		const was = state(ed);
		await user.keyboard('{Shift>}{Enter}{/Shift}');
		const b = ed.model.blocks()[0].id;
		await pinned(ed, user, was, [['p', '', 0], ['p', 'x', 0]], [b, 0]);

		// Ctrl+Enter with the first row now empty: the row is entered, no second one opens.
		await focusAt(user, ed.title(), 0);
		await user.keyboard('{Control>}{Enter}{/Control}');
		await tick();
		expect(shape(ed.model)).toEqual([['p', '', 0], ['p', 'x', 0]]);
		expect(caretState()).toEqual([b, 0]);
		expect(x).toBeDefined();
	});

	it('ArrowDown with a divider first lands in the next editable block, and opens one where there is none', async () => {
		// Mutation caught: focusing `blocks[0]` whatever it is — with a divider first the key would
		// die on a non-editable; on a page without any editable block nothing would open.
		let body = '';
		const ed = setup((model) => {
			model.setTitle('ab');
			[, body] = model.insert({}, [
				{ type: 'divider', indent: 0 },
				{ type: 'p', html: 'body', indent: 0 }
			]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.title(), 2);
		await user.keyboard('{ArrowDown}');
		await tick();
		expect(caretState()[0]).toBe(body);
		expect(shape(ed.model)).toEqual([['divider', '', 0], ['p', 'body', 0]]);
		expect(ed.undo.canUndo()).toBe(false);

		// The only block is a divider: ArrowDown opens a `p` exactly as Enter does.
		const fresh = setup((model) => {
			model.setTitle('t');
			model.insert({}, [{ type: 'divider', indent: 0 }]);
		});
		const user2 = userEvent.setup();
		await tick();
		await focusAt(user2, fresh.title(), 1);
		await user2.keyboard('{ArrowDown}');
		await tick();
		expect(shape(fresh.model)).toEqual([['p', '', 0], ['divider', '', 0]]);
		expect(caretState()).toEqual([fresh.model.blocks()[0].id, 0]);
	});

	it('Escape blurs', async () => {
		// Mutation caught: the Escape branch dropped (focus stays in the title) or it blurred the
		// wrong element.
		const ed = setup();
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.title(), 0);
		await user.keyboard('{Escape}');
		await tick();
		expect(document.activeElement).toBe(document.body);
	});
});

describe('data safety', () => {
	it('a peer’s change to the tail, arriving just before the split, survives it whole', async () => {
		// Mutation caught: the block's observer NOT re-syncing its DOM from the peer's write before
		// the keydown reads it — the split would cut the stale "hello world" and the peer's "brave "
		// would vanish from the page. (The DOM equals the model by the time the split runs: what this
		// pins is that the re-sync happened, in the same tick, before the extraction.)
		const ed = setup();
		const user = userEvent.setup();
		const [a] = ed.model.insert({}, [{ type: 'p', html: 'hello world', indent: 0 }]);
		await tick();
		await focusAt(user, ed.txt(a), 5); // hello| world

		const peer = new Y.Doc();
		Y.applyUpdate(peer, Y.encodeStateAsUpdate(ed.doc));
		new PageModel(peer).setText(a, 'hello brave world'); // the peer's edit sits past the caret
		syncInto(peer, ed.doc);
		await tick();

		await user.keyboard('{Enter}');
		await tick();
		const blocks = ed.model.blocks();
		expect(blocks.map((b) => b.html)).toEqual(['hello', ' brave world']);
		expect((blocks[0].html ?? '') + (blocks[1].html ?? '')).toBe('hello brave world');
		peer.destroy();
	});
});

describe('at a column’s border (D-049)', () => {
	/** `top`, a row of two columns — `one`, `two` | `three` (or empty) —, then `end`; the ids in page order. */
	function columns(model: PageModel, third = 'three'): string[] {
		return model.insert({}, [
			{ type: 'p', html: 'top', indent: 0 },
			{ type: 'p', html: 'one', indent: 0, col: 'r/ka' },
			{ type: 'p', html: 'two', indent: 0, col: 'r/ka' },
			{ type: 'p', html: third, indent: 0, col: 'r/kb' },
			{ type: 'p', html: 'end', indent: 0 }
		]);
	}

	beforeEach(async () => {
		await page.viewport(1200, 900);
	});

	it('Backspace at the start of a column’s first block joins nothing: the caret goes to the end of the block before', async () => {
		// Mutation caught: the text merged into the column before (the old merge across the border).
		let ids: string[] = [];
		const ed = setup((model) => {
			ids = columns(model);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(ids[3]), 0);
		const before = shape(ed.model);
		await user.keyboard('{Backspace}');
		await tick();
		expect(shape(ed.model)).toEqual(before);
		expect(caretState()).toEqual([ids[2], 3]);
	});

	it('Backspace in an empty block alone in its column takes it and its column away, one step', async () => {
		// Mutation caught: the empty block kept; a step that Ctrl+Z does not take back; the caret left in nothing.
		let ids: string[] = [];
		const ed = setup((model) => {
			ids = columns(model, '');
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(ids[3]), 0);
		const was = state(ed);
		await user.keyboard('{Backspace}');
		await pinned(
			ed,
			user,
			was,
			[['p', 'top', 0], ['p', 'one', 0], ['p', 'two', 0], ['p', 'end', 0]],
			[ids[2], 3]
		);
		expect(ed.container.querySelector('.cols')).toBeNull(); // one column left: no row
	});

	it('Delete at the end of a column’s last block joins nothing; an empty first block of the next column goes', async () => {
		// Mutation caught: the next column's text pulled across the border; the empty block kept; the caret moved.
		let ids: string[] = [];
		const ed = setup((model) => {
			ids = columns(model);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(ids[2]), 3);
		const before = shape(ed.model);
		await user.keyboard('{Delete}');
		await tick();
		expect(shape(ed.model)).toEqual(before);
		expect(caretState()).toEqual([ids[2], 3]);

		ed.model.setText(ids[3], '');
		await tick();
		await focusAt(user, ed.txt(ids[2]), 3);
		const was = state(ed);
		await user.keyboard('{Delete}');
		await pinned(
			ed,
			user,
			was,
			[['p', 'top', 0], ['p', 'one', 0], ['p', 'two', 0], ['p', 'end', 0]],
			[ids[2], 3]
		);
	});

	it('Backspace at the start of the block after a row joins nothing: the caret goes to the end of the last column', async () => {
		// Mutation caught: `end` merged into the last column's last block.
		let ids: string[] = [];
		const ed = setup((model) => {
			ids = columns(model);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(ids[4]), 0);
		const before = shape(ed.model);
		await user.keyboard('{Backspace}');
		await tick();
		expect(shape(ed.model)).toEqual(before);
		expect(caretState()).toEqual([ids[3], 5]);
	});

	it('↓ and ↑ enter a row in the column under the caret and leave a column past the row', async () => {
		// Mutation caught: the arrows walking page order through the row (↓ from a column's last block into the next
		// column, ↓ into a row always into its first column).
		let ids: string[] = [];
		const ed = setup((model) => {
			ids = columns(model);
			model.setText(ids[0], 'x'.repeat(60));
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(ids[0]), 58); // far right: over the second column
		await user.keyboard('{ArrowDown}');
		expect(caretState()[0]).toBe(ids[3]);
		await user.keyboard('{ArrowDown}');
		expect(caretState()[0]).toBe(ids[4]); // past the row, not into another column
		setCaret(ed.txt(ids[4]), 0); // far left: under the first column
		await user.keyboard('{ArrowUp}');
		expect(caretState()[0]).toBe(ids[2]); // the first column's last block
		await focusAt(user, ed.txt(ids[1]), 0);
		await user.keyboard('{ArrowUp}');
		expect(caretState()[0]).toBe(ids[0]); // up out of the row from its first block
	});

	it('↓ in the title enters a row of columns first on the page in the column under the caret', async () => {
		// Mutation caught: the title leaving to the page's first block whatever stands under its caret (always the first
		// column).
		let ids: string[] = [];
		const ed = setup((model) => {
			model.setTitle('x'.repeat(60));
			ids = model.insert({}, [
				{ type: 'p', html: 'one', indent: 0, col: 'r/ka' },
				{ type: 'p', html: 'two', indent: 0, col: 'r/kb' },
				{ type: 'p', html: 'end', indent: 0 }
			]);
		});
		const user = userEvent.setup();
		await tick();
		const one = ed.txt(ids[0]).getBoundingClientRect();
		const two = ed.txt(ids[1]).getBoundingClientRect();
		const title = ed.title();
		const all = document.createRange();
		all.selectNodeContents(title);
		const lines = all.getClientRects();
		const last = lines[lines.length - 1].bottom;
		// an offset on the title's last line over each column
		let over = { one: -1, two: -1 };
		for (let i = 0; i <= 60; i++) {
			setCaret(title, i);
			const caret = document.getSelection()?.getRangeAt(0).getBoundingClientRect();
			if (caret === undefined || last - caret.bottom > 10) continue;
			if (over.one < 0 && caret.left < one.right - 10) over = { ...over, one: i };
			if (over.two < 0 && caret.left > two.left + 10) over = { ...over, two: i };
		}
		expect(over.one).toBeGreaterThanOrEqual(0);
		expect(over.two).toBeGreaterThan(0);
		await focusAt(user, title, over.two);
		await user.keyboard('{ArrowDown}');
		expect(caretState()[0]).toBe(ids[1]);
		await focusAt(user, title, over.one);
		await user.keyboard('{ArrowDown}');
		expect(caretState()[0]).toBe(ids[0]);
	});
});
