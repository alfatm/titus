/**
 * The client project (see `vitest.config.ts`): the block menu's and Ctrl+/'s rows over one picture or file
 * (M13, offidia's `imageMenuItems`, block-image-tools.js:72-82) — their labels and order, the ✓ on the
 * current alignment, what an empty block or another type gets, and what each row runs. `./open-lightbox`,
 * `./pick` and `./upload` mocked. Each test names in a comment the mutation it catches.
 */
import { describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';

import type { ActionCtx } from '../block-actions';
import { PageModel } from '../model/page';
import type { NewBlock } from '../model/schema';
import { PageUndo } from '../model/undo';
import type { EditorNav } from '../nav';

const pickFile = vi.hoisted(() => vi.fn(async () => null as File | null));
vi.mock('./pick', () => ({ pickFile }));
vi.mock('./open-lightbox', () => ({ openLightbox: vi.fn(() => () => {}) }));
const ASSET = 'asset:' + 'a'.repeat(64);
const NEW = 'asset:' + 'b'.repeat(64);
vi.mock('./upload', () => ({
	uploadAsset: vi.fn(async () => ({ src: NEW, size: 3, mediaType: 'image/png' }))
}));

import type { ActionRow } from '../block-menu';
import { mediaRows, mediaTitle } from './menu-rows';

/** A page of `blocks` over the fake nav of `block-menu.svelte.test.ts`. */
function page(...blocks: NewBlock[]): { model: PageModel; undo: PageUndo; ctx: ActionCtx; ids: string[] } {
	const doc = new Y.Doc();
	const model = new PageModel(doc);
	const ids = model.insert({}, blocks);
	const undo = new PageUndo(model);
	const nav: EditorNav = {
		pageId: 'P',
		ops: null,
		alive: () => true,
		neighbor: () => undefined,
		el: () => undefined,
		focus: () => {}
	};
	return { model, undo, ctx: { model, undo, nav }, ids };
}

/** The row labelled `label`, or a failure naming it. */
function rowOf(rows: ActionRow[], label: string): ActionRow {
	const found = rows.find((row) => row.item.label === label);
	if (found === undefined) throw new Error(`no row ${label}`);
	return found;
}

/** Lets the started uploads' microtasks run, as `insert.svelte.test.ts` does. */
function settled(): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, 0));
}

describe('mediaRows', () => {
	it('the picture rows are the three alignments with the current checked, Original size while a width is set, Caption, Full screen, Download and Replace; a file carries Caption, Download and Replace', () => {
		// Mutation caught: a row missing (the section would carry fewer of the pill's buttons); the current
		// alignment not checked (all three read as unpressed).
		const image = page({ type: 'image', indent: 0, src: ASSET, width: 300 });
		const rows = mediaRows(image.ctx, image.ids[0], null);
		expect(rows.map((row) => row.item.label)).toEqual([
			'Align left',
			'Align center',
			'Align right',
			'Original size',
			'Caption',
			'View full screen',
			'Download',
			'Replace'
		]);
		expect(rows[1]?.item.checked).toBe(true);
		expect(rows[0]?.item.checked).toBe(false);
		expect(rows[2]?.item.checked).toBe(false);
		expect(rowOf(rows, 'Original size').item.hint).toBe('Now 300px');

		const file = page({ type: 'file', indent: 0, src: 'https://example.com/a.pdf', name: 'a.pdf' });
		expect(mediaRows(file.ctx, file.ids[0], null).map((row) => row.item.label)).toEqual([
			'Caption',
			'Download',
			'Replace'
		]);
	});

	it('offers no rows over a picture with no usable src, and no rows or title over a paragraph', () => {
		// Mutation caught: rows offered over an empty block (Download of nothing) — the `mediaUrl` check dropped.
		const empty = page({ type: 'image', indent: 0 });
		expect(mediaRows(empty.ctx, empty.ids[0], null)).toEqual([]);
		const para = page({ type: 'p', indent: 0, html: 'A' });
		expect(mediaRows(para.ctx, para.ids[0], null)).toEqual([]);
		expect(mediaTitle(para.ctx, para.ids[0])).toBeUndefined();
	});

	it('runs Align right as one step that brings the centred picture back, and records no step for the current row', () => {
		// Mutation caught: a no-op step recorded (the current row wired like the others); `center` stored as a
		// value instead of the model's absent `align`.
		const { model, undo, ctx, ids } = page({ type: 'image', indent: 0, src: ASSET });
		const id = ids[0];
		rowOf(mediaRows(ctx, id, null), 'Align right').item.action?.();
		expect(model.block(id)?.align).toBe('right');
		undo.undo();
		expect(model.block(id)?.align).toBeUndefined();
		rowOf(mediaRows(ctx, id, null), 'Align center').item.action?.();
		expect(undo.undo()).toBeUndefined();
	});

	it('runs Original size as one step that brings the width back', () => {
		// Mutation caught: the width set to 0 or left (the row's action a no-op, or a value that reads as none).
		const { model, undo, ctx, ids } = page({ type: 'image', indent: 0, src: ASSET, width: 300 });
		const id = ids[0];
		rowOf(mediaRows(ctx, id, null), 'Original size').item.action?.();
		expect(model.block(id)?.width).toBeUndefined();
		undo.undo();
		expect(model.block(id)?.width).toBe(300);
	});

	it('runs Replace: the picker takes image/*, and the upload lands over this block', async () => {
		// Mutation caught: `fill` mode (a peer-filled block would then gain a second block).
		pickFile.mockResolvedValueOnce(new File(['x'], 'b.png', { type: 'image/png' }));
		const { model, ctx, ids } = page({ type: 'image', indent: 0, src: ASSET });
		const id = ids[0];
		rowOf(mediaRows(ctx, id, null), 'Replace').item.action?.();
		await settled();
		expect(pickFile).toHaveBeenCalledWith('image/*');
		expect(model.blocks()).toHaveLength(1);
		expect(model.block(id)?.src).toBe(NEW);
	});
});