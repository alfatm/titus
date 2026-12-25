/// <reference types="@vitest/browser-playwright" />
/**
 * The editor rendered in real Chromium: the caret, `contenteditable` editing and selection only exist in a
 * browser, which is why this file runs in the `browser` project (`*.browser.test.ts`). Each test names the
 * mutation it would catch.
 */

import { cdp, userEvent } from 'vitest/browser';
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

/** The raw string of a block's shared `html` text, written past `PageModel` — what a peer that does not
 * sanitise (or an old document) can carry. */
function rawHtml(doc: Y.Doc, id: string, value: string): void {
	const ytext = doc.getMap<Y.Map<unknown>>('blocks').get(id)?.get('html');
	if (!(ytext instanceof Y.Text)) throw new Error(`no shared text on ${id}`);
	doc.transact(() => {
		ytext.delete(0, ytext.length);
		ytext.insert(0, value);
	});
}

/** A page, the editor over it, and the handles a test reaches through. `prepare` may shape the page
 * before the editor mounts (a fresh mount then shows what was already stored). */
function mountEditor(prepare?: (model: PageModel) => void): {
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

function setup(prepare?: (model: PageModel) => void): ReturnType<typeof mountEditor> {
	const ed = mountEditor(prepare);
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
		expect(ed.blk(img).querySelector('.media-add')?.textContent?.trim()).toBe(m.media_add_image());
		expect(ed.blk(file).querySelector('.media-add')?.textContent?.trim()).toBe(m.media_add_file());
		const plink = ed.blk(page).querySelector('.plink');
		expect(plink?.classList.contains('loading')).toBe(true); // this editor has no `ops`: no tree answer
		expect(plink?.textContent?.trim()).toBe(m.page_block_loading());
	});

	it('a code block without a lang names it through the message', async () => {
		// Mutation caught: the language button falling back to the hard-coded English string — the button
		// then shows untranslated text on every other language.
		const ed = setup();
		const [id] = ed.model.insert({}, [{ type: 'code', text: 'x', indent: 0 }]);
		await tick();
		expect(ed.blk(id).querySelector('.lang')?.textContent).toBe(m.editor_code_plain());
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

	it('the model’s html keeps the bold the browser made', async () => {
		// Mutation caught: reading `textContent` where a rich editable is read — the text alone still
		// arrived and every other assert passed, while the formatting silently died on the way to the model.
		const ed = setup();
		const user = userEvent.setup();
		const [id] = ed.model.insert({}, [{ type: 'p', html: 'abc', indent: 0}]);
		await tick();
		const el = ed.txt(id);
		await user.click(el);
		const sel = document.getSelection();
		const range = document.createRange();
		range.selectNodeContents(el);
		sel?.removeAllRanges();
		sel?.addRange(range);
		document.execCommand('bold');
		await tick();
		expect(ed.model.block(id)?.html ?? '').toContain('<b>');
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

	it('a code block shows and keeps text that needs HTML escaping', async () => {
		// Mutation caught: the code path reading `innerHTML` (the stored text then carries the escaped
		// markup and reads back as `a &lt; b &amp;&amp; c;`), or `firstContent` / `syncContent` writing the
		// `html` string into a code editable.
		const ed = setup();
		const user = userEvent.setup();
		const [id] = ed.model.insert({}, [{ type: 'code', text: 'a < b && c', indent: 0}]);
		await tick();
		const el = ed.txt(id);
		expect(el.textContent).toBe('a < b && c');
		await user.click(el);
		setCaret(el, 10);
		await user.keyboard(';');
		await tick();
		expect(ed.model.block(id)?.text).toBe('a < b && c;');
		expect(el.textContent).toBe('a < b && c;');
		// The undo re-syncs the block from the model: `syncContent` must write the text, not the html.
		await user.keyboard('{Control>}z{/Control}');
		await tick();
		expect(el.textContent).toBe('a < b && c');
	});

	it('Shift+Enter breaks the line and the next character lands after the break', async () => {
		// Mutation caught: the model-vs-DOM check comparing Chrome's `\n` raw against the stored `<br>` —
		// every line break then re-renders and strands the caret at the end of the line before it.
		const ed = setup();
		const user = userEvent.setup();
		const [id] = ed.model.insert({}, [{ type: 'p', html: 'abcd', indent: 0 }]);
		await tick();
		const el = ed.txt(id);
		await user.click(el);
		setCaret(el, 2);
		await user.keyboard('{Shift>}{Enter}{/Shift}');
		await tick();
		await user.keyboard('X');
		await tick();
		expect(ed.model.block(id)?.html).toBe('ab<br>Xcd');
	});

	it('setCaret between the halves of an emoji puts the caret after the emoji', async () => {
		// Mutation caught: `setCaret` resting the caret at the offset as given, inside the surrogate pair — the
		// next character would split the emoji, and the caret would read back as 3.
		const ed = setup();
		const user = userEvent.setup();
		const [id] = ed.model.insert({}, [{ type: 'p', html: 'a 🔥b', indent: 0 }]);
		await tick();
		const el = ed.txt(id);
		await user.click(el);
		setCaret(el, 3);
		expect(caretOffset(el)).toBe(4);
		await user.keyboard('X');
		await tick();
		expect(ed.model.block(id)?.html).toBe('a 🔥Xb');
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

	it('a remote update on both sides of the caret keeps it after its character', async () => {
		// Mutation caught: the old prefix/suffix mapping: with edits at both ends nothing matches at the
		// ends and a caret inside the replaced run fell back to offset 0 — the diff keeps it after the `c`.
		const ed = setup();
		const user = userEvent.setup();
		const [id] = ed.model.insert({}, [{ type: 'p', html: 'abcdef', indent: 0}]);
		await tick();
		const el = ed.txt(id);
		await user.click(el);
		setCaret(el, 3); // after the `c` of "abc|def"

		const peer = new Y.Doc();
		Y.applyUpdate(peer, Y.encodeStateAsUpdate(ed.doc));
		const pm = new PageModel(peer);
		peer.transact(() => {
			pm.setText(id, 'Xabcdef');
			pm.setText(id, 'XabcdefY');
		}); // both ends move, in ONE update
		syncInto(peer, ed.doc);
		await tick();

		expect(ed.model.block(id)?.html).toBe('XabcdefY');
		expect(caretOffset(el)).toBe(4); // still after the `c`, which now sits at index 3
		expect(document.activeElement).toBe(el);
		peer.destroy();
	});

	it('a peer editing another block leaves the focused block’s DOM and caret untouched', async () => {
		// Mutation caught: the remote refresh dropping its `changed.has(id)` guard and replacing every
		// editable’s DOM (here: rebuilding block A’s text node, or focusing one and stealing the caret).
		const ed = setup();
		const user = userEvent.setup();
		const [a, b] = ed.model.insert({}, [{ type: 'p', html: 'aaa', indent: 0}, { type: 'p', html: 'bbb', indent: 0}]);
		await tick();
		const elA = ed.txt(a);
		await user.click(elA);
		setCaret(elA, 1);
		const nodeA = elA.firstChild as Node; // the text node 'aaa'

		const peer = new Y.Doc();
		Y.applyUpdate(peer, Y.encodeStateAsUpdate(ed.doc));
		new PageModel(peer).setText(b, 'Zbbb');
		syncInto(peer, ed.doc);
		await tick();

		expect(ed.txt(b).textContent).toBe('Zbbb');
		expect(elA.firstChild).toBe(nodeA); // same node: A's editable was not rewritten
		expect(elA.textContent).toBe('aaa');
		expect(caretOffset(elA)).toBe(1);
		expect(document.activeElement).toBe(elA);
		peer.destroy();
	});

	it('a peer’s raw HTML is sanitised in the DOM, mounted and fresh', async () => {
		// Mutation caught: `sanitizeInline` dropped from `syncContent` / `firstContent` — the `img` and
		// its `onerror` would reach the live DOM and the handler run.
		const raw = '<img src=x onerror="window.__x=1">ok';

		const ed = setup();
		const [id] = ed.model.insert({}, [{ type: 'p', html: 'start', indent: 0}]);
		await tick();
		const peer = new Y.Doc();
		Y.applyUpdate(peer, Y.encodeStateAsUpdate(ed.doc));
		rawHtml(peer, id, raw);
		syncInto(peer, ed.doc);
		await tick();
		const el = ed.txt(id);
		expect(el.querySelector('img')).toBeNull();
		expect(el.innerHTML).not.toContain('onerror');
		expect(el.textContent).toBe('ok');
		peer.destroy();

		// The same stored string, met for the first time at mount (`firstContent`).
		let fid = '';
		const fresh = setup((model) => {
			const [newId] = model.insert({}, [{ type: 'p', html: 'start', indent: 0}]);
			rawHtml(model.doc, newId, raw);
			fid = newId;
		});
		await tick();
		expect(fresh.txt(fid).querySelector('img')).toBeNull();
		expect(fresh.txt(fid).innerHTML).not.toContain('onerror');
		expect(fresh.txt(fid).textContent).toBe('ok');
		expect((window as unknown as Record<string, unknown>).__x).toBeUndefined();
	});

	it('own typing does not re-render the block’s text node', async () => {
		// Mutation caught: the `selfEdit` skip dropped — the block re-syncs its own keystroke from the
		// model and rewrites the editable under the user’s caret.
		const ed = setup();
		const user = userEvent.setup();
		const [id] = ed.model.insert({}, [{ type: 'p', html: 'ab', indent: 0}]);
		await tick();
		const el = ed.txt(id);
		await user.click(el);
		setCaret(el, 2);
		const node = el.firstChild as Node;
		await user.keyboard('c');
		await tick();
		expect(el.textContent).toBe('abc');
		expect(el.firstChild).toBe(node); // same text node, only its data grew
	});

	it('a newline in the title is shown as the space it is stored as', async () => {
		// Mutation caught: the title skipping its own change (the old `selfEdit`) — the h1 then shows two
		// lines while the model holds `a b`.
		const ed = setup();
		const user = userEvent.setup();
		await tick();
		const title = ed.title();
		await user.click(title);
		await user.keyboard('ab');
		await tick();
		// A newline reaches the title only by a paste (every Enter is the title's own key): the pasted text
		// stands in the DOM, and its `input` stores it.
		title.textContent = 'a\nb';
		title.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertFromPaste' }));
		await tick();
		expect(ed.model.title()).toBe('a b');
		expect(title.textContent).toBe('a b');
	});
});

describe('the DOM shows what the model stored', () => {
	it('a pasted image is stripped from the DOM, not only from the model', async () => {
		// Mutation caught: the re-sync of item 2 removed — the model stores the sanitised text while the
		// DOM keeps the `<img>`, so the screen shows content that is not (and never was) stored.
		const ed = setup();
		const user = userEvent.setup();
		const [id] = ed.model.insert({}, [{ type: 'p', html: 'ok', indent: 0}]);
		await tick();
		const el = ed.txt(id);
		await user.click(el);
		setCaret(el, 2);
		document.execCommand('insertHTML', false, '<img src="data:,">');
		await tick();
		expect(ed.model.block(id)?.html).toBe('ok');
		expect(el.querySelector('img')).toBeNull();
		expect(el.textContent).toBe('ok');
	});

	it('the empty-block placeholder returns after the last character is deleted', async () => {
		// Mutation caught: the same re-sync — Chrome leaves a lone `<br>` in an emptied editable, so the
		// `.txt:empty` placeholder never comes back even though the model holds `''`.
		const ed = setup();
		const user = userEvent.setup();
		const [id] = ed.model.insert({}, [{ type: 'p', html: '', indent: 0}]);
		await tick();
		const el = ed.txt(id);
		await user.click(el);
		await user.keyboard('a');
		await tick();
		expect(ed.model.block(id)?.html).toBe('a');
		await user.keyboard('{Backspace}');
		await tick();
		expect(ed.model.block(id)?.html).toBe('');
		expect(el.matches(':empty')).toBe(true);
	});

	it('markup a paste leaves in a code block is redrawn as its plain text, the caret counted in it', async () => {
		// Mutations caught: the redraw skipping a code DOM whose text already matches the model (the `<br>`
		// stays, and every later caret offset there misses a newline); and the code caret measured past the
		// `<br>` as rich text (the undo would put the caret at 1, not after the break at 2).
		const ed = setup();
		const user = userEvent.setup();
		const [id] = ed.model.insert({}, [{ type: 'code', text: 'abc', indent: 0 }]);
		await tick();
		const el = ed.txt(id);
		await user.click(el);
		// What a paste can leave behind: a `<br>` element, the caret right after it. A script-made input has
		// no `beforeinput`, so the undo anchor is the caret as the input arrives.
		el.innerHTML = 'a<br>bc';
		const range = document.createRange();
		range.setStart(el, 2);
		range.collapse(true);
		document.getSelection()?.removeAllRanges();
		document.getSelection()?.addRange(range);
		el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertFromPaste' }));
		await tick();
		expect(ed.model.block(id)?.text).toBe('a\nbc');
		expect(el.childElementCount).toBe(0);
		expect(el.textContent).toBe('a\nbc');

		await user.keyboard('{Control>}z{/Control}');
		await tick();
		expect(ed.model.block(id)?.text).toBe('abc');
		expect(caretOffset(el)).toBe(2);
	});

	it('a composition reaches the model as it types, and a peer’s change mid-composition waits for its end', async () => {
		// Mutation caught: the old `isComposing` skip — mid-composition the model lagged the DOM, so this
		// first assert fails; the peer’s change drawn at once, under the composition (the IME loses its node);
		// and the peer’s change dropped on `compositionend`.
		const ed = setup();
		const user = userEvent.setup();
		const [id] = ed.model.insert({}, [{ type: 'p', html: 'ok', indent: 0}]);
		await tick();
		const el = ed.txt(id);
		await user.click(el);
		setCaret(el, 2);

		el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
		el.textContent = 'ok日本'; // what the IME has on the line
		el.dispatchEvent(
			new InputEvent('input', { bubbles: true, isComposing: true, inputType: 'insertCompositionText' })
		);
		await tick();
		expect(ed.model.block(id)?.html).toBe('ok日本'); // already in the model, composition open or not

		const peer = new Y.Doc();
		Y.applyUpdate(peer, Y.encodeStateAsUpdate(ed.doc));
		new PageModel(peer).setText(id, 'Aok日本'); // the peer starts the line, mid-composition
		syncInto(peer, ed.doc);
		await tick();
		expect(ed.model.block(id)?.html).toBe('Aok日本');
		expect(el.textContent).toBe('ok日本'); // the DOM is the IME's until the composition ends

		el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
		await tick();
		expect(ed.model.block(id)?.html).toBe('Aok日本'); // composed text AND the peer’s change, both kept
		expect(el.textContent).toBe('Aok日本');
		peer.destroy();
	});

	it('a peer’s change to the title mid-composition waits for its end, and neither side is lost', async () => {
		// Mutation caught: the title redrawn at once under the composition (the IME loses its node); the member's
		// writes meanwhile storing the DOM's whole text (the peer's change taken back); the change never drawn.
		const ed = setup((model) => model.setTitle('ok'));
		const user = userEvent.setup();
		await tick();
		const el = ed.title();
		await user.click(el);
		setCaret(el, 2);
		el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
		el.textContent = 'ok日';
		el.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true, inputType: 'insertCompositionText' }));
		expect(ed.model.title()).toBe('ok日');

		const peer = new Y.Doc();
		Y.applyUpdate(peer, Y.encodeStateAsUpdate(ed.doc));
		new PageModel(peer).setTitle('Aok日'); // the peer starts the title, mid-composition
		syncInto(peer, ed.doc);
		await tick();
		expect(ed.model.title()).toBe('Aok日');
		expect(el.textContent).toBe('ok日'); // the DOM is the IME's until the composition ends

		const node = el.firstChild as Text;
		node.data = 'ok日本';
		const r = document.createRange();
		r.setStart(node, 4);
		document.getSelection()?.removeAllRanges();
		document.getSelection()?.addRange(r);
		el.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true, inputType: 'insertCompositionText' }));
		expect(ed.model.title()).toBe('Aok日本');
		expect(el.firstChild).toBe(node);

		el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
		await tick();
		expect(ed.model.title()).toBe('Aok日本');
		expect(el.textContent).toBe('Aok日本');
		expect(caretOffset(el)).toBe(5);
		peer.destroy();
	});

	it('a peer standing the block being composed in a column waits for the composition’s end, and loses nothing', async () => {
		// Mutation caught: the drawing not held (the composing editable made anew, the IME's node lost); the hold kept
		// after the end (the page never drawn as it reads); the caret not put back into the editable made anew.
		const ed = setup();
		const user = userEvent.setup();
		const [id, other] = ed.model.insert({}, [
			{ type: 'p', html: 'ok', indent: 0 },
			{ type: 'p', html: 'side', indent: 0 }
		]);
		await tick();
		const el = ed.txt(id);
		await user.click(el);
		setCaret(el, 2);
		el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
		el.textContent = 'ok日本';
		setCaret(el, 4);
		el.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true, inputType: 'insertCompositionText' }));
		await tick();

		const peerDoc = new Y.Doc();
		Y.applyUpdate(peerDoc, Y.encodeStateAsUpdate(ed.doc));
		const peer = new PageModel(peerDoc);
		peer.set(id, { col: 'r/ka' });
		peer.set(other, { col: 'r/kb' });
		syncInto(peerDoc, ed.doc);
		await tick();
		expect(el.isConnected).toBe(true); // the composition's editable stands where it stood
		expect(ed.container.querySelector('.cols')).toBeNull();

		el.textContent = 'ok日本語';
		setCaret(el, 5);
		el.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true, inputType: 'insertCompositionText' }));
		await tick();
		el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
		await tick();
		await tick();
		expect(ed.model.block(id)?.html).toBe('ok日本語');
		const now = ed.txt(id);
		expect(now.closest('.col')).not.toBeNull();
		expect(document.activeElement).toBe(now);
		expect(caretOffset(now)).toBe(5);
		peerDoc.destroy();
	});

	it('a peer moving the block being typed in into a column keeps every character and the caret', async () => {
		// Mutation caught: the caret not read before the regrouping or not put back after it; typing after it lost.
		const ed = setup();
		const user = userEvent.setup();
		const [id, other] = ed.model.insert({}, [
			{ type: 'p', html: 'abc', indent: 0 },
			{ type: 'p', html: 'side', indent: 0 }
		]);
		await tick();
		const el = ed.txt(id);
		await user.click(el);
		setCaret(el, 3);
		await user.keyboard('d');
		expect(ed.model.block(id)?.html).toBe('abcd');

		const peerDoc = new Y.Doc();
		Y.applyUpdate(peerDoc, Y.encodeStateAsUpdate(ed.doc));
		const peer = new PageModel(peerDoc);
		peer.set(id, { col: 'r/ka' });
		peer.set(other, { col: 'r/kb' });
		syncInto(peerDoc, ed.doc);
		await tick();
		const now = ed.txt(id);
		expect(now).not.toBe(el);
		expect(now.closest('.col')).not.toBeNull();
		expect(document.activeElement).toBe(now);
		expect(caretOffset(now)).toBe(4);
		await user.keyboard('e');
		expect(ed.model.block(id)?.html).toBe('abcde');
		peerDoc.destroy();
	});

	/** A block holding `html` with a composition opened at `at`, and a peer joined to it by updates. */
	async function composing(html: string, at: number) {
		const ed = setup();
		const [id] = ed.model.insert({}, [{ type: 'p', html, indent: 0 }]);
		await tick();
		const el = ed.txt(id);
		await userEvent.setup().click(el);
		setCaret(el, at);
		el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
		const peerDoc = new Y.Doc();
		const peer = new PageModel(peerDoc);
		/** The peer's edit of the block, made on everything this tab stored so far and sent back. */
		const peerEdit = async (edit: (model: PageModel) => void): Promise<void> => {
			syncInto(ed.doc, peerDoc);
			edit(peer);
			syncInto(peerDoc, ed.doc);
			await tick();
		};
		/** One update of the composition as the browser sends it: the DOM holding `shown`, the caret at its `caret`. */
		const step = async (shown: string, caret: number): Promise<void> => {
			el.textContent = shown;
			setCaret(el, caret);
			el.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true, inputType: 'insertCompositionText' }));
			await tick();
		};
		const end = async (): Promise<void> => {
			el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
			await tick();
		};
		return { ed, id, el, peerDoc, peerEdit, step, end };
	}

	it('a peer’s typing before, right after and inside the composed word’s neighbourhood keeps the word whole', async () => {
		// Mutation caught: the member’s write made "the text equal to the DOM" (it takes back every peer’s letter); the
		// own edit placed by offsets of the older text (`語` lands before the peer’s `Z` or inside the word); a bare
		// insertion placed after text put in right there (`日本Z語`); the caret not carried to the composed word’s end.
		const { ed, id, el, peerDoc, peerEdit, step, end } = await composing('ok', 2);
		await step('ok日', 3);
		await peerEdit((peer) => peer.setText(id, 'Aok日'));
		await step('ok日本', 4);
		expect(ed.model.block(id)?.html).toBe('Aok日本');
		await peerEdit((peer) => peer.setText(id, 'Aok日本Z'));
		await step('ok日本語', 5);
		expect(ed.model.block(id)?.html).toBe('Aok日本語Z');
		await peerEdit((peer) => peer.setText(id, 'AoXk日本語Z'));
		expect(el.textContent).toBe('ok日本語');
		await end();
		expect(ed.model.block(id)?.html).toBe('AoXk日本語Z');
		expect(el.textContent).toBe('AoXk日本語Z');
		expect(caretOffset(el)).toBe(7);
		peerDoc.destroy();
	});

	it('one Ctrl+Z after a composition takes back the composed word alone; the peer’s edit stays', async () => {
		// Mutation caught: a write that types the peer’s letters over again (the run would hold them, and the undo take
		// them back); each composition update a step of its own (one undo would leave `日`).
		const { ed, id, peerDoc, peerEdit, step, end } = await composing('ok', 2);
		await step('ok日', 3);
		await peerEdit((peer) => peer.setText(id, 'Aok日'));
		await step('ok日本', 4);
		await end();
		expect(ed.model.block(id)?.html).toBe('Aok日本');
		ed.undo.undo();
		expect(ed.model.block(id)?.html).toBe('Aok');
		peerDoc.destroy();
	});

	it('a peer who deletes the text around the composition leaves the composed word where the text was', async () => {
		// Mutation caught: the composed letters the peer deleted not put back (only `本` would stand); the next write
		// putting the whole DOM back (`hello日本` again).
		const { ed, id, el, peerDoc, peerEdit, step, end } = await composing('hello', 5);
		await step('hello日', 6);
		await peerEdit((peer) => peer.setText(id, ''));
		expect(ed.model.block(id)?.html).toBe('');
		await step('hello日本', 7);
		expect(ed.model.block(id)?.html).toBe('日本');
		await end();
		expect(el.textContent).toBe('日本');
		expect(caretOffset(el)).toBe(2);
		peerDoc.destroy();
	});

	it('a peer who formats the words being composed neither doubles nor moves the composed word', async () => {
		// Mutation caught: the words a format rewrites with their tags read as deleted and typed anew by the peer (the
		// composed word is put back a second time, after the bold), or the place before the first composed letter lost
		// (the word jumps to the line's start).
		const over = await composing('hello world', 3);
		await over.step('hel日lo world', 4);
		await over.peerEdit((peer) => peer.setText(over.id, '<b>hel日lo</b> world'));
		await over.step('hel日本lo world', 5);
		await over.end();
		expect(over.ed.model.block(over.id)?.html).toBe('<b>hel日本lo</b> world');
		expect(caretOffset(over.el)).toBe(5);
		over.peerDoc.destroy();

		const first = await composing('hello world', 5);
		await first.peerEdit((peer) => peer.setText(first.id, '<b>hello world</b>'));
		await first.step('hello日本 world', 7);
		await first.end();
		expect(first.ed.model.block(first.id)?.html).toBe('<b>hello日本 world</b>');
		expect(caretOffset(first.el)).toBe(7);
		first.peerDoc.destroy();
	});

	it('a character composed beside an entity a peer deleted is stored whole', async () => {
		// Mutation caught: the member's edit found by comparing the stored HTML letter by letter, which starts it inside
		// `&lt;` (`xamp;&y` would show).
		const { ed, id, el, peerDoc, peerEdit, step, end } = await composing('x&lt;y', 1);
		await peerEdit((peer) => peer.setText(id, 'xy'));
		await step('x&<y', 2);
		await end();
		expect(ed.model.block(id)?.html).toBe('x&amp;y');
		expect(el.textContent).toBe('x&y');
		peerDoc.destroy();
	});

	it('a peer who deletes the block mid-composition breaks nothing: the composed word goes with it', async () => {
		// Mutation caught: the composition’s last read writing into a block that is gone (it would come back), or
		// throwing on the missing text.
		const { ed, id, el, peerDoc, peerEdit, step, end } = await composing('ok', 2);
		await step('ok日', 3);
		await peerEdit((peer) => peer.remove([id]));
		await step('ok日本', 4);
		await end();
		expect(ed.model.block(id)).toBeUndefined();
		expect(el.isConnected).toBe(false);
		peerDoc.destroy();
	});

	it('a blur without `compositionend`, and an Escape that cancels the composition, draw the editable from the model', async () => {
		// Mutation caught: the held-back DOM kept after the focus left (the peer’s `A` never shown); a cancelled
		// composition’s letters left in the text.
		const first = await composing('ok', 2);
		await first.step('ok日', 3);
		await first.peerEdit((peer) => peer.setText(first.id, 'Aok日'));
		first.el.blur();
		await tick();
		expect(first.el.textContent).toBe('Aok日');
		expect(first.ed.model.block(first.id)?.html).toBe('Aok日');
		first.peerDoc.destroy();

		const second = await composing('ok', 2);
		await second.step('ok日', 3);
		await second.peerEdit((peer) => peer.setText(second.id, 'Aok日'));
		await second.step('ok', 2); // Escape: the IME takes its text out of the DOM
		await second.end();
		expect(second.ed.model.block(second.id)?.html).toBe('Aok');
		expect(second.el.textContent).toBe('Aok');
		second.peerDoc.destroy();
	});

	it('a real IME composition (Chromium’s own) keeps its word whole and once over a peer’s change', async () => {
		// Mutation caught: the peer’s change drawn under the open composition — Chromium loses the composition’s node
		// and its commit puts the word in a second time, or leaves its half-typed letters behind.
		const ed = setup();
		const [id] = ed.model.insert({}, [{ type: 'p', html: 'ok', indent: 0 }]);
		await tick();
		const el = ed.txt(id);
		await userEvent.setup().click(el);
		setCaret(el, 2);
		const session = cdp();
		await session.send('Input.imeSetComposition', { text: 'に', selectionStart: 1, selectionEnd: 1 });
		await tick();
		expect(ed.model.block(id)?.html).toBe('okに');
		const peer = new Y.Doc();
		syncInto(ed.doc, peer);
		new PageModel(peer).setText(id, 'Aokに');
		syncInto(peer, ed.doc);
		await tick();
		expect(el.textContent).toBe('okに');
		await session.send('Input.imeSetComposition', { text: 'にほ', selectionStart: 2, selectionEnd: 2 });
		await session.send('Input.insertText', { text: '日本' });
		await tick();
		expect(ed.model.block(id)?.html).toBe('Aok日本');
		expect(el.textContent).toBe('Aok日本');
		expect(caretOffset(el)).toBe(5);
		peer.destroy();
	});

	it('a peer’s letter typed right at the caret leaves the caret before it, though it equals the one before', async () => {
		// Mutation caught: the caret mapped by comparing the two strings alone, which reads `hello` → `helloo` as an
		// `o` put in before the caret's (the caret would end at 6).
		const ed = setup();
		const [id] = ed.model.insert({}, [{ type: 'p', html: 'hello', indent: 0 }]);
		await tick();
		const el = ed.txt(id);
		await userEvent.setup().click(el);
		setCaret(el, 5);
		const peer = new Y.Doc();
		syncInto(ed.doc, peer);
		new PageModel(peer).setText(id, 'helloo');
		syncInto(peer, ed.doc);
		await tick();
		expect(el.textContent).toBe('helloo');
		expect(caretOffset(el)).toBe(5);
		peer.destroy();
	});
});

