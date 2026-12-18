/**
 * The Chromium project (see `vitest.config.ts`): `revealBlock` over the real editor — the closed
 * toggles above a block open through the model, its row lands in the middle of the viewport and
 * carries the flash animation. `setup` mounts the page (`editor-test-utils.ts`); each test names in
 * a comment the mutation it catches.
 */
import { describe, expect, it } from 'vitest';

import '../../app.css';
import { setup, shape } from './editor-test-utils';
import { FLASH_MS, revealBlock } from './reveal';
import type { PageModel } from './model/page';

/** The ids of the shaped page: 60 paragraphs, a closed `toggle` T, under it a closed toggle-heading
 * `h2` H carrying `toggle`, and under H the block X to find. */
interface Shape {
	t: string;
	h: string;
	x: string;
}

function shapePage(model: PageModel): Shape {
	model.insert({}, Array.from({ length: 60 }, (_one, i) => ({ type: 'p' as const, html: `Paragraph ${i}`, indent: 0 })));
	const [t] = model.insert({}, [{ type: 'toggle', html: 'Closed toggle', indent: 0 }]);
	const [h] = model.insert({}, [{ type: 'h2', html: 'Toggle heading', toggle: true, indent: 1 }]);
	const [x] = model.insert({}, [{ type: 'p', html: 'The block to find', indent: 2 }]);
	return { t: t as string, h: h as string, x: x as string };
}

const rowOf = (id: string): HTMLElement | null =>
	document.querySelector<HTMLElement>(`.blk[data-id="${id}"]`);

describe('revealBlock', () => {
	it('opens every collapsed toggle above the block, scrolls its row to the middle and flashes it', () => {
		// Mutation caught: only the nearest toggle opened (X stays hidden under H); no scroll (the
		// row lands off screen among 60 paragraphs); no flash (the eye loses the block when it lands).
		let ids: Shape = { t: '', h: '', x: '' };
		const ed = setup((model) => {
			ids = shapePage(model);
		});
		expect(rowOf(ids.x)).toBeNull(); // hidden: T closed, and H under it

		expect(revealBlock(document, ed.model, ids.x)).toBe(true);

		expect(ed.model.block(ids.t)?.open).toBe(true);
		expect(ed.model.block(ids.h)?.open).toBe(true);
		const row = rowOf(ids.x);
		expect(row).not.toBeNull();
		const rect = (row as HTMLElement).getBoundingClientRect();
		const middle = rect.top + rect.height / 2;
		expect(middle).toBeGreaterThan(window.innerHeight / 3);
		expect(middle).toBeLessThan((window.innerHeight * 2) / 3);
		const animations = (row as HTMLElement).getAnimations();
		expect(animations.length).toBeGreaterThan(0);
		expect(animations.some((one) => one.effect?.getTiming().duration === FLASH_MS)).toBe(true);
	});

	it('a block the page lacks answers false, and nothing on the page changes', () => {
		// Mutation caught: a missing block answered true — the view would never toast that the
		// linked block is gone.
		let ids: Shape = { t: '', h: '', x: '' };
		const ed = setup((model) => {
			ids = shapePage(model);
		});
		const before = shape(ed.model);

		expect(revealBlock(document, ed.model, 'no-such-block')).toBe(false);

		expect(shape(ed.model)).toEqual(before);
		expect(ed.model.block(ids.t)?.open).toBeUndefined();
		expect(rowOf(ids.x)).toBeNull();
	});
});
