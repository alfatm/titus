/**
 * The click below the last block and the small editor behaviours of the lane, in real Chromium:
 * the plain page-area click that enters an empty last `p` or appends one (and what it never follows —
 * a rubber band, a readonly page), Enter on a selected page block, the caret Ctrl+Enter leaves in a
 * toggle, the title's paste, and Escape over a standing format bar. The rects, the band, the sink and
 * the bar exist only in a browser, which is why this file runs in the `browser` project
 * (`*.browser.test.ts`). Each test names in a comment the mutation it catches.
 */

import { userEvent } from 'vitest/browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mount, tick, unmount } from 'svelte';
import * as Y from 'yjs';

import '../../app.css';
import PageEditor from './PageEditor.svelte';
import { caretState, focusAt, setup, shape, state } from './editor-test-utils';
import type { Editor } from './editor-test-utils';
import { PageModel } from './model/page';
import { PageUndo } from './model/undo';

// The selected page block opens through `goto`; the spy stands in for the router.
const gotoStub = vi.hoisted(() => vi.fn());
vi.mock('$app/navigation', () => ({ goto: gotoStub }));

/** The editor's page element, and the column its rows stand in. */
function pageOf(ed: Editor): HTMLElement {
	const el = ed.container.querySelector<HTMLElement>('.page');
	if (el === null) throw new Error('no page');
	return el;
}
function blocksOf(ed: Editor): HTMLElement {
	const el = ed.container.querySelector<HTMLElement>('.blocks');
	if (el === null) throw new Error('no blocks');
	return el;
}

/** A point of the page's own area below the last row: its padding, under the rows' box. */
function below(ed: Editor): { el: HTMLElement; x: number; y: number } {
	const r = blocksOf(ed).getBoundingClientRect();
	return { el: pageOf(ed), x: r.left + 10, y: r.bottom + 20 };
}

/** The whole press-release-click on `el` at (`x`, `y`): the press the page's mousedown gate reads, the
 * release without a move (offidia's band rule lets the click stand) and the click itself. */
function clickAt(el: HTMLElement, x: number, y: number): void {
	el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y }));
	window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: x, clientY: y }));
	el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y }));
}

/** Only the click, as it follows a release that already happened (a band drag's). */
function clickOnly(el: HTMLElement, x: number, y: number): void {
	el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y }));
}

/** A primary press at (`x`, `y`) on `el`, and the pointer moves and releases the band way. */
function pressAt(el: HTMLElement, x: number, y: number): void {
	el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y }));
}
function dragTo(x: number, y: number): void {
	window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, buttons: 1, clientX: x, clientY: y }));
}
function releaseAt(x: number, y: number): void {
	window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: x, clientY: y }));
}

/** One macrotask, as the swallowed click's removal timer runs on. */
function settle(): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, 0));
}

/** The rows wearing `data-selected`, in page order. */
function selected(ed: Editor): string[] {
	return [...ed.container.querySelectorAll<HTMLElement>('.blk[data-selected]')].map((el) => el.getAttribute('data-id') ?? '');
}

/** The format bar in the document, null when it does not show. */
function fmtbar(): HTMLElement | null {
	return document.querySelector('.fmtbar');
}

// A read-only editor of the lane's own (the history preview's shape): `setup` only mounts live ones.
const previews: Array<{ app: ReturnType<typeof mount>; undo: PageUndo; doc: Y.Doc; container: HTMLElement }> = [];

function mountReadonly(model: PageModel): HTMLElement {
	const undo = new PageUndo(model);
	const container = document.createElement('div');
	document.body.append(container);
	const app = mount(PageEditor, { target: container, props: { model, undo, pageId: 'page-1', readonly: true } });
	previews.push({ app, undo, doc: model.doc, container });
	return container;
}

afterEach(() => {
	gotoStub.mockClear();
	while (previews.length > 0) {
		const e = previews.pop() as (typeof previews)[number];
		void unmount(e.app);
		e.undo.destroy();
		e.doc.destroy();
		e.container.remove();
	}
});

