// A button property (D-071): a press does in its steps, from the top, what a member would do by hand in several
// places. Its steps are kept on the property, under `steps`, a map of entries by id ordered by `pos` as options are, so
// two members editing two steps keep both; a step's `sets` is a map by property, as an automation's is (D-069). Nothing
// is held in a row. The pure part lives here: the shape read, each step's fault, and a press worked out, over the
// databases it needs as they were read, into the writes of each part between two questions. Nobody's server runs a
// press: the browser of the member who pressed writes what it works out, with that member's rights (D-002).

import * as Y from 'yjs';

import { drawKeys, rekeyed } from '#lib/editor/model/order';
import { LOCAL } from '#lib/editor/model/page';
import { COLOR_NAMES } from '#lib/editor/model/schema';
import { addedValues } from './automations';
import type { Acting, Automation } from './automations';
import { applyFilter, cleanFilter } from './filter';
import { fieldsOf, formulasOf, withFormulas } from './formula/columns';
import { FORMULA_MAX } from './formula/parse';
import { liveEntries } from './read';
import { NAME_MAX, PEOPLE_MAX, ROWS_MAX, TEXT_MAX, TITLE, VALUE_OPTIONS_MAX, fieldMap, fieldOf, newId, validId } from './types';
import type { Database, Field, Filter, PropertyType, RelatedState, Row, Value, Words } from './types';
import { kindOf, readValue, rowValue, sameValue, shown, validPageId, valueFor } from './values';

/** The key of a button's steps on its property's entry. */
export const STEPS = 'steps';
/** The most steps a button keeps; past it the first in order act. */
export const STEPS_MAX = 20;
/** The most properties one step sets. */
export const STEP_SETS_MAX = 20;
/** Past this many rows to change, a press asks first with the number. */
export const PRESS_ASK = 50;
/** Past this many rows to change, a press is refused. */
export const PRESS_MAX = 500;
/** The longest label, question, answer word and address, in characters. */
export const LABEL_MAX = NAME_MAX;
export const ASK_MAX = 500;
export const WORD_MAX = 40;
export const URL_MAX = 2000;
/** The longest icon a step sets, in characters. */
export const ICON_MAX = 300;

export type StepKind = 'edit' | 'add' | 'open' | 'ask' | 'icon';
export const STEP_KINDS: readonly StepKind[] = ['edit', 'add', 'open', 'ask', 'icon'];

/** How a set changes a list (options, people, related rows): adds to it, takes from it, or turns each over; absent: the
 * list given replaces it. */
export type Mode = 'add' | 'remove' | 'toggle';
export const MODES: readonly Mode[] = ['add', 'remove', 'toggle'];

/**
 * What a step writes into one property: what an automation writes (nothing, *Today*, whoever pressed, a value), and
 * *Now* for a date with a time; a list changed by `mode`; a number moved by `plus`; a checkbox turned over; the pressed
 * row (`self`) or the row a step made (`made`) in a relation; the pressed row's value of another property (`copy`); a
 * formula's result over the pressed row, its text as stored (`prop("#<id>")`). A text's `{{#<id>}}` is replaced by the
 * pressed row's value of that property.
 */
export type ButtonSet =
	| { clear: true }
	| { today: true }
	| { now: true }
	| { actor: true }
	| { value: Value; mode?: Mode }
	| { plus: number }
	| { flip: true }
	| { self: true; mode?: Mode }
	| { made: string; mode?: Mode }
	| { copy: string }
	| { formula: string };

/** Whose properties an edit or an icon changes: the pressed row; the row an earlier step made; the rows the pressed row's
 * relation names; the rows of a database (null: this one) that pass a filter (null: every row). */
export type Target = { of: 'this' } | { of: 'made'; step: string } | { of: 'rel'; prop: string } | { of: 'db'; db: string | null; filter: Filter | null };

/** What an open shows: the pressed row, the row an earlier step made, a page, or an address (`{{#<id>}}` replaced). */
export type OpenTarget = { of: 'this' } | { of: 'made'; step: string } | { of: 'page'; page: string } | { of: 'url'; url: string };

/** One property a step sets; `to` undefined for a set in no shape, which is at fault. */
export interface StepSet {
	prop: string;
	to: ButtonSet | undefined;
}

export type Step =
	| { id: string; kind: 'edit'; target: Target; sets: StepSet[] }
	| { id: string; kind: 'add'; db: string | null; sets: StepSet[] }
	| { id: string; kind: 'open'; target: OpenTarget; page: boolean }
	| { id: string; kind: 'ask'; text: string; ok: string; cancel: string }
	| { id: string; kind: 'icon'; target: Target; icon: string };

/** A button as its property keeps it: its label (empty: the property's name), its colour (one of the options'; absent:
 * the default), its steps in order. */
export interface Button {
	label: string;
	color?: string;
	steps: Step[];
}

// ---- Read ------------------------------------------------------------------------------------------------------------

type YEntry = Y.Map<unknown>;

function str(raw: unknown, max: number): string {
	return typeof raw === 'string' ? raw.slice(0, max) : '';
}

/** A stored set as its shape allows it; undefined for anything else. */
export function readButtonSet(raw: unknown): ButtonSet | undefined {
	if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
	const o = raw as Record<string, unknown>;
	const keys = Object.keys(o);
	const mode = MODES.find((one) => one === o.mode);
	const withMode = keys.length === 2 && keys.includes('mode') && mode !== undefined;
	if (keys.length !== 1 && !withMode) return undefined;
	if (o.clear === true && !withMode) return { clear: true };
	if (o.today === true && !withMode) return { today: true };
	if (o.now === true && !withMode) return { now: true };
	if (o.actor === true && !withMode) return { actor: true };
	if (o.flip === true && !withMode) return { flip: true };
	if (typeof o.plus === 'number' && Number.isFinite(o.plus) && !withMode) return { plus: o.plus };
	if (validId(o.copy) && !withMode) return { copy: o.copy };
	if (typeof o.formula === 'string' && o.formula.length <= FORMULA_MAX && !withMode) return { formula: o.formula };
	if (o.self === true) return mode === undefined ? { self: true } : { self: true, mode };
	if (validId(o.made)) return mode === undefined ? { made: o.made } : { made: o.made, mode };
	if ('value' in o) {
		const value = readValue(o.value);
		if (value === undefined) return undefined;
		return mode === undefined ? { value } : { value, mode };
	}
	return undefined;
}

