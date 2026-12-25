/**
 * What an embed frames (D-043): a known service's address rewritten to its own embed address, RuTube, VK Video and
 * Yandex Maps among them; pasted `<iframe>` code read for its `src` alone; and the plan the block draws — the frame's
 * rights by kind, and the link card for an address of this install, an `http` one on an `https` page, an address no
 * frame shows and an offline browser. Each test names in a comment the mutation it catches.
 */

import { describe, expect, it } from 'vitest';

import { EMBED_ALLOW, EMBED_REFERRER, SERVICE_SANDBOX, SITE_SANDBOX, embedInfo, embedPlan, iframeSrcOf, ownAddress, parseStart, webAddress } from './embed-url';

const HERE = 'https://wiki.example.org/p/abc';

describe('embedInfo', () => {
	it("rewrites offidia's services to their embed addresses", () => {
		// the mutation: a service's page framed as it stands (most refuse a frame), or a start time or list dropped
		expect(embedInfo('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1m30s')?.src).toBe(
			'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=90'
		);
		expect(embedInfo('https://youtu.be/dQw4w9WgXcQ')?.src).toBe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ');
		expect(embedInfo('https://vimeo.com/76979871')?.src).toBe('https://player.vimeo.com/video/76979871');
		expect(embedInfo('https://www.figma.com/file/abc/Name')?.src).toBe(
			'https://www.figma.com/embed?embed_host=titus&url=' + encodeURIComponent('https://www.figma.com/file/abc/Name')
		);
		expect(embedInfo('https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC')).toMatchObject({ height: 152 });
		expect(embedInfo('https://docs.google.com/document/d/1AbC/edit')?.src).toBe('https://docs.google.com/document/d/1AbC/preview');
		expect(embedInfo('https://www.google.com/maps/place/Berlin/@52.5,13.4,11z')?.src).toBe(
			'https://www.google.com/maps?q=Berlin&ll=52.5%2C13.4&z=11&output=embed'
		);
	});

	it('RuTube, VK Video and Yandex Maps go to their documented embed addresses', () => {
		// the mutation: one of the three framed as its watch page, a private video's key or a VK hash dropped, or a
		// Yandex map's place lost on the way to the widget
		const ru = 'a'.repeat(32);
		expect(embedInfo(`https://rutube.ru/video/${ru}/`)?.src).toBe(`https://rutube.ru/play/embed/${ru}`);
		expect(embedInfo(`https://rutube.ru/video/private/${ru}/?p=Key_1`)?.src).toBe(`https://rutube.ru/play/embed/${ru}?p=Key_1`);
		expect(embedInfo('https://vk.com/video-22822305_456242245')?.src).toBe(
			'https://vkvideo.ru/video_ext.php?oid=-22822305&id=456242245'
		);
		expect(embedInfo('https://vkvideo.ru/video_ext.php?oid=1&id=2&hash=abc123')?.src).toBe(
			'https://vkvideo.ru/video_ext.php?oid=1&id=2&hash=abc123'
		);
		expect(embedInfo('https://vk.com/videos1?z=video-1_2%2Fpl_1')?.src).toBe('https://vkvideo.ru/video_ext.php?oid=-1&id=2');
		expect(embedInfo('https://yandex.ru/maps/213/moscow/?ll=37.62%2C55.75&z=10')?.src).toBe(
			'https://yandex.ru/map-widget/v1/?ll=37.62%2C55.75&z=10'
		);
		expect(embedInfo('https://yandex.ru/maps/org/kafe/1234567890/')?.src).toBe('https://yandex.ru/map-widget/v1/?oid=1234567890&ol=biz');
		expect(embedInfo('https://yandex.ru/maps/-/CDabcXYZ')).toMatchObject({ kind: 'link', note: 'ymaps-short' });
		expect(embedInfo('https://yandex.ru/maps/')).toMatchObject({ kind: 'link', note: 'ymaps-place' });
	});

	it("a Google Maps embed address is kept as it stands only on a map's path, never on the redirector's", () => {
		// the mutation: `output=embed` kept on any path (`maps.google.com/url?q=…` would redirect a frame holding the
		// service's own origin to anywhere, this install included), or a real embed address rewritten to another map; the typed host kept
		const embed = 'https://www.google.com/maps/embed?pb=!1m18';
		expect(embedInfo(embed)?.src).toBe(embed);
		expect(embedInfo('https://maps.google.com/maps?q=Berlin&output=embed')?.src).toBe('https://www.google.com/maps?q=Berlin&output=embed');
		// a host that only reads like Google's keeps none of itself in the frame
		expect(embedInfo('https://google.at.ua/maps/embed?pb=!1m18')?.src).toBe(embed);
		expect(embedInfo('https://maps.google.de/?q=Berlin&output=embed')?.src).toBe('https://www.google.com/maps?q=Berlin&output=embed');
		expect(embedInfo('https://maps.google.com/url?q=https://wiki.example.org/&output=embed')?.src).toBe(
			'https://www.google.com/maps?q=https%3A%2F%2Fwiki.example.org%2F&output=embed'
		);
	});

	it('any other site is framed as it stands; no web address is nothing', () => {
		// the mutation: an unknown site refused (offidia frames it), or a `javascript:` / `data:` address read as one
		expect(embedInfo('https://example.com/board?x=1')).toEqual({ kind: 'iframe', label: 'example.com', height: 480, src: 'https://example.com/board?x=1' });
		expect(embedInfo('javascript:alert(1)')).toBeUndefined();
		expect(embedInfo('data:text/html,<b>x</b>')).toBeUndefined();
		expect(embedInfo(undefined)).toBeUndefined();
	});
});

