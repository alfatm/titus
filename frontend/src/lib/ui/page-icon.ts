// A page icon that is a named icon, offidia's value (page-icons.js:1-4): `icon:<name>` or
// `icon:<name>:<colour>`, the name a Lucide icon file name, the colour one of the text colours. Anything
// else is an emoji mark. The value is read by its spelling alone, so drawing a row never waits for the
// icon set: a well-spelled name the set does not hold parses, and draws an empty box (`loadIcon` answers
// null). The set itself is `icon-index.ts`, loaded on first need.

import { COLOR_NAMES } from '#lib/editor/model/schema';
import type { IconComponent } from './icon-index';

export interface IconRef {
	name: string;
	/** `''` is the default text colour. */
	color: string;
}

const ICON_RE = /^icon:([a-z0-9]+(?:-[a-z0-9]+)*)(?::([a-z]+))?$/;
const cache = new Map<string, Promise<IconComponent | null>>();

/** The value parsed: null when it is not spelled as an icon value or names a colour not in `COLOR_NAMES`. */
export function parseIcon(value: string): IconRef | null {
	const match = ICON_RE.exec(value);
	if (match === null || (match[2] !== undefined && !COLOR_NAMES.includes(match[2]))) return null;
	return { name: match[1], color: match[2] ?? '' };
}

/** The value for a name and a colour (`''` leaves the colour out). */
export function iconValue(name: string, color: string): string {
	return `icon:${name}${color === '' ? '' : `:${color}`}`;
}

/** The icon set, loaded once on first call. */
export function iconIndex(): Promise<typeof import('./icon-index')> {
	return import('./icon-index');
}

/** The icon's component, loaded on first use and cached; null for a name the set does not hold. */
export function loadIcon(name: string): Promise<IconComponent | null> {
	let promise = cache.get(name);
	if (promise === undefined) {
		// a failed load (the network dropped) draws nothing now and tries again next time
		promise = iconIndex()
			.then((index) => index.loadIconComponent(name))
			.catch(() => {
				cache.delete(name);
				return null;
			});
		cache.set(name, promise);
	}
	return promise;
}
