import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';

import { offsetOf, pointAt, setCaret } from './caret';
import { syncInto } from './editor-test-utils';
import { LOCAL, PageModel } from './model/page';
import type { NewBlock } from './model/schema';
import { PageUndo } from './model/undo';
import { blockTarget, TextSync } from './text-sync';

const cleanups: Array<() => void> = [];

afterEach(() => {
	document.getSelection()?.removeAllRanges();
	while (cleanups.length > 0) cleanups.pop()?.();
});

function editable(block: NewBlock, openTexts?: ReadonlySet<string>) {
	const doc = new Y.Doc();
	const model = new PageModel(doc);
	const [id] = model.insert({}, [block]);
	const undo = new PageUndo(model);
	const sync = new TextSync(blockTarget(model, undo, id), { readonly: false, pages: () => undefined, openTexts: () => openTexts });
	const node = document.createElement('div');
	node.contentEditable = block.type === 'code' ? 'plaintext-only' : 'true';
	document.body.append(node);
	sync.fill(node);
	node.addEventListener('beforeinput', (event) => sync.beforeInput(node, event as InputEvent));
	node.addEventListener('input', (event) => {
		sync.write(node, (event as InputEvent).inputType ?? '');
		if (!(event as InputEvent).isComposing) sync.verify(node);
	});
	node.addEventListener('compositionstart', () => sync.compositionStart());
	node.addEventListener('compositionend', () => sync.compositionEnd(node));
	const stop = model.observe((changed, origin) => {
		if (!changed.has(id) || (origin === LOCAL && sync.selfEdit)) return;
		sync.sync(node);
	});
	cleanups.push(() => {
		stop();
		undo.destroy();
		doc.destroy();
		node.remove();
	});
	return { doc, model, id, undo, sync, node };
}

/** `execCommand` emits input but Chromium does not emit beforeinput for a script-initiated command. */
function insert(node: HTMLElement, command: 'insertText' | 'insertHTML', value: string): void {
	node.dispatchEvent(new InputEvent('beforeinput', {
		bubbles: true,
		inputType: command === 'insertText' ? 'insertText' : 'insertFromPaste',
		data: value
	}));
	expect(document.execCommand(command, false, value)).toBe(true);
}

