/**
 * Rows of columns on the screen (D-049): drawn side by side by their shares, one under another on a narrow window,
 * nothing sticking out of a narrow column; a list's numbers start anew in each column; the gap between two columns is a
 * control — ← →, a drag and a double click share the width anew as one undo step, written when let go and never onto
 * a row gone meanwhile — and only a gap where the page cannot change.
 */
import { page, userEvent } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { mount, tick, unmount } from 'svelte';

import PageEditor from './PageEditor.svelte';
import { setup, syncInto } from './editor-test-utils';
import { placesOf } from './model/columns';
import { PageModel } from './model/page';
import { PageUndo } from './model/undo';
import type { NewBlock } from './model/schema';
import '../../app.css';

const PNG =
	'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

beforeEach(async () => {
	await page.viewport(1200, 900);
});

/** `top`, then a row of two columns — `a1`, `a2` | `b1` —, then `end`; the row's name and the columns' keys. */
function twoColumns(model: PageModel): { ids: string[]; row: string; keys: [string, string] } {
	const ids = model.insert({}, [
		{ type: 'p', html: 'top', indent: 0 },
		{ type: 'p', html: 'one', indent: 0, col: 'r/ka' },
		{ type: 'p', html: 'two', indent: 0, col: 'r/ka' },
		{ type: 'p', html: 'three', indent: 0, col: 'r/kb' },
		{ type: 'p', html: 'end', indent: 0 }
	]);
	const place = placesOf(model.blocks()).get(ids[1]);
	if (place == null) throw new Error('no row');
	return { ids, row: place.row, keys: ['ka', 'kb'] };
}

/** The shares of row `row` by column key, as the page holds them. */
function shares(model: PageModel, row: string): Record<string, number> {
	const out: Record<string, number> = {};
	for (const place of placesOf(model.blocks()).values()) if (place !== null && place.row === row) out[place.key] = place.share;
	return out;
}

function cols(container: HTMLElement): HTMLElement[] {
	return [...container.querySelectorAll<HTMLElement>('.blocks > .cols > .col')];
}

function gap(container: HTMLElement): HTMLElement {
	const el = container.querySelector<HTMLElement>('.blocks > .cols > .col-gap');
	if (el === null) throw new Error('no gap');
	return el;
}

