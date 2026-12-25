import { describe, expect, it } from 'vitest';

import { ownMarkup } from './own-markup';

/** What the tab that typed the characters marked `x` in `mask` puts back of `html`. */
function kept(html: string, mask: string): string {
	expect(mask).toHaveLength(html.length);
	const keep = ownMarkup(html, Array.from(mask, (c) => c === 'x'));
	return Array.from(html).filter((_c, i) => keep[i]).join('');
}

describe('ownMarkup', () => {
	// Mutation: keep a tag whose pair, or whose own characters, are partly another's.
	it('keeps a pair of tags only when all of both is ours', () => {
		expect(kept('<b>hi</b>', 'xxxxxxxxx')).toBe('<b>hi</b>');
		expect(kept('<i>hi</i>', 'x.......x')).toBe('');
		expect(kept('<i>hi</i>', '.xxxxxxx.')).toBe('hi');
		expect(kept('<b>hi</b>', 'xxxxx....')).toBe('hi');
		expect(kept('<b>hi</b>!', '...xxxxxxx')).toBe('hi!');
	});

	// Mutation: keep a pair with nothing of ours inside it, or drop our pair because another typed inside it.
	it("keeps our formatting around another's words without them, and none around nothing", () => {
		expect(kept('<b>hiXX</b>', 'xxxxx..xxxx')).toBe('<b>hi</b>');
		expect(kept('<b>XX</b>', 'xxx..xxxx')).toBe('');
		expect(kept('<b><i>a</i></b>', 'xxx...x....xxxx')).toBe('<b>a</b>');
	});

	// Mutation: treat an entity as loose characters, or give it to whoever typed its end.
	it('gives an entity whole to the one who typed its first character', () => {
		expect(kept('a&lt;b', 'xx..xx')).toBe('a&lt;b');
		expect(kept('a&lt;b', '..xx..')).toBe('');
		expect(kept('&#160;', 'xxxxxx')).toBe('&#160;');
	});

	// Mutation: end a tag at the first `>`, inside an attribute's value.
	it("reads a tag's attributes whole and keeps a line break", () => {
		const link = '<a href="x>y">k</a>';
		expect(kept(link, 'x'.repeat(link.length))).toBe(link);
		expect(kept('a<br>b', 'xxxxxx')).toBe('a<br>b');
		expect(kept('a<br>b', 'xx.xxx')).toBe('ab');
	});

	// Mutation: let through a `<`, `>` or `&` that belongs to no tag or entity, or a tag left open.
	it('drops what is no whole markup', () => {
		expect(kept('a<b>c', 'xxxxx')).toBe('ac');
		expect(kept('a</b>c', 'xxxxxx')).toBe('ac');
		expect(kept('a < b > c & d', 'x'.repeat(13))).toBe('a  b  c  d');
	});
});
