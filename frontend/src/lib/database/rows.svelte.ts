// The rows of a database in this tab (D-052): what the server answered, with what was typed here laid over it until it
// is stored. What a member typed is never lost and never shown as stored when it is not: a cell stays unstored, marked
// with why, until the server takes it or the member gives it up. Each row's writes and acts go one after another in the
// order made, different rows side by side; creations go one request after another, in order. A read never puts an old
// value back: a row an act of ours was answered for after a read began is read again instead of taken from it, and the
// server's word about every change of rows is what brings everything to rest.

import { drawKeys, validKey } from '#lib/editor/model/order';
import { faultOf, rowCalls, rowInput } from './rows-api';
import type { Fault, NewRow, RowsCalls } from './rows-api';
import type { CellChange } from './changes';
import { TITLE, isComputed } from './types';
import type { Field, Row, Value, Words } from './types';
import { sameValue, toStore } from './values';

/** A cell typed and not stored: on its way (no fault), or kept with why it was not taken. */
export interface Unstored {
	value: Value | null;
	fault: Fault | null;
}

/** A cell an editor sets: the row, the field (the title too), the value it hands; null clears. */
export interface CellSet {
	row: string;
	field: Field;
	value: Value | null;
}

/** What the rows' store asks of the world: the calls, the clock, and someone to tell of a refused act on whole rows. */
export interface RowsDeps extends RowsCalls {
	/** Timers go through `setTimeout`, so tests use vitest's fake ones. */
	now?(): number;
	/** An act on whole rows was refused; `again` does it anew with all that was typed meanwhile. `plain`, for a row made
	 * from a template that is gone (D-060): the same row made empty, with what was typed, only when the member asks.
	 * `rows`, for a creation: the ids `again` makes the rows under, the same as before. */
	refused(what: 'create' | 'trash' | 'restore' | 'copy' | 'place', fault: Fault, again: () => void, plain?: () => void, rows?: readonly string[]): void;
}

/** The first wait before what got no answer is sent again, doubled after each failure up to `RETRY_MAX`. */
export const RETRY_FIRST = 2000;
export const RETRY_MAX = 30_000;
/** The most requests on their way at once (reads aside). */
export const IN_FLIGHT_MAX = 6;
/** The most ids a read names; more read everything. */
export const READ_IDS_MAX = 500;
/** The most values one write sends. */
const VALUES_MAX_CALL = 200;

/** One cell typed here and not yet known stored. */
interface Cell {
	value: Value | null;
	fault: Fault | null;
	/** Bumped each time it is set: an answer for an older value leaves a newer one unstored. */
	seq: number;
	/** The `seq` on its way; null when nothing of it is. */
	sent: number | null;
	/** To be sent: never sent, set again, or sent again after a failure. */
	dirty: boolean;
	/** The tick it was last set at: it goes with the first cells' turn of its row at or after it. */
	at: number;
	/** Part of a batch refused as invalid: sent alone, so only the one at fault is marked. */
	alone: boolean;
	/** A send of it got no answer: the server may hold it, so it is never dropped unsent. */
	maybe: boolean;
}

/** A cell on its way: the value of `seq` was sent. */
interface Sent {
	prop: string;
	cell: Cell;
	seq: number;
}

/** How a row's part of an act on many rows is answered: null once done, else why it was refused. */
type Told = (fault: Fault | null) => void;

/** A row's turn: its cells (those set up to `at`), or an act on the whole row; one with `told` is a row's part of an act
 * on many rows, its refusal told there and never through `refused`. */
type Act =
	| { kind: 'cells'; at: number }
	| { kind: 'trash'; told?: Told }
	| { kind: 'restore'; told?: Told }
	| { kind: 'place'; after: string | null }
	| { kind: 'copy'; done: (id: string | null) => void; told?: Told };

/** A row an act on many rows was refused for, and why. */
export interface RowRefused {
	row: string;
	fault: Fault;
}

/** Where a row stands as far as this tab knows. */
type State = 'standing' | 'making' | 'gone' | 'trashed';

interface Entry {
	id: string;
	/** As stored (read or answered), or as made here while its creation is on its way; null: never seen. */
	row: Row | null;
	state: State;
	/** The tick an act of ours on it was last answered at. */
	touched: number;
	/** A read spoke of it while a request of ours was on its way: that request's answer may be the older of the two, so
	 * the row is read again once it comes. */
	readSince: boolean;
	cells: Map<string, Cell>;
	acts: Act[];
	busy: boolean;
	/** Its last request got no answer: it waits for the retry. */
	paused: boolean;
	/** Where a place on its way puts it. */
	place: string | null;
	/** As last drawn: the row, whether it shows, where. */
	shown: Row | null;
	visible: boolean;
	pos: string;
}

/** One creation request: rows standing after `after`, sent again under the same ids until answered; with `template`, its
 * one row made from that row template (D-060). */
interface Making {
	after: string | null;
	rows: NewRow[];
	template?: string;
	/** A send of it got no answer: the server may hold its rows. */
	maybe: boolean;
}

/** Whether two rows say the same, so an unchanged one keeps its identity. */
function sameRow(a: Row, b: Row): boolean {
	if (
		a.id !== b.id ||
		a.title !== b.title ||
		a.icon !== b.icon ||
		a.position !== b.position ||
		a.createdBy !== b.createdBy ||
		a.createdAt !== b.createdAt ||
		a.editedBy !== b.editedBy ||
		a.editedAt !== b.editedAt ||
		a.number !== b.number ||
		a.values.size !== b.values.size
	) {
		return false;
	}
	for (const [k, v] of a.values) {
		if (!sameValue(v, b.values.get(k))) return false;
	}
	return true;
}

