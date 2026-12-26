// Showing a picture full screen (offidia's `openLightbox`, block-image-tools.js:115-164): the `Lightbox`
// mounted under `document.body`, one viewer at a time, and the close the caller holds; a block's one picture, or a
// row's pictures to step through.

import { mount, unmount } from 'svelte';

import { htmlToText } from '../model/sanitize';
import type { BlockView } from '../model/schema';
import Lightbox from './Lightbox.svelte';
import { mediaUrl } from './src';

/** The close of the viewer open now, null when none is. */
let openClose: (() => void) | null = null;

/** Show picture `view` full screen: closes a viewer already open, mounts `Lightbox` on `document.body` with
 * Svelte's `mount`, and `unmount`s it on close. Nothing for a view whose `mediaUrl(view.src)` is undefined.
 * Answers the close function (`ImageBlock` calls it when it is destroyed with its viewer open). */
export function openLightbox(view: BlockView): () => void {
	const url = mediaUrl(view.src);
	if (url === undefined) return () => {};
	const alt = htmlToText(view.html ?? '');
	return show({ src: url, alt, caption: alt.trim(), name: view.name ?? 'image' });
}

/** Show `pictures` (served addresses and names) full screen from the one at `at`, stepping through them. Nothing
 * when there is none at `at`. Answers the close function. */
export function openPictures(pictures: readonly { src: string; name: string }[], at: number): () => void {
	const first = pictures[at];
	if (first === undefined) return () => {};
	return show({ src: first.src, alt: first.name, caption: first.name, name: first.name, pictures, at });
}

/** Mount the viewer with `props`, closing one already open. */
function show(props: { src: string; alt: string; caption: string; name: string; pictures?: readonly { src: string; name: string }[]; at?: number }): () => void {
	openClose?.();
	const app = mount(Lightbox, {
		target: document.body,
		props: { ...props, onclose: () => openClose?.() }
	});
	const close = (): void => {
		if (openClose !== close) return;
		openClose = null;
		void unmount(app);
	};
	openClose = close;
	return close;
}