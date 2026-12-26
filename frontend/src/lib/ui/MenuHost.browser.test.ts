/**
 * The Chromium project (see `vitest.config.ts`): the menu kit where layout, focus and scrolling are
 * real — placement measured off live rects, the SDK's keyboard navigation, scroll and resize events, and
 * the look `popups.css` gives through the real `app.css` cascade. jsdom measures nothing, which is why
 * this behaviour is pinned here. The host is mounted into `document.body` with plain `mount`; anchors
 * are plain `<button>`s whose click calls `openMenu`; the input is `userEvent`. Each test names in a
 * comment the mutation it catches.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import { mount, unmount } from 'svelte';
import { Plus } from '@lucide/svelte';

import '../../app.css';
import * as m from '#lib/paraglide/messages.js';
import MenuHost from './MenuHost.svelte';
import { closeMenu, fillMenu, forgetPress, menuKeydown, menuState, openMenu } from './menu-state.svelte';
import type { MenuEntry } from './menu';

let app: ReturnType<typeof mount> | null = null;
/** Everything a test hung into the page, removed again in `afterEach`. */
const extras: Element[] = [];

function mountHost(): void {
	app = mount(MenuHost, { target: document.body });
}

/** A fixed button whose one click opens `entries` under itself. Like a real `⋯`, its name sits in a
 * child element, so `user.click` lands on that child and the press targets record it. */
function makeAnchor(name: string, entries: MenuEntry[], place: string, clicks?: () => void): HTMLButtonElement {
	const button = document.createElement('button');
	button.type = 'button';
	const inner = document.createElement('span');
	inner.textContent = name;
	button.append(inner);
	button.style.cssText = `position:fixed;${place}`;
	button.addEventListener('click', () => {
		clicks?.();
		openMenu(button, entries);
	});
	document.body.append(button);
	extras.push(button);
	return button;
}

/** A button that only counts clicks — what an outside press must still reach. */
function makeTarget(name: string, place: string, onClick: () => void): HTMLButtonElement {
	const button = document.createElement('button');
	button.type = 'button';
	button.textContent = name;
	button.style.cssText = `position:fixed;${place}`;
	button.addEventListener('click', onClick);
	document.body.append(button);
	extras.push(button);
	return button;
}

/** A focused `contenteditable` that hands its keydowns to the open keyboard menu first, the way the
 * editor does (offidia's `menuKeydown` call in a block's keydown). */
function makeEditable(): HTMLDivElement {
	const editable = document.createElement('div');
	editable.contentEditable = 'true';
	editable.style.cssText = 'position:fixed;left:80px;top:60px;width:220px;height:30px';
	editable.addEventListener('keydown', (event) => {
		menuKeydown(event);
	});
	document.body.append(editable);
	extras.push(editable);
	editable.focus();
	return editable;
}

const content = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-slot="menu-content"]');
const itemEls = (box: HTMLElement): HTMLElement[] => [
	...box.querySelectorAll<HTMLElement>('[data-slot="menu-item"]')
];
const texts = (box: HTMLElement): string[] =>
	itemEls(box).map((one) => one.textContent?.trim() ?? '');

async function openedBox(opts: { settle?: boolean } = {}): Promise<HTMLElement> {
	await expect.poll(() => content() !== null).toBe(true);
	const box = content() as HTMLElement;
	if (opts.settle !== false) {
		// Rects only read true after the opening pop has scaled the menu into place.
		await expect
			.poll(() => box.getAnimations().every((one) => one.playState === 'finished'), { timeout: 3000 })
			.toBe(true);
	}
	return box;
}

/** The open menu once it shows exactly `labels` and its rects are true again — steady across the
 * replacement of one open menu by another. */
async function openedWith(labels: string[]): Promise<HTMLElement> {
	let box = await openedBox();
	await expect
		.poll(
			() => {
				const now = content();
				if (now !== null) box = now;
				return texts(box);
			},
			{ timeout: 3000 }
		)
		.toEqual(labels);
	const settled = await openedBox();
	await expect.poll(() => texts(settled)).toEqual(labels);
	return settled;
}