/** Whether a fault waits to be sent again (by itself, or once signed in) rather than for the member. */
function waiting(fault: Fault | null): fault is 'unsent' | 'signed-out' {
	return fault === 'unsent' || fault === 'signed-out';
}

/** A row's stored value of `prop` (the title as a text). */
function storedOf(row: Row | null, prop: string): Value | undefined {
	if (row === null) return undefined;
	if (prop === TITLE) return row.title === '' ? undefined : { text: row.title };
	return row.values.get(prop);
}

export class DatabaseRows {
	#rows = $state.raw<readonly Row[]>([]);
	#loaded = $state(false);
	#readFault = $state<Fault | null>(null);
	#unstored = $state.raw<ReadonlyMap<string, ReadonlyMap<string, Unstored>>>(new Map());

	/** In their own order (position by code units, ties by id), what was typed here laid over. */
	get rows(): readonly Row[] {
		return this.#rows;
	}
	/** The first full read was answered. */
	get loaded(): boolean {
		return this.#loaded;
	}
	/** The last read failed; what was read before still shows. */
	get readFault(): Fault | null {
		return this.#readFault;
	}
	/** By row, then property (`title` too). */
	get unstored(): ReadonlyMap<string, ReadonlyMap<string, Unstored>> {
		return this.#unstored;
	}

	private readonly deps: RowsDeps;
	private readonly entries = new Map<string, Entry>();
	/** Rows whose line may have something to send. */
	private readonly ready = new Set<string>();
	/** Rows to draw again at the next flush. */
	private readonly dirty = new Set<string>();
	private orderDirty = false;
	/** A row shown changed, or which show: the rows are handed out anew. An answer that changes nothing shown (a row in
	 * the trash answered) hands out nothing, so ten thousand answers do not work the view out ten thousand times. */
	private rowsDirty = false;
	private order: Entry[] = [];
	private readonly unstoredRows = new Map<string, ReadonlyMap<string, Unstored>>();
	private unstoredDirty = false;

	/** Answers applied so far; a read remembers it when it begins. */
	private clock = 0;
	private tick = 0;
	private seq = 0;
	private inFlight = 0;
	private destroyed = false;

	private readonly creations: Making[] = [];
	private creating = false;
	private creationsPaused = false;
	/** A write was refused for want of a session: nothing goes until `resend`, since whoever signs in next in this browser
	 * would be the one to have written it. */
	private signedOut = false;

	private retryTimer: ReturnType<typeof setTimeout> | null = null;
	private retryDelay = RETRY_FIRST;

	private reading = false;
	private wantAll = false;
	private readonly wantIds = new Set<string>();
	private readTimer: ReturnType<typeof setTimeout> | null = null;
	private readDelay = RETRY_FIRST;

	constructor(deps: RowsDeps) {
		this.deps = deps;
	}

	/** Rows of this database may have changed: their ids, or null for all (each join). */
	ask(ids: readonly string[] | null): void {
		if (this.destroyed) return;
		if (ids === null) this.resume(false);
		this.want(ids);
		if (this.readTimer !== null) {
			clearTimeout(this.readTimer);
			this.readTimer = null;
		}
		this.startRead();
	}

	/** The raw value as shown (typed over stored). */
	stored(row: string, prop: string): Value | undefined {
		const e = this.entries.get(row);
		if (e === undefined) return undefined;
		const cell = e.cells.get(prop);
		if (cell !== undefined) return cell.value ?? undefined;
		return storedOf(e.row, prop);
	}

	/** The value as the server last answered it, what was typed here aside. */
	held(row: string, prop: string): Value | undefined {
		return storedOf(this.entries.get(row)?.row ?? null, prop);
	}

	/** Whether this tab knows the row `row`: it is this database's, standing, made here, or holding what was typed in it. */
	has(row: string): boolean {
		return this.entries.has(row);
	}

	/** A step by editors: each value through `toStore`, told by `related` which related rows stand (D-055); answers what
	 * really changed, to be recorded. */
	set(cells: readonly CellSet[], related: Words['row']): CellChange[] {
		const out: CellChange[] = [];
		if (this.destroyed) return out;
		for (const { row, field, value } of cells) {
			// A computed value (the row's own facts, a formula) is never written, nor the other side of a relation, which
			// holds nothing (D-055): it is changed by writing into the rows that hold the relation.
			if (field.type !== 'title' && (isComputed(field) || field.mirror !== undefined)) continue;
			const e = this.entries.get(row);
			if (e === undefined || e.row === null) continue;
			const was = this.stored(row, field.id);
			const next = field.type === 'title' ? titleValue(value) : toStore(field, was, value, related);
			const now = next ?? undefined;
			if (sameValue(was, now)) continue;
			this.put(e, field.id, next);
			out.push({ row, prop: field.id, was, now });
		}
		this.flush();
		this.pump();
		return out;
	}

	/** An undo's raw writes, `now` as it is. */
	write(changes: readonly CellChange[]): void {
		if (this.destroyed) return;
		for (const c of changes) {
			const e = this.entries.get(c.row);
			if (e === undefined || e.row === null) continue;
			if (sameValue(this.stored(c.row, c.prop), c.now)) continue;
			this.put(e, c.prop, c.now ?? null);
		}
		this.flush();
		this.pump();
	}

