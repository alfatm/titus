/**
 * The editor's read-only mode in real Chromium (see `vitest.config.ts`): the history panel draws a
 * version with the page editor itself, and nothing it shows may answer a click or a key; the live
 * editor's dialog guard rides here too. Mounted the way `PageEditor.browser.test.ts` mounts, with a
 * `pageId`, kept in its own file so the read-only page never shares a mount with the editable one.
 * Each test names the mutation it catches.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import * as Y from 'yjs';
import { mount, tick, unmount } from 'svelte';

import * as m from '#lib/paraglide/messages.js';
import PageEditor from './PageEditor.svelte';
import { PageModel } from './model/page';
import { PageUndo } from './model/undo';

/** The page the tests share: a title, a `p`, an unchecked `todo`, a closed `toggle` with an indented
 * `p` under it, and a `code` block. Returns the ids by name. */
function shapePage(model: PageModel): Record<'p' | 'todo' | 'toggle' | 'child' | 'code', string> {
	model.setTitle('Plan');
	const [p, todo, toggle, child, code] = model.insert({}, [
		{ type: 'p', html: 'Body', indent: 0 },
		{ type: 'todo', html: 'Task', checked: false, indent: 0 },
		{ type: 'toggle', html: 'More', open: false, indent: 0 },
		{ type: 'p', html: 'Under', indent: 1 },
		{ type: 'code', html: 'a = 1', indent: 0 }
	]);
	return { p: p ?? '', todo: todo ?? '', toggle: toggle ?? '', child: child ?? '', code: code ?? '' };
}

/** A page, the editor over it, and the handles a test reaches through; `readonly` is the flag under test;
 * `extra` adds props the mount is given (the marks under test), asked of the model once `prepare` has run. */
function mountEditor(
	readonly: boolean,
	prepare?: (model: PageModel) => void,
	extra?: (model: PageModel) => Record<string, unknown>
): {
	doc: Y.Doc;
	model: PageModel;
	undo: PageUndo;
	container: HTMLElement;
	/** The mounted component, kept so nothing can garbage-collect the tree mid-test. */
	app: ReturnType<typeof mount>;
	blk: (id: string) => HTMLElement;
	txt: (id: string) => HTMLElement;
	title: () => HTMLElement;
} {
	const doc = new Y.Doc();
	const model = new PageModel(doc);
	prepare?.(model);
	const undo = new PageUndo(model);
	const container = document.createElement('div');
	document.body.append(container);
	// A live mount omits the prop entirely: `false` must come from the default, not from the caller.
	const props = { model, undo, pageId: 'page-1', ...(extra?.(model) ?? {}) };
	const app = mount(PageEditor, { target: container, props: readonly ? { ...props, readonly: true } : props });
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

function setup(
	readonly: boolean,
	prepare?: (model: PageModel) => void,
	extra?: (model: PageModel) => Record<string, unknown>
): ReturnType<typeof mountEditor> {
	const ed = mountEditor(readonly, prepare, extra);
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
	for (const dialog of document.querySelectorAll('[role="dialog"], [role="alertdialog"]')) {
		dialog.remove();
	}
});

const key = (type: string, target: EventTarget, init: KeyboardEventInit): void => {
	target.dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init }));
};