describe('the click below the last block', () => {
	it('below the last row appends a p and focuses it; one Ctrl+Z takes it back', async () => {
		// Mutation caught: the append run outside `undo.structural` (the Ctrl+Z would leave the empty
		// `p` standing), the caret left out of the new block, or the step anchored elsewhere so the
		// undo did not bring the old caret back.
		const ids: string[] = [];
		const ed = setup((model) => {
			for (const text of ['a', 'b']) ids.push(model.insert({}, [{ type: 'p', html: text, indent: 0 }])[0] ?? '');
		});
		const [, b] = ids;
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(b), 1);
		const was = state(ed);
		const point = below(ed);
		clickAt(point.el, point.x, point.y);
		await tick();
		expect(shape(ed.model)).toEqual([
			['p', 'a', 0],
			['p', 'b', 0],
			['p', '', 0]
		]);
		const nb = ed.model.blocks()[2];
		expect(caretState()).toEqual([nb.id, 0]);
		await user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() => expect(shape(ed.model)).toEqual(was.blocks));
		expect(caretState()).toEqual(was.caret);
		await user.keyboard('{Control>}{Shift>}z{/Shift}{/Control}');
		await vi.waitFor(() =>
			expect(shape(ed.model)).toEqual([
				['p', 'a', 0],
				['p', 'b', 0],
				['p', '', 0]
			])
		);
	});

	it('with an empty unindented last p adds nothing: the caret goes into it', async () => {
		// Mutation caught: the empty-last-`p` rule dropped (a second empty row would stand), the caret
		// left where it was, or the focus recorded an undo step of its own.
		let b = '';
		const ed = setup((model) => {
			model.insert({}, [{ type: 'p', html: 'one', indent: 0 }]);
			[b] = model.insert({}, [{ type: 'p', html: '', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(ed.model.blocks()[0].id), 1);
		const point = below(ed);
		clickAt(point.el, point.x, point.y);
		await tick();
		expect(shape(ed.model)).toEqual([
			['p', 'one', 0],
			['p', '', 0]
		]);
		expect(caretState()).toEqual([b, 0]);
		expect(ed.undo.canUndo()).toBe(false);
	});

	it('an empty page gets its first p from a click below the title', async () => {
		// Mutation caught: the rule gated on a standing last block (an empty page would answer
		// nothing), or the page's zero-height rows box taken as “click is inside the rows”.
		const ed = setup();
		await tick();
		const point = below(ed);
		clickAt(point.el, point.x, point.y);
		await tick();
		expect(shape(ed.model)).toEqual([['p', '', 0]]);
		expect(caretState()).toEqual([ed.model.blocks()[0].id, 0]);
	});

	it('a click on a row, on the title, or after a rubber band adds nothing', async () => {
		// Mutation caught: the target test widened to any element (a click on a row would append), the
		// y test dropped (a click inside the rows would append), or the band's swallowed click reaching
		// the rule anyway.
		const ids: string[] = [];
		const ed = setup((model) => {
			for (const text of ['one', 'two']) ids.push(model.insert({}, [{ type: 'p', html: text, indent: 0 }])[0] ?? '');
		});
		await tick();
		const was = shape(ed.model);
		const row = ed.container.querySelector<HTMLElement>(`.blk[data-id="${CSS.escape(ids[1] ?? '')}"]`);
		if (row === null) throw new Error('no row');
		const rowBox = row.getBoundingClientRect();
		clickAt(row, rowBox.left + rowBox.width / 2, rowBox.top + rowBox.height / 2);
		clickAt(ed.title(), 4, 4);
		expect(shape(ed.model)).toEqual(was);
		const point = below(ed);
		pressAt(point.el, point.x, point.y);
		dragTo(point.x, ed.container.querySelector('.blk')?.getBoundingClientRect().top ?? 0);
		await tick();
		releaseAt(point.x, ed.container.querySelector('.blk')?.getBoundingClientRect().top ?? 0);
		clickOnly(point.el, point.x, point.y);
		await settle();
		await tick();
		expect(shape(ed.model)).toEqual(was);
	});

	it('a read-only page answers the click with nothing', async () => {
		// Mutation caught: the readonly gate dropped (the history preview would gain a block from a
		// click, writing through an editor that must never write).
		const doc = new Y.Doc();
		const model = new PageModel(doc);
		model.insert({}, [{ type: 'p', html: 'one', indent: 0 }]);
		const container = mountReadonly(model);
		await tick();
		const page = container.querySelector<HTMLElement>('.page');
		const rows = container.querySelector<HTMLElement>('.blocks');
		if (page === null || rows === null) throw new Error('no read-only page');
		const r = rows.getBoundingClientRect();
		clickAt(page, r.left + 10, r.bottom + 20);
		await tick();
		expect(shape(model)).toEqual([['p', 'one', 0]]);
	});
});

describe('Enter on a selected page block', () => {
	it('opens the page through goto; on a selected p it still puts the caret at the end', async () => {
		// Mutation caught: Enter focusing the page row's (nonexistent) editable instead of opening the
		// page, or the open branch reading the block's type off the wrong end and opening pages for
		// every kind.
		const ed = setup((model) => {
			model.insert({}, [{ type: 'page', page: 'p9', indent: 0 }, { type: 'p', html: 'x', indent: 0 }]);
		});
		const [pg, a] = ed.model.blocks().map((v) => v.id);
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(a), 0);
		await user.keyboard('{Escape}');
		expect(selected(ed)).toEqual([a]);
		await user.keyboard('{ArrowUp}');
		expect(selected(ed)).toEqual([pg]);
		await user.keyboard('{Enter}');
		await tick();
		expect(gotoStub).toHaveBeenCalledWith('/p/p9');
		gotoStub.mockClear();
		await focusAt(user, ed.txt(a), 0);
		await user.keyboard('{Escape}');
		await user.keyboard('{Enter}');
		await tick();
		expect(gotoStub).not.toHaveBeenCalled();
		expect(caretState()).toEqual([a, 1]);
	});
});

describe('Ctrl+Enter in a toggle', () => {
	it('puts the caret at the end of the toggle’s and the toggle heading’s text', async () => {
		// Mutation caught: the caret kept at its old offset (the mutation the row named), which on a
		// caret at 0 is worlds from the end.
		let t = '';
		let h = '';
		const ed = setup((model) => {
			[t] = model.insert({}, [{ type: 'toggle', html: 'fold', open: true, indent: 0 }]);
			[h] = model.insert({}, [{ type: 'h2', html: 'head', toggle: true, indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(t), 0);
		await user.keyboard('{Control>}{Enter}{/Control}');
		await tick();
		expect(ed.model.block(t)?.open).toBeFalsy();
		expect(caretState()).toEqual([t, 4]);
		await focusAt(user, ed.txt(h), 1);
		await user.keyboard('{Control>}{Enter}{/Control}');
		await tick();
		expect(ed.model.block(h)?.open).toBe(true);
		expect(caretState()).toEqual([h, 4]);
	});
});

describe('the title paste', () => {
	it('inserts the plain text with every whitespace-newline run collapsed to one space', async () => {
		// Mutation caught: the collapse regex anchored on a bare `\n` (the runs' spaces kept: `a   b`),
		// or the browser's own plaintext paste left standing (the model would store the breaks'
		// whitespace beside its own newline-to-space).
		const ed = setup();
		const user = userEvent.setup();
		await tick();
		await user.click(ed.title());
		const dt = new DataTransfer();
		dt.setData('text/plain', 'a\n  b\n\nc');
		ed.title().dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }));
		await vi.waitFor(() => expect(ed.model.title()).toBe('a b c'));
		expect(ed.title().textContent).toBe('a b c');
	});
});

describe('Escape over the format bar', () => {
	it('hides the bar: the Escape rule selects the block and the bar goes with the text selection', async () => {
		// Mutation caught: the Escape rule not reaching the block selection (the text selection — and
		// the bar with it — would stand), or `select` losing its `bar.clear()` so only the
		// `selectionchange` recompute hid it, too late to pin.
		let a = '';
		const ed = setup((model) => {
			[a] = model.insert({}, [{ type: 'p', html: 'abcd', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(a), 1);
		await user.keyboard('{Shift>}{ArrowRight}{ArrowRight}{/Shift}');
		await vi.waitFor(() => expect(fmtbar()).not.toBeNull());
		await user.keyboard('{Escape}');
		await vi.waitFor(() => expect(fmtbar()).toBeNull());
		expect(selected(ed)).toEqual([a]);
	});
});