describe('TextSync', () => {
	it('typing is stored as one step anchored at the caret before its first keystroke', () => {
		// Mutation caught: taking the caret on input or making each keystroke a step.
		const { node, model, id, undo } = editable({ type: 'p', indent: 0, html: 'abc' });
		setCaret(node, 1);
		insert(node, 'insertText', 'X');
		insert(node, 'insertText', 'Y');
		expect(model.block(id)?.html).toBe('aXYbc');
		expect(undo.undo()).toEqual({ caret: { id, offset: 1 } });
		expect(model.block(id)?.html).toBe('abc');
	});

	it('what the sanitiser strips is re-synced out of the editable', () => {
		// Mutation caught: skipping verify or comparing the wrong strings.
		const { node, model, id } = editable({ type: 'p', indent: 0, html: '' });
		setCaret(node, 0);
		insert(node, 'insertHTML', '<img src="data:,">Z');
		expect(node.querySelector('img')).toBeNull();
		expect(node.innerHTML).toBe(model.block(id)?.html);
	});

	it("a peer's change is shown with the caret after the same character", () => {
		// Mutation caught: not mapping the caret through the change.
		const { doc, node, model, id, sync } = editable({ type: 'p', indent: 0, html: 'abcd' });
		const peerDoc = new Y.Doc();
		cleanups.push(() => peerDoc.destroy());
		syncInto(doc, peerDoc);
		const peer = new PageModel(peerDoc);
		setCaret(node, 2);
		peer.setText(id, 'Pabcd');
		syncInto(peerDoc, doc);
		expect(model.block(id)?.html).toBe('Pabcd');
		expect(node.textContent).toBe('Pabcd');
		expect(sync.caretOffset(node)).toBe(3);
	});

	it("a peer's change leaves the same words selected, in the direction they were selected", () => {
		// Mutation caught: only the caret put back (the selection collapses, the format bar goes), the peer's letters
		// typed right at either end taken into the selection, or a backward selection turned round.
		const kinds: NewBlock[] = [{ type: 'p', indent: 0, html: 'a <b>two</b> z' }, { type: 'code', indent: 0, text: 'a two z' }];
		for (const block of kinds) {
			for (const backward of [false, true]) {
				const { doc, node, model, id } = editable(block);
				const peerDoc = new Y.Doc();
				cleanups.push(() => peerDoc.destroy());
				syncInto(doc, peerDoc);
				const peer = new PageModel(peerDoc);
				node.focus();
				const ends = [pointAt(node, 2), pointAt(node, 5)];
				if (backward) ends.reverse();
				document.getSelection()?.setBaseAndExtent(...ends[0], ...ends[1]);
				const steps: Array<[string, string]> = [['a ', 'Pa '], [' z', ' zP'], ['Pa ', 'Pa X'], [' zP', 'Y zP']];
				for (const [from, to] of steps) {
					const stored = peer.block(id);
					const text = (block.type === 'code' ? stored?.text : stored?.html) ?? '';
					const at = text.lastIndexOf(from);
					peer.setText(id, text.slice(0, at) + to + text.slice(at + from.length));
					syncInto(peerDoc, doc);
					const sel = document.getSelection();
					expect(sel?.toString()).toBe('two');
					const range = sel?.getRangeAt(0);
					expect(range?.startContainer === sel?.anchorNode && range?.startOffset === sel?.anchorOffset).toBe(!backward);
				}
				expect(node.textContent).toBe('Pa XtwoY zP');
				peer.setText(id, 'Pa XY zP'); // the selected words themselves go: a caret stands where they were
				syncInto(peerDoc, doc);
				expect(model.block(id)).toBeDefined();
				expect(document.getSelection()?.isCollapsed).toBe(true);
				expect(offsetOf(node, document.getSelection()?.anchorNode as Node, document.getSelection()?.anchorOffset ?? 0)).toBe(4);
			}
		}
	});

	it("a selection running into another text keeps its end there when a peer's change redraws this one", () => {
		// Mutation caught: the end outside the redrawn text dropped, the selection cut down to a caret.
		const { doc, node, id } = editable({ type: 'p', indent: 0, html: 'one two' });
		const other = document.createElement('p');
		other.textContent = 'three four';
		document.body.append(other);
		const peerDoc = new Y.Doc();
		cleanups.push(() => peerDoc.destroy(), () => other.remove());
		syncInto(doc, peerDoc);
		document.getSelection()?.setBaseAndExtent(...pointAt(node, 4), other.firstChild as Text, 5);
		new PageModel(peerDoc).setText(id, 'P one two');
		syncInto(peerDoc, doc);
		const range = document.getSelection()?.getRangeAt(0);
		expect(range?.startContainer.textContent?.slice(range.startOffset)).toBe('two');
		expect([range?.endContainer, range?.endOffset]).toEqual([other.firstChild, 5]);
	});

	it("the editable's own write never rewrites its DOM", () => {
		// Mutation caught: not raising selfEdit around the write.
		const { node, sync } = editable({ type: 'p', indent: 0, html: '' });
		const spy = vi.spyOn(sync, 'sync');
		setCaret(node, 0);
		insert(node, 'insertText', 'X');
		insert(node, 'insertText', 'Y');
		expect(spy).not.toHaveBeenCalled();
	});

	it('a code block is read and written as its text', () => {
		// Mutation caught: reading code as innerHTML (it would store `a&lt;b<br>c`) or counting the caret in plain
		// text (the `<br>` the browser left would not count, 4 instead of 5).
		const { node, model, id, sync } = editable({ type: 'code', indent: 0, text: '' });
		node.innerHTML = 'a&lt;b<br>c';
		const range = document.createRange();
		range.selectNodeContents(node);
		range.collapse(false);
		document.getSelection()?.removeAllRanges();
		document.getSelection()?.addRange(range);
		expect(sync.caretOffset(node)).toBe(5);
		node.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: 'c' }));
		expect(model.block(id)?.text).toBe('a<b\nc');
	});

	it("a code block holds a peer's change back while a composition is open, and keeps both after it", () => {
		// Mutation caught: the code block's write made "the text equal to the DOM" (the peer's `x` taken back); its own
		// edit measured in the code's text but carried in the stored text's indexes (`<` stored as `&lt;` shifts it).
		const { doc, node, model, id } = editable({ type: 'code', indent: 0, text: 'a<b' });
		const peerDoc = new Y.Doc();
		cleanups.push(() => peerDoc.destroy());
		const peer = new PageModel(peerDoc);
		setCaret(node, 3);
		node.dispatchEvent(new CompositionEvent('compositionstart'));
		const step = (shown: string): void => {
			node.textContent = shown;
			setCaret(node, shown.length);
			node.dispatchEvent(new InputEvent('input', { isComposing: true, inputType: 'insertCompositionText' }));
		};
		step('a<b日');
		syncInto(doc, peerDoc);
		peer.setText(id, 'x\na<b日');
		syncInto(peerDoc, doc);
		expect(node.textContent).toBe('a<b日');
		step('a<b日本');
		expect(model.block(id)?.text).toBe('x\na<b日本');
		node.dispatchEvent(new CompositionEvent('compositionend'));
		expect(model.block(id)?.text).toBe('x\na<b日本');
		expect(node.textContent).toBe('x\na<b日本');
	});

	it('typing in a lit text does not rewrite the editable', () => {
		// Mutation caught: the class missing from the comparison: a re-render at every key.
		const U = '11111111-1111-4111-8111-111111111111';
		const { node, model, id, sync } = editable(
			{ type: 'p', indent: 0, html: `a<span data-comment="${U}">bc</span>d` },
			new Set([U])
		);
		const mark = node.querySelector('span') as HTMLSpanElement;
		expect(mark.className).toBe('commented');
		const spy = vi.spyOn(sync, 'sync');
		setCaret(node, 2);
		insert(node, 'insertText', 'X');
		expect(model.block(id)?.html).toBe(`a<span data-comment="${U}">bXc</span>d`);
		expect(node.querySelector('span')).toBe(mark);
		expect(mark.className).toBe('commented');
		expect(sync.verify(node)).toBe(false);
		expect(spy).not.toHaveBeenCalled();
	});
});
