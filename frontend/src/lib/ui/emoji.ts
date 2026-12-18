/**
 * The emoji picker's data work, offidia's `emoji.js` minus the DOM: its category table, its
 * `searchEmoji`, and the recent list this browser has picked (`titus:emoji-recent`) — the storage
 * read with the care an outside value needs, written with the care a refusing storage needs.
 */
import { EMOJI_DATA } from './emoji-data';
import type { EmojiCategory } from './emoji-data';

/** The categories in offidia's order (emoji.js:276), with the emoji that stands for each on its jump button. */
export const EMOJI_CATS: ReadonlyArray<readonly [EmojiCategory, string]> = [
	['people', '😀'],
	['nature', '🌿'],
	['food', '🍔'],
	['activity', '⚽'],
	['travel', '✈️'],
	['objects', '💡'],
	['symbols', '🔣'],
	['flags', '🏳️']
];

/** The `localStorage` key of the recent list (offidia's `RECENT_EMOJI_KEY`, under Titus's own name). */
const RECENT_KEY = 'titus:emoji-recent';
/** How many recent emoji the list holds (offidia's `slice(0, 20)`). */
const RECENT_MAX = 20;

/** offidia's `searchEmoji` (emoji.js:286-290): the emoji whose words hold every term of `query`
 * (split on spaces, lower-cased), or that is the first term itself; empty for a blank query. In
 * `EMOJI_DATA`'s order. */
export function searchEmoji(query: string): string[] {
	const terms = query.trim().toLowerCase().split(/\s+/).filter((one) => one !== '');
	if (terms.length === 0) return [];
	return EMOJI_DATA.filter(([emoji, words]) => emoji === terms[0] || terms.every((t) => words.includes(t))).map(
		([emoji]) => emoji
	);
}

/** The emoji picked lately in this browser, newest first, at most twenty; an unreadable or
 * malformed store reads as none, and so does every entry that is not a real string. */
export function recentEmoji(): string[] {
	let raw: string | null = null;
	try {
		raw = localStorage.getItem(RECENT_KEY);
	} catch {
		return [];
	}
	if (raw === null) return [];
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return [];
	}
	if (!Array.isArray(parsed)) return [];
	return parsed.filter((one): one is string => typeof one === 'string' && one !== '').slice(0, RECENT_MAX);
}

/** Put `emoji` first in the recent list — without a second copy of it —, keep twenty, and store the
 * list. A storage that refuses the write is ignored: the picker works without a memory. */
export function rememberEmoji(emoji: string): void {
	const next = [emoji, ...recentEmoji().filter((one) => one !== emoji)].slice(0, RECENT_MAX);
	try {
		localStorage.setItem(RECENT_KEY, JSON.stringify(next));
	} catch {
		// a storage that throws (Safari's private mode) leaves the list unsaved, and the pick stands
	}
}
