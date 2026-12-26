/**
 * The Chromium project (see `vitest.config.ts`): page mentions over the real editor — where `[[` and `@`
 * open the menu and what it lists, what a pick writes in one undo step and whom it tells, the live chip's look and its
 * silence about the model, and the plain click that opens a chip at once. The harness is
 * `emoji-menu.browser.test.ts`'s over `mentionOps`-backed editors; the app shows one menu at a time, so
 * the box is found without a class. Each test names in a comment the mutation it catches.
 */
import { userEvent } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, tick, unmount } from 'svelte';
import * as Y from 'yjs';

import '../../app.css';
import MenuHost from '#lib/ui/MenuHost.svelte';
import * as m from '#lib/paraglide/messages.js';
import { closeMenu } from '#lib/ui/menu-state.svelte';
import PageEditor from './PageEditor.svelte';
import { caretState, focusAt, setup } from './editor-test-utils';
import { PageModel } from './model/page';
import { PageUndo } from './model/undo';
import type { MentionPage, MentionPerson, PageOps } from './page-ops';

// A chip opens through `goto`; the spy stands in for the router.
const gotoStub = vi.hoisted(() => vi.fn());
vi.mock('$app/navigation', () => ({ goto: gotoStub }));

// The drawing of the `anchor` icon waits for the test to let it go, so the chip is seen before it arrives.
const anchorDrawn = vi.hoisted(() => {
	let release: (svg: string) => void = () => {};
	const drawn = new Promise<string>((resolve) => (release = resolve));
	return { drawn, release: (svg: string) => release(svg) };
});
vi.mock('#lib/ui/page-icon', async (original) => {
	const real = await original<typeof import('#lib/ui/page-icon')>();
	return {
		...real,
		iconSvg: (name: string, stroke: string) => (name === 'anchor' ? anchorDrawn.drawn : real.iconSvg(name, stroke))
	};
});

/** The open menu's content, or null while none stands. */
const menuBox = (): HTMLElement | null => document.querySelector<HTMLElement>('.menu[data-slot="menu-content"]');
/** The rows' labels — the `.lb` span's own text (its hint `<small>` and the whitespace node left out). */
const rowLabels = (): string[] => {
	const box = menuBox();
	if (box === null) return [];
	return [...box.querySelectorAll<HTMLElement>('.item')].map(
		(row) => row.querySelector('.lb')?.firstChild?.textContent?.trim() ?? ''
	);
};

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

/** A `PageOps` for these tests: `pages()` answers `list`, `people()` answers `members` (no `people` without),
 * `append` and `createChild` answer nothing, and `fire` wakes the `watchPages` subscribers as a fresh tree or
 * member list answer does. */
function mentionOps(
	list: () => MentionPage[] | undefined,
	members?: () => MentionPerson[] | undefined
): { ops: PageOps; fire: () => void } {
	const subs = new Set<() => void>();
	const ops: PageOps = {
		targets: async () => [],
		append: async () => ({ ok: true, count: 0 }),
		createChild: async () => null,
		createDatabase: async () => null,
		pages: list,
		watchPages: (cb) => {
			subs.add(cb);
			return () => subs.delete(cb);
		},
		...(members === undefined ? {} : { people: members })
	};
	return { ops, fire: () => subs.forEach((cb) => cb()) };
}

const editors: Array<{ app: ReturnType<typeof mount>; undo: PageUndo; doc: Y.Doc; container: HTMLElement }> = [];

/** A fresh page with one `p` holding `html`, over an editor answering `ops` (null: no `ops` at all);
 * the test tears this editor down through the file's own `afterEach`. */
async function pageWith(html: string, ops: PageOps | null): Promise<{
	model: PageModel;
	undo: PageUndo;
	a: string;
	txt: (id: string) => HTMLElement;
}> {
	const doc = new Y.Doc();
	const model = new PageModel(doc);
	const [a] = model.insert({}, [{ type: 'p', html, indent: 0 }]);
	const undo = new PageUndo(model);
	const container = document.createElement('div');
	document.body.append(container);
	const app = mount(PageEditor, {
		target: container,
		props: ops === null ? { model, undo, pageId: 'page-1' } : { model, undo, pageId: 'page-1', ops }
	});
	editors.push({ app, undo, doc, container });
	await tick();
	return {
		model,
		undo,
		a,
		txt: (id) => {
			const el = container.querySelector<HTMLElement>(`.blk[data-id="${CSS.escape(id)}"] .txt`);
			if (el === null) throw new Error(`no editable for ${id}`);
			return el;
		}
	};
}

afterEach(() => {
	closeMenu();
	while (editors.length > 0) {
		const e = editors.pop() as (typeof editors)[number];
		void unmount(e.app);
		e.undo.destroy();
		e.doc.destroy();
		e.container.remove();
	}
});

