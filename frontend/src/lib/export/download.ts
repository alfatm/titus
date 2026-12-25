// A file handed to the browser's downloads, as offidia's `download` does it. The object URL lives a minute: the
// browser reads a large archive to the disk after the click returns, and an address revoked at once could cut it short.

/** How long the object URL outlives the click. */
const KEEP_MS = 60_000;

/** Hand `blob` to the browser as a download named `name`: a temporary anchor, its object URL revoked a minute after. */
export function download(blob: Blob, name: string): void {
	const url = URL.createObjectURL(blob);
	const link = document.createElement('a');
	link.href = url;
	link.download = name;
	document.body.append(link);
	link.click();
	link.remove();
	setTimeout(() => URL.revokeObjectURL(url), KEEP_MS);
}
