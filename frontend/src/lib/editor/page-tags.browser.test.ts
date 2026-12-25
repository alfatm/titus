/**
 * The Chromium project (see `vitest.config.ts`): the page's tags under its title over the real editor (D-047) — *Add
 * tag* in the head's row, the pills and their `×`, a press that opens the search, the picker's list, its keys and its
 * counts, one undo step a tag, and the pages that draw the pills alone. The workspace's list is a spy on the API call;
 * the search dialog's store is the real one. Each test names in a comment the mutation it catches.
 */
import { userEvent } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { mount, tick, unmount } from 'svelte';

import '../../app.css';
import { api } from '#lib/api';
import * as m from '#lib/paraglide/messages.js';
import { closeSearch, searchDialog } from '#lib/search/search-dialog.svelte';
import { setup, syncInto } from './editor-test-utils';
import PageEditor from './PageEditor.svelte';
import { PageModel } from './model/page';
import { tagColor } from './model/tag';
import { PageUndo } from './model/undo';

/** What the workspace's list answers in a test: `Work` counts this page among its three. */
const LISTED = [
	{ name: 'Plan', count: 2 },
	{ name: 'Planet', count: 5 },
	{ name: 'Work', count: 3 },
	{ name: 'Solo', count: 1 }
];

let tagsCall: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
	tagsCall = vi.spyOn(api.pagesservice.tags, 'call').mockImplementation(async () => LISTED.map((one) => ({ ...one })));
});

afterEach(() => {
	closeSearch();
	vi.restoreAllMocks();
});

/** The row under the title, or null. */
const row = (root: ParentNode): HTMLElement | null => root.querySelector<HTMLElement>('[data-page-tags]');
/** The names the row's pills show, in order (the picker, which the kit may draw inside the row, left out). */
const pills = (root: ParentNode): string[] =>
	[...(row(root)?.querySelectorAll<HTMLElement>('[data-tag-pill]') ?? [])]
		.filter((one) => one.closest('[data-tag-picker]') === null)
		.map((one) => one.textContent?.trim() ?? '');
/** The picker standing in the body (its popover portals there), or null. */
const picker = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-tag-picker]');
/** The picker's field. */
const field = (): HTMLInputElement => picker()?.querySelector<HTMLInputElement>('input') as HTMLInputElement;
/** The picker's options as their text, the active one marked with `>`. */
const options = (): string[] =>
	[...(picker()?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])].map(
		(one) => (one.classList.contains('active') ? '>' : '') + (one.textContent ?? '').replace(/\s+/g, ' ').trim()
	);

/** Open the picker from *+ Tag*, and wait for the list. */
async function openPicker(root: ParentNode): Promise<void> {
	await userEvent.click(root.querySelector<HTMLElement>('[data-tag-add]') as HTMLElement);
	await expect.poll(() => picker() !== null).toBe(true);
	await expect.poll(() => tagsCall.mock.calls.length).toBeGreaterThan(0);
}

/** An editor over a page wearing `tags`, mounted with `props`; the caller unmounts it with `drop`. */
function mountWith(tags: string[], props: { readonly?: boolean; locked?: boolean }) {
	const doc = new Y.Doc();
	const model = new PageModel(doc);
	for (const one of tags) model.addTag(one);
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
	return { model, container, drop };
}

