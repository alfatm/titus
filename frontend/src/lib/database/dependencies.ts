// Dependencies (D-065): what must end before what can start. A row names the rows it waits for in a relation of the
// database to itself whose property carries the role `blocked_by`, beside `parent` (D-064) on a relation of its own;
// what waits for a row is read backwards from that, as any other side is (D-055). The settings of the plan stand on the
// same property as the role. These are the pure steps: the property and its settings, the links as a graph, whether a
// link would close a loop, what a row still waits for, the dates the plan moves, the shift of an act's changes into the
// writes that move what follows them (offidia's `depCascade`), and an arrow's path. Every walk keeps the rows it has
// seen, so a loop that stands (written by two members at once, or a CSV) ends it.

import { isDone } from './sub-items';
import type { PickRule } from './sub-items';
import { dayNumber, dayOfNumber, fixedBy, spanOf, spanWrites } from './timeline';
import { fieldOf, isComputed, isRelation } from './types';
import type { Database, Field, Property, Row, Value, View } from './types';

/** How the rows that wait move when what they wait for moves: `overlap`, only when they would start before it ends;
 * `gap`, by as many days as it moved, never overlapping; `none`, never. */
export type DepShift = 'overlap' | 'gap' | 'none';
export const DEP_SHIFTS: readonly DepShift[] = ['overlap', 'gap', 'none'];

/** The property that says what a row waits for in `database`, whose page is `id`: the first live property carrying the
 * role `blocked_by` that is a relation holding its value and points at this very database. Undefined: dependencies are
 * off. */
export function blockedByProperty(database: Database, id: string): Property | undefined {
	return database.properties.find((p) => p.role === 'blocked_by' && p.type === 'relation' && p.mirror === undefined && p.target === id);
}

/** The other side of `blockedBy` in its own database: *Blocking*, which reads what waits for a row. */
export function blockingProperty(database: Database, blockedBy: Property): Property | undefined {
	return database.properties.find((p) => p.type === 'relation' && p.mirror === blockedBy.id && p.target === blockedBy.target);
}

/** The relations of `database` (page `id`) dependencies may be turned on over: those holding a value, pointing at
 * itself and carrying no role, so one relation never holds two. */
export function blockedByCandidates(database: Database, id: string): Property[] {
	return database.properties.filter((p) => isRelation(p) && p.mirror === undefined && p.target === id && p.role === undefined);
}

/** The settings of the plan, as `blockedBy` holds them: a shift that is none of the others reads `overlap`, weekends
 * are skipped only when said, and `dates` names a property or is absent (automatic). */
export interface DepSettings {
	shift: DepShift;
	weekends: boolean;
	dates?: string;
}

export function depSettings(blockedBy: Property): DepSettings {
	const out: DepSettings = { shift: blockedBy.shift ?? 'overlap', weekends: blockedBy.weekends === true };
	if (blockedBy.dates !== undefined) out.dates = blockedBy.dates;
	return out;
}

// ---- The links ---------------------------------------------------------------------------------------------------------

/** The links of the rows standing: what each row waits for (`preds`, in the order its value names them) and what waits
 * for each (`follows`). A row never waits for itself, nor for a row that does not stand. */
export interface DepGraph {
	preds: ReadonlyMap<string, readonly string[]>;
	follows: ReadonlyMap<string, readonly string[]>;
}

export const NO_GRAPH: DepGraph = { preds: new Map(), follows: new Map() };

/** The graph of `rows` by the relation `prop`. */
export function depGraph(rows: Iterable<Row>, prop: string): DepGraph {
	const list = [...rows];
	const standing = new Set(list.map((row) => row.id));
	const preds = new Map<string, string[]>();
	const follows = new Map<string, string[]>();
	for (const row of list) {
		const value = row.values.get(prop);
		if (value === undefined || !('rows' in value)) continue;
		const named: string[] = [];
		for (const id of value.rows) {
			if (id === row.id || !standing.has(id) || named.includes(id)) continue;
			named.push(id);
			const list = follows.get(id);
			if (list === undefined) follows.set(id, [row.id]);
			else list.push(row.id);
		}
		if (named.length > 0) preds.set(row.id, named);
	}
	return { preds, follows };
}

