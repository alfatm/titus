// A page's cover (D-039), offidia's (`view-page-look.js`): what a stored `cover` may be and how it is drawn. A preset is
// `preset:<name>`, one of offidia's colours and gradients; an uploaded picture `asset:<id>`; a linked one an `https://`
// address. Anything else — another scheme, an unknown name, a name on the prototype chain — reads as no cover, so a
// peer's value never reaches a style or a URL unchecked. No DOM here: the model and the export read it too.

import { assetIdOf, mediaUrl } from './media/src';

/** offidia's colours, in its order (`COVER_SOLIDS`). */
export const COVER_SOLIDS = ['red', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'gray'] as const;

/** offidia's gradients, in its order. */
export const COVER_GRADIENTS = [
	'sunrise',
	'peach',
	'rose',
	'sunset',
	'lavender',
	'sky',
	'ocean',
	'mint',
	'forest',
	'aurora',
	'dusk',
	'night',
	'grape',
	'candy',
	'sand',
	'steel'
] as const;

export type CoverPreset = (typeof COVER_SOLIDS)[number] | (typeof COVER_GRADIENTS)[number];

/** offidia's `COVER_PRESETS`: each name's background, its colours as offidia's. */
const PRESETS: ReadonlyMap<string, string> = new Map<CoverPreset, string>([
	['red', '#e16259'],
	['orange', '#f0a35e'],
	['yellow', '#f5d76e'],
	['green', '#6fbf9a'],
	['blue', '#5b9bd5'],
	['purple', '#9a7fd1'],
	['pink', '#e58fb5'],
	['gray', '#9b9a97'],
	['sunrise', 'linear-gradient(120deg,#f6d365,#fda085)'],
	['peach', 'linear-gradient(120deg,#ffecd2,#fcb69f)'],
	['rose', 'linear-gradient(120deg,#ff9a9e,#fecfef)'],
	['sunset', 'linear-gradient(135deg,#fa709a,#fee140)'],
	['lavender', 'linear-gradient(120deg,#a18cd1,#fbc2eb)'],
	['sky', 'linear-gradient(120deg,#a1c4fd,#c2e9fb)'],
	['ocean', 'linear-gradient(135deg,#2193b0,#6dd5ed)'],
	['mint', 'linear-gradient(120deg,#84fab0,#8fd3f4)'],
	['forest', 'linear-gradient(135deg,#134e5e,#71b280)'],
	['aurora', 'linear-gradient(135deg,#43cea2,#185a9d)'],
	['dusk', 'linear-gradient(135deg,#2c3e50,#fd746c)'],
	['night', 'linear-gradient(135deg,#0f2027,#203a43,#2c5364)'],
	['grape', 'linear-gradient(135deg,#667eea,#764ba2)'],
	['candy', 'linear-gradient(135deg,#ff6a88,#ff99ac,#fcb69f)'],
	['sand', 'linear-gradient(120deg,#e6dada,#c9b8a4)'],
	['steel', 'linear-gradient(135deg,#bdc3c7,#2c3e50)']
]);

const PRESET_PREFIX = 'preset:';

/** Where the cover's picture stands when nothing is stored: the middle (offidia's `coverPosOf`). */
export const COVER_POS_DEFAULT = 50;

/** `value` as a cover, or undefined: `preset:<one of offidia's names>`, `asset:<64 hex>`, or an `https://` address
 * `mediaUrl` lets through; anything else, a value of another type included, reads as none. */
export function coverOf(value: unknown): string | undefined {
	if (typeof value !== 'string') return undefined;
	if (value.startsWith(PRESET_PREFIX)) return PRESETS.has(value.slice(PRESET_PREFIX.length)) ? value : undefined;
	if (assetIdOf(value) !== undefined) return value;
	const https = /^https:\/\//i.test(value);
	if (!https) return undefined;
	return mediaUrl(value) === undefined ? undefined : value;
}

/** The cover `preset:<name>` names. */
export function presetCover(name: CoverPreset): string {
	return PRESET_PREFIX + name;
}

/** The background of a preset cover; undefined for a picture or no cover. */
export function coverBackground(cover: string | undefined): string | undefined {
	if (cover === undefined || !cover.startsWith(PRESET_PREFIX)) return undefined;
	return PRESETS.get(cover.slice(PRESET_PREFIX.length));
}

/** The background preset `name` draws. */
export function presetBackground(name: CoverPreset): string {
	return PRESETS.get(name) ?? '';
}

/** Whether `cover` is a picture (uploaded or linked), the only kind that has a position. */
export function coverIsPicture(cover: string | undefined): boolean {
	return cover !== undefined && coverOf(cover) === cover && !cover.startsWith(PRESET_PREFIX);
}

/** `value` as a stored position: a finite number, rounded and held to 0..100; anything else reads as the middle. */
export function coverPosOf(value: unknown): number {
	if (typeof value !== 'number' || !Number.isFinite(value)) return COVER_POS_DEFAULT;
	return Math.max(0, Math.min(100, Math.round(value)));
}

/** A gradient drawn at random, what *Add cover* sets (offidia's `randomCover`). */
export function randomCover(random: () => number = Math.random): string {
	const at = Math.min(COVER_GRADIENTS.length - 1, Math.floor(random() * COVER_GRADIENTS.length));
	return presetCover(COVER_GRADIENTS[at] ?? 'sunrise');
}
