import { describe, expect, it } from 'vitest';
import { COLOR_NAMES } from '#lib/editor/model/schema';
import { iconNames, iconValue, loadIcon, parseIcon, searchIcons } from './page-icon';

describe('page icon values', () => {
	it('parses only known icons and colours', () => {
		// Mutation: accept an unknown name, invalid colour or upper-case spelling.
		expect(parseIcon('icon:file-text')).toEqual({ name: 'file-text', color: '' });
		expect(parseIcon('icon:file-text:red')).toEqual({ name: 'file-text', color: 'red' });
		for (const value of ['icon:File-Text', 'icon:nope-not-an-icon', 'icon:file-text:teal', '🙂']) {
			expect(parseIcon(value)).toBeNull();
		}
	});

	it('round trips values within the document limit', () => {
		// Mutation: include an empty colour suffix or write values longer than 64 bytes.
		expect(iconValue('file-text', '')).toBe('icon:file-text');
		expect(parseIcon(iconValue('file-text', 'red'))).toEqual({ name: 'file-text', color: 'red' });
		const name = iconNames().reduce((a, b) => a.length >= b.length ? a : b);
		const color = COLOR_NAMES.reduce((a, b) => a.length >= b.length ? a : b);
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

	it('does not load unknown names', async () => {
		// Mutation: return a component for an unknown icon.
		expect(await loadIcon('nope-not-an-icon')).toBeNull();
	});
});