/** What a set holds as the shape stores it: a plain copy. */
export function storedButtonSet(to: ButtonSet): Record<string, unknown> {
	if ('value' in to) return to.mode === undefined ? { value: readValue(to.value) } : { value: readValue(to.value), mode: to.mode };
	return { ...to };
}

function readSets(raw: unknown): StepSet[] {
	const out: StepSet[] = [];
	if (raw instanceof Y.Map) raw.forEach((value: unknown, prop: string) => {
		if (validId(prop)) out.push({ prop, to: readButtonSet(value) });
	});
	// the title first, then by id: the same order on every client; the editor shows them in the properties' order
	out.sort((a, b) => (a.prop === TITLE ? -1 : b.prop === TITLE ? 1 : a.prop < b.prop ? -1 : a.prop > b.prop ? 1 : 0));
	return out.slice(0, STEP_SETS_MAX);
}

function readTarget(map: YEntry): Target {
	const target = map.get('target');
	if (target === 'made') return { of: 'made', step: str(map.get('from'), 64) };
	if (target === 'rel') return { of: 'rel', prop: str(map.get('rel'), 64) };
	if (target === 'db') {
		const db = map.get('db');
		return { of: 'db', db: validPageId(db) ? db : null, filter: cleanFilter(map.get('filter'), null) };
	}
	return { of: 'this' };
}

function readOpen(map: YEntry): OpenTarget {
	const target = map.get('target');
	if (target === 'made') return { of: 'made', step: str(map.get('from'), 64) };
	if (target === 'page') return { of: 'page', page: str(map.get('page'), 64) };
	if (target === 'url') return { of: 'url', url: str(map.get('url'), URL_MAX) };
	return { of: 'this' };
}

/** A button's settings as its property's entry stores them, read tolerantly: a step of no kind is skipped. */
export function readButton(entry: YEntry): Button {
	const button: Button = { label: str(entry.get('label'), LABEL_MAX), steps: [] };
	const color = entry.get('color');
	if (typeof color === 'string' && COLOR_NAMES.includes(color)) button.color = color;
	for (const { id, map } of liveEntries(entry.get(STEPS))) {
		if (button.steps.length >= STEPS_MAX) break;
		const kind = map.get('kind');
		if (kind === 'edit') button.steps.push({ id, kind, target: readTarget(map), sets: readSets(map.get('sets')) });
		else if (kind === 'add') {
			const db = map.get('db');
			button.steps.push({ id, kind, db: validPageId(db) ? db : null, sets: readSets(map.get('sets')) });
		} else if (kind === 'open') button.steps.push({ id, kind, target: readOpen(map), page: map.get('how') === 'page' });
		else if (kind === 'ask') button.steps.push({ id, kind, text: str(map.get('text'), ASK_MAX), ok: str(map.get('ok'), WORD_MAX), cancel: str(map.get('cancel'), WORD_MAX) });
		else if (kind === 'icon') button.steps.push({ id, kind, target: readTarget(map), icon: str(map.get('icon'), ICON_MAX) });
	}
	return button;
}

// ---- `{{Property}}` ------------------------------------------------------------------------------------------------

const TEMPLATE = /\{\{\s*([^{}]+?)\s*\}\}/g;

/** The ids a stored text names as `{{#<id>}}`. */
export function templateIds(stored: string): string[] {
	const out: string[] = [];
	for (const match of stored.matchAll(TEMPLATE)) {
		const inner = match[1] ?? '';
		if (inner.startsWith('#')) out.push(inner.slice(1));
	}
	return out;
}

/** A typed text as stored: each `{{Name}}` naming a live property (or the title) by its name becomes `{{#<id>}}`; a name
 * two bear, or none, is the fault, naming it. */
export function templateToStored(typed: string, fields: readonly Field[]): { text: string } | { fault: string } {
	let fault: string | undefined;
	const text = typed.replace(TEMPLATE, (whole, inner: string) => {
		if (inner.startsWith('#') && fields.some((f) => f.id === inner.slice(1))) return `{{${inner}}}`;
		const named = fields.filter((f) => nameOf(f) === inner);
		if (named.length !== 1) {
			fault ??= inner;
			return whole;
		}
		return `{{#${named[0].id}}}`;
	});
	return fault === undefined ? { text } : { fault };
}

/** A stored text as typed: each `{{#<id>}}` by its property's name, by its id where the name is one two bear or none. */
export function templateToTyped(stored: string, fields: readonly Field[]): string {
	return stored.replace(TEMPLATE, (whole, inner: string) => {
		if (!inner.startsWith('#')) return whole;
		const field = fields.find((f) => f.id === inner.slice(1));
		if (field === undefined) return whole;
		const name = nameOf(field);
		const twice = fields.filter((f) => nameOf(f) === name).length > 1;
		return twice || name === '' || name.startsWith('#') ? whole : `{{${name}}}`;
	});
}

function nameOf(field: Field): string {
	return field.name;
}

/** A stored text with each `{{#<id>}}` replaced by `row`'s value of that field as a cell shows it, encoded for an
 * address when `encode`; a name of no field stays as it is. */
