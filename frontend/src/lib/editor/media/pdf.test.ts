/**
 * A PDF is shown only from bytes the tab typed itself (D-041): what the read answers for a PDF, for other bytes, for a
 * refusal and for no answer, and that an abort is the only rejection. Each test names in a comment the mutation it
 * catches.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

import { isPdfBytes, readPdf } from './pdf';

const bytes = (text: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(text);

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('isPdfBytes', () => {
	it('takes bytes that begin `%PDF-` and nothing else', () => {
		// the mutation: the check on fewer bytes (`%PDF` alone, or `%P`), or anywhere in the file rather than at its start
		expect(isPdfBytes(bytes('%PDF-1.7\n'))).toBe(true);
		expect(isPdfBytes(bytes('%PDF-'))).toBe(true);
		expect(isPdfBytes(bytes('%PDF1.7'))).toBe(false);
		expect(isPdfBytes(bytes('%PD'))).toBe(false);
		expect(isPdfBytes(bytes(' %PDF-1.7'))).toBe(false);
		expect(isPdfBytes(bytes('<html>%PDF-1.7'))).toBe(false);
	});
});

describe('readPdf', () => {
	it('types a PDF\'s bytes `application/pdf`, whatever the server served them as, with the session', async () => {
		// the mutation: the served blob kept as it came (`application/octet-stream`: the frame would offer it as a
		// download), or the read without the session's cookie (`credentials: 'omit'`: the asset route refuses it)
		const served = { headers: { 'content-type': 'application/octet-stream' } };
		const fetch = vi.fn(async () => new Response(bytes('%PDF-1.4 body'), served));
		vi.stubGlobal('fetch', fetch);
		const read = await readPdf('/v1/assets/x', new AbortController().signal);
		expect(read.kind).toBe('pdf');
		if (read.kind !== 'pdf') return;
		expect(read.blob.type).toBe('application/pdf');
		expect(await read.blob.text()).toBe('%PDF-1.4 body');
		expect(fetch).toHaveBeenCalledWith('/v1/assets/x', expect.objectContaining({ credentials: 'same-origin' }));
	});

	it('answers `not-pdf` for other bytes, `failed` for a refusal and for no answer', async () => {
		// the mutation: bytes of another file typed as a PDF (an HTML page uploaded as `x.pdf` would be shown), a 404's
		// body read as the file, or a network error thrown out of the read
		vi.stubGlobal('fetch', vi.fn(async () => new Response(bytes('<html><script>'))));
		expect((await readPdf('/a', new AbortController().signal)).kind).toBe('not-pdf');
		vi.stubGlobal('fetch', vi.fn(async () => new Response(bytes('%PDF-1.4'), { status: 404 })));
		expect((await readPdf('/a', new AbortController().signal)).kind).toBe('failed');
		vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('offline'))));
		expect((await readPdf('/a', new AbortController().signal)).kind).toBe('failed');
	});

	it('rejects once its signal aborts, so a block that went writes nothing', async () => {
		// the mutation: an aborted read answered `failed` — a block replaced mid-read would show the old file's note
		const stop = new AbortController();
		vi.stubGlobal(
			'fetch',
			vi.fn(async (_url: string, init: RequestInit) => {
				stop.abort(new Error('gone'));
				init.signal?.throwIfAborted();
				return new Response(bytes('%PDF-'));
			})
		);
		await expect(readPdf('/a', stop.signal)).rejects.toThrow('gone');
	});
});
