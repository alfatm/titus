/**
 * The Chromium project (see `vitest.config.ts`): the page's icon above its title, over the real
 * editor — where *Add icon* opens the picker and a pick stands as one undo step, where the icon's
 * own picker takes it off, what a peer's icon shows, and what a read-only page keeps closed.
 * Mounted the way the other editor browser tests mount (`editor-test-utils.ts`); the read-only
 * mounts ride the shape of `PageEditor.readonly.browser.test.ts`. Each test names in a comment the
 * mutation it catches.
 */
import { userEvent } from 'vitest/browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { createRawSnippet, mount, tick, unmount } from 'svelte';

import '../../app.css';
import * as m from '#lib/paraglide/messages.js';
import { setup, syncInto } from './editor-test-utils';
import PageEditor from './PageEditor.svelte';
import { PageModel } from './model/page';
import { PageUndo } from './model/undo';

/** The open picker's panel, or null while none stands (the popover content portals into the body). */
const picker = (): HTMLElement | null => document.querySelector<HTMLElement>('.ep');

/** The picker once it stands. */
async function openedPicker(): Promise<void> {
	await expect.poll(() => picker() !== null).toBe(true);
}

/** A closed picker, polled past the exit. */
async function closedPicker(): Promise<void> {
	await expect.poll(() => picker() === null).toBe(true);
}

/** A read-only editor over a page holding `icon` (null for none), mounted the way the history
 * preview is; the caller unmounts it in its `finally`. */
function readonlyMount(icon: string | null): {
	doc: Y.Doc;
	undo: PageUndo;
	container: HTMLElement;
	app: ReturnType<typeof mount>;
} {
	const doc = new Y.Doc();
	const model = new PageModel(doc);
	if (icon !== null) model.setIcon(icon);
	const undo = new PageUndo(model);
	const container = document.createElement('div');
	document.body.append(container);
	const app = mount(PageEditor, {
		target: container,
		props: { model, undo, pageId: 'page-1', readonly: true }
	});
	return { doc, undo, container, app };
}

