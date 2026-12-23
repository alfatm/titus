/**
 * The paste of multi-line text in real Chromium: `markdownToBlocks` at the caret through
 * `pasteBlocksAt`, the empty paragraph becoming the first pasted block, the join at mid-text, the
 * single paragraph staying inline, and the sink’s paste of a foreign text over a standing selection.
 * A `ClipboardEvent`, a `DataTransfer` and the caret exist only in a browser, which is why this file
 * runs in the `browser` project. Each test names the mutation it would catch.
 */

import { userEvent } from 'vitest/browser';
import { describe, expect, it, vi } from 'vitest';
import { tick } from 'svelte';

import '../../app.css';
import { caretState, focusAt, setup, shape, type Editor } from './editor-test-utils';

/** A clipboard holding plain text, as another app’s editor writes it. */
function textDt(text: string): DataTransfer {
	const dt = new DataTransfer();
	dt.setData('text/plain', text);
	return dt;
}

/** A clipboard event dispatched on `el`, coming back so the test can read whether it was prevented. */
function fire(el: HTMLElement, dt: DataTransfer): ClipboardEvent {
	const event = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt });
	el.dispatchEvent(event);
	return event;
}

/** The live block whose text is `html`, for reaching the ids a paste gave out. */
function idOf(ed: Editor, html: string): string {
	const b = ed.model.blocks().find((one) => (one.html ?? one.text ?? '') === html);
	if (b === undefined) throw new Error(`no block ${html}`);
	return b.id;
}

/** The rows wearing `data-selected`, in page order. */
function selected(ed: Editor): string[] {
	return [...ed.container.querySelectorAll<HTMLElement>('.blk[data-selected]')].map(
		(el) => el.getAttribute('data-id') ?? ''
	);
}

