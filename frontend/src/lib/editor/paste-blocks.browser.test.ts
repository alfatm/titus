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
import * as m from '#lib/paraglide/messages.js';
import { caretState, focusAt, setup, shape, type Editor } from './editor-test-utils';
import type { NewBlock } from './model/schema';
import { PASTE_MAX_BYTES, pasteTooLarge } from './paste-blocks';
import { cellKey } from './table-cell';

// A refused paste answers with the toast: the queue stands in as a spy, as in `link.browser.test.ts`;
// the real module still backs every other export.
const toastSpy = vi.hoisted(() => vi.fn());
vi.mock('#lib/ui/toast.svelte', async (importOriginal) => {
	const actual = await importOriginal<typeof import('#lib/ui/toast.svelte')>();
	return { ...actual, toast: toastSpy };
});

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

	it('a one-line paste is an undo step of its own: one Ctrl+Z takes back the paste, the next the typing before it', async () => {
		// Mutation caught: a one-line paste written as a keystroke — the single paragraph typed by `insertHTML` — joining
		// the typing run before it (one Ctrl+Z taking both) or the typing after it. The browser's own paste is held in
		// `comment-text.browser.test.ts`, the one file that uses the real clipboard.
		let a = '';
		const ed = setup((model) => {
			[a] = model.insert({}, [{ type: 'p', html: 'ab', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		const ctrlZ = (): Promise<void> => user.keyboard('{Control>}z{/Control}');

		// the single paragraph of another app's HTML, typed in by `insertHTML`
		await focusAt(user, ed.txt(a), 2);
		await user.keyboard('c');
		fire(ed.txt(a), htmlDt('<p>XY</p>'));
		await expect.poll(() => ed.model.block(a)?.html).toBe('abcXY');
		await user.keyboard('d');
		await expect.poll(() => ed.model.block(a)?.html).toBe('abcXYd');
		await ctrlZ();
		await expect.poll(() => ed.model.block(a)?.html).toBe('abcXY');
		await ctrlZ();
		await expect.poll(() => ed.model.block(a)?.html).toBe('abc');
		await ctrlZ();
		await expect.poll(() => ed.model.block(a)?.html).toBe('ab');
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

/** A clipboard holding HTML only, as a spreadsheet's copy without its text would. */
function htmlDt(html: string): DataTransfer {
	const dt = new DataTransfer();
	dt.setData('text/html', html);
	return dt;
}

/** An HTML table of `rows` × `cols` cells, each holding `cell`. */
function htmlTable(rows: number, cols: number, cell: string): string {
	const row = `<tr>${`<td>${cell}</td>`.repeat(cols)}</tr>`;
	return `<table>${row.repeat(rows)}</table>`;
}

/** The `data-edit` key of table `id`'s first cell. */
function firstCell(ed: Editor, id: string): string {
	const table = ed.model.block(id)?.table;
	const row = table?.rows[0];
	const col = table?.cols[0];
	if (row === undefined || col === undefined) throw new Error(`no cell in ${id}`);
	return cellKey(id, row.id, col.id);
}

/** The id of the page's only table. */
function tableId(ed: Editor): string {
	const t = ed.model.blocks().find((b) => b.type === 'table');
	if (t === undefined) throw new Error('no table');
	return t.id;
}

describe('a paste ending with a table, and the 1 MiB bound', () => {
	it('an HTML table pasted into an empty paragraph puts the caret in its first cell', async () => {
		// Mutation caught: the table branch keeping a null caret (the caret nowhere after the paste).
		let a = '';
		const ed = setup((model) => {
			[a] = model.insert({}, [{ type: 'p', html: '', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(a), 0);
		const event = fire(ed.txt(a), htmlDt(htmlTable(2, 2, 'v')));
		expect(event.defaultPrevented).toBe(true);
		await tick();
		expect(ed.model.blocks().map((b) => b.type)).toEqual(['table']);
		const t = tableId(ed);
		await vi.waitFor(() => expect(caretState()).toEqual([firstCell(ed, t), 0]));
	});

	it('Markdown text ending with a pipe table pasted at a text’s end puts the caret in the table’s first cell; with text after the caret it stays at that text', async () => {
		// Mutation caught: the non-rich tail branch left at null (no caret after the table); every
		// paste's caret moved into a table (the paragraph made of `cd` losing it).
		const md = 'x\n\n| a | b |\n|---|---|\n| 1 | 2 |';
		{
			let a = '';
			const ed = setup((model) => {
				[a] = model.insert({}, [{ type: 'p', html: 'ab', indent: 0 }]);
			});
			const user = userEvent.setup();
			await tick();
			await focusAt(user, ed.txt(a), 2);
			fire(ed.txt(a), textDt(md));
			await tick();
			expect(ed.model.blocks().map((b) => [b.type, b.html ?? ''])).toEqual([['p', 'abx'], ['table', '']]);
			const t = tableId(ed);
			await vi.waitFor(() => expect(caretState()).toEqual([firstCell(ed, t), 0]));
		}
		{
			let a = '';
			const ed = setup((model) => {
				[a] = model.insert({}, [{ type: 'p', html: 'abcd', indent: 0 }]);
			});
			const user = userEvent.setup();
			await tick();
			await focusAt(user, ed.txt(a), 2);
			fire(ed.txt(a), textDt(md));
			await tick();
			expect(ed.model.blocks().map((b) => [b.type, b.html ?? ''])).toEqual([['p', 'abx'], ['table', ''], ['p', 'cd']]);
			await vi.waitFor(() => expect(caretState()).toEqual([idOf(ed, 'cd'), 0]));
		}
	});

	it('a one-line text past 1 MiB is refused whole with a message', async () => {
		// Mutation caught: no text check (the browser's paste going through: not prevented, no toast); a
		// check in characters instead of bytes (the two-byte text, under the limit in characters, going
		// through); `>=` for `>` (a text of exactly the limit refused).
		toastSpy.mockClear();
		let a = '';
		const ed = setup((model) => {
			[a] = model.insert({}, [{ type: 'p', html: 'abcd', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(a), 2);
		const ascii = fire(ed.txt(a), textDt('a'.repeat(PASTE_MAX_BYTES + 1)));
		expect(ascii.defaultPrevented).toBe(true);
		const wide = fire(ed.txt(a), textDt('é'.repeat(PASTE_MAX_BYTES / 2 + 1)));
		expect(wide.defaultPrevented).toBe(true);
		await tick();
		expect(shape(ed.model)).toEqual([['p', 'abcd', 0]]);
		expect(toastSpy.mock.calls).toEqual([[m.toast_paste_too_large()], [m.toast_paste_too_large()]]);
		expect(ed.undo.undo()).toBeUndefined();
		const exact = fire(ed.txt(a), textDt('é'.repeat(PASTE_MAX_BYTES / 2)));
		expect(exact.defaultPrevented).toBe(false); // one line within the limit: the browser's paste
		expect(toastSpy).toHaveBeenCalledTimes(2);
	});

	it('a paste into a code block is measured as code stores it, escaped', async () => {
		// Mutation caught: a code paste measured by its plain text (a text of `<` under the limit in characters, past it
		// escaped as `&lt;`, going through as an edit the provider refuses); a newline not counted as its `<br>`.
		toastSpy.mockClear();
		let c = '';
		const ed = setup((model) => {
			[c] = model.insert({}, [{ type: 'code', text: 'x', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(c), 1);
		const fifth = Math.floor(PASTE_MAX_BYTES / 4) + 1;
		expect(fire(ed.txt(c), textDt('<'.repeat(fifth))).defaultPrevented).toBe(true);
		expect(fire(ed.txt(c), textDt('\n'.repeat(fifth))).defaultPrevented).toBe(true);
		expect(fire(ed.txt(c), textDt('<'.repeat(fifth - 2))).defaultPrevented).toBe(false);
		await tick();
		expect(toastSpy.mock.calls).toEqual([[m.toast_paste_too_large()], [m.toast_paste_too_large()]]);
	});

	it('a one-line paste the browser types is measured as stored: formatting and addresses count, a page’s styles do not', async () => {
		// Mutations caught: the browser's own paste measured by its plain text (a few letters with a long address going
		// through, an edit the provider refuses); a caption's paste not measured; the HTML measured before the
		// sanitiser (the styles a page's copy carries counted, a paste that fits refused).
		toastSpy.mockClear();
		const PNG =
			'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
		let a = '';
		let img = '';
		const ed = setup((model) => {
			[a, img] = model.insert({}, [
				{ type: 'p', html: 'abcd', indent: 0 },
				{ type: 'image', html: 'cap', src: PNG, indent: 0 }
			]);
		});
		const user = userEvent.setup();
		await tick();
		/** A clipboard as a page writes it: its HTML read as plain text (`white-space: pre-wrap`), so one line is the
		 * browser's to type. */
		const asPage = (html: string, text: string): DataTransfer => {
			const dt = textDt(text);
			dt.setData('text/html', `<span style="white-space: pre-wrap;">${html}</span>`);
			return dt;
		};
		const long = `<a href="https://x.y/${'a'.repeat(PASTE_MAX_BYTES)}">link</a>`;
		const styled = `<span style="color: red; font-family: ${'x'.repeat(PASTE_MAX_BYTES)}">link</span>`;
		await focusAt(user, ed.txt(a), 2);
		expect(fire(ed.txt(a), asPage(long, 'link')).defaultPrevented).toBe(true);
		expect(fire(ed.txt(a), asPage(styled, 'link')).defaultPrevented).toBe(false);
		await focusAt(user, ed.txt(img), 1);
		expect(fire(ed.txt(img), asPage(long, 'link')).defaultPrevented).toBe(true);
		expect(fire(ed.txt(img), asPage(styled, 'link')).defaultPrevented).toBe(false);
		await tick();
		expect(ed.model.block(a)?.html).toBe('abcd');
		expect(ed.model.block(img)?.html).toBe('cap');
		expect(toastSpy.mock.calls).toEqual([[m.toast_paste_too_large()], [m.toast_paste_too_large()]]);
	});

	it('an HTML table of 1000 × 60 cells refused whole, one of 10 × 3 pasted', { timeout: 60_000 }, async () => {
		// Mutation caught: the trial skipped for foreign blocks (the huge table placed, no toast); the
		// check run after the step (the page changed, a step on the undo stack).
		toastSpy.mockClear();
		let a = '';
		const ed = setup((model) => {
			[a] = model.insert({}, [{ type: 'p', html: '', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(a), 0);
		const big = fire(ed.txt(a), htmlDt(htmlTable(1000, 60, 'x'.repeat(20))));
		expect(big.defaultPrevented).toBe(true);
		await tick();
		expect(shape(ed.model)).toEqual([['p', '', 0]]);
		expect(ed.undo.undo()).toBeUndefined();
		expect(toastSpy.mock.calls).toEqual([[m.toast_paste_too_large()]]);
		const small = fire(ed.txt(a), htmlDt(htmlTable(10, 3, 'x'.repeat(20))));
		expect(small.defaultPrevented).toBe(true);
		await tick();
		expect(ed.model.blocks().map((b) => b.type)).toEqual(['table']);
		const t = tableId(ed);
		expect(ed.model.block(t)?.table?.rows.length).toBe(10);
		await vi.waitFor(() => expect(caretState()).toEqual([firstCell(ed, t), 0]));
		expect(toastSpy).toHaveBeenCalledTimes(1);
	});

	it('pasteTooLarge answers false for blocks the model refuses and for a small paste', () => {
		// Mutation caught: an inverted check (the small paste refused); the trial doc measuring nothing
		// (the paragraph of the limit's size let through); the refused table measured as if placed.
		const refused: NewBlock = {
			type: 'table',
			indent: 0,
			table: { cols: [{}], rows: Array.from({ length: 1001 }, () => ({ cells: [{ html: 'x'.repeat(2000) }] })) }
		};
		expect(pasteTooLarge([refused])).toBe(false);
		expect(pasteTooLarge([{ type: 'p', indent: 0, html: 'one' }])).toBe(false);
		expect(pasteTooLarge([{ type: 'p', indent: 0, html: 'x'.repeat(PASTE_MAX_BYTES) }])).toBe(true);
		// Mutation caught: `extra` left out of the sum (a small paste beside a block's text at the limit let through).
		expect(pasteTooLarge([{ type: 'p', indent: 0, html: 'one' }], PASTE_MAX_BYTES - 1024)).toBe(false);
		expect(pasteTooLarge([{ type: 'p', indent: 0, html: 'one' }], PASTE_MAX_BYTES)).toBe(true);
	});

	it('blocks that fit alone but not with the text of the block they join are refused whole, with one message', async () => {
		// Mutation caught: the joined block's text left out of the check (the paste placed: an edit the provider
		// refuses, the page no longer saving); the refusal of the one measurement left untold (no message).
		toastSpy.mockClear();
		const half = Math.floor(PASTE_MAX_BYTES / 2) + 1024;
		let big = '';
		let small = '';
		const ed = setup((model) => {
			[big, small] = model.insert({}, [
				{ type: 'p', html: 'a'.repeat(half), indent: 0 },
				{ type: 'p', html: 'ab', indent: 0 }
			]);
		});
		const user = userEvent.setup();
		await tick();
		const paste = `${'x'.repeat(half)}\ny`;
		await focusAt(user, ed.txt(big), 2);
		const refused = fire(ed.txt(big), textDt(paste));
		expect(refused.defaultPrevented).toBe(true);
		await tick();
		expect(ed.model.blocks().map((b) => b.id)).toEqual([big, small]);
		expect(ed.model.block(big)?.html).toBe('a'.repeat(half));
		expect(ed.undo.undo()).toBeUndefined();
		expect(toastSpy.mock.calls).toEqual([[m.toast_paste_too_large()]]);
		// the same paste beside a short text goes in
		await focusAt(user, ed.txt(small), 1);
		fire(ed.txt(small), textDt(paste));
		await expect.poll(() => ed.model.blocks().length).toBe(3);
		expect(ed.model.block(small)?.html).toBe(`a${'x'.repeat(half)}`);
		expect(toastSpy).toHaveBeenCalledTimes(1);
	});
});

describe('a paste into the title', () => {
	it('takes the text as one line, the whitespace around each line break folded into one space', async () => {
		// Mutation caught: only the line break replaced (`a  \n  b` landing as `a    b`); the paste left to the browser.
		const ed = setup();
		const user = userEvent.setup();
		await tick();
		const title = ed.title();
		await user.click(title);
		const event = fire(title, textDt('one \t\r\n  two\nthree'));
		expect(event.defaultPrevented).toBe(true);
		await tick();
		expect(ed.model.title()).toBe('one two three');
	});

	it('refuses a text past one edit’s bytes whole, with the blocks’ paste message', async () => {
		// Mutation caught: no size check in the title (the text going in, an update the provider refuses); another
		// message than the blocks' paste uses; a text within the limit refused.
		toastSpy.mockClear();
		const ed = setup();
		const user = userEvent.setup();
		await tick();
		const title = ed.title();
		await user.click(title);
		const big = fire(title, textDt('é'.repeat(PASTE_MAX_BYTES / 2 + 1)));
		expect(big.defaultPrevented).toBe(true);
		await tick();
		expect(ed.model.title()).toBe('');
		expect(toastSpy.mock.calls).toEqual([[m.toast_paste_too_large()]]);
		fire(title, textDt('fits'));
		await tick();
		expect(ed.model.title()).toBe('fits');
		expect(toastSpy).toHaveBeenCalledTimes(1);
	});
});
