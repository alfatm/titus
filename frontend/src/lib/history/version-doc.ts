// A version of a page as the history panel shows it: the server's update (`version/get`) loaded into a fresh
// document that nothing connects to the room, so nothing the preview does can reach the page.

import * as Y from 'yjs';

import { PageModel } from '#lib/editor/model/page';

/** The bytes of an update the API sends as base64 (standard alphabet, padded). Throws on text that is not base64. */
export function decodeUpdate(base64: string): Uint8Array {
	const raw = atob(base64);
	const bytes = new Uint8Array(raw.length);
	for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
	return bytes;
}

/** A page model over a fresh document holding the version. Throws when the update does not decode. */
export function versionModel(update: string): PageModel {
	const doc = new Y.Doc();
	Y.applyUpdate(doc, decodeUpdate(update));
	return new PageModel(doc);
}
