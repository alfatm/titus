// Saving a served address under a name (offidia keeps none: its pictures live in the one HTML file): a hidden
// `<a download>` clicked, the pattern the *Download as Markdown* row uses (LivePageView.svelte:75-85). An `http(s)`
// address of another site — whose `download` the browser ignores — opens in a new tab instead.

/** Save `url` as `name`: a hidden `<a download>` clicked; an `http(s)` address of another site (whose `download`
 * the browser ignores) opens in a new tab instead, `noopener noreferrer`. */
export function downloadUrl(url: string, name: string): void {
	let foreign = false;
	try {
		const address = new URL(url, window.location.href);
		const remote = /^https?:$/.test(address.protocol);
		const elsewhere = address.origin !== window.location.origin;
		foreign = remote && elsewhere;
	} catch {
		foreign = false; // an address no URL reads falls to the anchor: a same-origin path is all it can be
	}
	if (foreign) {
		window.open(url, '_blank', 'noopener,noreferrer');
		return;
	}
	const link = document.createElement('a');
	link.href = url;
	link.download = name;
	document.body.append(link);
	link.click();
	link.remove();
}