export function fillTemplate(stored: string, row: Row, fields: ReadonlyMap<string, Field>, words: Words, encode = false): string {
	return stored.replace(TEMPLATE, (whole, inner: string) => {
		const field = inner.startsWith('#') ? fields.get(inner.slice(1)) : undefined;
		if (field === undefined) return whole;
		const text = field.type === 'title' ? row.title : shown(field, row, words);
		return encode ? encodeURIComponent(text) : text;
	});
}

// ---- Faults ------------------------------------------------------------------------------------------------------------

/**
 * Why a step does nothing: a property it names is gone (`gone`), of a type it no longer fits or set in a way its type
 * does not take (`retyped`), worked out (`computed`); an option it names is gone (`option`); its database is deleted
 * (`database`) or in the trash (`trashed`); the step whose row it names is gone or not before it (`step`); its relation
 * is gone (`relation`); its formula does not read (`formula`); its address is no `http(s)` or `mailto` (`url`); its page
 * is no page's (`page`). At a press, a database that cannot be read now (`unread`).
 */
export type StepFault =
	| { why: 'gone' | 'retyped' | 'computed' | 'option'; prop: string }
	| { why: 'database' | 'trashed' | 'step' | 'relation' | 'formula' | 'url' | 'page' | 'unread' };

/** What a button's faults are read against: this database (its page's id, its properties as stored, as seen with its
 * formulas' result types) and the others it names, as they stand. */
export interface ButtonWorld {
	id: string;
	database: Database;
	/** Another database's properties, or where it stands; this database's own for `id`. */
	other(db: string): Database | RelatedState;
}

/** The types a step may set: an automation's, the title and a relation. Never files, nor a worked-out type. */
const SETTABLE: ReadonlySet<PropertyType | 'title'> = new Set([
	'title',
	'select',
	'status',
	'multi_select',
	'checkbox',
	'date',
	'text',
	'number',
	'url',
	'email',
	'phone',
	'person',
	'relation'
]);

/** Whether a step may set `field`: never the other side of a relation, whose own database holds it (D-055). */
export function buttonSettable(field: Field): boolean {
	return SETTABLE.has(field.type) && field.mirror === undefined && field.computed !== true;
}

/** The types whose lists a set may add to, take from or turn over. */
const LISTS: ReadonlySet<PropertyType | 'title'> = new Set(['multi_select', 'person', 'relation']);

/** The kind a field's values are, the title's a text. */
function kindOfField(field: Field): ReturnType<typeof kindOf> {
	return field.type === 'title' ? 'text' : kindOf(field.type);
}

/** The kind of a value: the key that names it. */
function valueKind(value: Value): ReturnType<typeof kindOf> {
	return 'date' in value ? 'date' : (Object.keys(value)[0] as ReturnType<typeof kindOf>);
}

/** The database the target of a step's rows is in: its id, or the fault. */
function targetDb(target: Target, before: readonly Step[], world: ButtonWorld): { db: string } | { fault: StepFault } {
	if (target.of === 'this') return { db: world.id };
	if (target.of === 'made') {
		const made = before.find((s) => s.id === target.step);
		return made?.kind === 'add' ? { db: made.db ?? world.id } : { fault: { why: 'step' } };
	}
	if (target.of === 'rel') {
		const rel = fieldOf(world.database, target.prop);
		return rel?.type === 'relation' && rel.target !== undefined ? { db: rel.target } : { fault: { why: 'relation' } };
	}
	return { db: target.db ?? world.id };
}

/** The properties of the database `db`, or why there are none to set. A database being read or refused is no fault in
 * the editor: the press says so. */
function databaseOf(db: string, world: ButtonWorld): Database | StepFault | null {
	const other = db === world.id ? world.database : world.other(db);
	if (other === 'gone') return { why: 'database' };
	if (other === 'trashed') return { why: 'trashed' };
	return typeof other === 'string' ? null : other;
}

/** The id of the formula a set's result is worked out under: no property's. */
const PROBE = 'button-formula';

/** The type a formula's result is over `database`, or its fault. */
function formulaType(expr: string, database: Database, words: Words): 'number' | 'text' | 'checkbox' | 'date' | null {
	const { columns } = withFormulas([], fieldsOf(database), [...formulasOf(database), { id: PROBE, expr }], words);
	const column = columns.get(PROBE);
	return column === undefined || 'fault' in column || expr.trim() === '' ? null : column.type;
}

/** The types a formula's result may be written into, by the result's type. */
const FORMULA_INTO: Readonly<Record<'number' | 'text' | 'checkbox' | 'date', ReadonlySet<PropertyType | 'title'>>> = {
	number: new Set(['number']),
	checkbox: new Set(['checkbox']),
	date: new Set(['date']),
	text: new Set(['title', 'text', 'url', 'email', 'phone', 'select', 'status', 'multi_select'])
};