describe('a row of columns as drawn', () => {
	it('stands side by side by its shares, its blocks in their columns, and one under another on a narrow window', async () => {
		// Mutation caught: the rows drawn as one list; a share not drawn; the gap not 46px; the narrow rule dropped.
		let row = '';
		const ed = setup((model) => {
			row = twoColumns(model).row;
			model.setShares(row, { ka: 2, kb: 1 });
		});
		await tick();
		const [a, b] = cols(ed.container);
		expect([...a.querySelectorAll<HTMLElement>(':scope > .blk')].map((el) => el.textContent?.trim())).toEqual(['one', 'two']);
		expect([...b.querySelectorAll<HTMLElement>(':scope > .blk')].map((el) => el.textContent?.trim())).toEqual(['three']);
		const ra = a.getBoundingClientRect();
		const rb = b.getBoundingClientRect();
		expect(Math.abs(ra.top - rb.top)).toBeLessThan(1);
		expect(rb.left - ra.right).toBeCloseTo(46, 0);
		expect(ra.width / rb.width).toBeCloseTo(2, 1);

		await page.viewport(600, 900);
		await tick();
		const na = a.getBoundingClientRect();
		const nb = b.getBoundingClientRect();
		expect(nb.top).toBeGreaterThanOrEqual(na.bottom - 1);
		expect(Math.abs(na.width - nb.width)).toBeLessThan(1);
		expect(gap(ed.container).getBoundingClientRect().width).toBe(0);
	});

	it('draws a row’s name met again after a full-width block as a second row, each answering for itself', async () => {
		// Mutation caught: the rows of columns told apart by their name alone (two of one name: the page draws nothing).
		const ed = setup((model) => {
			const ids = model.insert({}, [
				{ type: 'p', html: 'a1', indent: 0, col: 'r/ka' },
				{ type: 'p', html: 'b1', indent: 0, col: 'r/kb' },
				{ type: 'p', html: 'b2', indent: 0, col: 'r/kb' },
				{ type: 'p', html: 'c1', indent: 0, col: 'r/kc' }
			]);
			model.insert({ after: ids[1], col: null }, [{ type: 'p', html: 'between', indent: 0 }]);
		});
		await tick();
		const texts = [...ed.container.querySelectorAll<HTMLElement>('.blocks > *')]
			.filter((el) => el.matches('.cols, .blk'))
			.map((el) => [...(el.matches('.cols') ? el.querySelectorAll<HTMLElement>('.blk') : [el])].map((b) => b.textContent?.trim()));
		expect(texts).toEqual([['a1', 'b1'], ['between'], ['b2', 'c1']]);
		const names = [...ed.container.querySelectorAll<HTMLElement>('.blocks > .cols')].map((el) => el.dataset.row);
		expect(new Set(names).size).toBe(2);
	});

	it('numbers a list anew in each column and after the row', async () => {
		// Mutation caught: one counter running across the columns and on after the row.
		const ed = setup((model) => {
			model.insert({}, [
				{ type: 'number', html: 'x', indent: 0 },
				{ type: 'number', html: 'a', indent: 0, col: 'r/ka' },
				{ type: 'number', html: 'b', indent: 0, col: 'r/ka' },
				{ type: 'number', html: 'c', indent: 0, col: 'r/kb' },
				{ type: 'number', html: 'y', indent: 0 }
			]);
		});
		await tick();
		const marks = [...ed.container.querySelectorAll<HTMLElement>('.blk .marker')].map((el) => el.textContent);
		expect(marks).toEqual(['1.', '1.', '2.', '1.', '1.']);
	});

	it('keeps a table, a code block, a picture and a long word inside a narrow column, wide window or narrow', async () => {
		// Mutation caught: a column without `min-width: 0` (its content widens it over the next one); a table or code
		// that does not scroll within its column.
		const long = 'Donaudampfschifffahrtsgesellschaftskapitänsmützenabzeichenhersteller'.repeat(2);
		const columns: NewBlock[] = [];
		for (const key of ['k1', 'k2', 'k3', 'k4', 'k5']) {
			columns.push(
				{ type: 'p', html: long, indent: 0, col: `r/${key}` },
				{ type: 'code', text: 'const x = "' + 'y'.repeat(200) + '";', indent: 0, col: `r/${key}` },
				{ type: 'image', html: '', src: PNG, width: 900, indent: 0, col: `r/${key}` },
				{
					type: 'table',
					indent: 0,
					col: `r/${key}`,
					table: { cols: [{ width: 300 }, { width: 300 }, { width: 300 }], rows: [{ cells: [{ html: 'a' }, { html: 'b' }, { html: 'c' }] }] }
				}
			);
		}
		const ed = setup((model) => {
			model.insert({}, [{ type: 'p', html: long, indent: 0, col: 'q/k1' }, { type: 'p', html: 'b', indent: 0, col: 'q/k2' }, ...columns]);
		});
		await tick();
		for (const width of [1200, 600]) {
			await page.viewport(width, 900);
			await tick();
			const all = cols(ed.container);
			expect(all).toHaveLength(7);
			for (const col of all) {
				const box = col.getBoundingClientRect();
				// nothing drawn in the column reaches past its right edge, unless it scrolls inside the column
				expect(col.scrollWidth).toBeLessThanOrEqual(col.clientWidth + 1);
				for (const el of col.querySelectorAll<HTMLElement>('.txt, img, pre, table')) {
					const scroller = el.closest<HTMLElement>('.tbl-scroll, .tbl-wrap, pre, .code');
					if (scroller !== null && scroller !== el && col.contains(scroller)) continue;
					expect(el.getBoundingClientRect().right).toBeLessThanOrEqual(box.right + 1);
				}
			}
			const blocks = ed.container.querySelector<HTMLElement>('.blocks');
			expect(blocks?.scrollWidth).toBeLessThanOrEqual((blocks?.clientWidth ?? 0) + 1);
		}
	});
});

