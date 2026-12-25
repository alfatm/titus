/**
 * A picture's or a file's caption in real Chromium (see `vitest.config.ts`): the block's own shared text
 * shown under what it draws (D-026), asked for with the Caption button, edited like a paragraph, left
 * empty and closed again, and crossed by the arrows. Over the editor from `editor-test-utils.ts`, so the
 * caret, the undo stack and the model are the real ones. Each test names the mutation it would catch.
 */
import { describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { mount, tick, unmount } from 'svelte';
import * as Y from 'yjs';

import * as m from '#lib/paraglide/messages.js';
import PageEditor from '../PageEditor.svelte';
import { caretState, focusAt, pinned, setup, state } from '../editor-test-utils';
import { PageModel } from '../model/page';
import { PageUndo } from '../model/undo';
import { assetSrc } from './src';

/** A picture the browser loads with no server: a 1×1 png as a `data:` URL, one of `mediaUrl`'s safe
 * forms, its load never awaited. An `asset:` src would answer through the dev proxy, refuse, and have
 * `ImageBlock` trade the picture for its broken note before a click could reach the pill. */
const PNG =
	'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const PNG2 =
	'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==';
/** A file card's source: an asset, and a card fetches nothing. */
const ASSET = assetSrc('a'.repeat(64));

/** The block's row. */
const row = (container: HTMLElement, id: string): HTMLElement => {
	const el = container.querySelector<HTMLElement>(`.blk[data-id="${id}"]`);
	if (el === null) throw new Error(`no row for ${id}`);
	return el;
};

/** The caption under the picture or the card, its own `.txt` editable inside; null when none shows. */
const caption = (container: HTMLElement, id: string): HTMLElement | null =>
	row(container, id).querySelector<HTMLElement>('.media-caption');

/** The editable inside that caption; null when none shows. */
const captionTxt = (container: HTMLElement, id: string): HTMLElement | null =>
	row(container, id).querySelector<HTMLElement>('.media-caption .txt');

/** The Caption button — the image's pill or the card's corner; null once a caption shows. */
const captionButton = (container: HTMLElement, id: string): HTMLButtonElement | null =>
	row(container, id).querySelector<HTMLButtonElement>(`button[aria-label="${m.media_caption()}"]`);

describe('a caption under a picture', () => {
	it('shows none until Caption is clicked, then stores what is typed there and takes it back on undo', async () => {
		// Mutation caught: the caption drawn always (offidia's empty line under every picture, and an
		// empty box under a hundred of them); or typing in it never written to the model — the words
		// would vanish on reload, and the undo key would take back something else.
		const user = userEvent.setup();
		let id = '';
		const ed = setup((model) => {
			const [img] = model.insert({}, [{ type: 'image', indent: 0, html: '', src: PNG }]);
			id = img as string;
		});
		await tick();
		expect(caption(ed.container, id)).toBeNull();
		const ask = captionButton(ed.container, id);
		expect(ask).not.toBeNull();
		await user.click(ask as HTMLButtonElement);
		await tick();
		expect(captionButton(ed.container, id)).toBeNull(); // asked for, so the button is gone
		const txt = captionTxt(ed.container, id);
		expect(txt).not.toBeNull();
		expect(document.activeElement).toBe(txt); // the caret came with it, at the end of nothing
		await user.keyboard('x');
		await vi.waitFor(() => expect(ed.model.block(id)?.html).toBe('x'));
		expect(caption(ed.container, id)?.textContent).toBe('x');
		await user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() => expect(ed.model.block(id)?.html).toBe(''));
	});

	it('closes when it is left empty and stays when it is left written', async () => {
		// Mutation caught: an empty caption kept open (an empty editable stranded under the picture, the
		// ask never undone); or a written one closed (the words the person just typed disappear from the
		// page until the block is asked for again).
		const user = userEvent.setup();
		let img = '';
		let above = '';
		const ed = setup((model) => {
			const [p, card] = model.insert({}, [
				{ type: 'p', indent: 0, html: 'above' },
				{ type: 'image', indent: 0, html: '', src: PNG }
			]);
			above = p as string;
			img = card as string;
		});
		await tick();
		await user.click(captionButton(ed.container, img) as HTMLButtonElement);
		await tick();
		expect(caption(ed.container, img)).not.toBeNull();
		await focusAt(user, ed.txt(above), 0); // left with nothing in it
		await tick();
		expect(caption(ed.container, img)).toBeNull();
		expect(captionButton(ed.container, img)).not.toBeNull();

		await user.click(captionButton(ed.container, img) as HTMLButtonElement);
		await tick();
		await user.keyboard('x');
		await focusAt(user, ed.txt(above), 0); // left with a word in it
		await tick();
		expect(caption(ed.container, img)?.textContent).toBe('x');
	});

	it('Enter in a caption leaves it for a new paragraph below, the picture and its caption unchanged', async () => {
		// Mutation caught: Enter splitting the caption like a paragraph (half its text stranded in a new
		// row under the picture, the picture left holding the other half); or Enter doing nothing, the
		// person with no way out of the caption but the mouse.
		const user = userEvent.setup();
		let img = '';
		const ed = setup((model) => {
			const [card] = model.insert({}, [{ type: 'image', indent: 0, html: 'a<b>b</b>', src: PNG }]);
			img = card as string;
		});
		await tick();
		const txt = captionTxt(ed.container, img) as HTMLElement;
		await focusAt(user, txt, 1);
		const was = state(ed);
		await user.keyboard('{Enter}');
		const below = ed.model.blocks()[1].id;
		await pinned(ed, user, was, [['image', 'a<b>b</b>', 0], ['p', '', 0]], [below, 0]);
		expect(captionTxt(ed.container, img)).not.toBeNull(); // still one editable, holding all of it
		expect(row(ed.container, img).querySelectorAll('.txt')).toHaveLength(1);
	});

	it('leaves `# ` alone and ignores Ctrl+Alt+1: a caption is no paragraph to turn into a heading', async () => {
		// Mutation caught: the markdown line start or the turn chord answering inside a caption — the
		// picture becomes a heading and its pixels are gone from the page.
		const user = userEvent.setup();
		let id = '';
		const ed = setup((model) => {
			const [img] = model.insert({}, [{ type: 'image', indent: 0, html: '', src: PNG }]);
			id = img as string;
		});
		await tick();
		await user.click(captionButton(ed.container, id) as HTMLButtonElement);
		await tick();
		await user.keyboard('# ');
		await vi.waitFor(() => expect(ed.model.block(id)?.html).toBe('# '));
		await user.keyboard('{Control>}{Alt>}1{/Alt}{/Control}');
		await tick();
		expect(ed.model.block(id)?.type).toBe('image');
		expect(ed.model.block(id)?.html).toBe('# ');
		expect(ed.model.blocks()).toHaveLength(1);
	});

	it('the read-only preview shows a written caption as plain text, and an empty one not at all', async () => {
		// Mutation caught: the caption hidden in the history preview (a version's picture shown without
		// the words under it, and *Show changes* missing them); or the empty caption's box and its
		// Caption button drawn where nothing can change.
		const doc = new Y.Doc();
		const model = new PageModel(doc);
		const [written, empty] = model.insert({}, [
			{ type: 'image', indent: 0, html: 'hi', src: PNG },
			{ type: 'image', indent: 0, html: '', src: PNG2 }
		]);
		const undo = new PageUndo(model);
		const container = document.createElement('div');
		document.body.append(container);
		const app = mount(PageEditor, {
			target: container,
			props: { model, undo, pageId: 'page-1', readonly: true }
		});
		try {
			await tick();
			expect(caption(container, written as string)?.textContent).toBe('hi');
			const txt = captionTxt(container, written as string) as HTMLElement;
			expect(txt.getAttribute('contenteditable')).toBe('false');
			expect(txt.getAttribute('role')).toBeNull();
			expect(caption(container, empty as string)).toBeNull();
			expect(container.querySelector(`button[aria-label="${m.media_caption()}"]`)).toBeNull();
		} finally {
			void unmount(app);
			undo.destroy();
			doc.destroy();
			container.remove();
		}
	});
});