describe('the tags under the title', () => {
	it('Add tag, after Add cover, opens the row and its picker; closed with nothing picked, the row goes again', async () => {
		// Mutation caught: *Add tag* missing or before *Add cover*; the row opened without its picker, or the field not
		// focused; the row left standing empty after the picker closed; *Add tag* still offered while the row stands, or
		// not offered again after; the list asked before the picker opened.
		const ed = setup();
		await tick();
		const buttons = [...ed.container.querySelectorAll<HTMLElement>('.page-tools button')];
		expect(buttons.map((one) => one.textContent?.trim()).slice(-2)).toEqual([m.page_cover_add(), m.page_tag_add()]);
		expect(row(ed.container)).toBeNull();
		expect(tagsCall).not.toHaveBeenCalled();
		await userEvent.click(ed.container.querySelector<HTMLElement>('[data-add-tag]') as HTMLElement);
		await expect.poll(() => picker() !== null).toBe(true);
		expect(row(ed.container)).not.toBeNull();
		await expect.poll(() => document.activeElement === field()).toBe(true);
		expect(ed.container.querySelector('[data-add-tag]')).toBeNull();
		await userEvent.keyboard('{Escape}');
		await expect.poll(() => picker()).toBeNull();
		await expect.poll(() => row(ed.container)).toBeNull();
		expect(ed.container.querySelector('[data-add-tag]')).not.toBeNull();
		expect(ed.model.tags()).toEqual([]);
	});

	it('draws the tags as pills in key order, coloured by key, a peer\'s arriving too', async () => {
		// Mutation caught: the pills in the order put on; the colour from the name as typed or at random; a peer's tag
		// not drawn until the page is opened again.
		const ed = setup((model) => {
			model.addTag('zeta');
			model.addTag('Alpha');
		});
		await tick();
		expect(pills(ed.container)).toEqual(['Alpha', 'zeta']);
		const alpha = row(ed.container)?.querySelector<HTMLElement>('[data-tag-pill]');
		expect(alpha?.dataset.c).toBe(tagColor('alpha'));
		const peer = new Y.Doc();
		syncInto(ed.doc, peer);
		peer.getMap('page').set('tag:mid', 'Mid');
		syncInto(peer, ed.doc);
		peer.destroy();
		await expect.poll(() => pills(ed.container)).toEqual(['Alpha', 'Mid', 'zeta']);
	});

	it('the picker ranks the workspace\'s tags not worn here with their counts, then offers to make a new one', async () => {
		// Mutation caught: a worn tag offered again; the counts dropped; `tagRank`'s order lost (the more worn first
		// regardless of the query); *Make* offered for a name the workspace has in another case, or not offered for a new
		// one; the picker's list asked once and never again.
		const ed = setup((model) => model.addTag('Work'));
		await tick();
		await openPicker(ed.container);
		await expect.poll(options).toEqual(['>Planet 5', 'Plan 2', 'Solo 1']);
		await userEvent.type(field(), 'plan');
		await expect.poll(options).toEqual(['>Plan 2', 'Planet 5']);
		await userEvent.clear(field());
		await userEvent.type(field(), 'PLANS');
		await expect.poll(options).toEqual([`>${m.page_tag_make()} PLANS`]);
		await userEvent.clear(field());
		await userEvent.type(field(), 'work');
		await expect.poll(options).toEqual([]);
		expect(picker()?.textContent).toContain(m.page_tags_worn());
	});

	it('a pick takes the workspace\'s name, keeps the picker open with its field empty, and is one undo step', async () => {
		// Mutation caught: the name put on as typed (`PLAN` beside the workspace's `Plan`); the picker closed by a pick,
		// or its field left holding the words; two picks merged into one undo step, or a pick outside the undo.
		const ed = setup();
		await tick();
		await userEvent.click(ed.container.querySelector<HTMLElement>('[data-add-tag]') as HTMLElement);
		await expect.poll(() => picker() !== null).toBe(true);
		await expect.poll(options).toEqual(['>Planet 5', 'Work 3', 'Plan 2', 'Solo 1']);
		await userEvent.type(field(), 'PLAN');
		await expect.poll(options).toEqual(['>Plan 2', 'Planet 5']);
		await userEvent.keyboard('{Enter}');
		await expect.poll(() => ed.model.tags()).toEqual(['Plan']);
		expect(picker()).not.toBeNull();
		expect(field().value).toBe('');
		await userEvent.keyboard('{ArrowDown}{ArrowDown}{Enter}');
		await expect.poll(() => ed.model.tags()).toEqual(['Plan', 'Solo']);
		await userEvent.type(field(), 'Fresh one');
		await userEvent.keyboard('{Enter}');
		await expect.poll(() => ed.model.tags()).toEqual(['Fresh one', 'Plan', 'Solo']);
		await expect.poll(() => pills(ed.container)).toEqual(['Fresh one', 'Plan', 'Solo']);
		ed.undo.undo();
		expect(ed.model.tags()).toEqual(['Plan', 'Solo']);
		ed.undo.undo();
		expect(ed.model.tags()).toEqual(['Plan']);
	});

	it('shows the counts as the list answered: a tag taken off comes back with the count the list gave', async () => {
		// Mutation caught: this page taken out of a tag's count on a guess (the list does not say whether the index read
		// it), so `Work` comes back as 2 and `Solo`, which only this page wore, is not offered at all.
		const ed = setup((model) => {
			model.addTag('Work');
			model.addTag('Solo');
		});
		await tick();
		await openPicker(ed.container);
		await expect.poll(options).toEqual(['>Planet 5', 'Plan 2']);
		await userEvent.keyboard('{Backspace}');
		await expect.poll(() => ed.model.tags()).toEqual(['Solo']);
		await expect.poll(options).toEqual(['>Planet 5', 'Work 3', 'Plan 2']);
		await userEvent.keyboard('{Backspace}');
		await expect.poll(() => ed.model.tags()).toEqual([]);
		await userEvent.type(field(), 'solo');
		await expect.poll(options).toEqual(['>Solo 1']);
	});

	it('a tag picked before the list answered takes the workspace\'s name once it does, unless changed meanwhile', async () => {
		// Mutation caught: the tag left in the case typed (`plan` beside the workspace's `Plan`); one a peer wrote anew
		// in the meantime overwritten all the same; the renaming outside the undo, or merged into the pick's step.
		let reply: (list: typeof LISTED) => void = () => undefined;
		tagsCall.mockImplementation(() => new Promise((resolve) => (reply = resolve)));
		const ed = setup();
		await tick();
		await userEvent.click(ed.container.querySelector<HTMLElement>('[data-add-tag]') as HTMLElement);
		await expect.poll(() => tagsCall.mock.calls.length).toBe(1);
		await userEvent.type(field(), 'plan');
		await userEvent.keyboard('{Enter}');
		await userEvent.type(field(), 'work');
		await userEvent.keyboard('{Enter}');
		await expect.poll(() => ed.model.tags()).toEqual(['plan', 'work']);
		const peer = new Y.Doc();
		syncInto(ed.doc, peer);
		peer.getMap('page').set('tag:work', 'wORK');
		syncInto(peer, ed.doc);
		peer.destroy();
		await expect.poll(() => ed.model.tags()).toEqual(['plan', 'wORK']);
		reply(LISTED.map((one) => ({ ...one })));
		await expect.poll(() => ed.model.tags()).toEqual(['Plan', 'wORK']);
		ed.undo.undo();
		expect(ed.model.tags()).toEqual(['plan', 'wORK']);
	});

	it('× takes a tag off as one step, and a press on a pill opens the search on its token', async () => {
		// Mutation caught: `×` taking another tag off, or writing outside the undo; the press searching the bare name
		// (its words found as text) or a two-word name unquoted; the search not opened.
		const ed = setup((model) => {
			model.addTag('Work');
			model.addTag('big plan');
		});
		await tick();
		const remove = row(ed.container)?.querySelector<HTMLElement>(`[aria-label="${m.page_tag_remove_named({ name: 'Work' })}"]`);
		await userEvent.click(remove as HTMLElement);
		expect(ed.model.tags()).toEqual(['big plan']);
		ed.undo.undo();
		expect(ed.model.tags()).toEqual(['big plan', 'Work']);
		await tick();
		const find = row(ed.container)?.querySelector<HTMLElement>(`[aria-label="${m.page_tag_find_named({ name: 'big plan' })}"]`);
		await userEvent.click(find as HTMLElement);
		expect(searchDialog.open).toBe(true);
		expect(searchDialog.init).toBe('#"big plan" ');
	});

	it('the picker says when the page wears fifty', async () => {
		// Mutation caught: the picker still offering tags past the limit, the pick then failing with no word.
		const ed = setup((model) => {
			for (let i = 0; i < 50; i += 1) model.addTag(`t${String(i).padStart(2, '0')}`);
		});
		await tick();
		await openPicker(ed.container);
		await expect.poll(options).toEqual([]);
		expect(picker()?.textContent).toContain(m.page_tags_limit({ n: 50 }));
	});

	it('locked or in a version, the pills stand alone, and a press still searches', async () => {
		// Mutation caught: `×` or *+ Tag* offered where the page cannot change; *Add tag* in the head of a locked page;
		// the press dropped with the tools.
		for (const props of [{ locked: true }, { readonly: true }]) {
			const page = mountWith(['Work'], props);
			try {
				await tick();
				expect(pills(page.container)).toEqual(['Work']);
				expect(row(page.container)?.querySelector('[data-tag-add]')).toBeNull();
				expect(row(page.container)?.querySelector('.x')).toBeNull();
				expect(page.container.querySelector('[data-add-tag]')).toBeNull();
				await userEvent.click(row(page.container)?.querySelector<HTMLElement>('.ptag-b') as HTMLElement);
				expect(searchDialog.init).toBe('#Work ');
				closeSearch();
			} finally {
				page.drop();
			}
		}
		const bare = mountWith([], { locked: true });
		try {
			await tick();
			expect(row(bare.container)).toBeNull();
			expect(bare.container.querySelector('[data-add-tag]')).toBeNull();
		} finally {
			bare.drop();
		}
	});
});
