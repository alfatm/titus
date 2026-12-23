/**
 * The tab icon for a page's emoji — offidia's `updateFavicon` (view-page-look.js:98-110): an SVG
 * data URL drawing the emoji as text. The emoji is escaped for XML before the URL is built, so an
 * icon holding `&` or `<` breaks neither the SVG nor the `href` it arrives in.
 */

import { parseIcon } from './page-icon';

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