	/** Send again what was kept: one cell, or every kept cell of the row. While the session is over nothing goes. */
	retry(row: string, prop?: string): void {
		const e = this.entries.get(row);
		if (this.destroyed || this.signedOut || e === undefined) return;
		for (const [p, cell] of e.cells) {
			if ((prop !== undefined && p !== prop) || cell.fault === null || cell.sent !== null) continue;
			cell.fault = null;
			cell.dirty = true;
			cell.alone = false;
			cell.at = ++this.tick;
			this.mark(e);
		}
		e.paused = false;
		this.enqueueCells(e);
		this.flush();
		this.pump();
	}

	/** Show what is stored instead of what was typed: one cell, or every unstored cell of the row. */
	giveUp(row: string, prop?: string): void {
		const e = this.entries.get(row);
		if (this.destroyed || e === undefined) return;
		let maybe = false;
		for (const [p, cell] of [...e.cells]) {
			if (prop !== undefined && p !== prop) continue;
			maybe ||= cell.maybe;
			e.cells.delete(p);
		}
		this.mark(e);
		this.forgetIfDone(e);
		this.flush();
		// A value sent with no answer may be stored after all: what is stored is read again.
		if (maybe && this.entries.has(row)) this.ask([row]);
	}

	/** New rows after the row `after` (null: first), shown at once; answers their ids, drawn here unless given (a button's
	 * press draws them as it works itself out, D-071). */
	create(after: string | null, rows: readonly (Omit<NewRow, 'id'> & { id?: string })[]): string[] {
		if (this.destroyed || rows.length === 0) return [];
		const made = rows.map((r) => ({ ...r, id: r.id ?? crypto.randomUUID() }));
		this.make(after, made);
		return made.map((r) => r.id);
	}

	/** A new row made from the row template `template` (D-060) after the row `after` (null: first), shown at once with
	 * `row`'s values and no title (the template's title is only its name); answers its id. What the template holds comes
	 * with the server's answer; a title typed meanwhile is written after it, as any cell typed into a row being made. */
	createFrom(template: string, after: string | null, row: Omit<NewRow, 'id'>): string | null {
		if (this.destroyed) return null;
		const made = { ...row, id: crypto.randomUUID() };
		this.make(after, [made], template);
		return made.id;
	}

	/** Send the row to the trash: hidden at once. */
	trash(row: string): void {
		const e = this.entries.get(row);
		if (this.destroyed || e === undefined) return;
		// Trashing a row gives up what was refused in it: it can no longer be taken.
		for (const [p, cell] of [...e.cells]) {
			if (cell.fault !== null && !waiting(cell.fault) && cell.sent === null) e.cells.delete(p);
		}
		this.act(e, { kind: 'trash' });
	}

	/** Bring the row back from the trash: shown at once when it was seen here. */
	restore(row: string): void {
		if (this.destroyed) return;
		this.act(this.entries.get(row) ?? this.entry(row, null, 'trashed'), { kind: 'restore' });
	}

	/** Move the row after `after` (null: first): moved at once. */
	place(row: string, after: string | null): void {
		const e = this.entries.get(row);
		if (this.destroyed || e === undefined || after === row) return;
		const others = this.order.filter((o) => o.id !== row);
		const at = after === null ? -1 : others.findIndex((o) => o.id === after);
		e.place = drawBetween(at < 0 ? null : others[at].pos, others[at + 1]?.pos ?? null, 1)[0] ?? null;
		this.act(e, { kind: 'place', after });
	}

	/** Copy the row with its values, after what was typed in it is stored; null: refused (told by `refused`). */
	copy(row: string): Promise<string | null> {
		const e = this.entries.get(row);
		if (this.destroyed || e === undefined) return Promise.resolve(null);
		return new Promise((done) => this.act(e, { kind: 'copy', done }));
	}

	/** Send `rows` to the trash in one go, hidden at once; answers, once every one is answered, those refused and why. A
	 * refusal is told there alone, never to `refused`; what gets no answer is sent again and waited for, as for one row. */
	trashMany(rows: readonly string[]): Promise<RowRefused[]> {
		return this.many(rows, false, (e, told) => {
			// Trashing a row gives up what was refused in it: it can no longer be taken.
			for (const [p, cell] of [...e.cells]) {
				if (cell.fault !== null && !waiting(cell.fault) && cell.sent === null) e.cells.delete(p);
			}
			return { kind: 'trash', told };
		});
	}

	/** Bring `rows` back from the trash in one go, as `trashMany` sends them there. */
	restoreMany(rows: readonly string[]): Promise<RowRefused[]> {
		return this.many(rows, true, (_e, told) => ({ kind: 'restore', told }));
	}

	/** Copy `rows` in one go, each after what was typed in it is stored; answers, once every one is answered, the copies
	 * by row and those refused and why. A copy is never sent again unasked. */
	copyMany(rows: readonly string[]): Promise<{ copies: Map<string, string>; refused: RowRefused[] }> {
		const copies = new Map<string, string>();
		const make = (e: Entry, told: Told): Act => ({ kind: 'copy', told, done: (id) => void (id !== null && copies.set(e.id, id)) });
		return this.many(rows, false, make).then((refused) => ({ copies, refused }));
	}

	/** Signed in again: everything `unsent` or `signed-out` goes now. */
	resend(): void {
		if (this.destroyed) return;
		this.resume(true);
		if (this.readTimer !== null) {
			clearTimeout(this.readTimer);
			this.readTimer = null;
			this.startRead();
		}
	}