/** Why setting `prop` of `into` to `to` cannot be done; null: it can. */
function setFault(prop: string, to: ButtonSet | undefined, into: Database, before: readonly Step[], world: ButtonWorld, words: Words): StepFault | null {
	const field = fieldOf(into, prop);
	const fault = (why: 'gone' | 'retyped' | 'computed' | 'option', at = prop): StepFault => ({ why, prop: at });
	if (field === undefined) return fault('gone');
	if (field.type !== 'title' && (field.computed === true || field.type === 'formula' || field.type === 'rollup')) return fault('computed');
	if (!buttonSettable(field) || to === undefined) return fault('retyped');
	if ('clear' in to) return null;
	if ('today' in to || 'now' in to) return field.type === 'date' ? null : fault('retyped');
	if ('actor' in to) return field.type === 'person' ? null : fault('retyped');
	if ('plus' in to) return field.type === 'number' ? null : fault('retyped');
	if ('flip' in to) return field.type === 'checkbox' ? null : fault('retyped');
	if ('self' in to || 'made' in to) {
		if (field.type !== 'relation') return fault('retyped');
		if ('self' in to) return field.target === world.id ? null : fault('retyped');
		const made = before.find((s) => s.id === to.made);
		if (made?.kind !== 'add') return { why: 'step' };
		return field.target === (made.db ?? world.id) ? null : fault('retyped');
	}
	if ('copy' in to) {
		const source = fieldOf(world.database, to.copy);
		if (source === undefined) return fault('gone', to.copy);
		if (source.type === 'button') return fault('retyped', to.copy);
		if (kindOfField(source) === undefined || kindOfField(source) !== kindOfField(field)) return fault('retyped', to.copy);
		if (field.type === 'relation' && source.target !== field.target) return fault('retyped', to.copy);
		return null;
	}
	if ('formula' in to) {
		const type = formulaType(to.formula, world.database, words);
		if (type === null) return { why: 'formula' };
		return FORMULA_INTO[type].has(field.type) ? null : fault('retyped');
	}
	const value = to.value;
	if (kindOfField(field) !== valueKind(value)) return fault('retyped');
	if (to.mode !== undefined && !LISTS.has(field.type)) return fault('retyped');
	if ('text' in value) {
		const fields = fieldMap(world.database);
		const gone = templateIds(value.text).find((id) => !fields.has(id));
		return gone === undefined ? null : fault('gone', gone);
	}
	if (!('options' in value)) return null;
	if (field.type !== 'multi_select' && value.options.length !== 1) return fault('retyped');
	const live = new Set(field.options.map((o) => o.id));
	return value.options.every((id) => live.has(id)) ? null : fault('option');
}

/** Whether an address may be opened: `http(s)` or `mailto`, as links in text are. */
export function openable(url: string): boolean {
	return /^(?:https?:\/\/|mailto:)/i.test(url.trim());
}

/** Why step `index` of `steps` does nothing; null: it acts. `words` checks a formula's text. */
export function stepFault(steps: readonly Step[], index: number, world: ButtonWorld, words: Words): StepFault | null {
	const step = steps[index];
	if (step === undefined) return null;
	const before = steps.slice(0, index);
	if (step.kind === 'ask') return null;
	if (step.kind === 'open') {
		const target = step.target;
		if (target.of === 'made') return before.find((s) => s.id === target.step)?.kind === 'add' ? null : { why: 'step' };
		if (target.of === 'page') return validPageId(target.page) ? null : { why: 'page' };
		if (target.of === 'url') {
			const fields = fieldMap(world.database);
			const gone = templateIds(target.url).find((id) => !fields.has(id));
			if (gone !== undefined) return { why: 'gone', prop: gone };
			// an address that is wholly a property's value is checked when pressed
			return /^\s*\{\{[^{}]+\}\}/.test(target.url) || openable(target.url) ? null : { why: 'url' };
		}
		return null;
	}
	const at = step.kind === 'add' ? { db: step.db ?? world.id } : targetDb(step.target, before, world);
	if ('fault' in at) return at.fault;
	const database = databaseOf(at.db, world);
	if (database !== null && 'why' in database) return database;
	if (step.kind === 'edit' && step.target.of === 'rel') {
		const rel = fieldOf(world.database, step.target.prop);
		if (rel?.type !== 'relation') return { why: 'relation' };
	}
	if (step.kind === 'icon' || database === null) return null;
	for (const one of step.sets) {
		const fault = setFault(one.prop, one.to, database, before, world, words);
		if (fault !== null) return fault;
	}
	return null;
}

/** The first step at fault, and why; null: the button acts. */
export function buttonFault(button: Button, world: ButtonWorld, words: Words): { step: number; fault: StepFault } | null {
	for (let i = 0; i < button.steps.length; i++) {
		const fault = stepFault(button.steps, i, world, words);
		if (fault !== null) return { step: i, fault };
	}
	return null;
}

// ---- A press -------------------------------------------------------------------------------------------------------------

/** A cell a press writes: the row of the database `db`, the field, the value; null clears. */
export interface PressWrite {
	db: string;
	row: string;
	field: Field;
	value: Value | null;
}

/** A row a press makes in the database `db`, under the id drawn for it, with its title and values. */
export interface PressMade {
	step: string;
	db: string;
	id: string;
	title: string;
	values: Map<string, Value>;
}

/** What a press opens: a page (with `db` the database it is a row of, or null for a page of no database the press
 * knows), shown as a page rather than in the panel when `page`; or an address in a new tab. */
export type PressOpen = { url: string } | { row: string; db: string | null; page: boolean };

/** The writes between two questions: one step of Ctrl+Z; the rows made, the icons set, then what is opened. */
export interface PressPart {
	writes: PressWrite[];
	made: PressMade[];
	icons: Array<{ db: string; row: string; icon: string }>;
	opens: PressOpen[];
}

/** A press worked out: parts, a question between each two (with the place of its step); how many rows it changes, those
 * it makes aside. */
export interface Press {
	parts: PressPart[];
	asks: Array<{ step: number; text: string; ok: string; cancel: string }>;
	changes: number;
}

/** Where a press goes on after a question: the place of the first step to work out, and the rows the parts before it
 * made, by the step that made each. */
export interface PressFrom {
	at: number;
	made: ReadonlyMap<string, { id: string; db: string }>;
}

/** What a press reads beside the faults' world: the rows as each database's readers see them, the pressed row among
 * this database's, the automations of this database, the member and the moment, a fresh id for each row made. */
export interface PressWorld extends ButtonWorld {
	/** This database as its readers see it, each formula under its result's type. */
	seen: Database;
	row: Row;
	/** The rows of a database as its readers see them; undefined while it is not read. */
	rows(db: string): readonly Row[] | undefined;
	automations: readonly Automation[];
	acted: Acting & { now: string };
	words: Words;
	newRow(): string;
}

/** Why a press does nothing at all: a step at fault, said by its place. */
export interface PressRefused {
	step: number;
	fault: StepFault;
}

