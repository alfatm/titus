/**
 * The code block's copy and wrap tools in real Chromium (`code-tools.ts`, `Block.svelte`, the block menu's
 * *Code* section): *Copy* writes the block's text with its newlines through `navigator.clipboard.writeText`
 * and holds the button at *Copied ✓*; *Wrap* flips the block's `wrap` as one undo step and a second click
 * clears it; a press on either tool keeps the caret in the code; a read-only editor keeps *Copy* and drops
 * *Wrap*; and the block menu carries the two rows over a code block only. Each test names in a comment the
 * mutation it catches.
 */
import { userEvent } from 'vitest/browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { mount, tick, unmount } from 'svelte';

import '../../app.css';
import * as m from '#lib/paraglide/messages.js';
import { isRow } from '#lib/ui/menu';
import type { MenuEntry, MenuItemData } from '#lib/ui/menu';
import type { ActionCtx } from './block-actions';
import { blockMenuEntries } from './block-menu';
import { focusAt, setup } from './editor-test-utils';
import type { Editor } from './editor-test-utils';
import PageEditor from './PageEditor.svelte';
import { PageModel } from './model/page';
import { PageUndo } from './model/undo';
import type { EditorNav } from './nav';

const CODE_TEXT = 'a = 1\nb = 2';
const ids = { code: '', p: '' };

/** A page of one code block `a = 1\nb = 2` and one paragraph; the ids land in `ids`. */
function codePage(wrap = false): Editor {
	return setup((model) => {
		[ids.code] = model.insert({}, [{ type: 'code', text: CODE_TEXT, indent: 0, ...(wrap ? { wrap: true } : {}) }]);
		[ids.p] = model.insert({ after: ids.code }, [{ type: 'p', html: 'A', indent: 0 }]);
	});
}

/** The block's row, its `.txt` and its tool buttons, in markup order (copy, then wrap). */
function row(ed: Editor, id = ids.code): HTMLElement {
	const el = ed.container.querySelector<HTMLElement>(`.blk[data-id="${id}"]`);
	if (el === null) throw new Error(`no row for ${id}`);
	return el;
}
function tools(ed: Editor, id = ids.code): HTMLElement[] {
	return [...row(ed, id).querySelectorAll<HTMLElement>('.code-tools button')];
}

/** The read-only editor over the same code block; `mountEditor` takes no `readonly`. */
function readonlyPage(): { container: HTMLElement; app: ReturnType<typeof mount>; undo: PageUndo; doc: Y.Doc } {
	const doc = new Y.Doc();
	const model = new PageModel(doc);
	[ids.code] = model.insert({}, [{ type: 'code', text: CODE_TEXT, indent: 0 }]);
	const undo = new PageUndo(model);
	const container = document.createElement('div');
	document.body.append(container);
	const app = mount(PageEditor, { target: container, props: { model, undo, pageId: 'page-1', readonly: true } });
	return { container, app, undo, doc };
}

/** A menu row drawn with `label`, or null. */
function menuRow(entries: MenuEntry[], label: string): MenuItemData | null {
	for (const entry of entries) {
		if (isRow(entry) && entry.label === label) return entry;
	}
	return null;
}

const roOpen: ReturnType<typeof readonlyPage>[] = [];

afterEach(() => {
	vi.restoreAllMocks();
	while (roOpen.length > 0) {
		const ed = roOpen.pop() as ReturnType<typeof readonlyPage>;
		void unmount(ed.app);
		ed.undo.destroy();
		ed.doc.destroy();
		ed.container.remove();
	}
});

