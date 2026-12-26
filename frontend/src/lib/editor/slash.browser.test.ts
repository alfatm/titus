/**
 * The Chromium project (see `vitest.config.ts`): the slash menu over the real editor — where a `/` opens
 * it, how it filters and refills, what its keys and the pointer do, when it closes, and what a pick writes
 * in one undo step. Everything is driven by real typing (`userEvent.keyboard`) over the shared harness;
 * the menu host is mounted into `document.body` beside the editor. Each test names in a comment the
 * mutation it catches.
 */
import { userEvent } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, tick, unmount } from 'svelte';
import * as Y from 'yjs';

import '../../app.css';
import MenuHost from '#lib/ui/MenuHost.svelte';
import * as m from '#lib/paraglide/messages.js';
import { closeMenu, menuKeydown } from '#lib/ui/menu-state.svelte';
import PageEditor from './PageEditor.svelte';
import { setCaret } from './caret';
import { caretState, focusAt, mountEditor, pinned, setup, shape, state, syncInto } from './editor-test-utils';
import { PageModel } from './model/page';
import type { BlockData } from './model/page';
import { claimBlocks } from './move-to';
import { PageUndo } from './model/undo';
import type { PageOps } from './page-ops';

/** The media seams, mocked for the *Media* rows (the file's other tests never touch them): the picker answers
 * this PNG, the upload resolves to `MOCK_SRC`. */
const MOCK_SRC = 'asset:' + 'e'.repeat(64);
const pickMock = vi.hoisted(() => vi.fn(async () => new File(['x'], 'p.png', { type: 'image/png' })));
vi.mock('./media/pick', () => ({ pickFile: pickMock }));
vi.mock('./media/upload', () => ({
	uploadAsset: vi.fn(async (file: File) => ({ src: MOCK_SRC, size: file.size, mediaType: file.type })),
	uploadLimit: vi.fn(async () => 10_485_760)
}));

/** The open slash menu's content, or null while none stands. */
const menuBox = (): HTMLElement | null =>
	document.querySelector<HTMLElement>('.menu-slash[data-slot="menu-content"]');
/** The menu's rows, sections left out. */
const menuRows = (): HTMLElement[] => {
	const box = menuBox();
	return box === null ? [] : [...box.querySelectorAll<HTMLElement>('.item')];
};
/** The rows' labels — the `.lb` span's own text (its hint `<small>` and the whitespace node left out). */
const rowLabels = (): string[] =>
	menuRows().map((row) => row.querySelector('.lb')?.firstChild?.textContent?.trim() ?? '');
/** The index of the highlighted row, -1 when none is. */
const highlightedRow = (): number => menuRows().findIndex((row) => row.hasAttribute('data-highlighted'));

/** The open menu once it stands, past its opening pop (rects read true only after it). */
async function opened(): Promise<HTMLElement> {
	await expect.poll(() => menuBox() !== null).toBe(true);
	const box = menuBox() as HTMLElement;
	await expect
		.poll(() => box.getAnimations().every((one) => one.playState === 'finished'), { timeout: 3000 })
		.toBe(true);
	return box;
}
/** A closed menu, polled past the exit animation. */
async function closedMenu(): Promise<void> {
	await expect.poll(() => menuBox() === null).toBe(true);
}

/** A fresh page with one empty `p`, its id and the user; the caret sits at 0, focused. */
async function emptyP(): Promise<{ ed: ReturnType<typeof setup>; user: ReturnType<typeof userEvent.setup>; a: string }> {
	let a = '';
	const ed = setup((model) => {
		[a] = model.insert({}, [{ type: 'p', html: '', indent: 0 }]);
	});
	const user = userEvent.setup();
	await tick();
	await focusAt(user, ed.txt(a), 0);
	return { ed, user, a };
}

/** A fresh page: `a`, `b` with its indented child `c`, then `d`; the caret at the end of `b`, focused. */
async function fourBlocks(): Promise<{
	ed: ReturnType<typeof setup>;
	user: ReturnType<typeof userEvent.setup>;
	a: string;
	b: string;
}> {
	let a = '';
	let b = '';
	const ed = setup((model) => {
		[a] = model.insert({}, [{ type: 'p', html: 'Alpha', indent: 0 }]);
		[b] = model.insert({ after: a }, [{ type: 'p', html: 'Bee', indent: 0 }]);
		const c = model.insert({ after: b }, [{ type: 'p', html: 'C', indent: 1 }])[0] ?? '';
		model.insert({ after: c }, [{ type: 'p', html: 'D', indent: 0 }]);
	});
	const user = userEvent.setup();
	await tick();
	await focusAt(user, ed.txt(b), 3);
	return { ed, user, a, b };
}

/** Mount the editor over `a` "Alpha" and `b` "Bee", the caret at the end of `b`, with the fake `ops` of
 * `move-to.svelte.test.ts`: `targets` answers one page *Target*, `append` records its call and answers
 * `{ ok: true, count: 1 }`. With `withOps` false the editor mounts with no `ops` at all. The test tears
 * the editor down through `cleanup`. */
async function beePage(withOps = true): Promise<{
	model: PageModel;
	txt: (id: string) => HTMLElement;
	user: ReturnType<typeof userEvent.setup>;
	b: string;
	calls: Array<{ id: string; blocks: BlockData[] }>;
	cleanup: () => void;
}> {
	const calls: Array<{ id: string; blocks: BlockData[] }> = [];
	let a = '';
	let b = '';
	const doc = new Y.Doc();
	const model = new PageModel(doc);
	[a] = model.insert({}, [{ type: 'p', html: 'Alpha', indent: 0 }]);
	[b] = model.insert({ after: a }, [{ type: 'p', html: 'Bee', indent: 0 }]);
	const undo = new PageUndo(model);
	const ops: PageOps = {
		targets: async () => [{ id: 'T', title: 'Target', icon: null, parentTitle: '' }],
		append: async (id, blocks) => {
			calls.push({ id, blocks });
			return { ok: true, count: 1 };
		},
		createChild: async () => null,
		createDatabase: async () => null,
		pages: () => undefined,
		watchPages: () => () => {}
	};
	const container = document.createElement('div');
	document.body.append(container);
	const app = mount(PageEditor, {
		target: container,
		props: withOps ? { model, undo, pageId: 'page-1', ops } : { model, undo, pageId: 'page-1' }
	});
	const user = userEvent.setup();
	await tick();
	const txt = (id: string): HTMLElement => {
		const el = container.querySelector<HTMLElement>(`.blk[data-id="${CSS.escape(id)}"] .txt`);
		if (el === null) throw new Error(`no editable for ${id}`);
		return el;
	};
	await focusAt(user, txt(b), 3);
	return {
		model,
		txt,
		user,
		b,
		calls,
		cleanup: () => {
			void unmount(app);
			undo.destroy();
			doc.destroy();
			container.remove();
		}
	};
}

