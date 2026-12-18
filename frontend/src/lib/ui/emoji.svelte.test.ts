/**
 * The jsdom project (see `vitest.config.ts`): offidia's `searchEmoji` over the ported data — every
 * term must be in the emoji's words, the emoji itself is a query, a blank one answers none — and the
 * recent list in `localStorage` (`titus:emoji-recent`): newest first, no second copy, twenty at
 * most, an unreadable or malformed store reading as none. Each test names in a comment the mutation
 * it catches.
 */
import { beforeEach, describe, expect, it } from 'vitest';

import { emojiByName, emojiSuggest, recentEmoji, rememberEmoji, searchEmoji } from './emoji';
import { EMOJI_DATA } from './emoji-data';

/** The key the recent list lives under. */
const KEY = 'titus:emoji-recent';

describe('searchEmoji', () => {
	it('rocket holds 🚀; every hit of “red heart” holds both words, and ❤️ is among them', () => {
		// Mutation caught: the `every` over the terms weakened to `some` (a heart-only emoji would
		// ride in on “red heart” alone); the query not lower-cased (a capital word answering nothing).
		expect(searchEmoji('rocket')).toContain('🚀');
		const hearts = searchEmoji('red heart');
		expect(hearts).toContain('❤️');
		for (const emoji of hearts) {
			const words = EMOJI_DATA.find((one) => one[0] === emoji)?.[1] ?? '';
			expect(words).toContain('red');
			expect(words).toContain('heart');
		}
	});

	it('the emoji itself is the first term and answers as a hit; a blank query answers none', () => {
		// Mutation caught: the `e[0] === terms[0]` arm dropped (a pasted 🚀 finds nothing); the empty
		// terms array falling through to `every` (which loves nothing: every emoji would answer).
		expect(searchEmoji('🚀')).toEqual(['🚀']);
		expect(searchEmoji('')).toEqual([]);
		expect(searchEmoji('   ')).toEqual([]);
	});

	it('hits keep EMOJI_DATA’s order whatever the query’s case', () => {
		// Mutation caught: the results reordered or re-filtered by category; `toLowerCase` dropped.
		const rank = new Map(EMOJI_DATA.map((one, i) => [one[0], i]));
		const hits = searchEmoji('ROCKET');
		expect(hits).toContain('🚀');
		const ranks = hits.map((emoji) => rank.get(emoji) ?? -1);
		expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
	});
});

describe('emojiByName', () => {
	it('answers short names, then words, and refuses the rest', () => {
		// Mutation caught: the short map skipped (`+1` and `us` answer nothing — neither is a word its
		// emoji holds); the case kept (`FIRE` finds nothing); underscores not read as spaces
		// (`red_heart` finds nothing — ❤️'s words are two words, never the joined one).
		expect(emojiByName('fire')).toBe('🔥');
		expect(emojiByName('FIRE')).toBe('🔥');
		expect(emojiByName('+1')).toBe('👍'); // offidia's short name, not a word of 👍's
		expect(emojiByName('heart_eyes')).toBe('😍');
		expect(emojiByName('us')).toBe('🇺🇸'); // a short name of its own — words never reach the flags here
		expect(emojiByName('red_heart')).toBe('❤️'); // the word path: underscores read as spaces
		expect(emojiByName('xx')).toBeNull();
		expect(emojiByName('')).toBeNull();
		expect(emojiByName('zzzzz')).toBeNull();
	});
});

describe('emojiSuggest', () => {
	it('emojiSuggest ranks an exact word first and names each hit', () => {
		// Mutation caught: the rank dropped (data order wins — 🎆's `fireworks` would ride in before 🚒's
		// and 🧯's word `fire`); the limit ignored (`he` answers fifty-odd); the name filter dropped (🚒
		// would call itself `:fire:`, and typing that gets 🔥).
		expect(emojiSuggest('fire')).toEqual([
			{ emoji: '🔥', name: 'fire' },
			{ emoji: '🚒', name: 'engine' },
			{ emoji: '🧯', name: 'extinguisher' },
			{ emoji: '🎆', name: 'fireworks' },
			{ emoji: '🧨', name: 'firecracker' }
		]);
		expect(emojiSuggest('he')).toHaveLength(8);
		expect(emojiSuggest('')).toEqual([]);
	});
});

describe('the recent emoji store', () => {
	beforeEach(() => {
		localStorage.clear();
	});

	it('rememberEmoji puts the newest first and keeps no second copy', () => {
		// Mutation caught: the fresh emoji pushed to the tail (oldest first); the dedup filter dropped
		// (the same emoji standing twice).
		rememberEmoji('🍎');
		rememberEmoji('🚀');
		rememberEmoji('🍎');
		expect(recentEmoji()).toEqual(['🍎', '🚀']);
	});

	it('rememberEmoji keeps twenty at most, the oldest leaving first', () => {
		// Mutation caught: the `slice(0, 20)` cap dropped (21 stand); the slice keeping the oldest
		// (`slice(-20)` of a newest-first list leaves the stale ones).
		for (let i = 0; i < 25; i += 1) rememberEmoji(`e${i}`);
		const list = recentEmoji();
		expect(list).toHaveLength(20);
		expect(list[0]).toBe('e24');
		expect(list[19]).toBe('e5');
	});

	it('an unreadable or malformed store reads as none; non-strings and blanks are dropped', () => {
		// Mutation caught: the try/catch dropped from the parse (the throw escapes `recentEmoji`); the
		// array members kept unchecked (`[1,2]` answering numbers); the empty string kept as an emoji.
		localStorage.setItem(KEY, '{');
		expect(recentEmoji()).toEqual([]);
		localStorage.setItem(KEY, '[1,2]');
		expect(recentEmoji()).toEqual([]);
		localStorage.setItem(KEY, '{"a":1}');
		expect(recentEmoji()).toEqual([]);
		localStorage.setItem(KEY, '["🚀", 3, "", "🍎"]');
		expect(recentEmoji()).toEqual(['🚀', '🍎']);
	});
});