	/** Whether the server holds the row `row`: one made here does once its creation was answered. */
	made(row: string): boolean {
		return this.entries.get(row)?.state === 'standing';
	}

	/** A cell not stored for whatever reason, or an act on a row not answered. */
	unsaved(): boolean {
		if (this.creations.length > 0) return true;
		for (const e of this.entries.values()) {
			if (e.cells.size > 0 || e.acts.length > 0 || e.busy) return true;
		}
		return false;
	}

	/** No timer after it, no answer applied. */
	destroy(): void {
		this.destroyed = true;
		if (this.retryTimer !== null) clearTimeout(this.retryTimer);
		if (this.readTimer !== null) clearTimeout(this.readTimer);
		this.retryTimer = null;
		this.readTimer = null;
		// Nobody applies an answer any more: who waits for a copy is told there is none.
		for (const e of this.entries.values()) {
			for (const a of e.acts) if (a.kind === 'copy') a.done(null);
		}
	}

	/** One act a row over `rows`, queued together and drawn once; answers once every row is answered. A row this tab
	 * does not hold is refused as gone, unless `unseen` takes it as one in the trash (a restore). */
	private many(rows: readonly string[], unseen: boolean, make: (e: Entry, told: Told) => Act): Promise<RowRefused[]> {
		const ids = [...new Set(rows)];
		if (this.destroyed) return Promise.resolve(ids.map((row) => ({ row, fault: 'unsent' as const })));
		return new Promise((done) => {
			const refused: RowRefused[] = [];
			let left = ids.length + 1;
			const one = (row: string | null) => (fault: Fault | null) => {
				if (row !== null && fault !== null) refused.push({ row, fault });
				left--;
				if (left === 0) done(refused);
			};
			for (const row of ids) {
				const e = this.entries.get(row) ?? (unseen ? this.entry(row, null, 'trashed') : undefined);
				if (e === undefined) {
					one(row)('gone');
					continue;
				}
				e.acts.push(make(e, one(row)));
				this.ready.add(e.id);
				this.mark(e);
			}
			this.flush();
			this.pump();
			one(null)(null);
		});
	}

	// --- reads ---

	private want(ids: readonly string[] | null): void {
		if (this.wantAll) return;
		if (ids === null) {
			this.wantAll = true;
			this.wantIds.clear();
			return;
		}
		for (const id of ids) this.wantIds.add(id);
		if (this.wantIds.size > READ_IDS_MAX) {
			this.wantAll = true;
			this.wantIds.clear();
		}
	}

	private startRead(): void {
		if (this.destroyed || this.reading || this.readTimer !== null) return;
		if (!this.wantAll && this.wantIds.size === 0) return;
		const ids = this.wantAll ? null : [...this.wantIds];
		this.wantAll = false;
		this.wantIds.clear();
		this.reading = true;
		const began = this.clock;
		this.deps.read(ids).then(
			(rows) => this.onRead(ids, began, rows),
			(error: unknown) => this.onReadFailed(ids, error)
		);
	}

	private onRead(ids: readonly string[] | null, began: number, rows: Row[]): void {
		if (this.destroyed) return;
		this.reading = false;
		this.#readFault = null;
		this.readDelay = RETRY_FIRST;
		const again: string[] = [];
		const answered = new Set<string>();
		for (const r of rows) {
			answered.add(r.id);
			const e = this.entries.get(r.id);
			if (e === undefined) {
				this.entry(r.id, r, 'standing');
				continue;
			}
			e.readSince = true;
			if (e.state === 'making') continue;
			if (e.touched > began) {
				again.push(r.id);
				continue;
			}
			if (e.row === null || !sameRow(e.row, r)) e.row = r;
			if (e.state === 'gone') this.comeBack(e);
			e.state = 'standing';
			this.mark(e);
		}
		const named = ids === null ? [...this.entries.keys()] : ids;
		for (const id of named) {
			const e = this.entries.get(id);
			if (e === undefined || answered.has(id)) continue;
			e.readSince = true;
			if (e.state === 'making') continue;
			if (e.touched > began) {
				again.push(id);
				continue;
			}
			if (e.state === 'standing') this.lose(e);
		}
		if (ids === null) this.#loaded = true;
		if (again.length > 0) this.want(again);
		this.flush();
		this.startRead();
		this.pump();
	}

	private onReadFailed(ids: readonly string[] | null, error: unknown): void {
		if (this.destroyed) return;
		this.reading = false;
		this.#readFault = faultOf(error);
		this.want(ids);
		this.readTimer = setTimeout(() => {
			this.readTimer = null;
			this.startRead();
		}, this.readDelay);
		this.readDelay = Math.min(this.readDelay * 2, RETRY_MAX);
	}

	/** A row the server no longer answers: it leaves, or stays with what was typed in it marked `gone`. */
	private lose(e: Entry): void {
		e.state = 'gone';
		for (const cell of e.cells.values()) {
			if (cell.sent === null) cell.fault = 'gone';
		}
		this.mark(e);
		this.forgetIfDone(e);
	}

	/** A row that was gone is answered again: what was typed in it goes once more. */
	private comeBack(e: Entry): void {
		let any = false;
		for (const cell of e.cells.values()) {
			if (cell.sent !== null || (cell.fault !== 'gone' && cell.fault !== 'trashed')) continue;
			cell.fault = null;
			cell.dirty = true;
			cell.at = ++this.tick;
			any = true;
		}
		if (any) this.enqueueCells(e);
	}

