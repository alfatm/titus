// Automations of a database (D-069): when a row is added, or a property of it changes, set these of its properties. They
// are kept in the database's document, root map `automations`, an entry an automation, ordered and deleted as views
// are; each property an automation sets is a key of its own map `sets`, so two members setting two properties of one
// automation keep both. Nobody's server runs them: the browser of the member who acted adds what they set to the act
// itself, one step with it. Read against the properties as stored: an automation naming a property gone, retyped or
// worked out, or an option gone, reads with its fault and does nothing until mended; nothing of it is dropped.

import * as Y from 'yjs';

import { liveEntries } from './read';
import type { CellSet } from './rows.svelte';
import { NAME_MAX, TITLE, fieldOf, isComputed, validId } from './types';
import type { Database, Field, PropertyType, Value } from './types';
import { kindOf, readValue, sameValue, valueFor } from './values';
import type { ValueKind } from './values';

/** The root map of a database's document that holds its automations. */
export const AUTOMATIONS = 'automations';
/** The most automations a database keeps; past it the first in order act. */
export const AUTOMATIONS_MAX = 50;
/** The most properties one automation sets. */
export const SETS_MAX = 20;

/** What an automation writes into a property: nothing, the day it runs (a date), whoever acted (a person), or a value as
 * a row stores it. */
export type SetTo = { clear: true } | { today: true } | { actor: true } | { value: Value };

/** When an automation acts: a property of a row changes, to `to` when given (an option's id for a status or a select, a
 * tick or its absence for a checkbox). */
export interface Trigger {
	prop: string;
	to?: string | boolean;
}

/** Why an automation does nothing: what it names is deleted (`gone`), of a type it no longer fits (`retyped`), worked out
 * (`computed`), or an option it names is deleted (`option`); where: in its *when* or in what it sets. */
export interface AutomationFault {
	where: 'when' | 'set';
	prop: string;
	why: 'gone' | 'retyped' | 'computed' | 'option';
}

export interface Automation {
	id: string;
	name: string;
	off: boolean;
	/** Null: when a row is added. */
	on: Trigger | null;
	/** In the properties' order. */
	sets: Array<{ prop: string; to: SetTo }>;
	/** The first fault found, the *when* before the sets; null: it acts. */
	fault: AutomationFault | null;
}

/** The types an automation writes: offidia's and people. Never the title, a relation, files or a worked-out type. */
const SETTABLE: ReadonlySet<PropertyType> = new Set(['select', 'status', 'multi_select', 'checkbox', 'date', 'text', 'number', 'url', 'email', 'phone', 'person']);

/** The types whose *when* may name the value written. */
const TO_TYPES: ReadonlySet<PropertyType> = new Set(['select', 'status', 'checkbox']);

/** Whether a change of `field` may set an automation off: the title, or any property a member writes into this row. The
 * other side of a relation is written into other rows (D-055), and holds nothing of its own to compare. */
export function triggers(field: Field): boolean {
	return field.type === 'title' || (!isComputed(field) && field.mirror === undefined);
}

/** Whether an automation's *when* may name the value `field` changes to. */
export function triggersTo(field: Field): boolean {
	return field.type !== 'title' && TO_TYPES.has(field.type);
}

/** Whether an automation may set `field`. */
export function settable(field: Field): boolean {
	return field.type !== 'title' && SETTABLE.has(field.type) && !isComputed(field);
}

/** What a stored *when* reads as; undefined for a malformed one, which names nothing. A `to` no shape allows reads as the
 * empty id, which no option bears: at fault, never as any value. */
function readTrigger(map: Y.Map<unknown>): Trigger | null | undefined {
	if (map.get('on') !== 'edit') return null;
	const prop = map.get('prop');
	if (!validId(prop)) return undefined;
	const to = map.get('to');
	if (to === undefined) return { prop };
	return { prop, to: typeof to === 'boolean' || validId(to) ? to : '' };
}

/** A stored set as its shape allows it; undefined for anything else. */
export function readSet(raw: unknown): SetTo | undefined {
	if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
	const o = raw as Record<string, unknown>;
	const keys = Object.keys(o);
	if (keys.length !== 1) return undefined;
	if (o.clear === true) return { clear: true };
	if (o.today === true) return { today: true };
	if (o.actor === true) return { actor: true };
	const value = readValue(o.value);
	return value === undefined ? undefined : { value };
}