describe('the code block’s copy and wrap tools', () => {
	it('Copy writes the block’s text with its newlines to the clipboard and the label turns to Copied ✓', async () => {
		// Mutation caught: the text copied flattened to one line or empty; the fallback branch taken in a
		// browser that has the clipboard; the label never switching to *Copied ✓* or the `done` class missing.
		const ed = codePage();
		await tick();
		const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
		const user = userEvent.setup();
		await user.click(tools(ed)[0]);
		expect(writeText).toHaveBeenCalledWith(CODE_TEXT);
		const copy = tools(ed)[0];
		await expect.poll(() => copy.textContent?.trim()).toBe(m.code_copied());
		expect(copy.classList.contains('done')).toBe(true);
	});

	it('a copy the browser refuses leaves the button at Copy', async () => {
		// Mutation caught: the label turned to *Copied ✓* at the press, whatever the copy's outcome.
		const ed = codePage();
		await tick();
		vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('refused'));
		const execCommand = vi.spyOn(document, 'execCommand').mockReturnValue(false);
		await userEvent.setup().click(tools(ed)[0]);
		await expect.poll(() => execCommand.mock.calls.length).toBe(1);
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(tools(ed)[0].textContent?.trim()).toBe(m.code_copy());
	});

	it('Wrap sets the flag as ONE undo step, and a second click clears it', async () => {
		// Mutation caught: the flip written outside `structural` (Ctrl+Z takes something else back, or
		// nothing); the second click setting `wrap` again instead of deleting the field; the row's `.wrap`
		// class not following the flag.
		const ed = codePage();
		await tick();
		const user = userEvent.setup();
		const wrapBtn = () => tools(ed)[1];
		expect(wrapBtn().getAttribute('aria-pressed')).toBeNull();
		await user.click(wrapBtn());
		await vi.waitFor(() => expect(ed.model.block(ids.code)?.wrap).toBe(true));
		expect(row(ed).classList.contains('wrap')).toBe(true);
		expect(wrapBtn().classList.contains('on')).toBe(true);
		expect(wrapBtn().getAttribute('aria-pressed')).toBe('true');
		await user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() => expect(ed.model.block(ids.code)?.wrap).toBeUndefined());
		expect(row(ed).classList.contains('wrap')).toBe(false);
		await user.click(wrapBtn());
		await vi.waitFor(() => expect(ed.model.block(ids.code)?.wrap).toBe(true));
		await user.click(wrapBtn());
		await vi.waitFor(() => expect(ed.model.block(ids.code)?.wrap).toBeUndefined());
	});

	it('a press on a tool leaves the caret in the code', async () => {
		// Mutation caught: `keepCaret` dropped from a tool's `onmousedown` — the press moves the selection
		// to the button (or onto the toast the copy raises) and the block's undo caret is lost.
		const ed = codePage();
		await tick();
		const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
		const user = userEvent.setup();
		const txt = ed.txt(ids.code);
		await focusAt(user, txt, 3);
		await user.click(tools(ed)[0]);
		expect(writeText).toHaveBeenCalledWith(CODE_TEXT);
		const anchor = document.getSelection()?.anchorNode ?? null;
		expect(anchor !== null && txt.contains(anchor)).toBe(true);
	});

	it('in a read-only editor Copy stands and Wrap does not', async () => {
		// Mutation caught: the wrap button rendered in read-only too; the copy button dropped with `readonly`
		// (reading a page's code is allowed everywhere).
		const ed = readonlyPage();
		roOpen.push(ed);
		await tick();
		const buttons = [...ed.container.querySelectorAll<HTMLElement>(`.blk[data-id="${ids.code}"] .code-tools button`)];
		expect(buttons).toHaveLength(1);
		expect(buttons[0].textContent?.trim()).toBe(m.code_copy());
	});

	it('the block menu holds Copy code and Wrap lines over a code block — checked while on — and neither over a paragraph', () => {
		// Mutation caught: the rows leaking to a paragraph; the wrap row checked always or never; the copy
		// row wired to the wrong block.
		const ed = codePage(true);
		const nav: EditorNav = {
			pageId: 'P',
			ops: null,
			alive: () => true,
			neighbor: () => undefined,
			el: () => undefined,
			focus: () => {}
		};
		const ctx: ActionCtx = { model: ed.model, undo: ed.undo, nav };
		const entries = blockMenuEntries(ctx, [ids.code], 'P', null);
		const copy = menuRow(entries, m.code_copy_row());
		const wrap = menuRow(entries, m.code_wrap_row());
		expect(copy).not.toBeNull();
		expect(wrap).not.toBeNull();
		expect(wrap?.checked).toBe(true);
		ed.model.set(ids.code, { wrap: false });
		expect(menuRow(blockMenuEntries(ctx, [ids.code], 'P', null), m.code_wrap_row())?.checked).toBe(false);
		const overP = blockMenuEntries(ctx, [ids.p], 'P', null);
		expect(menuRow(overP, m.code_copy_row())).toBeNull();
		expect(menuRow(overP, m.code_wrap_row())).toBeNull();
	});

	it('over a Mermaid code block the menu holds its three views, *Both* checked until one is chosen; each pick is one undo step', () => {
		// Mutation caught: the view rows offered over a plain code block; the default view not checked; a row writing the
		// wrong view, or the change outside an undo step.
		const ed = codePage();
		const nav: EditorNav = {
			pageId: 'P',
			ops: null,
			alive: () => true,
			neighbor: () => undefined,
			el: () => undefined,
			focus: () => {}
		};
		const ctx: ActionCtx = { model: ed.model, undo: ed.undo, nav };
		expect(menuRow(blockMenuEntries(ctx, [ids.code], 'P', null), m.mermaid_row_split())).toBeNull();
		ed.model.set(ids.code, { lang: 'mermaid' });
		const entries = blockMenuEntries(ctx, [ids.code], 'P', null);
		expect(menuRow(entries, m.mermaid_row_split())?.checked).toBe(true);
		expect(menuRow(entries, m.mermaid_row_code())?.checked).toBe(false);
		menuRow(entries, m.mermaid_row_diagram())?.action?.();
		expect(ed.model.block(ids.code)?.mview).toBe('preview');
		expect(menuRow(blockMenuEntries(ctx, [ids.code], 'P', null), m.mermaid_row_diagram())?.checked).toBe(true);
		ed.undo.undo();
		expect(ed.model.block(ids.code)?.mview).toBeUndefined();
	});
});