	// --- cells ---

	private put(e: Entry, prop: string, value: Value | null): void {
		const stored = storedOf(e.row, prop);
		const cell = e.cells.get(prop);
		this.mark(e);
		if (sameValue(stored, value ?? undefined) && (cell === undefined || (cell.sent === null && !cell.maybe))) {
			// Back to what is stored before anything of it went: nothing to send.
			e.cells.delete(prop);
			this.forgetIfDone(e);
			return;
		}
		const c: Cell = cell ?? { value, fault: null, seq: 0, sent: null, dirty: true, at: 0, alone: false, maybe: false };
		c.value = value;
		c.fault = this.signedOut ? 'signed-out' : null;
		c.seq = ++this.seq;
		c.dirty = true;
		c.at = ++this.tick;
		e.cells.set(prop, c);
		this.enqueueCells(e);
	}

	/** Make sure a cells' turn stands at the end of the row's line for what was set by now. */
	private enqueueCells(e: Entry): void {
		const tail = e.acts.at(-1);
		if (tail !== undefined && tail.kind === 'cells') tail.at = this.tick;
		else e.acts.push({ kind: 'cells', at: this.tick });
		this.ready.add(e.id);
	}

	/** The cells to send at a cells' turn: set by then, waiting, not refused. */
	private candidates(e: Entry, at: number): [string, Cell][] {
		const out: [string, Cell][] = [];
		for (const entry of e.cells) {
			const cell = entry[1];
			const sendable = cell.fault === null || waiting(cell.fault);
			if (cell.dirty && cell.sent === null && cell.at <= at && sendable) out.push(entry);
		}
		return out;
	}

	private sendCells(e: Entry, at: number): boolean {
		const all = this.candidates(e, at);
		const values = all.filter(([p]) => p !== TITLE);
		const alone = values.find(([, c]) => c.alone);
		const batch = alone !== undefined ? [alone] : values.slice(0, VALUES_MAX_CALL);
		if (batch.length > 0) {
			const sent = batch.map(([p, c]) => ({ prop: p, cell: c, seq: c.seq }));
			const map = new Map<string, Value | null>();
			for (const s of sent) {
				s.cell.sent = s.seq;
				s.cell.dirty = false;
				map.set(s.prop, s.cell.value);
			}
			this.begin(e);
			this.deps.setValues(e.id, map).then(
				(row) => this.onCells(e, sent, row, null),
				(error: unknown) => this.onCellsFailed(e, sent, faultOf(error))
			);
			return true;
		}
		const title = all.find(([p]) => p === TITLE);
		if (title === undefined) return false;
		const cell = title[1];
		const sent = [{ prop: TITLE, cell, seq: cell.seq }];
		cell.sent = cell.seq;
		cell.dirty = false;
		this.begin(e);
		const text = cell.value !== null && 'text' in cell.value ? cell.value.text : '';
		this.deps.setTitle(e.id, text).then(
			(stored) => this.onCells(e, sent, null, stored),
			(error: unknown) => this.onCellsFailed(e, sent, faultOf(error))
		);
		return true;
	}

	private onCells(e: Entry, sent: Sent[], row: Row | null, title: string | null): void {
		if (this.destroyed) return;
		this.retryDelay = RETRY_FIRST;
		this.end(e, true);
		if (e.row !== null) {
			// Merged for what it wrote, never whole: the rest of the answer may be older than a read answered meanwhile.
			if (row !== null) {
				const values = new Map(e.row.values);
				for (const s of sent) {
					const v = row.values.get(s.prop);
					if (v === undefined) values.delete(s.prop);
					else values.set(s.prop, v);
				}
				e.row = { ...e.row, values, editedBy: row.editedBy, editedAt: row.editedAt };
			}
			if (title !== null) e.row = { ...e.row, title };
		}
		for (const s of sent) {
			if (e.cells.get(s.prop) !== s.cell) continue;
			s.cell.sent = null;
			s.cell.alone = false;
			if (s.cell.seq === s.seq) e.cells.delete(s.prop);
		}
		this.settle(e);
	}

	private onCellsFailed(e: Entry, sent: Sent[], fault: Fault): void {
		if (this.destroyed) return;
		this.end(e, fault === 'unsent');
		const current = sent.filter((s) => e.cells.get(s.prop) === s.cell);
		for (const s of current) s.cell.sent = null;
		if (fault === 'invalid' && sent.length > 1) {
			// Sent again one at a time, so only the one at fault is marked.
			for (const s of current) {
				s.cell.alone = true;
				s.cell.dirty = true;
			}
		} else if (waiting(fault)) {
			for (const s of current) {
				s.cell.dirty = true;
				s.cell.fault = fault;
				s.cell.maybe ||= fault === 'unsent';
			}
			this.pause(e, fault);
		} else {
			for (const s of current) {
				s.cell.alone = false;
				// A newer value typed over the refused one goes on its own.
				if (s.cell.seq === s.seq) {
					s.cell.fault = fault;
					s.cell.dirty = true;
				}
			}
		}
		this.settle(e);
	}

	// --- acts on whole rows ---

	private act(e: Entry, act: Act): void {
		e.acts.push(act);
		this.ready.add(e.id);
		this.mark(e);
		this.flush();
		this.pump();
	}