/** The rows reached from `row` along `way` (what waits for it, or what it waits for), at any depth; `row` itself only
 * when a loop leads back to it. */
export function reached(graph: DepGraph, row: string, way: 'follows' | 'preds'): Set<string> {
	const edges = graph[way];
	const out = new Set<string>();
	const stack = [...(edges.get(row) ?? [])];
	while (stack.length > 0) {
		const id = stack.pop() as string;
		if (out.has(id)) continue;
		out.add(id);
		stack.push(...(edges.get(id) ?? []));
	}
	return out;
}

/** Whether `follower` waiting for `pred` would close a loop: it is the row itself, or `pred` already waits for
 * `follower`, at any depth. */
export function closesLoop(graph: DepGraph, pred: string, follower: string): boolean {
	return pred === follower || reached(graph, follower, 'follows').has(pred);
}

/**
 * The rule a picker, a paste or *Set a property* of `field` keeps for `rows` when `blockedBy` says what a row waits for:
 * on it, the rows and what waits for them are never offered (each would close a loop); on its other side, the rows and
 * what they wait for. Undefined: `field` is neither.
 */
export function depRule(graph: DepGraph, blockedBy: Property | undefined, field: Field, rows: readonly string[]): PickRule | undefined {
	if (blockedBy === undefined || field.type !== 'relation') return undefined;
	const own = field.id === blockedBy.id;
	const side = field.mirror === blockedBy.id && field.target === blockedBy.target;
	if (!own && !side) return undefined;
	const never = new Set<string>(rows);
	for (const row of rows) for (const id of reached(graph, row, own ? 'follows' : 'preds')) never.add(id);
	return { never, one: false, cycle: true };
}

/** What `row` still waits for: the rows it names that stand and are not done by `done`, while it is not done itself.
 * None when nothing says done (`done` undefined). */
export function blockersOf(graph: DepGraph, rows: ReadonlyMap<string, Row>, done: Field | undefined, row: Row): Row[] {
	if (done === undefined || isDone(done, row.values.get(done.id))) return [];
	const out: Row[] = [];
	for (const id of graph.preds.get(row.id) ?? []) {
		const pred = rows.get(id);
		if (pred !== undefined && !isDone(done, pred.values.get(done.id))) out.push(pred);
	}
	return out;
}

// ---- The dates the plan moves ----------------------------------------------------------------------------------------

/** The date a plan moves, and the end a bar reads when that date holds none of its own. */
export interface DepDates {
	field: Field;
	end: Field | undefined;
}

/**
 * The dates of the plan (offidia's `depDates`): `settings.dates` when it names a date property standing, else the date
 * of the first timeline among `views` (the database's own), else the first date property; the end is that of the first
 * of those timelines laid by the same date. Undefined when there is none, or the date is worked out: nothing moves.
 */
export function depDates(database: Database, settings: DepSettings, views: readonly View[]): DepDates | undefined {
	const isDate = (f: Field | undefined): f is Field => f !== undefined && f.type === 'date';
	const timelines = views.filter((v) => v.set === undefined && v.kind === 'timeline' && v.date !== undefined && isDate(fieldOf(database, v.date)));
	const named = settings.dates === undefined ? undefined : fieldOf(database, settings.dates);
	let field: Field | undefined = isDate(named) && !isComputed(named) ? named : undefined;
	if (field === undefined && timelines.length > 0) field = fieldOf(database, timelines[0].date as string);
	field ??= database.properties.find((p) => p.type === 'date' && !isComputed(p));
	if (field === undefined || isComputed(field)) return undefined;
	const id = field.id;
	const laid = timelines.find((v) => v.date === id);
	const end = laid?.dateEnd === undefined ? undefined : fieldOf(database, laid.dateEnd);
	return { field, end };
}

// ---- The shift -------------------------------------------------------------------------------------------------------

/** A cell to write: what the owner sets, as a view's editors hand it. */
export interface DepCell {
	row: string;
	field: Field;
	value: Value | null;
}

