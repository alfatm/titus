// What an embed block frames (D-043): offidia's `embedInfo` (block-media.js:221-330) — an address of a known service
// rewritten to that service's own embed address, any other web address framed as it stands — joined by RuTube, VK Video
// and Yandex Maps at their documented embed addresses; offidia's `iframeSrcOf` for pasted `<iframe …>` code; and the
// plan the block draws: a frame with its `sandbox`, `allow` and `referrerpolicy`, or the link card with its reason.
// No DOM: the rules run under plain node.

/** A service's frame, or a known address that cannot be framed (`link`, with the reason in `note`). */
export interface EmbedInfo {
	/** The service, `iframe` for any other site, `link` for a known address no frame can show. */
	kind: string;
	/** The service's name, or the site's host for `iframe`. */
	label: string;
	/** The address the frame loads; absent for `link`. */
	src?: string;
	/** The frame's shape when the block keeps no height: an aspect ratio such as `16/9`, else a height in px. */
	ratio?: string;
	height?: number;
	/** For `link`: what to do instead, as a message key the block draws. */
	note?: 'gmaps-place' | 'gmaps-short' | 'ymaps-short' | 'ymaps-place';
}

/** offidia's `parseStart`: `1h2m3s` or `90` as seconds; 0 for anything else. */
export function parseStart(raw: string | null): number {
	const v = (raw ?? '').trim();
	if (/^\d+$/.test(v)) return Number(v);
	const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(v);
	if (m === null || m[0] === '') return 0;
	return Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
}

/** The few character references an attribute of pasted code carries, read back as their characters. */
function unescapeAttr(v: string): string {
	return v.replace(/&(#x[0-9a-f]+|#\d+|amp|quot|apos|lt|gt);/gi, (whole, ref: string) => {
		const low = ref.toLowerCase();
		if (low === 'amp') return '&';
		if (low === 'quot') return '"';
		if (low === 'apos') return "'";
		if (low === 'lt') return '<';
		if (low === 'gt') return '>';
		const code = low.startsWith('#x') ? parseInt(low.slice(2), 16) : parseInt(low.slice(1), 10);
		return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
	});
}

/** offidia's `iframeSrcOf`: the `src` of pasted `<iframe …>` code, its references read and a `//` address made
 * `https:`; anything else trimmed as it stands. Only the `src` is ever used: the code's own attributes are not. */
export function iframeSrcOf(raw: string): string {
	const v = raw.trim();
	const m = /<iframe[^>]*?\ssrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i.exec(v);
	if (m === null) return v;
	const src = unescapeAttr(m[1] ?? m[2] ?? m[3] ?? '').trim();
	return src.startsWith('//') ? 'https:' + src : src;
}