describe('the read-only editor', () => {
	it('draws no editable, no clickable, and every toggle open', async () => {
		// Catches: an editable left `true`; the toggle hiding its child; the marker still writing `open`.
		const ids: Record<string, string> = {};
		const ed = setup(true, (model) => Object.assign(ids, shapePage(model)));
		await tick();
		expect(ed.title().getAttribute('contenteditable')).toBe('false');
		expect(ed.title().hasAttribute('role')).toBe(false);
		for (const id of Object.values(ids)) {
			const el = ed.txt(id);
			expect(el.getAttribute('contenteditable')).toBe('false');
			expect(el.hasAttribute('role')).toBe(false);
			expect(el.hasAttribute('aria-multiline')).toBe(false);
			expect(el.hasAttribute('tabindex')).toBe(false);
		}
		const checkbox = ed.blk(ids['todo']!).querySelector('input') as HTMLInputElement;
		expect(checkbox.disabled).toBe(true);
		const marker = ed.blk(ids['toggle']!).querySelector('button.marker') as HTMLButtonElement;
		expect(marker.disabled).toBe(true);
		// offidia's read-only list draws its toggles all open.
		expect(ed.blk(ids['toggle']!).classList.contains('open')).toBe(true);
		expect(ed.container.querySelector(`.blk[data-id="${ids['child']}"]`)).not.toBeNull();
		// A click answers nothing: nothing in the model moves. (Native clicks: a disabled control is
		// never enabled for a pointer, and no activation event may fire from it.)
		checkbox.click();
		marker.click();
		expect(ed.model.block(ids['todo']!)?.checked).not.toBe(true);
		expect(ed.model.block(ids['toggle']!)?.open).not.toBe(true);
	});

	it('answers no key — not Enter, not a raw input, not the undo chord', async () => {
		// Catches: the key handler attached; the undo keys routed while read-only.
		const ids: Record<string, string> = {};
		const ed = setup(true, (model) => Object.assign(ids, shapePage(model)));
		await tick();
		const node = ed.txt(ids['p']!);
		const before = ed.model.blocks().length;
		key('keydown', node, { key: 'Enter' });
		expect(ed.model.blocks()).toHaveLength(before);
		node.dispatchEvent(
			new InputEvent('beforeinput', { inputType: 'insertText', data: 'x', bubbles: true, cancelable: true })
		);
		expect(ed.model.block(ids['p']!)?.html).toBe('Body');
		// A change made straight through the model (the `LOCAL` origin), then Ctrl+Z on the window:
		// the read-only editor answers no key, so the change stays.
		ed.model.insert({}, [{ type: 'p', html: 'Added', indent: 0 }]);
		const withAdded = ed.model.blocks().length;
		key('keydown', window, { key: 'z', ctrlKey: true });
		await tick();
		expect(ed.model.blocks()).toHaveLength(withAdded);
	});

	it('the live editor leaves a keystroke inside a dialog alone and answers one outside it', async () => {
		// Catches: the open-modal check dropped (focus on `<body>` under an open panel undoes the page
		// behind it); the guard swallowing every key.
		const ids: Record<string, string> = {};
		const ed = setup(false, (model) => Object.assign(ids, shapePage(model)));
		const user = userEvent.setup();
		const node = ed.txt(ids['p']!);
		await user.click(node);
		await user.keyboard('x');
		await vi.waitFor(() => expect(ed.model.block(ids['p']!)?.html).toContain('x'));
		const dialog = document.createElement('div');
		dialog.setAttribute('role', 'dialog');
		dialog.setAttribute('data-open', ''); // how the kit marks a dialog that stands open
		const button = document.createElement('button');
		dialog.append(button);
		document.body.append(dialog);
		key('keydown', button, { key: 'z', ctrlKey: true });
		await tick();
		expect(ed.model.block(ids['p']!)?.html).toContain('x'); // the page behind the dialog keeps its text
		// Focus fallen to `<body>` under the open panel: the chord must not undo the page behind it.
		key('keydown', document.body, { key: 'z', ctrlKey: true });
		await tick();
		expect(ed.model.block(ids['p']!)?.html).toContain('x');
		// With no dialog standing, the chord undoes.
		dialog.remove();
		key('keydown', document.body, { key: 'z', ctrlKey: true });
		await vi.waitFor(() => expect(ed.model.block(ids['p']!)?.html).not.toContain('x'));
	});

	it('carries the history’s marks: a bar and a tooltip per marked block, the title’s against the version before', async () => {
		// Catches: the mark read from the wrong id; the title's tooltip missing the icon.
		const ids: Record<'a' | 'b' | 'c' | 'd', string> = { a: '', b: '', c: '', d: '' };
		const ed = setup(
			true,
			(model) => {
				model.setTitle('Plan');
				const [a, b, c, d] = model.insert({}, [
					{ type: 'p', html: 'A', indent: 0 },
					{ type: 'p', html: 'B', indent: 0 },
					{ type: 'p', html: 'C', indent: 0 },
					{ type: 'p', html: 'D', indent: 0 }
				]);
				Object.assign(ids, { a: a ?? '', b: b ?? '', c: c ?? '', d: d ?? '' });
			},
			() => ({
				marks: new Map([
					[ids.a!, 'add' as const],
					[ids.b!, 'del' as const],
					[ids.c!, 'chg' as const]
				]),
				titleDiff: { mark: 'chg' as const, title: 'Old', icon: '📄' }
			})
		);
		await tick();
		expect(ed.blk(ids.a!).classList.contains('d-add')).toBe(true);
		expect(ed.blk(ids.a!).getAttribute('title')).toBe(m.history_diff_block_add());
		expect(ed.blk(ids.b!).classList.contains('d-del')).toBe(true);
		expect(ed.blk(ids.b!).getAttribute('title')).toBe(m.history_diff_block_del());
		expect(ed.blk(ids.c!).classList.contains('d-chg')).toBe(true);
		expect(ed.blk(ids.c!).getAttribute('title')).toBe(m.history_diff_block_chg());
		expect(ed.blk(ids.d!).classList.contains('d-add')).toBe(false);
		expect(ed.blk(ids.d!).classList.contains('d-del')).toBe(false);
		expect(ed.blk(ids.d!).classList.contains('d-chg')).toBe(false);
		expect(ed.blk(ids.d!).getAttribute('title')).toBeNull();
		expect(ed.title().classList.contains('d-chg')).toBe(true);
		expect(ed.title().getAttribute('title')).toBe(m.history_diff_title_was({ title: '📄 Old' }));
	});

	it('marks the characters a version changed inside the block and the title, and only when read-only', async () => {
		// Catches: marks drawn into a live editable (they would be typed into the page on the next input).
		const marks = (
			into: Record<string, string>
		): [(model: PageModel) => void, () => Record<string, unknown>] => [
			(model) => {
				model.setTitle('New');
				const [b, other] = model.insert({}, [
					{ type: 'p', html: 'one two', indent: 0 },
					{ type: 'p', html: 'other', indent: 0 }
				]);
				Object.assign(into, { b: b ?? '', other: other ?? '' });
			},
			() => ({ before: new Map([[into.b ?? '', 'one 2']]), titleDiff: { mark: 'chg' as const, title: 'Old', icon: null } })
		];
		const roIds: Record<string, string> = {};
		const ro = setup(true, ...marks(roIds));
		await tick();
		expect(ro.txt(roIds.b ?? '').querySelector('del.d-del')?.textContent).toBe('2');
		expect(ro.txt(roIds.b ?? '').querySelector('ins.d-ins')?.textContent).toBe('two');
		expect(ro.title().querySelector('del.d-del')?.textContent).toBe('Old');
		expect(ro.title().querySelector('ins.d-ins')?.textContent).toBe('New');
		expect(ro.txt(roIds.other ?? '').querySelectorAll('ins, del')).toHaveLength(0);

		const liveIds: Record<string, string> = {};
		const live = setup(false, ...marks(liveIds));
		await tick();
		expect(live.container.querySelectorAll('ins.d-ins, del.d-del')).toHaveLength(0);
		expect(live.model.block(liveIds.b ?? '')?.html).toBe('one two');
	});

	it('a compared code block ending in a newline marks only its changed characters and still shows its last line', async () => {
		// Catches: the display-only trailing break left in while the characters are marked (the line end reads as added),
		// or dropped for good (the code's empty last line no longer shows).
		const ids: Record<string, string> = {};
		const ed = setup(
			true,
			(model) => { [ids.code] = model.insert({}, [{ type: 'code', text: 'x = 1\n', lang: 'javascript', indent: 0 }]); },
			() => ({ before: new Map([[ids.code ?? '', 'x = 2\n']]) })
		);
		await tick();
		const txt = ed.txt(ids.code ?? '');
		expect([...txt.querySelectorAll('ins')].map((el) => el.textContent)).toEqual(['1']);
		expect([...txt.querySelectorAll('del')].map((el) => el.textContent)).toEqual(['2']);
		expect(txt.lastChild?.nodeName).toBe('BR');
	});

	it('without the flag the editor edits and a closed toggle hides its child', async () => {
		// Catches: the default flipped.
		const ids: Record<string, string> = {};
		const ed = setup(false, (model) => Object.assign(ids, shapePage(model)));
		await tick();
		expect(ed.title().getAttribute('contenteditable')).toBe('plaintext-only');
		const p = ed.txt(ids['p']!);
		expect(p.getAttribute('contenteditable')).toBe('true');
		expect(p.getAttribute('role')).toBe('textbox');
		expect(p.hasAttribute('tabindex')).toBe(true);
		expect(ed.txt(ids['code']!).getAttribute('contenteditable')).toBe('plaintext-only');
		expect((ed.blk(ids['todo']!).querySelector('input') as HTMLInputElement).disabled).toBe(false);
		expect((ed.blk(ids['toggle']!).querySelector('button.marker') as HTMLButtonElement).disabled).toBe(false);
		expect(ed.container.querySelector(`.blk[data-id="${ids['child']}"]`)).toBeNull();
	});
});
