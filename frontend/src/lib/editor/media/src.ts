// What a media block's `src` may be (D-025): `asset:<id>` for an uploaded file, an `http(s)` address, or a
// picture's `data:` URL (offidia's `safeSrc`, which the seed's demo pictures use), minus offidia's relative
// path (Titus has no file beside the page). Anything else is never put into an attribute.

/** The prefix of an uploaded file's `src`. */
export const ASSET_PREFIX = 'asset:';

/** An asset id: 64 lowercase hex digits, the shape the server gives an uploaded file. */
const ASSET_ID = /^asset:[0-9a-f]{64}$/;

/** An address, as a `src` spells one. */
const REMOTE = /^https?:/i;

/** A picture's `data:` URL, of the types a browser shows (offidia's `safeSrc`, core-sanitize.js:21-26). */
const DATA_IMAGE = /^data:image\/(png|jpeg|gif|webp|avif|bmp|svg\+xml)[;,]/i;

/** A character no address may carry, whatever `new URL` made of it. */
const FORBIDDEN = /[\s<>"']/;

/** The `src` of uploaded asset `id`. */
export function assetSrc(id: string): string {
	return ASSET_PREFIX + id;
}

/** The asset id `src` names (64 lowercase hex digits after `asset:`), else undefined. */
export function assetIdOf(src: string | undefined): string | undefined {
	if (src === undefined) return undefined;
	const named = ASSET_ID.test(src);
	if (!named) return undefined;
	return src.slice(ASSET_PREFIX.length);
}

/** Whether `src` is an `http:` or `https:` address. */
export function isRemote(src: string | undefined): boolean {
	if (src === undefined) return false;
	const remote = REMOTE.test(src);
	return remote;
}

/**
 * Where `src` is shown from: `/v1/assets/<id>` for an asset; an `http(s)` address as it stands when `new
 * URL` reads it and it holds no whitespace, `<`, `>`, `"` or `'`; a `data:image/(png|jpeg|gif|webp|avif|
 * bmp|svg+xml)` URL as it stands; undefined for anything else (`javascript:`, other `data:`, a relative
 * path, a bare word).
 */
export function mediaUrl(src: string | undefined): string | undefined {
	const asset = assetIdOf(src);
	if (asset !== undefined) return `/v1/assets/${asset}`;
	if (src === undefined) return undefined;
	const remote = isRemote(src);
	if (remote) {
		const url = readAddress(src);
		if (url === undefined) return undefined;
		const hidden = FORBIDDEN.test(src);
		if (hidden) return undefined;
		return src;
	}
	const picture = DATA_IMAGE.test(src);
	return picture ? src : undefined;
}

/** Where a video or an audio is played from (D-041): `/v1/assets/<id>` for an asset, an `https` address as `mediaUrl`
 * passes it; undefined for anything else — a plain `http` one (a secure page would not load it), a picture's `data:`. */
export function playUrl(src: string | undefined): string | undefined {
	const url = mediaUrl(src);
	if (url === undefined) return undefined;
	const served = assetIdOf(src) !== undefined || /^https:/i.test(url);
	return served ? url : undefined;
}

/** A bookmark's or an embed's address (D-043): `src` when it is an `http(s)` address `mediaUrl` passes, else
 * undefined — never an upload or a picture's `data:`. */
export function webSrc(src: string | undefined): string | undefined {
	if (!isRemote(src)) return undefined;
	return mediaUrl(src);
}

/** The address `new URL` reads `src` as, undefined when it reads it as nothing. */
function readAddress(src: string): URL | undefined {
	try {
		return new URL(src);
	} catch {
		return undefined;
	}
}
