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
import { focusAt, setup } from './editor-test-utils';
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
	it('the button opens the twenty-one languages, the plain-text row first, mermaid last, and plain marked current', async () => {
		// Mutation caught: a language dropped from the list; mermaid left out (a diagram's language not offered); the
		// mark on every row or on none; the plain row named by its raw '' or missing.
		const ed = codePage();
		await tick();
		const user = userEvent.setup();
		await user.click(langBtn(ed));
		await opened();
		expect(menuRows()).toHaveLength(CODE_LANGS.length);
		expect(CODE_LANGS).toHaveLength(21);
		expect(CODE_LANGS.at(-1)).toBe('mermaid');
		const plain = menuRows()[0];
		expect(plain.querySelector('.lb')?.firstChild?.textContent?.trim()).toBe(m.editor_code_plain());
		expect(plain.querySelector('.mk')).not.toBeNull();
		expect(menuRows().slice(1).every((row) => row.querySelector('.mk') === null)).toBe(true);
	});

	it('a language the list has not stands first under its own word, marked, and a pick of it records no step', async () => {
		// Mutation caught: the menu with no row marked and none naming the block's language (a peer's `haskell`), or
		// that row placed elsewhere than first; its pick writing a step.
		const ed = codePage('haskell');
		await tick();
		const user = userEvent.setup();
		await user.click(langBtn(ed));
		await opened();
		expect(menuRows()).toHaveLength(CODE_LANGS.length + 1);
		const first = menuRows()[0];
		expect(first.querySelector('.lb')?.firstChild?.textContent?.trim()).toBe('haskell');
		expect(first.querySelector('.mk')).not.toBeNull();
		expect(menuRows().slice(1).every((row) => row.querySelector('.mk') === null)).toBe(true);
		const steps = ed.undo.canUndo();
		await user.click(first);
		await closedMenu();
		expect(ed.model.block(ids.code)?.lang).toBe('haskell');
		expect(ed.undo.canUndo()).toBe(steps);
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

	it('in a read-only editor the language reads as plain text: no button, no pointer, no hover ground', async () => {
		// Mutation caught: the read-only block keeping the clickable look (a `button` with `cursor: pointer` and
		// the hover ground) while the click answers nothing.
		const ed = readonlyPage();
		roOpen.push(ed);
		await tick();
		const lang = ed.container.querySelector<HTMLElement>(`.blk[data-id="${ids.code}"] .lang`);
		if (lang === null) throw new Error('no language label');
		expect(lang.tagName).toBe('SPAN');
		expect(lang.textContent).toBe(m.editor_code_plain());
		await userEvent.hover(lang);
		expect(getComputedStyle(lang).cursor).toBe('auto');
		expect(getComputedStyle(lang).backgroundColor).toBe('rgba(0, 0, 0, 0)');
	});
});

const LAST_LANG = 'titus:lastCodeLang';

describe('the remembered code language', () => {
	it('picking python in the menu stores it', async () => {
		// Mutation caught: the pick not remembering (the next code block would come out plain); the
		// remembered value stored outside what the menu offers (a `lang` no highlighter knows).
		localStorage.removeItem(LAST_LANG);
		const ed = codePage();
		await tick();
		const user = userEvent.setup();
		await user.click(langBtn(ed));
		await opened();
		await user.click(rowFor('python') as HTMLElement);
		await closedMenu();
		expect(localStorage.getItem(LAST_LANG)).toBe('python');
		localStorage.removeItem(LAST_LANG);
	});

	it('typing ``` in a new p then makes a python code block', async () => {
		// Mutation caught: the ` ``` ` conversion forgetting the remembered language (the block would
		// stand plain) — the rule runs on the third backtick, through the markdown line-start step.
		localStorage.setItem(LAST_LANG, 'python');
		let a = '';
		const ed = setup((model) => {
			[a] = model.insert({}, [{ type: 'p', html: '', indent: 0 }]);
		});
		await tick();
		const user = userEvent.setup();
		await focusAt(user, ed.txt(a), 0);
		await user.keyboard('```');
		await vi.waitFor(() => expect(ed.model.block(a)?.type).toBe('code'));
		expect(ed.model.block(a)?.lang).toBe('python');
		localStorage.removeItem(LAST_LANG);
	});

	it('a storage holding nonsense gives the new code block no language', async () => {
		// Mutation caught: `lastCodeLang` trusting the storage as it stands — a stored `nonsense` would
		// be written as the block's `lang` instead of read as none.
		localStorage.setItem(LAST_LANG, 'nonsense');
		let a = '';
		const ed = setup((model) => {
			[a] = model.insert({}, [{ type: 'p', html: '', indent: 0 }]);
		});
		await tick();
		const user = userEvent.setup();
		await focusAt(user, ed.txt(a), 0);
		await user.keyboard('```');
		await vi.waitFor(() => expect(ed.model.block(a)?.type).toBe('code'));
		expect(ed.model.block(a)?.lang).toBeUndefined();
		localStorage.removeItem(LAST_LANG);
	});
});