describe('page mentions', () => {
	let host: ReturnType<typeof mount> | null = null;
	beforeEach(() => {
		host = mount(MenuHost, { target: document.body });
	});
	afterEach(() => {
		closeMenu();
		if (host !== null) void unmount(host);
		host = null;
	});

	it('[[ pla lists Plan first; Enter puts the chip and a space in, and one Ctrl+Z takes them both back', async () => {
		// Mutation caught: the ranking by score dropped (a stable tree sort would leave *Explain this*
		// first); the chip written without `data-page` (the sanitiser drops it); the space after the
		// chip left out (nowhere for the caret to stand); the cut or the chip stored outside the one
		// `structural` step (one Ctrl+Z would leave half of it).
		const pages: MentionPage[] = [
			{ id: 'p1', title: 'Plan', icon: null, path: '' },
			{ id: 'p2', title: 'Explain this', icon: null, path: '' }
		];
		const { ops } = mentionOps(() => pages);
		const h = await pageWith('', ops);
		const user = userEvent.setup();
		await focusAt(user, h.txt(h.a), 0);
		// `[` is reserved to user-event's legacy chord syntax — typed as a key descriptor
		// (`assist.browser.test.ts:69`), two presses make the `[[`.
		await user.keyboard('{[}{[}pla');
		await opened();
		expect(rowLabels()).toEqual(['Plan', 'Explain this']); // prefix (2) beats contains (1)
		await user.keyboard('{Enter}');
		await expect
			.poll(() => h.model.block(h.a)?.html)
			.toBe('<a href="#p/p1" data-page="p1">Plan</a> ');
		await expect.poll(caretState).toEqual([h.a, 5]); // after the space
		await user.keyboard('{Control>}z{/Control}');
		await expect.poll(() => h.model.block(h.a)?.html).toBe('[[pla');
		await expect.poll(caretState).toEqual([h.a, 0]); // the step's anchor: the trigger's start
	});

	it('a pick with the caret inside a link splits the link around the chip', async () => {
		// Mutation caught: the chip and its space left inside the link (an anchor nested in an anchor, the words after it
		// losing their address on the next read), or the words before or after the chip losing the address.
		const pages: MentionPage[] = [{ id: 'p1', title: 'Plan', icon: null, path: '' }];
		const { ops } = mentionOps(() => pages);
		const link = (text: string): string => `<a href="https://x.example">${text}</a>`;
		const h = await pageWith(link('ab cd'), ops);
		const user = userEvent.setup();
		await focusAt(user, h.txt(h.a), 3);
		await user.keyboard('{[}{[}pla');
		await opened();
		await user.keyboard('{Enter}');
		await expect
			.poll(() => h.model.block(h.a)?.html)
			.toBe(`${link('ab ')}<a href="#p/p1" data-page="p1">Plan</a> ${link('cd')}`);
		expect(h.txt(h.a).querySelector('a a')).toBeNull();
	});

	it('@ after a word starts nothing; @ at the line start opens the menu', async () => {
		// Mutation caught: the line-start/whitespace rule dropped (`mail@` would open the menu and its
		// Enter would eat the address); the rule too strict (the line's own `@` opening nothing).
		const pages: MentionPage[] = [{ id: 'p1', title: 'Plan', icon: null, path: '' }];
		const { ops } = mentionOps(() => pages);
		const h = await pageWith('mail', ops);
		const user = userEvent.setup();
		await focusAt(user, h.txt(h.a), 4);
		await user.keyboard('@');
		await tick();
		expect(menuBox()).toBeNull();
		expect(h.txt(h.a).textContent).toBe('mail@');
		await user.keyboard('{Home}@');
		await opened();
		expect(rowLabels()).toEqual(['Today', 'Tomorrow', 'Yesterday', 'Plan']); // the empty query: the days, then the tree
	});

	it('@ with three inputs in a row finding no page closes the menu', async () => {
		// Mutation caught: the three-miss rule dropped (the menu of an e-mail address would stand
		// forever); a miss counted twice per input (it would close after two characters).
		const pages: MentionPage[] = [{ id: 'p1', title: 'Plan', icon: null, path: '' }];
		const { ops } = mentionOps(() => pages);
		const h = await pageWith('', ops);
		const user = userEvent.setup();
		await focusAt(user, h.txt(h.a), 0);
		await user.keyboard('@');
		await opened();
		await user.keyboard('x');
		await expect.poll(() => menuBox()?.querySelector('.empty')?.textContent).toBe(m.menu_no_results());
		await user.keyboard('y');
		await tick();
		expect(menuBox()).not.toBeNull(); // the second miss still stands
		await user.keyboard('z'); // the third gives up
		await closedMenu();
		expect(h.txt(h.a).textContent).toBe('@xyz'); // what was typed stays
	});

	it('a chip shows the page’s current title, and rendering it stores nothing and re-renders nothing', async () => {
		// Mutation caught: the chip not repainted with the current title (the stored text would show);
		// the decoration writing the model or recording a step; `verifyShown` seeing the decoration as a
		// difference and rebuilding the block under the caret (the chip element would be a fresh one
		// after a keystroke, and the caret's DOM would go out from under the member).
		const pages: MentionPage[] = [{ id: 'p9', title: 'Plan Nine', icon: null, path: 'Top' }];
		const { ops, fire } = mentionOps(() => pages);
		const h = await pageWith('See <a href="#p/p9" data-page="p9">Old name</a>.', ops);
		const user = userEvent.setup();
		const chip = (): HTMLElement | null => h.txt(h.a).querySelector<HTMLElement>('a[data-page]');
		await expect.poll(() => chip()?.textContent).toBe('Plan Nine');
		const stored = h.model.block(h.a)?.html;
		expect(stored).toContain('Old name'); // the document still holds the stored text
		fire();
		fire(); // two fresh tree answers: the chips are repainted, nothing written
		await tick();
		expect(chip()?.textContent).toBe('Plan Nine');
		expect(h.model.block(h.a)?.html).toBe(stored);
		expect(h.undo.canUndo()).toBe(false); // and no undo step
		const chipEl = chip();
		await focusAt(user, h.txt(h.a), (h.txt(h.a).textContent ?? '').length);
		await user.keyboard('!'); // the next edit takes the current title into the document
		await expect.poll(() => h.model.block(h.a)?.html).toContain('Plan Nine</a>.!');
		expect(chip()).toBe(chipEl); // `verifyShown` saw no difference: the DOM was not rewritten
	});

	it('a chip whose icon is not drawn yet holds an empty box of the mark’s size, and keeps its width', async () => {
		// Mutation caught: the chip showing the plain `↗` while the icon draws (no `drawing` box, or its rule's content
		// not empty); the box not of the drawn mark's size (the chip changing width when the icon arrives); the class
		// left on after the drawing (the box over the icon).
		const pages: MentionPage[] = [{ id: 'p1', title: 'Plan', icon: 'icon:anchor:red', path: '' }];
		const { ops } = mentionOps(() => pages);
		const h = await pageWith('<a href="#p/p1" data-page="p1">Plan</a>', ops);
		const chip = h.txt(h.a).querySelector<HTMLElement>('a[data-page]');
		if (chip === null) throw new Error('no chip');
		await expect.poll(() => chip.classList.contains('drawing')).toBe(true);
		const mark = (): CSSStyleDeclaration => getComputedStyle(chip, '::before');
		expect(mark().content).toBe('""');
		const fontSize = parseFloat(getComputedStyle(chip).fontSize);
		expect(parseFloat(mark().width)).toBeCloseTo(fontSize, 1);
		const width = chip.getBoundingClientRect().width;
		anchorDrawn.release('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M0 0h24v24"/></svg>');
		await expect.poll(() => chip.style.getPropertyValue('--mention-icon')).toMatch(/^url\(/);
		expect(chip.classList.contains('drawing')).toBe(false);
		expect(chip.getBoundingClientRect().width).toBeCloseTo(width, 1);
	});

	it('a chip whose page the tree lacks reads as missing and keeps its stored text', async () => {
		// Mutation caught: the missing rule dropped (a deleted page's chip would look live); its stored
		// text replaced (there is no title to show).
		const pages: MentionPage[] = [{ id: 'p1', title: 'Plan', icon: null, path: '' }];
		const { ops } = mentionOps(() => pages);
		const h = await pageWith('<a href="#p/p9" data-page="p9">Gone page</a>', ops);
		const chip = h.txt(h.a).querySelector('a[data-page]');
		await expect.poll(() => chip?.classList.contains('missing')).toBe(true);
		expect(chip?.classList.contains('mention')).toBe(true);
		expect(chip?.getAttribute('title')).toBe(m.mention_missing());
		expect(chip?.textContent).toBe('Gone page'); // its stored text stays
	});

	it('a chip whose tree is not known any more shows its stored text and nothing of the old answer', async () => {
		// Mutations caught: an earlier `missing` class, `title` or icon left on with no tree answer; the last live title
		// kept on screen once the page is unknown or missing (the live DOM no longer knowing the stored text); the
		// decoration and the stored form disagreeing, so a keystroke re-renders the block under the caret.
		let pages: MentionPage[] | undefined = [{ id: 'p9', title: 'Plan Nine', icon: '🌿', path: '' }];
		const { ops, fire } = mentionOps(() => pages);
		const h = await pageWith('See <a href="#p/p9" data-page="p9">Old name</a>.', ops);
		const chip = h.txt(h.a).querySelector<HTMLElement>('a[data-page]') as HTMLElement;
		await expect.poll(() => chip.textContent).toBe('Plan Nine');
		expect(chip.getAttribute('data-icon')).toBe('🌿');
		pages = [];
		fire();
		await expect.poll(() => chip.classList.contains('missing')).toBe(true);
		expect(chip.textContent).toBe('Old name');
		pages = undefined; // the cache emptied
		fire();
		await expect.poll(() => chip.classList.contains('missing')).toBe(false);
		expect(chip.hasAttribute('title')).toBe(false);
		expect(chip.hasAttribute('data-icon')).toBe(false);
		expect(chip.textContent).toBe('Old name');
		const user = userEvent.setup();
		await focusAt(user, h.txt(h.a), (h.txt(h.a).textContent ?? '').length);
		await user.keyboard('!');
		await expect.poll(() => h.model.block(h.a)?.html).toContain('Old name</a>.!');
		expect(h.txt(h.a).contains(chip)).toBe(true); // the DOM was not rewritten
	});

	it('a pick whose page list went away meanwhile still puts the chip of the row picked in', async () => {
		// Mutation caught: the pick doing nothing when the tree's cache emptied while the menu stood (the typed `[[pla`
		// silently stays).
		let pages: MentionPage[] | undefined = [{ id: 'p1', title: 'Plan', icon: null, path: '' }];
		const { ops } = mentionOps(() => pages);
		const h = await pageWith('', ops);
		const user = userEvent.setup();
		await focusAt(user, h.txt(h.a), 0);
		await user.keyboard('{[}{[}pla');
		await opened();
		expect(rowLabels()).toEqual(['Plan']);
		pages = undefined; // evicted while the menu stands
		await user.keyboard('{Enter}');
		await expect.poll(() => h.model.block(h.a)?.html).toBe('<a href="#p/p1" data-page="p1">Plan</a> ');
	});

	it('a plain click on a chip opens it at once, with no card', async () => {
		// Mutation caught: the chip branch of `onPageClick` dropped (the card would stand and nothing
		// would open); the card standing beside the open page (the two are exclusive).
		const pages: MentionPage[] = [{ id: 'p9', title: 'Plan', icon: null, path: '' }];
		const { ops } = mentionOps(() => pages);
		const h = await pageWith('<a href="#p/p9" data-page="p9">Plan</a>', ops);
		const user = userEvent.setup();
		await user.click(h.txt(h.a).querySelector('a[data-page]') as HTMLElement);
		await tick();
		expect(gotoStub).toHaveBeenCalledWith('/p/p9');
		expect(document.querySelector('[data-card="link"]')).toBeNull();
	});

	const P = '33333333-3333-4333-8333-333333333333';
	const Q = '44444444-4444-4444-8444-444444444444';

	it('@an lists Ann before the page Analysis; Enter puts her chip and a space in; one Ctrl+Z takes both back', async () => {
		// Mutation caught: people listed after the pages, or not at all after an `@`; the chip written other than
		// `<span data-person="ID">@Name</span>` (the sanitiser would drop a stray attribute, but not the missing `@`);
		// the space after the chip left out; the cut or the chip stored outside the one `structural` step.
		const pages: MentionPage[] = [{ id: 'p1', title: 'Analysis', icon: null, path: '' }];
		const people: MentionPerson[] = [
			{ id: Q, name: 'Bob', email: 'bob@x.y' },
			{ id: P, name: 'Ann', email: 'ann@x.y' }
		];
		const { ops } = mentionOps(
			() => pages,
			() => people
		);
		const h = await pageWith('', ops);
		const user = userEvent.setup();
		await focusAt(user, h.txt(h.a), 0);
		await user.keyboard('@an');
		await opened();
		await expect.poll(rowLabels).toEqual(['Ann', 'Analysis']);
		expect(menuBox()?.textContent).toContain(m.mention_people());
		expect(menuBox()?.textContent).toContain('ann@x.y'); // the e-mail as the row's hint
		await user.keyboard('{Enter}');
		await expect.poll(() => h.model.block(h.a)?.html).toBe(`<span data-person="${P}">@Ann</span> `);
		await expect.poll(caretState).toEqual([h.a, 5]); // after the space
		await user.keyboard('{Control>}z{/Control}');
		await expect.poll(() => h.model.block(h.a)?.html).toBe('@an');
		await expect.poll(caretState).toEqual([h.a, 0]); // the step's anchor: the trigger's start
	});

	it('a person picked with the caret inside a link splits the link around the chip', async () => {
		// Mutation caught: the person's chip left inside the link, carrying its address, or the words after it losing
		// the address.
		const people: MentionPerson[] = [{ id: P, name: 'Ann', email: null }];
		const { ops } = mentionOps(
			() => [],
			() => people
		);
		const link = (text: string): string => `<a href="https://x.example">${text}</a>`;
		const h = await pageWith(link('ab cd'), ops);
		const user = userEvent.setup();
		await focusAt(user, h.txt(h.a), 3);
		await user.keyboard('@an');
		await opened();
		await user.keyboard('{Enter}');
		await expect
			.poll(() => h.model.block(h.a)?.html)
			.toBe(`${link('ab ')}<span data-person="${P}">@Ann</span> ${link('cd')}`);
	});

	it('[[an lists no people', async () => {
		// Mutation caught: the people listed for `[[` too.
		const pages: MentionPage[] = [{ id: 'p1', title: 'Analysis', icon: null, path: '' }];
		const people: MentionPerson[] = [{ id: P, name: 'Ann', email: null }];
		const { ops } = mentionOps(
			() => pages,
			() => people
		);
		const h = await pageWith('', ops);
		const user = userEvent.setup();
		await focusAt(user, h.txt(h.a), 0);
		await user.keyboard('{[}{[}an');
		await opened();
		await expect.poll(rowLabels).toEqual(['Analysis']);
		expect(menuBox()?.textContent).not.toContain(m.mention_people());
	});

	it('a member is found by a word of the name and by the e-mail; three inputs finding neither close the list, a member found resets the count', async () => {
		// Mutation caught: only the name's start matched (`lee`, `rob` would find nobody); a member row not counted as
		// found (`@r` would count a miss and the list close one input early); a member found not resetting the count.
		const pages: MentionPage[] = [{ id: 'p1', title: 'Plan', icon: null, path: '' }];
		const people: MentionPerson[] = [
			{ id: P, name: 'Ann Lee', email: 'ann@x.y' },
			{ id: Q, name: 'Bob Stone', email: 'robert@corp.io' }
		];
		const { ops } = mentionOps(
			() => pages,
			() => people
		);
		const h = await pageWith('', ops);
		const user = userEvent.setup();
		await focusAt(user, h.txt(h.a), 0);
		await user.keyboard('@lee');
		await opened();
		await expect.poll(rowLabels).toEqual(['Ann Lee']); // a word of the name; no page holds `lee`
		await user.keyboard('{Escape}');
		await closedMenu();
		await user.keyboard(' @rob');
		await opened();
		await expect.poll(rowLabels).toEqual(['Bob Stone']); // the e-mail
		await user.keyboard('{Escape}');
		await closedMenu();
		await user.keyboard(' @r');
		await opened();
		await expect.poll(rowLabels).toEqual(['Bob Stone']); // found by a member only
		await user.keyboard('x'); // the first miss
		await expect.poll(() => menuBox()?.querySelector('.empty')?.textContent).toBe(m.menu_no_results());
		await user.keyboard('{Backspace}'); // a member found again: the count starts over
		await expect.poll(rowLabels).toEqual(['Bob Stone']);
		await user.keyboard('xx');
		await tick();
		expect(menuBox()).not.toBeNull(); // two misses still stand
		await user.keyboard('x'); // the third gives up
		await closedMenu();
		expect(h.txt(h.a).textContent).toBe('@lee @rob @rxxx'); // what was typed stays
	});

	it('a person’s chip shows the name now, and stores nothing', async () => {
		// Mutation caught: the chip not repainted with the member's current name, or on a member list answer; the
		// e-mail not its title; the decoration writing the model or recording a step; `verifyShown` seeing the
		// decoration as a difference and rebuilding the block under the caret.
		let people: MentionPerson[] = [{ id: P, name: 'Ann', email: 'ann@x.y' }];
		const { ops, fire } = mentionOps(
			() => [],
			() => people
		);
		const stored = `Hi <span data-person="${P}">@Old</span>.`;
		const h = await pageWith(stored, ops);
		const user = userEvent.setup();
		const chip = (): HTMLElement | null => h.txt(h.a).querySelector<HTMLElement>('span[data-person]');
		await expect.poll(() => chip()?.textContent).toBe('@Ann');
		expect(chip()?.getAttribute('title')).toBe('ann@x.y');
		expect(chip()?.classList.contains('mention')).toBe(true);
		expect(chip()?.classList.contains('person')).toBe(true);
		expect(chip()?.getAttribute('contenteditable')).toBe('false');
		const chipEl = chip();
		await focusAt(user, h.txt(h.a), 1);
		people = [{ id: P, name: 'Anna Lee', email: null }];
		fire(); // the member list answered with a rename
		await tick();
		expect(chip()?.textContent).toBe('@Anna Lee');
		expect(chip()?.hasAttribute('title')).toBe(false); // no e-mail now
		expect(h.model.block(h.a)?.html).toBe(stored); // the document's bytes unchanged
		expect(h.undo.canUndo()).toBe(false);
		expect(caretState()).toEqual([h.a, 1]); // the caret stays
		await user.keyboard('!');
		await expect.poll(() => h.model.block(h.a)?.html).toBe(`H!i <span data-person="${P}">@Anna Lee</span>.`);
		expect(chip()).toBe(chipEl); // the DOM was not rewritten
	});

	it('a member without a name reads as the comment field shows them: the e-mail, else the id', async () => {
		// Mutations caught: the `@` list's row labelled by the bare name (an empty row); the chip, picked or repainted,
		// reading a bare `@`; the id shown where an e-mail stands.
		const people: MentionPerson[] = [
			{ id: P, name: ' ', email: 'nameless@x.y' },
			{ id: Q, name: '', email: null }
		];
		const { ops } = mentionOps(
			() => [],
			() => people
		);
		const h = await pageWith(`<span data-person="${Q}">@Old</span> `, ops);
		const chips = (): string[] =>
			[...h.txt(h.a).querySelectorAll<HTMLElement>('span[data-person]')].map((one) => one.textContent ?? '');
		await expect.poll(chips).toEqual([`@${Q}`]);
		const user = userEvent.setup();
		await focusAt(user, h.txt(h.a), (h.txt(h.a).textContent ?? '').length);
		await user.keyboard('@');
		await opened();
		await expect.poll(rowLabels).toEqual(['nameless@x.y', Q, 'Today', 'Tomorrow', 'Yesterday']);
		await user.keyboard('{Enter}');
		await closedMenu();
		await expect.poll(chips).toEqual([`@${Q}`, '@nameless@x.y']);
	});

	it('a person the workspace does not hold keeps the stored text, and a click on a chip opens nothing', async () => {
		// Mutation caught: a chip whose member is not in the list emptied, renamed or given another's title; the chip
		// drawn with no list at all; a click or a middle click on a person's chip opening something.
		gotoStub.mockClear();
		const open = vi.spyOn(window, 'open').mockReturnValue(null);
		const people: MentionPerson[] = [{ id: Q, name: 'Bob', email: 'bob@x.y' }];
		const { ops } = mentionOps(
			() => [],
			() => people
		);
		const h = await pageWith(`<span data-person="${P}">@Gone</span> x`, ops);
		const chip = h.txt(h.a).querySelector<HTMLElement>('span[data-person]') as HTMLElement;
		await expect.poll(() => chip.classList.contains('person')).toBe(true);
		expect(chip.textContent).toBe('@Gone');
		expect(chip.hasAttribute('title')).toBe(false);
		const user = userEvent.setup();
		await user.click(chip);
		chip.dispatchEvent(new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }));
		await tick();
		expect(gotoStub).not.toHaveBeenCalled();
		expect(open).not.toHaveBeenCalled();
		expect(document.querySelector('[data-card="link"]')).toBeNull();
		expect(getComputedStyle(chip).cursor).toBe('default');
		open.mockRestore();

		const { ops: noPeople } = mentionOps(() => []);
		const bare = await pageWith(`<span data-person="${Q}">@Stored</span>`, noPeople);
		const shown = bare.txt(bare.a).querySelector<HTMLElement>('span[data-person]');
		await expect.poll(() => shown?.classList.contains('person')).toBe(true);
		expect(shown?.textContent).toBe('@Stored'); // no list: the stored text
	});

	it('a member picked in a block’s text is told once', async () => {
		// Mutations caught: the member told at every render or input after the pick, or by an undo, a redo, a page's pick
		// or a pasted chip; a cell's pick told under the cell's key instead of its table's block.
		const ann: MentionPerson = { id: P, name: 'Ann', email: 'ann@x.y' };
		const pages: MentionPage[] = [{ id: 'p1', title: 'Plan', icon: null, path: '' }];
		const { ops, fire } = mentionOps(
			() => pages,
			() => [ann]
		);
		const told = vi.fn<NonNullable<PageOps['tellNamed']>>();
		ops.tellNamed = told;
		const h = await pageWith('', ops);
		const user = userEvent.setup();
		await focusAt(user, h.txt(h.a), 0);
		await user.keyboard('@an');
		await opened();
		await user.keyboard('{Enter}');
		await expect.poll(() => h.model.block(h.a)?.html).toBe(`<span data-person="${P}">@Ann</span> `);
		expect(told).toHaveBeenCalledTimes(1);
		expect(told).toHaveBeenCalledWith(h.a, ann);
		await user.keyboard('x');
		fire(); // a fresh member list repaints the chip
		await tick();
		await user.keyboard('{Control>}z{/Control}'); // the `x`
		await user.keyboard('{Control>}z{/Control}'); // the pick
		await expect.poll(() => h.model.block(h.a)?.html).toBe('@an');
		await user.keyboard('{Control>}{Shift>}z{/Shift}{/Control}'); // the pick again, by a redo
		await expect.poll(() => h.model.block(h.a)?.html).toBe(`<span data-person="${P}">@Ann</span> `);
		await focusAt(user, h.txt(h.a), (h.txt(h.a).textContent ?? '').length);
		await user.keyboard('{[}{[}pla');
		await opened();
		await user.keyboard('{Enter}');
		await expect.poll(() => h.model.block(h.a)?.html).toContain('data-page="p1"');
		const dt = new DataTransfer();
		dt.setData('text/html', `<span data-person="${P}">@Ann</span>`);
		dt.setData('text/plain', '@Ann');
		h.txt(h.a).dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }));
		await expect.poll(() => (h.model.block(h.a)?.html ?? '').split('data-person').length).toBe(3); // the pasted chip stands
		expect(told).toHaveBeenCalledTimes(1);

		const [t] = h.model.insert({ after: h.a }, [
			{ type: 'table', indent: 0, table: { cols: [{}], rows: [{ cells: [{ html: '' }] }] } }
		]);
		await tick();
		const cell = document.querySelector<HTMLElement>(`[data-table="${CSS.escape(t)}"]`) as HTMLElement;
		await focusAt(user, cell, 0);
		await user.keyboard('@an');
		await opened();
		await user.keyboard('{Enter}');
		await expect.poll(() => cell.querySelector('span[data-person]')).not.toBeNull();
		expect(told).toHaveBeenCalledTimes(2);
		expect(told).toHaveBeenLastCalledWith(t, ann); // the table's block, not the cell's key
	});

	it('with no ops, [[ opens no menu', async () => {
		// Mutation caught: the `ops === null` guard dropped (the menu would open on nothing and a pick
		// would be asked of an editor that cannot answer).
		let a = '';
		const ed = setup((model) => {
			[a] = model.insert({}, [{ type: 'p', html: '', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(a), 0);
		await user.keyboard('{[}{[}pla'); // `[[` as key descriptors (`assist.browser.test.ts:69`)
		await tick();
		expect(menuBox()).toBeNull();
		expect(ed.txt(a).textContent).toBe('[[pla');
	});
});

describe('dates after an @ (D-044)', () => {
	const P = '33333333-3333-4333-8333-333333333333';
	let host: ReturnType<typeof mount> | null = null;
	beforeEach(() => {
		host = mount(MenuHost, { target: document.body });
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date(2026, 11, 25, 12, 0)); // a Friday, at noon
	});
	afterEach(() => {
		vi.useRealTimers();
		closeMenu();
		if (host !== null) void unmount(host);
		host = null;
	});

	it('@ alone lists the people, then Today, Tomorrow and Yesterday, then the pages', async () => {
		// Mutation caught: the dates before the people or after the pages on an empty query; a day missing or out of order;
		// the dates section's heading left out; the full date not given as the row's hint.
		const pages: MentionPage[] = [{ id: 'p1', title: 'Plan', icon: null, path: '' }];
		const people: MentionPerson[] = [{ id: P, name: 'Ann', email: null }];
		const { ops } = mentionOps(
			() => pages,
			() => people
		);
		const h = await pageWith('', ops);
		const user = userEvent.setup();
		await focusAt(user, h.txt(h.a), 0);
		await user.keyboard('@');
		await opened();
		await expect.poll(rowLabels).toEqual(['Ann', 'Today', 'Tomorrow', 'Yesterday', 'Plan']);
		expect(menuBox()?.textContent).toContain(m.mention_dates());
		expect(menuBox()?.textContent).toContain('December 26, 2026');
	});

	it('@tom lists Tomorrow first; Enter puts the date and a space in, and one Ctrl+Z takes them both back', async () => {
		// Mutation caught: a date being typed listed after the pages; the date written other than its stored form (the
		// words of a language, or no `data-date`); the space after it left out; the pick taking more than one step.
		const pages: MentionPage[] = [{ id: 'p1', title: 'Tomato', icon: null, path: '' }];
		const { ops } = mentionOps(() => pages);
		const h = await pageWith('', ops);
		const user = userEvent.setup();
		await focusAt(user, h.txt(h.a), 0);
		await user.keyboard('@tom');
		await opened();
		await expect.poll(rowLabels).toEqual(['Tomorrow', 'Tomato']);
		await user.keyboard('{Enter}');
		await expect.poll(() => h.model.block(h.a)?.html).toBe('<span data-date="2026-12-26">2026-12-26</span> ');
		await expect.poll(caretState).toEqual([h.a, 11]); // after the space
		await user.keyboard('{Control>}z{/Control}');
		await expect.poll(() => h.model.block(h.a)?.html).toBe('@tom');
	});

	it('a member found by the first letters of a day stands before that day, and after it once the day is typed whole', async () => {
		// Mutation caught: any day the letters may begin listed first (Enter after `@th` would write Thursday for Thomas);
		// a day typed whole, or a date in digits, left behind the people.
		const people: MentionPerson[] = [
			{ id: P, name: 'Thomas', email: null },
			{ id: '44444444-4444-4444-8444-444444444444', name: 'Tomorrow Ann', email: null }
		];
		const { ops } = mentionOps(
			() => [],
			() => people
		);
		const h = await pageWith('', ops);
		const user = userEvent.setup();
		await focusAt(user, h.txt(h.a), 0);
		await user.keyboard('@th');
		await opened();
		await expect.poll(rowLabels).toEqual(['Thomas', 'December 31']);
		await user.keyboard('{Backspace}omorrow');
		await expect.poll(rowLabels).toEqual(['Tomorrow', 'Tomorrow Ann']);
	});

	it('a date half typed holds a disabled row that keeps the menu open, until the date reads whole', async () => {
		// Mutation caught: a half typed date counted as a miss (the menu closing on its third letter); the waiting row
		// pickable; a date with its time not read.
		const { ops } = mentionOps(() => []);
		const h = await pageWith('', ops);
		const user = userEvent.setup();
		await focusAt(user, h.txt(h.a), 0);
		await user.keyboard('@dec 3');
		await opened();
		await user.keyboard('1 at 3p');
		await expect.poll(rowLabels).toEqual([m.date_typing()]);
		expect(menuBox()?.querySelector('[aria-disabled="true"], [data-disabled]')).not.toBeNull();
		await user.keyboard('m');
		await expect.poll(() => rowLabels().map((one) => one.replace(/\s/gu, ' '))).toEqual(['December 31 3:00 PM']);
		await user.keyboard('{Enter}');
		await expect
			.poll(() => h.model.block(h.a)?.html)
			.toBe('<span data-date="2026-12-31T15:00">2026-12-31 15:00</span> ');
	});

	it('[[ lists no dates', async () => {
		// Mutation caught: the dates listed for `[[` too.
		const pages: MentionPage[] = [{ id: 'p1', title: 'Plan', icon: null, path: '' }];
		const { ops } = mentionOps(() => pages);
		const h = await pageWith('', ops);
		const user = userEvent.setup();
		await focusAt(user, h.txt(h.a), 0);
		await user.keyboard('{[}{[}');
		await opened();
		await expect.poll(rowLabels).toEqual(['Plan']);
		expect(menuBox()?.textContent).not.toContain(m.mention_dates());
	});
});

describe('reminders after an @ (D-045)', () => {
	const ME = '55555555-5555-4555-8555-555555555555';
	/** A moment of this browser's wall clock as a reminder stores it, in UTC. */
	const atOf = (d: Date): string => d.toISOString().slice(0, 16) + 'Z';
	/** The stored span of `date` with a reminder at its time for `ME`, `at` the moment. */
	const reminded = (date: string, at: Date): string =>
		`<span data-date="${date}" data-remind="0" data-at="${atOf(at)}" data-for="${ME}">${date.replace('T', ' ')}</span>`;
	let host: ReturnType<typeof mount> | null = null;
	beforeEach(() => {
		host = mount(MenuHost, { target: document.body });
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date(2026, 11, 25, 12, 0)); // a Friday, at noon
	});
	afterEach(() => {
		vi.useRealTimers();
		closeMenu();
		if (host !== null) void unmount(host);
		host = null;
	});

	/** An editor whose `ops` lists no pages and names `me` signed in. */
	async function remindPage(me: string | null = ME): Promise<Awaited<ReturnType<typeof pageWith>>> {
		const { ops } = mentionOps(() => []);
		return pageWith('', { ...ops, me: () => me });
	}

	it('@remind tomorrow 9:00 puts that date with a reminder at its time for the one who typed it, kept open while typed', async () => {
		// Mutation caught: the reminder's word read as a name (the menu giving up before the date); the date put with no
		// reminder, or one for another member; its moment counted from the date as UTC; the space after it left out.
		const h = await remindPage();
		const user = userEvent.setup();
		await focusAt(user, h.txt(h.a), 0);
		await user.keyboard('@rem');
		await opened();
		await expect.poll(rowLabels).toEqual([m.remind_typing()]);
		await user.keyboard('ind tomorrow 9:00');
		await expect.poll(() => rowLabels().map((one) => one.replace(/\s/gu, ' '))).toEqual(['Tomorrow 9:00 AM']);
		expect(menuBox()?.textContent).toContain(m.mention_reminders());
		await user.keyboard('{Enter}');
		await expect.poll(() => h.model.block(h.a)?.html).toBe(reminded('2026-12-26T09:00', new Date(2026, 11, 26, 9, 0)) + ' ');
	});

	it('@напомни завтра в 9 is read whatever the app speaks', async () => {
		// Mutation caught: the Russian word not taken; a bare hour after `в` not read as a time.
		const h = await remindPage();
		const user = userEvent.setup();
		await focusAt(user, h.txt(h.a), 0);
		await user.keyboard('@напомни завтра в 9');
		await opened();
		await expect.poll(() => rowLabels().map((one) => one.replace(/\s/gu, ' '))).toEqual(['Tomorrow 9:00 AM']);
		await user.keyboard('{Enter}');
		await expect.poll(() => h.model.block(h.a)?.html).toBe(reminded('2026-12-26T09:00', new Date(2026, 11, 26, 9, 0)) + ' ');
	});

	it('the bare word lists today, tomorrow and next Monday, each saying when it will remind', async () => {
		// Mutation caught: a day missing or out of order; Monday counted from today when today is one; the hint not the
		// moment (a day's reminder comes at 09:00).
		const h = await remindPage();
		const user = userEvent.setup();
		await focusAt(user, h.txt(h.a), 0);
		await user.keyboard('@remind');
		await opened();
		await expect.poll(rowLabels).toEqual(['Today', 'Tomorrow', 'December 28']);
		expect(menuBox()?.textContent?.replace(/\s/gu, ' ')).toContain('Reminder: December 28 9:00 AM');
		await user.keyboard('{ArrowDown}{ArrowDown}{Enter}');
		await expect.poll(() => h.model.block(h.a)?.html).toBe(reminded('2026-12-28', new Date(2026, 11, 28, 9, 0)) + ' ');
	});

	it('with nobody signed in known, offers no reminder', async () => {
		// Mutation caught: a reminder written for nobody, or for an empty id.
		const h = await remindPage(null);
		const user = userEvent.setup();
		await focusAt(user, h.txt(h.a), 0);
		await user.keyboard('@remind tomorrow 9:00');
		await expect.poll(() => menuBox()?.textContent?.includes(m.mention_reminders()) ?? false).toBe(false);
		expect(h.model.block(h.a)?.html).toBe('@remind tomorrow 9:00');
	});
});