describe('pasting multi-line text as blocks', () => {
	it('three lines into an empty paragraph: it becomes the first block, the rest follow, one Ctrl+Z gives the empty row back', async () => {
		// Mutation caught: the empty paragraph kept as a stray row beside the paste; the rest anchored
		// after its subtree instead of its very place; the paste split into per-block steps (one Ctrl+Z
		// taking back one row); the caret stranded in the old empty block.
		const ed = setup((model) => {
			const [x] = model.insert({}, [{ type: 'p', html: '', indent: 0 }]);
			model.insert({ after: x }, [{ type: 'p', html: 'after', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		const empty = ed.model.blocks()[0];
		if (empty === undefined) throw new Error('no empty block');
		await focusAt(user, ed.txt(empty.id), 0);
		const event = fire(ed.txt(empty.id), textDt('one\ntwo\nthree'));
		expect(event.defaultPrevented).toBe(true);
		await tick();
		expect(shape(ed.model)).toEqual([
			['p', 'one', 0],
			['p', 'two', 0],
			['p', 'three', 0],
			['p', 'after', 0]
		]);
		expect(caretState()).toEqual([idOf(ed, 'three'), 5]);
		await user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() => expect(shape(ed.model)).toEqual([['p', '', 0], ['p', 'after', 0]]));
		expect(caretState()).toEqual([empty.id, 0]);
	});

	it('an empty paragraph takes the type, fields and text of the first pasted block, not just a paragraph', async () => {
		// Mutation caught: the empty paragraph never converted (a heading paste staying a paragraph);
		// the fence losing its lines or its language on the way into the block it replaces.
		const ed = setup((model) => {
			model.insert({}, [{ type: 'p', html: '', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		const empty = ed.model.blocks()[0];
		if (empty === undefined) throw new Error('no empty block');
		await focusAt(user, ed.txt(empty.id), 0);
		fire(ed.txt(empty.id), textDt('# Title\nbody'));
		await tick();
		expect(shape(ed.model)).toEqual([
			['h1', 'Title', 0],
			['p', 'body', 0]
		]);
		await user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() => expect(shape(ed.model)).toEqual([['p', '', 0]]));
	});

	it('a paste at a block’s start goes above it, the block keeps its text, the caret stays at its start; one Ctrl+Z takes the rows away', async () => {
		// Mutation caught: the paste landing after the block instead of above it; the block’s own text
		// eaten by the extract (`after` never written back); the caret following the paste downward.
		const ed = setup((model) => {
			model.insert({}, [{ type: 'p', html: 'cd', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		const a = ed.model.blocks()[0];
		if (a === undefined) throw new Error('no block');
		await focusAt(user, ed.txt(a.id), 0);
		fire(ed.txt(a.id), textDt('x\ny'));
		await tick();
		expect(shape(ed.model)).toEqual([
			['p', 'x', 0],
			['p', 'y', 0],
			['p', 'cd', 0]
		]);
		expect(caretState()).toEqual([a.id, 0]);
		await user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() => expect(shape(ed.model)).toEqual([['p', 'cd', 0]]));
		expect(caretState()).toEqual([a.id, 0]);
	});

	it('mid-text: ab|cd plus x\\ny becomes abx and ycd with the caret at the join; one Ctrl+Z gives abcd back', async () => {
		// Mutation caught: the text after the caret dropped (extracted and never re-joined); the first
		// pasted line standing alone instead of joining `before`; the caret at the wrong side of the
		// join; the step anchored where the caret ended instead of where it stood.
		const ed = setup((model) => {
			model.insert({}, [{ type: 'p', html: 'abcd', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		const a = ed.model.blocks()[0];
		if (a === undefined) throw new Error('no block');
		await focusAt(user, ed.txt(a.id), 2);
		fire(ed.txt(a.id), textDt('x\ny'));
		await tick();
		expect(shape(ed.model)).toEqual([
			['p', 'abx', 0],
			['p', 'ycd', 0]
		]);
		expect(caretState()).toEqual([idOf(ed, 'ycd'), 1]);
		await user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() => expect(shape(ed.model)).toEqual([['p', 'abcd', 0]]));
		expect(caretState()).toEqual([a.id, 2]);
	});

	it('mid-text, one rich block: ab|cd plus “# T\\n” becomes abTcd in the one block, the caret after T', async () => {
		// Mutation caught: the text after the caret put in a paragraph of its own when the only pasted
		// block joined this one (offidia falls back to the block itself as the tail).
		const ed = setup((model) => {
			model.insert({}, [{ type: 'p', html: 'abcd', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		const a = ed.model.blocks()[0];
		if (a === undefined) throw new Error('no block');
		await focusAt(user, ed.txt(a.id), 2);
		fire(ed.txt(a.id), textDt('# T\n'));
		await tick();
		expect(shape(ed.model)).toEqual([['p', 'abTcd', 0]]);
		expect(caretState()).toEqual([a.id, 3]);
	});

	it('mid-text with marks in the last line: the caret counts the shown characters, not the markup', async () => {
		// Mutation caught: the join offset measured over the HTML (`<b>y</b>` as 8), which puts the caret
		// past the end of the line or inside the text after it.
		const ed = setup((model) => {
			model.insert({}, [{ type: 'p', html: 'abcd', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		const a = ed.model.blocks()[0];
		if (a === undefined) throw new Error('no block');
		await focusAt(user, ed.txt(a.id), 2);
		fire(ed.txt(a.id), textDt('x\n**y** &'));
		await tick();
		expect(shape(ed.model)).toEqual([
			['p', 'abx', 0],
			['p', '<b>y</b> &amp;cd', 0]
		]);
		expect(caretState()).toEqual([idOf(ed, '<b>y</b> &amp;cd'), 3]);
	});

	it('one line with spaces around stays inline: it goes into the block as text, spaces kept, one Ctrl+Z back to the exact text', async () => {
		// Mutation caught: the whitespace pad dropped (the spaces lost); the single paragraph split
		// into blocks; the inline insert not written to the model at all.
		const ed = setup((model) => {
			model.insert({}, [{ type: 'p', html: 'abcd', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		const a = ed.model.blocks()[0];
		if (a === undefined) throw new Error('no block');
		await focusAt(user, ed.txt(a.id), 2);
		const event = fire(ed.txt(a.id), textDt('  x  \n'));
		expect(event.defaultPrevented).toBe(true);
		await tick();
		expect(shape(ed.model)).toEqual([['p', 'ab  x  cd', 0]]);
		await user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() => expect(shape(ed.model)).toEqual([['p', 'abcd', 0]]));
	});

	it('one line without any newline is the browser’s: the paste is not prevented and the page stands', async () => {
		// Mutation caught: the single-line guard dropped (a one-word paste starting a block split).
		const ed = setup((model) => {
			model.insert({}, [{ type: 'p', html: 'abcd', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		const a = ed.model.blocks()[0];
		if (a === undefined) throw new Error('no block');
		await focusAt(user, ed.txt(a.id), 2);
		const event = fire(ed.txt(a.id), textDt('  one line  '));
		expect(event.defaultPrevented).toBe(false);
		await tick();
		expect(shape(ed.model)).toEqual([['p', 'abcd', 0]]);
	});

	it('a paste with a selection standing deletes it in the same step: “bc” of abcd plus X\\nY leaves aX and Yd, one Ctrl+Z back', async () => {
		// Mutation caught: the standing selection never deleted (`bc` surviving the paste); its delete
		// a step of its own (two Ctrl+Z needed); the join computed from the pre-delete text.
		const ed = setup((model) => {
			model.insert({}, [{ type: 'p', html: 'abcd', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		const a = ed.model.blocks()[0];
		if (a === undefined) throw new Error('no block');
		await focusAt(user, ed.txt(a.id), 1);
		const sel = document.getSelection();
		if (sel === null) throw new Error('no selection');
		const node = ed.txt(a.id).firstChild ?? ed.txt(a.id);
		sel.setBaseAndExtent(node, 1, node, 3);
		fire(ed.txt(a.id), textDt('X\nY'));
		await tick();
		expect(shape(ed.model)).toEqual([
			['p', 'aX', 0],
			['p', 'Yd', 0]
		]);
		expect(caretState()).toEqual([idOf(ed, 'Yd'), 1]);
		await user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() => expect(shape(ed.model)).toEqual([['p', 'abcd', 0]]));
		expect(caretState()).toEqual([a.id, 1]);
	});

	it('a code block keeps its plain-text paste: a multiline paste there is neither prevented nor split', async () => {
		// Mutation caught: the code guard dropped (a code paste splitting the page into blocks).
		const ed = setup((model) => {
			model.insert({}, [{ type: 'code', text: 'let a = 1', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		const a = ed.model.blocks()[0];
		if (a === undefined) throw new Error('no block');
		await focusAt(user, ed.txt(a.id), 4);
		const event = fire(ed.txt(a.id), textDt('x\ny'));
		expect(event.defaultPrevented).toBe(false);
		await tick();
		expect(shape(ed.model)).toEqual([['code', 'let a = 1', 0]]);
	});

	it('the sink’s paste of multi-line text lands after the last covered row in one step and selects the heads; Ctrl+Z gives the selection back', async () => {
		// Mutation caught: the text branch anchoring after the head instead of the last covered row;
		// the step restoring the pasted ids instead of the selection the paste began with; the heads
		// left unselected; the lines not read as Markdown (the list mark pasted as characters).
		let a = '';
		let b = '';
		const ed = setup((model) => {
			[a] = model.insert({}, [{ type: 'p', html: 'one', indent: 0 }]);
			[b] = model.insert({ after: a }, [{ type: 'p', html: 'two', indent: 0 }]);
			model.insert({ after: b }, [{ type: 'p', html: 'three', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(a), 0);
		await user.keyboard('{Escape}');
		await user.keyboard('{Shift>}{ArrowDown}{/Shift}');
		expect(selected(ed)).toEqual([a, b]);
		const sink = document.querySelector<HTMLTextAreaElement>('.sel-sink');
		if (sink === null) throw new Error('no sink');
		const event = fire(sink, textDt('X\n- list'));
		expect(event.defaultPrevented).toBe(true);
		await tick();
		expect(shape(ed.model)).toEqual([
			['p', 'one', 0],
			['p', 'two', 0],
			['p', 'X', 0],
			['bullet', 'list', 0],
			['p', 'three', 0]
		]);
		expect(selected(ed)).toEqual([idOf(ed, 'X'), idOf(ed, 'list')]);
		await user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() =>
			expect(shape(ed.model)).toEqual([['p', 'one', 0], ['p', 'two', 0], ['p', 'three', 0]])
		);
		expect(selected(ed)).toEqual([a, b]);
	});

	it('the sink’s paste of one line becomes one paragraph the same way', async () => {
		// Mutation caught: the one-line clipboard refused (no paragraph at all); it going inline into
		// the sink’s own text instead of the page.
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
		const sink = document.querySelector<HTMLTextAreaElement>('.sel-sink');
		if (sink === null) throw new Error('no sink');
		fire(sink, textDt('Solo'));
		await tick();
		expect(shape(ed.model)).toEqual([
			['p', 'one', 0],
			['p', 'Solo', 0],
			['p', 'two', 0]
		]);
		expect(selected(ed)).toEqual([idOf(ed, 'Solo')]);
		expect(b).not.toBe('');
	});
});
