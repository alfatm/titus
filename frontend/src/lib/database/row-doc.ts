// A row's values in its own document (D-052): the root map `values`, read as the server's copy reads it and written as a
// member's edit of the page, so its history, its undo and every peer see it as they see its text. A write refuses what
// the server's copy would not carry (a value past a limit of the shape, a row holding more than `VALUES_MAX` values), so
// nothing is written that every other reader would be answered without.

import * as Y from 'yjs';

import { COMPUTED_TYPES, TITLE, VALUES_MAX, validId } from './types';
import type { Field, Value, Words } from './types';
import { readValue, sameValue, toStore } from './values';

/** The root of a row's values. */
const VALUES = 'values';

/** Whether the server's copy carries `raw` under `key`: an id that is not the title's, a value the shape allows. */
function carried(key: string, raw: unknown): boolean {
	return validId(key) && key !== TITLE && readValue(raw) !== undefined;
}

/** The values of the row whose document is `doc`, by property id: a value the shape does not allow is left out, as the
 * server's copy leaves it. */
export function readRowValues(doc: Y.Doc): ReadonlyMap<string, Value> {
	const out = new Map<string, Value>();
	doc.getMap<unknown>(VALUES).forEach((raw, key) => {
		const value = carried(key, raw) ? readValue(raw) : undefined;
		if (value !== undefined) out.set(key, value);
	});
	return out;
}

/** Call `cb` once after each transaction that changed the row's values, whoever made it. Returns the unsubscribe. */
export function observeRowValues(doc: Y.Doc, cb: () => void): () => void {
	const root: unknown = doc.getMap<unknown>(VALUES);
	const onAfter = (tr: Y.Transaction): void => {
		const touched = [...tr.changed.keys()].some((t) => t === root);
		if (touched) cb();
	};
	doc.on('afterTransaction', onAfter);
	return () => doc.off('afterTransaction', onAfter);
}

/**
 * Set `field`'s value in the row whose document is `doc`, one local transaction under `origin`; null clears. Written
 * through `toStore`, so what the property does not show (a multi-select's deleted options, the related rows `related`
 * does not know to stand) is kept. A value already so
 * is not written, and answers true. Refused (false, nothing written): the title or a computed type, which are no
 * values; the other side of a relation, which holds none (D-055); a value past a limit of the shape; a value added to a row already holding `VALUES_MAX`.
 */
export function writeRowValue(doc: Y.Doc, field: Field, value: Value | null, origin: unknown, related: Words['row']): boolean {
	if (field.type === 'title' || COMPUTED_TYPES.has(field.type) || field.mirror !== undefined) return false;
	if (!validId(field.id) || field.id === TITLE) return false;
	const root = doc.getMap<unknown>(VALUES);
	const raw = root.get(field.id);
	const stored = readValue(raw);
	const handed = toStore(field, stored, value, related);
	// what is written is the shape's own copy of it: no key the shape does not know, nothing shared with the caller
	const next = handed === null ? null : (readValue(handed) ?? false);
	if (next === false) return false;
	const same = raw === undefined ? next === null : stored !== undefined && sameValue(stored, next ?? undefined);
	if (same) return true;
	if (next !== null && stored === undefined) {
		let held = 0;
		root.forEach((one, key) => {
			if (carried(key, one)) held++;
		});
		if (held >= VALUES_MAX) return false;
	}
	doc.transact(() => {
		if (next === null) root.delete(field.id);
		else root.set(field.id, next);
	}, origin);
	return true;
}
