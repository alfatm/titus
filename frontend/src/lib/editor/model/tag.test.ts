/**
 * A tag's name, key and reading (D-047), made exactly as the server makes them: the same cases as the server's own
 * tests of a name and a key, so a name cleans alike on both sides; then offidia's ranking, colour and token. Each test
 * names in a comment the mutation it catches.
 */
import { describe, expect, it } from 'vitest';

import {
	byCodePoint,
	KEY_PREFIX,
	TAG_COLORS,
	TAG_MAX_CHARS,
	TAGS_PER_PAGE,
	tagClean,
	tagColor,
	tagKey,
	tagRank,
	tagsOf,
	tagToken,
	tagWithin,
	wornTags
} from './tag';

describe('a name and a key, as the server makes them', () => {
	it('cleans a name as offidia cleans it', () => {
		// Mutation caught: a control character kept; runs of blanks not folded; the `#`s left on, or only one taken; the
		// blanks after them kept; the levels not trimmed or empty ones kept; the cut counted in UTF-16 units, or made
		// after the levels are joined; the byte-order mark read as a letter.
		expect(tagClean('  Projects   Titus ')).toBe('Projects Titus');
		expect(tagClean('a\u0000b\nc\u0085d')).toBe('a b c d');
		expect(tagClean('##  done')).toBe('done');
		expect(tagClean('c#')).toBe('c#');
		expect(tagClean(' Projects / Titus //x/ ')).toBe('Projects/Titus/x');
		expect(tagClean('/ / ')).toBe('');
		expect(tagClean('#')).toBe('');
		expect(tagClean('﻿tag﻿')).toBe('tag');
		expect([...tagClean('я'.repeat(TAG_MAX_CHARS + 5))].length).toBe(TAG_MAX_CHARS);
		expect([...tagClean('😀'.repeat(TAG_MAX_CHARS + 5))].length).toBe(TAG_MAX_CHARS);
		expect(tagClean(`${'a'.repeat(TAG_MAX_CHARS - 2)}/ b`)).toBe('a'.repeat(TAG_MAX_CHARS - 2));
	});

	it('leaves a clean name as it is', () => {
		// Mutation caught: one run of `#`s taken and a second left behind a blank or a slash, which the next cleaning
		// takes (a name stored under one key and read under another).
		for (const name of ['# #a', '#/#a', '/ # / a # / #b', '#﻿#a']) {
			const once = tagClean(name);
			expect(once.startsWith('#')).toBe(false);
			expect(tagClean(once)).toBe(once);
		}
	});

	it('keys a name as its clean form in lower case, by the full mapping', () => {
		// Mutation caught: the key not cleaned (`#Tag` and `tag` two tags); ASCII-only lowering; a one-to-one mapping
		// (`İ` lowers to two characters).
		expect(tagKey(' #Projects/ Titus')).toBe('projects/titus');
		expect(tagKey('ПРОЕКТ')).toBe('проект');
		expect(tagKey('İ')).toBe('i̇');
		expect(tagKey('  ')).toBe('');
	});

	it('orders by code point, as the server does', () => {
		// Mutation caught: the default UTF-16 order, which puts an astral character before U+FF01.
		expect(byCodePoint('！', '😀')).toBeLessThan(0);
		expect(byCodePoint('a', 'ab')).toBeLessThan(0);
		expect(byCodePoint('b', 'b')).toBe(0);
	});
});

describe("a page's tags read from its map", () => {
	it('reads the key from the value, skips what is no tag, keeps the first stored of one key, and orders by key', () => {
		// Mutation caught: the entry's own key trusted over its value; a number or an empty name read as a tag; the last
		// of two entries of one key kept, or both; entries without the prefix read; the tags in stored order.
		const tags = tagsOf([
			['tag:zeta', 'Zeta'],
			['tag:wrong', 'Alpha'],
			['tag:alpha', 'ALPHA'],
			['tag:n', 7],
			['tag:blank', ' # '],
			['icon', 'Beta'],
			['tag:beta', ' #Beta / x ']
		]);
		expect(tags).toEqual([
			{ key: 'alpha', name: 'ALPHA' },
			{ key: 'beta/x', name: 'Beta/x' },
			{ key: 'zeta', name: 'Zeta' }
		]);
	});

	it('reads at most fifty, the first by key', () => {
		// Mutation caught: the limit missing, or the first fifty taken in stored order rather than by key.
		const entries: Array<[string, unknown]> = [];
		for (let i = TAGS_PER_PAGE + 4; i >= 0; i -= 1) {
			const name = `t${String(i).padStart(2, '0')}`;
			entries.push([KEY_PREFIX + name, name]);
		}
		const tags = tagsOf(entries);
		expect(tags.length).toBe(TAGS_PER_PAGE);
		expect(tags[0]?.name).toBe('t00');
		expect(tags.at(-1)?.name).toBe(`t${TAGS_PER_PAGE - 1}`);
	});
});

describe("offidia's ranking, colour and token", () => {
	it('stands a tag within its parent, never within a mere prefix', () => {
		// Mutation caught: a plain `startsWith` (`ab` within `a`); case counted.
		expect(tagWithin('A/b', 'a')).toBe(true);
		expect(tagWithin('a', 'A')).toBe(true);
		expect(tagWithin('ab', 'a')).toBe(false);
		expect(tagWithin('a', '')).toBe(false);
	});

	it('colours a tag by its key, the same whatever its case', () => {
		// Mutation caught: the colour drawn from the name as typed (`Work` and `work` two colours), or at random.
		expect(tagColor('Work')).toBe(tagColor('#work'));
		expect(TAG_COLORS).toContain(tagColor('anything'));
		// offidia's hash: `n = n * 31 + code` over the key, unsigned, modulo the eight colours.
		expect(tagColor('a')).toBe(TAG_COLORS[97 % 8]);
	});

	it('writes a token, quoted when the name holds a blank or a quote', () => {
		// Mutation caught: a name with a blank written bare (its second word read as a word of the query); the quotes
		// kept inside.
		expect(tagToken('work')).toBe('#work');
		expect(tagToken('two words')).toBe('#"two words"');
		expect(tagToken('say "hi"')).toBe('#"say hi"');
	});

	it('ranks equal, then a start, then a level or a word start, then inside; then shallow, worn, by name', () => {
		// Mutation caught: the score order swapped; a tag holding the query nowhere kept; the depth, the count or the
		// name dropped from the ties.
		const list = wornTags([
			{ name: 'Plan', count: 1 },
			{ name: 'Planning', count: 3 },
			{ name: 'Work/plan', count: 9 },
			{ name: 'Big plan', count: 2 },
			{ name: 'Explanation', count: 5 },
			{ name: 'Other', count: 7 },
			{ name: 'Planet', count: 3 },
			{ name: 'Plan/sub', count: 8 }
		]);
		expect(tagRank(list, 'plan').map((one) => one.name)).toEqual([
			'Plan',
			'Planet',
			'Planning',
			'Plan/sub',
			'Big plan',
			'Work/plan',
			'Explanation'
		]);
		expect(tagRank(list, '').map((one) => one.name)).toEqual([
			'Other',
			'Explanation',
			'Planet',
			'Planning',
			'Big plan',
			'Plan',
			'Work/plan',
			'Plan/sub'
		]);
	});
});