	private sendAct(e: Entry, act: Exclude<Act, { kind: 'cells' }>): void {
		this.begin(e);
		const id = e.id;
		switch (act.kind) {
			case 'trash':
				this.deps.trash(id).then(
					() => this.onAct(e, act, () => (e.state = 'trashed')),
					(error: unknown) => this.onActFailed(e, act, faultOf(error), () => this.trash(id))
				);
				return;
			case 'restore':
				this.deps.restore(id).then(
					() => this.onAct(e, act, () => (e.state = 'standing')),
					(error: unknown) => this.onActFailed(e, act, faultOf(error), () => this.restore(id))
				);
				return;
			case 'place': {
				const after = act.after;
				this.deps.place(id, after).then(
					(position) =>
						this.onAct(e, act, () => {
							if (e.row !== null) e.row = { ...e.row, position };
							if (!e.acts.some((a) => a !== act && a.kind === 'place')) e.place = null;
						}),
					(error: unknown) => this.onActFailed(e, act, faultOf(error), () => this.place(id, after))
				);
				return;
			}
			case 'copy':
				this.deps.copy(id).then(
					(copy) => {
						if (this.destroyed) return;
						act.done(copy);
						this.onAct(e, act, () => {}, false);
					},
					(error: unknown) => {
						if (this.destroyed) return;
						act.done(null);
						this.onActFailed(e, act, faultOf(error), () => void this.copy(id));
					}
				);
				return;
		}
	}

	private onAct(e: Entry, act: Act, apply: () => void, touches = true): void {
		if (this.destroyed) return;
		this.retryDelay = RETRY_FIRST;
		this.end(e, touches);
		e.acts.splice(e.acts.indexOf(act), 1);
		apply();
		if ('told' in act) act.told?.(null);
		if (e.state === 'trashed') {
			// What was refused in a trashed row is given up with it.
			for (const [p, cell] of [...e.cells]) {
				if (cell.fault !== null && !waiting(cell.fault) && cell.sent === null) e.cells.delete(p);
			}
		}
		this.settle(e);
	}

	private onActFailed(e: Entry, act: Act, fault: Fault, again: () => void): void {
		if (this.destroyed) return;
		// Already in the trash (an answer lost, or another member's doing), or gone for good: what was asked stands.
		if (act.kind === 'trash' && (fault === 'trashed' || fault === 'gone')) {
			this.onAct(e, act, () => (e.state = 'trashed'));
			return;
		}
		// A copy is never sent again unasked: it would make a second.
		if (waiting(fault) && act.kind !== 'copy') {
			this.end(e, true);
			this.pause(e, fault);
			this.settle(e);
			return;
		}
		this.end(e, act.kind !== 'copy');
		e.acts.splice(e.acts.indexOf(act), 1);
		if (act.kind === 'place' && !e.acts.some((a) => a.kind === 'place')) e.place = null;
		this.settle(e);
		if ('told' in act && act.told !== undefined) act.told(fault);
		else this.deps.refused(act.kind as 'trash' | 'restore' | 'place' | 'copy', fault, again);
	}

	// --- creations ---

	private make(after: string | null, rows: NewRow[], template?: string): void {
		if (this.destroyed) return;
		const fresh = rows.filter((r) => !this.entries.has(r.id));
		if (fresh.length === 0) return;
		const at = after === null ? -1 : this.order.findIndex((o) => o.id === after);
		const prev = after === null ? null : at < 0 ? (this.order.at(-1)?.pos ?? null) : this.order[at].pos;
		const next = after !== null && at < 0 ? null : (this.order[at + 1]?.pos ?? null);
		const keys = drawBetween(prev, next, fresh.length);
		const moment = new Date(this.deps.now?.() ?? Date.now()).toISOString();
		fresh.forEach((r, i) => {
			const row: Row = {
				id: r.id,
				// a row from a template starts untitled: a title typed meanwhile is a cell, written once it stands
				title: template === undefined ? r.title : '',
				icon: r.icon,
				position: keys[i] ?? '',
				createdBy: '',
				createdAt: moment,
				editedBy: '',
				editedAt: moment,
				// the server gives the number (D-058): none is shown until it answers, never a guess
				number: null,
				values: new Map(r.values)
			};
			const e = this.entry(r.id, row, 'making');
			if (template !== undefined && r.title !== '') this.put(e, TITLE, { text: r.title });
		});
		if (template !== undefined) {
			for (const r of fresh) {
				this.creations.push({ after, rows: [r], template, maybe: false });
				after = r.id;
			}
			this.flush();
			this.pump();
			return;
		}
		let standsAfter = after;
		for (const part of rowCalls(fresh, rowInput)) {
			this.creations.push({ after: standsAfter, rows: part, maybe: false });
			standsAfter = part[part.length - 1].id;
		}
		this.flush();
		this.pump();
	}

	private sendCreation(): void {
		const head = this.creations[0];
		this.creating = true;
		this.inFlight++;
		const sent = head.template === undefined ? this.deps.create(head.after, head.rows) : this.fromTemplate(head, head.template);
		sent.then(
			(rows) => this.onCreated(head, rows),
			(error: unknown) => this.onCreateFailed(head, faultOf(error))
		);
	}

	/** The one row of `making` made from `template`, as the server answers it. */
	private fromTemplate(making: Making, template: string): Promise<Row[]> {
		const call = this.deps.createFromTemplate;
		const row = making.rows[0];
		if (call === undefined || row === undefined) return Promise.reject(new Error('no row is made from a template here'));
		return call(making.after, row, template).then((one) => [one]);
	}

