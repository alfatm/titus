/**
 * The code block's language menu in real Chromium (`code-lang.ts`): the button in the block's corner opens
 * offidia's list of twenty languages with the block's current one marked, a pick sets the block's `lang` as
 * one undo step (plain text stores none, the language it already has records nothing), and the read-only
 * editor answers the button with nothing. The menu host is mounted into `document.body` beside the editor,
 * as `slash.browser.test.ts` does. Each test names in a comment the mutation it catches.
 */
import { userEvent } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { mount, tick, unmount } from 'svelte';

import '../../app.css';
import * as m from '#lib/paraglide/messages.js';
import MenuHost from '#lib/ui/MenuHost.svelte';
import { closeMenu } from '#lib/ui/menu-state.svelte';
import { CODE_LANGS } from './code-lang';
import { setup } from './editor-test-utils';
import type { Editor } from './editor-test-utils';
import PageEditor from './PageEditor.svelte';
import { PageModel } from './model/page';
import { PageUndo } from './model/undo';

const ids = { code: '' };

/** A page of the one code block `a = 1`, optionally already `rust`; its id lands in `ids`. */
function codePage(lang?: string): Editor {
	return setup((model) => {
		[ids.code] = model.insert({}, [{ type: 'code', text: 'a = 1', indent: 0, ...(lang === undefined ? {} : { lang }) }]);
	});
}

const blk = (ed: Editor, id: string): HTMLElement => {
	const el = ed.container.querySelector<HTMLElement>(`.blk[data-id="${id}"]`);
	if (el === null) throw new Error(`no row for ${id}`);
	return el;
};
const langBtn = (ed: Editor): HTMLElement => {
	const el = blk(ed, ids.code).querySelector<HTMLElement>('.lang');
	if (el === null) throw new Error('no language button');
	return el;
};

/** The open menu's content, or null while none stands. */
const menuBox = (): HTMLElement | null => document.querySelector<HTMLElement>('.menu[data-slot="menu-content"]');
/** The open menu's rows, in order. */
const menuRows = (): HTMLElement[] => [...(menuBox()?.querySelectorAll<HTMLElement>('.item') ?? [])];
/** The row drawn with `label`, or null. */
function rowFor(label: string): HTMLElement | null {
	return menuRows().find((row) => row.querySelector('.lb')?.firstChild?.textContent?.trim() === label) ?? null;
}
/** The open menu once it stands. */
async function opened(): Promise<void> {
	await expect.poll(() => menuBox() !== null).toBe(true);
}
/** A closed menu, polled. */
async function closedMenu(): Promise<void> {
	await expect.poll(() => menuBox() === null).toBe(true);
}

/** The read-only editor over the same page: `mountEditor` takes no `readonly`, and this file keeps its own mounts. */
function readonlyPage(): { container: HTMLElement; app: ReturnType<typeof mount>; undo: PageUndo; doc: Y.Doc } {
	const doc = new Y.Doc();
	const model = new PageModel(doc);
	[ids.code] = model.insert({}, [{ type: 'code', text: 'a = 1', indent: 0 }]);
	const undo = new PageUndo(model);
	const container = document.createElement('div');
	document.body.append(container);
	const app = mount(PageEditor, { target: container, props: { model, undo, pageId: 'page-1', readonly: true } });
	return { container, app, undo, doc };
}

let host: ReturnType<typeof mount> | null = null;
const roOpen: ReturnType<typeof readonlyPage>[] = [];

beforeEach(() => {
	host = mount(MenuHost, { target: document.body });
});
afterEach(() => {
	closeMenu();
	if (host !== null) void unmount(host);
	host = null;
	while (roOpen.length > 0) {
		const ed = roOpen.pop() as ReturnType<typeof readonlyPage>;
		void unmount(ed.app);
		ed.undo.destroy();
		ed.doc.destroy();
		ed.container.remove();
	}
});

describe('the code language menu', () => {
	it('the button opens the twenty languages, the plain-text row first and marked current', async () => {
		// Mutation caught: a language dropped from the list; the mark on every row or on none; the plain
		// row named by its raw '' or missing.
		const ed = codePage();
		await tick();
		const user = userEvent.setup();
		await user.click(langBtn(ed));
		await opened();
		expect(menuRows()).toHaveLength(CODE_LANGS.length);
		expect(CODE_LANGS).toHaveLength(20);
		const plain = menuRows()[0];
		expect(plain.querySelector('.lb')?.firstChild?.textContent?.trim()).toBe(m.editor_code_plain());
		expect(plain.querySelector('.mk')).not.toBeNull();
		expect(menuRows().slice(1).every((row) => row.querySelector('.mk') === null)).toBe(true);
	});

	it('picking rust sets the lang, the button reads rust, and one Ctrl+Z brings back no lang', async () => {
		// Mutation caught: the pick not written (or written outside the undo step); the button kept at the
		// old label; plain text and a set language stored alike.
		const ed = codePage();
		await tick();
		const user = userEvent.setup();
		await user.click(langBtn(ed));
		await opened();
		await user.click(rowFor('rust') as HTMLElement);
		await closedMenu();
		await vi.waitFor(() => expect(ed.model.block(ids.code)?.lang).toBe('rust'));
		expect(langBtn(ed).textContent).toBe('rust');
		await user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() => expect(ed.model.block(ids.code)?.lang).toBeUndefined());
		expect(langBtn(ed).textContent).toBe(m.editor_code_plain());
	});

	it('plain text deletes the lang, and the language it already has records no step', async () => {
		// Mutation caught: plain stored as the string instead of deleting the field; the same-language
		// pick taken as a step of its own (an undo that changes nothing back).
		const ed = codePage('rust');
		await tick();
		const user = userEvent.setup();
		await user.click(langBtn(ed));
		await opened();
		await user.click(rowFor(m.editor_code_plain()) as HTMLElement);
		await closedMenu();
		await vi.waitFor(() => expect(ed.model.block(ids.code)?.lang).toBeUndefined());
		expect(langBtn(ed).textContent).toBe(m.editor_code_plain());

		const same = codePage('rust');
		await tick();
		await user.click(langBtn(same));
		await opened();
		await user.click(rowFor('rust') as HTMLElement);
		await closedMenu();
		expect(same.undo.canUndo()).toBe(false);
	});

	it('in a read-only editor the button opens no menu', async () => {
		// Mutation caught: the handler attached regardless of `readonly`.
		const ed = readonlyPage();
		roOpen.push(ed);
		await tick();
		const user = userEvent.setup();
		const btn = ed.container.querySelector<HTMLElement>(`.blk[data-id="${ids.code}"] .lang`);
		if (btn === null) throw new Error('no language button');
		await user.click(btn);
		await tick();
		expect(menuBox()).toBeNull();
	});
});
