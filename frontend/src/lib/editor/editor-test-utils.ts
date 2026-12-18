/**
 * The harness the editor's browser tests share: a page mounted over a real `PageModel` and `PageUndo`,
 * the handles a test reaches through, and the `pinned` contract — the four things every changing key
 * pins (the blocks after the key, the caret, one `Ctrl+Z` restoring both, `Ctrl+Shift+Z` re-applying).
 * It is `keys.browser.test.ts`'s harness, moved here verbatim so the chords' tests drive the same
 * real-Chromium editor.
 */

import { userEvent } from 'vitest/browser';
import { afterEach, expect, vi } from 'vitest';
import * as Y from 'yjs';
import { mount, tick, unmount } from 'svelte';

import PageEditor from './PageEditor.svelte';
import { caretOffset, setCaret } from './caret';
import { PageModel } from './model/page';
import { PageUndo } from './model/undo';

/** An update from the server carries any origin but `LOCAL`; this stands for the peer. */
const REMOTE = Symbol('titus.test.remote');

/** Brings `into` up to date with `from`, as the server would, under a non-local origin. */
export function syncInto(from: Y.Doc, into: Y.Doc): void {
	Y.applyUpdate(into, Y.encodeStateAsUpdate(from, Y.encodeStateVector(into)), REMOTE);
}

/**
 * A page, the editor over it, and the handles a test reaches through — as in
 * `PageEditor.browser.test.ts`, whose copies stay where they are. `prepare` shapes the page BEFORE
 * `PageUndo` exists, so a test that wants an empty undo stack builds its blocks there.
 */
export function mountEditor(prepare?: (model: PageModel) => void): {
	doc: Y.Doc;
	model: PageModel;
	undo: PageUndo;
	container: HTMLElement;
	app: ReturnType<typeof mount>;
	txt: (id: string) => HTMLElement;
	title: () => HTMLElement;
} {
	const doc = new Y.Doc();
	const model = new PageModel(doc);
	prepare?.(model);
	const undo = new PageUndo(model);
	const container = document.createElement('div');
	document.body.append(container);
	const app = mount(PageEditor, { target: container, props: { model, undo, pageId: 'page-1' } });
	return {
		doc,
		model,
		undo,
		container,
		app,
		txt: (id) => {
			const el = container.querySelector<HTMLElement>(`.blk[data-id="${id}"] .txt`);
			if (el === null) throw new Error(`no editable for ${id}`);
			return el;
		},
		title: () => {
			const el = container.querySelector<HTMLElement>('[data-edit="title"]');
			if (el === null) throw new Error('no title');
			return el;
		}
	};
}

export type Editor = ReturnType<typeof mountEditor>;

const open: Editor[] = [];

export function setup(prepare?: (model: PageModel) => void): Editor {
	const ed = mountEditor(prepare);
	open.push(ed);
	return ed;
}

afterEach(() => {
	document.getSelection()?.removeAllRanges();
	while (open.length > 0) {
		const ed = open.pop() as Editor;
		void unmount(ed.app);
		ed.undo.destroy();
		ed.doc.destroy();
		ed.container.remove();
	}
});

/** The page as a test asserts it: every live block as `(type, html-or-text, indent)`, in page order. */
export function shape(model: PageModel): Array<[string, string, number]> {
	return model.blocks().map((b) => [b.type, b.html ?? b.text ?? '', b.indent]);
}

/** Where the caret is: the `data-edit` key of the focused editable and its plain-text offset; `['', 0]`
 * when no editable holds it. */
export function caretState(): [string, number] {
	const el = document.activeElement;
	if (!(el instanceof HTMLElement)) return ['', 0];
	return [el.getAttribute('data-edit') ?? '', caretOffset(el)];
}

/** Focus an editable with the caret pinned at a plain-text offset (a click's own caret lands wherever
 * the line has room for it). */
export async function focusAt(
	user: ReturnType<typeof userEvent.setup>,
	el: HTMLElement,
	offset: number
) {
	await user.click(el);
	setCaret(el, offset);
}

/**
 * The four-part contract, run right after the key: the page is `becomes` with the caret at `caretTo`;
 * ONE `Ctrl+Z` takes the blocks and the caret back exactly as `was` recorded them; `Ctrl+Shift+Z`
 * re-applies the change. A step that removed the caret's own block leaves the caret wherever the
 * restore could not reach — only the re-applied page is asserted after the redo.
 */
export async function pinned(
	ed: Editor,
	user: ReturnType<typeof userEvent.setup>,
	was: { blocks: Array<[string, string, number]>; caret: [string, number] },
	becomes: Array<[string, string, number]>,
	caretTo: [string, number]
): Promise<void> {
	await tick();
	expect(shape(ed.model)).toEqual(becomes);
	expect(caretState()).toEqual(caretTo);
	await user.keyboard('{Control>}z{/Control}');
	await vi.waitFor(() => expect(shape(ed.model)).toEqual(was.blocks));
	expect(caretState()).toEqual(was.caret);
	await user.keyboard('{Control>}{Shift>}z{/Shift}{/Control}');
	await vi.waitFor(() => expect(shape(ed.model)).toEqual(becomes));
}

/** The state to hand `pinned` as `was`. */
export function state(ed: Editor): {
	blocks: Array<[string, string, number]>;
	caret: [string, number];
} {
	return { blocks: shape(ed.model), caret: caretState() };
}
