// The databases related to one (D-055), read beside it for as long as its page stands: each database a relation or its
// other side names is joined once, its document (for its properties) and its rows (for their titles and for the other
// side read backwards). The page keeps them, since a lock remakes the view and what was typed into a related row must
// not go with it: every hold the page has on its own rows it has on these. A database with no relation joins nothing.
//
// A cell of the other side holds nothing: setting it writes into the rows that hold the relation, raw, one change each,
// and the page's one Ctrl+Z takes them back with the step's other cells, a row's id naming the store it is in.

import type * as Y from 'yjs';

import type { CollabStatus } from '#lib/collab/provider';
import type { PageLook } from '#lib/editor/model/page';
import { CellChanges } from './changes';
import type { CellChange } from './changes';
import { DatabaseEdit } from './edit';
import { observeDatabase, readDatabase } from './read';
import { mirrorWrites } from './related';
import type { CellSet, DatabaseRows } from './rows.svelte';
import type { Fault } from './rows-api';
import type { Database, Field, Row, Value, Words } from './types';
import type { UndoRows } from './undo';

/** What a related database's page offers: `LivePage` has it. */
export interface RelatedPage {
	readonly doc: Y.Doc;
	readonly ready: boolean;
	readonly status: CollabStatus;
	readonly look: PageLook;
	onRows: ((ids: string[] | null) => void) | null;
	unsaved(): boolean;
	reconnect(): void;
	destroy(): void;
}

/** A related database's rows: `PageRows` has it, a refused creation held among what is unsaved. */
export interface RelatedRows {
	readonly store: DatabaseRows;
	unsaved(): boolean;
	destroy(): void;
}

/** What the related databases ask of the world. */
export interface RelatedDeps {
	/** Join a related database's page. */
	page(target: string): RelatedPage;
	/** Make a related database's rows. */
	rows(target: string): RelatedRows;
	/** The page's own database, which a relation to itself reads: its page always, its rows when the page reads them (a
	 * database's page does, a row's page does not). Never made, left or destroyed here. */
	own?: { page: RelatedPage; rows?: RelatedRows };
}

/** Where a related database stands: being read, read, refused (cannot be read now), deleted, in the trash. */
export type RelatedState = 'reading' | 'ready' | 'refused' | 'gone' | 'trashed';

/** How often a database no property names any more looks whether what was typed into it is stored, to be left. */
const LEAVE_LOOK_MS = 2000;

/** One related database joined. */
class Joined {
	readonly target: string;
	readonly page: RelatedPage;
	readonly rows: RelatedRows;
	/** The page and the rows are this one's to close; the page's own are not. */
	readonly ownsPage: boolean;
	readonly ownsRows: boolean;
	database = $state.raw<Database>({ titleName: '', properties: [], views: [] });
	#edit: DatabaseEdit | null = null;
	readonly #stop: () => void;

	constructor(target: string, page: RelatedPage, rows: RelatedRows, ownsPage: boolean, ownsRows: boolean) {
		this.target = target;
		this.page = page;
		this.rows = rows;
		this.ownsPage = ownsPage;
		this.ownsRows = ownsRows;
		const doc = page.doc;
		this.database = readDatabase(doc);
		this.#stop = observeDatabase(doc, () => {
			this.database = readDatabase(doc);
		});
	}

	edit(): DatabaseEdit {
		this.#edit ??= new DatabaseEdit(this.page.doc);
		return this.#edit;
	}

	/** Something typed here into it is not stored. */
	unsaved(): boolean {
		return (this.ownsRows && this.rows.unsaved()) || (this.ownsPage && this.page.unsaved());
	}

	destroy(): void {
		this.#stop();
		if (this.ownsRows) {
			this.page.onRows = null;
			this.rows.destroy();
		}
		if (this.ownsPage) this.page.destroy();
	}
}

/** Rows by id, made once for each list of rows a store answers. */
const indexes = new WeakMap<readonly Row[], ReadonlyMap<string, Row>>();

function indexOf(rows: readonly Row[]): ReadonlyMap<string, Row> {
	let index = indexes.get(rows);
	if (index === undefined) {
		index = new Map(rows.map((row) => [row.id, row]));
		indexes.set(rows, index);
	}
	return index;
}

/** The databases related to the database `id`, as its properties name them. */
export class RelatedDatabases {
	readonly id: string;
	#joined = $state.raw<ReadonlyMap<string, Joined>>(new Map());
	#named: ReadonlySet<string> = new Set();
	readonly #deps: RelatedDeps;
	#leaveTimer: ReturnType<typeof setTimeout> | null = null;
	#destroyed = false;

	constructor(id: string, deps: RelatedDeps) {
		this.id = id;
		this.#deps = deps;
	}

