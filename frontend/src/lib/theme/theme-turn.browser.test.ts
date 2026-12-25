/**
 * The theme turn in real Chromium (`theme-turn.ts`): the View Transitions API, `PointerEvent` and the turn's CSS exist
 * only there. Each test names in a comment the mutation it catches.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import '../../app.css';
import { notePress, TURN_CLASS, turnTheme } from './theme-turn';
import { theme } from './theme.svelte';

const realMatchMedia = window.matchMedia;
const root = document.documentElement;

/** A `matchMedia` under which every query matches: reduced motion asked for. */
function reduceMotion(): void {
	window.matchMedia = ((query: string) => ({
		matches: true,
		media: query,
		onchange: null,
		addEventListener: () => {},
		removeEventListener: () => {},
		addListener: () => {},
		removeListener: () => {},
		dispatchEvent: () => false
	})) as unknown as typeof window.matchMedia;
}

/** Every style rule and keyframes rule of the page's sheets, `@layer` and `@media` groups walked into. */
function allRules(): CSSRule[] {
	const out: CSSRule[] = [];
	const walk = (rules: CSSRuleList): void => {
		for (const rule of rules) {
			out.push(rule);
			if (rule instanceof CSSGroupingRule) walk(rule.cssRules);
		}
	};
	for (const sheet of document.styleSheets) walk(sheet.cssRules);
	return out;
}

afterEach(() => {
	vi.restoreAllMocks();
	window.matchMedia = realMatchMedia;
	root.classList.remove(TURN_CLASS);
	delete root.dataset.theme;
	localStorage.removeItem('titus:theme');
});

describe('the theme turn', () => {
	it('a switch turns from the last press through a view transition', async () => {
		// Mutation caught: the turn never started (a plain switch); the circle centred elsewhere than the press; the
		// class left on `<html>` after the turn, which would claim every later view transition.
		document.addEventListener('pointerdown', notePress, { capture: true });
		try {
			document.body.dispatchEvent(new PointerEvent('pointerdown', { clientX: 120, clientY: 40, bubbles: true }));
		} finally {
			document.removeEventListener('pointerdown', notePress, { capture: true });
		}
		const spy = vi.spyOn(document, 'startViewTransition');
		const apply = vi.fn();
		turnTheme(apply);
		expect(spy).toHaveBeenCalledTimes(1);
		expect(root.classList.contains(TURN_CLASS)).toBe(true);
		expect(root.style.getPropertyValue('--turn-x')).toBe('120px');
		expect(root.style.getPropertyValue('--turn-y')).toBe('40px');
		await (spy.mock.results[0]?.value as ViewTransition).finished;
		expect(apply).toHaveBeenCalledTimes(1);
		// The class comes off in the chain after `finished`, a microtask or two later.
		await expect.poll(() => root.classList.contains(TURN_CLASS)).toBe(false);
	});

	it('reduced motion, or no View Transitions, switches plainly', () => {
		// Mutation caught: the reduced-motion check dropped (the circle spreads for a member who asked for stillness);
		// a call on a missing API (a browser without View Transitions throws instead of switching).
		const spy = vi.spyOn(document, 'startViewTransition');
		reduceMotion();
		const reduced = vi.fn();
		turnTheme(reduced);
		expect(reduced).toHaveBeenCalledTimes(1);
		expect(spy).not.toHaveBeenCalled();
		expect(root.classList.contains(TURN_CLASS)).toBe(false);
		window.matchMedia = realMatchMedia;
		vi.restoreAllMocks();

		Object.defineProperty(document, 'startViewTransition', { configurable: true, value: undefined });
		try {
			const missing = vi.fn();
			turnTheme(missing);
			expect(missing).toHaveBeenCalledTimes(1);
			expect(root.classList.contains(TURN_CLASS)).toBe(false);
		} finally {
			delete (document as { startViewTransition?: unknown }).startViewTransition;
		}
	});

	it('the store turns a real change and stamps a non-change plainly', async () => {
		// Mutation caught: the toggle bypassing the turn (the theme snaps over); a turn started for no change (a
		// pick of the theme already shown flashes the whole page).
		const spy = vi.spyOn(document, 'startViewTransition');
		theme.set('light');
		const settling = spy.mock.results[0]?.value as ViewTransition | undefined;
		if (settling !== undefined) await settling.finished;
		spy.mockClear();

		theme.toggle();
		expect(theme.current).toBe('dark');
		expect(spy).toHaveBeenCalledTimes(1);
		await (spy.mock.results[0]?.value as ViewTransition).finished;
		expect(root.dataset.theme).toBe('dark');

		theme.set('dark');
		expect(spy).toHaveBeenCalledTimes(1);
		expect(root.dataset.theme).toBe('dark');
	});

	it('a transition that cannot start switches plainly, and a newer turn keeps the class past the older one', async () => {
		// Mutation caught: the class left on `<html>` when `startViewTransition` throws, or `apply` not run then (the
		// appearance never switches); the older turn's end taking the class off while a newer turn still runs (its
		// circle snapping to the browser's cross-fade half way).
		const thrown = vi.spyOn(document, 'startViewTransition').mockImplementation(() => {
			throw new DOMException('no transition', 'InvalidStateError');
		});
		const plain = vi.fn();
		turnTheme(plain);
		expect(plain).toHaveBeenCalledTimes(1);
		expect(root.classList.contains(TURN_CLASS)).toBe(false);
		thrown.mockRestore();

		const ends: Array<() => void> = [];
		vi.spyOn(document, 'startViewTransition').mockImplementation(((update: () => void) => {
			update();
			const finished = new Promise<undefined>((resolve) => ends.push(() => resolve(undefined)));
			return { finished, ready: Promise.resolve(), updateCallbackDone: Promise.resolve(), skipTransition: () => {} };
		}) as unknown as typeof document.startViewTransition);
		turnTheme(() => {});
		turnTheme(() => {});
		expect(ends).toHaveLength(2);
		ends[0]?.();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(root.classList.contains(TURN_CLASS)).toBe(true);
		ends[1]?.();
		await expect.poll(() => root.classList.contains(TURN_CLASS)).toBe(false);
	});

	it('choosing System turns when the system shows the other appearance, and stamps plainly when it shows the same', async () => {
		// Mutation caught: `choose('system')` stamping the system's appearance without the turn (the page snaps
		// over), or turning even when nothing changes.
		const system = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
		const spy = vi.spyOn(document, 'startViewTransition');
		theme.set(system === 'dark' ? 'light' : 'dark');
		const settling = spy.mock.results[0]?.value as ViewTransition | undefined;
		if (settling !== undefined) await settling.finished;
		spy.mockClear();

		theme.choose('system');
		expect(theme.current).toBe(system);
		expect(spy).toHaveBeenCalledTimes(1);
		await (spy.mock.results[0]?.value as ViewTransition).finished;
		expect(root.dataset.theme).toBe(system);

		theme.choose('system');
		expect(spy).toHaveBeenCalledTimes(1);
		expect(theme.choice).toBe('system');
	});

	it('app.css carries the turn\'s rules', () => {
		// Mutation caught: the turn's CSS left out — the transition would run the browser's own cross-fade instead
		// of the circle.
		const rules = allRules();
		expect(rules.some((rule) => rule instanceof CSSKeyframesRule && rule.name === 'theme-turn')).toBe(true);
		expect(
			rules.some(
				(rule) =>
					rule instanceof CSSStyleRule &&
					rule.selectorText.includes('html.theme-turn::view-transition-new(root)')
			)
		).toBe(true);
	});
});