describe('undo and redo', () => {
	it('undo restores the text and the caret into the block the step came from, redo re-applies', async () => {
		// Mutation caught: `applyRestore` made a no-op (or never finding the editable): the text came
		// back but the focus stayed in the other block and the offset was nobody’s.
		const ed = setup();
		const user = userEvent.setup();
		const [a, b] = ed.model.insert({}, [{ type: 'p', html: 'ab', indent: 0}, { type: 'p', html: 'zz', indent: 0}]);
		await tick();
		const elA = ed.txt(a);
		await user.click(elA);
		setCaret(elA, 2);
		await user.keyboard('abc');
		await tick();
		expect(ed.model.block(a)?.html).toBe('ababc');

		await user.click(ed.txt(b)); // the caret lives in B now
		await user.keyboard('{Control>}z{/Control}');
		await tick();
		expect(ed.model.block(a)?.html).toBe('ab');
		expect(document.activeElement).toBe(elA); // focus pulled back into A
		expect(caretOffset(elA)).toBe(2);

		await user.keyboard('{Control>}{Shift>}z{/Shift}{/Control}'); // redo
		await tick();
		expect(ed.model.block(a)?.html).toBe('ababc');
		expect(document.activeElement).toBe(elA);
		expect(caretOffset(elA)).toBe(2);
	});

	it('the title’s undo and redo pull focus back into the title', async () => {
		// Mutation caught: `applyRestore` made a no-op, or its lookup not finding `[data-edit="title"]`
		// after the caret was moved into a block.
		const ed = setup();
		const user = userEvent.setup();
		const [b] = ed.model.insert({}, [{ type: 'p', html: 'zz', indent: 0}]);
		await tick();
		await user.click(ed.title());
		await user.keyboard('Notes');
		await tick();
		expect(ed.model.title()).toBe('Notes');

		await user.click(ed.txt(b));
		await user.keyboard('{Control>}z{/Control}');
		await tick();
		expect(ed.model.title()).toBe('');
		expect(document.activeElement).toBe(ed.title());
		expect(caretOffset(ed.title())).toBe(0);

		await user.keyboard('{Control>}{Shift>}z{/Shift}{/Control}'); // redo
		await tick();
		expect(ed.model.title()).toBe('Notes');
		expect(document.activeElement).toBe(ed.title());
	});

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

	it('a format is an undo step of its own, apart from the typing run', async () => {
		// Mutation caught: the format input written through `undo.typing` — the bold merged into the
		// typing run and one Ctrl+Z took `ab` back together with the formatting.
		const ed = setup();
		const user = userEvent.setup();
		const [id] = ed.model.insert({}, [{ type: 'p', html: '', indent: 0}]);
		await tick();
		const el = ed.txt(id);
		await user.click(el);
		await user.keyboard('ab');
		await tick();
		const sel = document.getSelection();
		const range = document.createRange();
		range.selectNodeContents(el);
		sel?.removeAllRanges();
		sel?.addRange(range);
		document.execCommand('bold');
		await tick();
		expect(ed.model.block(id)?.html ?? '').toContain('<b>');

		await user.keyboard('{Control>}z{/Control}');
		await tick();
		expect(ed.model.block(id)?.html).toBe('ab'); // just the format went back; the typed text stands
	});

	it('the todo checkbox is one undo step and does not swallow the typing before it', async () => {
		// Mutation caught: the checkbox routed through `typing` (its change merging into the typing run,
		// so one undo would take the words back too) or not through `PageUndo` at all (no undo step).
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

		expect(document.activeElement?.getAttribute('type')).toBe('checkbox');
		await user.keyboard('{Control>}z{/Control}'); // one step: the click
		await tick();
		expect(ed.model.block(id)?.checked).toBeUndefined();
		expect(ed.model.block(id)?.html).toBe('taskgo');

		await user.keyboard('{Control>}z{/Control}'); // then the typing run
		await tick();
		expect(ed.model.block(id)?.html).toBe('task');
	});

	it('Ctrl+Z with the focus still on a checkbox undoes the click', async () => {
		// Mutation caught: the undo-key guard skipping every `input`, a checkbox included. Nothing is typed
		// first, so Chromium's own undo stack is empty and cannot route a `historyUndo` here instead.
		const ed = setup();
		const user = userEvent.setup();
		const [id] = ed.model.insert({}, [{ type: 'todo', html: 'task', indent: 0 }]);
		await tick();
		await user.click(ed.blk(id).querySelector('input[type="checkbox"]') as HTMLElement);
		await tick();
		expect(ed.model.block(id)?.checked).toBe(true);
		expect(document.activeElement?.getAttribute('type')).toBe('checkbox');
		await user.keyboard('{Control>}z{/Control}');
		await tick();
		expect(ed.model.block(id)?.checked).toBeUndefined();
	});

	it('a checkbox clicked from another block does not pull the focus there when undone', async () => {
		// Mutation caught: `structural` always recording offset 0 of its own block — the undo yanked the
		// caret out of the block being typed in and into the checkbox’s row.
		const ed = setup();
		const user = userEvent.setup();
		const [todo, other] = ed.model.insert({}, [
			{ type: 'todo', html: 'task', indent: 0 },
			{ type: 'p', html: 'other', indent: 0 }
		]);
		await tick();
		await user.click(ed.txt(other));
		await user.keyboard('!'); // a typing step of its own, in `other`
		await tick();
		await user.click(ed.blk(todo).querySelector('input[type="checkbox"]') as HTMLElement);
		await tick();
		expect(ed.model.block(todo)?.checked).toBe(true);

		await user.click(ed.txt(other)); // caret back in `other`, ready for the undo key
		await user.keyboard('{Control>}z{/Control}');
		await tick();
		expect(ed.model.block(todo)?.checked).toBeUndefined();
		expect(ed.model.block(other)?.html).toBe('other!'); // the checkbox step did not take the typing
		expect(document.activeElement).toBe(ed.txt(other)); // and did not drag the focus to the checkbox row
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

	it('the marker closing over a caret in the hidden child sends it to the end of the toggle’s text; a caret left in sight stays', async () => {
		// Mutations caught: the caret left in the hidden child (it is lost with the row); the caret moved even when
		// it stays visible (a press with the caret in the toggle's own text would jump it to the end).
		const ed = setup();
		const user = userEvent.setup();
		const [toggle, kid] = ed.model.insert({}, [
			{ type: 'toggle', html: 'head', open: true, indent: 0 },
			{ type: 'p', html: 'kid', indent: 1 }
		]);
		await tick();
		await user.click(ed.txt(kid));
		setCaret(ed.txt(kid), 1);
		await user.click(ed.blk(toggle).querySelector('.marker') as HTMLElement);
		await tick();
		expect(ed.model.block(toggle)?.open).toBeUndefined();
		expect(document.activeElement).toBe(ed.txt(toggle));
		expect(caretOffset(ed.txt(toggle))).toBe(4);

		setCaret(ed.txt(toggle), 2);
		await user.click(ed.blk(toggle).querySelector('.marker') as HTMLElement);
		await tick();
		expect(ed.model.block(toggle)?.open).toBe(true);
		expect(caretOffset(ed.txt(toggle))).toBe(2);
		await user.click(ed.blk(toggle).querySelector('.marker') as HTMLElement);
		await tick();
		expect(ed.model.block(toggle)?.open).toBeUndefined();
		expect(caretOffset(ed.txt(toggle))).toBe(2);
	});

	it('Ctrl+Y redoes, Meta+Z undoes, and the native historyUndo input is routed', async () => {
		// Mutation caught, one per branch: the `y` routing dropped (Ctrl+Y does nothing), `metaKey`
		// dropped (on Mac nothing undoes), or the `onBeforeInput` guard dropped (the editable’s own
		// native undo edits the DOM behind the model’s back and the event is not prevented).
		const ed = setup();
		const user = userEvent.setup();
		const [id] = ed.model.insert({}, [{ type: 'p', html: 'ab', indent: 0}]);
		await tick();
		const el = ed.txt(id);
		await user.click(el);
		setCaret(el, 2);
		await user.keyboard('c'); // typing run: 'abc'
		await tick();

		await user.keyboard('{Meta>}z{/Meta}'); // Meta+Z undoes
		await tick();
		expect(ed.model.block(id)?.html).toBe('ab');

		await user.keyboard('{Control>}y{/Control}'); // Ctrl+Y redoes
		await tick();
		expect(ed.model.block(id)?.html).toBe('abc');

		const native = new InputEvent('beforeinput', {
			inputType: 'historyUndo',
			bubbles: true,
			cancelable: true
		});
		const notPrevented = el.dispatchEvent(native);
		expect(notPrevented).toBe(false); // the editor prevented the native undo
		await tick();
		expect(ed.model.block(id)?.html).toBe('ab'); // and routed it to the model
	});

	it('the undo keys leave a foreign input alone', async () => {
		// Mutation caught: the target guard in `onKeydown` dropped — the page swallows the keystroke of a
		// field that is not part of it (its own undo dies) and prevents the event.
		const ed = setup();
		const user = userEvent.setup();
		const [id] = ed.model.insert({}, [{ type: 'p', html: 'ab', indent: 0}]);
		await tick();
		const field = document.createElement('input');
		ed.container.append(field);
		await user.click(field);
		await user.keyboard('hello');
		expect(ed.model.block(id)?.html).toBe('ab'); // typing in the field never reached the page

		const down = new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true });
		const notPrevented = field.dispatchEvent(down);
		expect(notPrevented).toBe(true); // the keystroke belongs to the field, not to the page
		expect(ed.model.block(id)?.html).toBe('ab');
	});
});