/** Why `on` cannot act over `database`; null: it can. */
function triggerFault(on: Trigger | undefined, database: Database): AutomationFault | null {
	if (on === undefined) return { where: 'when', prop: '', why: 'gone' };
	const field = fieldOf(database, on.prop);
	const fault = (why: AutomationFault['why']): AutomationFault => ({ where: 'when', prop: on.prop, why });
	if (field === undefined) return fault('gone');
	if (field.type !== 'title' && isComputed(field)) return fault('computed');
	if (!triggers(field)) return fault('retyped');
	if (on.to === undefined) return null;
	if (!triggersTo(field) || (typeof on.to === 'boolean') !== (field.type === 'checkbox')) return fault('retyped');
	if (typeof on.to === 'string' && !field.options.some((o) => o.id === on.to)) return fault('option');
	return null;
}

/** Why setting `prop` to `to` cannot be done over `database`; null: it can. A set its shape does not allow is `retyped`. */
function setFault(prop: string, to: SetTo | undefined, database: Database): AutomationFault | null {
	const field = prop === TITLE ? undefined : fieldOf(database, prop);
	const fault = (why: AutomationFault['why']): AutomationFault => ({ where: 'set', prop, why });
	if (field === undefined) return fault(prop === TITLE ? 'retyped' : 'gone');
	if (isComputed(field)) return fault('computed');
	if (!settable(field) || to === undefined) return fault('retyped');
	if ('clear' in to) return null;
	if ('today' in to) return field.type === 'date' ? null : fault('retyped');
	if ('actor' in to) return field.type === 'person' ? null : fault('retyped');
	const value = to.value;
	if (kindOf(field.type) !== valueKind(value)) return fault('retyped');
	if (!('options' in value)) return null;
	if (field.type !== 'multi_select' && value.options.length !== 1) return fault('retyped');
	const live = new Set(field.options.map((o) => o.id));
	return value.options.every((id) => live.has(id)) ? null : fault('option');
}

/** The kind of a value: the key that names it. */
function valueKind(value: Value): ValueKind {
	return 'date' in value ? 'date' : (Object.keys(value)[0] as ValueKind);
}

/** The automations of a database's document, in order, each read against `database` (its properties as stored): at most
 * `AUTOMATIONS_MAX`, each with at most `SETS_MAX` sets, in the properties' order. */
export function readAutomations(doc: Y.Doc, database: Database): Automation[] {
	const order = new Map(database.properties.map((p, i) => [p.id, i]));
	const rank = (prop: string): number => order.get(prop) ?? database.properties.length;
	return liveEntries(doc.getMap<unknown>(AUTOMATIONS))
		.slice(0, AUTOMATIONS_MAX)
		.map(({ id, map }) => {
			const name = map.get('name');
			const on = readTrigger(map);
			const raw = map.get('sets');
			const stored: Array<{ prop: string; to: SetTo | undefined }> = [];
			if (raw instanceof Y.Map) raw.forEach((value: unknown, prop: string) => {
				if (validId(prop)) stored.push({ prop, to: readSet(value) });
			});
			stored.sort((a, b) => rank(a.prop) - rank(b.prop) || (a.prop < b.prop ? -1 : a.prop > b.prop ? 1 : 0));
			const kept = stored.slice(0, SETS_MAX);
			let fault = on === null ? null : triggerFault(on, database);
			for (const one of kept) fault ??= setFault(one.prop, one.to, database);
			const sets = kept.flatMap((one) => (one.to === undefined ? [] : [{ prop: one.prop, to: one.to }]));
			return {
				id,
				name: typeof name === 'string' ? name.slice(0, NAME_MAX) : '',
				off: map.get('off') === true,
				on: on === undefined ? { prop: '' } : on,
				sets,
				fault
			};
		});
}

/** How many automations act: on, and with no fault. */
export function acting(automations: readonly Automation[]): number {
	return automations.filter((a) => !a.off && a.fault === null).length;
}

/** What the act brings about: the member who acted and the day. */
export interface Acting {
	/** The member's id: what *Whoever acted* sets. */
	actor: string;
	/** `YYYY-MM-DD`, the member's own day: what *Today* sets. */
	today: string;
}

