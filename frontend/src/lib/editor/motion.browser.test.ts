/**
 * The FLIP of `motion.ts` and the editor's own play, in real Chromium: the slide needs
 * `Element.animate`, real boxes and `document.getAnimations()`, which jsdom does not give.
 * Each test names in a comment the mutation it catches.
 */
import { userEvent } from 'vitest/browser';
import { afterEach, describe, expect, it } from 'vitest';
import { tick } from 'svelte';

import '../../app.css';
import { focusAt, setup } from './editor-test-utils';
import { EASE_OUT, playRows, popIn, ROW_ANIMATION_ID, snapshotRows } from './motion';

let boxes: HTMLElement[] = [];

/** A column of `.blk[data-id]` boxes, each 40px tall, top to bottom. */
function column(ids: string[]): HTMLElement {
	const box = document.createElement('div');
	for (const id of ids) addRow(box, id);
	document.body.append(box);
	boxes.push(box);
	return box;
}

function addRow(root: HTMLElement, id: string): HTMLElement {
	const row = document.createElement('div');
	row.className = 'blk';
	row.dataset.id = id;
	row.style.cssText = 'height:40px';
	root.append(row);
	return row;
}

function rowEl(root: HTMLElement, id: string): HTMLElement {
	const el = root.querySelector<HTMLElement>(`.blk[data-id="${id}"]`);
	if (el === null) throw new Error(`missing row ${id}`);
	return el;
}

/** The row animations standing over `el`, wherever they were started. */
function rowAnimations(el: Element): Animation[] {
	return document.getAnimations().filter(
		(a) => a.id === ROW_ANIMATION_ID && (a.effect as KeyframeEffect | null)?.target === el
	);
}

const framesOf = (animation: Animation): Keyframe[] =>
	((animation.effect as KeyframeEffect).getKeyframes() as unknown as Keyframe[]);

afterEach(() => {
	document.getAnimations().forEach((a) => a.cancel());
	for (const box of boxes) box.remove();
	boxes = [];
});