describe('a caption on a block that shows no picture or card', () => {
	it('stays under *Add an image* and the unreadable note, edited and emptied there, with no Caption button', async () => {
		// Mutation caught: the caption dropped where no picture shows — the block's words out of sight, no one
		// able to read or empty them; or the Caption button offered on a block with nothing to caption.
		const user = userEvent.setup();
		let empty = '';
		let unreadable = '';
		let bare = '';
		const ed = setup((model) => {
			const ids = model.insert({}, [
				{ type: 'image', indent: 0, html: 'was text' },
				{ type: 'image', indent: 0, html: 'lost', src: 'javascript:x' },
				{ type: 'image', indent: 0, html: '' }
			]);
			[empty = '', unreadable = '', bare = ''] = ids;
		});
		await tick();
		expect(row(ed.container, empty).querySelector('.media-add')).not.toBeNull();
		expect(caption(ed.container, empty)?.textContent).toBe('was text');
		expect(captionButton(ed.container, empty)).toBeNull();
		expect(row(ed.container, unreadable).querySelector('.media-missing')).not.toBeNull();
		expect(caption(ed.container, unreadable)?.textContent).toBe('lost');
		expect(captionButton(ed.container, unreadable)).toBeNull();
		// No caption: nothing new drawn, and no button to ask for one.
		expect(caption(ed.container, bare)).toBeNull();
		expect(captionButton(ed.container, bare)).toBeNull();
		// Emptied as any caption: the words leave the model, and the caption with them once left.
		await focusAt(user, captionTxt(ed.container, unreadable) as HTMLElement, 4);
		await user.keyboard('{Backspace}{Backspace}{Backspace}{Backspace}');
		await vi.waitFor(() => expect(ed.model.block(unreadable)?.html).toBe(''));
		await vi.waitFor(() => expect(caption(ed.container, unreadable)).toBeNull());
	});

	it('stays under *Add a file* and the file\'s unreadable note, and shows read-only', async () => {
		// Mutation caught: the file block's empty or unreadable branch drawing no caption; the read-only preview
		// of an empty picture hiding its caption, so a version's words are missing from the history.
		const ed = setup((model) => {
			model.insert({}, [
				{ type: 'file', indent: 0, html: 'notes' },
				{ type: 'file', indent: 0, html: 'odd', src: 'javascript:x' }
			]);
		});
		await tick();
		const files = [...ed.container.querySelectorAll<HTMLElement>('.blk')].map((one) => one.dataset.id ?? '');
		const [first = '', second = ''] = files;
		expect(row(ed.container, first).querySelector('.media-add')).not.toBeNull();
		expect(caption(ed.container, first)?.textContent).toBe('notes');
		expect(caption(ed.container, second)?.textContent).toBe('odd');
		expect(captionButton(ed.container, first)).toBeNull();

		const doc = new Y.Doc();
		const model = new PageModel(doc);
		const [img = '', file = ''] = model.insert({}, [
			{ type: 'image', indent: 0, html: 'seen' },
			{ type: 'file', indent: 0, html: 'read' }
		]);
		const undo = new PageUndo(model);
		const container = document.createElement('div');
		document.body.append(container);
		const app = mount(PageEditor, {
			target: container,
			props: { model, undo, pageId: 'page-1', readonly: true }
		});
		try {
			await tick();
			expect(caption(container, img)?.textContent).toBe('seen');
			expect(caption(container, file)?.textContent).toBe('read');
			expect(container.querySelector('.media-add')).toBeNull();
		} finally {
			void unmount(app);
			undo.destroy();
			doc.destroy();
			container.remove();
		}
	});
});

describe('a caption under a file card', () => {
	it('the arrows cross into it from the paragraph above and out to the one below', async () => {
		// Mutation caught: the caption unreachable by the arrows — a person typing above could never
		// reach the words under the card, and one who got there could never leave them.
		const user = userEvent.setup();
		let card = '';
		let above = '';
		let below = '';
		const ed = setup((model) => {
			const [a, f, b] = model.insert({}, [
				{ type: 'p', indent: 0, html: 'above' },
				{ type: 'file', indent: 0, html: 'notes', src: ASSET },
				{ type: 'p', indent: 0, html: 'below' }
			]);
			above = a as string;
			card = f as string;
			below = b as string;
		});
		await tick();
		await focusAt(user, ed.txt(above), 5);
		await user.keyboard('{ArrowDown}');
		await tick();
		expect(document.activeElement).toBe(captionTxt(ed.container, card));
		await user.keyboard('{ArrowDown}');
		await tick();
		expect(document.activeElement).toBe(ed.txt(below));
		expect(caretState()[0]).toBe(below);
	});
});
