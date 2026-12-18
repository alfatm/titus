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

/** offidia's `EMOJI_SHORT` (edit-autoreplace-emoji.js:51-56): the short names people type between
 * colons, as `name:emoji` pairs, ported whole except the pairs whose emoji `EMOJI_DATA` does not
 * hold. */
const EMOJI_SHORT: string =
	'smile:😄 smiley:😃 grinning:😀 grin:😁 laughing:😆 sweat_smile:😅 rofl:🤣 joy:😂 upside_down:🙃 wink:😉 blush:😊 innocent:😇 heart_eyes:😍 star_struck:🤩 ' +
	'kissing_heart:😘 yum:😋 stuck_out_tongue:😛 thinking:🤔 neutral_face:😐 smirk:😏 unamused:😒 roll_eyes:🙄 relieved:😌 sleeping:😴 sunglasses:😎 nerd:🤓 confused:😕 worried:😟 ' +
	'cry:😢 sob:😭 scream:😱 angry:😠 rage:😡 skull:💀 poop:💩 clown:🤡 ghost:👻 alien:👽 robot:🤖 wave:👋 ok_hand:👌 v:✌️ +1:👍 thumbsup:👍 -1:👎 thumbsdown:👎 clap:👏 pray:🙏 muscle:💪 ' +
	'eyes:👀 heart:❤️ 하트:❤️ broken_heart:💔 fire:🔥 sparkles:✨ star:⭐ zap:⚡ boom:💥 tada:🎉 100:💯 rocket:🚀 bulb:💡 memo:📝 book:📖 pushpin:📌 paperclip:📎 link:🔗 lock:🔒 key:🔑 bell:🔔 ' +
	'calendar:📅 hourglass:⌛ mag:🔍 bug:🐛 warning:⚠️ x:❌ white_check_mark:✅ check:✅ question:❓ exclamation:❗ sunny:☀️ moon:🌙 cloud:☁️ rainbow:🌈 umbrella:☔ snowflake:❄️ ' +
	'coffee:☕ beer:🍺 pizza:🍕 cake:🎂 apple:🍎 dog:🐶 cat:🐱 gift:🎁 trophy:🏆 moneybag:💰 point_right:👉 point_left:👈 point_up:👆 point_down:👇 kr:🇰🇷 us:🇺🇸 jp:🇯🇵';

/** The short name → emoji map (offidia's `emojiShort`), built once on first use. */
let shortMap: Map<string, string> | null = null;

/** The short names as a `name → emoji` map (offidia's `emojiShortNames`, minus its mutation of
 * `EMOJI_DATA`'s words — ours is read-only, and nothing is lost: `emojiByName` consults this map
 * first). Each pair's emoji is matched to `EMOJI_DATA` with the variation selector U+FE0F removed on
 * both sides (offidia's `bare`); a pair whose emoji `EMOJI_DATA` does not hold is skipped, and the
 * answer is the emoji as `EMOJI_DATA` writes it. */
function shortNames(): Map<string, string> {
	if (shortMap !== null) return shortMap;
	const bare = (s: string): string => s.replace(/\uFE0F/g, '');
	const byEmoji = new Map(EMOJI_DATA.map(([emoji]) => [bare(emoji), emoji]));
	const map = new Map<string, string>();
	for (const pair of EMOJI_SHORT.split(' ')) {
		const i = pair.lastIndexOf(':');
		const emoji = byEmoji.get(bare(pair.slice(i + 1)));
		if (emoji !== undefined) map.set(pair.slice(0, i), emoji);
	}
	shortMap = map;
	return map;
}

/** The emoji `:name:` stands for, or null (offidia's `emojiByName`): a short name first (`+1`,
 * `heart_eyes`); else, for a name of at least two characters, the emoji one of whose words is the name
 * (underscores read as spaces), one whose words start with it winning over one that merely holds it; a
 * two-character name never finds a flag (`us`, `kr` are short names of their own). Case is ignored. */
export function emojiByName(name: string): string | null {
	const word = name.trim().toLowerCase();
	if (word === '') return null;
	const short = shortNames().get(word);
	if (short !== undefined) return short;
	if (word.length < 2) return null;
	const key = ` ${word.replace(/_/g, ' ')} `;
	// The entries whose padded words hold the key, flags left out for a two-character name; the first
	// whose words start with the key, else the first of the pool (offidia's, :79-81).
	const pool = EMOJI_DATA.filter(
		([, words, cat]) => (word.length > 2 || cat !== 'flags') && ` ${words} `.includes(key)
	);
	const hit = pool.find(([, words]) => ` ${words} `.startsWith(key)) ?? pool[0];
	return hit?.[0] ?? null;
}

/** offidia's `emojiSuggest` (edit-autoreplace-emoji.js:84-93) without its short-name boost — offidia
 * folds the short names into the emoji's own words and lets one win a nearer rank; ours are not in the
 * words: up to `limit` emoji for `query` (underscores read as spaces), `searchEmoji`'s hits ranked — a
 * word equal to the query first, then a word starting with it, then the rest, ties in `EMOJI_DATA`'s
 * order — each with the name `:name:` would type it by (a word of its own that `emojiByName` answers it
 * for, one starting with the query first), or '' when it has none. */
export function emojiSuggest(query: string, limit = 8): Array<{ emoji: string; name: string }> {
	const q = query.trim().toLowerCase().replace(/_/g, ' ');
	if (q === '') return [];
	const qs = q.replace(/ /g, '_');
	const wordsOf = (emoji: string): string => EMOJI_DATA.find(([one]) => one === emoji)?.[1] ?? '';
	const rank = (words: string): number => {
		let best = 1;
		for (const word of words.split(' ')) {
			const one = word === q || word === qs ? 4 : word.startsWith(q) || word.startsWith(qs) ? 2 : 1;
			if (one > best) best = one;
		}
		return best;
	};
	const nameOf = (emoji: string): string => {
		const own = wordsOf(emoji).split(' ').filter((word) => emojiByName(word) === emoji);
		return own.find((word) => word.startsWith(qs)) ?? own.find((word) => /^[\w+-]+$/.test(word)) ?? own[0] ?? '';
	};
	return searchEmoji(q)
		.map((emoji, i) => ({ emoji, i, rank: rank(wordsOf(emoji)), name: nameOf(emoji) }))
		.sort((a, b) => b.rank - a.rank || a.i - b.i)
		.slice(0, limit)
		.map(({ emoji, name }) => ({ emoji, name }));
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
