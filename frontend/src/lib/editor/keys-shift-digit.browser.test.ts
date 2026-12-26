/**
 * The global Ctrl/Cmd+Shift+digit in real Chromium (offidia's shortcuts.js:35-42): the chord turns the
 * caret block like Ctrl+Alt+digit does and the selected heads like the selection's Alt chord does, and
 * Ctrl+Shift+9 turns the block into a sub-page through `nav.ops`. The digit is read from `event.code` —
 * with Shift the browser sends a symbol in `event.key` — which is what these tests drive with real
 * keys. Each test names in a comment the mutation it catches.
 */

import { userEvent } from 'vitest/browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { mount, tick, unmount } from 'svelte';

import { focusAt, caretState, pinned, setup, shape, state, type Editor } from './editor-test-utils';
import type { PageOps } from './page-ops';
import PageEditor from './PageEditor.svelte';
import { PageModel } from './model/page';
import { PageUndo } from './model/undo';

// The toast is another lane's component; *Turn into page* speaks through it and this file only pins
// that the chord reached the seam at all.
const toastSpy = vi.hoisted(() => vi.fn());
vi.mock('#lib/ui/toast.svelte', async (importOriginal) => {
	const actual = await importOriginal<typeof import('#lib/ui/toast.svelte')>();
	return { ...actual, toast: toastSpy };
});

/** The row of a block. */
function blk(ed: Editor, id: string): HTMLElement {
	const el = ed.container.querySelector<HTMLElement>(`.blk[data-id="${CSS.escape(id)}"]`);
	if (el === null) throw new Error(`no row for ${id}`);
	return el;
}

/** The rows wearing `data-selected`, in page order. */
function selected(ed: Editor): string[] {
	return [...ed.container.querySelectorAll<HTMLElement>('.blk[data-selected]')].map((el) => el.getAttribute('data-id') ?? '');
}

/** A Shift+click on an element: the raw press the block-selection gate answers (offidia's mousedown). */
function shiftClick(el: HTMLElement): void {
	el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, shiftKey: true }));
}

/** Editors mounted over an explicit `ops`, past `setup`'s; torn down by the file's own `afterEach`. */
const mounted: Array<{ app: ReturnType<typeof mount>; undo: PageUndo; doc: Y.Doc; container: HTMLElement }> = [];

afterEach(() => {
	while (mounted.length > 0) {
		const ed = mounted.pop() as (typeof mounted)[number];
		void unmount(ed.app);
		ed.undo.destroy();
		ed.doc.destroy();
		ed.container.remove();
	}
});

describe('Ctrl+Shift+digit', () => {
	it('turns a p into an h1, the caret at the end, one Ctrl+Z back', async () => {
		// Mutation caught: the digit read from `event.key` — with Shift Chromium sends `!` there, so the
		// rule would never fire — or the caret landing at 0 instead of at the block's end.
		const ed = setup();
		const user = userEvent.setup();
		const [a] = ed.model.insert({}, [{ type: 'p', html: 'Head', indent: 0 }]);
		await tick();
		await focusAt(user, ed.txt(a), 1);
		const was = state(ed);
		await user.keyboard('{Control>}{Shift>}{Digit1}{/Shift}{/Control}');
		await pinned(ed, user, was, [['h1', 'Head', 0]], [a, 4]);
	});

	it('with Alt held as well does nothing: the chord is neither', async () => {
		// Mutation caught: the new rule missing its `!event.altKey` guard — Ctrl+Shift+Alt+digit would
		// turn the block and swallow the keystroke an AltGr layout may be typing with.
		let a = '';
		const ed = setup((model) => {
			[a] = model.insert({}, [{ type: 'p', html: 'ab', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(a), 1);
		const chord = new KeyboardEvent('keydown', {
			key: '!',
			code: 'Digit1',
			ctrlKey: true,
			shiftKey: true,
			altKey: true,
			bubbles: true,
			cancelable: true
		});
		ed.txt(a).dispatchEvent(chord);
		await tick();
		expect(chord.defaultPrevented).toBe(false);
		expect(shape(ed.model)).toEqual([['p', 'ab', 0]]);
		expect(caretState()).toEqual([a, 1]);
		expect(ed.undo.canUndo()).toBe(false);
	});

	it('turns both heads of a selection into bullets, and one Ctrl+Z restores and reselects both', async () => {
		// Mutation caught: the Shift chord answering only the caret block (one head would turn), the step
		// split per block (one Ctrl+Z would take back one), or the selection left out of the undo point
		// (Ctrl+Z would restore the types without the selection).
		const ids: string[] = [];
		const ed = setup((model) => {
			for (const text of ['one', 'two', 'three']) ids.push(model.insert({}, [{ type: 'p', html: text, indent: 0 }])[0] ?? '');
		});
		const [b, c] = ids.slice(1);
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(b), 0);
		shiftClick(blk(ed, c));
		await tick();
		expect(selected(ed)).toEqual([b, c]);
		await user.keyboard('{Control>}{Shift>}{Digit5}{/Shift}{/Control}');
		await tick();
		expect(shape(ed.model)).toEqual([
			['p', 'one', 0],
			['bullet', 'two', 0],
			['bullet', 'three', 0]
		]);
		expect(selected(ed)).toEqual([b, c]);
		await user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() =>
			expect(shape(ed.model)).toEqual([
				['p', 'one', 0],
				['p', 'two', 0],
				['p', 'three', 0]
			])
		);
		expect(selected(ed)).toEqual([b, c]);
	});

	it('Digit9 in a p with text asks the ops seam and leaves the block a page block', async () => {
		// Mutation caught: Digit9 left unbound (the chord would do nothing at all), Digit9 read as a
		// `TURN_KEYS` type (there is none — nothing would turn), or the turn made without `nav.ops`
		// (no page would ever be asked for).
		const createChild = vi.fn(async () => 'sub-1');
		const append = vi.fn(async () => ({ ok: true as const, count: 0 }));
		const ops: PageOps = {
			targets: async () => [],
			append,
			createChild,
			createDatabase: async () => null,
			pages: () => undefined,
			watchPages: () => () => undefined
		};
		const doc = new Y.Doc();
		const model = new PageModel(doc);
		const [a] = model.insert({}, [{ type: 'p', html: 'Turn me', indent: 0 }]);
		const undo = new PageUndo(model);
		const container = document.createElement('div');
		document.body.append(container);
		const app = mount(PageEditor, { target: container, props: { model, undo, pageId: 'page-1', ops } });
		mounted.push({ app, undo, doc, container });
		const user = userEvent.setup();
		await tick();
		const el = container.querySelector<HTMLElement>(`.blk[data-id="${CSS.escape(a)}"] .txt`);
		if (el === null) throw new Error('no editable');
		await focusAt(user, el, 1);
		await user.keyboard('{Control>}{Shift>}{Digit9}{/Shift}{/Control}');
		await expect.poll(() => createChild.mock.calls.length).toBe(1);
		await vi.waitFor(() => expect(model.block(a)?.type).toBe('page'));
		expect(model.block(a)?.page).toBe('sub-1');
		expect(append).toHaveBeenCalledTimes(1);
		expect(toastSpy).toHaveBeenCalledWith('Turned the block into a page.');
	});
});