	private onCreated(making: Making, rows: Row[]): void {
		if (this.destroyed) return;
		this.creating = false;
		this.inFlight--;
		this.retryDelay = RETRY_FIRST;
		this.creations.splice(this.creations.indexOf(making), 1);
		const answered = new Map(rows.map((r) => [r.id, r]));
		const missing: string[] = [];
		for (const r of making.rows) {
			const e = this.entries.get(r.id);
			if (e === undefined) continue;
			const row = answered.get(r.id);
			if (row !== undefined) e.row = row;
			else missing.push(r.id);
			e.state = 'standing';
			e.touched = ++this.clock;
			this.ready.add(e.id);
			this.mark(e);
			this.readAgain(e);
		}
		if (missing.length > 0) this.ask(missing);
		this.flush();
		this.pump();
	}

	private onCreateFailed(making: Making, fault: Fault): void {
		if (this.destroyed) return;
		this.creating = false;
		this.inFlight--;
		if (waiting(fault)) {
			// The same ids are sent again: a row already made under one is answered as it is.
			making.maybe ||= fault === 'unsent';
			if (fault === 'signed-out') {
				this.endSession();
				this.flush();
				return;
			}
			this.creationsPaused = true;
			this.scheduleRetry();
			return;
		}
		this.creations.splice(this.creations.indexOf(making), 1);
		const ids = new Set(making.rows.map((r) => r.id));
		// A later creation that stood after a refused one stands where that one did.
		for (const later of this.creations) {
			if (later.after !== null && ids.has(later.after)) later.after = making.after;
		}
		for (const e of this.entries.values()) {
			for (const a of e.acts) if (a.kind === 'place' && a.after !== null && ids.has(a.after)) a.after = making.after;
		}
		// A row trashed meanwhile is not made again.
		const wanted = making.rows.filter((r) => {
			const e = this.entries.get(r.id);
			return e === undefined || this.visibleOf(e);
		});
		const again: NewRow[] = wanted.map((r) => {
			const e = this.entries.get(r.id);
			const values = new Map(r.values);
			let title = r.title;
			for (const [p, cell] of e?.cells ?? []) {
				if (p === TITLE) title = cell.value !== null && 'text' in cell.value ? cell.value.text : '';
				else if (cell.value === null) values.delete(p);
				else values.set(p, cell.value);
			}
			return { id: r.id, title, icon: r.icon, values };
		});
		for (const id of ids) {
			const e = this.entries.get(id);
			if (e === undefined) continue;
			for (const a of e.acts) if (a.kind === 'copy') a.done(null);
			this.entries.delete(id);
			this.ready.delete(id);
			this.unstoredRows.delete(id);
			this.unstoredDirty = true;
			this.orderDirty = true;
		}
		const after = making.after;
		const template = making.template;
		this.flush();
		this.pump();
		if (making.maybe) this.ask([...ids]);
		if (again.length === 0) return;
		// a template gone (trashed, or no longer this database's) is said; an empty row only when the member asks
		const gone = template !== undefined && (fault === 'gone' || fault === 'trashed');
		const plain = gone ? () => this.make(after, again) : undefined;
		this.deps.refused('create', fault, () => this.make(after, again, template), plain, again.map((r) => r.id));
	}

	// --- the lines ---

	private entry(id: string, row: Row | null, state: State): Entry {
		const e: Entry = {
			id,
			row,
			state,
			touched: 0,
			readSince: false,
			cells: new Map(),
			acts: [],
			busy: false,
			paused: false,
			place: null,
			shown: null,
			visible: false,
			pos: ''
		};
		this.entries.set(id, e);
		this.mark(e);
		return e;
	}

	private begin(e: Entry): void {
		e.busy = true;
		e.readSince = false;
		this.inFlight++;
	}

	/** A request of the row answered; `touches`: what it did may be newer than a read that began before. */
	private end(e: Entry, touches: boolean): void {
		e.busy = false;
		this.inFlight--;
		if (touches) e.touched = ++this.clock;
		this.readAgain(e);
	}

	/** Read the row again when a read spoke of it while the request now answered was on its way. */
	private readAgain(e: Entry): void {
		if (!e.readSince) return;
		e.readSince = false;
		this.want([e.id]);
		this.startRead();
	}

	/** After an answer: draw, forget a row with nothing left, send what is next. */
	private settle(e: Entry): void {
		this.mark(e);
		this.ready.add(e.id);
		this.forgetIfDone(e);
		this.flush();
		this.pump();
	}

	private pause(e: Entry, fault: 'unsent' | 'signed-out'): void {
		if (fault === 'signed-out') {
			this.endSession();
			return;
		}
		e.paused = true;
		this.scheduleRetry();
	}

	/** The session is over: every cell waiting to go says so, and nothing goes. */
	private endSession(): void {
		this.signedOut = true;
		for (const e of this.entries.values()) {
			for (const cell of e.cells.values()) {
				if (cell.fault !== null || cell.sent !== null) continue;
				cell.fault = 'signed-out';
				this.mark(e);
			}
		}
	}

	private scheduleRetry(): void {
		if (this.retryTimer !== null) return;
		this.retryTimer = setTimeout(() => {
			this.retryTimer = null;
			this.resume(false);
		}, this.retryDelay);
		this.retryDelay = Math.min(this.retryDelay * 2, RETRY_MAX);
	}

