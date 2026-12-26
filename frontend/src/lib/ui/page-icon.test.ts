import { describe, expect, it } from 'vitest';
import { COLOR_NAMES } from '#lib/editor/model/schema';
import { iconNames, searchIcons } from './icon-index';
import { EMOJI_DATA } from './emoji-data';
import { drawableIcon, iconText, iconValue, loadIcon, parseIcon } from './page-icon';

describe('page icon values', () => {
	it('parses icon spellings with a known colour', () => {
		// Mutation: accept an upper-case spelling, a colour outside COLOR_NAMES, or an emoji as an icon.
		expect(parseIcon('icon:file-text')).toEqual({ name: 'file-text', color: '' });
		expect(parseIcon('icon:file-text:red')).toEqual({ name: 'file-text', color: 'red' });
		for (const value of ['icon:File-Text', 'icon:file-text:teal', 'icon:', '🙂']) {
			expect(parseIcon(value)).toBeNull();
		}
	});

	it('lets emoji and icon values through and nothing else', () => {
		// Mutation: a check that lets control characters or plain words through (they stand in the head
		// and the sidebar), or one that refuses an emoji the picker offers — a flag, a keycap, a skin tone,
		// a joined sequence.
		for (const [emoji] of EMOJI_DATA) expect(drawableIcon(emoji), emoji).toBe(emoji);
		for (const one of ['🇫🇷', '1️⃣', '👍🏽', '👩‍💻', '🏳️‍🌈', 'icon:rocket:red']) expect(drawableIcon(one)).toBe(one);
		for (const junk of ['\u0001\u0002', 'hello', '12', '#', '🔥 hot', '', null, undefined]) expect(drawableIcon(junk)).toBeNull();
	});

	it('reads as text only where it is an emoji', () => {
		// Mutation: a named icon's spelling (`icon:rocket:red`) written into an exported text.
		expect(iconText('🙂')).toBe('🙂');
		for (const one of ['icon:rocket:red', 'hello', '', null, undefined]) expect(iconText(one)).toBe('');
	});

	it('round trips values within the document limit', () => {
		// Mutation: include an empty colour suffix or write values longer than 64 bytes.
		expect(iconValue('file-text', '')).toBe('icon:file-text');
		expect(parseIcon(iconValue('file-text', 'red'))).toEqual({ name: 'file-text', color: 'red' });
		const name = iconNames().reduce((a, b) => (a.length >= b.length ? a : b));
		const color = COLOR_NAMES.reduce((a, b) => (a.length >= b.length ? a : b));
		expect(new TextEncoder().encode(iconValue(name, color)).length).toBeLessThanOrEqual(64);
	});

	it('searches word prefixes, featured first, with a limit', () => {
		// Mutation: drop the featured order, prefix matching or the result limit.
		expect(searchIcons('', 3)).toEqual(['file-text', 'notebook-pen', 'book-open']);
		expect(searchIcons('file t', 300)).toContain('file-text');
		expect(searchIcons('FILE-T', 2)).toHaveLength(2);
		expect(searchIcons('', 0)).toEqual([]);
		expect(iconNames()).toEqual([...iconNames()].sort());
	});

	it('loads a known icon and not an unknown one', async () => {
		// Mutation: return a component for an unknown icon, or none for a known one.
		expect(await loadIcon('nope-not-an-icon')).toBeNull();
		expect(await loadIcon('file-text')).not.toBeNull();
	});
});
