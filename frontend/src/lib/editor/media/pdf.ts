// A PDF shown on the page (D-041): the server serves every upload as a download whatever it claims to be, so the tab
// reads the bytes itself and types them: only bytes that begin `%PDF-` become a `Blob` of `application/pdf`, which the
// browser's own viewer shows in a frame. An HTML page uploaded under a `.pdf` name never runs as the app's own page.

/** The first bytes of every PDF. */
const MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-

/** Whether `bytes` begin with `%PDF-`. */
export function isPdfBytes(bytes: Uint8Array): boolean {
	if (bytes.length < MAGIC.length) return false;
	return MAGIC.every((byte, i) => bytes[i] === byte);
}

/** What reading a PDF came to: its bytes typed as `application/pdf`, bytes of something else, or no answer. */
export type PdfRead = { kind: 'pdf'; blob: Blob } | { kind: 'not-pdf' } | { kind: 'failed' };

/** Read the file at `url` with the session; a refusal or no answer is `failed`, bytes that do not begin `%PDF-` are
 * `not-pdf`. Rejects only with `signal`'s reason once it aborts. */
export async function readPdf(url: string, signal: AbortSignal): Promise<PdfRead> {
	let bytes: ArrayBuffer;
	try {
		const answer = await fetch(url, { credentials: 'same-origin', signal });
		if (!answer.ok) return { kind: 'failed' };
		bytes = await answer.arrayBuffer();
	} catch (error) {
		signal.throwIfAborted();
		void error; // no answer, or a body cut off: the frame says the file did not load
		return { kind: 'failed' };
	}
	const pdf = isPdfBytes(new Uint8Array(bytes, 0, Math.min(bytes.byteLength, MAGIC.length)));
	if (!pdf) return { kind: 'not-pdf' };
	return { kind: 'pdf', blob: new Blob([bytes], { type: 'application/pdf' }) };
}

/** Whether the browser shows a PDF inside a page (`navigator.pdfViewerEnabled`); a browser that does not say shows it. */
export function pdfViewer(): boolean {
	return navigator.pdfViewerEnabled !== false;
}
