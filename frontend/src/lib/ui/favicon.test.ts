/**
 * `emojiFavicon`: the page's emoji drawn as the tab's icon, an SVG data URL. The assertions read the
 * URL through `decodeURIComponent`, where the escape and the encoding show apart.
 */

import { describe, expect, it } from 'vitest';

import { emojiFavicon } from './favicon';

const PREFIX = 'data:image/svg+xml,';

describe('the emoji tab icon', () => {
	it('draws the emoji as SVG text, escaped', () => {
		// Mutations: the XML escape dropped — an icon holding `<` or `&` breaks the SVG and the tab
		// shows the default icon; the URL encoding dropped — a raw `#` or `%` in the data URL cuts it
		// short where the browser reads a fragment or a broken escape.
		const url = emojiFavicon('🔥');
		expect(url.startsWith(PREFIX)).toBe(true);
		// Encoded, the URL holds none of the SVG's own `<`, `"` or spaces.
		expect(url.slice(PREFIX.length)).not.toMatch(/[<" ]/);
		expect(decodeURIComponent(url.slice(PREFIX.length))).toContain('<text y=".9em" font-size="90">🔥</text>');
		const hostile = decodeURIComponent(emojiFavicon('<&>').slice(PREFIX.length));
		expect(hostile).toContain('&lt;&amp;&gt;');
		expect(hostile).not.toContain('<&>');
	});

	it('leaves icon values to `pageFavicon`', () => {
		// Mutation caught: an icon value drawn as the emoji text — the tab would show the words
		// `icon:…` as its picture where the answer is `''`, the default tab icon staying. The named
		// icon's own drawing needs a DOM to mount into, so it stands in `icon-svg.browser.test.ts`.
		expect(emojiFavicon('icon:file-text')).toBe('');
		expect(emojiFavicon('icon:file-text:red')).toBe('');
	});
});