describe('the gap between two columns', () => {
	it('is a separator with a name and a value, and ← → share the width anew as one undo step', async () => {
		// Mutation caught: no role, orientation, name or value; the key not answered; the share written as two steps or
		// not undoable; a column made narrower than 60px.
		let row = '';
		const ed = setup((model) => {
			row = twoColumns(model).row;
		});
		await tick();
		const el = gap(ed.container);
		expect(el.getAttribute('role')).toBe('separator');
		expect(el.getAttribute('aria-orientation')).toBe('vertical');
		expect(el.getAttribute('aria-label')).not.toBe('');
		expect(el.getAttribute('aria-valuenow')).toBe('50');
		el.focus();
		await userEvent.keyboard('{ArrowRight}');
		await tick();
		const after = shares(ed.model, row);
		expect(after.ka).toBeGreaterThan(1);
		expect(after.ka + after.kb).toBeCloseTo(2, 2);
		expect(Number(el.getAttribute('aria-valuenow'))).toBeGreaterThan(50);
		ed.undo.undo();
		await tick();
		expect(shares(ed.model, row)).toEqual({ ka: 1, kb: 1 });
		for (let i = 0; i < 40; i++) {
			el.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
			await tick();
		}
		expect(cols(ed.container)[1].getBoundingClientRect().width).toBeGreaterThanOrEqual(59);
	});

	it('follows a drag and writes once, when let go; a double click makes the columns equal', async () => {
		// Mutation caught: the share written on every move (a peer sees the drag); not written on release; the double
		// click not answered.
		let row = '';
		const ed = setup((model) => {
			row = twoColumns(model).row;
		});
		await tick();
		const el = gap(ed.container);
		const [a] = cols(ed.container);
		const wa = a.getBoundingClientRect().width;
		const x0 = el.getBoundingClientRect().left + 4;
		const y = el.getBoundingClientRect().top + 4;
		el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: x0, clientY: y }));
		window.dispatchEvent(new PointerEvent('pointermove', { clientX: x0 + 100, clientY: y }));
		await tick();
		expect(a.getBoundingClientRect().width).toBeCloseTo(wa + 100, 0);
		expect(shares(ed.model, row)).toEqual({ ka: 1, kb: 1 }); // nothing written while dragging
		window.dispatchEvent(new PointerEvent('pointerup', { clientX: x0 + 100, clientY: y }));
		await tick();
		const after = shares(ed.model, row);
		expect(after.ka).toBeGreaterThan(1.3);
		expect(after.ka + after.kb).toBeCloseTo(2, 2);
		expect(a.getBoundingClientRect().width).toBeCloseTo(wa + 100, 0);

		el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
		await tick();
		expect(shares(ed.model, row)).toEqual({ ka: 1, kb: 1 });
		ed.undo.undo();
		await tick();
		expect(shares(ed.model, row).ka).toBeGreaterThan(1.3);
	});

	it('writes nothing when a peer took a column of the row away during the drag', async () => {
		// Mutation caught: the release writing the shares it began with onto blocks that left the row.
		let ids: string[] = [];
		let row = '';
		const ed = setup((model) => {
			({ ids, row } = twoColumns(model));
		});
		await tick();
		const el = gap(ed.container);
		const x0 = el.getBoundingClientRect().left + 4;
		const y = el.getBoundingClientRect().top + 4;
		el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: x0, clientY: y }));
		window.dispatchEvent(new PointerEvent('pointermove', { clientX: x0 + 80, clientY: y }));
		await tick();
		const peerDoc = new Y.Doc();
		syncInto(ed.doc, peerDoc);
		new PageModel(peerDoc).move([ids[3]], { after: ids[4] }); // `three` leaves for full width: the row is gone
		syncInto(peerDoc, ed.doc);
		await tick();
		window.dispatchEvent(new PointerEvent('pointerup', { clientX: x0 + 80, clientY: y }));
		await tick();
		expect(shares(ed.model, row)).toEqual({});
		expect(ed.model.blocks().some((b) => b.colw !== undefined)).toBe(false);
		expect(document.body.classList.contains('col-resizing')).toBe(false);
		peerDoc.destroy();
	});
});

describe('a page that cannot change', () => {
	const mounted: Array<() => void> = [];
	afterEach(() => {
		while (mounted.length > 0) mounted.pop()?.();
	});

	it('draws the columns with a gap that is no control', async () => {
		// Mutation caught: the history's preview offering the separator, or not drawing the columns.
		const doc = new Y.Doc();
		const model = new PageModel(doc);
		twoColumns(model);
		const undo = new PageUndo(model);
		const container = document.createElement('div');
		document.body.append(container);
		const app = mount(PageEditor, { target: container, props: { model, undo, pageId: 'p', readonly: true } });
		mounted.push(() => {
			void unmount(app);
			undo.destroy();
			doc.destroy();
			container.remove();
		});
		await tick();
		expect(cols(container)).toHaveLength(2);
		expect(container.querySelector('[role="separator"]')).toBeNull();
		expect(container.querySelector('.col-gap')).not.toBeNull();
	});
});