/** The value of a list after `mode` over `current`. */
function changedList(current: readonly string[], list: readonly string[], mode: Mode | undefined): string[] {
	if (mode === 'add') return [...current, ...list.filter((x) => !current.includes(x))];
	if (mode === 'remove') return current.filter((x) => !list.includes(x));
	if (mode === 'toggle') return [...current.filter((x) => !list.includes(x)), ...list.filter((x) => !current.includes(x))];
	return [...new Set(list)];
}

/** A list as a value of `field`'s kind; null when empty. */
function listValue(field: Field, list: readonly string[]): Value | null {
	if (list.length === 0) return null;
	if (field.type === 'person') return { people: list.slice(0, PEOPLE_MAX) };
	if (field.type === 'relation') return { rows: list.slice(0, ROWS_MAX) };
	return { options: field.type === 'multi_select' ? list.slice(0, VALUE_OPTIONS_MAX) : list.slice(0, 1) };
}

/** The ids a value holds as a list. */
function listOf(value: Value | undefined): string[] {
	if (value === undefined) return [];
	if ('options' in value) return value.options;
	if ('people' in value) return value.people;
	if ('rows' in value) return value.rows;
	return [];
}

/** The options of `field` named by `names`, each once, case kept. */
function optionsNamed(field: Field, names: readonly string[]): string[] {
	const ids = names.flatMap((name) => {
		const found = field.options.find((o) => o.name === name.trim());
		return found === undefined ? [] : [found.id];
	});
	return [...new Set(ids)];
}

/** A text cut to what a value holds. */
function textValue(text: string): Value | null {
	const cut = [...text].slice(0, TEXT_MAX).join('');
	return cut === '' ? null : { text: cut };
}

/** What a set writes into `field` of a row holding `current`: undefined for nothing to write. */
function resolve(
	to: ButtonSet,
	field: Field,
	current: Value | undefined,
	world: PressWorld,
	made: ReadonlyMap<string, string>
): Value | null | undefined {
	const fields = fieldMap(world.seen);
	if ('clear' in to) return null;
	if ('today' in to) return { date: world.acted.today };
	if ('now' in to) return { date: world.acted.now };
	if ('actor' in to) return world.acted.actor === '' ? undefined : { people: [world.acted.actor] };
	if ('flip' in to) return current !== undefined && 'check' in current ? null : { check: true };
	if ('plus' in to) {
		const was = current !== undefined && 'number' in current ? current.number : 0;
		const next = Number((was + to.plus).toFixed(10));
		return Number.isFinite(next) ? { number: next } : undefined;
	}
	if ('self' in to) return listValue(field, changedList(listOf(current), [world.row.id], to.mode));
	if ('made' in to) {
		const id = made.get(to.made);
		return id === undefined ? undefined : listValue(field, changedList(listOf(current), [id], to.mode));
	}
	if ('copy' in to) {
		const source = fields.get(to.copy);
		if (source === undefined) return undefined;
		const value = rowValue(source, world.row);
		if (value === undefined) return null;
		if ('options' in value) {
			const names = value.options.map((id) => source.options.find((o) => o.id === id)?.name ?? '');
			return listValue(field, optionsNamed(field, names));
		}
		return field.type === 'title' ? ('text' in value ? textValue(value.text) : undefined) : (valueFor(field, value) ?? null);
	}
	if ('formula' in to) {
		const { rows } = withFormulas([world.row], fieldsOf(world.seen), [...formulasOf(world.database), { id: PROBE, expr: to.formula }], world.words);
		const result = rows[0]?.values.get(PROBE);
		if (result === undefined) return null;
		if ('text' in result && (field.type === 'select' || field.type === 'status' || field.type === 'multi_select')) {
			const names = field.type === 'multi_select' ? result.text.split(', ') : [result.text];
			return listValue(field, optionsNamed(field, names));
		}
		return field.type === 'title' ? ('text' in result ? textValue(result.text) : undefined) : (valueFor(field, result) ?? null);
	}
	const value = to.value;
	if ('text' in value) return textValue(fillTemplate(value.text, world.row, fields, world.words));
	if (to.mode !== undefined || 'people' in value || 'rows' in value || ('options' in value && field.type === 'multi_select')) {
		return listValue(field, changedList(listOf(current), listOf(value), to.mode));
	}
	return value;
}

/** The rows of `db` as read, or why they cannot be: the database is not read now. */
function rowsOf(db: string, world: PressWorld): readonly Row[] | StepFault {
	const other = db === world.id ? world.database : world.other(db);
	if (other === 'gone') return { why: 'database' };
	if (other === 'trashed') return { why: 'trashed' };
	if (typeof other === 'string') return { why: 'unread' };
	return world.rows(db) ?? { why: 'unread' };
}

/** The properties of `db` as read, this database's as seen. */
function propsOf(db: string, world: PressWorld): Database | undefined {
	if (db === world.id) return world.seen;
	const other = world.other(db);
	return typeof other === 'string' ? undefined : other;
}

/** A row being written in a press: its values as they stand after the steps so far. */
interface Working {
	db: string;
	row: Row;
	title: string;
	values: Map<string, Value>;
}

/**
 * The press of `button` on `world.row`, worked out whole before anything is written: every database it needs read,
 * every step checked; a step at fault, or a database that cannot be read now, refuses it whole, by the step's place.
 * The steps between two questions are one part; a row made is given the values its step and the steps after it in the
 * same part set, and, in this database, what its automations set on a row added; a cell written twice holds its last
 * value. An open of nothing that stands (a made row not made, a page of no shape) is passed over.
 *
 * After a question the rest is worked out again from `from.at` over the world as it stands then (`from.made`: the rows
 * the parts before made), so what a colleague wrote while the question stood is read, not overwritten.
 */
