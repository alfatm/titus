/**
 * Files dropped from the desktop in real Chromium (`media/drop.ts` over the editor from
 * `editor-test-utils.ts`): the line over the blocks and the drop putting the image block where the line
 * showed, the page's empty area below the last block taking it at the page's end, the read-only page taking the drop prevented and inserting nothing, a locked one saying so, a drop outside the editor
 * prevented, and a text drag left alone. The page is `a` p "A", `b` p "B"; the uploader and the limit are
 * mocked (`./upload`). Each test names in a comment the mutation it catches.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, tick, unmount } from 'svelte';
import * as Y from 'yjs';

import * as m from '#lib/paraglide/messages.js';
import PageEditor from '../PageEditor.svelte';
import { setup, shape } from '../editor-test-utils';
import { placesOf } from '../model/columns';
import { PageModel } from '../model/page';
import { PageUndo } from '../model/undo';

const mocks = vi.hoisted(() => ({
	uploadAsset: vi.fn(),
	uploadLimit: vi.fn(),
	toast: vi.fn()
}));

vi.mock('./upload', () => ({ uploadAsset: mocks.uploadAsset, uploadLimit: mocks.uploadLimit }));
vi.mock('#lib/ui/toast.svelte', async (original) => ({
	...(await original<typeof import('#lib/ui/toast.svelte')>()),
	toast: mocks.toast
}));

/** A picture the browser loads for itself: a 1×1 png as a `data:` URL, one of the safe `src` forms. */
const PNG =
	'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

/** A `DataTransfer` carrying one png file from the desktop. */
function fileTransfer(): DataTransfer {
	const dt = new DataTransfer();
	dt.items.add(new File([new Uint8Array([1, 2])], 'pic.png', { type: 'image/png' }));
	return dt;
}

/** The drag event at (`x`, `y`) carrying `dt`, cancelable as the browser's own are. */
function drag(type: string, dt: DataTransfer, x: number, y: number): DragEvent {
	return new DragEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: dt });
}

/** Lets a started `insertFiles` run its microtasks (the limit read, the step, the uploads). */
function settled(): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, 0));
}

/** The two-block page the drop tests use: `a` p "A", `b` p "B"; the ids land in `ids`. */
function page(): ReturnType<typeof setup> & { ids: { a: string; b: string } } {
	const ids = { a: '', b: '' };
	const ed = setup((model) => {
		[ids.a, ids.b] = model.insert({}, [
			{ type: 'p', html: 'A', indent: 0 },
			{ type: 'p', html: 'B', indent: 0 }
		]);
	});
	return Object.assign(ed, { ids });
}