describe('numbered lists', () => {
	it('a nested list restarts after its parent’s number moves on', async () => {
		// Mutation caught: `counters.length = ind + 1` dropped — the stale deeper counter kept counting
		// and the second nesting showed `b.` where the fresh one starts at `a.`.
		const ed = setup();
		const [n1, sub1, n2, sub2] = ed.model.insert({}, [
			{ type: 'number', html: 'one', indent: 0 },
			{ type: 'number', html: 'one.a', indent: 1 },
			{ type: 'number', html: 'two', indent: 0 },
			{ type: 'number', html: 'two.a', indent: 1 }
		]);
		await tick();
		expect(ed.blk(n1).querySelector('.marker')?.textContent).toBe('1.');
		expect(ed.blk(sub1).querySelector('.marker')?.textContent).toBe('a.');
		expect(ed.blk(n2).querySelector('.marker')?.textContent).toBe('2.');
		expect(ed.blk(sub2).querySelector('.marker')?.textContent).toBe('a.');
	});

	it('a block between two numbers restarts the count', async () => {
		// Mutation caught: the reset of a level by any block that is not a `number` dropped — the block
		// in between was ignored and the second list continued as `2.`.
		const ed = setup();
		const [n1, between, n2] = ed.model.insert({}, [
			{ type: 'number', html: 'one', indent: 0 },
			{ type: 'p', html: 'between', indent: 0 },
			{ type: 'number', html: 'again', indent: 0 }
		]);
		await tick();
		expect(ed.blk(n1).querySelector('.marker')?.textContent).toBe('1.');
		expect(ed.blk(n2).querySelector('.marker')?.textContent).toBe('1.');
	});
});
