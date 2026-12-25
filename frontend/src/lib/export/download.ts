// A file handed to the browser's downloads, as offidia's `download` does it.

/** Hand `blob` to the browser as a download named `name`: a temporary anchor, its object URL revoked after. */
export function download(blob: Blob, name: string): void {
	const url = URL.createObjectURL(blob);
	const link = document.createElement('a');
	link.href = url;
	link.download = name;
	document.body.append(link);
	link.click();
	link.remove();
	URL.revokeObjectURL(url);
}