describe('the page icon above the title', () => {
	it('Add icon opens the picker and the pick sets the icon as one undo step', async () => {
		// Mutation caught: the pick written outside `structural` (the undo takes back more than
		// the icon, or nothing); the component's `icon` not re-read on change (the head goes on
		// offering *Add icon* over a set icon).
		const ed = setup();
		const user = userEvent.setup();
		await tick();
		const add = ed.container.querySelector<HTMLElement>('.page-tools button');
		expect(add).not.toBeNull();
		expect(add?.getAttribute('aria-label')).toBe(m.page_icon_add());
		await user.click(add as HTMLElement);
		await openedPicker();
		await user.keyboard('fire');
		await user.keyboard('{Enter}');
		await closedPicker();
		await vi.waitFor(() => expect(ed.model.icon()).toBe('🔥'));
		await tick();
		const shown = ed.container.querySelector<HTMLElement>('button.page-icon');
		expect(shown).not.toBeNull();
		expect(shown?.textContent).toBe('🔥');
		expect(shown?.getAttribute('aria-label')).toBe(m.page_icon_change());
		expect(ed.container.querySelector(`.page-tools [aria-label="${m.page_icon_add()}"]`)).toBeNull();
		ed.undo.undo();
		await vi.waitFor(() => expect(ed.model.icon()).toBeNull());
		await tick();
		expect(ed.container.querySelector(`.page-tools [aria-label="${m.page_icon_add()}"]`)).not.toBeNull();
		expect(ed.container.querySelector('button.page-icon')).toBeNull();
	});

	it('the icon\'s picker removes it', async () => {
		// Mutation caught: `onRemove` not passed to the picker — over a set icon it would offer no
		// way off, and the icon could only be traded for another.
		const ed = setup((model) => {
			model.setIcon('🌿');
		});
		const user = userEvent.setup();
		await tick();
		const shown = ed.container.querySelector<HTMLElement>('button.page-icon');
		expect(shown).not.toBeNull();
		await user.click(shown as HTMLElement);
		await openedPicker();
		const remove = picker()?.querySelector<HTMLElement>('.ep-remove');
		expect(remove).not.toBeNull();
		expect(remove?.textContent).toBe(m.emoji_remove());
		await user.click(remove as HTMLElement);
		await closedPicker();
		await vi.waitFor(() => expect(ed.model.icon()).toBeNull());
	});

	it('a peer\'s icon shows, and a read-only page shows the icon but offers nothing', async () => {
		// Mutation caught: the `readonly` branch dropped (the history preview would offer the
		// picker); the head not kept current by `observeIcon` (the peer's 🌿 never shown).
		const ed = setup();
		await tick();
		const peer = new Y.Doc();
		peer.transact(() => peer.getMap('page').set('icon', '🌿'));
		syncInto(peer, ed.doc);
		peer.destroy();
		await expect
			.poll(() => ed.container.querySelector('button.page-icon')?.textContent)
			.toBe('🌿');

		const withIcon = readonlyMount('🌿');
		try {
			await tick();
			const shown = withIcon.container.querySelector('.page-icon');
			expect(shown).toBeInstanceOf(HTMLDivElement);
			expect(shown?.textContent).toBe('🌿');
			expect(withIcon.container.querySelector('button')).toBeNull();
		} finally {
			void unmount(withIcon.app);
			withIcon.undo.destroy();
			withIcon.doc.destroy();
			withIcon.container.remove();
		}

		const withoutIcon = readonlyMount(null);
		try {
			await tick();
			expect(withoutIcon.container.querySelector('.page-icon')).toBeNull();
			expect(withoutIcon.container.querySelector('.page-tools')).toBeNull();
		} finally {
			void unmount(withoutIcon.app);
			withoutIcon.undo.destroy();
			withoutIcon.doc.destroy();
			withoutIcon.container.remove();
		}
	});

	it('a peer\'s set while Add icon\'s picker stands leaves no popover open that nobody opened', async () => {
		// Mutation caught: one `open` state for both pickers (the icon's own popover mounts already
		// open under the peer's 🌿); the open state kept across the swap (the peer's removal brings
		// *Add icon*'s picker back open by itself).
		const ed = setup();
		const user = userEvent.setup();
		await tick();
		await user.click(ed.container.querySelector<HTMLElement>('.page-tools button') as HTMLElement);
		await openedPicker();
		const peer = new Y.Doc();
		syncInto(ed.doc, peer);
		peer.transact(() => peer.getMap('page').set('icon', '🌿'));
		syncInto(peer, ed.doc);
		await expect
			.poll(() => ed.container.querySelector('button.page-icon')?.textContent)
			.toBe('🌿');
		await closedPicker();
		expect(ed.container.querySelector('button.page-icon')?.getAttribute('aria-expanded')).not.toBe('true');
		peer.transact(() => peer.getMap('page').delete('icon'));
		syncInto(peer, ed.doc);
		peer.destroy();
		await expect.poll(() => ed.container.querySelector('.page-tools button') !== null).toBe(true);
		await new Promise((resolve) => setTimeout(resolve, 50)); // a popover reopening would stand by now
		expect(picker()).toBeNull();
		expect(ed.container.querySelector('.page-tools.shown')).toBeNull();
	});

	it('a peer\'s icon of control characters or plain words draws nothing, and the head offers Add icon', async () => {
		// Mutation caught: the model's `icon()` handing out any non-empty string (the head draws a 64px
		// box of the peer's bytes, or the word itself, over the title); the check refusing emoji too.
		const ed = setup();
		await tick();
		for (const junk of ['\u0001\u0002\u0003', 'hello']) {
			const peer = new Y.Doc();
			syncInto(ed.doc, peer);
			peer.transact(() => peer.getMap('page').set('icon', junk));
			syncInto(peer, ed.doc);
			peer.destroy();
			await tick();
			expect(ed.model.icon()).toBeNull();
			expect(ed.container.querySelector('.page-icon')).toBeNull();
			expect(ed.container.querySelector('.page-tools button')?.getAttribute('aria-label')).toBe(m.page_icon_add());
		}
		const peer = new Y.Doc();
		syncInto(ed.doc, peer);
		peer.transact(() => peer.getMap('page').set('icon', '🏳️‍🌈'));
		syncInto(peer, ed.doc);
		peer.destroy();
		await expect
			.poll(() => ed.container.querySelector('button.page-icon')?.textContent)
			.toBe('🏳️‍🌈');
	});

	it('a page with an icon, a cover and a tag gains the row only when the live page hands it tools', async () => {
		// Mutations caught: *Add icon*, *Add cover* or *Add tag* offered beside a standing icon, cover or tag; the row drawn on a
		// read-only page (the history preview showing the live page's tools); the tools left out of the row.
		const tools = createRawSnippet(() => ({ render: () => '<button type="button" class="probe-tool">tool</button>' }));
		const mounts: Array<{ doc: Y.Doc; undo: PageUndo; container: HTMLElement; app: ReturnType<typeof mount> }> = [];
		const mountWith = (props: { tools?: typeof tools; readonly?: boolean }): HTMLElement => {
			const doc = new Y.Doc();
			const model = new PageModel(doc);
			model.setIcon('🌿');
			model.setLook({ cover: 'preset:sky' });
			model.addTag('done');
			const undo = new PageUndo(model);
			const container = document.createElement('div');
			document.body.append(container);
			const app = mount(PageEditor, {
				target: container,
				props: { model, undo, pageId: 'page-1', readonly: props.readonly ?? false, headTools: props.tools }
			});
			mounts.push({ doc, undo, container, app });
			return container;
		};
		try {
			const bare = mountWith({});
			const handed = mountWith({ tools });
			const frozen = mountWith({ tools, readonly: true });
			await tick();
			expect(bare.querySelector('.page-icon')).not.toBeNull();
			expect(bare.querySelector('.page-tools')).toBeNull();
			const row = handed.querySelector<HTMLElement>('.page-tools');
			expect(row).not.toBeNull();
			expect(row?.previousElementSibling?.classList.contains('page-icon')).toBe(true);
			expect(row?.querySelector('.probe-tool')).not.toBeNull();
			expect(row?.querySelector(`[aria-label="${m.page_icon_add()}"]`)).toBeNull();
			expect(row?.querySelectorAll('button').length).toBe(1);
			expect(frozen.querySelector('.page-tools')).toBeNull();
		} finally {
			for (const one of mounts) {
				void unmount(one.app);
				one.undo.destroy();
				one.doc.destroy();
				one.container.remove();
			}
		}
	});
});