describe('the slash menu', () => {
	let host: ReturnType<typeof mount> | null = null;
	beforeEach(() => {
		host = mount(MenuHost, { target: document.body });
	});
	afterEach(() => {
		closeMenu();
		if (host !== null) void unmount(host);
		host = null;
	});

	it('a `/` opens the menu anywhere in a text block, and never in code or from a composition', async () => {
		// Mutation caught: offidia's start-or-whitespace check kept; code not excluded; the composition
		// guard dropped from the trigger.
		const { user, a } = await emptyP();
		await user.keyboard('/');
		await opened();
		expect(caretState()).toEqual([a, 1]); // focus stays in the block
		await user.keyboard('{Escape}');
		await closedMenu();

		// Mid-word: `a`, then `/` right after the letter.
		let b = '';
		const second = setup((model) => {
			[b] = model.insert({}, [{ type: 'p', html: 'a', indent: 0 }]);
		});
		const user2 = userEvent.setup();
		await tick();
		await focusAt(user2, second.txt(b), 1);
		await user2.keyboard('/');
		await opened();
		await user2.keyboard('{Escape}');
		await closedMenu();

		// After a space: `a /`.
		const { user: user3 } = await emptyP();
		await user3.keyboard('a /');
		await opened();
		await user3.keyboard('{Escape}');
		await closedMenu();

		// Inside a URL: `https:/`.
		const { user: user4 } = await emptyP();
		await user4.keyboard('https:/');
		await opened();
		await user4.keyboard('{Escape}');
		await closedMenu();

		// A code block keeps its `/` as plain text.
		let e = '';
		const fifth = setup((model) => {
			[e] = model.insert({}, [{ type: 'code', text: '', indent: 0 }]);
		});
		const user5 = userEvent.setup();
		await tick();
		await focusAt(user5, fifth.txt(e), 0);
		await user5.keyboard('/');
		await tick();
		expect(menuBox()).toBeNull();
		expect(fifth.txt(e).textContent).toBe('/');

		// A `/` inside an input method's composition opens nothing.
		const { ed: sixth, a: f } = await emptyP();
		const el = sixth.txt(f);
		el.textContent = '/';
		setCaret(el, 1);
		el.dispatchEvent(
			new InputEvent('input', { bubbles: true, inputType: 'insertText', data: '/', isComposing: true })
		);
		await tick();
		expect(menuBox()).toBeNull();
		expect(sixth.txt(f).textContent).toBe('/');
	});

	it('a URL types through: three misses leave it open on *No results*, the fourth closes it, the text stays', async () => {
		// Mutation caught: the miss rule not counting (the menu would stay open); the miss limit off by
		// one; a pick or a cut while typing.
		const { ed, user, a } = await emptyP();
		await user.keyboard('https://ex');
		await expect.poll(() => menuBox()?.querySelector('.empty')?.textContent).toBe('No results');
		await user.keyboard('.com');
		await closedMenu();
		expect(ed.txt(a).textContent).toBe('https://ex.com');
		expect(shape(ed.model)).toEqual([['p', 'https://ex.com', 0]]);
		expect(caretState()).toEqual([a, 14]);
	});

	it('it opens at the caret: its top is the caret rect bottom + 6, its left the caret rect left', async () => {
		// Mutation caught: anchored at the editable instead of the caret.
		const { ed, user, a } = await emptyP();
		await user.keyboard('/');
		const box = await opened();
		const sel = document.getSelection();
		const range = sel?.getRangeAt(0).cloneRange();
		range?.collapse(true);
		const rect = range?.getClientRects()[0];
		expect(rect).toBeDefined();
		const menuRect = box.getBoundingClientRect();
		expect(Math.abs(menuRect.top - ((rect as DOMRect).bottom + 6))).toBeLessThanOrEqual(1);
		expect(Math.abs(menuRect.left - (rect as DOMRect).left)).toBeLessThanOrEqual(1);
		expect(ed.txt(a).textContent).toBe('/');
	});

	it('`/hea` refills in place to the rows of headings, the first highlighted, no stagger restarting', async () => {
		// Mutation caught: no refill on input; the stagger restarting on refill.
		const { user } = await emptyP();
		await user.keyboard('/');
		await opened();
		await new Promise((resolve) => setTimeout(resolve, 100)); // the opening stagger is running
		await user.keyboard('hea');
		await expect.poll(rowLabels).toEqual([
			'Heading 1',
			'Heading 2',
			'Heading 3',
			'Toggle heading 1',
			'Toggle heading 2',
			'Toggle heading 3',
			'Table of contents'
		]);
		expect(menuBox()?.classList.contains('mo-in')).toBe(false); // polled the rows in, not the stagger
		expect(highlightedRow()).toBe(0);
	});

	it('`/h1` Enter becomes h1 in one step: one Ctrl+Z brings the query back', async () => {
		// Mutation caught: the cut and the conversion in two steps; the query left in.
		const { ed, user, a } = await emptyP();
		await user.keyboard('/h1');
		const was = state(ed);
		await user.keyboard('{Enter}');
		await pinned(ed, user, was, [['h1', '', 0]], [a, 0]);
	});

	it('*3 columns* puts a row of three empty paragraphs in the empty one’s place, the caret in the first; offered at full width only', async () => {
		// Mutation caught: the blocks made without a column, or one column for all; the empty paragraph kept; the caret
		// elsewhere; the rows offered inside a column, where a row cannot stand (D-049).
		const { ed, user, a } = await emptyP();
		await user.keyboard('/3 col');
		await opened();
		await expect.poll(rowLabels).toEqual(['3 columns']);
		const was = state(ed);
		await user.keyboard('{Enter}');
		await tick();
		const blocks = ed.model.blocks();
		expect(blocks.map((b) => [b.type, b.html ?? '', b.indent])).toEqual([['p', '', 0], ['p', '', 0], ['p', '', 0]]);
		const cols = new Set(blocks.map((b) => b.col));
		expect(cols.size).toBe(3);
		expect(new Set(blocks.map((b) => b.col?.split('/')[0])).size).toBe(1);
		expect(ed.container.querySelectorAll('.cols > .col')).toHaveLength(3);
		expect(caretState()).toEqual([blocks[0].id, 0]);
		await user.keyboard('{Control>}z{/Control}');
		await expect.poll(() => shape(ed.model)).toEqual(was.blocks);
		expect(ed.model.block(a)?.html).toBe('/3 col');

		await user.keyboard('{Control>}{Shift>}z{/Shift}{/Control}');
		await tick();
		const first = ed.model.blocks()[0].id;
		await focusAt(user, ed.txt(first), 0);
		await user.keyboard('/column');
		await opened();
		await expect.poll(rowLabels).not.toContain('2 columns');
	});

	it('*Block equation* turns the empty paragraph into an equation block and opens its editor at once, a paragraph waiting under it', async () => {
		// Mutation caught: the row opening an inline equation, or making no block; the editor not opening; no paragraph
		// left to write on after the block; the `/query` kept in the block.
		let a = '';
		const ed = setup((model) => {
			[a] = model.insert({}, [{ type: 'p', html: '', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(a), 0);
		await user.keyboard('/display');
		await opened();
		await expect.poll(rowLabels).toEqual(['Block equation']);
		await user.keyboard('{Enter}');
		const field = (): HTMLTextAreaElement | null => document.querySelector('[data-texpop] textarea');
		await expect.poll(() => field()?.value).toBe('');
		expect(ed.model.blocks().map((b) => [b.type, b.html ?? b.text ?? ''])).toEqual([
			['equation', ''],
			['p', '']
		]);
		await user.keyboard('a^2{Enter}');
		await expect.poll(() => ed.model.block(a)?.text).toBe('a^2');
	});

	it('*Mermaid diagram* turns the empty paragraph into an empty Mermaid code block, the caret in it and the example under it', async () => {
		// Mutation caught: the row making a plain code block (no `lang`), or none; the caret left outside the block (the
		// row taken as caretless); the `/query` kept in the code; no example shown for the empty diagram.
		let a = '';
		const ed = setup((model) => {
			[a] = model.insert({}, [{ type: 'p', html: '', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(a), 0);
		await user.keyboard('/mermaid');
		await opened();
		await expect.poll(rowLabels).toEqual(['Mermaid diagram']);
		await user.keyboard('{Enter}');
		await tick();
		expect(ed.model.block(a)).toMatchObject({ type: 'code', lang: 'mermaid', text: '' });
		expect(caretState()).toEqual([a, 0]);
		const row = ed.container.querySelector<HTMLElement>(`.blk[data-id="${a}"]`);
		expect(row?.querySelector('.mmd-msg')?.textContent).toBe(m.mermaid_example());
	});

	it('*Inline equation* cuts the `/query` and opens an empty equation editor at the caret; nothing is written until something is typed', async () => {
		// Mutation caught: the query left in; an empty equation written on the pick (Escape leaving `<span data-tex>`);
		// the equation not landing at the caret where the `/` was.
		let a = '';
		const ed = setup((model) => {
			[a] = model.insert({}, [{ type: 'p', html: 'ab', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(a), 1);
		await user.keyboard('/inline');
		await opened();
		await user.keyboard('{Enter}');
		const field = (): HTMLTextAreaElement | null => document.querySelector('[data-texpop] textarea');
		await expect.poll(() => field()?.value).toBe('');
		expect(ed.model.block(a)?.html).toBe('ab');
		await user.keyboard('{Escape}');
		await expect.poll(() => field()).toBeNull();
		expect(ed.model.block(a)?.html).toBe('ab');
		await focusAt(user, ed.txt(a), 1);
		await user.keyboard('/inline');
		await opened();
		await user.keyboard('{Enter}');
		await expect.poll(() => field()?.value).toBe('');
		await user.keyboard('q{Enter}');
		await expect.poll(() => ed.model.block(a)?.html).toBe('a<span data-tex="">q</span>b');
	});

	it('*Date* cuts the `/query`, puts today\'s date and a space at the caret in one step, and opens its popover', async () => {
		// Mutation caught: the query left in; the date of the machine's clock in another place than the reader's day, or
		// written with a time; the space after it left out; the cut and the date in two steps; the popover not opened.
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date(2026, 11, 25, 12, 0));
		try {
			let a = '';
			const ed = setup((model) => {
				[a] = model.insert({}, [{ type: 'p', html: 'ab', indent: 0 }]);
			});
			const user = userEvent.setup();
			await tick();
			await focusAt(user, ed.txt(a), 1);
			await user.keyboard('/date');
			await opened();
			expect(rowLabels()[0]).toBe('Date');
			await user.keyboard('{Enter}');
			await expect.poll(() => ed.model.block(a)?.html).toBe('a<span data-date="2026-12-25">2026-12-25</span> b');
			await expect.poll(() => document.querySelector('[data-datepop]')).not.toBeNull();
			document.querySelector<HTMLElement>('[data-datepop]')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
			await expect.poll(() => document.querySelector('[data-datepop]')).toBeNull();
			ed.undo.undo();
			await expect.poll(() => ed.model.block(a)?.html).toBe('a/dateb');
		} finally {
			vi.useRealTimers();
		}
	});

	it('*Reminder* puts tomorrow\'s date with a reminder for oneself in one step, and opens its popover', async () => {
		// Mutation caught: the row missing from the menu or its keywords; today's date put instead of tomorrow's; the
		// reminder left out, or naming another member than the one signed in; its moment not the day's 09:00 here.
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date(2026, 11, 25, 12, 0));
		const me = '55555555-5555-4555-8555-555555555555';
		const doc = new Y.Doc();
		const model = new PageModel(doc);
		const [a] = model.insert({}, [{ type: 'p', html: 'ab', indent: 0 }]);
		const undo = new PageUndo(model);
		const ops: PageOps = {
			targets: async () => [],
			append: async () => ({ ok: true, count: 0 }),
			createChild: async () => null,
			createDatabase: async () => null,
			pages: () => undefined,
			watchPages: () => () => {},
			me: () => me
		};
		const container = document.createElement('div');
		document.body.append(container);
		const app = mount(PageEditor, { target: container, props: { model, undo, pageId: 'page-1', ops } });
		try {
			const user = userEvent.setup();
			await tick();
			const el = container.querySelector<HTMLElement>(`.blk[data-id="${a}"] .txt`) as HTMLElement;
			await focusAt(user, el, 1);
			await user.keyboard('/напомн');
			await opened();
			expect(rowLabels()[0]).toBe('Reminder');
			await user.keyboard('{Enter}');
			const at = new Date(2026, 11, 26, 9, 0).toISOString().slice(0, 16) + 'Z';
			await expect
				.poll(() => model.block(a)?.html)
				.toBe(`a<span data-date="2026-12-26" data-remind="0" data-at="${at}" data-for="${me}">2026-12-26</span> b`);
			await expect.poll(() => document.querySelector('[data-datepop]')).not.toBeNull();
			document.querySelector<HTMLElement>('[data-datepop]')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
			await expect.poll(() => document.querySelector('[data-datepop]')).toBeNull();
			undo.undo();
			await expect.poll(() => model.block(a)?.html).toBe('a/напомнb');
		} finally {
			vi.useRealTimers();
			void unmount(app);
			undo.destroy();
			doc.destroy();
			container.remove();
		}
	});

	it('mid-word, only the `/query` is cut and a fresh block of the type lands after it', async () => {
		// Mutation caught: a non-empty block converted instead of a new block inserted; the cut reaching
		// past the caret.
		let a = '';
		const ed = setup((model) => {
			[a] = model.insert({}, [{ type: 'p', html: 'abcd', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(a), 2);
		await user.keyboard('/quote');
		const was = state(ed);
		await user.keyboard('{Enter}');
		await tick();
		const quoteId = ed.model.blocks()[1].id;
		await pinned(ed, user, was, [['p', 'abcd', 0], ['quote', '', 0]], [quoteId, 0]);
	});

	it('a divider gets a fresh `p` after it; a toggle heading is the heading with `toggle` and `open`', async () => {
		// Mutation caught: the divider's fresh `p` missing; the toggle flags missing.
		const { ed, user, a } = await emptyP();
		await user.keyboard('/div');
		await user.keyboard('{Enter}');
		await tick();
		expect(shape(ed.model)).toEqual([['divider', '', 0], ['p', '', 0]]);
		expect(caretState()).toEqual([ed.model.blocks()[1].id, 0]);

		const second = await emptyP();
		await second.user.keyboard('/toggle heading 2');
		await second.user.keyboard('{Enter}');
		await tick();
		expect(second.ed.model.block(second.a)?.type).toBe('h2');
		expect(second.ed.model.block(second.a)?.toggle).toBe(true);
		expect(second.ed.model.block(second.a)?.open).toBe(true);
	});

	it('the arrows move, Enter and Tab pick, Escape closes and leaves the text', async () => {
		// Mutation caught: Tab not picking; Escape deleting the query or reopening.
		const { ed, user, a } = await emptyP();
		await user.keyboard('/');
		await opened();
		await user.keyboard('{ArrowDown}{ArrowDown}');
		await user.keyboard('{Enter}');
		await tick();
		expect(ed.model.block(a)?.type).toBe('h2');

		const second = await emptyP();
		await second.user.keyboard('/cod');
		await second.user.keyboard('{Tab}');
		await tick();
		expect(second.ed.model.block(second.a)?.type).toBe('code');

		const third = await emptyP();
		await third.user.keyboard('/he');
		await opened();
		await third.user.keyboard('{Escape}');
		await closedMenu();
		expect(third.ed.txt(third.a).textContent).toBe('/he');
		await third.user.keyboard('a');
		await tick();
		expect(menuBox()).toBeNull(); // `/hea` opens nothing
		expect(third.ed.txt(third.a).textContent).toBe('/hea');
	});

	it('it closes on the caret at the `/`, the 25th character, D1’s space, the fourth miss, and Enter on *No results* splits', async () => {
		// Mutation caught: the 24 limit off by one; the miss limit off by one; D1 missing; Enter swallowed
		// on *No results*.
		const { ed, user, a } = await emptyP();
		await user.keyboard('/h');
		await opened();
		await user.keyboard('{Backspace}{Backspace}');
		await closedMenu();
		expect(ed.txt(a).textContent).toBe('');

		const second = await emptyP();
		await second.user.keyboard('/toggle heading 1 toggle '); // 24 characters after the `/`
		await expect.poll(() => menuBox() !== null).toBe(true);
		await second.user.keyboard('h'); // the 25th
		await closedMenu();

		const third = await emptyP();
		await third.user.keyboard('/zzz');
		await expect.poll(() => menuBox()?.querySelector('.empty')?.textContent).toBe('No results');
		await third.user.keyboard('z'); // the fourth miss
		await closedMenu();

		const fourth = await emptyP();
		await fourth.user.keyboard('/ '); // D1: a space right after the `/`
		await closedMenu();

		const fifth = await emptyP();
		await fifth.user.keyboard('/zz');
		await fifth.user.keyboard('{Enter}');
		await closedMenu();
		expect(shape(fifth.ed.model)).toEqual([['p', '/zz', 0], ['p', '', 0]]);
	});

	it('a click on a row picks it and the caret never left the block', async () => {
		// Mutation caught: the pick by click not reaching `applySlash`.
		const { ed, user, a } = await emptyP();
		await user.keyboard('/');
		await opened();
		const quote = menuRows().find((row) => row.querySelector('.lb')?.firstChild?.textContent?.trim() === 'Quote');
		expect(quote).toBeDefined();
		await user.click(quote as HTMLElement);
		await tick();
		expect(ed.model.block(a)?.type).toBe('quote');
		expect(document.activeElement).toBe(ed.txt(a));
	});

	it('the typing assists wait while the menu is open: `/--` leaves its dashes', async () => {
		// Mutation caught: the typing assists running while the menu is open.
		const { ed, user, a } = await emptyP();
		await user.keyboard('/--');
		await tick();
		expect(ed.txt(a).textContent).toBe('/--');
		expect(ed.model.block(a)?.html).toBe('/--');
	});

	it('a change from elsewhere closes it: Enter then splits the block, no pick', async () => {
		// Mutation caught: `closeSlashIn` removed from the observer.
		let a = '';
		const ed = setup((model) => {
			[a] = model.insert({}, [{ type: 'p', html: '', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(a), 0);
		await user.keyboard('/h');
		await opened();
		const peer = new Y.Doc();
		Y.applyUpdate(peer, Y.encodeStateAsUpdate(ed.doc));
		new PageModel(peer).setText(a, 'X/h');
		syncInto(peer, ed.doc);
		await closedMenu();
		await user.keyboard('{Enter}');
		await tick();
		expect(shape(ed.model)).toEqual([['p', 'X/h', 0], ['p', '', 0]]);
		peer.destroy();
	});

	it('mid-composition the menu refills, and a composing Enter belongs to the IME', async () => {
		// Mutation caught: `updateSlash` skipped mid-composition; `menuKeydown` placed before the
		// composition guard.
		const { ed, user, a } = await emptyP();
		await user.keyboard('/');
		await opened();
		const el = ed.txt(a);
		el.textContent = '/he';
		setCaret(el, 3);
		el.dispatchEvent(
			new InputEvent('input', { bubbles: true, inputType: 'insertCompositionText', data: 'he', isComposing: true })
		);
		await tick();
		// Ranked: the six heading rows first (their label, or a word of it, starts with `he`), then the
		// table of contents (its keyword `headings`), then To-do list — its keyword `checkbox` holds `he`,
		// a substring of the label and the words joined.
		await expect.poll(rowLabels).toEqual([
			'Heading 1',
			'Heading 2',
			'Heading 3',
			'Toggle heading 1',
			'Toggle heading 2',
			'Toggle heading 3',
			'Table of contents',
			'To-do list'
		]);
		el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, isComposing: true }));
		await tick();
		expect(menuBox()).not.toBeNull(); // the menu stays; the key was the composition's
		expect(ed.model.block(a)?.type).toBe('p');
	});

	it('End closes the open menu: Enter then splits as a plain Enter would, the text kept whole', async () => {
		// Mutation caught: the caret-move keys not closing the menu — the pick would cut to the caret and
		// delete the text after the query.
		let a = '';
		const ed = setup((model) => {
			[a] = model.insert({}, [{ type: 'p', html: 'abcd', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(a), 2);
		await user.keyboard('/h');
		await opened();
		await user.keyboard('{End}');
		await closedMenu();
		await user.keyboard('{Enter}');
		await tick();
		expect(shape(ed.model)).toEqual([['p', 'ab/hcd', 0], ['p', '', 0]]);
		expect(caretState()).toEqual([ed.model.blocks()[1].id, 0]);
	});

	it('ArrowLeft closes the open menu and walks the caret out: Enter then splits', async () => {
		// Mutation caught: ArrowLeft not among the keys that close the menu.
		const { ed, user, a } = await emptyP();
		await user.keyboard('/h');
		await opened();
		await user.keyboard('{ArrowLeft}{ArrowLeft}');
		await closedMenu();
		expect(caretState()).toEqual([a, 0]);
		await user.keyboard('{Enter}');
		await tick();
		expect(shape(ed.model)).toEqual([['p', '', 0], ['p', '/h', 0]]);
		expect(caretState()).toEqual([a, 0]);
	});

	it('ArrowLeft out of the block with the open menu into the one above: its Enter splits the upper block', async () => {
		// Mutation caught: the caret-move keys not closing the menu — the lower block's menu would take
		// the upper block's Enter.
		let a = '';
		let b = '';
		const ed = setup((model) => {
			[a] = model.insert({}, [{ type: 'p', html: 'xy', indent: 0 }]);
			[b] = model.insert({ after: a }, [{ type: 'p', html: '', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(b), 0);
		await user.keyboard('/h'); // the menu opens in B
		await opened();
		await user.keyboard('{ArrowLeft}{ArrowLeft}{ArrowLeft}'); // the first closes the menu; the rest walk into A
		await closedMenu();
		expect(caretState()).toEqual([a, 2]);
		await user.keyboard('{Enter}');
		await tick();
		expect(shape(ed.model)).toEqual([['p', 'xy', 0], ['p', '', 0], ['p', '/h', 0]]);
		expect(ed.txt(b).textContent).toBe('/h');
	});

	it('Home closes the open menu too', async () => {
		// Mutation caught: Home left out of the caret-move keys.
		let a = '';
		const ed = setup((model) => {
			[a] = model.insert({}, [{ type: 'p', html: 'abcd', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(a), 2);
		await user.keyboard('/h');
		await opened();
		await user.keyboard('{Home}');
		await closedMenu();
		expect(shape(ed.model)).toEqual([['p', 'ab/hcd', 0]]);
	});

	it('a caret moved with no key (a touch trackpad, an IME arrow), then typing, closes the menu: the text after stays', async () => {
		// Mutation caught: the tail check dropped from `updateSlash` — the query would grow over "ead" and
		// the pick would delete it.
		let a = '';
		const ed = setup((model) => {
			[a] = model.insert({}, [{ type: 'p', html: 'ead', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(a), 0);
		await user.keyboard('/h');
		await opened();
		setCaret(ed.txt(a), 5);
		await user.keyboard('ing');
		await closedMenu();
		await user.keyboard('{Enter}');
		await tick();
		expect(shape(ed.model)).toEqual([['p', '/heading', 0], ['p', '', 0]]);
	});

	it('a pick cuts exactly `/` and the query: a block whose text moved under it cuts nothing', async () => {
		// Mutation caught: the intact check removed — the stale state would cut whatever it points at.
		const { ed, user, a } = await emptyP();
		await user.keyboard('/h');
		await opened();
		const el = ed.txt(a);
		el.textContent = 'X'; // a text change under the query that fires no input event: the menu stays open
		setCaret(el, 1);
		const heading = menuRows().find((row) => row.querySelector('.lb')?.firstChild?.textContent?.trim() === 'Heading 1');
		expect(heading).toBeDefined();
		await user.click(heading as HTMLElement);
		await closedMenu();
		expect(el.textContent).toBe('X'); // nothing cut, no conversion
		expect(ed.model.block(a)?.html).toBe('/h');
	});

	it('a block destroyed with its menu open leaves the menu keys dead: Enter answers false', async () => {
		// Mutation caught: the onDestroy line removed — a stale `keysLive` would swallow the next Enter.
		let a = '';
		const ed = mountEditor((model) => {
			[a] = model.insert({}, [{ type: 'p', html: '', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(a), 0);
		await user.keyboard('/');
		await opened();
		void unmount(ed.app); // the block leaves with the editor, its menu still open
		expect(menuKeydown(new KeyboardEvent('keydown', { key: 'Enter' }))).toBe(false);
		ed.undo.destroy();
		ed.doc.destroy();
		ed.container.remove();
	});

	describe('colour rows', () => {
		it('a colour pick cuts `/query` and colours the block in one step, the caret back where the `/` was', async () => {
			// Mutation caught: the cut and the colour in two steps; the caret not put back at the `/`.
			let a = '';
			const ed = setup((model) => {
				[a] = model.insert({}, [{ type: 'p', html: 'ab', indent: 0 }]);
			});
			const user = userEvent.setup();
			await tick();
			await focusAt(user, ed.txt(a), 2);
			await user.keyboard(' /red');
			await opened();
			await user.keyboard('{Enter}');
			await tick();
			expect(ed.model.block(a)?.color).toBe('red');
			expect(shape(ed.model)).toEqual([['p', 'ab ', 0]]);
			expect(caretState()).toEqual([a, 3]);
			await user.keyboard('{Control>}z{/Control}');
			await vi.waitFor(() => expect(shape(ed.model)).toEqual([['p', 'ab /red', 0]]));
			expect(ed.model.block(a)?.color).toBeUndefined();
			expect(caretState()).toEqual([a, 7]);
		});

		it('a background name gives `x_bg` and keeps the type; Default clears a colour set before', async () => {
			// Mutation caught: the background value; Default not clearing.
			const { ed, user, a } = await emptyP();
			await user.keyboard('/blue background');
			await opened();
			await user.keyboard('{Enter}');
			await tick();
			expect(ed.model.block(a)?.color).toBe('blue_bg');
			expect(ed.model.block(a)?.type).toBe('p');

			let b = '';
			const second = setup((model) => {
				[b] = model.insert({}, [{ type: 'p', html: 'red', indent: 0, color: 'red' }]);
			});
			const user2 = userEvent.setup();
			await tick();
			await focusAt(user2, second.txt(b), 3);
			await user2.keyboard(' /default');
			await opened();
			await user2.keyboard('{Enter}');
			await tick();
			expect(second.model.block(b)?.color).toBeUndefined();
		});
	});

	describe('the actions rows', () => {
		/** The *Turn into* menu's fifteen rows, `TURN_ITEMS` order. */
		const TURN_LABELS = [
			'Text',
			'Heading 1',
			'Heading 2',
			'Heading 3',
			'Bulleted list',
			'Numbered list',
			'To-do list',
			'Toggle list',
			'Quote',
			'Callout',
			'Code',
			'Toggle heading 1',
			'Toggle heading 2',
			'Toggle heading 3',
			'Block equation'
		];

		it('/dup Enter duplicates the block with its child: the cut is inside the step, the caret at the copy’s end', async () => {
			// Mutation caught: the cut outside the step (two Ctrl+Z); the cut after the duplicate (the
			// copy holding `/dup`).
			const { ed, user, b } = await fourBlocks();
			await user.keyboard('/dup');
			await opened();
			await user.keyboard('{Enter}');
			await tick();
			expect(shape(ed.model)).toEqual([
				['p', 'Alpha', 0],
				['p', 'Bee', 0],
				['p', 'C', 1],
				['p', 'Bee', 0],
				['p', 'C', 1],
				['p', 'D', 0]
			]);
			const copy = ed.model.blocks()[3]?.id ?? '';
			expect(caretState()).toEqual([copy, 3]);
			await user.keyboard('{Control>}z{/Control}');
			await vi.waitFor(() =>
				expect(shape(ed.model)).toEqual([
					['p', 'Alpha', 0],
					['p', 'Bee/dup', 0],
					['p', 'C', 1],
					['p', 'D', 0]
				])
			);
			expect(ed.txt(b).textContent).toBe('Bee/dup');
		});

		it('/del Enter deletes the block with its child, the caret where the block menu’s Delete leaves it', async () => {
			// Mutation caught: the subtree left; the caret not the block menu's.
			const { ed, user, a, b } = await fourBlocks();
			await user.keyboard('/del');
			await opened();
			await user.keyboard('{Enter}');
			await tick();
			expect(shape(ed.model)).toEqual([
				['p', 'Alpha', 0],
				['p', 'D', 0]
			]);
			expect(caretState()).toEqual([a, 5]);
			await user.keyboard('{Control>}z{/Control}');
			await vi.waitFor(() =>
				expect(shape(ed.model)).toEqual([
					['p', 'Alpha', 0],
					['p', 'Bee/del', 0],
					['p', 'C', 1],
					['p', 'D', 0]
				])
			);
			expect(ed.txt(b).textContent).toBe('Bee/del');
		});

		it('/turn Enter opens a second menu, checked on *Text*; its pick turns the block in one step, the caret at the `/`', async () => {
			// Mutation caught: two steps; the caret not at the `/`.
			const { ed, user, b } = await fourBlocks();
			await user.keyboard('/turn');
			await opened();
			await user.keyboard('{Enter}');
			await expect.poll(rowLabels).toEqual(TURN_LABELS);
			expect(menuRows()[0]?.querySelector('.mk')).not.toBeNull(); // *Text* — the block's own kind — is checked
			await user.keyboard('{ArrowDown}{Enter}');
			await tick();
			expect(shape(ed.model)).toEqual([
				['p', 'Alpha', 0],
				['h1', 'Bee', 0],
				['p', 'C', 1],
				['p', 'D', 0]
			]);
			expect(caretState()).toEqual([b, 3]);
			await user.keyboard('{Control>}z{/Control}');
			await vi.waitFor(() => expect(ed.model.block(b)?.type).toBe('p'));
			expect(ed.txt(b).textContent).toBe('Bee/turn');
		});

		it('/turn Enter, then a letter, closes the *Turn into* menu and types as usual', async () => {
			// Mutation caught: the turn menu keeping the keys after an input.
			const { ed, user, b } = await fourBlocks();
			await user.keyboard('/turn');
			await opened();
			await user.keyboard('{Enter}');
			await expect.poll(rowLabels).toEqual(TURN_LABELS);
			await user.keyboard('x');
			await closedMenu();
			expect(ed.txt(b).textContent).toBe('Bee/turnx');
			expect(ed.model.block(b)?.type).toBe('p');
		});

		it('/turn Enter, Escape closes the *Turn into* menu and leaves the query whole', async () => {
			// Mutation caught: the query cut without a pick.
			const { ed, user, b } = await fourBlocks();
			await user.keyboard('/turn');
			await opened();
			await user.keyboard('{Enter}');
			await expect.poll(rowLabels).toEqual(TURN_LABELS);
			await user.keyboard('{Escape}');
			await closedMenu();
			expect(ed.txt(b).textContent).toBe('Bee/turn');
			expect(ed.model.block(b)?.type).toBe('p');
		});
	});

	describe('the move row', () => {
		it('/moveto Enter cuts the query and opens the picker over the block; picking *Target* moves the block in a step of its own: one Ctrl+Z brings it back, a second the query', async () => {
			// Mutation caught: `/moveto` sent along; the cut and the move in one step (one Ctrl+Z would
			// bring back `/moveto` with the block).
			const page = await beePage();
			const { user, b, calls } = page;
			try {
				await user.keyboard('/moveto');
				await opened();
				await user.keyboard('{Enter}');
				await expect.poll(() => page.txt(b).textContent).toBe('Bee'); // the query cut, nothing moved yet
				await expect.poll(() => document.querySelector('.menu-filter') !== null).toBe(true);
				expect(document.activeElement).toBe(document.querySelector('.menu-filter')); // the input holds the focus
				await user.keyboard('{Enter}'); // *Target* — the picker's first row
				await vi.waitFor(() => expect(shape(page.model)).toEqual([['p', 'Alpha', 0]]));
				expect(calls).toEqual([{ id: 'T', blocks: [{ type: 'p', indent: 0, html: 'Bee' }] }]);
				await user.keyboard('{Control>}z{/Control}');
				await vi.waitFor(() => expect(shape(page.model)).toEqual([['p', 'Alpha', 0], ['p', 'Bee', 0]]));
				expect(page.txt(b).textContent).toBe('Bee');
				await user.keyboard('{Control>}z{/Control}');
				await vi.waitFor(() => expect(page.txt(b).textContent).toBe('Bee/moveto'));
			} finally {
				page.cleanup();
			}
		});

		it('/moveto Enter, Escape closes the picker without a pick: the block stands as the cut left it, nothing written', async () => {
			// Mutation caught: a move without a pick.
			const page = await beePage();
			const { user, b, calls } = page;
			try {
				await user.keyboard('/moveto');
				await opened();
				await user.keyboard('{Enter}');
				await expect.poll(() => document.querySelector('.menu-filter') !== null).toBe(true);
				await user.keyboard('{Escape}');
				await expect.poll(() => document.querySelector('.menu-filter') === null).toBe(true);
				expect(page.txt(b).textContent).toBe('Bee');
				expect(shape(page.model)).toEqual([['p', 'Alpha', 0], ['p', 'Bee', 0]]);
				expect(calls.length).toBe(0);
			} finally {
				page.cleanup();
			}
		});

		it('with no `ops`, `/moveto` says *No results*: the menu offers no *Move to* row', async () => {
			// Mutation caught: `moves` hard-coded true at a caller — the row would stand in an editor that
			// can reach no other page.
			const page = await beePage(false);
			const { user, b } = page;
			try {
				await user.keyboard('/moveto');
				await expect.poll(() => menuBox()?.querySelector('.empty')?.textContent).toBe('No results');
				expect(rowLabels()).not.toContain('Move to');
				expect(page.txt(b).textContent).toBe('Bee/moveto');
			} finally {
				page.cleanup();
			}
		});

		it('with a move of the block in flight, `/moveto` says *No results* and the text stands', async () => {
			// Mutation caught: `updateSlash` not consulting `canMove` — the row would refill while a move
			// of the block runs.
			const page = await beePage();
			const { user, b } = page;
			const release = claimBlocks(page.model, [b]);
			expect(release).not.toBeNull();
			try {
				await user.keyboard('/moveto');
				await expect.poll(() => menuBox()?.querySelector('.empty')?.textContent).toBe('No results');
				expect(rowLabels()).not.toContain('Move to');
				expect(page.txt(b).textContent).toBe('Bee/moveto');
			} finally {
				if (release !== null) release();
				page.cleanup();
			}
		});

		it('a move claimed after the row was offered: the pick cuts nothing, opens no picker, records no step', async () => {
			// Mutation caught: the cut kept before the busy check — the block would stand cut, with no
			// picker and no word said.
			const page = await beePage();
			const { user, b } = page;
			await user.keyboard('/moveto');
			await opened();
			const release = claimBlocks(page.model, [b]);
			expect(release).not.toBeNull();
			try {
				await user.keyboard('{Enter}');
				await closedMenu();
				expect(page.txt(b).textContent).toBe('Bee/moveto'); // nothing cut
				expect(document.querySelector('.menu-filter')).toBeNull(); // no picker opened
				await user.keyboard('{Control>}z{/Control}'); // the first Ctrl+Z takes back the typed text:
				await vi.waitFor(() => expect(page.txt(b).textContent).toBe('Bee')); // no cut step stands before it
			} finally {
				if (release !== null) release();
				page.cleanup();
			}
		});
	});

	describe('the media rows', () => {
		beforeEach(() => {
			pickMock.mockClear();
		});

		it('/ima Enter turns the empty paragraph into an image, opens the picker and fills it: one undo brings `/ima` back', async () => {
			// Mutation caught: the media rows placed but the picker never opened; the cut and the
			// conversion as two steps (one undo would leave a half-cut line or a stray empty block).
			const { ed, user, a } = await emptyP();
			await user.keyboard('/ima');
			await opened();
			await user.keyboard('{Enter}');
			await vi.waitFor(() => expect(ed.model.block(a)?.type).toBe('image'));
			expect(pickMock).toHaveBeenCalledWith('image/*');
			await vi.waitFor(() => expect(ed.model.block(a)?.src).toBe(MOCK_SRC));
			ed.undo.undo(); // the upload's write is untracked; the cut and the conversion are one step
			await vi.waitFor(() => {
				expect(ed.model.block(a)?.type).toBe('p');
				expect(ed.txt(a).textContent).toBe('/ima');
			});
		});

		it('/file Enter in a written paragraph puts a file block after it, the text kept', async () => {
			// Mutation caught: a written paragraph converted (its text hidden).
			let a = '';
			const ed = setup((model) => {
				[a] = model.insert({}, [{ type: 'p', html: 'text', indent: 0 }]);
			});
			const user = userEvent.setup();
			await tick();
			await focusAt(user, ed.txt(a), 4);
			await user.keyboard('/file');
			await opened();
			await user.keyboard('{Enter}');
			await vi.waitFor(() => expect(shape(ed.model)).toEqual([['p', 'text', 0], ['file', '', 0]]));
			expect(pickMock).toHaveBeenCalledWith('');
		});

		it('/vid Enter turns the empty paragraph into a video and opens the picker for videos; /pdf for PDFs', async () => {
			// Mutation caught: the player rows wired to the file kind (a video picked into a file block), or the picker
			// left offering every file (`''`).
			pickMock.mockResolvedValueOnce(new File(['v'], 'v.mp4', { type: 'video/mp4' }));
			const first = await emptyP();
			await first.user.keyboard('/vid');
			await opened();
			await first.user.keyboard('{Enter}');
			await vi.waitFor(() => expect(first.ed.model.block(first.a)?.type).toBe('video'));
			expect(pickMock).toHaveBeenLastCalledWith('video/*');
			await vi.waitFor(() => expect(first.ed.model.block(first.a)?.src).toBe(MOCK_SRC));
			pickMock.mockResolvedValueOnce(new File(['%PDF-'], 'd.pdf', { type: 'application/pdf' }));
			const second = await emptyP();
			await second.user.keyboard('/pdf');
			await opened();
			await second.user.keyboard('{Enter}');
			await vi.waitFor(() => expect(second.ed.model.block(second.a)?.type).toBe('pdf'));
			expect(pickMock).toHaveBeenLastCalledWith('application/pdf,.pdf');
		});

		it('/bookm Enter asks for the address under the block; Enter makes the bookmark, one undo brings `/bookm` back', async () => {
			// Mutation caught: the row wired to a file picker, or a bookmark placed before an address is given (an empty
			// block left behind); a text that is no address made into one; the cut and the bookmark as two steps.
			const { ed, user, a } = await emptyP();
			await user.keyboard('/bookm');
			await opened();
			await user.keyboard('{Enter}');
			await expect.poll(() => document.activeElement?.classList.contains('menu-filter')).toBe(true);
			expect(pickMock).not.toHaveBeenCalled();
			expect(ed.model.block(a)?.type).toBe('p');
			await user.keyboard('not an address{Enter}');
			expect(ed.model.block(a)?.type).toBe('p');
			const field = document.querySelector<HTMLInputElement>('.menu-filter');
			if (field !== null) field.value = '';
			await user.keyboard('https://example.com/a{Enter}');
			await vi.waitFor(() => expect(ed.model.block(a)).toMatchObject({ type: 'bookmark', src: 'https://example.com/a' }));
			ed.undo.undo();
			await vi.waitFor(() => {
				expect(ed.model.block(a)?.type).toBe('p');
				expect(ed.txt(a).textContent).toBe('/bookm');
			});
		});

		it('/embed Enter, then Escape: the field goes, nothing is placed and `/embed` stands with the caret after it', async () => {
			// Mutation caught: an empty embed left behind by a closed field (as a closed picker leaves a file block), or
			// the `/query` cut with nothing in its place.
			const { ed, user, a } = await emptyP();
			await user.keyboard('/embed');
			await opened();
			await user.keyboard('{Enter}');
			await expect.poll(() => document.querySelector('.menu-filter') !== null).toBe(true);
			await user.keyboard('{Escape}');
			await expect.poll(() => document.querySelector('.menu-filter') === null).toBe(true);
			expect(shape(ed.model)).toEqual([['p', '/embed', 0]]);
			await vi.waitFor(() => expect(caretState()).toEqual([a, 6]));
		});
	});
});
