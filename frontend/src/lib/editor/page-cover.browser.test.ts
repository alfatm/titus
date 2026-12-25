/**
 * The Chromium project (see `vitest.config.ts`): the page's cover over the real editor (D-039) — *Add cover* in the
 * head's row, the tools over the cover, the picker's three tabs, the upload, *Reposition* by keys and by drag, a
 * picture that does not load, the pages that draw it without tools, its motion, its width, and the editor's end
 * leaving nothing to write. The picker and the uploader are mocked; a linked picture is served from a canvas through a
 * `mediaUrl` that maps the test's address. Each test names in a comment the mutation it catches.
 */
import { userEvent } from 'vitest/browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { mount, tick, unmount } from 'svelte';

import '../../app.css';
import * as m from '#lib/paraglide/messages.js';
import { setup, syncInto } from './editor-test-utils';
import PageEditor from './PageEditor.svelte';
import { PageModel } from './model/page';
import { PageUndo } from './model/undo';

/** A picture 1 wide and 4 high, so the cover always hides most of its height: the drag has room. */
const TALL = (() => {
	const canvas = document.createElement('canvas');
	canvas.width = 10;
	canvas.height = 40;
	return canvas.toDataURL('image/png');
})();
const LINKED = 'https://pics.test/tall.png';
const BROKEN = 'https://pics.test/broken.png';

const mocks = vi.hoisted(() => ({
	pickFile: vi.fn(),
	uploadAsset: vi.fn(),
	uploadLimit: vi.fn(),
	toast: vi.fn()
}));

vi.mock('./media/pick', () => ({ pickFile: mocks.pickFile }));
vi.mock('./media/upload', () => ({ uploadAsset: mocks.uploadAsset, uploadLimit: mocks.uploadLimit }));
vi.mock('#lib/ui/toast.svelte', async (original) => ({
	...(await original<typeof import('#lib/ui/toast.svelte')>()),
	toast: mocks.toast
}));
// The test's linked picture loads from the canvas; the broken one is no picture at all, read without the
// server, whose answer may come late when every project runs at once.
vi.mock('./media/src', async (original) => {
	const real = await original<typeof import('./media/src')>();
	return {
		...real,
		mediaUrl: (src: string | undefined) =>
			src === 'https://pics.test/tall.png' ? TALL : src === 'https://pics.test/broken.png' ? 'data:image/png;base64,AA' : real.mediaUrl(src)
	};
});

const ASSET = `asset:${'e'.repeat(64)}`;

/** The cover's figure in `root`, or null. */
const figure = (root: ParentNode): HTMLElement | null => root.querySelector<HTMLElement>('[data-page-cover]');
/** A cover tool by its data attribute. */
const tool = (root: ParentNode, name: string): HTMLElement | null => root.querySelector<HTMLElement>(`[data-cover-${name}]`);
/** The picker standing in the body (its popover portals there), or null. */
const picker = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-cover-picker]');

