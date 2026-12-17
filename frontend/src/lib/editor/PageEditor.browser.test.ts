/**
 * The editor rendered in real Chromium: the caret, `contenteditable` editing and selection only exist in a
 * browser, which is why this file runs in the `browser` project (`*.browser.test.ts`). Each test names the
 * mutation it would catch.
 */

import { userEvent } from 'vitest/browser';
import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { mount, tick, unmount } from 'svelte';

import PageEditor from './PageEditor.svelte';
import { caretOffset, setCaret } from './caret';
import { PageModel } from './model/page';
import { PageUndo } from './model/undo';
import * as m from '#lib/paraglide/messages.js';

/** An update from the server carries any origin but `LOCAL`; this stands for the peer. */
const REMOTE = Symbol('titus.test.remote');

/** Brings `into` up to date with `from`, as the server would, under a non-local origin. */
function syncInto(from: Y.Doc, into: Y.Doc): void {
	Y.applyUpdate(into, Y.encodeStateAsUpdate(from, Y.encodeStateVector(into)), REMOTE);
}

/** A page, the editor over it, and the handles a test reaches through. */
function mountEditor(): {
	doc: Y.Doc;
	model: PageModel;
	undo: PageUndo;
	container: HTMLElement;
	/** The mounted component, kept so nothing can garbage-collect the tree mid-test. */
	app: ReturnType<typeof mount>;
	/** The `.blk` row of a block. */
	blk: (id: string) => HTMLElement;
	/** A block's `.txt` editable. */
	txt: (id: string) => HTMLElement;
	title: () => HTMLElement;
} {
	const doc = new Y.Doc();
	const model = new PageModel(doc);
	const undo = new PageUndo(model);
	const container = document.createElement('div');
	document.body.append(container);
	const app = mount(PageEditor, { target: container, props: { model, undo } });
	return {
		doc,
		model,
		undo,
		container,
		app,
		blk: (id) => {
			const el = container.querySelector<HTMLElement>(`.blk[data-id="${id}"]`);
			if (el === null) throw new Error(`no row for ${id}`);
			return el;
		},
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

const open: ReturnType<typeof mountEditor>[] = [];

function setup(): ReturnType<typeof mountEditor> {
	const ed = mountEditor();
	open.push(ed);
	return ed;
}

afterEach(() => {
	document.getSelection()?.removeAllRanges();
	while (open.length > 0) {
		const ed = open.pop() as (typeof open)[number];
		void unmount(ed.app);
		ed.undo.destroy();
		ed.doc.destroy();
		ed.container.remove();
	}
});

describe('rendering', () => {
	it('every v1 type renders its markup, and a closed toggle hides its deeper followers', async () => {
		// Mutation caught: a type rendered without its marker/glyph or hint (the type branch dropped), the
		// number label not cycling per indent level, the todo `done` class missing, the closed toggle's
		// subtree still painted, the divider without its `hr`, or a stored HTML string reaching the DOM
		// un-sanitised.
		const ed = setup();
		const [p, h1, bullet0, bullet1, n1, n1a, n1b, n2, todo, toggle, hidden, quote, callout, code, div, img, file, page] =
			ed.model.insert({}, [
				{ type: 'p', html: 'plain', indent: 0},
				{ type: 'h1', html: 'Head', indent: 0},
				{ type: 'bullet', html: 'zero', indent: 0},
				{ type: 'bullet', html: 'one', indent: 1 },
				{ type: 'number', html: 'first', indent: 0},
				{ type: 'number', html: 'sub one', indent: 1 },
				{ type: 'number', html: 'sub two', indent: 1 },
				{ type: 'number', html: 'second', indent: 0},
				{ type: 'todo', html: 'task', checked: true, indent: 0},
				{ type: 'toggle', html: 'closed', open: false, indent: 0},
				{ type: 'p', html: 'underneath', indent: 1 },
				{ type: 'quote', html: 'said', indent: 0},
				{ type: 'callout', html: 'note', indent: 0},
				{ type: 'code', text: 'let x = 1', lang: 'ts', indent: 0},
				{ type: 'divider', indent: 0},
				{ type: 'image', indent: 0},
				{ type: 'file', indent: 0},
				{ type: 'page', indent: 0}
			]);
		await tick();

		expect(ed.container.querySelectorAll('.blk')).toHaveLength(17); // the hidden p is not rendered
		expect(ed.container.querySelector(`.blk[data-id="${hidden}"]`)).toBeNull();

		expect(ed.blk(p).dataset.type).toBe('p');
		expect(ed.txt(p).getAttribute('data-ph')).toBe(m.editor_ph_paragraph());
		expect(ed.txt(p).getAttribute('contenteditable')).toBe('true');
		expect(ed.txt(p).textContent).toBe('plain');
		expect(ed.blk(h1).dataset.type).toBe('h1');
		expect(ed.txt(h1).textContent).toBe('Head');

		expect(ed.blk(bullet0).querySelector('.marker')?.textContent).toBe('•');
		expect(ed.blk(bullet1).querySelector('.marker')?.textContent).toBe('◦');
		expect(ed.blk(bullet1).getAttribute('style')).toContain('--indent: 1');

		expect(ed.blk(n1).querySelector('.marker')?.textContent).toBe('1.');
		expect(ed.blk(n1a).querySelector('.marker')?.textContent).toBe('a.');
		expect(ed.blk(n1b).querySelector('.marker')?.textContent).toBe('b.');
		expect(ed.blk(n2).querySelector('.marker')?.textContent).toBe('2.');

		const todoBlk = ed.blk(todo);
		expect(todoBlk.classList.contains('done')).toBe(true);
		expect((todoBlk.querySelector('input[type="checkbox"]') as HTMLInputElement).checked).toBe(true);

		expect(ed.blk(toggle).classList.contains('open')).toBe(false);
		expect(ed.blk(toggle).querySelector('.marker')).not.toBeNull();

		expect(ed.txt(quote).textContent).toBe('said');
		expect(ed.blk(callout).querySelector('.c-icon')?.textContent).toBe('💡');
		expect(ed.txt(callout).textContent).toBe('note');

		const codeBlk = ed.blk(code);
		expect(codeBlk.querySelector('.lang')?.textContent).toBe('ts');
		const codeTxt = ed.txt(code);
		expect(codeTxt.getAttribute('contenteditable')).toBe('plaintext-only');
		expect(codeTxt.getAttribute('spellcheck')).toBe('false');
		expect(codeTxt.textContent).toBe('let x = 1');

		expect(ed.blk(div).querySelector('.body > hr')).not.toBeNull();
		expect(ed.blk(img).textContent?.trim()).toBe(m.editor_hint_image());
		expect(ed.blk(file).textContent?.trim()).toBe(m.editor_hint_file());
		expect(ed.blk(page).textContent?.trim()).toBe(m.editor_hint_page());
	});

	it('an open toggle renders its deeper followers, and a remote close hides them again', async () => {
		// Mutation caught: `hideBelow` kept inverted (open toggles hiding, closed ones showing).
		const ed = setup();
		const [toggle, kid] = ed.model.insert({}, [
			{ type: 'toggle', html: 'head', open: true, indent: 0},
			{ type: 'p', html: 'kid', indent: 1 }
		]);
		await tick();
		expect(ed.container.querySelector(`.blk[data-id="${kid}"]`)).not.toBeNull();

		const peer = new Y.Doc();
		Y.applyUpdate(peer, Y.encodeStateAsUpdate(ed.doc));
		new PageModel(peer).set(toggle, { open: false });
		syncInto(peer, ed.doc);
		await tick();
		expect(ed.blk(toggle).classList.contains('open')).toBe(false);
		expect(ed.container.querySelector(`.blk[data-id="${kid}"]`)).toBeNull();
		peer.destroy();
	});
});

describe('typing', () => {
	it('a character typed into a rich block reaches the model’s html', async () => {
		// Mutation caught: the `input` handler reading `textContent` of a rich editable (formatting would
		// be lost), reading the wrong element, or never calling `PageUndo.typing`.
		const ed = setup();
		const user = userEvent.setup();
		const [id] = ed.model.insert({}, [{ type: 'p', html: 'ab', indent: 0}]);
		await tick();
		await user.click(ed.txt(id));
		await user.keyboard('c');
		await tick();
		expect(ed.model.block(id)?.html).toBe('abc');
	});

	it('a character typed into a code block reaches the model’s plain text', async () => {
		// Mutation caught: a code editable read as `innerHTML` (the text stored as markup) or the code
		// branch reading `html` instead of `text`.
		const ed = setup();
		const user = userEvent.setup();
		const [id] = ed.model.insert({}, [{ type: 'code', text: 'let a = 1', lang: 'ts', indent: 0}]);
		await tick();
		await user.click(ed.txt(id));
		await user.keyboard(';');
		await tick();
		expect(ed.model.block(id)?.text).toBe('let a = 1;');
	});

	it('the title: typing reaches the model, and undo takes it back with the caret', async () => {
		// Mutation caught: the title wired to `typing` (wrong undo run) instead of `typingTitle`, or the
		// undo’s restore not finding the `[data-edit="title"]` element.
		const ed = setup();
		const user = userEvent.setup();
		await tick();
		const title = ed.title();
		await user.click(title);
		await user.keyboard('Notes');
		await tick();
		expect(ed.model.title()).toBe('Notes');

		await user.keyboard('{Control>}z{/Control}');
		await tick();
		expect(ed.model.title()).toBe('');
		expect(caretOffset(title)).toBe(0);
	});

	it('bold and pasted markup end up sanitised in the model — no attribute survives', async () => {
		// Mutation caught: the editable’s raw `innerHTML` reaching the model without the sanitiser, so a
		// peer’s `style`/`onclick` survives in the stored string.
		const ed = setup();
		const user = userEvent.setup();
		const [id] = ed.model.insert({}, [{ type: 'p', html: 'abc', indent: 0}]);
		await tick();
		const el = ed.txt(id);
		await user.click(el);

		// Ctrl+B is left to the browser (offidia’s way): the native formatting command fires the same
		// `input` the keystroke would, and it reaches the model through the same path.
		const sel = document.getSelection();
		expect(sel).not.toBeNull();
		const range = document.createRange();
		range.selectNodeContents(el);
		sel?.removeAllRanges();
		sel?.addRange(range);
		document.execCommand('bold');
		await tick();
		let html = ed.model.block(id)?.html ?? '';
		expect(html.replace(/<\/?b>/g, '')).toBe('abc');
		expect(html).not.toMatch(/<span|style=|class=/);

		document.execCommand('insertHTML', false, '<b style="color:red" onclick="steal()">z</b>');
		await tick();
		html = ed.model.block(id)?.html ?? '';
		expect(html).toContain('z');
		expect(html).not.toContain('style');
		expect(html).not.toContain('onclick');
	});
});

describe('remote changes', () => {
	it('a peer inserting text before the caret keeps it after the same character', async () => {
		// Mutation caught: the caret restored to its raw offset (it would land after the inserted `X`
		// instead of after the `e` it was after) or reset to 0.
		const ed = setup();
		const user = userEvent.setup();
		const [id] = ed.model.insert({}, [{ type: 'p', html: 'hello', indent: 0}]);
		await tick();
		const el = ed.txt(id);
		await user.click(el);
		setCaret(el, 2); // after the `e` of "he|llo"

		const peer = new Y.Doc();
		Y.applyUpdate(peer, Y.encodeStateAsUpdate(ed.doc));
		new PageModel(peer).setText(id, 'Xhello');
		syncInto(peer, ed.doc);
		await tick();

		expect(ed.model.block(id)?.html).toBe('Xhello');
		expect(el.textContent).toBe('Xhello');
		expect(caretOffset(el)).toBe(3); // still after the `e`, which moved to make room for the X
		expect(document.activeElement).toBe(el);
		peer.destroy();
	});

	it('a peer editing another block leaves the focused block’s caret untouched', async () => {
		// Mutation caught: the remote refresh replacing every editable’s DOM (or focusing one), which
		// would steal or reset the caret in the block being typed in.
		const ed = setup();
		const user = userEvent.setup();
		const [a, b] = ed.model.insert({}, [{ type: 'p', html: 'aaa', indent: 0}, { type: 'p', html: 'bbb', indent: 0}]);
		await tick();
		const elA = ed.txt(a);
		await user.click(elA);
		setCaret(elA, 1);

		const peer = new Y.Doc();
		Y.applyUpdate(peer, Y.encodeStateAsUpdate(ed.doc));
		new PageModel(peer).setText(b, 'Zbbb');
		syncInto(peer, ed.doc);
		await tick();

		expect(ed.txt(b).textContent).toBe('Zbbb');
		expect(elA.textContent).toBe('aaa');
		expect(caretOffset(elA)).toBe(1);
		expect(document.activeElement).toBe(elA);
		peer.destroy();
	});
});

describe('undo and redo', () => {
	it('undo after typing restores the text with the caret where it was, and redo re-applies', async () => {
		// Mutation caught: the typing run’s `before` not captured on the first keystroke’s `beforeinput`
		// (the caret would land after the run instead of before it), each keystroke its own undo step, or
		// the undo/redo keys not routed to the model.
		const ed = setup();
		const user = userEvent.setup();
		const [id] = ed.model.insert({}, [{ type: 'p', html: 'ab', indent: 0}]);
		await tick();
		const el = ed.txt(id);
		// The click gives user-event the focused editable; on the wide line the caret of a click lands
		// after the short text, and this pins it: offset 2 is what the undo must take the caret back to.
		await user.click(el);
		setCaret(el, 2);
		await user.keyboard('abc');
		await tick();
		expect(ed.model.block(id)?.html).toBe('ababc');

		await user.keyboard('{Control>}z{/Control}');
		await tick();
		expect(ed.model.block(id)?.html).toBe('ab');
		expect(caretOffset(el)).toBe(2);
		expect(document.activeElement).toBe(el);

		await user.keyboard('{Control>}{Shift>}z{/Shift}{/Control}'); // Ctrl+Shift+Z
		await tick();
		expect(ed.model.block(id)?.html).toBe('ababc');
		// `PageUndo` hands the redo step the `Restore` the run began with (undo.ts:47-51), so the caret
		// goes back to where the run started, not after the re-applied text.
		expect(caretOffset(el)).toBe(2);
	});

	it('the todo checkbox is one undo step and does not swallow the typing before it', async () => {
		// Mutation caught: the checkbox routed through `typing` (its change merging into the typing run,
		// so one undo would take the words back too) or through a plain `model.set` (no undo step at all).
		const ed = setup();
		const user = userEvent.setup();
		const [id] = ed.model.insert({}, [{ type: 'todo', html: 'task', indent: 0}]);
		await tick();
		await user.click(ed.txt(id));
		await user.keyboard('go');
		await tick();
		await user.click(ed.blk(id).querySelector('input[type="checkbox"]') as HTMLElement);
		await tick();
		expect(ed.model.block(id)?.checked).toBe(true);
		expect(ed.model.block(id)?.html).toBe('taskgo');

		await user.keyboard('{Control>}z{/Control}');
		await tick();
		expect(ed.model.block(id)?.checked).toBeUndefined();
		expect(ed.model.block(id)?.html).toBe('taskgo');

		await user.keyboard('{Control>}z{/Control}');
		await tick();
		expect(ed.model.block(id)?.html).toBe('task');
	});

	it('the toggle marker is one undo step, and its click shows and hides the subtree', async () => {
		// Mutation caught: the marker click mutating `open` straight through the model (no undo step) or
		// the flip computed from stale state (clicking never closes an open toggle).
		const ed = setup();
		const user = userEvent.setup();
		const [toggle, kid] = ed.model.insert({}, [
			{ type: 'toggle', html: 'head', open: true, indent: 0},
			{ type: 'p', html: 'kid', indent: 1 }
		]);
		await tick();

		await user.click(ed.blk(toggle).querySelector('.marker') as HTMLElement);
		await tick();
		expect(ed.model.block(toggle)?.open).toBeUndefined();
		expect(ed.container.querySelector(`.blk[data-id="${kid}"]`)).toBeNull();

		await user.keyboard('{Control>}z{/Control}');
		await tick();
		expect(ed.model.block(toggle)?.open).toBe(true);
		expect(ed.container.querySelector(`.blk[data-id="${kid}"]`)).not.toBeNull();
	});
});