/** A change an act made, as the rows' store answers it. */
export interface ActChange {
	row: string;
	prop: string;
	now: Value | undefined;
}

/** What `follow` is given: every row standing as it stood before the act, by id; the changes of the act; the property
 * of the links, the plan's settings and its dates. */
export interface FollowInput {
	rows: ReadonlyMap<string, Row>;
	changes: readonly ActChange[];
	blockedBy: Property;
	settings: DepSettings;
	dates: DepDates;
}

/** A bar's first and last day, by number. */
interface Days {
	s: number;
	e: number;
}

/** Whether day number `n` is neither a Saturday nor a Sunday: day 0, 1970-01-01, was a Thursday. */
function workday(n: number): boolean {
	const weekday = (((n + 4) % 7) + 7) % 7;
	return weekday !== 0 && weekday !== 6;
}

/** `row` with `cells` written into it. */
function written(row: Row, cells: ReadonlyArray<{ prop: string; value: Value | null | undefined }>): Row {
	const values = new Map(row.values);
	for (const cell of cells) {
		if (cell.value === null || cell.value === undefined) values.delete(cell.prop);
		else values.set(cell.prop, cell.value);
	}
	return { ...row, values };
}

/**
 * The writes that move what follows the rows an act changed (offidia's `depCascade`), and how many rows they move. Rows
 * whose days the act changed move what waits for them; a link the act made moves the row newly linked and what waits for
 * it, never the others that already waited. From the first to the last in the order of the links: `overlap` starts a
 * row that would start before what it waits for ends on the day after; `gap` moves it by as many days as the latest of
 * them moved, never overlapping; with `weekends` it never starts on a Saturday or a Sunday and keeps its working days.
 * A row whose days the act wrote stays as written; a row without a date, or whose bar a worked-out end keeps still, is
 * not moved, nor does the shift pass through it. Times are kept, as a bar moved by hand keeps them (`spanWrites`).
 */