describe('the address typed or pasted', () => {
	it('`<iframe>` code gives its `src` alone, its references read and `//` made `https:`', () => {
		// the mutation: the code's other attributes (its own `sandbox`, `allow`, `srcdoc`) taken, or `&amp;` kept
		expect(iframeSrcOf('<iframe width="560" src="https://www.youtube.com/embed/x?a=1&amp;b=2" allow="camera"></iframe>')).toBe(
			'https://www.youtube.com/embed/x?a=1&b=2'
		);
		expect(iframeSrcOf("<iframe src='//player.vimeo.com/video/1'>")).toBe('https://player.vimeo.com/video/1');
		expect(webAddress('<iframe srcdoc="<script>x</script>"></iframe>')).toBeUndefined();
	});

	it('only an http(s) address without spaces or quotes is one', () => {
		// the mutation: a `javascript:` address, a bare word or text with a space read as an address
		expect(webAddress('  https://example.com/a  ')).toBe('https://example.com/a');
		expect(webAddress('javascript:alert(1)')).toBeUndefined();
		expect(webAddress('example.com')).toBeUndefined();
		expect(webAddress('https://a b.com')).toBeUndefined();
		expect(webAddress('https://x.y/"onload')).toBeUndefined();
	});

	it('a start time reads as seconds', () => {
		// the mutation: `1h2m3s` read as 1, or a word as a start
		expect(parseStart('1h2m3s')).toBe(3723);
		expect(parseStart('90')).toBe(90);
		expect(parseStart('soon')).toBe(0);
	});
});

describe('embedPlan', () => {
	it("a known service gets offidia's sandbox; any other site the same without its own origin", () => {
		// the mutation: `allow-same-origin` handed to an arbitrary site, whose address may redirect to this install and
		// then run as the app; or the service's frame stripped of it (its player cannot keep its own state)
		const yt = embedPlan('https://youtu.be/dQw4w9WgXcQ', HERE, true);
		expect(yt).toMatchObject({ kind: 'frame', sandbox: SERVICE_SANDBOX });
		expect(SERVICE_SANDBOX).toContain('allow-same-origin');
		const site = embedPlan('https://example.com/board', HERE, true);
		expect(site).toMatchObject({ kind: 'frame', src: 'https://example.com/board', sandbox: SITE_SANDBOX });
		expect(SITE_SANDBOX.split(' ')).not.toContain('allow-same-origin');
		for (const sandbox of [SERVICE_SANDBOX, SITE_SANDBOX]) expect(sandbox).not.toContain('allow-top-navigation');
		expect(EMBED_ALLOW).toBe('fullscreen; picture-in-picture; encrypted-media; clipboard-write');
		expect(EMBED_REFERRER).toBe('strict-origin-when-cross-origin');
	});

	it('an address of this install, on any scheme or port, is the card', () => {
		// the mutation: the install's own page framed with scripts — the app inside the app, its session and storage
		// reachable from a frame
		expect(embedPlan('https://wiki.example.org/p/other', HERE, true)).toMatchObject({ kind: 'card', reason: 'own' });
		expect(embedPlan('http://wiki.example.org:8080/v1/assets/x', HERE, true)).toMatchObject({ kind: 'card', reason: 'own' });
		expect(embedPlan('https://WIKI.example.org/', HERE, true)).toMatchObject({ kind: 'card', reason: 'own' });
		expect(ownAddress('https://other.example.org/', HERE)).toBe(false);
	});

	it('an http address on an https page, an unframable map, offline and no web address are the card', () => {
		// the mutation: a mixed-content frame (the browser shows it blank), the map's note lost, a frame drawn offline
		expect(embedPlan('http://example.com/', HERE, true)).toMatchObject({ kind: 'card', reason: 'insecure' });
		expect(embedPlan('http://example.com/', 'http://localhost:5173/p/a', true)).toMatchObject({ kind: 'frame' });
		expect(embedPlan('https://maps.app.goo.gl/abc', HERE, true)).toMatchObject({ kind: 'card', reason: 'unframed' });
		expect(embedPlan('https://example.com/', HERE, false)).toMatchObject({ kind: 'card', reason: 'offline' });
		expect(embedPlan('javascript:alert(1)', HERE, true)).toEqual({ kind: 'card', reason: 'unreadable' });
	});
});