/** The keyboard mode's own rows: the host draws them, so they carry no `data-slot`. */
const keyboardRows = (box: HTMLElement): HTMLElement[] => [...box.querySelectorAll<HTMLElement>('.item')];
/** Which row stands highlighted, or -1 for none. */
/** The labels of the keyboard rows the open menu shows now; none while no menu stands. */
const keyboardTexts = (): string[] => {
	const box = content();
	return box === null ? [] : keyboardRows(box).map((row) => row.textContent?.trim() ?? '');
};
const highlightedRow = (rows: HTMLElement[]): number =>
	rows.findIndex((row) => row.hasAttribute('data-highlighted'));

async function closedAgain(): Promise<void> {
	await expect.poll(() => menuState.open).toBe(false);
	await expect.poll(() => content() === null).toBe(true);
}

function within(actual: number, expected: number, slack: number): boolean {
	return Math.abs(actual - expected) <= slack;
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

afterEach(async () => {
	closeMenu();
	await wait(200); // the exit animation, so no half-removed popup rides into the next test
	if (app !== null) void unmount(app);
	app = null;
	for (const one of extras.splice(0)) one.remove();
	for (const one of document.querySelectorAll('[data-slot="menu-content"]')) one.remove();
});

describe('the menu kit', () => {
	it('opens under its anchor and lights its first row', async () => {
		// Mutation caught: `sideOffset` at 0 (the menu touches the anchor); no `focus: 'first'` (no row
		// is active on open, focus stays on the opener); the `mo-in` timer never firing (the stagger
		// class never leaves).
		mountHost();
		const button = makeAnchor('anchor', [{ label: 'Alpha' }, { label: 'Beta' }], 'left:120px;top:140px');
		const user = userEvent.setup();
		// Watched from before the press: on a busy machine the press answers after the stagger is over.
		let staggered = false;
		const seen = new MutationObserver(() => {
			if (content()?.classList.contains('mo-in') === true) staggered = true;
		});
		seen.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
		await user.click(button);

		const box = await openedBox(); // the opening pop settled before any rect is read
		seen.disconnect();
		expect(staggered).toBe(true);
		const anchorRect = button.getBoundingClientRect();
		const boxRect = box.getBoundingClientRect();
		expect(within(boxRect.top, anchorRect.bottom + 6, 1)).toBe(true);
		expect(within(boxRect.left, anchorRect.left, 1)).toBe(true);

		const first = itemEls(box)[0] as HTMLElement;
		expect(first.hasAttribute('data-highlighted')).toBe(true);
		expect(document.activeElement).toBe(first);

		await wait(600);
		expect(box.classList.contains('mo-in')).toBe(false);
	});

	it('flips above an anchor at the bottom edge and keeps 8px from the right one', async () => {
		// Mutation caught: the flip gone (the menu runs past the bottom edge); `collisionPadding`
		// removed (the menu touches the right edge instead of stopping 8px short).
		mountHost();
		const low = makeAnchor('low', [{ label: 'One' }, { label: 'Two' }], 'left:20px;bottom:10px');
		const wide = makeAnchor('wide', [{ label: 'One' }, { label: 'Two' }], 'top:20px;right:20px');
		const user = userEvent.setup();

		await user.click(low);
		const below = await openedBox();
		const lowTop = low.getBoundingClientRect().top;
		expect(below.getBoundingClientRect().bottom).toBeLessThanOrEqual(lowTop - 6 + 1);
		await user.keyboard('{Escape}');
		await closedAgain();

		await user.click(wide);
		const side = await openedWith(['One', 'Two']);
		expect(within(side.getBoundingClientRect().right, window.innerWidth - 8, 1)).toBe(true);
	});

	it('draws offidia’s menu: glass, rows, marks and states', async () => {
		// Mutation caught: `popups.css` not imported in `app.css` (no glass, no sizes), or one rule
		// lost — the radius, the 44px row, the 22px icon cell, the danger colour, the disabled 0.45,
		// the ✓, the `small` hint, the section head.
		mountHost();
		const button = makeAnchor(
			'anchor',
			[
				{ section: 'Group' },
				{ label: 'Plain', icon: Plus, hint: 'Ctrl+K' },
				{ label: 'Checked', checked: true },
				{ label: 'Off', disabled: true },
				{ label: 'Danger', danger: true }
			],
			'left:40px;top:40px'
		);
		const user = userEvent.setup();
		await user.click(button);
		const box = await openedBox();

		const style = getComputedStyle(box);
		expect(style.borderRadius).toBe('12px');
		expect(style.minWidth).toBe('240px');
		expect(style.backdropFilter).toContain('blur(16px)');

		expect(within(itemEls(box)[0]!.getBoundingClientRect().height, 44, 1)).toBe(true);
		expect(getComputedStyle(box.querySelector('.ic') as Element).width).toBe('22px');

		// The danger row's colour is the `--danger` token itself, whichever appearance is up.
		const probe = document.createElement('div');
		probe.style.color = 'var(--danger)';
		document.body.append(probe);
		extras.push(probe);
		const dangerColor = getComputedStyle(probe).color;
		const rows = itemEls(box); // the section head is no row: Plain, Checked, Off, Danger
		expect(getComputedStyle(rows[3] as Element).color).toBe(dangerColor);

		expect(getComputedStyle(rows[2] as Element).opacity).toBe('0.45');
		expect((rows[1] as HTMLElement).querySelector('.mk svg')).not.toBeNull();
		expect((rows[0] as HTMLElement).querySelector('small')?.textContent).toBe('Ctrl+K');

		// The section head stands before its rows — with the section as the first entry, it is the
		// first part of its kind in the menu.
		expect(box.querySelector('.sec')?.textContent).toBe('Group');
		expect(box.querySelector('.sec, .item')?.classList.contains('sec')).toBe(true);
	});

	it('a text icon carries its `iconStyle`', async () => {
		// Mutation caught: `iconStyle` not applied — the colour swatch's `A` would wear the row's colour;
		// the text mark handed to IconMark, which draws a letter as no icon — the swatch would be empty.
		mountHost();
		const button = makeAnchor(
			'anchor',
			[{ label: 'Red', icon: 'A', iconStyle: 'color: rgb(255, 0, 0);' }],
			'left:40px;top:40px'
		);
		const user = userEvent.setup();
		await user.click(button);
		const box = await openedBox();
		const swatch = box.querySelector('.ic span') as HTMLElement;
		expect(swatch.textContent).toBe('A');
		expect(getComputedStyle(swatch).color).toBe('rgb(255, 0, 0)');
	});

	it('drives by keys: arrows wrap, Enter and Tab pick, a disabled row runs nothing', async () => {
		// Mutation caught: `loop` off (ArrowUp from the first row stays); Enter not picking; the Tab
		// handler gone (Tab only closes, the action never runs); an action run synchronously before
		// the close (the `menuState.open` the action records is still true); a disabled row running.
		mountHost();
		const ran: Array<[string, boolean]> = [];
		const entry = (label: string, extra: Record<string, unknown> = {}): MenuEntry => ({
			label,
			action: () => ran.push([label, menuState.open]),
			...extra
		});
		const button = makeAnchor(
			'anchor',
			[entry('Alpha'), entry('Beta'), entry('Gamma')],
			'left:60px;top:60px'
		);
		const user = userEvent.setup();

		await user.click(button);
		const box = await openedBox();
		const highlighted = (): string | undefined => {
			const row = box.querySelector('[data-slot="menu-item"][data-highlighted]');
			return row?.textContent?.trim();
		};

		expect(highlighted()).toContain('Alpha');
		await user.keyboard('{ArrowDown}');
		expect(highlighted()).toContain('Beta');
		await user.keyboard('{ArrowUp}'); // back to the first row
		expect(highlighted()).toContain('Alpha');
		await user.keyboard('{ArrowUp}'); // and wrapped to the last
		expect(highlighted()).toContain('Gamma');

		await user.keyboard('{Enter}');
		await closedAgain();
		expect(ran).toEqual([['Gamma', false]]); // ran once, and after the menu had closed

		await user.click(button);
		const second = await openedBox();
		expect(itemEls(second)[0]?.hasAttribute('data-highlighted')).toBe(true);
		await user.keyboard('{Tab}'); // Tab picks, it does not merely close
		await closedAgain();
		expect(ran.map(([label]) => label)).toEqual(['Gamma', 'Alpha']);

		const quiet = makeAnchor('quiet', [{ label: 'Off', disabled: true, action: () => ran.push(['Off', false]) }], 'left:60px;top:200px');
		await user.click(quiet);
		const third = await openedBox();
		expect(itemEls(third)[0]?.hasAttribute('data-highlighted')).toBe(true);
		await user.keyboard('{Enter}');
		await wait(50);
		expect(menuState.open).toBe(true); // a disabled row answers to nothing
		expect(ran.map(([label]) => label)).toEqual(['Gamma', 'Alpha']);
	});

	it('closes on Escape, on a press that still reaches its target, on scroll and on resize — not on blur', async () => {
		// Mutation caught: `modal` left at its default (the outside press is consumed, the button's own
		// handler never runs); the scroll or resize listener removed; the `window-blur` cancel removed;
		// a scroll inside the menu closing it too.
		mountHost();
		const entries: MenuEntry[] = [{ label: 'One' }, { label: 'Two' }];
		const button = makeAnchor('anchor', entries, 'left:100px;top:60px');
		const user = userEvent.setup();

		await user.click(button);
		await openedBox();
		await user.keyboard('{Escape}');
		await closedAgain();

		let outside = 0;
		const other = makeTarget('other', 'left:100px;top:400px', () => {
			outside += 1;
		});
		await user.click(button);
		await openedBox();
		await user.click(other); // one click: closes the menu AND reaches its target
		expect(outside).toBe(1);
		await closedAgain();

		const scroller = document.createElement('div');
		scroller.style.cssText = 'position:fixed;left:0;top:0;width:80px;height:40px;overflow:auto';
		scroller.innerHTML = '<div style="height:200px"></div>';
		document.body.append(scroller);
		extras.push(scroller);

		await user.click(button);
		const box = await openedBox();
		box.dispatchEvent(new Event('scroll')); // inside the menu: the menu keeps its ground
		await wait(50);
		expect(menuState.open).toBe(true);
		scroller.dispatchEvent(new Event('scroll')); // anywhere outside closes it
		await closedAgain();

		await user.click(button);
		await openedBox();
		window.dispatchEvent(new Event('resize'));
		await closedAgain();

		await user.click(button);
		await openedBox();
		window.dispatchEvent(new Event('blur')); // offidia's menu stays while you look elsewhere
		await wait(250); // past any exit animation: a menu the SDK had closed would be gone
		expect(menuState.open).toBe(true);
		expect(content()).not.toBeNull();
	});

	it('the opener again only closes, and a second opener opens with one click', async () => {
		// Mutation caught: the press guard removed — re-clicking the open menu's own anchor (a press
		// inside it) opens it again instead of only closing; and leg 2 restored on its own — a press
		// landing on the *second* opener's child swallowing that opener's open, so one click is not
		// enough.
		mountHost();
		const one = makeAnchor('one', [{ label: 'First menu' }], 'left:100px;top:60px');
		const two = makeAnchor('two', [{ label: 'Second menu' }], 'left:100px;top:300px');
		const user = userEvent.setup();

		await user.click(one);
		await openedBox();
		await user.click(one); // the opener again: closes, and stays closed
		await closedAgain();
		await wait(100);
		expect(menuState.open).toBe(false);

		await user.click(one); // from closed, the same opener opens again
		await openedWith(['First menu']);
		await user.click(two); // one click opens the second opener's menu
		const second = await openedWith(['Second menu']);
		const twoRect = two.getBoundingClientRect();
		const secondRect = second.getBoundingClientRect();
		expect(within(secondRect.top, twoRect.bottom + 6, 1)).toBe(true);
		expect(within(secondRect.left, twoRect.left, 1)).toBe(true);

		// offidia's `popRepress` is narrower still: nothing ties a point-opened menu to an element,
		// so a press inside another opener closes it and that very click opens the other menu.
		openMenu({ x: window.innerWidth - 5, y: 5 }, [{ label: 'Point menu' }]);
		await openedWith(['Point menu']);
		await user.click(two); // one click: closes the point menu, opens two's menu
		const again = await openedWith(['Second menu']);
		const againRect = again.getBoundingClientRect();
		expect(within(againRect.top, twoRect.bottom + 6, 1)).toBe(true);
		expect(within(againRect.left, twoRect.left, 1)).toBe(true);
	});

	it('a keyboard open at the last anchor works after an outside close', async () => {
		// Mutation caught: the guard without the press-inside test — `anchor === menuState.anchor`
		// alone. The close here is a right-press: it records a press (the outside-press close) and
		// leaves no click behind to forget it, so the press stands when the keyboard click opens at
		// the same anchor again — the guard may swallow an open only for a press inside that anchor.
		mountHost();
		const one = makeAnchor('one', [{ label: 'First menu' }], 'left:100px;top:60px');
		const blank = makeTarget('blank', 'left:100px;top:400px', () => {});
		const user = userEvent.setup();

		await user.click(one);
		await openedBox();
		await user.click(blank, { button: 'right' }); // closes on the outside press — and no click follows
		await closedAgain();

		one.focus();
		await user.keyboard('{Enter}'); // a click with no pointerdown behind it, at the same anchor
		await openedWith(['First menu']);
	});

	it('a press recorded before the host’s own listener is not wiped', async () => {
		// Mutation caught: `forgetPress` ignoring its event and always clearing — when a layer
		// already lives before the host mounts, the SDK records the press (`notePress`) before the
		// host's own listener forgets it, and a forget that ignores the event wipes that press: the
		// re-pressed opener opens the menu again instead of only closing. The stand-ins mount ahead
		// of the host and play those two roles on the same press: record-first, forget-later, each
		// with the very event the press belongs to.
		let pressedEvent: Event | null = null;
		const recordFirst = (event: Event): void => {
			pressedEvent = event;
		};
		const forgetLater = (): void => {
			if (pressedEvent !== null) forgetPress(pressedEvent);
		};
		window.addEventListener('pointerdown', recordFirst, { capture: true });
		window.addEventListener('pointerup', forgetLater, { capture: true });
		try {
			mountHost();
			const one = makeAnchor('one', [{ label: 'First menu' }], 'left:100px;top:60px');
			const user = userEvent.setup();

			await user.click(one);
			await openedBox();
			await user.click(one); // the opener again: closes, and stays closed
			await closedAgain();
			await wait(100);
			expect(menuState.open).toBe(false);
		} finally {
			window.removeEventListener('pointerdown', recordFirst, { capture: true });
			window.removeEventListener('pointerup', forgetLater, { capture: true });
		}
	});

	it('a remounted host does not reopen the last menu', async () => {
		// Mutation caught: the host acting on a `generation` already past its mount — the last menu
		// pops open at its old anchor the moment a new host mounts after a session lapse.
		mountHost();
		const one = makeAnchor('one', [{ label: 'First menu' }], 'left:100px;top:60px');
		const user = userEvent.setup();

		await user.click(one);
		await openedBox();
		await user.keyboard('{Escape}');
		await closedAgain();

		void unmount(app as ReturnType<typeof mount>);
		app = null;
		mountHost(); // a fresh host, with the store's history already behind it
		await wait(200);
		expect(content()).toBeNull();
		expect(menuState.open).toBe(false);
	});

	it('a submenu opens as a fresh menu in the same place', async () => {
		// Mutation caught: a submenu row treated as a plain action — its `action` run instead of, or
		// besides, showing the entries; the old entries left standing; no focus on the new first row.
		mountHost();
		const ran: string[] = [];
		const button = makeAnchor(
			'anchor',
			[
				{
					label: 'Colour',
					submenu: [{ label: 'Sub A', action: () => ran.push('Sub A') }, { label: 'Sub B' }],
					action: () => ran.push('Colour')
				}
			],
			'left:80px;top:80px'
		);
		const user = userEvent.setup();

		await user.click(button);
		const box = await openedBox();
		const before = box.getBoundingClientRect();
		await user.click(itemEls(box)[0] as HTMLElement);

		const swapped = await openedWith(['Sub A', 'Sub B']);
		const after = swapped.getBoundingClientRect();
		expect(within(after.left, before.left, 1)).toBe(true);
		expect(within(after.top, before.top, 1)).toBe(true);
		expect(itemEls(swapped)[0]?.hasAttribute('data-highlighted')).toBe(true);
		expect(ran).toEqual([]); // no action ran on the way in

		await user.click(itemEls(swapped)[0] as HTMLElement);
		await closedAgain();
		expect(ran).toEqual(['Sub A']);
	});

	it('draws tile rows side by side, Ag in their face over the name, walked by the arrows as rows', async () => {
		// Mutation caught: tiles drawn one under the other, the style not reaching `Ag`, or a tile taken out of the rows the
		// keys walk.
		mountHost();
		const ran: string[] = [];
		const button = makeAnchor(
			'anchor',
			[
				{ label: 'Default', tile: {}, action: () => ran.push('Default') },
				{ label: 'Serif', tile: { style: 'font-family: Georgia, serif' }, checked: true, action: () => ran.push('Serif') },
				{ label: 'Small text' }
			],
			'left:80px;top:80px'
		);
		const user = userEvent.setup();
		await user.click(button);
		const box = await openedBox();
		const [first, second, third] = itemEls(box) as [HTMLElement, HTMLElement, HTMLElement];
		expect(within(first.getBoundingClientRect().top, second.getBoundingClientRect().top, 1)).toBe(true);
		expect(second.getBoundingClientRect().left).toBeGreaterThan(first.getBoundingClientRect().right - 1);
		expect(third.getBoundingClientRect().top).toBeGreaterThan(first.getBoundingClientRect().bottom - 1);
		const ag = second.querySelector<HTMLElement>('.tile-ag') as HTMLElement;
		expect(ag.textContent).toBe('Ag');
		expect(ag.getAttribute('aria-hidden')).toBe('true');
		expect(getComputedStyle(ag).fontFamily).toContain('Georgia');
		await user.keyboard('{ArrowDown}');
		await expect.poll(() => second.hasAttribute('data-highlighted')).toBe(true);
		await user.keyboard('{Enter}');
		await closedAgain();
		expect(ran).toEqual(['Serif']);
	});

	it('says a checked row’s ✓ to a screen reader, and nothing on a row not checked', async () => {
		// Mutation caught: the ✓ left as a mark for the eye only (`aria-hidden`), or the word on every row.
		mountHost();
		const button = makeAnchor(
			'anchor',
			[{ label: 'On', checked: true }, { label: 'Off' }, { label: 'Tile', tile: {}, checked: true }],
			'left:80px;top:80px'
		);
		const user = userEvent.setup();
		await user.click(button);
		const box = await openedBox();
		const rows = itemEls(box);
		expect(rows[0]?.querySelector('.sr-only')?.textContent).toBe(m.menu_checked());
		expect(rows[1]?.querySelector('.sr-only')).toBeNull();
		expect(rows[2]?.querySelector('.sr-only')?.textContent).toBe(m.menu_checked());
	});

	it('draws notes as plain lines under the rows, the menu’s description, which no key stops at', async () => {
		// Mutation caught: a note drawn as a row (a key stops at it, Enter picks it); the notes not named as the menu's
		// description, so a screen reader never reads them; a note drawn above the rows of its block.
		mountHost();
		const ran: string[] = [];
		const button = makeAnchor(
			'anchor',
			[{ label: 'Row', action: () => ran.push('Row') }, { note: '12 words · 3 blocks' }, { note: 'Less than a minute to read' }],
			'left:80px;top:80px'
		);
		const user = userEvent.setup();
		await user.click(button);
		const box = await openedBox();
		expect(itemEls(box).map((row) => row.textContent?.trim())).toEqual(['Row']);
		const notes = [...box.querySelectorAll<HTMLElement>('.notes .note')];
		expect(notes.map((one) => one.textContent)).toEqual(['12 words · 3 blocks', 'Less than a minute to read']);
		const described = (box.getAttribute('aria-describedby') ?? '').split(' ');
		expect(described.map((one) => document.getElementById(one)?.textContent)).toEqual([
			'12 words · 3 blocksLess than a minute to read'
		]);
		const row = itemEls(box)[0] as HTMLElement;
		expect(row.compareDocumentPosition(notes[0] as HTMLElement) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		await user.keyboard('{ArrowDown}');
		expect(row.hasAttribute('data-highlighted')).toBe(true);
		await user.keyboard('{Enter}');
		await closedAgain();
		expect(ran).toEqual(['Row']);
	});

	it('names no description when the menu holds no note', async () => {
		// Mutation caught: an empty description named on every menu.
		mountHost();
		const button = makeAnchor('anchor', [{ label: 'Row' }], 'left:80px;top:80px');
		const user = userEvent.setup();
		await user.click(button);
		const box = await openedBox();
		expect(box.hasAttribute('aria-describedby')).toBe(false);
	});
});

describe('the keyboard mode', () => {
	it('keeps the caret, lets typing through, and takes the arrows and the hover', async () => {
		// Mutation caught: the row's `mousemove` handler gone — the hover would not move the
		// highlight; anything that pulls focus out of the block on open — the caret would leave the
		// editable and the typed characters would never land in it; the highlight counted by entry
		// instead of by row — the section head before the rows would put it one row off. (The SDK's
		// own `focus: 'first'` finds no item to pull to: the keyboard rows are the host's.)
		mountHost();
		const editable = makeEditable();
		openMenu(
			editable.getBoundingClientRect(),
			[{ section: 'Basic' }, { label: 'One' }, { label: 'Two' }, { label: 'Three' }],
			{ keyboard: true }
		);
		const user = userEvent.setup();
		const box = await openedBox();

		expect(document.activeElement).toBe(editable); // the focus never left the block
		const rows = keyboardRows(box);
		expect(rows).toHaveLength(3);
		expect(highlightedRow(rows)).toBe(0); // the first row stands highlighted

		await user.keyboard('ab');
		expect(editable.textContent).toBe('ab'); // the typed characters landed in the block

		await user.keyboard('{ArrowDown}');
		await expect.poll(() => highlightedRow(keyboardRows(box))).toBe(1);
		expect(keyboardRows(box).filter((row) => row.hasAttribute('data-highlighted'))).toHaveLength(1);

		await user.hover(keyboardRows(box)[2] as HTMLElement);
		await expect.poll(() => highlightedRow(keyboardRows(box))).toBe(2);
	});

	it('a press on a row picks it and leaves the caret in the block', async () => {
		// Mutation caught: the menu's `mousedown` not prevented — a press on a row or on the section
		// head would take focus out of the block, which the checks between the press and the release
		// catch (the close's own focus return would hide it after the fact).
		mountHost();
		const editable = makeEditable();
		let ran = 0;
		openMenu(
			editable.getBoundingClientRect(),
			[{ section: 'Basic' }, { label: 'One' }, { label: 'Two', action: () => (ran += 1) }],
			{ keyboard: true }
		);
		const user = userEvent.setup();
		const box = await openedBox();

		const head = box.querySelector<HTMLElement>('.sec') as HTMLElement;
		await user.pointer([{ target: head, keys: '[MouseLeft>]' }]); // a press on the section head
		expect(document.activeElement).toBe(editable);
		await user.pointer([{ keys: '[MouseLeft/]' }]);
		expect(menuState.open).toBe(true); // the head is no row: nothing picked, nothing closed

		const second = keyboardRows(box)[1] as HTMLElement;
		await user.pointer([{ target: second, keys: '[MouseLeft>]' }]); // the press alone
		expect(document.activeElement).toBe(editable); // the prevented `mousedown` kept it there
		await user.pointer([{ keys: '[MouseLeft/]' }]); // the release: the click picks the row
		await Promise.resolve(); // the action rides the microtask behind the close
		expect(ran).toBe(1);
		await closedAgain();
		expect(document.activeElement).toBe(editable);
	});

	it('a refill shows at once, without the opening stagger', async () => {
		// Mutation caught: the `fills` effect missing — the content would keep `mo-in` (the stagger
		// waiting for its 520ms timer) instead of dropping it with the new rows.
		mountHost();
		const editable = makeEditable();
		openMenu(editable.getBoundingClientRect(), [{ label: 'One' }, { label: 'Two' }], { keyboard: true });
		const box = await openedBox({ settle: false });
		expect(box.classList.contains('mo-in')).toBe(true);
		await wait(50); // well within the stagger's turn

		fillMenu([{ label: 'New' }, { label: 'Rows' }]);
		await expect
			.poll(() => (content() as HTMLElement).classList.contains('mo-in'), { timeout: 250 })
			.toBe(false); // the stagger left with the refill, not with the timer
		await expect
			.poll(() => keyboardRows(content() as HTMLElement).map((row) => row.textContent?.trim()))
			.toEqual(['New', 'Rows']);
		expect(highlightedRow(keyboardRows(content() as HTMLElement))).toBe(0);
	});

	it('wears the menu’s own class, and the slash rows box their icon', async () => {
		// Mutation caught: `cls` dropped — no `menu-slash` on the content; the `.menu-slash` rule
		// missing from `popups.css` — the icon cell would stay the plain 22px square.
		mountHost();
		const editable = makeEditable();
		openMenu(editable.getBoundingClientRect(), [{ label: 'One', icon: Plus }], {
			keyboard: true,
			cls: 'menu-slash'
		});
		const box = await openedBox();
		expect(box.classList.contains('menu-slash')).toBe(true);

		const style = getComputedStyle(box.querySelector('.ic') as Element);
		expect(style.width).toBe('30px');
		expect(style.height).toBe('30px');
		expect(style.borderTopWidth).toBe('1px');
		expect(style.borderTopStyle).toBe('solid');
		expect(style.borderRadius).toBe('7px');
	});

	it('shows one No results line when the entries hold no row', async () => {
		// Mutation caught: the empty row missing — a menu opened with nothing to pick would stand blank.
		mountHost();
		const editable = makeEditable();
		openMenu(editable.getBoundingClientRect(), [], { keyboard: true });
		const box = await openedBox();

		const empty = box.querySelectorAll('.empty');
		expect(empty).toHaveLength(1);
		expect((empty[0] as HTMLElement).textContent).toBe('No results');
		expect(getComputedStyle(empty[0] as HTMLElement).padding).toBe('8px 14px');
	});

	it('keeps the highlighted row in view', async () => {
		// Mutation caught: the keep-in-view effect removed — ArrowUp to the last row would light a
		// row scrolled out of the menu.
		mountHost();
		const editable = makeEditable();
		const entries: MenuEntry[] = Array.from({ length: 20 }, (_, i) => ({ label: `Row ${i}` }));
		openMenu(editable.getBoundingClientRect(), entries, { keyboard: true });
		const user = userEvent.setup();
		await openedBox();

		await user.keyboard('{ArrowUp}'); // from the first row, round to the last
		await expect
			.poll(() => {
				const box = content() as HTMLElement;
				const rows = keyboardRows(box);
				if (highlightedRow(rows) !== 19) return false;
				const rowRect = (rows[19] as HTMLElement).getBoundingClientRect();
				return rowRect.bottom <= box.getBoundingClientRect().bottom + 1;
			})
			.toBe(true);
	});

	it('closes on an outside press and on the editor’s Escape, each running onClose once', async () => {
		// Mutation caught: an SDK close not reaching `closed()` — a press outside would leave the
		// keys live and `onClose` unrun.
		mountHost();
		const editable = makeEditable();
		const closedOne: number[] = [];
		openMenu(editable.getBoundingClientRect(), [{ label: 'One' }], {
			keyboard: true,
			onClose: () => closedOne.push(1)
		});
		const user = userEvent.setup();
		await openedBox();

		const other = makeTarget('other', 'left:400px;top:400px', () => {});
		await user.click(other); // one press outside: the menu closes and the press reaches its target
		await closedAgain();
		expect(closedOne).toHaveLength(1);

		const closedTwo: number[] = [];
		openMenu(editable.getBoundingClientRect(), [{ label: 'Two' }], {
			keyboard: true,
			onClose: () => closedTwo.push(1)
		});
		await openedBox();
		editable.focus(); // the press on `other` had moved focus; the caret is back in the block
		await user.keyboard('{Escape}'); // through `menuKeydown`, as the editor's own Escape
		await closedAgain();
		expect(closedTwo).toHaveLength(1);
	});

	it('closeMenu then openMenu in one tick shows the new menu, and only the old one hears its close', async () => {
		// Mutation caught: the host's close effect not skipping a close an open came after — the new
		// menu would never show, its `onClose` would run, and the editor's keys would go dead.
		mountHost();
		const editable = makeEditable();
		const closes: string[] = [];
		openMenu(editable.getBoundingClientRect(), [{ label: 'A' }], { keyboard: true, onClose: () => closes.push('a') });
		await expect.poll(keyboardTexts).toEqual(['A']);
		closeMenu();
		openMenu(editable.getBoundingClientRect(), [{ label: 'B1' }, { label: 'B2' }], {
			keyboard: true,
			onClose: () => closes.push('b')
		});
		await expect.poll(keyboardTexts).toEqual(['B1', 'B2']);
		await wait(300); // past any exit animation a wrongly closed menu would play
		expect(menuState.open).toBe(true);
		expect(closes).toEqual(['a']);
		const down = new KeyboardEvent('keydown', { key: 'ArrowDown', cancelable: true });
		expect(menuKeydown(down)).toBe(true);
	});

	it('a host that goes away with a keyboard menu open hands the editor its keys back', async () => {
		// Mutation caught: no close on the host's destroy — the store would still say open, the
		// editor's Enter would run the gone menu's row, and its `onClose` would never run.
		mountHost();
		const editable = makeEditable();
		const ran: string[] = [];
		openMenu(editable.getBoundingClientRect(), [{ label: 'A', action: () => ran.push('action') }], {
			keyboard: true,
			onClose: () => ran.push('close')
		});
		await expect.poll(keyboardTexts).toEqual(['A']);
		if (app !== null) void unmount(app);
		app = null;
		expect(menuState.open).toBe(false);
		const enter = new KeyboardEvent('keydown', { key: 'Enter', cancelable: true });
		expect(menuKeydown(enter)).toBe(false);
		await Promise.resolve();
		expect(ran).toEqual(['close']);
	});
});
