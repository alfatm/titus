/**
 * The video and the audio block in real Chromium (see `vitest.config.ts`), D-041: the browser's own player over the
 * served file, the audio's name above it, the `src` no player reads, the file that does not play, the player kept
 * through edits, the empty block's offer through the mocked picker and uploader, and the read-only tools. Each test
 * names in a comment the mutation it catches.
 */
import { describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { mount, tick, unmount } from 'svelte';
import * as Y from 'yjs';

import * as m from '#lib/paraglide/messages.js';
import PageEditor from '../PageEditor.svelte';
import { setup } from '../editor-test-utils';
import { PageModel } from '../model/page';
import type { NewBlock } from '../model/schema';
import { PageUndo } from '../model/undo';

const mocks = vi.hoisted(() => ({
	pickFile: vi.fn(),
	uploadAsset: vi.fn(),
	uploadLimit: vi.fn(async () => 10_485_760)
}));

vi.mock('./pick', () => ({ pickFile: mocks.pickFile }));
vi.mock('./upload', () => ({ uploadAsset: mocks.uploadAsset, uploadLimit: mocks.uploadLimit }));

const HEX = 'a'.repeat(64);
const ASSET = `asset:${HEX}`;

/** A page with a paragraph and then one block shaped by `fields`; their ids and the editor over them. */
function playerPage(fields: NewBlock): { ed: ReturnType<typeof setup>; id: string; para: string } {
	let id = '';
	let para = '';
	const ed = setup((model) => {
		[para, id] = model.insert({}, [{ type: 'p', indent: 0, html: 'A' }, fields]) as [string, string];
	});
	return { ed, id, para };
}

/** The block's row. */
const row = (container: HTMLElement, id: string): HTMLElement => {
	const el = container.querySelector<HTMLElement>(`.blk[data-id="${id}"]`);
	if (el === null) throw new Error(`no block ${id}`);
	return el;
};

/** The tool buttons' names, in order. */
const tools = (container: HTMLElement, id: string): string[] =>
	Array.from(row(container, id).querySelectorAll<HTMLButtonElement>('.md-tools button')).map(
		(button) => button.getAttribute('aria-label') ?? ''
	);

/** Keeps a media element's own `error` from reaching it while a test runs: the test server serves no file, and the
 * player would otherwise give way to the note under the assertions. Answers the undo. */
function holdMediaErrors(): () => void {
	const stop = (event: Event): void => {
		if (event.target instanceof HTMLMediaElement) event.stopImmediatePropagation();
	};
	window.addEventListener('error', stop, true);
	return () => window.removeEventListener('error', stop, true);
}

describe('the video and the audio block', () => {
	it('a video plays the served file in the browser\'s own player: controls, metadata only, inline', async () => {
		// Mutation caught: the raw `asset:` put into `src`; `preload` left to the browser (a page of videos would load
		// them all); `playsinline` dropped (a phone would take the video full screen on play).
		const release = holdMediaErrors();
		try {
			const { ed, id } = playerPage({ type: 'video', indent: 0, html: '', src: ASSET, name: 'talk.mp4' });
			await tick();
			const video = row(ed.container, id).querySelector('video');
			expect(video?.getAttribute('src')).toBe(`/v1/assets/${HEX}`);
			expect(video?.hasAttribute('controls')).toBe(true);
			expect(video?.getAttribute('preload')).toBe('metadata');
			expect(video?.hasAttribute('playsinline')).toBe(true);
			expect(video?.getAttribute('aria-label')).toBe('talk.mp4');
			expect(tools(ed.container, id)).toEqual([m.media_download(), m.media_replace(), m.media_caption()]);
		} finally {
			release();
		}
	});

	it('an audio shows its file\'s name above the player, and *Untitled file* for none', async () => {
		// Mutation caught: the name left out (an audio player says nothing of what it plays); an empty name drawn empty.
		const release = holdMediaErrors();
		try {
			const { ed, id } = playerPage({ type: 'audio', indent: 0, html: '', src: 'https://x.test/s.mp3', name: 'song.mp3' });
			await tick();
			const blk = row(ed.container, id);
			expect(blk.querySelector('.md-name')?.textContent).toBe('song.mp3');
			const audio = blk.querySelector('audio');
			expect(audio?.getAttribute('src')).toBe('https://x.test/s.mp3');
			expect(audio?.getAttribute('preload')).toBe('metadata');
			ed.model.set(id, { name: '' });
			await tick();
			expect(blk.querySelector('.md-name')?.textContent).toBe(m.media_file_unnamed());
		} finally {
			release();
		}
	});

	it('a src no player reads says so and draws no player: a plain http address, a picture\'s data, a script', async () => {
		// Mutation caught: `mediaUrl` used for the player (an `http` address would load as mixed content, a `data:`
		// picture would reach a video's `src`).
		for (const src of ['http://x.test/v.mp4', 'data:image/png;base64,AA', 'javascript:alert(1)']) {
			const { ed, id } = playerPage({ type: 'video', indent: 0, html: '', src });
			await tick();
			const blk = row(ed.container, id);
			expect(blk.querySelector('.media-missing')?.textContent).toContain(m.media_play_unreadable());
			expect(blk.querySelector('video')).toBeNull();
		}
	});

	it('a file that does not play gives way to the note, with a Download that saves it under its name', async () => {
		// Mutation caught: the player's `error` unheard (a dead black box stays); the note without Download.
		const { ed, id } = playerPage({ type: 'video', indent: 0, html: '', src: ASSET, name: 'talk.mp4' });
		await tick();
		const video = row(ed.container, id).querySelector('video');
		video?.dispatchEvent(new Event('error'));
		await tick();
		const note = row(ed.container, id).querySelector<HTMLElement>('.media-missing');
		expect(note?.textContent).toContain(m.media_video_broken());
		expect(row(ed.container, id).querySelector('video')).toBeNull();
		const saved: string[] = [];
		const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
			saved.push(`${this.getAttribute('href') ?? ''} ${this.download}`);
		});
		try {
			note?.querySelector<HTMLButtonElement>('.media-dl')?.click();
		} finally {
			click.mockRestore();
		}
		expect(saved).toEqual([`/v1/assets/${HEX} talk.mp4`]);
	});

	it('the player is the same element through a caption typed, a name changed by a peer and another block typed in', async () => {
		// Mutation caught: the player inside a branch that re-renders on the view (a `{#key view}`, a `src` rebuilt
		// per render): every keystroke would make a new `<video>` and stop what plays.
		const release = holdMediaErrors();
		try {
			const user = userEvent.setup();
			const { ed, id, para } = playerPage({ type: 'video', indent: 0, html: '', src: ASSET, name: 'talk.mp4' });
			await tick();
			const video = row(ed.container, id).querySelector('video');
			expect(video).not.toBeNull();
			row(ed.container, id).querySelector<HTMLButtonElement>(`button[aria-label="${m.media_caption()}"]`)?.click();
			await tick();
			await user.keyboard('cap');
			await vi.waitFor(() => expect(ed.model.block(id)?.html).toBe('cap'));
			ed.model.set(id, { name: 'renamed.mp4' });
			await user.click(ed.txt(para));
			await user.keyboard('{End}z');
			await vi.waitFor(() => expect(ed.model.block(para)?.html).toBe('Az'));
			await tick();
			expect(row(ed.container, id).querySelector('video')).toBe(video);
			expect(video?.isConnected).toBe(true);
			expect(video?.getAttribute('aria-label')).toBe('renamed.mp4');
		} finally {
			release();
		}
	});

	it('an empty video offers *Add a video*: the picker asks for videos and the upload fills the block', async () => {
		// Mutation caught: the picker's accept left a file's (`''`); the upload started as a `file`, which finds a video
		// where it expects a file and writes nothing.
		const release = holdMediaErrors();
		try {
			mocks.pickFile.mockResolvedValueOnce(new File(['v'], 'talk.mp4', { type: 'video/mp4' }));
			mocks.uploadAsset.mockResolvedValueOnce({ src: ASSET, size: 1, mediaType: 'video/mp4' });
			const { ed, id } = playerPage({ type: 'video', indent: 0, html: '' });
			await tick();
			const add = row(ed.container, id).querySelector<HTMLButtonElement>('.media-add');
			expect(add?.textContent).toContain(m.media_add_video());
			add?.click();
			await vi.waitFor(() => expect(ed.model.block(id)?.src).toBe(ASSET));
			expect(mocks.pickFile).toHaveBeenCalledWith('video/*');
			expect(ed.model.block(id)).toMatchObject({ type: 'video', name: 'talk.mp4' });
			await tick();
			expect(row(ed.container, id).querySelector('video')?.getAttribute('src')).toBe(`/v1/assets/${HEX}`);
		} finally {
			release();
		}
	});

	it('read-only, the player plays and its tools are Download alone', async () => {
		// Mutation caught: Replace or Caption drawn where the page cannot change (a locked page, the trash, the
		// history), or the player itself hidden there.
		const release = holdMediaErrors();
		const doc = new Y.Doc();
		const model = new PageModel(doc);
		const [id = ''] = model.insert({}, [{ type: 'audio', indent: 0, html: '', src: ASSET, name: 's.mp3' }]);
		const undo = new PageUndo(model);
		const container = document.createElement('div');
		document.body.append(container);
		const app = mount(PageEditor, { target: container, props: { model, undo, pageId: 'page-1', readonly: true } });
		try {
			await tick();
			expect(row(container, id).querySelector('audio')).not.toBeNull();
			expect(tools(container, id)).toEqual([m.media_download()]);
		} finally {
			unmount(app);
			undo.destroy();
			doc.destroy();
			container.remove();
			release();
		}
	});
});
