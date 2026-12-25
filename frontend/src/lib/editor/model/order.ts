import { generateKeyBetween, generateNKeysBetween } from 'fractional-indexing';

/** Whether `pos` is a key `fractional-indexing` accepts as a neighbour: base62 throughout, and a key the
 * generator itself takes as valid. */
export function validKey(pos: string): boolean {
	if (!/^[0-9A-Za-z]+$/.test(pos)) return false;
	try {
		generateKeyBetween(pos, null);
		return true;
	} catch {
		return false;
	}
}

/** The 62 characters a fractional key is made of, and the tail a freshly drawn key gets on top of them. */
const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/** The length of a freshly drawn key's random tail: two keys drawn at one place at one moment share one about once in
 * 62^6 (some 5.7 × 10^10) draws. */
const TAIL = 6;

/** `TAIL` base62 characters from the CSPRNG, the last never `0` (a key may not end in one). */
function randomTail(): string {
	const bytes = new Uint8Array(TAIL);
	crypto.getRandomValues(bytes);
	return Array.from(bytes, (b, i) => {
		const digit = b % BASE62.length;
		return BASE62.charAt(i === TAIL - 1 && digit === 0 ? 1 : digit);
	}).join('');
}

/**
 * `n` keys between `prev` and `next` for a block that is being placed now, each carrying a random tail:
 * two people drawing at the same place at the same moment then get different keys and no twins converge.
 * A tail is dropped when it would carry the key past the key that follows. Re-keying inside `placeable`
 * draws without tails, so it stays the same on every client.
 */
export function drawKeys(prev: string | null, next: string | null, n: number): string[] {
	const keys = generateNKeysBetween(prev, next, n);
	return keys.map((k, i) => {
		const upper = i + 1 < keys.length ? keys[i + 1] : next;
		const candidate = k + randomTail();
		return upper === null || candidate < upper ? candidate : k;
	});
}

/** An entry the order is drawn over: its id and its key. */
export interface Keyed {
	id: string;
	pos: string;
}

/** The order of a page's blocks and of a table's rows and columns: ascending `(pos, id)`. */
export function byPos(a: Keyed, b: Keyed): number {
	return a.pos === b.pos ? (a.id < b.id ? -1 : 1) : a.pos < b.pos ? -1 : 1;
}

/** Re-key invalid and twin keys deterministically in place, writing each new key inside the caller's transaction. */
export function rekeyed<T extends Keyed>(sorted: T[], write: (id: string, pos: string) => void): T[] {
	const all = sorted;
	let s = 0;
	while (s < all.length) {
		if (validKey(all[s].pos)) {
			s++;
			continue;
		}
		let e = s + 1;
		while (e < all.length && !validKey(all[e].pos)) e++;
		const prev = s > 0 ? all[s - 1].pos : null;
		const next = e < all.length ? all[e].pos : null;
		const keys = generateNKeysBetween(prev, next, e - s);
		for (let k = s; k < e; k++) {
			all[k].pos = keys[k - s];
			write(all[k].id, keys[k - s]);
		}
		s = e;
	}
	let t = 0;
	while (t < all.length) {
		let e = t + 1;
		while (e < all.length && all[e].pos === all[t].pos) e++;
		if (e - t > 1) {
			const prev = t > 0 ? all[t - 1].pos : null;
			const next = e < all.length ? all[e].pos : null;
			const keys = generateNKeysBetween(prev, next, e - t);
			for (let k = t; k < e; k++) {
				all[k].pos = keys[k - t];
				write(all[k].id, keys[k - t]);
			}
		}
		t = e;
	}
	return all;
}
