/**
 * A version's update, decoded and loaded into a document of its own — the seam between the API's
 * base64 and the model the preview draws. The client project (jsdom): no DOM rendering here, only
 * the decode and the isolation of the fresh document. Each test names the mutation it catches.
 */
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { PageModel } from '#lib/editor/model/page';
import { decodeUpdate, versionModel } from './version-doc';

/** The server's base64 (standard alphabet, padded) of `doc`'s state, as `version/get` sends it. */
function encodeBase64(state: Uint8Array): string {
	let raw = '';
	for (const byte of state) raw += String.fromCharCode(byte);
	return btoa(raw);
}

describe('a version document', () => {
	it('reads the stored page, decodes to the exact bytes, and stays cut off from the source', () => {
		// Catches: decoding through `TextEncoder` (the bytes of the base64 TEXT, not the bytes it
		// encodes); the source document reused, so a later change to it shows in the version.
		const source = new Y.Doc();
		const model = new PageModel(source);
		model.setTitle('Old');
		model.insert({}, [
			{ type: 'p', html: 'Before', indent: 0 },
			{ type: 'todo', html: 'Task', checked: true, indent: 0 }
		]);
		const state = Y.encodeStateAsUpdate(source);
		const update = encodeBase64(state);

		expect(decodeUpdate(update)).toEqual(state);

		const shown = versionModel(update);
		expect(shown.doc).not.toBe(source);
		expect(shown.title()).toBe('Old');
		expect(shown.blocks().map((b) => [b.type, b.html, b.checked])).toEqual([
			['p', 'Before', undefined],
			['todo', 'Task', true]
		]);

		model.setTitle('New'); // a later change to the source document
		expect(shown.title()).toBe('Old');
	});

	it('throws on an update that is not base64', () => {
		// Catches: a failure swallowed into an empty page.
		expect(() => versionModel('not base64!')).toThrow();
	});
});
