/**
 * `iconSvg` — a named icon as a standalone SVG string — and the two places it lands: the mention chip
 * of an icon page, which grows the drawn icon inline while the document itself keeps no copy of it
 * (D-021), and the tab icon of an icon value. `pageFavicon` is tested here, not in `favicon.test.ts`:
 * drawing answers needs a DOM to mount the component into, and the plain `favicon.test.ts` runs under
 * node without one.
 */

import { describe, expect, it } from 'vitest';

import { decorateMentions } from '#lib/editor/mention-chip';
import { sanitizeInline } from '#lib/editor/model/sanitize';
import type { MentionPage } from '#lib/editor/page-ops';

import { pageFavicon } from './favicon';
import { iconSvg } from './page-icon';

describe('iconSvg', () => {
	it('draws a named icon as a standalone SVG', async () => {
		// Mutations caught: the markup written from strings instead of the mounted component (no
		// `xmlns`, no real paths); the stroke dropped (the chip's mask and the tab icon both take
		// their shape from a stroke that must stand in the string).
		const svg = await iconSvg('file-text', '#000');
		expect(svg).not.toBeNull();
		expect(svg).toContain('<svg');
		expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"');
		expect(svg).toContain('stroke="#000"');
		// Svelte's `<!---->` anchors in the markup: an SVG image is parsed as XML, where they are
		// illegal comments — a string holding one never draws in the mask or the tab.
		expect(svg).not.toContain('<!--');
	});

	it('answers null for a name the set does not hold', async () => {
		// Mutations caught: answering another icon or the empty string for a name the set lacks —
		// a wrong drawn copy would reach the chip and the tab.
		expect(await iconSvg('no-such-icon-at-all', '#000')).toBeNull();
	});

	it('answers from the cache on the second call', async () => {
		// Mutations caught: the cache dropped (every call hands out a fresh promise and mounts
		// again); the cache keyed without the stroke (a second stroke never re-mounts).
		expect(iconSvg('file-text', '#000')).toBe(iconSvg('file-text', '#000'));
		expect(iconSvg('file-text', '#000')).not.toBe(iconSvg('file-text', '#0f0'));
	});
});

describe('the mention chip of an icon page', () => {
	it('grows the drawn icon inline, and the document holds no copy of it', async () => {
		// Mutations caught: the drawing never arriving (the chip would keep the plain `data-icon=""`
		// mark forever); the colour lost. For the stored check: `sanitizeInline` is what the model
		// runs on every store (`model/page.ts`), and it must strip the `style` the decoration adds as
		// surely as it strips `data-icon` — the document holds no drawn copy (D-021).
		const pages: MentionPage[] = [{ id: 'p1', title: 'Plan', icon: 'icon:file-text:red', path: '' }];
		const box = document.createElement('div');
		box.innerHTML = '<a href="#p/p1" data-page="p1">Old name</a>';
		decorateMentions(box, pages, true);
		const chip = box.querySelector('a[data-page]') as HTMLElement;
		expect(chip.textContent).toBe('Plan'); // the current title, as ever
		expect(chip.getAttribute('data-icon')).toBe(''); // an icon value leaves the text mark empty
		await expect
			.poll(() => chip.style.getPropertyValue('--mention-icon'))
			.toMatch(/^url\("data:image\/svg\+xml,/);
		expect(chip.style.getPropertyValue('--mention-icon-color')).toBe('var(--t-red)');
		expect(sanitizeInline(box.innerHTML)).toBe('<a href="#p/p1" data-page="p1">Plan</a>');
	});
});

describe('the tab icon of an icon page', () => {
	it('draws the named icon in its colour hex', async () => {
		// Mutations caught: the dark hex taken where the light one stands (the tab shows the colour
		// offidia reads for the other theme); the colour ignored (every icon drawn in the default);
		// the URL left un-encoded (a raw `<` cuts the `href` short).
		const url = await pageFavicon('icon:file-text:red');
		expect(url.startsWith('data:image/svg+xml,')).toBe(true);
		const svg = decodeURIComponent(url.slice('data:image/svg+xml,'.length));
		expect(svg).toContain('<svg');
		expect(svg).toContain('stroke="#d44c47"'); // ICON_HEX.red, light
	});

	it('leaves an emoji to the text drawing and an unknown name to the default', async () => {
		// Mutations caught: an icon value routed to the emoji text (the tab would show the words
		// `icon:…`); an unknown name's empty answer turned into a broken URL.
		expect(decodeURIComponent((await pageFavicon('🔥')).slice('data:image/svg+xml,'.length))).toContain(
			'<text y=".9em" font-size="90">🔥</text>'
		);
		expect(await pageFavicon('icon:no-such-icon-at-all')).toBe('');
	});
});