export function planPress(button: Button, world: PressWorld, from: PressFrom = { at: 0, made: new Map() }): Press | PressRefused {
	const steps = button.steps;
	for (let i = from.at; i < steps.length; i++) {
		const fault = stepFault(steps, i, world, world.words);
		if (fault !== null) return { step: i, fault };
	}
	const parts: PressPart[] = [];
	const asks: Press['asks'] = [];
	const made = new Map<string, string>();
	const madeDb = new Map<string, string>();
	for (const [step, one] of from.made) {
		made.set(step, one.id);
		madeDb.set(step, one.db);
	}
	const changed = new Set<string>();
	const ownFields = fieldMap(world.seen);
	let part: PressPart = { writes: [], made: [], icons: [], opens: [] };
	let working = new Map<string, Working>();
	let madeHere = new Map<string, PressMade>();
	const flush = (): void => {
		for (const w of working.values()) {
			const born = [...madeHere.values()].find((one) => one.id === w.row.id);
			if (born !== undefined) {
				born.values = w.values;
				born.title = w.title;
				continue;
			}
			const fields = propsOf(w.db, world);
			if (fields === undefined) continue;
			if (w.title !== w.row.title) part.writes.push({ db: w.db, row: w.row.id, field: { id: TITLE, name: '', type: 'title', options: [] }, value: w.title === '' ? null : { text: w.title } });
			for (const p of fields.properties) {
				const before = w.row.values.get(p.id);
				const after = w.values.get(p.id);
				if (sameValue(before, after)) continue;
				part.writes.push({ db: w.db, row: w.row.id, field: p, value: after ?? null });
				changed.add(w.row.id);
			}
			if (w.title !== w.row.title) changed.add(w.row.id);
		}
		parts.push(part);
		part = { writes: [], made: [], icons: [], opens: [] };
		working = new Map();
		madeHere = new Map();
	};
	const workingOf = (db: string, row: Row): Working => {
		const key = `${db}/${row.id}`;
		let w = working.get(key);
		if (w === undefined) {
			w = { db, row, title: row.title, values: new Map(row.values) };
			working.set(key, w);
		}
		return w;
	};
	/** The rows a target names, or the fault. */
	const targets = (target: Target): Array<{ db: string; row: Row }> | StepFault => {
		if (target.of === 'this') return [{ db: world.id, row: world.row }];
		if (target.of === 'made') {
			const id = made.get(target.step);
			const db = madeDb.get(target.step);
			if (id === undefined || db === undefined) return [];
			const w = [...working.values()].find((one) => one.row.id === id);
			// made by a part before a question: as its database's rows hold it now, once there
			const row = w?.row ?? world.rows(db)?.find((one) => one.id === id) ?? emptyRow(id);
			return [{ db, row }];
		}
		if (target.of === 'rel') {
			const rel = ownFields.get(target.prop);
			if (rel?.type !== 'relation' || rel.target === undefined) return { why: 'relation' };
			const rows = rowsOf(rel.target, world);
			if (!Array.isArray(rows)) return rows as StepFault;
			const ids = new Set(listOf(rowValue(rel, world.row)));
			return rows.filter((r) => ids.has(r.id)).map((row) => ({ db: rel.target as string, row }));
		}
		const db = target.db ?? world.id;
		const rows = rowsOf(db, world);
		if (!Array.isArray(rows)) return rows as StepFault;
		const props = propsOf(db, world);
		if (props === undefined) return { why: 'unread' };
		const passed = target.filter === null ? rows : applyFilter(rows, cleanFilter(target.filter, fieldMap(props)), props, world.words);
		return passed.map((row) => ({ db, row }));
	};
	const apply = (w: Working, sets: readonly StepSet[]): void => {
		const props = propsOf(w.db, world);
		if (props === undefined) return;
		for (const { prop, to } of sets) {
			const field = fieldOf(props, prop);
			if (field === undefined || to === undefined) continue;
			const current = prop === TITLE ? (w.title === '' ? undefined : { text: w.title }) : valueFor(field, w.values.get(prop));
			const next = resolve(to, field, current, world, made);
			if (next === undefined) continue;
			if (prop === TITLE) w.title = next !== null && 'text' in next ? next.text : '';
			else if (next === null) w.values.delete(prop);
			else w.values.set(prop, next);
		}
	};
	for (let i = from.at; i < steps.length; i++) {
		const step = steps[i];
		if (step.kind === 'ask') {
			flush();
			asks.push({ step: i, text: fillTemplate(step.text, world.row, ownFields, world.words), ok: step.ok, cancel: step.cancel });
			continue;
		}
		if (step.kind === 'open') {
			const target = step.target;
			if (target.of === 'url') {
				const whole = /^\s*\{\{[^{}]+\}\}\s*$/.test(target.url);
				const url = fillTemplate(target.url, world.row, ownFields, world.words, !whole).trim();
				if (openable(url)) part.opens.push({ url });
			} else if (target.of === 'page') part.opens.push({ row: target.page, db: null, page: step.page });
			else if (target.of === 'made') {
				const id = made.get(target.step);
				if (id !== undefined) part.opens.push({ row: id, db: madeDb.get(target.step) ?? null, page: step.page });
			} else part.opens.push({ row: world.row.id, db: world.id, page: step.page });
			continue;
		}
		if (step.kind === 'add') {
			const db = step.db ?? world.id;
			const rows = rowsOf(db, world);
			if (!Array.isArray(rows)) return { step: i, fault: rows as StepFault };
			const id = world.newRow();
			made.set(step.id, id);
			madeDb.set(step.id, db);
			const born: PressMade = { step: step.id, db, id, title: '', values: new Map() };
			madeHere.set(step.id, born);
			part.made.push(born);
			const w = workingOf(db, emptyRow(id));
			// what this database's automations set on a row added stands under what the step sets (D-069)
			if (db === world.id) for (const [prop, value] of addedValues(world.automations, world.database, new Map(), world.acted)) w.values.set(prop, value);
			apply(w, step.sets);
			continue;
		}
		const rows = targets(step.target);
		if (!Array.isArray(rows)) return { step: i, fault: rows as StepFault };
		for (const { db, row } of rows) {
			if (step.kind === 'icon') {
				part.icons.push({ db, row: row.id, icon: fillTemplate(step.icon, world.row, ownFields, world.words) });
				if (!made.has(row.id)) changed.add(row.id);
				continue;
			}
			apply(workingOf(db, row), step.sets);
		}
	}
	flush();
	for (const id of made.values()) changed.delete(id);
	return { parts, asks, changes: changed.size };
}