	/** Send again what got no answer (and, `signedIn`, what was refused for want of a session). */
	private resume(signedIn: boolean): void {
		if (this.retryTimer !== null) {
			clearTimeout(this.retryTimer);
			this.retryTimer = null;
		}
		if (signedIn) this.signedOut = false;
		for (const e of this.entries.values()) {
			if (!e.paused) continue;
			e.paused = false;
			this.ready.add(e.id);
		}
		this.creationsPaused = false;
		this.pump();
	}

	private pump(): void {
		if (this.destroyed || this.signedOut) return;
		if (!this.creating && !this.creationsPaused && this.creations.length > 0 && this.inFlight < IN_FLIGHT_MAX) {
			this.sendCreation();
		}
		for (const id of this.ready) {
			if (this.inFlight >= IN_FLIGHT_MAX) break;
			const e = this.entries.get(id);
			if (e === undefined) {
				this.ready.delete(id);
				continue;
			}
			if (e.busy || e.paused || e.state === 'making' || this.waitsForMaking(e)) continue;
			if (!this.startNext(e)) this.ready.delete(id);
		}
	}

	/** Whether the row's next turn is to stand after a row the server does not hold yet. */
	private waitsForMaking(e: Entry): boolean {
		const act = e.acts[0];
		return act !== undefined && act.kind === 'place' && act.after !== null && this.entries.get(act.after)?.state === 'making';
	}

	/** Send the row's next turn; false when its line is empty. */
	private startNext(e: Entry): boolean {
		while (e.acts.length > 0) {
			const act = e.acts[0];
			if (act.kind !== 'cells') {
				this.sendAct(e, act);
				return true;
			}
			if (this.sendCells(e, act.at)) return true;
			e.acts.shift();
		}
		this.forgetIfDone(e);
		return false;
	}

	/** A row nobody sees any more and nothing waits on leaves this tab. */
	private forgetIfDone(e: Entry): void {
		const idle = e.cells.size === 0 && e.acts.length === 0 && !e.busy;
		if (!idle || (e.state !== 'gone' && !(e.state === 'trashed' && e.row === null))) return;
		this.entries.delete(e.id);
		this.ready.delete(e.id);
		this.dirty.delete(e.id);
		if (this.unstoredRows.delete(e.id)) this.unstoredDirty = true;
		if (e.visible) this.orderDirty = true;
	}

	// --- drawing ---

	private mark(e: Entry): void {
		this.dirty.add(e.id);
	}

	/** Whether a row shows: as the last trash or restore of ours on its way would leave it, else as it stands. */
	private visibleOf(e: Entry): boolean {
		if (e.row === null) return false;
		for (let i = e.acts.length - 1; i >= 0; i--) {
			const kind = e.acts[i].kind;
			if (kind === 'trash') return false;
			if (kind === 'restore') return true;
		}
		if (e.state === 'standing' || e.state === 'making') return true;
		return e.cells.size > 0;
	}

	private flush(): void {
		for (const id of this.dirty) {
			const e = this.entries.get(id);
			if (e === undefined) continue;
			this.draw(e);
		}
		this.dirty.clear();
		if (this.orderDirty) {
			this.orderDirty = false;
			this.rowsDirty = true;
			this.order = [...this.entries.values()]
				.filter((e) => e.visible)
				.sort((a, b) => (a.pos === b.pos ? (a.id < b.id ? -1 : 1) : a.pos < b.pos ? -1 : 1));
		}
		if (this.rowsDirty) {
			this.rowsDirty = false;
			this.#rows = this.order.map((e) => e.shown as Row);
		}
		if (this.unstoredDirty) {
			this.unstoredDirty = false;
			this.#unstored = new Map(this.unstoredRows);
		}
	}

	private draw(e: Entry): void {
		const visible = this.visibleOf(e);
		const row = e.row;
		let shown: Row | null = row;
		if (row !== null && (e.cells.size > 0 || e.place !== null)) {
			let values = row.values;
			let title = row.title;
			for (const [p, cell] of e.cells) {
				if (p === TITLE) {
					title = cell.value !== null && 'text' in cell.value ? cell.value.text : '';
					continue;
				}
				if (values === row.values) values = new Map(row.values);
				if (cell.value === null) (values as Map<string, Value>).delete(p);
				else (values as Map<string, Value>).set(p, cell.value);
			}
			shown = { ...row, title, values, position: e.place ?? row.position };
		}
		const pos = shown?.position ?? '';
		if (visible !== e.visible || (visible && pos !== e.pos)) this.orderDirty = true;
		if (visible && shown !== e.shown) this.rowsDirty = true;
		e.visible = visible;
		e.pos = pos;
		e.shown = shown;
		const before = this.unstoredRows.get(e.id);
		if (e.cells.size === 0) {
			if (before !== undefined) {
				this.unstoredRows.delete(e.id);
				this.unstoredDirty = true;
			}
			return;
		}
		const inner = new Map<string, Unstored>();
		for (const [p, cell] of e.cells) inner.set(p, { value: cell.value, fault: cell.fault });
		this.unstoredRows.set(e.id, inner);
		this.unstoredDirty = true;
	}
}

/** The title as a value: a text, or nothing for an empty one. */
function titleValue(value: Value | null): Value | null {
	if (value === null || !('text' in value) || value.text === '') return null;
	return value;
}

/** `n` provisional keys between two shown positions; an end the order cannot read is left open. */
function drawBetween(prev: string | null, next: string | null, n: number): string[] {
	const lo = prev !== null && validKey(prev) ? prev : null;
	let hi = next !== null && validKey(next) ? next : null;
	if (lo !== null && hi !== null && lo >= hi) hi = null;
	return drawKeys(lo, hi, n);
}
