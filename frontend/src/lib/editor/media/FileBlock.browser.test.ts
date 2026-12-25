/**
 * The Chromium project (see `vitest.config.ts`): the file block over the real editor — the card an asset
 * saves under its name, the remote address that opens in a new tab, the empty block's *Add a file*, the
 * card's *Replace* that one `undo.undo()` takes back, a `src` no browser opens said out loud, and the
 * read-only card without its tools. `./pick` answers from the test and `./upload` uploads nothing to a
 * server (both `vi.mock`, as `insert.svelte.test.ts` mocks the uploader); the pipeline and the model are
 * real. Each test names in a comment the mutation it catches.
 */
import { userEvent } from 'vitest/browser';
import { describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { mount, tick, unmount } from 'svelte';

import * as m from '#lib/paraglide/messages.js';
import { setup } from '../editor-test-utils';
import type { Editor } from '../editor-test-utils';
import PageEditor from '../PageEditor.svelte';
import { PageModel } from '../model/page';
import type { NewBlock } from '../model/schema';
import { PageUndo } from '../model/undo';

const pickStub = vi.hoisted(() => vi.fn<() => Promise<File | null>>());
const uploadStub = vi.hoisted(() => vi.fn());

vi.mock('./pick', () => ({ pickFile: pickStub }));
vi.mock('./upload', () => ({
	uploadAsset: uploadStub,
	uploadLimit: vi.fn(async () => 10_485_760)
}));

const PLAN = 'asset:' + 'f'.repeat(64);
const OLD = 'asset:' + 'a'.repeat(64);
const NEW = 'asset:' + 'b'.repeat(64);

/** A page whose only block is a `file` shaped by `fields`; its id and the editor over it. The insert runs
 * before `PageUndo` exists, so the undo stack starts empty. */
function filePage(fields: Partial<NewBlock>): { ed: Editor; id: string; blk: () => HTMLElement } {
	let id = '';
	const ed = setup((model) => {
		const [one] = model.insert({}, [{ type: 'file', indent: 0, html: '', ...fields }]);
		id = one ?? '';
	});
	const blk = (): HTMLElement => {
		const el = ed.container.querySelector<HTMLElement>(`.blk[data-id="${id}"]`);
		if (el === null) throw new Error('no file block');
		return el;
	};
	return { ed, id, blk };
}

describe('the file block', () => {
	it('an asset file shows the card: href to the asset, saved under its name, the size written, the pdf icon', async () => {
		// Mutation caught: `download` missing — the browser would show the file instead of saving it;
		// the size unformatted — the small line reads `1536`, not `1.5 KB`.
		const { blk } = filePage({ src: PLAN, name: 'plan.pdf', size: 1536 });
		await tick();
		const card = blk().querySelector('a.file-card');
		expect(card).not.toBeNull();
		expect(card?.getAttribute('href')).toBe('/v1/assets/' + 'f'.repeat(64));
		expect(card?.getAttribute('download')).toBe('plan.pdf');
		expect(card?.textContent).toContain('plan.pdf');
		expect(card?.textContent).toContain('1.5 KB');
		expect(card?.querySelector('svg.lucide-file-text')).not.toBeNull();
	});

	it('a file without a name saves as `file-<first 8 hex of its id>`, the card still reading *Untitled file*', async () => {
		// Mutation caught: the placeholder words given to `download` — the saved file would be called "Untitled
		// file" (or "Файл без названия"), no name an export or a second download agrees with.
		const { blk } = filePage({ src: PLAN });
		await tick();
		const card = blk().querySelector('a.file-card');
		expect(card?.getAttribute('download')).toBe('file-ffffffff');
		expect(card?.textContent).toContain(m.media_file_unnamed());
	});

	it('a remote file opens in a new tab: target blank, noopener, no download, its host small, the label Open', async () => {
		// Mutation caught: the remote link opened in the same tab (the page is gone) or given `download`
		// (which a cross-origin link ignores, so the label would promise a save that never happens).
		const { blk } = filePage({ src: 'https://files.test/a/report.docx', name: 'report.docx' });
		await tick();
		const card = blk().querySelector('a.file-card');
		expect(card?.getAttribute('target')).toBe('_blank');
		expect(card?.getAttribute('rel')).toContain('noopener');
		expect(card?.hasAttribute('download')).toBe(false);
		expect(card?.querySelector('.nm small')?.textContent).toContain('files.test');
		expect(card?.querySelector('.dl')?.textContent).toBe(m.media_open());
	});

	it('an empty file block adds a file: the click opens the picker, the upload lands, the card shows the name', async () => {
		// Mutation caught: the button not wired — the click opens no picker, so no file ever arrives.
		const { ed, id, blk } = filePage({});
		await tick();
		pickStub.mockResolvedValueOnce(new File(['x'], 'plan.pdf', { type: 'application/pdf' }));
		uploadStub.mockResolvedValueOnce({ src: PLAN, size: 1536, mediaType: 'application/pdf' });
		const add = blk().querySelector<HTMLButtonElement>('.media-add');
		expect(add).not.toBeNull();
		await userEvent.setup().click(add as HTMLButtonElement);
		expect(pickStub).toHaveBeenCalledWith('');
		await vi.waitFor(() => expect(ed.model.block(id)?.src).toBe(PLAN));
		expect(ed.model.block(id)?.name).toBe('plan.pdf');
		await vi.waitFor(() => expect(blk().querySelector('a.file-card')?.textContent).toContain('plan.pdf'));
	});

	it('Replace lands over the card as one step: one undo brings the old name and the old src back', async () => {
		// Mutation caught: replace not undoable — written outside `undo.structural`, so one `undo.undo()`
		// takes back something else and the new file stands past the undo.
		const { ed, id, blk } = filePage({ src: OLD, name: 'old.txt', size: 10 });
		await tick();
		pickStub.mockResolvedValueOnce(new File(['y'], 'new.pdf', { type: 'application/pdf' }));
		uploadStub.mockResolvedValueOnce({ src: NEW, size: 2048, mediaType: 'application/pdf' });
		await userEvent.setup().click(blk().querySelector<HTMLButtonElement>('.replace') as HTMLButtonElement);
		await vi.waitFor(() => expect(ed.model.block(id)?.src).toBe(NEW));
		await vi.waitFor(() => expect(blk().querySelector('a.file-card')?.textContent).toContain('new.pdf'));
		ed.undo.undo();
		expect(ed.model.block(id)?.src).toBe(OLD);
		expect(ed.model.block(id)?.name).toBe('old.txt');
		await vi.waitFor(() => expect(blk().querySelector('a.file-card')?.textContent).toContain('old.txt'));
	});

	it('a src no browser opens says so: the unreadable note with the address below, and no link', async () => {
		// Mutation caught: the source unfiltered — `javascript:` reaches an href and a click runs it.
		const { blk } = filePage({ src: 'javascript:x', name: 'x' });
		await tick();
		expect(blk().querySelector('.media-missing')?.textContent).toContain(m.media_file_unreadable());
		expect(blk().querySelector('.media-missing small')?.textContent).toBe('javascript:x');
		expect(blk().querySelector('a')).toBeNull();
	});

	it('the read-only card shows itself and none of its tools: no Add, no Replace', async () => {
		// Mutation caught: the tools drawn in the preview — a viewer could start an upload the page never
		// accepts.
		const doc = new Y.Doc();
		const model = new PageModel(doc);
		const [id] = model.insert({}, [{ type: 'file', indent: 0, html: '', src: PLAN, name: 'plan.pdf', size: 1536 }]);
		const undo = new PageUndo(model);
		const container = document.createElement('div');
		document.body.append(container);
		const app = mount(PageEditor, {
			target: container,
			props: { model, undo, pageId: 'page-1', readonly: true }
		});
		await tick();
		const blk = container.querySelector<HTMLElement>(`.blk[data-id="${id ?? ''}"]`);
		expect(blk?.querySelector('a.file-card')?.textContent).toContain('plan.pdf');
		expect(blk?.querySelector('.media-add')).toBeNull();
		expect(blk?.querySelector('.replace')).toBeNull();
		unmount(app);
		undo.destroy();
		doc.destroy();
		container.remove();
	});
});
