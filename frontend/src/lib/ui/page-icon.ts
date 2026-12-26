// A page icon that is a named icon, offidia's value (page-icons.js:1-4): `icon:<name>` or
// `icon:<name>:<colour>`, the name a Lucide icon file name, the colour one of the text colours. Anything
// else is an emoji mark. The value is read by its spelling alone, so drawing a row never waits for the
// icon set: a well-spelled name the set does not hold parses, and draws an empty box (`loadIcon` answers
// null). The set itself is `icon-index.ts`, loaded on first need.

import { COLOR_NAMES } from '#lib/editor/model/schema';
import type { IconComponent } from './icon-index';

export interface IconRef {
	name: string;
	/** `''` is the default text colour. */
	color: string;
}

const ICON_RE = /^icon:([a-z0-9]+(?:-[a-z0-9]+)*)(?::([a-z]+))?$/;
const cache = new Map<string, Promise<IconComponent | null>>();

/** The value parsed: null when it is not spelled as an icon value or names a colour not in `COLOR_NAMES`. */
export function parseIcon(value: string): IconRef | null {
	const match = ICON_RE.exec(value);
	if (match === null || (match[2] !== undefined && !COLOR_NAMES.includes(match[2]))) return null;
	return { name: match[1], color: match[2] ?? '' };
}

/** An emoji mark as the picker writes one: pictographs, flags and keycaps with their joiners, variation
 *  selectors, skin tones and tags — at least one pictograph, flag letter or keycap among them. */
const EMOJI_RE =
	/^(?=.*(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20E3))[\p{Extended_Pictographic}\p{Emoji_Component}\u200D\uFE0E\uFE0F\u20E3]+$/u;

/** A stored icon as it may be drawn: an icon value (`parseIcon`) or an emoji; anything else — a peer's
 *  control characters, plain words — is null and draws nothing, as no icon does. The page model's
 *  `icon()` reads the document through it. */
export function drawableIcon(value: string | null | undefined): string | null {
	if (value === null || value === undefined || value === '') return null;
	return parseIcon(value) !== null || EMOJI_RE.test(value) ? value : null;
}

/** An icon as text can hold it: its emoji; empty for a named icon, which only the app draws, and for none. */
export function iconText(value: string | null | undefined): string {
	const drawable = drawableIcon(value);
	return drawable === null || parseIcon(drawable) !== null ? '' : drawable;
}

/** The value for a name and a colour (`''` leaves the colour out). */
export function iconValue(name: string, color: string): string {
	return `icon:${name}${color === '' ? '' : `:${color}`}`;
}

/** The icon set, loaded once on first call. */
export function iconIndex(): Promise<typeof import('./icon-index')> {
	return import('./icon-index');
}

/** offidia's `PI_HEX` (page-icons.js:21): every text colour as `[light, dark]` hex — the colour behind the
 *  `--t-*` variable, for the places a CSS variable cannot reach (the tab icon). `''` is the default one. */
export const ICON_HEX: Readonly<Record<string, readonly [string, string]>> = {
	'': ['#55534e', '#c8c6c1'],
	gray: ['#787774', '#9b9b9b'],
	brown: ['#9f6b53', '#ba856f'],
	orange: ['#d9730d', '#c77d48'],
	yellow: ['#cb912f', '#ca9849'],
	green: ['#448361', '#529e72'],
	blue: ['#337ea9', '#5e87c9'],
	purple: ['#9065b0', '#9d68d3'],
	pink: ['#c14c8a', '#d15796'],
	red: ['#d44c47', '#df5452']
};

/** The icon's component, loaded on first use and cached; null for a name the set does not hold. */
export function loadIcon(name: string): Promise<IconComponent | null> {
	let promise = cache.get(name);
	if (promise === undefined) {
		// a failed load (the network dropped) draws nothing now and tries again next time
		promise = iconIndex()
			.then((index) => index.loadIconComponent(name))
			.catch(() => {
				cache.delete(name);
				return null;
			});
		cache.set(name, promise);
	}
	return promise;
}

const svgCache = new Map<string, Promise<string | null>>();

/** The named icon as a standalone SVG string (`xmlns`, 24×24 viewBox, `stroke` = `stroke`), drawn by
 *  mounting the Lucide component into a detached element and reading its markup; null for a name the
 *  set does not hold. Cached per name and stroke. */
export function iconSvg(name: string, stroke: string): Promise<string | null> {
	const key = `${name} ${stroke}`;
	let promise = svgCache.get(key);
	if (promise === undefined) {
		promise = loadIcon(name)
			.then(async (component) => {
				if (component === null) return null;
				// `mount` is the browser build's; the dynamic import keeps it out of the node runs that
				// read this module for its parsing alone.
				const { mount, tick, unmount } = await import('svelte');
				const box = document.createElement('div');
				const app = mount(component, { target: box, props: { size: 24, color: stroke, strokeWidth: 2 } });
				await tick(); // the mounted markup is there at once, but a tick makes it certain
				// An SVG image is parsed as XML, where Svelte's `<!---->` anchors are illegal comments —
				// stripped or no browser draws the string it hands out.
				const svg = (box.firstElementChild?.outerHTML ?? '').replaceAll('<!---->', '');
				await unmount(app); // unmounted and detached alike: the string is the whole holding
				return svg === '' ? null : svg;
			})
			.catch(() => {
				// a failed draw (the component would not mount) answers nothing now and tries again next time
				svgCache.delete(key);
				return null;
			});
		svgCache.set(key, promise);
	}
	return promise;
}