export function follow(input: FollowInput): { cells: DepCell[]; moved: number } {
	const { rows, changes, blockedBy, settings, dates } = input;
	if (settings.shift === 'none' || changes.length === 0) return { cells: [], moved: 0 };
	const daysOf = (row: Row | undefined): Days | undefined => {
		const span = row === undefined ? undefined : spanOf(dates.field, dates.end, row);
		return span === undefined ? undefined : { s: dayNumber(span.start), e: dayNumber(span.end) };
	};
	const byRow = new Map<string, ActChange[]>();
	for (const change of changes) {
		if (!rows.has(change.row)) continue;
		const list = byRow.get(change.row);
		if (list === undefined) byRow.set(change.row, [change]);
		else list.push(change);
	}
	const cur = new Map(rows);
	for (const [id, list] of byRow) cur.set(id, written(rows.get(id) as Row, list.map((c) => ({ prop: c.prop, value: c.now }))));
	const graph = depGraph(cur.values(), blockedBy.id);
	const before = depGraph(rows.values(), blockedBy.id);

	// The rows whose days the act changed, by how far their end moved; a row dated by the act moves nothing behind it.
	const delta = new Map<string, number>();
	for (const id of byRow.keys()) {
		const now = daysOf(cur.get(id));
		const was = daysOf(rows.get(id));
		if (now === undefined) continue;
		if (was === undefined) delta.set(id, 0);
		else if (now.s !== was.s || now.e !== was.e) delta.set(id, now.e - was.e);
	}
	const acted = new Set(delta.keys());
	const out = new Map<string, DepCell>();
	const moved = new Set<string>();

	const cascade = (from: Map<string, number>, skip: ReadonlySet<string>): void => {
		const user = new Set(from.keys());
		// what follows them in the order of the links, each once: a loop is cut where it is first met
		const order: string[] = [];
		const seen = new Set<string>();
		for (const start of user) {
			if (seen.has(start)) continue;
			seen.add(start);
			const stack: Array<{ id: string; next: number }> = [{ id: start, next: 0 }];
			while (stack.length > 0) {
				const top = stack[stack.length - 1];
				const kids = graph.follows.get(top.id) ?? [];
				if (top.next < kids.length) {
					const kid = kids[top.next] as string;
					top.next++;
					if (!seen.has(kid)) {
						seen.add(kid);
						stack.push({ id: kid, next: 0 });
					}
					continue;
				}
				stack.pop();
				order.push(top.id);
			}
		}
		order.reverse();
		for (const id of order) {
			if (user.has(id) || skip.has(id)) continue;
			const row = cur.get(id);
			const span = row === undefined ? undefined : spanOf(dates.field, dates.end, row);
			if (row === undefined || span === undefined || fixedBy(dates.field, dates.end, span) !== undefined) continue;
			const own = { s: dayNumber(span.start), e: dayNumber(span.end) };
			const preds: Array<{ id: string; days: Days }> = [];
			for (const pred of graph.preds.get(id) ?? []) {
				const days = daysOf(cur.get(pred));
				if (days !== undefined) preds.push({ id: pred, days });
			}
			const hot = preds.filter((p) => from.has(p.id));
			if (hot.length === 0) continue;
			let start = own.s;
			if (settings.shift === 'gap') start += Math.max(...preds.map((p) => from.get(p.id) ?? 0));
			for (const p of hot) if (start <= p.days.e) start = p.days.e + 1;
			if (settings.weekends) while (!workday(start)) start++;
			if (start === own.s) continue;
			let end = start + (own.e - own.s);
			if (settings.weekends) {
				let work = 0;
				for (let n = own.s + 1; n <= own.e; n++) if (workday(n)) work++;
				for (end = start; work > 0; ) {
					end++;
					if (workday(end)) work--;
				}
			}
			const cells = spanWrites(dates.field, dates.end, row, dayOfNumber(start), dayOfNumber(end));
			if (cells.length === 0) continue;
			for (const cell of cells) out.set(`${id}/${cell.field.id}`, { row: id, field: cell.field, value: cell.value });
			cur.set(id, written(row, cells.map((c) => ({ prop: c.field.id, value: c.value }))));
			from.set(id, end - own.e);
			moved.add(id);
		}
	};

	if (delta.size > 0) cascade(delta, new Set());

	// Links the act made: the row newly linked moves after what it now waits for, and what waits for it follows; the
	// rows that already waited for that one stay. A row made by the act is no link of it.
	const link = new Map<string, number>();
	const fresh = new Set<string>();
	for (const [id, list] of byRow) {
		if (!list.some((c) => c.prop === blockedBy.id)) continue;
		const was = before.preds.get(id) ?? [];
		for (const pred of graph.preds.get(id) ?? []) {
			if (was.includes(pred)) continue;
			link.set(pred, 0);
			fresh.add(id);
		}
	}
	if (link.size > 0) {
		const skip = new Set(acted);
		for (const pred of link.keys()) for (const other of graph.follows.get(pred) ?? []) if (!fresh.has(other)) skip.add(other);
		cascade(link, skip);
	}
	return { cells: [...out.values()], moved: moved.size };
}

// ---- An arrow --------------------------------------------------------------------------------------------------------

/**
 * The path of an arrow from the end of a bar at (`x1`, `y1`) to the start of the bar that waits for it at (`x2`, `y2`),
 * bent at right angles as offidia's `depPath`: straight across and down when there is room between them, else around,
 * through the middle of the gap between the lines (`line` high).
 */
export function arrowPath(x1: number, y1: number, x2: number, y2: number, line: number): string {
	const k = 10;
	const r = (n: number): number => Math.round(n * 10) / 10;
	if (x2 - k >= x1 + k) return `M${r(x1)},${r(y1)}H${r(x1 + k)}V${r(y2)}H${r(x2)}`;
	const my = y1 + ((y2 >= y1 ? 1 : -1) * line) / 2;
	return `M${r(x1)},${r(y1)}H${r(x1 + k)}V${r(my)}H${r(x2 - k)}V${r(y2)}H${r(x2)}`;
}

/** The rows a relation's value names, as stored: none for another kind or none at all. */
export function rowsOf(value: Value | undefined): readonly string[] {
	return value !== undefined && 'rows' in value ? value.rows : [];
}
