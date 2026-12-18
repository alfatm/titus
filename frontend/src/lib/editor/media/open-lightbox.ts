// Showing a picture full screen (offidia's `openLightbox`, block-image-tools.js:115-164): the `Lightbox`
// mounted under `document.body`, one viewer at a time, and the close the caller holds.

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
	openClose?.();
	const alt = htmlToText(view.html ?? '');
	const app = mount(Lightbox, {
		target: document.body,
		props: { src: url, alt, caption: alt.trim(), name: view.name ?? 'image', onclose: () => openClose?.() }
	});
	const close = (): void => {
		if (openClose !== close) return;
		openClose = null;
		void unmount(app);
	};
	openClose = close;
	return close;
}