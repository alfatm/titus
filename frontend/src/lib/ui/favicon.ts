/**
 * The tab icon for a page's icon value — offidia's `updateFavicon` (view-page-look.js:98-110). An
 * emoji becomes an SVG data URL drawing it as text, escaped for XML before the URL is built, so an
 * icon holding `&` or `<` breaks neither the SVG nor the `href` it arrives in. A named icon becomes
 * the icon itself drawn in `ICON_HEX`'s hex for its colour (`pageFavicon`, offidia's `pageIconHex`).
 */

import { iconSvg, ICON_HEX, parseIcon } from './page-icon';

/** XML's five predefined entities, by the character they stand for. */
const XML_ESCAPES: Record<string, string> = {
	'&': '&amp;',
	'<': '&lt;',
	'>': '&gt;',
	'"': '&quot;',
	"'": '&apos;'
};

/** The tab icon for an emoji (offidia's `updateFavicon`): an SVG data URL drawing `icon` as text, escaped for
 * XML (`&`, `<`, `>`, `"`, `'`) and then URL-encoded. */
export function emojiFavicon(icon: string): string {
	if (parseIcon(icon) !== null) return '';
	const text = icon.replace(/[&<>"']/g, (c) => XML_ESCAPES[c]);
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><text y=".9em" font-size="90">${text}</text></svg>`;
	return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

/** The tab icon for any icon value (offidia's `pageIconHex` + `pageIconUrl`): an emoji as
 * `emojiFavicon` draws it; a named icon as the icon itself stroked in its colour's hex from
 * `ICON_HEX` — the tab icon is a URL, where no CSS variable reaches. This file decides no light or
 * dark of its own, so the light hex stands. `''` for a named icon the set does not hold, where the
 * default tab icon stays; asynchronous, since the icon's markup arrives once its component mounted. */
export async function pageFavicon(icon: string): Promise<string> {
	const ref = parseIcon(icon);
	if (ref === null) return emojiFavicon(icon);
	const svg = await iconSvg(ref.name, ICON_HEX[ref.color][0]);
	return svg === null ? '' : `data:image/svg+xml,${encodeURIComponent(svg)}`;
}