/** A row not read: one a press makes. */
function emptyRow(id: string): Row {
	return { id, title: '', icon: null, position: '', createdBy: '', createdAt: '', editedBy: '', editedAt: '', number: null, values: new Map() };
}

// ---- The databases a button names -------------------------------------------------------------------------------------

/** The databases whose rows a press of `button` reads, this one (`own`) among them when a step reads or adds to its rows:
 * what a row's page, which reads no database's rows of its own, reads for the press. */
export function pressDatabases(button: Button, database: Database, own: string): string[] {
	const out = new Set<string>();
	for (const step of button.steps) {
		if (step.kind === 'add') out.add(step.db ?? own);
		if (step.kind !== 'edit' && step.kind !== 'icon') continue;
		const target = step.target;
		if (target.of === 'db') out.add(target.db ?? own);
		if (target.of === 'rel') {
			const rel = fieldOf(database, target.prop);
			if (rel?.type === 'relation' && rel.target !== undefined) out.add(rel.target);
		}
	}
	return [...out];
}

/** The other databases the buttons of `database` name: what a press reads beside its own (a relation's are read
 * already). */
export function buttonDatabases(database: Database, own: string): string[] {
	const out = new Set<string>();
	for (const p of database.properties) {
		for (const step of p.button?.steps ?? []) {
			if (step.kind === 'add' && step.db !== null) out.add(step.db);
			if ((step.kind === 'edit' || step.kind === 'icon') && step.target.of === 'db' && step.target.db !== null) out.add(step.target.db);
		}
	}
	out.delete(own);
	return [...out];
}

// ---- Changes ------------------------------------------------------------------------------------------------------------

function put(map: YEntry, key: string, value: unknown): boolean {
	if (value === undefined ? !map.has(key) : map.get(key) === value) return false;
	if (value === undefined) map.delete(key);
	else map.set(key, value);
	return true;
}

