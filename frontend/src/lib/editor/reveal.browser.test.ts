/**
 * The Chromium project (see `vitest.config.ts`): `revealBlock` over the real editor — the closed
 * toggles above a block open through the model, its row lands in the middle of the viewport and
 * carries the flash animation. `setup` mounts the page (`editor-test-utils.ts`); each test names in
 * a comment the mutation it catches.
 */
import { describe, expect, it, vi } from 'vitest';

import '../../app.css';
import { setup, shape } from './editor-test-utils';
import { FLASH_MS, revealBlock, showRow } from './reveal';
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

		expect(revealBlock(document, ed.model, ed.undo, ids.x)).toBe(true);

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

		expect(revealBlock(document, ed.model, ed.undo, 'no-such-block')).toBe(false);

		expect(shape(ed.model)).toEqual(before);
		expect(ed.model.block(ids.t)?.open).toBeUndefined();
		expect(rowOf(ids.x)).toBeNull();
	});

	it('the opening is one undo step: one Ctrl+Z closes every fold the reveal opened', () => {
		// Mutation caught: `model.set` per fold outside `structural` — each set is a step of its own,
		// so one undo would close H but leave T open, hiding the block the member asked to see.
		let ids: Shape = { t: '', h: '', x: '' };
		const ed = setup((model) => {
			ids = shapePage(model);
		});

		expect(revealBlock(document, ed.model, ed.undo, ids.x)).toBe(true);
		expect(ed.undo.undo()).toBeDefined();

		expect(ed.model.block(ids.t)?.open).not.toBe(true);
		expect(ed.model.block(ids.h)?.open).not.toBe(true);
	});

	it('a block with no closed fold above it records no undo step at all', () => {
		// Mutation caught: `structural` called with an empty list — the member's first Ctrl+Z would
		// take back nothing visible the moment the guard against an empty list were gone.
		let id = '';
		const ed = setup((model) => {
			const [p] = model.insert({}, [{ type: 'p', html: 'Nothing hides me', indent: 0 }]);
			id = p as string;
		});
		const step = vi.spyOn(ed.undo, 'structural');

		expect(revealBlock(document, ed.model, ed.undo, id)).toBe(true);
		expect(step).not.toHaveBeenCalled();
		expect(ed.undo.canUndo()).toBe(false);
	});

	it('showRow opens nothing', () => {
		// Mutation caught: `showRow` opening the folds above the block (a read-only page would be written to); an
		// undo step recorded for a scroll.
		let ids: Shape = { t: '', h: '', x: '' };
		const ed = setup((model) => {
			ids = shapePage(model);
		});
		const before = shape(ed.model);

		expect(showRow(document, ids.x)).toBe(false);

		expect(shape(ed.model)).toEqual(before);
		expect(ed.model.block(ids.t)?.open).toBeUndefined();
		expect(ed.undo.canUndo()).toBe(false);
		expect(rowOf(ids.x)).toBeNull();
		expect(showRow(document, ids.t)).toBe(true); // a row that is drawn is shown
	});

	it('reduced motion reveals and centres the row without the flash', () => {
		// Mutation caught: the reduced-motion check dropped — the row flashes for a member who asked
		// for no animation.
		const realMatchMedia = window.matchMedia;
		window.matchMedia = ((query: string) => ({ matches: true, media: query })) as typeof window.matchMedia;
		try {
			let ids: Shape = { t: '', h: '', x: '' };
			const ed = setup((model) => {
				ids = shapePage(model);
			});

			expect(revealBlock(document, ed.model, ed.undo, ids.x)).toBe(true);

			const row = rowOf(ids.x);
			expect(row).not.toBeNull();
			const rect = (row as HTMLElement).getBoundingClientRect();
			const middle = rect.top + rect.height / 2;
			expect(middle).toBeGreaterThan(window.innerHeight / 3);
			expect(middle).toBeLessThan((window.innerHeight * 2) / 3);
			expect((row as HTMLElement).getAnimations()).toHaveLength(0);
		} finally {
			window.matchMedia = realMatchMedia;
		}
	});
});
