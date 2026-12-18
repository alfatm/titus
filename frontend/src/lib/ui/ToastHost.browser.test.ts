/**
 * The Chromium project (see `vitest.config.ts`): the toast where layout and timing are real — the
 * one-at-a-time queue under one id, the place and look `popups.css` gives it through the real
 * `app.css` cascade, the bump a replacing message plays, and the action that comes and goes with
 * the toast. The host is mounted into `document.body` with plain `mount`; the client project's
 * `page-tree.svelte.test.ts` mocks this module, so the wire-facing side is tested there. Each test
 * names in a comment the mutation it catches.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { mount, unmount } from 'svelte';

import '../../app.css';
import ToastHost from './ToastHost.svelte';
import { toast, toaster } from './toast.svelte';

let app: ReturnType<typeof mount> | null = null;

const regionEl = (): HTMLElement | null => document.querySelector<HTMLElement>('.toast-region');
const toastEls = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('[data-slot="toast"]')];
const toastEl = (): HTMLElement | null => toastEls()[0] ?? null;
const reading = (text: string): boolean => toastEl()?.textContent?.trim() === text;
/** What screen readers hear: the polite live region the SDK announces through. */
const announced = (): string => document.querySelector('[role="status"]')?.textContent ?? '';

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function mountHost(): void {
	app = mount(ToastHost, { target: document.body });
}

afterEach(async () => {
	toaster.dismiss();
	await wait(250); // the exit animation, so no half-removed toast rides into the next test
	if (app !== null) void unmount(app);
	app = null;
	vi.restoreAllMocks();
});

describe('the toast', () => {
	it('shows one announced toast, bottom-centre 24px up, in the glass pill', async () => {
		// Mutation caught: `side="top"` / `align="start"` on the region (the data attributes lie);
		// the `.toast-region` rule missing (the region sits at the top of the page, no width rule,
		// not centred); the `.toast` radius lost.
		mountHost();
		toast('Saved');

		await expect.poll(() => toastEls().length).toBe(1);
		await expect.poll(() => announced()).toContain('Saved');
		expect(reading('Saved')).toBe(true);

		const region = regionEl() as HTMLElement;
		expect(region.dataset.side).toBe('bottom');
		expect(region.dataset.align).toBe('center');
		const rect = region.getBoundingClientRect();
		expect(Math.abs(rect.bottom - (window.innerHeight - 24))).toBeLessThanOrEqual(1);
		expect(Math.abs((rect.left + rect.right) / 2 - window.innerWidth / 2)).toBeLessThanOrEqual(1);
		expect(getComputedStyle(toastEl() as HTMLElement).borderRadius).toBe('14px');
	});

	it('a second message replaces the one on screen and restarts its timer', async () => {
		// Mutation caught: a second toast added instead of an update (the element of *A* keeps its
		// text and the queued one outlives the first); the timer not restarted (*B* rides out *A*'s
		// 400ms and is gone at the 550ms look).
		mountHost();
		const t0 = Date.now();
		toast('A', { duration: 400 });
		await expect.poll(() => reading('A')).toBe(true);

		await wait(Math.max(0, 250 - (Date.now() - t0)));
		const elA = toastEl() as HTMLElement;
		toast('B', { duration: 400 });
		// The same element now reads *B*: the queue holds the one toast under the one id.
		await expect.poll(() => elA.textContent?.trim()).toBe('B');
		expect(toastEls()).toEqual([elA]);

		await wait(Math.max(0, 550 - (Date.now() - t0)));
		expect(toastEl()).not.toBeNull();
		expect((toastEl() as HTMLElement).hasAttribute('data-ending-style')).toBe(false);
		expect(reading('B')).toBe(true);

		await expect.poll(() => toastEl() === null, { timeout: 1500 }).toBe(true);
		expect(Date.now() - t0).toBeLessThanOrEqual(1100 + 400); // 400 of its own from ~250, plus the exit
	});

	it('a message over a live toast bumps it, the first one only arrives', async () => {
		// Mutation caught: the bump effect removed (no bounce over a live toast); offidia's 442ms
		// replaced by another length, or the spring by a curve that is not a `linear()` one.
		mountHost();
		const animateSpy = vi.spyOn(Element.prototype, 'animate');
		const isBump = (call: unknown[]): boolean => {
			const frames = call[0];
			return Array.isArray(frames) && (frames[0] as { scale?: string })?.scale === '0.96';
		};
		const bumpCalls = (): number => animateSpy.mock.calls.filter(isBump).length;

		toast('First', { duration: 2000 });
		await expect.poll(() => reading('First')).toBe(true);
		expect(bumpCalls()).toBe(0); // the toast that arrives alone does not bounce

		toast('Second', { duration: 2000 });
		await expect.poll(() => bumpCalls()).toBe(1);
		const call = (animateSpy.mock.calls.find(isBump) ?? []) as unknown as [
			[{ scale: string }, { scale: string }],
			KeyframeAnimationOptions | undefined
		];
		expect(call[0]).toEqual([{ scale: '0.96' }, { scale: '1' }]);
		expect(call[1]?.duration).toBe(442);
		expect(String(call[1]?.easing)).toMatch(/^linear\(/);
		expect(animateSpy.mock.contexts).toContain(toastEl());
		expect(reading('Second')).toBe(true);
	});

	it('an action shows its button, runs once, and leaves no stale action behind', async () => {
		// Mutation caught: the `action` key left out of the update (a plain word after an action
		// toast still offers the stale *Undo*); the action button wired to nothing; a press that
		// runs the action but keeps the toast up.
		mountHost();
		const user = userEvent.setup();
		const run = vi.fn();
		toast('Gone', { action: { label: 'Undo', run } });

		await expect.poll(() => document.querySelector<HTMLElement>('.toast-act')?.textContent?.trim()).toBe('Undo');

		await user.click(document.querySelector('.toast-act') as HTMLElement);
		expect(run).toHaveBeenCalledTimes(1);
		await expect.poll(() => toastEl() === null).toBe(true); // the toast leaves

		toast('Plain');
		await expect.poll(() => reading('Plain')).toBe(true);
		expect(document.querySelector('.toast-act')).toBeNull();

		// And on the update path, where a replaced message drops the action: an action toast that
		// a plain word takes over while both are on screen.
		toast('Gone again', { action: { label: 'Undo', run } });
		await expect.poll(() => document.querySelector('.toast-act') !== null).toBe(true);
		toast('Plain again');
		await expect.poll(() => reading('Plain again')).toBe(true);
		expect(document.querySelector('.toast-act')).toBeNull();
		expect(run).toHaveBeenCalledTimes(1);
	});

	it('does not outlive its host: a remount after sign-out shows no old toast', async () => {
		// Mutation caught: no dismiss on the host's destroy — the SDK keeps the toast queued with its
		// timer paused, and the next host (the next member's shell) would offer the last one's *Undo*.
		mountHost();
		toast('Moved Plans to trash', { action: { label: 'Undo', run: () => {} } });
		await expect.poll(() => toastEl() !== null).toBe(true);
		if (app !== null) void unmount(app);
		app = null;
		mountHost();
		await wait(300);
		expect(toastEl()).toBeNull();
	});
});