describe('file drop', () => {
	beforeEach(() => {
		mocks.uploadAsset.mockReset();
		mocks.uploadLimit.mockReset();
		mocks.uploadLimit.mockResolvedValue(10_485_760);
		mocks.uploadAsset.mockResolvedValue({ src: PNG, size: 2, mediaType: 'image/png' });
	});

	it('a drop at the lower half of a puts the image between a and b, the line shown at dragover and gone after', async () => {
		// Mutation: the block put at the page's end; the line left behind.
		const ed = page();
		await tick();
		const rect = ed.txt(ed.ids.a).getBoundingClientRect();
		const x = rect.left + rect.width / 2;
		const y = rect.top + rect.height * 0.75; // the lower half of a: the gap goes before b
		const dt = fileTransfer();
		// The `dropEffect` the handler sets cannot be read back: a constructed `DataTransfer` keeps its mode
		// outside a real drag session, so the test asserts the line and the block instead.
		const over = drag('dragover', dt, x, y);
		window.dispatchEvent(over);
		expect(over.defaultPrevented).toBe(true);
		const line = document.querySelector<HTMLElement>('.drop-line');
		expect(line).not.toBeNull();
		expect(line?.hidden).toBe(false);
		const drop = drag('drop', dt, x, y);
		window.dispatchEvent(drop);
		expect(drop.defaultPrevented).toBe(true);
		await vi.waitFor(() =>
			expect(shape(ed.model)).toEqual([
				['p', 'A', 0],
				['image', '', 0],
				['p', 'B', 0]
			])
		);
		expect(document.querySelector('.drop-line')).toBeNull();
	});

	it('a drop at the right edge of a makes a row of two, a and the image, the line upright', async () => {
		// Mutation caught: a file drop never offered a new column (the block drag's alone), or the image put between the
		// rows.
		const ed = page();
		await tick();
		const row = ed.container.querySelector<HTMLElement>(`.blk[data-id="${ed.ids.a}"]`);
		if (row === null) throw new Error('no row a');
		const rect = row.getBoundingClientRect();
		const x = rect.right - 10;
		const y = rect.top + rect.height / 2;
		const dt = fileTransfer();
		window.dispatchEvent(drag('dragover', dt, x, y));
		expect(document.querySelector<HTMLElement>('.drop-line')?.style.width).toBe('4px');
		window.dispatchEvent(drag('drop', dt, x, y));
		await vi.waitFor(() => expect(placesOf(ed.model.blocks()).get(ed.ids.a)).not.toBeNull());
		const places = placesOf(ed.model.blocks());
		const image = ed.model.blocks().find((one) => one.type === 'image')?.id ?? '';
		expect(shape(ed.model).map((one) => one[0])).toEqual(['p', 'image', 'p']);
		expect(places.get(image)?.row).toBe(places.get(ed.ids.a)?.row);
		expect(places.get(image)?.key).not.toBe(places.get(ed.ids.a)?.key);
		expect(places.get(ed.ids.b)).toBeNull();
	});

	it('a drop in the page’s empty area below the last block puts the image after it, the line shown there; one over the title inserts nothing', async () => {
		// Mutations caught: the "over" test kept to the rows' box (the drop below them prevented and lost); the area
		// reaching up over the title.
		const ed = page();
		await tick();
		const pageEl = document.querySelector<HTMLElement>('.page')!;
		const rows = pageEl.querySelector<HTMLElement>(':scope > .blocks')!.getBoundingClientRect();
		const area = pageEl.getBoundingClientRect();
		const x = area.left + 4; // the page's left padding, outside the rows' box
		const y = rows.bottom + 40;
		expect(y).toBeLessThan(area.bottom);
		const dt = fileTransfer();
		window.dispatchEvent(drag('dragover', dt, x, y));
		const line = document.querySelector<HTMLElement>('.drop-line');
		expect(line?.hidden).toBe(false);
		const last = ed.txt(ed.ids.b).closest<HTMLElement>('.blk')!.getBoundingClientRect();
		expect(parseFloat(line?.style.top ?? '')).toBeGreaterThanOrEqual(last.bottom);

		const title = pageEl.querySelector<HTMLElement>('.page-head')!.getBoundingClientRect();
		const off = drag('drop', fileTransfer(), title.left + title.width / 2, title.top + title.height / 2);
		window.dispatchEvent(off);
		expect(off.defaultPrevented).toBe(true);
		await settled();
		expect(mocks.uploadAsset).not.toHaveBeenCalled();

		window.dispatchEvent(drag('drop', dt, x, y));
		await vi.waitFor(() =>
			expect(shape(ed.model)).toEqual([
				['p', 'A', 0],
				['p', 'B', 0],
				['image', '', 0]
			])
		);
	});

	it('a read-only page takes the drop prevented and inserts no block', async () => {
		// Mutation: readonly not checked — the preview would write blocks into a page that cannot change.
		const doc = new Y.Doc();
		const model = new PageModel(doc);
		const ids: string[] = model.insert({}, [
			{ type: 'p', html: 'A', indent: 0 },
			{ type: 'p', html: 'B', indent: 0 }
		]);
		const undo = new PageUndo(model);
		const container = document.createElement('div');
		document.body.append(container);
		const app = mount(PageEditor, { target: container, props: { model, undo, pageId: 'page-1', readonly: true } });
		try {
			await tick();
			const rect = container.querySelector<HTMLElement>(`.blk[data-id="${ids[0]}"] .txt`)!.getBoundingClientRect();
			const x = rect.left + rect.width / 2;
			const y = rect.top + rect.height * 0.75;
			const dt = fileTransfer();
			const over = drag('dragover', dt, x, y);
			window.dispatchEvent(over);
			expect(over.defaultPrevented).toBe(true);
			const drop = drag('drop', dt, x, y);
			window.dispatchEvent(drop);
			expect(drop.defaultPrevented).toBe(true);
			await settled();
			expect(shape(model)).toEqual([
				['p', 'A', 0],
				['p', 'B', 0]
			]);
			expect(document.querySelector('.drop-line')).toBeNull();
		} finally {
			void unmount(app);
			undo.destroy();
			doc.destroy();
			container.remove();
		}
	});

	it('a locked page takes the drop prevented, says it is locked, and inserts no block', async () => {
		// Mutation: the lock not checked at the drop (a file written into a locked page), or the toast left out (the drop
		// answers nothing a member can see).
		mocks.toast.mockReset();
		const doc = new Y.Doc();
		const model = new PageModel(doc);
		const ids: string[] = model.insert({}, [
			{ type: 'p', html: 'A', indent: 0 },
			{ type: 'p', html: 'B', indent: 0 }
		]);
		const undo = new PageUndo(model);
		const container = document.createElement('div');
		document.body.append(container);
		const app = mount(PageEditor, { target: container, props: { model, undo, pageId: 'page-1', locked: true } });
		try {
			await tick();
			const rect = container.querySelector<HTMLElement>(`.blk[data-id="${ids[0]}"] .txt`)!.getBoundingClientRect();
			const x = rect.left + rect.width / 2;
			const y = rect.top + rect.height * 0.75;
			const dt = fileTransfer();
			const over = drag('dragover', dt, x, y);
			window.dispatchEvent(over);
			expect(over.defaultPrevented).toBe(true);
			const drop = drag('drop', dt, x, y);
			window.dispatchEvent(drop);
			expect(drop.defaultPrevented).toBe(true);
			await settled();
			expect(mocks.toast).toHaveBeenCalledWith(m.toast_page_locked());
			expect(shape(model)).toEqual([
				['p', 'A', 0],
				['p', 'B', 0]
			]);
			expect(mocks.uploadAsset).not.toHaveBeenCalled();
		} finally {
			void unmount(app);
			undo.destroy();
			doc.destroy();
			container.remove();
		}
	});

	it('a drop with files outside the editor is prevented and inserts nothing', async () => {
		// Mutation: drops outside the editor let through — the browser opens the file and the page is left.
		const ed = page();
		await tick();
		const dt = fileTransfer();
		const drop = drag('drop', dt, 5, 5); // above the page's head, outside the blocks box
		document.body.dispatchEvent(drop);
		expect(drop.defaultPrevented).toBe(true);
		await settled();
		expect(shape(ed.model)).toEqual([
			['p', 'A', 0],
			['p', 'B', 0]
		]);
		expect(mocks.uploadAsset).not.toHaveBeenCalled();
	});

	it('near the scroller’s bottom edge runs the page on, the line following the rows, and stops with the drag', async () => {
		// Mutation caught: no autoscroll for files dragged from the desktop; the line left standing where it was drawn
		// while the rows run on under it; the run outliving the drop, the drag leaving the window or the editor.
		for (const end of ['drop', 'leave', 'destroy'] as const) {
			const doc = new Y.Doc();
			const model = new PageModel(doc);
			const ids = model.insert({}, Array.from({ length: 40 }, (_, i) => ({ type: 'p' as const, html: `R${i}`, indent: 0 })));
			const undo = new PageUndo(model);
			const scroller = document.createElement('div');
			scroller.style.cssText = 'height:400px;overflow-y:auto';
			document.body.append(scroller);
			let app: ReturnType<typeof mount> | null = mount(PageEditor, { target: scroller, props: { model, undo, pageId: 'page-1' } });
			try {
				await tick();
				const row = scroller.querySelector<HTMLElement>('.blk[data-id]')?.getBoundingClientRect();
				if (row === undefined) throw new Error('no row');
				const x = row.left + row.width / 2;
				const y = scroller.getBoundingClientRect().bottom - 4;
				const first = document.elementFromPoint(x, y)?.closest<HTMLElement>('.blk[data-id]')?.dataset.id ?? '';
				const dt = fileTransfer();
				window.dispatchEvent(drag('dragover', dt, x, y));
				const line = document.querySelector<HTMLElement>('.drop-line');
				const top0 = line?.style.top;
				await expect.poll(() => scroller.scrollTop, { timeout: 3000 }).toBeGreaterThan(300);
				await expect.poll(() => line?.style.top).not.toBe(top0);
				if (end === 'drop') window.dispatchEvent(drag('drop', dt, x, y));
				else if (end === 'leave') window.dispatchEvent(new DragEvent('dragleave', { bubbles: true, dataTransfer: dt, relatedTarget: null }));
				else {
					await unmount(app);
					app = null;
				}
				const stopped = scroller.scrollTop;
				await new Promise((resolve) => setTimeout(resolve, 150));
				expect(scroller.scrollTop).toBe(stopped);
				expect(document.querySelector('.drop-line')).toBeNull();
				if (end === 'drop') {
					await expect.poll(() => model.blocks().findIndex((b) => b.type === 'image')).toBeGreaterThan(ids.indexOf(first) + 5);
				}
			} finally {
				if (app !== null) await unmount(app);
				undo.destroy();
				doc.destroy();
				scroller.remove();
			}
		}
	});

	it('a dragover carrying only text is not prevented', async () => {
		// Mutation: every drag prevented — a text drop would land in an editable break.
		const ed = page();
		await tick();
		const rect = ed.txt(ed.ids.a).getBoundingClientRect();
		const dt = new DataTransfer();
		dt.setData('text/plain', 'x');
		const over = drag('dragover', dt, rect.left + rect.width / 2, rect.top + rect.height / 2);
		window.dispatchEvent(over);
		expect(over.defaultPrevented).toBe(false);
		expect(document.querySelector('.drop-line')).toBeNull();
	});
});