describe('the row FLIP', () => {
	it('slides moved rows from their old place and leaves the kept row alone', () => {
		// Mutation caught: the slide never starting (a moved row jumps); starting it from the new
		// place (no translate on the first keyframe); sliding the row that never moved too; the
		// slide running on the wrong clock or curve.
		const root = column(['keep', 'a', 'b', 'c']);
		const before = snapshotRows(root);
		expect(before).not.toBeNull();
		root.append(rowEl(root, 'a')); // the first of the three moved rows goes to the end
		expect(playRows(root, before)).toBe(3);
		const moved = rowAnimations(rowEl(root, 'a'));
		expect(moved).toHaveLength(1);
		expect(String(framesOf(moved[0] as Animation)[0]?.transform)).toBe('translate(0px, -80px)');
		expect((moved[0]?.effect as KeyframeEffect).getTiming().duration).toBe(300);
		// Chromium serializes the curve back with spaces and leading zeros; what stands behind it
		// is `EASE_OUT`.
		expect(String((moved[0]?.effect as KeyframeEffect).getTiming().easing).replace(/\s+/g, '').replace(/0\./g, '.')).toBe(
			EASE_OUT
		);
		expect(String(framesOf(rowAnimations(rowEl(root, 'b'))[0] as Animation)[0]?.transform)).toBe(
			'translate(0px, 40px)'
		);
		expect(rowAnimations(rowEl(root, 'keep'))).toHaveLength(0);
	});

	it('a row moved into the next column of a row slides from beside it, across as well as down', () => {
		// Mutation caught: the slide measuring the vertical shift alone — a row moved sideways at the same height starts
		// no slide and jumps, and one moved across and down slides only down.
		const root = document.createElement('div');
		root.innerHTML = '<div class="cols" style="display:flex;width:400px"><div class="col" style="width:200px"></div>'
			+ '<div class="col" style="width:200px"></div></div>';
		document.body.append(root);
		boxes.push(root);
		const [left, right] = root.querySelectorAll<HTMLElement>('.col');
		addRow(left, 'a');
		addRow(left, 'b');
		addRow(right, 'c');
		const before = snapshotRows(root);
		right.prepend(rowEl(root, 'a')); // `a` goes to the top of the right column: 200px across, the same height
		right.append(rowEl(root, 'b')); // `b` to the right column's end: 200px across, 40px down
		expect(playRows(root, before)).toBe(3);
		expect(String(framesOf(rowAnimations(rowEl(root, 'a'))[0] as Animation)[0]?.transform)).toBe('translate(-200px, 0px)');
		expect(String(framesOf(rowAnimations(rowEl(root, 'b'))[0] as Animation)[0]?.transform)).toBe('translate(-200px, -40px)');
	});

	it('fades in a new row, and only it', () => {
		// Mutation caught: a kept row taken for a new one (all three fade); the new row sliding
		// instead of entering; the count naming the wrong animation.
		const root = column(['a', 'b']);
		const before = snapshotRows(root);
		const fresh = addRow(root, 'c');
		expect(playRows(root, before)).toBe(1);
		expect(rowAnimations(rowEl(root, 'a'))).toHaveLength(0);
		expect(rowAnimations(rowEl(root, 'b'))).toHaveLength(0);
		const entered = rowAnimations(fresh);
		expect(entered).toHaveLength(1);
		const frames = framesOf(entered[0]);
		expect(String(frames[0].opacity)).toBe('0');
		expect(String(frames[frames.length - 1].opacity)).toBe('1');
	});

	it('a bulk of more than 40 new rows enters with no motion; 40 still enter', () => {
		// Mutation caught: the 40 gate dropped — a bulk change (a big undo) fades every new row in
		// at once; or the comparison flipped, silencing even the 40.
		const bulk = column(['keep']);
		const beforeBulk = snapshotRows(bulk);
		for (let i = 0; i < 41; i += 1) addRow(bulk, `n${i}`);
		expect(playRows(bulk, beforeBulk)).toBe(0);
		const edge = column(['keep']);
		const beforeEdge = snapshotRows(edge);
		for (let i = 0; i < 40; i += 1) addRow(edge, `n${i}`);
		expect(playRows(edge, beforeEdge)).toBe(40);
	});

	it('plays nothing when there is nothing to come from', () => {
		// Mutation caught: a null or empty `before` replayed as all-new — the first render and a
		// page switch would fade every row in.
		const root = column(['a', 'b']);
		expect(playRows(root, null)).toBe(0);
		expect(playRows(root, new Map<string, DOMRectReadOnly>())).toBe(0);
		expect(document.getAnimations().filter((a) => a.id === ROW_ANIMATION_ID)).toHaveLength(0);
	});

	it('measures nothing past six hundred rows', () => {
		// Mutation caught: the 600-row cap dropped (every re-render of a huge page measures hundreds
		// of boxes) or off by one, silencing a 600-row page that should still slide.
		const root = column(Array.from({ length: 600 }, (_, i) => `r${i}`));
		expect(snapshotRows(root)?.size).toBe(600);
		addRow(root, 'one-too-many');
		expect(snapshotRows(root)).toBeNull();
	});

	it('reduced motion slides nothing and lets a new row only fade', () => {
		// Mutation caught: the reduced-motion check dropped — a member who asked for no motion
		// watches rows slide and rise; or the fade was thrown out with the rise.
		const realMatchMedia = window.matchMedia;
		window.matchMedia = ((query: string) => ({ matches: true, media: query })) as typeof window.matchMedia;
		try {
			const root = column(['a', 'b']);
			const before = snapshotRows(root);
			root.append(rowEl(root, 'a')); // moved: under reduced motion this simply is
			const fresh = addRow(root, 'c'); // new: fades, with no rise
			expect(playRows(root, before)).toBe(1);
			expect(rowAnimations(rowEl(root, 'a'))).toHaveLength(0);
			const entered = rowAnimations(fresh);
			expect(entered).toHaveLength(1);
			for (const frame of framesOf(entered[0])) {
				expect(String(frame.transform ?? 'none')).toBe('none');
			}
			expect(String(framesOf(entered[0])[0].opacity)).toBe('0');
		} finally {
			window.matchMedia = realMatchMedia;
		}
	});
});

describe('the editor\'s own play', () => {
	it('typing a character into a block starts no row animation', async () => {
		// Mutation caught: the play keyed on the rows' re-render rather than on places that moved —
		// every keystroke would fade or slide the rows under the caret.
		const ed = setup((model) => {
			model.insert({}, [
				{ type: 'p', html: 'one', indent: 0 },
				{ type: 'p', html: 'two', indent: 0 }
			]);
		});
		const user = userEvent.setup();
		const [a] = ed.model.blocks();
		await focusAt(user, ed.txt(a.id), 3);
		await user.keyboard('x');
		await tick();
		await tick();
		expect(document.getAnimations().filter((a2) => a2.id === ROW_ANIMATION_ID)).toHaveLength(0);
	});
});

describe('the pop', () => {
	it('popIn grows from the given scale, and not under reduced motion', () => {
		// Mutation caught: the to-do's box losing its pop in the move to `popIn` (no animation, or one from full
		// size); the pop run on another clock; the reduced-motion check dropped.
		const el = document.createElement('div');
		el.style.cssText = 'width:20px;height:20px';
		document.body.append(el);
		boxes.push(el);
		const pop = popIn(el, 0.6);
		expect(pop).toBeInstanceOf(Animation);
		const effect = pop?.effect as KeyframeEffect;
		expect(String(framesOf(pop as Animation)[0]?.scale)).toBe('0.6');
		expect(effect.getTiming().duration).toBe(300);

		const realMatchMedia = window.matchMedia;
		window.matchMedia = ((query: string) => ({ matches: true, media: query })) as typeof window.matchMedia;
		try {
			expect(popIn(el, 0.6)).toBeNull();
		} finally {
			window.matchMedia = realMatchMedia;
		}
	});
});