/** A promise and its resolve and reject, for an upload that answers when the test says. */
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (error: unknown) => void } {
	let resolve: (value: T) => void = () => {};
	let reject: (error: unknown) => void = () => {};
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

/** An editor over a page holding `cover`, mounted with `props`; the caller unmounts it with `drop`. */
function mountWith(cover: string | undefined, props: { readonly?: boolean; locked?: boolean } = {}) {
	const doc = new Y.Doc();
	const model = new PageModel(doc);
	if (cover !== undefined) model.setLook({ cover });
	const undo = new PageUndo(model);
	const container = document.createElement('div');
	document.body.append(container);
	const app = mount(PageEditor, { target: container, props: { model, undo, pageId: 'page-1', ...props } });
	const drop = (): void => {
		void unmount(app);
		undo.destroy();
		doc.destroy();
		container.remove();
	};
	return { doc, model, undo, container, app, drop };
}

/** Open the picker from *Change cover*. */
async function openPicker(root: ParentNode): Promise<void> {
	await userEvent.click(tool(root, 'change') as HTMLElement);
	await expect.poll(() => picker() !== null).toBe(true);
}

/** Choose `file` through the picker's Upload tab. */
async function uploadThrough(root: ParentNode, file: File): Promise<void> {
	mocks.pickFile.mockResolvedValueOnce(file);
	await openPicker(root);
	await userEvent.click([...(picker() as HTMLElement).querySelectorAll('[role="tab"]')][1] as HTMLElement);
	await userEvent.click((picker() as HTMLElement).querySelector('[data-cover-upload]') as HTMLElement);
}

afterEach(() => {
	vi.clearAllMocks();
	document.getAnimations().forEach((a) => a.cancel());
});

describe('the cover above the page', () => {
	it('Add cover, after Add icon, sets a gradient at once as one undo step, and the row then offers it no more', async () => {
		// Mutation caught: *Add cover* before *Add icon* or missing from the row; a plain colour drawn (offidia draws a
		// gradient); the cover written outside one step (the undo leaving it, or taking more); the button still offered
		// over a cover.
		const ed = setup();
		await tick();
		const buttons = [...ed.container.querySelectorAll<HTMLElement>('.page-tools button')];
		expect(buttons.map((one) => one.textContent?.trim())).toEqual([m.page_icon_add(), m.page_cover_add(), m.page_tag_add()]);
		await userEvent.click(buttons[1] as HTMLElement);
		const cover = ed.model.look().cover ?? '';
		expect(cover).toMatch(/^preset:(sunrise|peach|rose|sunset|lavender|sky|ocean|mint|forest|aurora|dusk|night|grape|candy|sand|steel)$/);
		await expect.poll(() => figure(ed.container)?.style.background ?? '').toContain('linear-gradient');
		expect(ed.container.querySelector('[data-add-cover]')).toBeNull();
		ed.undo.undo();
		expect(ed.model.look()).toEqual({});
		await expect.poll(() => ed.container.querySelector('[data-add-cover]') !== null).toBe(true);
	});

	it('a swatch sets the cover and leaves the picker open, marking it; the picker\'s Remove takes the cover off', async () => {
		// Mutation caught: the picker closed by a swatch; the swatch shown not marked; each swatch an act merged into
		// another; *Remove* missing from the picker or leaving the picker open.
		const ed = setup((model) => model.setLook({ cover: 'preset:red' }));
		await tick();
		await openPicker(ed.container);
		const box = picker() as HTMLElement;
		expect(box.querySelectorAll('[data-cover-preset]')).toHaveLength(24);
		expect(box.querySelector('[data-cover-preset="red"]')?.getAttribute('aria-pressed')).toBe('true');
		expect(box.querySelector('[data-cover-preset="ocean"]')?.getAttribute('aria-label')).toBe(m.cover_preset_ocean());
		await userEvent.click(box.querySelector('[data-cover-preset="ocean"]') as HTMLElement);
		expect(ed.model.look().cover).toBe('preset:ocean');
		await userEvent.click(box.querySelector('[data-cover-preset="blue"]') as HTMLElement);
		expect(ed.model.look().cover).toBe('preset:blue');
		expect(picker()).not.toBeNull();
		await expect.poll(() => box.querySelector('[data-cover-preset="blue"]')?.getAttribute('aria-pressed')).toBe('true');
		ed.undo.undo();
		expect(ed.model.look().cover).toBe('preset:ocean');
		await userEvent.click(box.querySelector('[data-cover-picker-remove]') as HTMLElement);
		expect(ed.model.look()).toEqual({});
		await expect.poll(() => picker()).toBeNull();
	});

	it('a link takes an https address only: any other is refused with a toast and writes nothing', async () => {
		// Mutation caught: an `http:` or `javascript:` address stored as the cover; the refusal said nowhere; the picker
		// left open after a link was applied.
		const ed = setup((model) => model.setLook({ cover: 'preset:red' }));
		await tick();
		await openPicker(ed.container);
		await userEvent.click([...(picker() as HTMLElement).querySelectorAll('[role="tab"]')][2] as HTMLElement);
		const field = (picker() as HTMLElement).querySelector<HTMLInputElement>('[data-cover-link]') as HTMLInputElement;
		await expect.poll(() => document.activeElement === field).toBe(true);
		await userEvent.fill(field, 'http://pics.test/a.png');
		await userEvent.keyboard('{Enter}');
		expect(mocks.toast).toHaveBeenCalledWith(m.cover_link_https());
		expect(ed.model.look().cover).toBe('preset:red');
		await userEvent.fill(field, LINKED);
		await userEvent.keyboard('{Enter}');
		expect(ed.model.look().cover).toBe(LINKED);
		await expect.poll(() => picker()).toBeNull();
	});

	it('an upload shows its progress, then lands as one undo step; a failure says why, and Retry sends it again', async () => {
		// Mutation caught: no note while the upload runs; the landing written outside a step; a failure swallowed (no
		// alert, no Retry); Retry sending nothing.
		const ed = setup((model) => model.setLook({ cover: 'preset:red' }));
		await tick();
		const first = deferred<{ src: string; size: number; mediaType: string }>();
		mocks.uploadAsset.mockReturnValueOnce(first.promise);
		await uploadThrough(ed.container, new File(['x'], 'sea.png', { type: 'image/png' }));
		await expect.poll(() => figure(ed.container)?.querySelector('[role="status"]')?.textContent ?? '').toContain('sea.png');
		await expect.poll(() => picker()).toBeNull();
		first.reject(new TypeError('offline'));
		await expect.poll(() => figure(ed.container)?.querySelector('[role="alert"]') !== null).toBe(true);
		expect(figure(ed.container)?.querySelector('[role="alert"]')?.textContent).toContain(m.media_reason_offline());
		expect(ed.model.look().cover).toBe('preset:red');
		mocks.uploadAsset.mockResolvedValueOnce({ src: ASSET, size: 1, mediaType: 'image/png' });
		await userEvent.click([...(figure(ed.container) as HTMLElement).querySelectorAll('[role="alert"] button')][0] as HTMLElement);
		await expect.poll(() => ed.model.look().cover).toBe(ASSET);
		expect(figure(ed.container)?.querySelector('[role="alert"], [role="status"]')).toBeNull();
		ed.undo.undo();
		expect(ed.model.look().cover).toBe('preset:red');
	});

	it('an upload landing after the cover changed elsewhere leaves that cover, and says so', async () => {
		// Mutation caught: the landing written over a peer's newer cover (its choice lost without a word).
		const ed = setup((model) => model.setLook({ cover: 'preset:red' }));
		await tick();
		const answer = deferred<{ src: string; size: number; mediaType: string }>();
		mocks.uploadAsset.mockReturnValueOnce(answer.promise);
		await uploadThrough(ed.container, new File(['x'], 'sea.png', { type: 'image/png' }));
		await expect.poll(() => mocks.uploadAsset.mock.calls.length).toBe(1);
		const peer = new Y.Doc();
		syncInto(ed.doc, peer);
		new PageModel(peer).setLook({ cover: 'preset:night' });
		syncInto(peer, ed.doc);
		answer.resolve({ src: ASSET, size: 1, mediaType: 'image/png' });
		await expect.poll(() => mocks.toast.mock.calls.length).toBe(1);
		expect(mocks.toast).toHaveBeenCalledWith(m.cover_upload_overtaken());
		expect(ed.model.look().cover).toBe('preset:night');
	});

	it('Reposition moves a picture by the arrow keys, Save position writes it as one step, and Escape cancels', async () => {
		// Mutation caught: the keys not moving the picture; the position written on each key (many steps) or on Cancel;
		// Escape not cancelling, or reaching past the cover; *Reposition* offered over a preset.
		const ed = setup((model) => model.setLook({ cover: LINKED }));
		await tick();
		await userEvent.click(tool(ed.container, 'reposition') as HTMLElement);
		const drag = ed.container.querySelector<HTMLElement>('.cover-drag') as HTMLElement;
		await expect.poll(() => document.activeElement === drag).toBe(true);
		expect(drag.getAttribute('aria-valuenow')).toBe('50');
		await userEvent.keyboard('{ArrowUp}{ArrowUp}');
		await expect.poll(() => figure(ed.container)?.querySelector('img')?.style.objectPosition).toBe('center 60%');
		expect(ed.model.look().coverPos).toBeUndefined();
		const outside = vi.fn();
		document.addEventListener('keydown', outside);
		await userEvent.keyboard('{Escape}');
		document.removeEventListener('keydown', outside);
		expect(outside).not.toHaveBeenCalled();
		await expect.poll(() => tool(ed.container, 'reposition') !== null).toBe(true);
		expect(figure(ed.container)?.querySelector('img')?.style.objectPosition).toBe('center 50%');
		expect(ed.model.look().coverPos).toBeUndefined();
		await userEvent.click(tool(ed.container, 'reposition') as HTMLElement);
		await userEvent.keyboard('{ArrowDown}');
		await userEvent.click(tool(ed.container, 'save') as HTMLElement);
		expect(ed.model.look().coverPos).toBe(45);
		ed.undo.undo();
		expect(ed.model.look()).toEqual({ cover: LINKED });
		ed.model.setLook({ cover: 'preset:red' });
		await expect.poll(() => tool(ed.container, 'reposition')).toBeNull();
	});

	it('a drag up shows more of the picture\'s bottom, and the drop saves nothing until Save position', async () => {
		// Mutation caught: the drag's direction reversed; the drag written as it moves; the window's listeners left
		// after the drop (a later move still shifting the picture).
		const ed = setup((model) => model.setLook({ cover: LINKED }));
		await tick();
		await expect.poll(() => (figure(ed.container)?.querySelector('img')?.naturalHeight ?? 0) > 0).toBe(true);
		await userEvent.click(tool(ed.container, 'reposition') as HTMLElement);
		const drag = ed.container.querySelector<HTMLElement>('.cover-drag') as HTMLElement;
		drag.dispatchEvent(new PointerEvent('pointerdown', { button: 0, clientY: 300, bubbles: true }));
		window.dispatchEvent(new PointerEvent('pointermove', { clientY: 250 }));
		window.dispatchEvent(new PointerEvent('pointerup', { clientY: 250 }));
		await tick();
		const moved = Number(drag.getAttribute('aria-valuenow'));
		expect(moved).toBeGreaterThan(50);
		window.dispatchEvent(new PointerEvent('pointermove', { clientY: 0 }));
		await tick();
		expect(Number(drag.getAttribute('aria-valuenow'))).toBe(moved);
		expect(ed.model.look().coverPos).toBeUndefined();
		await userEvent.click(tool(ed.container, 'save') as HTMLElement);
		expect(ed.model.look().coverPos).toBe(moved);
	});

	it('a picture that does not load says so and keeps Change cover and Remove, with no Reposition', async () => {
		// Mutation caught: a broken picture drawn as an empty band with no word; its tools gone with it (no way to change
		// it); *Reposition* offered over nothing to move.
		const ed = setup((model) => model.setLook({ cover: BROKEN }));
		await tick();
		await expect.poll(() => figure(ed.container)?.querySelector('[data-cover-missing]')?.textContent).toBe(m.cover_missing());
		expect(tool(ed.container, 'change')).not.toBeNull();
		expect(tool(ed.container, 'remove')).not.toBeNull();
		expect(tool(ed.container, 'reposition')).toBeNull();
		await userEvent.click(tool(ed.container, 'remove') as HTMLElement);
		expect(ed.model.look()).toEqual({});
	});

	it('a read-only or locked page draws the cover with no tools and offers no Add cover; a peer\'s bad value draws none', async () => {
		// Mutation caught: the tools drawn in the history's preview, the trash or on a locked page (a write where none may
		// be); *Add cover* offered there; an `http:` cover reaching the `src`.
		const frozen = mountWith('preset:sky', { readonly: true });
		const locked = mountWith(LINKED, { locked: true });
		const bare = mountWith(undefined, { locked: true });
		try {
			await tick();
			expect(figure(frozen.container)?.style.background).toContain('linear-gradient');
			expect(figure(locked.container)?.querySelector('img')).not.toBeNull();
			for (const one of [frozen, locked, bare]) {
				expect(one.container.querySelector('.cover-tools')).toBeNull();
				expect(one.container.querySelector('[data-add-cover]')).toBeNull();
			}
			expect(figure(bare.container)).toBeNull();
		} finally {
			frozen.drop();
			locked.drop();
			bare.drop();
		}
		const ed = setup();
		await tick();
		ed.doc.transact(() => ed.doc.getMap('page').set('cover', 'http://pics.test/tall.png'), Symbol('peer'));
		await tick();
		expect(figure(ed.container)).toBeNull();
		expect(ed.container.querySelector('[data-add-cover]')).not.toBeNull();
	});

	it('the cover spans the scroller at every page width, and an icon stands over its lower edge', async () => {
		// Mutation caught: the cover inside the page's column (as narrow as the text, or as wide only at full width);
		// the head's paddings or the icon's place under a cover not offidia's.
		const ed = setup((model) => {
			model.setLook({ cover: 'preset:sky' });
			model.setIcon('🌿');
		});
		ed.container.style.width = '1400px';
		await tick();
		const page = ed.container.querySelector<HTMLElement>('.page') as HTMLElement;
		expect(figure(ed.container)?.getBoundingClientRect().width).toBe(1400);
		expect(page.getBoundingClientRect().width).toBeLessThan(1400);
		expect(getComputedStyle(page).paddingTop).toBe('0px');
		expect(getComputedStyle(ed.container.querySelector('.page-icon') as HTMLElement).marginTop).toBe('-38px');
		ed.model.setLook({ fullWidth: true });
		await tick();
		expect(figure(ed.container)?.getBoundingClientRect().width).toBe(1400);
		ed.model.setIcon(null);
		await tick();
		expect(getComputedStyle(page).paddingTop).toBe('18px');
	});

	it('the editor\'s end leaves a drag, a picker and an upload writing nothing', async () => {
		// Mutation caught: the window's drag listeners outliving the cover (a stray move after a lock remount shifting
		// nothing but throwing, or writing); the picker left standing in the body; an upload landing in a page whose
		// editor was made afresh (a locked one among them).
		const one = mountWith(LINKED);
		await tick();
		await userEvent.click(tool(one.container, 'reposition') as HTMLElement);
		const drag = one.container.querySelector<HTMLElement>('.cover-drag') as HTMLElement;
		drag.dispatchEvent(new PointerEvent('pointerdown', { button: 0, clientY: 300, bubbles: true }));
		const remove = vi.spyOn(window, 'removeEventListener');
		one.drop();
		expect(remove.mock.calls.some(([type]) => type === 'pointermove')).toBe(true);
		remove.mockRestore();

		const two = mountWith('preset:red');
		await tick();
		const answer = deferred<{ src: string; size: number; mediaType: string }>();
		mocks.uploadAsset.mockReturnValueOnce(answer.promise);
		await uploadThrough(two.container, new File(['x'], 'sea.png', { type: 'image/png' }));
		await expect.poll(() => mocks.uploadAsset.mock.calls.length).toBe(1);
		await openPicker(two.container);
		const model = two.model;
		void unmount(two.app);
		await expect.poll(() => picker()).toBeNull();
		answer.resolve({ src: ASSET, size: 1, mediaType: 'image/png' });
		await new Promise((done) => setTimeout(done, 20));
		expect(model.look().cover).toBe('preset:red');
		expect(mocks.toast).not.toHaveBeenCalled();
		two.undo.destroy();
		two.doc.destroy();
		two.container.remove();
	});
});

describe('the cover\'s motion', () => {
	const realMatchMedia = window.matchMedia;

	afterEach(() => {
		vi.restoreAllMocks();
		window.matchMedia = realMatchMedia;
	});

	/** The first keyframe of each animation started on the cover, in order. */
	function coverFrames(spy: { mock: { calls: unknown[][]; contexts: unknown[] } }): Keyframe[] {
		return spy.mock.calls
			.filter((_, i) => (spy.mock.contexts[i] as Element | undefined)?.hasAttribute?.('data-page-cover') === true)
			.map((call) => (call[0] as Keyframe[])[0] as Keyframe);
	}

	it('a peer\'s cover unfolds from nothing, a change fades in from .3, a removal folds away; opening plays nothing', async () => {
		// Mutation caught: motion on every page open; one motion for a new and a changed cover; the removed cover
		// dropped at once (no fold) or left drawn after it.
		const spy = vi.spyOn(Element.prototype, 'animate');
		const opened = setup((model) => model.setLook({ cover: 'preset:red' }));
		await tick();
		await tick();
		expect(figure(opened.container)).not.toBeNull();
		expect(coverFrames(spy)).toHaveLength(0);

		const ed = setup();
		await tick();
		const peer = new Y.Doc();
		syncInto(ed.doc, peer);
		const theirs = new PageModel(peer);
		theirs.setLook({ cover: 'preset:sky' });
		syncInto(peer, ed.doc);
		await expect.poll(() => coverFrames(spy).length).toBe(2);
		expect(coverFrames(spy)[0]).toMatchObject({ height: '0px' });
		theirs.setLook({ cover: 'preset:night' });
		syncInto(peer, ed.doc);
		await expect.poll(() => coverFrames(spy).length).toBe(3);
		expect(coverFrames(spy)[2]).toEqual({ opacity: 0.3 });
		theirs.setLook({ cover: null });
		syncInto(peer, ed.doc);
		await expect.poll(() => coverFrames(spy).length).toBe(4);
		expect(coverFrames(spy)[3]).toMatchObject({ opacity: 1 });
		expect(figure(ed.container)).not.toBeNull();
		await expect.poll(() => figure(ed.container), { timeout: 2000 }).toBeNull();
	});

	it('under reduced motion the cover comes and goes without motion', async () => {
		// Mutation caught: the reduced-motion check dropped from the unfold, the fade or the fold.
		const spy = vi.spyOn(Element.prototype, 'animate');
		window.matchMedia = ((query: string) => ({
			matches: true,
			media: query,
			onchange: null,
			addEventListener: () => {},
			removeEventListener: () => {},
			addListener: () => {},
			removeListener: () => {},
			dispatchEvent: () => false
		})) as unknown as typeof window.matchMedia;
		const ed = setup();
		await tick();
		ed.model.setLook({ cover: 'preset:sky' });
		await tick();
		await tick();
		expect(figure(ed.container)).not.toBeNull();
		ed.model.setLook({ cover: 'preset:night' });
		await tick();
		ed.model.setLook({ cover: null });
		await tick();
		expect(figure(ed.container)).toBeNull();
		expect(coverFrames(spy)).toHaveLength(0);
	});
});
