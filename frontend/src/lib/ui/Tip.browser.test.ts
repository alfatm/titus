/**
 * The Chromium project (see `vitest.config.ts`): the hover tip where hover, timing and layout are
 * real — the 400ms rest before it opens, the place `popups.css` and the SDK's placement give it
 * against the trigger's live rects, and offidia's rule that the first press, key or wheel anywhere
 * walks it. jsdom hovers nothing, which is why this behaviour is pinned here. Each test names in a
 * comment the mutation it catches.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import { mount, unmount } from 'svelte';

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
		// Mutation caught: the SDK's 600ms default delay (opens ~615ms after rest, outside the
		// 520ms bound); no delay at all (opens before the 350ms bound); `sideOffset` 4 (the gap is
		// wrong); the `.hint-tip` rule missing (no dark ground, wrong colours).
		mountProbe({ text: 'Titus 0.1.0', place: 'left:160px;top:120px' });
		const user = userEvent.setup();

		// The rest is the pointer's own clock — the timer starts at the `pointerover`. This box
		// stalls its timers by hundreds of milliseconds at worst (measured 409…858 for one 400ms
		// rest), so three rests are timed and the least is read: a stall can only delay an
		// opening, never hasten it, and no tooltip group is in play to open the tip at once.
		let fastestRest = Number.POSITIVE_INFINITY;
		for (let round = 0; round < 3; round++) {
			if (round > 0) {
				await user.unhover(probe());
				await wait(600); // closed, and its exit over, before the next rest
			}
			let restedAt = -1;
			probe().addEventListener('pointerover', () => (restedAt = Date.now()), { once: true });
			await user.hover(probe());
			await expect.poll(() => openTip() !== null, { timeout: 3000 }).toBe(true);
			fastestRest = Math.min(fastestRest, Date.now() - restedAt);
		}
		expect(fastestRest).toBeGreaterThanOrEqual(350); // not instant: the pointer must rest
		expect(fastestRest).toBeLessThanOrEqual(520); // offidia's 400, not the SDK's 600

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
