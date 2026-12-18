/**
 * The Chromium project (see `vitest.config.ts`): the hover tip where hover, timing and layout are
 * real — the 400ms rest before it opens, the place `popups.css` and the SDK's placement give it
 * against the trigger's live rects, and offidia's rule that the first press, key or wheel anywhere
 * walks it. jsdom hovers nothing, which is why this behaviour is pinned here. Each test names in a
 * comment the mutation it catches.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { flushSync, mount, unmount } from 'svelte';

import '../../app.css';
import TipProbe from '../test-support/TipProbe.svelte';

let app: ReturnType<typeof mount> | null = null;

/** The tip while it stands open; the content itself is in the page from the start, hidden. */
const openTip = (): HTMLElement | null =>
	document.querySelector<HTMLElement>('[data-slot="tooltip-content"][data-open]');
const probe = (): HTMLElement => document.querySelector<HTMLElement>('.probe') as HTMLElement;

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** The open tip once its opening pop has scaled it into place: rects read true only then. */
async function openedTip(): Promise<HTMLElement> {
	await expect
		.poll(
			() => {
				const tip = openTip();
				return tip !== null && tip.getAnimations().every((one) => one.playState === 'finished');
			},
			{ timeout: 3000 }
		)
		.toBe(true);
	const tip = openTip();
	if (tip === null) throw new Error('the tip closed while it was settling');
	return tip;
}

function mountProbe(props: { text: string; place?: string }): void {
	app = mount(TipProbe, { target: document.body, props });
}

afterEach(async () => {
	await wait(150); // the tip's exit, so no half-removed tip rides into the next test
	if (app !== null) void unmount(app);
	app = null;
});

describe('the hover tip', () => {
	it('opens after a 400ms rest, centred 8px under its trigger, in offidia’s dark', async () => {
		// Mutation caught: the SDK's 600ms default delay (still shut at 400ms); no delay at all (open
		// before 399ms); `sideOffset` 4 (the gap is wrong); the `.hint-tip` rule missing (no dark
		// ground, wrong colours).
		mountProbe({ text: 'Titus 0.1.0', place: 'left:160px;top:120px' });
		const user = userEvent.setup();

		// The rest is timed on a fake clock: the pointer arrives, and 399ms later the tip is still
		// shut, 1ms after that it stands — offidia's 400, exactly, whatever the machine's load.
		flushSync(); // the trigger's listeners are bound
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		try {
			probe().dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }));
			vi.advanceTimersByTime(399);
			flushSync();
			expect(openTip()).toBeNull(); // not before the rest is over
			vi.advanceTimersByTime(1);
			flushSync();
			expect(openTip()).not.toBeNull(); // offidia's 400, not the SDK's 600
		} finally {
			vi.useRealTimers();
		}
		await user.hover(probe()); // the real pointer now rests on it, for the place and the colours

		const tip = await openedTip();
		expect(tip.textContent?.trim()).toBe('Titus 0.1.0');

		const tipRect = tip.getBoundingClientRect();
		const probeRect = probe().getBoundingClientRect();
		expect(Math.abs(tipRect.top - (probeRect.bottom + 8))).toBeLessThanOrEqual(1);
		expect(Math.abs((tipRect.left + tipRect.right) / 2 - (probeRect.left + probeRect.right) / 2)).toBeLessThanOrEqual(1);
		expect(getComputedStyle(tip).backgroundColor).toBe('rgba(15, 15, 15, 0.92)');
	});

	it('a key anywhere walks an open tip, and so does the wheel', async () => {
		// Mutation caught: either window listener removed — the tip outlives the key (or the
		// wheel) that should have walked it at once.
		mountProbe({ text: 'Gone at a touch of the key', place: 'left:200px;top:150px' });
		const user = userEvent.setup();

		await user.hover(probe());
		await expect.poll(() => openTip() !== null, { timeout: 2000 }).toBe(true);
		window.dispatchEvent(new KeyboardEvent('keydown', { key: 'x' }));
		await expect.poll(() => openTip()).toBeNull();

		// Reopen it — and now it is the wheel that walks it.
		await user.unhover(probe());
		await wait(120);
		await user.hover(probe());
		await expect.poll(() => openTip() !== null, { timeout: 2000 }).toBe(true);
		window.dispatchEvent(new WheelEvent('wheel', { deltaY: 3 }));
		await expect.poll(() => openTip()).toBeNull();
	});
});
