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
import MenuHost from './MenuHost.svelte';
import { closeMenu, menuState, openMenu } from './menu-state.svelte';
import type { MenuEntry } from './menu';

let app: ReturnType<typeof mount> | null = null;
/** Everything a test hung into the page, removed again in `afterEach`. */
const extras: Element[] = [];

function mountHost(): void {
	app = mount(MenuHost, { target: document.body });
}

/** A fixed button whose one click opens `entries` under itself. */
function makeAnchor(name: string, entries: MenuEntry[], place: string, clicks?: () => void): HTMLButtonElement {
	const button = document.createElement('button');
	button.type = 'button';
	button.textContent = name;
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
		await user.click(button);

		const box = await openedBox({ settle: false });
		expect(box.classList.contains('mo-in')).toBe(true);
		await openedBox(); // let the opening pop settle before reading any rect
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
		// Mutation caught: the press guard removed — both its legs: the element the menu stands under
		// (re-clicking the same anchor reopens it), and the press landing on the anchor's own subtree
		// (an anchor that holds the pressed element reopens it).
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

		// The second leg: a press closes the point-opened menu and lands on an element that holds the
		// element its handler would open at — the press guard keeps that closed too.
		openMenu({ x: window.innerWidth - 5, y: 5 }, [{ label: 'Point menu' }]);
		await openedWith(['Point menu']);
		const wrap = document.createElement('div');
		wrap.style.cssText = 'position:fixed;left:400px;top:120px;width:120px;height:60px';
		const held = document.createElement('button');
		held.type = 'button';
		held.textContent = 'held';
		held.style.cssText = 'width:40px;height:20px';
		wrap.append(held);
		wrap.addEventListener('click', () => openMenu(held, [{ label: 'Held menu' }]));
		document.body.append(wrap);
		extras.push(wrap);
		await user.click(wrap); // the press closes the point menu; its handler opens nothing
		await closedAgain();
		await wait(100);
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
});