	/** Told the database's properties as they stand: each database a relation or its other side names is joined once; one
	 * no property names any more is left once nothing typed into it here is unstored. */
	follow(database: Database): void {
		if (this.#destroyed) return;
		const named = new Set<string>();
		for (const property of database.properties) {
			if (property.type === 'relation' && property.target !== undefined) named.add(property.target);
		}
		this.#named = named;
		let next: Map<string, Joined> | null = null;
		for (const target of named) {
			if (this.#joined.has(target)) continue;
			next ??= new Map(this.#joined);
			next.set(target, this.join(target));
		}
		if (next !== null) this.#joined = next;
		this.leave();
	}

	/** What `withRelated` reads of `target`: its properties and its rows, once both are read. */
	source(target: string): { database: Database; rows: readonly Row[] } | undefined {
		const joined = this.#joined.get(target);
		if (joined === undefined || !joined.page.ready || !joined.rows.store.loaded) return undefined;
		return { database: joined.database, rows: joined.rows.store.rows };
	}

	/** `Words.row`: the related row `id` of `target` as it shows; null when none stands out of the trash; undefined until
	 * its database's rows are read. */
	row(target: string, id: string): { title: string; icon: string | null } | null | undefined {
		const store = this.#joined.get(target)?.rows.store;
		if (store === undefined || !store.loaded) return undefined;
		const row = indexOf(store.rows).get(id);
		return row === undefined ? null : { title: row.title, icon: row.icon };
	}

	/** The edits of `target`'s properties; null while its document is not here, refused, deleted, or locked. */
	edit(target: string): DatabaseEdit | null {
		const joined = this.#joined.get(target);
		if (joined === undefined || !joined.page.ready || joined.page.look.locked === true) return null;
		const kind = joined.page.status.kind;
		if (kind === 'gone' || kind === 'refused') return null;
		return joined.edit();
	}

	/** The rows' store of `target`; null while it is not joined. */
	store(target: string): DatabaseRows | null {
		return this.#joined.get(target)?.rows.store ?? null;
	}

	/** Every store joined, the page's own among them when a relation to itself joined it. */
	stores(): DatabaseRows[] {
		return [...this.#joined.values()].map((joined) => joined.rows.store);
	}

	/** Where `target` stands. */
	state(target: string): RelatedState {
		const joined = this.#joined.get(target);
		if (joined === undefined) return 'reading';
		const store = joined.rows.store;
		const fault = store.readFault;
		const kind = joined.page.status.kind;
		if (fault === 'trashed') return 'trashed';
		if (fault === 'gone' || kind === 'gone') return 'gone';
		if (joined.page.ready && store.loaded) return 'ready';
		if (kind === 'refused' || (fault !== null && fault !== 'unsent')) return 'refused';
		return 'reading';
	}

	/** Whether a related database is still being read. */
	reading(): boolean {
		return [...this.#joined.keys()].some((target) => this.state(target) === 'reading');
	}

	/** Something typed here into a related database is not stored: a cell, an act on a row, a refused creation, an edit
	 * of its properties. The page's own are the page's to tell. */
	unsaved(): boolean {
		for (const joined of this.#joined.values()) {
			if (joined.unsaved()) return true;
		}
		return false;
	}

	/** A cell typed into a related database is on its way. */
	get saving(): boolean {
		for (const joined of this.#joined.values()) {
			if (!joined.ownsRows) continue;
			for (const cells of joined.rows.store.unstored.values()) {
				for (const cell of cells.values()) if (cell.fault === null) return true;
			}
		}
		return false;
	}

	/** Signed in again: what was kept for want of a session goes now. */
	resend(): void {
		for (const joined of this.#joined.values()) {
			if (joined.ownsRows) joined.rows.store.resend();
			if (joined.ownsPage) joined.page.reconnect();
		}
	}

	destroy(): void {
		this.#destroyed = true;
		if (this.#leaveTimer !== null) clearTimeout(this.#leaveTimer);
		this.#leaveTimer = null;
		for (const joined of this.#joined.values()) joined.destroy();
		this.#joined = new Map();
	}

	private join(target: string): Joined {
		const own = this.#deps.own;
		if (target === this.id && own !== undefined) {
			const rows = own.rows ?? this.#deps.rows(target);
			const joined = new Joined(target, own.page, rows, false, own.rows === undefined);
			if (own.rows === undefined) this.listen(joined);
			return joined;
		}
		const joined = new Joined(target, this.#deps.page(target), this.#deps.rows(target), true, true);
		this.listen(joined);
		return joined;
	}

	/** The rows are read now, and again each time the room says some changed. */
	private listen(joined: Joined): void {
		const store = joined.rows.store;
		joined.page.onRows = (ids) => store.ask(ids);
		store.ask(null);
	}

	/** Leave each database no property names, once nothing typed into it is unstored; look again later for the rest. */
	private leave(): void {
		if (this.#leaveTimer !== null) {
			clearTimeout(this.#leaveTimer);
			this.#leaveTimer = null;
		}
		let next: Map<string, Joined> | null = null;
		let waiting = false;
		for (const [target, joined] of this.#joined) {
			if (this.#named.has(target)) continue;
			if (joined.unsaved()) {
				waiting = true;
				continue;
			}
			next ??= new Map(this.#joined);
			next.delete(target);
			joined.destroy();
		}
		if (next !== null) this.#joined = next;
		if (waiting) this.#leaveTimer = setTimeout(() => this.leave(), LEAVE_LOOK_MS);
	}
}

/** A holder of a relation that could not take one more row: `row` of the database `target`. */
export interface FullHolder {
	target: string;
	row: string;
}

/** What setting a mirror's cell came to: the writes into the holders' rows, the holders that are full. */
export interface MirrorSet {
	changes: CellChange[];
	full: FullHolder[];
}

/** The relation of `related` that the other side `field` reads, once its database is read and it stands as one. */
function heldRelation(related: RelatedDatabases, field: Field): { target: string; relation: string; rows: readonly Row[]; store: DatabaseRows } | null {
	const target = field.target;
	const relation = field.mirror;
	if (field.type !== 'relation' || target === undefined || relation === undefined) return null;
	const source = related.source(target);
	const store = related.store(target);
	if (source === undefined || store === null) return null;
	const held = source.database.properties.find((p) => p.id === relation);
	if (held === undefined || held.type !== 'relation' || held.mirror !== undefined || held.target !== related.id) return null;
	return { target, relation, rows: source.rows, store };
}

/** Set the row `row`'s other side `field` to `value` by writing into the rows that hold the relation, raw, each one's
 * list otherwise as it was. Null when nothing can be written: the holders' database is not read, or the relation is
 * gone. */
export function writeMirror(related: RelatedDatabases, row: string, field: Field, value: Value | null): MirrorSet | null {
	const held = heldRelation(related, field);
	if (held === null) return null;
	const next = value !== null && 'rows' in value ? value.rows : [];
	const { writes, full } = mirrorWrites(row, held.relation, next, held.rows);
	const changes = writes.map((w) => ({ row: w.row, prop: w.prop, was: held.store.stored(w.row, w.prop), now: w.value ?? undefined }));
	held.store.write(changes);
	return { changes, full: full.map((one) => ({ target: held.target, row: one })) };
}

/** A step of editors over the database whose rows are `own`: each cell through `own`, but for the other side of a
 * relation, which writes into the holders' rows. Answers the changes of every store, to be recorded as one step. */
export function setCells(own: DatabaseRows, related: RelatedDatabases, cells: readonly CellSet[]): MirrorSet {
	const plain: CellSet[] = [];
	const mirrored: CellChange[] = [];
	const full: FullHolder[] = [];
	for (const cell of cells) {
		if (cell.field.type !== 'relation' || cell.field.mirror === undefined) {
			plain.push(cell);
			continue;
		}
		const set = writeMirror(related, cell.row, cell.field, cell.value);
		if (set === null) continue;
		mirrored.push(...set.changes);
		full.push(...set.full);
	}
	const changes = plain.length === 0 ? [] : own.set(plain, (target, id) => related.row(target, id));
	// in the order written: a cell written by both is one change of the step, from its first to its last
	return { changes: [...mirrored, ...changes], full };
}

/** The undo's rows over `own` and every related store: a row's id names the store it is in, and a step may hold cells
 * of several. A row no store knows while a related database is being read may be that one's: its step waits. */
export function cellsRouter(own: DatabaseRows | null, related: RelatedDatabases): UndoRows {
	const storeOf = (row: string): DatabaseRows | undefined => (own?.has(row) === true ? own : related.stores().find((store) => store.has(row)));
	return {
		stored: (row, prop) => storeOf(row)?.stored(row, prop),
		reading: (row) => storeOf(row) === undefined && related.reading(),
		write: (changes) => {
			const by = new Map<DatabaseRows, CellChange[]>();
			for (const change of changes) {
				const store = storeOf(change.row);
				if (store === undefined) continue;
				const list = by.get(store);
				if (list === undefined) by.set(store, [change]);
				else list.push(change);
			}
			for (const [store, list] of by) store.write(list);
		}
	};
}

/** Take back `changes` once, each cell only while it still holds what they wrote: what a toast's *Undo* runs for a
 * change no undo of the page's records (the other side changed on a row's page). False when nothing was left to take. */
export function undoOnce(rows: UndoRows, changes: readonly CellChange[]): () => boolean {
	const steps = new CellChanges();
	steps.record(changes);
	return () => {
		const writes = steps.undo(rows.stored);
		if (writes === null || writes.length === 0) return false;
		rows.write(writes);
		return true;
	};
}

/** What stands behind a cell of the other side: the holders whose change of it is not stored, and why. */
export interface MirrorUnstored {
	holders: string[];
	/** The first fault among them; null while every one is on its way. */
	fault: Fault | null;
}

/** For each row of the database `related` is of, what of its other side `field` is typed into the holders and not
 * stored: a holder's unstored relation counts for each row it adds or takes off, against what the server holds. */
export function mirrorUnstored(related: RelatedDatabases, field: Field): ReadonlyMap<string, MirrorUnstored> {
	const out = new Map<string, MirrorUnstored>();
	const target = field.target;
	const relation = field.mirror;
	if (field.type !== 'relation' || target === undefined || relation === undefined) return out;
	const store = related.store(target);
	if (store === null) return out;
	for (const [holder, cells] of store.unstored) {
		const cell = cells.get(relation);
		if (cell === undefined) continue;
		const typed = rowsIn(cell.value ?? undefined);
		const held = rowsIn(store.held(holder, relation));
		for (const row of new Set([...typed, ...held])) {
			if (typed.includes(row) === held.includes(row)) continue;
			const one = out.get(row);
			if (one === undefined) out.set(row, { holders: [holder], fault: cell.fault });
			else {
				one.holders.push(holder);
				one.fault ??= cell.fault;
			}
		}
	}
	return out;
}

function rowsIn(value: Value | undefined): readonly string[] {
	return value !== undefined && 'rows' in value ? value.rows : [];
}

/** `Words` whose related rows are those `related` knows. */
export function withRows<W extends Words>(words: W, related: RelatedDatabases): W {
	return { ...words, row: (target: string, id: string) => related.row(target, id) };
}

/** A cell of the other side whose change is not stored in a holder: the first fault among its holders, null while every
 * one is on its way, and the holder it is at, of the database `target`. */
export interface MirrorFault {
	fault: Fault | null;
	target: string;
	holder: string;
}

/** For each row, each other side among `mirrors` whose change is not stored in a holder, and where it stands: what a
 * view's cell and a row's page say behind such a cell, from one place. */
export function mirrorFaults(related: RelatedDatabases, mirrors: readonly Field[]): ReadonlyMap<string, ReadonlyMap<string, MirrorFault>> {
	const out = new Map<string, Map<string, MirrorFault>>();
	for (const field of mirrors) {
		const target = field.target ?? '';
		const cells = related.store(target)?.unstored;
		for (const [row, behind] of mirrorUnstored(related, field)) {
			const at = behind.holders.find((one) => cells?.get(one)?.get(field.mirror ?? '')?.fault === behind.fault) ?? behind.holders[0];
			const said = out.get(row) ?? new Map<string, MirrorFault>();
			said.set(field.id, { fault: behind.fault, target, holder: at });
			out.set(row, said);
		}
	}
	return out;
}

/** The holders' cells behind `row`'s other sides among `mirrors` (`prop` alone, when given): each with its store and
 * relation. */
function behindMirrors(related: RelatedDatabases, mirrors: readonly Field[], row: string, prop?: string): Array<{ store: DatabaseRows; holder: string; relation: string }> {
	const out: Array<{ store: DatabaseRows; holder: string; relation: string }> = [];
	for (const field of mirrors) {
		if (prop !== undefined && field.id !== prop) continue;
		const holders = related.store(field.target ?? '');
		const cell = mirrorUnstored(related, field).get(row);
		if (holders === null || cell === undefined) continue;
		for (const holder of cell.holders) out.push({ store: holders, holder, relation: field.mirror ?? '' });
	}
	return out;
}

/** *Try again* on `row`'s other sides among `mirrors` (`prop` alone, when given): the holders' cells behind them are sent
 * again. True when one of them is kept for want of a session, which the page's gate has to ask for first. */
export function retryMirrors(related: RelatedDatabases, mirrors: readonly Field[], row: string, prop?: string): boolean {
	const holders = behindMirrors(related, mirrors, row, prop);
	for (const one of holders) one.store.retry(one.holder, one.relation);
	return holders.some((one) => one.store.unstored.get(one.holder)?.get(one.relation)?.fault === 'signed-out');
}

/** *Give up* on `row`'s other sides among `mirrors` (`prop` alone, when given): the holders behind them show what is
 * stored instead of what was typed. */
export function giveUpMirrors(related: RelatedDatabases, mirrors: readonly Field[], row: string, prop?: string): void {
	for (const one of behindMirrors(related, mirrors, row, prop)) one.store.giveUp(one.holder, one.relation);
}

/** The other sides of relations among `fields`. */
export function mirrorsOf(fields: readonly Field[]): Field[] {
	return fields.filter((p) => p.type === 'relation' && p.mirror !== undefined);
}
