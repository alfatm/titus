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
const previewCall = vi.hoisted(() => vi.fn());
vi.mock('#lib/api', () => ({ api: { linksservice: { preview: { call: previewCall } } } }));
const copyText = vi.hoisted(() => vi.fn(async () => true));
vi.mock('#lib/ui/clipboard', () => ({ copyText }));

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

		const file = page({ type: 'file', indent: 0, src: 'https://example.com/a.zip', name: 'a.zip' });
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
describe('the players\' rows (D-041)', () => {
	it('a video, an audio and a PDF carry Caption, Download, Replace and Show as a file, under their own titles', () => {
		// Mutation caught: the players left out of `mediaRows` (their block menu would offer no Download or Replace);
		// *Show as a file* missing; the section titled *File* over a video.
		for (const [type, title] of [
			['video', 'Video'],
			['audio', 'Audio'],
			['pdf', 'PDF']
		] as const) {
			const one = page({ type, indent: 0, src: ASSET, name: 'x' });
			expect(mediaRows(one.ctx, one.ids[0], null).map((row) => row.item.label)).toEqual([
				'Caption',
				'Download',
				'Replace',
				'Show as a file'
			]);
			expect(mediaTitle(one.ctx, one.ids[0])).toBe(title);
		}
	});

	it('Show as a file is one step that keeps the file and the caption, and one undo brings the player back', () => {
		// Mutation caught: the row through `planTurn`/`convert` (the file dropped with the old type's fields); written
		// outside `structural` (no undo step).
		const { model, undo, ctx, ids } = page({ type: 'video', indent: 0, html: 'cap', src: ASSET, name: 't.mp4', size: 5 });
		const id = ids[0];
		rowOf(mediaRows(ctx, id, null), 'Show as a file').item.action?.();
		expect(model.block(id)).toMatchObject({ type: 'file', src: ASSET, name: 't.mp4', size: 5, html: 'cap' });
		undo.undo();
		expect(model.block(id)).toMatchObject({ type: 'video', src: ASSET, name: 't.mp4' });
		expect(undo.undo()).toBeUndefined();
	});

	it('a file its name says is a video, an audio or a PDF offers to be shown as one; any other file does not', () => {
		// Mutation caught: the row offered by the block type alone (every file would offer *Show as a video*); a video
		// offered over a `data:` address no player reads; a remote PDF refused (its card is what a PDF from the web
		// shows, the row is still the way there).
		const video = page({ type: 'file', indent: 0, src: ASSET, name: 'Talk.MP4' });
		rowOf(mediaRows(video.ctx, video.ids[0], null), 'Show as a video').item.action?.();
		expect(video.model.block(video.ids[0])?.type).toBe('video');
		const audio = page({ type: 'file', indent: 0, src: 'https://x.test/s.mp3', name: 's.mp3' });
		rowOf(mediaRows(audio.ctx, audio.ids[0], null), 'Show as audio').item.action?.();
		expect(audio.model.block(audio.ids[0])?.type).toBe('audio');
		const pdf = page({ type: 'file', indent: 0, src: 'https://x.test/a.pdf', name: 'a.pdf' });
		rowOf(mediaRows(pdf.ctx, pdf.ids[0], null), 'Show as a PDF').item.action?.();
		expect(pdf.model.block(pdf.ids[0])?.type).toBe('pdf');
		const zip = page({ type: 'file', indent: 0, src: ASSET, name: 'a.zip' });
		expect(mediaRows(zip.ctx, zip.ids[0], null).map((row) => row.item.label)).not.toContain('Show as a video');
		const data = page({ type: 'file', indent: 0, src: 'data:image/png;base64,AA', name: 'a.mp4' });
		expect(mediaRows(data.ctx, data.ids[0], null).map((row) => row.item.label)).not.toContain('Show as a video');
	});

	it('Replace on a video offers videos and lands a video over this block', async () => {
		// Mutation caught: the picker's accept and the upload's kind left a file's (`''`, `file`): the upload would find
		// a video where it expects a file and write nothing.
		pickFile.mockResolvedValueOnce(new File(['x'], 'b.mp4', { type: 'video/mp4' }));
		const { model, ctx, ids } = page({ type: 'video', indent: 0, src: ASSET });
		rowOf(mediaRows(ctx, ids[0], null), 'Replace').item.action?.();
		await settled();
		expect(pickFile).toHaveBeenCalledWith('video/*');
		expect(model.block(ids[0])).toMatchObject({ type: 'video', src: NEW });
	});

	it('a bookmark offers Edit bookmark, Refresh, Turn into embed, Caption and Copy address; an embed Change address, Default height while it keeps one, Turn into bookmark, Caption and Copy address', () => {
		// Mutation caught: a row missing or offered on the wrong kind; *Default height* offered with no height to
		// forget; the rows offered over an address that is no web address (its own offer asks for one).
		const bm = page({ type: 'bookmark', indent: 0, src: 'https://example.com/' });
		expect(mediaRows(bm.ctx, bm.ids[0], null).map((row) => row.item.label)).toEqual([
			'Edit bookmark',
			'Refresh',
			'Turn into embed',
			'Caption',
			'Copy address'
		]);
		expect(mediaTitle(bm.ctx, bm.ids[0])).toBe('Web bookmark');
		const em = page({ type: 'embed', indent: 0, src: 'https://example.com/' }, { type: 'embed', indent: 0, src: 'https://example.com/', height: 700 });
		expect(mediaRows(em.ctx, em.ids[0], null).map((row) => row.item.label)).toEqual([
			'Change address',
			'Turn into bookmark',
			'Caption',
			'Copy address'
		]);
		expect(mediaRows(em.ctx, em.ids[1], null).map((row) => row.item.label)).toContain('Default height');
		const bad = page({ type: 'embed', indent: 0, src: 'javascript:alert(1)' });
		expect(mediaRows(bad.ctx, bad.ids[0], null)).toEqual([]);
	});

	it('Turn into embed and back is one step keeping the address and caption; Default height forgets the height; Copy address copies it', () => {
		// Mutation caught: the turn going through `convert` (the address lost) or as two steps; the height written
		// as a value instead of deleted; the copy taking the caption or the title instead of the address.
		previewCall.mockRejectedValue(new Error('refused'));
		const { model, undo, ctx, ids } = page({ type: 'bookmark', indent: 0, html: 'mine', src: 'https://example.com/', name: 'T' });
		rowOf(mediaRows(ctx, ids[0], null), 'Turn into embed').item.action?.();
		expect(model.block(ids[0])).toMatchObject({ type: 'embed', src: 'https://example.com/', html: 'mine' });
		expect(model.block(ids[0])?.name).toBeUndefined();
		model.set(ids[0], { height: 900 });
		rowOf(mediaRows(ctx, ids[0], null), 'Default height').item.action?.();
		expect(model.block(ids[0])?.height).toBeUndefined();
		undo.undo();
		expect(model.block(ids[0])?.height).toBe(900);
		rowOf(mediaRows(ctx, ids[0], null), 'Copy address').item.action?.();
		expect(copyText).toHaveBeenCalledWith('https://example.com/', 'Address copied');
		rowOf(mediaRows(ctx, ids[0], null), 'Turn into bookmark').item.action?.();
		expect(model.block(ids[0])).toMatchObject({ type: 'bookmark', src: 'https://example.com/' });
		expect(previewCall).toHaveBeenCalledWith({ url: 'https://example.com/' });
	});

	it('Refresh writes what the server answers over the card as one undo step; a refusal changes nothing', async () => {
		// Mutation caught: the refresh written outside undo (no way back from a worse title), or only into empty
		// fields (a refresh that never refreshes); a refusal clearing the card.
		const { model, undo, ctx, ids } = page({ type: 'bookmark', indent: 0, src: 'https://example.com/', name: 'Old', desc: 'Kept' });
		previewCall.mockResolvedValueOnce({ url: 'https://example.com/', title: 'New' });
		rowOf(mediaRows(ctx, ids[0], null), 'Refresh').item.action?.();
		await settled();
		expect(model.block(ids[0])).toMatchObject({ name: 'New', desc: 'Kept' });
		undo.undo();
		expect(model.block(ids[0])?.name).toBe('Old');
		previewCall.mockRejectedValueOnce(new Error('link_unreadable'));
		rowOf(mediaRows(ctx, ids[0], null), 'Refresh').item.action?.();
		await settled();
		expect(model.block(ids[0])).toMatchObject({ name: 'Old', desc: 'Kept' });
	});
});
