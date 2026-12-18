/**
 * The three safe forms a media block's `src` may hold, and nothing else. The mutations these catch: the
 * asset id not checked (a `src` naming no file, or another page's), and any `data:` admitted (a
 * `javascript:` or an HTML document reaching an attribute).
 */

import { describe, expect, it } from 'vitest';

import { ASSET_PREFIX, assetIdOf, assetSrc, isRemote, mediaUrl } from './src';

const HEX64 = '0123456789abcdef'.repeat(4);

describe('mediaUrl', () => {
	it('answers the asset route, the address or the picture, and nothing else', () => {
		// the mutation: the asset id not checked (63 hex or an upper-case one would answer a route),
		// and any `data:` admitted (`javascript:alert(1)` and `data:text/html,<b>` would show)
		expect(mediaUrl(assetSrc(HEX64))).toBe(`/v1/assets/${HEX64}`);
		expect(mediaUrl(ASSET_PREFIX + HEX64.slice(1))).toBeUndefined(); // 63 hex
		expect(mediaUrl(ASSET_PREFIX + HEX64.toUpperCase())).toBeUndefined();
		expect(mediaUrl('https://x.test/a.png')).toBe('https://x.test/a.png');
		expect(mediaUrl('http://x.test/a.png')).toBe('http://x.test/a.png');
		expect(mediaUrl('javascript:alert(1)')).toBeUndefined();
		expect(mediaUrl('/etc/passwd')).toBeUndefined();
		expect(mediaUrl('data:text/html,<b>')).toBeUndefined();
		expect(mediaUrl('https://a b.test/')).toBeUndefined();
		expect(mediaUrl('data:image/png;base64,AA')).toBe('data:image/png;base64,AA');
	});

	it('names the asset id and tells a remote address from the rest', () => {
		// the mutation: `isRemote` matching `https` only — an `http:` address would read as neither
		// remote nor safe, and `assetIdOf` loose enough to name an id from anything after `asset:`
		expect(assetIdOf(assetSrc(HEX64))).toBe(HEX64);
		expect(assetIdOf(ASSET_PREFIX + HEX64.toUpperCase())).toBeUndefined();
		expect(assetIdOf('asset:')).toBeUndefined();
		expect(assetIdOf(undefined)).toBeUndefined();
		expect(isRemote('http://x.test')).toBe(true);
		expect(isRemote('https://x.test')).toBe(true);
		expect(isRemote(assetSrc(HEX64))).toBe(false);
		expect(isRemote('data:image/png;base64,AA')).toBe(false);
	});
});