describe('the icon\'s motion', () => {
	const realMatchMedia = window.matchMedia;

	afterEach(() => {
		vi.restoreAllMocks();
		window.matchMedia = realMatchMedia;
		document.getAnimations().forEach((a) => a.cancel());
		document.querySelectorAll('body > .page-icon').forEach((ghost) => ghost.remove());
	});

	/** `Element.animate`, watched and called through. */
	const watchAnimate = () => vi.spyOn(Element.prototype, 'animate');

	/** The first keyframe of each animation started on a `.page-icon` element, in order. */
	function iconFrames(spy: ReturnType<typeof watchAnimate>): Keyframe[] {
		return spy.mock.calls
			.filter((_, i) => (spy.mock.contexts[i] as Element | undefined)?.classList?.contains('page-icon') === true)
			.map((call) => (call[0] as Keyframe[])[0] as Keyframe);
	}

	/** The removed icon's copy standing in the body, or null. */
	const ghost = (): HTMLElement | null =>
		document.querySelector<HTMLElement>('body > .page-icon[aria-hidden="true"]');

	it('a set icon pops from .4, a changed one from .7, and opening the page pops nothing', async () => {
		// Mutation caught: the pop played on every page open (the observer firing for the icon already there); one
		// scale for both cases (a set and a change alike); a change made outside the picker — a peer's, an undo's —
		// not popping.
		const spy = watchAnimate();
		const ed = setup();
		await tick();
		expect(iconFrames(spy)).toHaveLength(0);
		ed.model.setIcon('🔥');
		await expect.poll(() => iconFrames(spy).length).toBe(1);
		expect(iconFrames(spy)[0]).toEqual({ scale: 0.4 });
		ed.model.setIcon('🌿');
		await expect.poll(() => iconFrames(spy).length).toBe(2);
		expect(iconFrames(spy)[1]).toEqual({ scale: 0.7 });

		const opened = setup((model) => {
			model.setIcon('🌿');
		});
		await tick();
		await tick();
		expect(opened.container.querySelector('button.page-icon')).not.toBeNull();
		expect(iconFrames(spy)).toHaveLength(2);
	});

	it('a removed icon\'s copy shrinks out where it stood', async () => {
		// Mutation caught: no ghost (the icon blinks away); a ghost left behind in the body; the real icon kept
		// until the shrink ends.
		const ed = setup((model) => {
			model.setIcon('🌿');
		});
		await tick();
		expect(ed.container.querySelector('.page-icon')).not.toBeNull();
		ed.model.setIcon(null);
		await tick();
		expect(ed.container.querySelector('.page-icon')).toBeNull();
		const copy = ghost();
		expect(copy).not.toBeNull();
		expect(getComputedStyle(copy as HTMLElement).position).toBe('fixed');
		expect((copy as HTMLElement).getAnimations()).toHaveLength(1);
		await expect.poll(() => ghost(), { timeout: 1000 }).toBeNull();
	});

	it('under reduced motion the icon changes without motion', async () => {
		// Mutation caught: the reduced-motion check dropped from the pop or the shrink.
		const spy = watchAnimate();
		const ed = setup();
		await tick();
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
		ed.model.setIcon('🔥');
		await tick();
		await tick();
		expect(ed.container.querySelector('button.page-icon')?.textContent).toBe('🔥');
		ed.model.setIcon('🌿');
		await tick();
		await tick();
		expect(ed.container.querySelector('button.page-icon')?.textContent).toBe('🌿');
		ed.model.setIcon(null);
		await tick();
		expect(ed.container.querySelector('.page-icon')).toBeNull();
		expect(ghost()).toBeNull();
		expect(iconFrames(spy)).toHaveLength(0);
	});
});