/** A character no address may carry (`mediaUrl`'s rule). */
const FORBIDDEN = /[\s<>"']/;

/** The web address `raw` names — typed, pasted, or the `src` of `<iframe …>` code — as `new URL` writes it; undefined
 * for anything that is no `http` or `https` address, or that holds whitespace, `<`, `>` or a quote. */
export function webAddress(raw: string): string | undefined {
	const v = iframeSrcOf(raw);
	if (v === '' || FORBIDDEN.test(v)) return undefined;
	let u: URL;
	try {
		u = new URL(v);
	} catch {
		return undefined;
	}
	if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined;
	if (u.hostname === '') return undefined;
	return u.href;
}

/** The address of a frame the block may show: `src` as `webAddress` reads it, `iframe` code not accepted (a stored
 * `src` is an address). */
function readStored(src: string | undefined): URL | undefined {
	if (src === undefined || FORBIDDEN.test(src)) return undefined;
	try {
		const u = new URL(src);
		return u.protocol === 'http:' || u.protocol === 'https:' ? u : undefined;
	} catch {
		return undefined;
	}
}

/** offidia's `embedInfo` (block-media.js:247-330) for `url`, joined by RuTube, VK Video and Yandex Maps; undefined
 * for anything that is no `http(s)` address. */
export function embedInfo(url: string | undefined): EmbedInfo | undefined {
	const u = readStored(url);
	if (u === undefined) return undefined;
	const host = u.hostname.toLowerCase().replace(/^www\./, '');
	const path = u.pathname;
	const q = u.searchParams;
	let m: RegExpExecArray | null;

	if (/^(m\.|music\.)?youtube(-nocookie)?\.com$/.test(host) || host === 'youtu.be') {
		m = /^\/(?:embed|shorts|live|v)\/([\w-]+)/.exec(path);
		const id = host === 'youtu.be' ? (path.slice(1).split('/')[0] ?? '') : (q.get('v') ?? (m?.[1] ?? ''));
		const listRaw = q.get('list') ?? '';
		const list = /^[\w-]+$/.test(listRaw) ? listRaw : '';
		const okId = /^[\w-]{6,20}$/.test(id) && id !== 'videoseries';
		if (okId || list !== '') {
			const p = new URLSearchParams();
			const start = parseStart(q.get('t') ?? q.get('start'));
			if (start > 0) p.set('start', String(start));
			if (list !== '') p.set('list', list);
			const qs = p.toString();
			return {
				kind: 'youtube',
				label: 'YouTube',
				ratio: '16/9',
				src: `https://www.youtube-nocookie.com/embed/${okId ? id : 'videoseries'}${qs === '' ? '' : '?' + qs}`
			};
		}
	}
	m = /^\/(?:channels\/[\w-]+\/|groups\/[\w-]+\/videos\/)?(\d+)(?:\/([0-9a-f]+))?\/?$/i.exec(path);
	if (host === 'vimeo.com' && m !== null) {
		return {
			kind: 'vimeo',
			label: 'Vimeo',
			ratio: '16/9',
			src: `https://player.vimeo.com/video/${m[1]}${m[2] === undefined ? '' : '?h=' + m[2]}`
		};
	}
	if (host === 'player.vimeo.com' && /^\/video\/\d+/.test(path)) {
		return { kind: 'vimeo', label: 'Vimeo', ratio: '16/9', src: u.href };
	}
	if (host === 'figma.com' && /^\/(file|design|proto|board|slides|deck)\//.test(path)) {
		return {
			kind: 'figma',
			label: 'Figma',
			height: 450,
			src: 'https://www.figma.com/embed?embed_host=titus&url=' + encodeURIComponent(u.href)
		};
	}
	if (host === 'figma.com' && path === '/embed') return { kind: 'figma', label: 'Figma', height: 450, src: u.href };
	if (/^(maps\.)?google\.[a-z.]{2,6}$/.test(host) && (host.startsWith('maps.') || /^\/maps(\/|$)/.test(path))) {
		return googleMaps(u, path, q);
	}
	if (host === 'maps.app.goo.gl' || (host === 'goo.gl' && /^\/maps\//.test(path))) {
		return { kind: 'link', label: 'Google Maps', note: 'gmaps-short' };
	}
	m = /^\/([\w-]+)\/(?:pen|full|details|embed|pres|debug)\/(?:preview\/)?(\w+)/.exec(path);
	if (host === 'codepen.io' && m !== null) {
		return { kind: 'codepen', label: 'CodePen', height: 420, src: `https://codepen.io/${m[1]}/embed/${m[2]}?default-tab=result` };
	}
	m = /^\/(?:share|embed)\/(\w+)/.exec(path);
	if (host === 'loom.com' && m !== null) {
		return { kind: 'loom', label: 'Loom', ratio: '16/9', src: `https://www.loom.com/embed/${m[1]}` };
	}
	m = /^\/(?:intl-\w+\/)?(?:embed\/)?(track|album|playlist|episode|show|artist)\/(\w+)/.exec(path);
	if (host === 'open.spotify.com' && m !== null) {
		const short = m[1] === 'track' || m[1] === 'episode';
		return { kind: 'spotify', label: 'Spotify', height: short ? 152 : 352, src: `https://open.spotify.com/embed/${m[1]}/${m[2]}` };
	}
	m = /^\/(document|spreadsheets|presentation)\/d\/(e\/)?([\w-]+)/.exec(path);
	if (host === 'docs.google.com' && m !== null) {
		const published = m[2] !== undefined;
		const src = published
			? u.href
			: `https://docs.google.com/${m[1]}/d/${m[3]}/${m[1] === 'presentation' ? 'embed' : 'preview'}`;
		return { kind: 'gdocs', label: 'Google Docs', height: 520, src };
	}
	m = /^\/file\/d\/([\w-]+)/.exec(path);
	if (host === 'drive.google.com' && m !== null) {
		return { kind: 'gdrive', label: 'Google Drive', height: 480, src: `https://drive.google.com/file/d/${m[1]}/preview` };
	}
	m = /^\/(?:s|embed)\/([\w-]+)/.exec(path);
	if (host === 'codesandbox.io' && m !== null) {
		return { kind: 'codesandbox', label: 'CodeSandbox', height: 480, src: `https://codesandbox.io/embed/${m[1]}` };
	}
	const ru = rutube(host, path, q);
	if (ru !== undefined) return ru;
	const vk = vkVideo(host, path, q);
	if (vk !== undefined) return vk;
	if (/^yandex\.(ru|com|by|kz|uz|com\.tr)$/.test(host) && /^\/(maps|map-widget)(\/|$)/.test(path)) {
		return yandexMaps(host, path, q);
	}
	return { kind: 'iframe', label: host, height: 480, src: u.href };
}

/** offidia's Google Maps rules (block-media.js:270-283), an embed address kept as it stands only on a map's own path:
 * on another path of a Google host (`maps.google.com/url?q=…`, its redirector) it could land anywhere, this install
 * included, in a frame that keeps its own origin. It is asked of `www.google.com` whatever host was typed: `google.at.ua`
 * reads like a Google of some country and is anybody's. */
function googleMaps(u: URL, path: string, q: URLSearchParams): EmbedInfo {
	const mk = (src: string): EmbedInfo => ({ kind: 'gmaps', label: 'Google Maps', height: 400, src });
	if (/^\/maps\/embed(\/|$)/.test(path) || (q.get('output') === 'embed' && /^\/(maps\/?)?$/.test(path))) {
		return mk('https://www.google.com' + (path === '/' ? '/maps' : path) + u.search);
	}
	const mid = q.get('mid');
	if (/^\/maps\/d\/(?:u\/\d+\/)?(?:edit|viewer|embed)/.test(path) && mid !== null && mid !== '') {
		return mk('https://www.google.com/maps/d/embed?mid=' + encodeURIComponent(mid));
	}
	const p = new URLSearchParams();
	const at = /@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)(?:,(\d+(?:\.\d+)?)z)?/.exec(path);
	const named = /^\/maps\/(?:place|search)\/([^/@]+)/.exec(path);
	let place = named?.[1] ?? q.get('q') ?? q.get('query') ?? '';
	try {
		place = decodeURIComponent(place.replace(/\+/g, ' '));
	} catch {
		// kept as written
	}
	if (place !== '') p.set('q', place);
	else if (at !== null) p.set('q', `${at[1]},${at[2]}`);
	if (at !== null) {
		p.set('ll', `${at[1]},${at[2]}`);
		if (at[3] !== undefined) p.set('z', String(Math.round(Number(at[3]))));
	}
	if (p.has('q')) {
		p.set('output', 'embed');
		return mk('https://www.google.com/maps?' + p.toString());
	}
	return { kind: 'link', label: 'Google Maps', note: 'gmaps-place' };
}

/** RuTube's own embed address (rutube.ru/info/embed): `https://rutube.ru/play/embed/<id>`, a private video's `p` key
 * kept. A video, a short and an embed address name the same id, 32 hex digits. */
function rutube(host: string, path: string, q: URLSearchParams): EmbedInfo | undefined {
	if (host !== 'rutube.ru' && host !== 'm.rutube.ru') return undefined;
	const m = /^\/(?:video(?:\/private)?|shorts|play\/embed)\/([0-9a-f]{32})\/?$/i.exec(path);
	if (m === null) return undefined;
	const key = q.get('p') ?? '';
	const p = /^[\w-]{1,64}$/.test(key) ? `?p=${key}` : '';
	return { kind: 'rutube', label: 'RuTube', ratio: '16/9', src: `https://rutube.ru/play/embed/${m[1]?.toLowerCase()}${p}` };
}

/** VK Video's own embed address (dev.vk.com, `video_ext.php`): the owner and the video id from `video<oid>_<id>` in
 * the path or in `z`, or from an embed address already; its `hash` kept, which a video not open to all needs. */
function vkVideo(host: string, path: string, q: URLSearchParams): EmbedInfo | undefined {
	const vk = /^(m\.)?(vk\.com|vk\.ru|vkvideo\.ru)$/.test(host);
	if (!vk) return undefined;
	let oid = '';
	let vid = '';
	if (path === '/video_ext.php') {
		oid = q.get('oid') ?? '';
		vid = q.get('id') ?? '';
	} else {
		const named = /^\/(?:video|clip)(-?\d+)_(\d+)\/?$/.exec(path) ?? /^video(-?\d+)_(\d+)$/.exec(q.get('z')?.split('/')[0] ?? '');
		oid = named?.[1] ?? '';
		vid = named?.[2] ?? '';
	}
	if (!/^-?\d{1,20}$/.test(oid) || !/^\d{1,20}$/.test(vid)) return undefined;
	const p = new URLSearchParams({ oid, id: vid });
	const hash = q.get('hash') ?? '';
	if (/^[0-9a-f]{1,64}$/i.test(hash)) p.set('hash', hash);
	const start = parseStart(q.get('t'));
	if (start > 0) p.set('t', String(start));
	return { kind: 'vkvideo', label: 'VK Video', ratio: '16/9', src: `https://vkvideo.ru/video_ext.php?${p.toString()}` };
}

/** The query keys of a Yandex map the widget reads (yandex.ru/dev/maps, *Map widget*): the centre and zoom, the
 * map type, a search, the points, a constructor map, an organisation. */
const YMAP_KEYS = ['ll', 'z', 'l', 'text', 'pt', 'um', 'oid', 'ol', 'mode', 'rtext', 'rtt', 'whatshere[point]', 'whatshere[zoom]'];

/** Yandex Maps' own widget (`/map-widget/v1/`), fed the map's query; an organisation's page by its id. A map address
 * that says nowhere — a short `/-/` link, a bare `/maps/` — cannot be framed. */
function yandexMaps(host: string, path: string, q: URLSearchParams): EmbedInfo {
	if (/^\/maps\/-\//.test(path)) return { kind: 'link', label: 'Yandex Maps', note: 'ymaps-short' };
	const p = new URLSearchParams();
	for (const key of YMAP_KEYS) {
		const v = q.get(key);
		if (v !== null && v !== '') p.set(key, v);
	}
	const org = /^\/maps\/(?:\d+\/[\w-]+\/)?org\/(?:[^/]+\/)?(\d{1,20})\/?/.exec(path);
	if (org !== null && !p.has('oid')) {
		p.set('oid', org[1] ?? '');
		p.set('ol', 'biz');
	}
	const somewhere = ['ll', 'text', 'pt', 'um', 'oid', 'rtext', 'whatshere[point]'].some((key) => p.has(key));
	if (!somewhere) return { kind: 'link', label: 'Yandex Maps', note: 'ymaps-place' };
	return { kind: 'ymaps', label: 'Yandex Maps', height: 400, src: `https://${host}/map-widget/v1/?${p.toString()}` };
}

// ---- the frame -----------------------------------------------------------------------------------------------------

/** offidia's frame rights for a known service (block-media.js:223-225): its own scripts and storage, its popups and
 * forms, full screen; never the top window's navigation. */
export const SERVICE_SANDBOX = 'allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-forms allow-presentation';
/** Any other site: the same without `allow-same-origin`. A site's address may redirect anywhere, this install
 * included; without its own origin the page the frame ends on cannot reach the editor's window, its storage or the
 * install's session, whoever serves it. */
export const SITE_SANDBOX = 'allow-scripts allow-popups allow-popups-to-escape-sandbox allow-forms allow-presentation';
/** offidia's `allow` (block-media.js:225). */
export const EMBED_ALLOW = 'fullscreen; picture-in-picture; encrypted-media; clipboard-write';
/** offidia's referrer rule for a frame: the service sees the install's origin, never the page's address. */
export const EMBED_REFERRER = 'strict-origin-when-cross-origin';

/** Why a block shows the link card instead of a frame. */
export type CardReason = 'own' | 'insecure' | 'offline' | 'unframed' | 'unreadable';

/** What the embed block draws: a frame, or the link card with its reason. */
export type EmbedPlan =
	| { kind: 'frame'; info: EmbedInfo; src: string; sandbox: string }
	| { kind: 'card'; reason: CardReason; info?: EmbedInfo };

/** Whether `url` is an address of this install, `here` the page's own address: the same host, whatever the scheme or
 * the port — the app's pages, its files and its API all answer there. */
export function ownAddress(url: string, here: string): boolean {
	const u = readStored(url);
	if (u === undefined) return false;
	let h: URL;
	try {
		h = new URL(here);
	} catch {
		return false;
	}
	return u.hostname.toLowerCase() === h.hostname.toLowerCase();
}

/** What the embed of `src` draws on a page at `here`, `online` as the browser says: never a frame for an address of
 * this install — typed, or the one a service address is rewritten to — nor for an `http` one on an `https` page; the
 * card while offline, for an address no frame can show, and for a `src` that is no web address. */
export function embedPlan(src: string | undefined, here: string, online: boolean): EmbedPlan {
	const info = embedInfo(src);
	if (info === undefined || src === undefined) return { kind: 'card', reason: 'unreadable' };
	if (ownAddress(src, here)) return { kind: 'card', reason: 'own', info };
	if (info.kind === 'link' || info.src === undefined) return { kind: 'card', reason: 'unframed', info };
	if (ownAddress(info.src, here)) return { kind: 'card', reason: 'own', info };
	const secure = here.toLowerCase().startsWith('https:');
	if (secure && !info.src.toLowerCase().startsWith('https:')) return { kind: 'card', reason: 'insecure', info };
	if (!online) return { kind: 'card', reason: 'offline', info };
	return { kind: 'frame', info, src: info.src, sandbox: info.kind === 'iframe' ? SITE_SANDBOX : SERVICE_SANDBOX };
}

/** The host of `url` without `www.`, '' when it is no web address. */
export function hostOf(url: string | undefined): string {
	const u = readStored(url);
	return u === undefined ? '' : u.hostname.replace(/^www\./, '');
}
