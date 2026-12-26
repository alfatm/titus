// A relation's other side (D-055): the rows of one database hold the relation, and the property that shows it in the
// database they point at holds nothing; it is read backwards from the holders' rows, and changed by writing into
// them. One place holds the fact, so the two sides never disagree, whatever is refused, restored, copied or trashed.

import { ROWS_MAX } from './types';
import type { Database, Row, Value, Words } from './types';

/** The rows of `holders` whose relation `prop` names each row: row id → holders' ids, in the holders' own order. */
export function mirrored(holders: readonly Row[], prop: string): ReadonlyMap<string, readonly string[]> {
	const out = new Map<string, string[]>();
	for (const holder of holders) {
		const value = holder.values.get(prop);
		if (value === undefined || !('rows' in value)) continue;
		for (const id of value.rows) {
			const named = out.get(id);
			if (named === undefined) out.set(id, [holder.id]);
			else named.push(holder.id);
		}
	}
	return out;
}

/** Why a mirror reads nothing: its related database is not read yet, or the relation it reads is gone (deleted, no
 * relation any more, or pointing elsewhere than at this database). */
export type MirrorFault = 'reading' | 'gone';

/** `rows` as every reader sees their relations, so that filters, sorts, search, groups, calculations and a CSV read
 * them as any value: what each mirror of `database` reads put among their values, and each relation's rows that
 * `related` answers `null` for (in the trash, moved out) left out of it, a value left with none being no value. A row
 * answered `undefined` (its database not read yet) stays. A mirror whose relation is gone, is no relation, or does not
 * name `id` reads as nothing, and `faults` names it; so does one whose database `source` has not read yet, as
 * `reading`. The very `rows` are answered when nothing changes, and the very `Row` where nothing did. What is stored
 * stays whole: an editor's change goes through `toStore`, which puts the unseen back. */
export function withRelated(
	rows: readonly Row[],
	id: string,
	database: Database,
	source: (target: string) => { database: Database; rows: readonly Row[] } | undefined,
	related: Words['row']
): { rows: readonly Row[]; faults: ReadonlyMap<string, MirrorFault> } {
	const faults = new Map<string, MirrorFault>();
	const read: Array<{ prop: string; named: ReadonlyMap<string, readonly string[]> | null }> = [];
	const holding: Array<{ prop: string; target: string }> = [];
	for (const property of database.properties) {
		if (property.type !== 'relation' || property.target === undefined) continue;
		if (property.mirror === undefined) {
			holding.push({ prop: property.id, target: property.target });
			continue;
		}
		const held = source(property.target);
		if (held === undefined) {
			faults.set(property.id, 'reading');
			read.push({ prop: property.id, named: null });
			continue;
		}
		const relation = held.database.properties.find((p) => p.id === property.mirror);
		const stands = relation !== undefined && relation.type === 'relation' && relation.mirror === undefined && relation.target === id;
		if (!stands) {
			faults.set(property.id, 'gone');
			read.push({ prop: property.id, named: null });
			continue;
		}
		read.push({ prop: property.id, named: mirrored(held.rows, relation.id) });
	}
	if (read.length === 0 && holding.length === 0) return { rows, faults };
	let changed = false;
	const out = rows.map((row) => {
		let values: Map<string, Value> | undefined;
		for (const { prop, target } of holding) {
			const value = row.values.get(prop);
			if (value === undefined || !('rows' in value)) continue;
			const standing = value.rows.filter((one) => related(target, one) !== null);
			if (standing.length === value.rows.length) continue;
			values ??= new Map(row.values);
			if (standing.length === 0) values.delete(prop);
			else values.set(prop, { rows: standing });
		}
		for (const { prop, named } of read) {
			const holders = named?.get(row.id);
			if (holders !== undefined) {
				values ??= new Map(row.values);
				values.set(prop, { rows: [...holders] });
			} else if (row.values.has(prop)) {
				// what a row holds under a mirror's id is none of the mirror's: it reads only what the holders say
				values ??= new Map(row.values);
				values.delete(prop);
			}
		}
		if (values === undefined) return row;
		changed = true;
		return { ...row, values };
	});
	return { rows: changed ? out : rows, faults };
}

/** One write into a holder's row: its relation `prop` set to `value`, or cleared (null). */
export interface MirrorWrite {
	row: string;
	prop: string;
	value: Value | null;
}

/** The writes into the holders' rows that make `row`'s mirror read `next`: only those that change, each holder's list
 * otherwise as it was, `row` put last in one it joins. A holder already naming `ROWS_MAX` rows cannot take `row`: it is
 * written nothing and named in `full`, so the caller says so instead of the row dropping out unsaid. A holder of
 * `next` that is not among `holders` is not known, and nothing is written for it. With `one` (the relation says a
 * row's parent, D-064), a holder joining names `row` alone: its old parent let go. */
export function mirrorWrites(
	row: string,
	prop: string,
	next: readonly string[],
	holders: readonly Row[],
	one = false
): { writes: MirrorWrite[]; full: string[] } {
	const wanted = new Set(next);
	const writes: MirrorWrite[] = [];
	const full: string[] = [];
	for (const holder of holders) {
		const value = holder.values.get(prop);
		const held = value !== undefined && 'rows' in value ? value.rows : [];
		const names = held.includes(row);
		const want = wanted.has(holder.id);
		if (names === want) continue;
		if (!want) {
			const rest = held.filter((id) => id !== row);
			writes.push({ row: holder.id, prop, value: rest.length === 0 ? null : { rows: rest } });
		} else if (one) writes.push({ row: holder.id, prop, value: { rows: [row] } });
		else if (held.length >= ROWS_MAX) full.push(holder.id);
		else writes.push({ row: holder.id, prop, value: { rows: [...held, row] } });
	}
	return { writes, full };
}
