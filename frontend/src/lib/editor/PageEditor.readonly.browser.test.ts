/**
 * The editor's read-only mode in real Chromium (see `vitest.config.ts`): the history panel draws a
 * version with the page editor itself, and nothing it shows may answer a click or a key; the live
 * editor's dialog guard rides here too. Mounted the way `PageEditor.browser.test.ts` mounts, with a
 * `pageId`, kept in its own file so the read-only page never shares a mount with the editable one. A locked page
 * (D-039) is drawn read-only too, with its toggles this reader's own, and the page's look rides the root, the
 * preview's own included. Each test names the mutation it catches.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import * as Y from 'yjs';
import { mount, tick, unmount } from 'svelte';

import * as m from '#lib/paraglide/messages.js';
import PageEditor from './PageEditor.svelte';
import { LOCK, PageModel } from './model/page';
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

	it('a caption the version emptied shows its struck words; one empty in both shows nothing', async () => {
		// Catches: the caption drawn only while it holds text (the picture's row marked changed with nothing in it); an
		// empty caption drawn under every picture of the preview.
		const PNG =
			'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
		const ids: Record<string, string> = {};
		const ed = setup(
			true,
			(model) => {
				[ids.gone, ids.none] = model.insert({}, [
					{ type: 'image', html: '', src: PNG, indent: 0 },
					{ type: 'image', html: '', src: PNG, indent: 0 }
				]);
			},
			() => ({ before: new Map([[ids.gone ?? '', 'old words'], [ids.none ?? '', '']]) })
		);
		await tick();
		expect(ed.txt(ids.gone ?? '').querySelector('del.d-del')?.textContent).toBe('old words');
		expect(ed.container.querySelector(`.blk[data-id="${ids.none}"] .txt`)).toBe(null);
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

describe('the locked editor', () => {
	const lockedPage = (ids: Record<string, string>) =>
		setup(false, (model) => Object.assign(ids, shapePage(model)), () => ({ locked: true }));

	it('draws no editable, no gutter, no format bar; its toggles start as stored and open for this reader alone', async () => {
		// Catches: the locked page drawn editable; every toggle drawn open as in the preview (the page's own state
		// lost); the marker disabled, or writing `open` into the page.
		const ids: Record<string, string> = {};
		const ed = lockedPage(ids);
		await tick();
		expect(ed.title().getAttribute('contenteditable')).toBe('false');
		for (const id of [ids['p']!, ids['toggle']!, ids['code']!]) {
			expect(ed.txt(id).getAttribute('contenteditable')).toBe('false');
		}
		expect(ed.container.querySelector('.gutter')).toBeNull();
		expect(ed.container.querySelector('.sel-sink')).toBeNull();
		expect(ed.container.querySelector('.fmtbar')).toBeNull();
		expect((ed.blk(ids['todo']!).querySelector('input') as HTMLInputElement).disabled).toBe(true);
		expect(ed.container.querySelector(`.blk[data-id="${ids['child']}"]`)).toBeNull();
		let updates = 0;
		ed.doc.on('update', () => {
			updates += 1;
		});
		const marker = ed.blk(ids['toggle']!).querySelector('button.marker') as HTMLButtonElement;
		expect(marker.disabled).toBe(false);
		expect(marker.getAttribute('aria-expanded')).toBe('false');
		marker.click();
		await tick();
		expect(ed.container.querySelector(`.blk[data-id="${ids['child']}"]`)).not.toBeNull();
		expect(marker.getAttribute('aria-expanded')).toBe('true');
		marker.click();
		await tick();
		expect(ed.container.querySelector(`.blk[data-id="${ids['child']}"]`)).toBeNull();
		expect(updates).toBe(0);
		expect(ed.model.block(ids['toggle']!)?.open).not.toBe(true);
	});

	it('answers no key, not the undo chord nor the toggle-all chord', async () => {
		// Catches: the window keys left on for a locked page (Ctrl+Z takes back a step, Ctrl+Alt+T writes every fold).
		const ids: Record<string, string> = {};
		const ed = lockedPage(ids);
		await tick();
		ed.model.insert({}, [{ type: 'p', html: 'Added', indent: 0 }]);
		const withAdded = ed.model.blocks().length;
		key('keydown', document.body, { key: 'z', ctrlKey: true });
		key('keydown', document.body, { key: 't', code: 'KeyT', ctrlKey: true, altKey: true });
		await tick();
		expect(ed.model.blocks()).toHaveLength(withAdded);
		expect(ed.model.block(ids['toggle']!)?.open).not.toBe(true);
	});

	it('reveals a block under a closed toggle by opening it for this reader alone', async () => {
		// Catches: a jump on a locked page opening the fold in the page (a write), or not opening it at all.
		const ids: Record<string, string> = {};
		const ed = lockedPage(ids);
		await tick();
		let updates = 0;
		ed.doc.on('update', () => {
			updates += 1;
		});
		const shown = (ed.app as unknown as { reveal: (id: string) => boolean }).reveal(ids['child']!);
		expect(shown).toBe(true);
		expect(ed.container.querySelector(`.blk[data-id="${ids['child']}"]`)).not.toBeNull();
		expect(updates).toBe(0);
	});
});

describe('a lock arriving mid-edit', () => {
	it('takes the focus out first, so an open composition hands over its text', async () => {
		// Catches: the editor replaced with the editable still focused, the composed characters never read.
		const ids: Record<string, string> = {};
		const ed = setup(false, (model) => Object.assign(ids, shapePage(model)));
		const user = userEvent.setup();
		const node = ed.txt(ids['p']!);
		await user.click(node);
		node.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }));
		(node.firstChild as Text).appendData('한');
		ed.doc.transact(() => ed.doc.getMap('page').set('locked', true), LOCK);
		expect(ed.model.block(ids['p']!)?.html).toBe('Body한');
	});
});

describe('the page look', () => {
	it('rides the root from the page, a peer’s change included: the font, the small text, the full width', async () => {
		// Catches: an attribute not written, the look read once and never again, the small text reaching the title, or
		// the serif face not given.
		const ids: Record<string, string> = {};
		const ed = setup(false, (model) => Object.assign(ids, shapePage(model)));
		await tick();
		const root = ed.container.querySelector<HTMLElement>('.page') as HTMLElement;
		expect(root.hasAttribute('data-font')).toBe(false);
		const titleSize = getComputedStyle(ed.title()).fontSize;
		ed.doc.transact(() => {
			const fields = ed.doc.getMap('page');
			fields.set('font', 'serif');
			fields.set('smallText', true);
			fields.set('fullWidth', true);
		}, LOCK);
		await tick();
		expect(root.getAttribute('data-font')).toBe('serif');
		expect(root.hasAttribute('data-small')).toBe(true);
		expect(root.hasAttribute('data-wide')).toBe(true);
		expect(getComputedStyle(root).fontFamily).toContain('Georgia');
		expect(getComputedStyle(ed.txt(ids['p']!)).fontSize).toBe('14px');
		expect(getComputedStyle(ed.title()).fontSize).toBe(titleSize);
		// code keeps its monospace (the app's `--mono`, which this file's mount does not load, given here)
		root.style.setProperty('--mono', 'monospace');
		expect(getComputedStyle(ed.txt(ids['code']!)).fontFamily).toBe('monospace');
		ed.model.setLook({ font: 'mono', smallText: false });
		await tick();
		expect(root.getAttribute('data-font')).toBe('mono');
		expect(root.hasAttribute('data-small')).toBe(false);
	});

	it('takes the window’s width less 96px at each side, and a narrow window keeps today’s column', async () => {
		// Catches: the width rule missing, or applied on a narrow window too.
		const ed = setup(false, (model) => model.setLook({ fullWidth: true }));
		await tick();
		const root = ed.container.querySelector<HTMLElement>('.page') as HTMLElement;
		const before = { width: window.innerWidth, height: window.innerHeight };
		try {
			await page.viewport(1200, 800);
			await expect.poll(() => getComputedStyle(root).maxWidth).toBe('none');
			expect(getComputedStyle(root).paddingLeft).toBe('96px');
			await page.viewport(600, 800);
			await expect.poll(() => getComputedStyle(root).maxWidth).toBe('780px');
			expect(getComputedStyle(root).paddingLeft).toBe('72px');
		} finally {
			await page.viewport(before.width, before.height);
		}
	});

	it('is the preview’s own: a version draws the look it held', async () => {
		// Catches: the look read from somewhere else than the editor's own model.
		const ed = setup(true, (model) => model.setLook({ font: 'mono' }));
		await tick();
		expect(ed.container.querySelector('.page')?.getAttribute('data-font')).toBe('mono');
	});
});