function sameJson(a: unknown, b: unknown): boolean {
	return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/** A step to add, its kind's settings with it. */
export type StepInput =
	| { kind: 'edit'; target?: Target }
	| { kind: 'add'; db?: string | null }
	| { kind: 'open'; target?: OpenTarget; page?: boolean }
	| { kind: 'ask'; text?: string; ok?: string; cancel?: string }
	| { kind: 'icon'; target?: Target; icon?: string };

/** The changes of a database's buttons, each one transaction with the `LOCAL` origin: one step of this member's undo of
 * the database (D-006); a change that changes nothing writes nothing. A step deleted is marked, as a view is, so its
 * *Undo* brings it back whole. */
export class ButtonEdit {
	private readonly doc: Y.Doc;

	constructor(doc: Y.Doc) {
		this.doc = doc;
	}

	private write<T>(fn: () => T): T {
		let out: T | undefined;
		this.doc.transact(() => {
			out = fn();
		}, LOCAL);
		return out as T;
	}

	private button(prop: string): YEntry | undefined {
		const entry = this.doc.getMap<unknown>('props').get(prop);
		return entry instanceof Y.Map && entry.get('deleted') !== true && entry.get('type') === 'button' ? (entry as YEntry) : undefined;
	}

	private steps(prop: string): Y.Map<unknown> | undefined {
		const entry = this.button(prop);
		const steps = entry?.get(STEPS);
		return steps instanceof Y.Map ? (steps as Y.Map<unknown>) : undefined;
	}

	private step(prop: string, step: string): YEntry | undefined {
		const entry = this.steps(prop)?.get(step);
		return entry instanceof Y.Map && entry.get('deleted') !== true ? (entry as YEntry) : undefined;
	}

	/** Set the label; blank: the property's name. */
	setLabel(prop: string, label: string): boolean {
		const entry = this.button(prop);
		const next = label.trim().slice(0, LABEL_MAX);
		if (entry === undefined) return false;
		return this.write(() => put(entry, 'label', next === '' ? undefined : next));
	}

	/** Set the colour, one of the options'; null: the default. */
	setColor(prop: string, color: string | null): boolean {
		const entry = this.button(prop);
		if (entry === undefined || (color !== null && !COLOR_NAMES.includes(color))) return false;
		return this.write(() => put(entry, 'color', color ?? undefined));
	}

	/** A new step last; its id. Null past `STEPS_MAX`. */
	addStep(prop: string, input: StepInput): string | null {
		const entry = this.button(prop);
		if (entry === undefined) return null;
		const live = liveEntries(entry.get(STEPS));
		if (live.length >= STEPS_MAX) return null;
		return this.write(() => {
			let steps = entry.get(STEPS);
			if (!(steps instanceof Y.Map)) {
				steps = new Y.Map<unknown>();
				entry.set(STEPS, steps);
			}
			const sorted = live.map((e) => ({ id: e.id, pos: e.pos, map: e.map }));
			rekeyed(sorted, (eid, pos) => sorted.find((e) => e.id === eid)?.map.set('pos', pos));
			const id = newId();
			const made = new Y.Map<unknown>();
			(steps as Y.Map<unknown>).set(id, made);
			made.set('kind', input.kind);
			made.set('pos', drawKeys(sorted.at(-1)?.pos ?? null, null, 1)[0]);
			if (input.kind === 'edit' || input.kind === 'add') made.set('sets', new Y.Map<unknown>());
			writeSettings(made, input);
			return id;
		});
	}

	/** Change a step's settings (its kind stays): the keys given replace what it held of them. */
	setStep(prop: string, step: string, input: StepInput): boolean {
		const entry = this.step(prop, step);
		if (entry === undefined || entry.get('kind') !== input.kind) return false;
		return this.write(() => writeSettings(entry, input));
	}

	/** Set what step `step` writes into `prop`, or nothing (null). False past `STEP_SETS_MAX` properties, or for what it
	 * holds already. */
	setStepSet(prop: string, step: string, into: string, to: ButtonSet | null): boolean {
		const entry = this.step(prop, step);
		if (entry === undefined || !validId(into)) return false;
		const sets = entry.get('sets');
		const was = sets instanceof Y.Map ? (sets as YEntry).get(into) : undefined;
		if (to === null) {
			if (was === undefined || !(sets instanceof Y.Map)) return false;
			return this.write(() => {
				sets.delete(into);
				return true;
			});
		}
		const stored = storedButtonSet(to);
		if (sameJson(was, stored)) return false;
		if (was === undefined && sets instanceof Y.Map && sets.size >= STEP_SETS_MAX) return false;
		return this.write(() => {
			let map = entry.get('sets');
			if (!(map instanceof Y.Map)) {
				map = new Y.Map<unknown>();
				entry.set('sets', map);
			}
			(map as Y.Map<unknown>).set(into, stored);
			return true;
		});
	}

	/** Step `step` sets `into` with `to` in place of what it set into `from`: one step. */
	retargetStepSet(prop: string, step: string, from: string, into: string, to: ButtonSet): boolean {
		const sets = this.step(prop, step)?.get('sets');
		if (!(sets instanceof Y.Map) || !validId(into) || !sets.has(from) || sets.has(into)) return false;
		return this.write(() => {
			sets.delete(from);
			sets.set(into, storedButtonSet(to));
			return true;
		});
	}

	/** Empty a step's sets: what a step does when its database changes. */
	clearStepSets(prop: string, step: string): boolean {
		const sets = this.step(prop, step)?.get('sets');
		if (!(sets instanceof Y.Map) || sets.size === 0) return false;
		return this.write(() => {
			for (const key of [...sets.keys()]) sets.delete(key);
			return true;
		});
	}

	/** Place step `step` after `after` (null: first). */
	moveStep(prop: string, step: string, after: string | null): boolean {
		const steps = this.steps(prop);
		const entries = liveEntries(steps);
		const entry = entries.find((e) => e.id === step);
		if (entry === undefined || after === step) return false;
		const order = entries.map((e) => e.id);
		const at = order.indexOf(step);
		if (after === null ? at === 0 : at > 0 && order[at - 1] === after) return false;
		const others = entries.filter((e) => e.id !== step);
		const i = after === null ? 0 : others.findIndex((e) => e.id === after) + 1;
		if (after !== null && i === 0) return false;
		return this.write(() => {
			rekeyed(others, (eid, pos) => others.find((e) => e.id === eid)?.map.set('pos', pos));
			const key = drawKeys(i > 0 ? others[i - 1].pos : null, i < others.length ? others[i].pos : null, 1)[0];
			entry.map.set('pos', key);
			return true;
		});
	}

	/** Delete step `step`: marked, so that its *Undo* brings it back whole. */
	deleteStep(prop: string, step: string): boolean {
		const entry = this.step(prop, step);
		if (entry === undefined) return false;
		return this.write(() => put(entry, 'deleted', true));
	}
}

/** Write a step's kind's settings into `map`: each key given replaces what it held. Whether anything changed. */
function writeSettings(map: YEntry, input: StepInput): boolean {
	let changed = false;
	const set = (key: string, value: unknown): void => {
		if (typeof value === 'object' && value !== null) {
			if (sameJson(map.get(key), value)) return;
			map.set(key, JSON.parse(JSON.stringify(value)));
			changed = true;
			return;
		}
		changed = put(map, key, value) || changed;
	};
	const target = 'target' in input ? input.target : undefined;
	if (target !== undefined) {
		set('target', target.of);
		set('from', target.of === 'made' ? target.step : undefined);
		set('rel', target.of === 'rel' ? target.prop : undefined);
		set('db', target.of === 'db' ? (target.db ?? undefined) : undefined);
		set('filter', target.of === 'db' ? (target.filter ?? undefined) : undefined);
		set('page', target.of === 'page' ? target.page : undefined);
		set('url', target.of === 'url' ? target.url.slice(0, URL_MAX) : undefined);
	}
	if (input.kind === 'add' && input.db !== undefined) set('db', input.db ?? undefined);
	if (input.kind === 'open' && input.page !== undefined) set('how', input.page ? 'page' : undefined);
	if (input.kind === 'ask') {
		if (input.text !== undefined) set('text', input.text === '' ? undefined : input.text.slice(0, ASK_MAX));
		if (input.ok !== undefined) set('ok', input.ok.trim() === '' ? undefined : input.ok.trim().slice(0, WORD_MAX));
		if (input.cancel !== undefined) set('cancel', input.cancel.trim() === '' ? undefined : input.cancel.trim().slice(0, WORD_MAX));
	}
	if (input.kind === 'icon' && input.icon !== undefined) set('icon', input.icon === '' ? undefined : input.icon.slice(0, ICON_MAX));
	return changed;
}

/** A deep copy of a button's steps map: what a property's duplicate holds. */
export function copySteps(source: unknown): Y.Map<unknown> {
	const out = new Y.Map<unknown>();
	for (const { id, map } of liveEntries(source)) {
		const step = new Y.Map<unknown>();
		out.set(id, step);
		map.forEach((value, key) => {
			if (value instanceof Y.Map) {
				const sets = new Y.Map<unknown>();
				step.set(key, sets);
				value.forEach((v: unknown, k: string) => sets.set(k, v));
			} else step.set(key, value);
		});
	}
	return out;
}
