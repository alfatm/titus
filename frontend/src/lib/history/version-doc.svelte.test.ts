/**
 * A version's update, decoded and loaded into a document of its own — the seam between the API's
 * base64 and the model the preview draws. The client project (jsdom): no DOM rendering here, only
 * the decode and the isolation of the fresh document. Each test names the mutation it catches.
 */
import { describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';

import { DatabaseEdit } from '#lib/database/edit';
import { PageModel } from '#lib/editor/model/page';
import { decodeUpdate, todayDatabase, versionModel } from './version-doc';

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

describe('a database read as it stands', () => {
	it('reads the newest version through the history, with its properties and layout, and frees the document', async () => {
		// Catches: an older version read than the newest; the document left alive; a database with no edit throwing.
		const source = new Y.Doc();
		const edit = new DatabaseEdit(source);
		const id = edit.addProperty({ type: 'text', name: 'Note' }) as string;
		const update = encodeBase64(Y.encodeStateAsUpdate(source));
		source.destroy();
		const list = vi.fn().mockResolvedValue({ versions: [{ seq: 9 }, { seq: 4 }], next: null });
		const get = vi.fn().mockResolvedValue({ seq: 9, update });
		const destroy = vi.spyOn(Y.Doc.prototype, 'destroy');
		try {
			const read = await todayDatabase({ list, get }, 'db1');
			expect(get).toHaveBeenCalledWith({ id: 'db1', seq: 9 }, { signal: undefined });
			expect(read.database.properties.map((p) => [p.id, p.name])).toEqual([[id, 'Note']]);
			expect(read.layout.sections).toEqual([]);
			expect(destroy).toHaveBeenCalledTimes(1);
		} finally {
			destroy.mockRestore();
		}
		const empty = await todayDatabase({ list: vi.fn().mockResolvedValue({ versions: [], next: null }), get }, 'db2');
		expect(empty.database.properties).toEqual([]);
	});
});