/** The value `to` writes; undefined for nothing to write (whoever acted, when nobody is known). */
function written(to: SetTo, acted: Acting): Value | null | undefined {
	if ('clear' in to) return null;
	if ('today' in to) return { date: acted.today };
	if ('actor' in to) return acted.actor === '' ? undefined : { people: [acted.actor] };
	return to.value;
}

/** What the automations matched by `match` write into one row, in their order, a later one's write of a property standing
 * over an earlier's. None sees what another wrote. */
function writesOf(automations: readonly Automation[], database: Database, match: (on: Trigger | null) => boolean, acted: Acting): Map<string, { field: Field; value: Value | null }> {
	const out = new Map<string, { field: Field; value: Value | null }>();
	for (const a of automations) {
		if (a.off || a.fault !== null || !match(a.on)) continue;
		for (const { prop, to } of a.sets) {
			const field = fieldOf(database, prop);
			const value = written(to, acted);
			if (field !== undefined && value !== undefined) out.set(prop, { field, value });
		}
	}
	return out;
}

/** Whether a change of `field` from `was` to `now` (as stored) sets off `on`: the value as the field reads it changed,
 * and, with `to`, it is `to` now and was not before. */
export function fires(on: Trigger, field: Field, was: Value | undefined, now: Value | undefined): boolean {
	if (on.prop !== field.id) return false;
	const before = field.type === 'title' ? was : valueFor(field, was);
	const after = field.type === 'title' ? now : valueFor(field, now);
	if (sameValue(before, after)) return false;
	if (on.to === undefined) return true;
	if (typeof on.to === 'boolean') return (after !== undefined) === on.to && (before !== undefined) !== on.to;
	const first = (v: Value | undefined): string | undefined => (v !== undefined && 'options' in v ? v.options[0] : undefined);
	return first(after) === on.to && first(before) !== on.to;
}

/**
 * A member's act on cells, `cells`, with what the automations write after it: each cell whose value changes from what
 * `was` says the row holds sets off the automations of its property, and what they write is one with the act, a cell
 * of the act that an automation writes too taking the automation's value. What an automation wrote sets off none.
 */
export function withAutomations(
	automations: readonly Automation[],
	database: Database,
	cells: readonly CellSet[],
	was: (row: string, prop: string) => Value | undefined,
	acted: Acting
): CellSet[] {
	if (!automations.some((a) => a.on !== null && !a.off && a.fault === null)) return [...cells];
	const byRow = new Map<string, Array<{ field: Field; was: Value | undefined; now: Value | undefined }>>();
	for (const cell of cells) {
		if (!triggers(cell.field)) continue;
		const list = byRow.get(cell.row) ?? [];
		list.push({ field: cell.field, was: was(cell.row, cell.field.id), now: cell.value ?? undefined });
		byRow.set(cell.row, list);
	}
	const writes = new Map<string, Map<string, { field: Field; value: Value | null }>>();
	for (const [row, changed] of byRow) {
		const match = (on: Trigger | null): boolean => on !== null && changed.some((c) => fires(on, c.field, c.was, c.now));
		const out = writesOf(automations, database, match, acted);
		if (out.size > 0) writes.set(row, out);
	}
	if (writes.size === 0) return [...cells];
	const merged = cells.map((cell) => {
		const over = writes.get(cell.row)?.get(cell.field.id);
		if (over === undefined) return cell;
		writes.get(cell.row)?.delete(cell.field.id);
		return { row: cell.row, field: over.field, value: over.value };
	});
	for (const [row, out] of writes) for (const { field, value } of out.values()) merged.push({ row, field, value });
	return merged;
}

/** The values a row is made with, `values` (the filter's, the group's, the template's, the form's), with what the
 * automations of a row added write over them. */
export function addedValues(automations: readonly Automation[], database: Database, values: ReadonlyMap<string, Value>, acted: Acting): Map<string, Value> {
	const out = new Map(values);
	for (const [prop, { value }] of writesOf(automations, database, (on) => on === null, acted)) {
		if (value === null) out.delete(prop);
		else out.set(prop, value);
	}
	return out;
}

/** What `sets` holds as the shape stores it: a plain copy, `value` as `readValue` leaves it. */
export function storedSet(to: SetTo): Record<string, unknown> {
	if ('value' in to) return { value: readValue(to.value) };
	return { ...to };
}
