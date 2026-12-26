// Sub-items (D-064): a row of a database nested under another of the same database. The sub-item names its parent in
// a relation of the database to itself whose property carries the role `parent`; the children are read backwards from
// that, as any other side is (D-055), so nothing has to be kept in step. These are the pure steps every view takes: the
// property that says the parent, the tree of the rows, the lines a table or a list draws of it, what may be a parent,
// and how many of a row's children are done. The other role, `blocked_by` (dependencies, D-065), stands beside `parent` on
// a relation of its own and is read the same way (`dependencies.ts`).

import { isRelation } from './types';
import type { Database, Field, Property, Row, StatusGroup, Value } from './types';

/** The roles a relation to its own database may carry: `parent` (D-064), `blocked_by` (D-065). */
export type Role = 'parent' | 'blocked_by';
export const ROLES: readonly Role[] = ['parent', 'blocked_by'];

/** How a view shows its sub-items: absent, nested; `parents`, only rows without a parent; `flat`, every row as if none
 * had one. */
export type SubMode = 'parents' | 'flat';
export const SUB_MODES: readonly SubMode[] = ['parents', 'flat'];

/** The property that says a row's parent in `database`, whose page is `id`: the first live property carrying the role
 * `parent` that is a relation holding its value (no other side) and points at this very database. Undefined: sub-items
 * are off. */
export function parentProperty(database: Database, id: string): Property | undefined {
	return database.properties.find((p) => p.role === 'parent' && p.type === 'relation' && p.mirror === undefined && p.target === id);
}

/** The other side of `parent` in its own database: the property *Sub-items*, which reads the children. */
export function childrenProperty(database: Database, parent: Property): Property | undefined {
	return database.properties.find((p) => p.type === 'relation' && p.mirror === parent.id && p.target === parent.target);
}

/** The relations of `database` (page `id`) that may be made the parent's: those holding a value and pointing at itself,
 * but for one saying what a row waits for (D-065): a relation holds one role. */
export function parentCandidates(database: Database, id: string): Property[] {
	return database.properties.filter((p) => isRelation(p) && p.mirror === undefined && p.target === id && p.role !== 'blocked_by');
}

/** The rows of a database as a tree: each row's parent, and each parent's children in the rows' order. */
export interface Tree {
	parent: ReadonlyMap<string, string>;
	children: ReadonlyMap<string, readonly string[]>;
}

export const NO_TREE: Tree = { parent: new Map(), children: new Map() };

/**
 * The tree of `rows` (those standing in the database) by the relation `prop`. A row's parent is the first row its value
 * names that stands and is not itself; a value naming several keeps the rest unread. A loop is read broken the same in
 * every browser, whatever order the rows come in: of the rows in the loop, the one with the least id has no parent.
 */
export function treeOf(rows: readonly Row[], prop: string): Tree {
	const standing = new Set(rows.map((row) => row.id));
	const named = new Map<string, string>();
	for (const row of rows) {
		const value = row.values.get(prop);
		if (value === undefined || !('rows' in value)) continue;
		const first = value.rows.find((id) => id !== row.id && standing.has(id));
		if (first !== undefined) named.set(row.id, first);
	}
	// Each row names at most one: every chain ends at a root or runs into a single loop. Walk each chain once, and in a
	// loop found let the least id go.
	const state = new Map<string, 'walking' | 'done'>();
	for (const start of named.keys()) {
		if (state.has(start)) continue;
		const path: string[] = [];
		let at: string | undefined = start;
		while (at !== undefined && !state.has(at)) {
			state.set(at, 'walking');
			path.push(at);
			at = named.get(at);
		}
		if (at !== undefined && state.get(at) === 'walking') {
			const loop = path.slice(path.indexOf(at));
			const least = loop.reduce((a, b) => (b < a ? b : a));
			named.delete(least);
		}
		for (const id of path) state.set(id, 'done');
	}
	const children = new Map<string, string[]>();
	for (const row of rows) {
		const parent = named.get(row.id);
		if (parent === undefined) continue;
		const list = children.get(parent);
		if (list === undefined) children.set(parent, [row.id]);
		else list.push(row.id);
	}
	return { parent: named, children };
}

/** Whether `parent` may be `row`'s parent: neither the row itself nor a row standing under it. */
export function mayParent(tree: Tree, row: string, parent: string): boolean {
	let at: string | undefined = parent;
	// a tree read by `treeOf` has no loop; the count only guards one made by hand
	for (let steps = 0; at !== undefined && steps <= tree.parent.size; steps++) {
		if (at === row) return false;
		at = tree.parent.get(at);
	}
	return true;
}

/** The rows standing under `row`, at any depth. */
export function under(tree: Tree, row: string): Set<string> {
	const out = new Set<string>();
	const stack = [...(tree.children.get(row) ?? [])];
	while (stack.length > 0) {
		const id = stack.pop() as string;
		if (out.has(id)) continue;
		out.add(id);
		stack.push(...(tree.children.get(id) ?? []));
	}
	return out;
}

/** The ancestors of `row`, its parent first. */
export function ancestors(tree: Tree, row: string): string[] {
	const out: string[] = [];
	let at = tree.parent.get(row);
	while (at !== undefined && !out.includes(at)) {
		out.push(at);
		at = tree.parent.get(at);
	}
	return out;
}

/** A line of a nested table or list: a row at its depth, with how many children stand under it in the lines, whether
 * they are open, and whether it is drawn only as the parent of a row the filter shows (`dimmed`); or the *+ New
 * sub-item* line under an open parent's children. */
export type SubLine =
	| { kind: 'row'; row: Row; depth: number; children: number; open: boolean; dimmed: boolean }
	| { kind: 'new'; parent: string; depth: number };

/** What `subLines` is given. */
export interface SubInput {
	/** The rows the view shows (or one group's), in its order: filtered, sorted. */
	shown: readonly Row[];
	/** Every row standing, by id: the parents a filter hides are drawn from it. */
	rows: ReadonlyMap<string, Row>;
	tree: Tree;
	/** The rows whose children are open; `all`: every one, as while the search box holds words. */
	open: ReadonlySet<string> | 'all';
	/** Bring in the parents the filter hides, dimmed; a grouped view brings in none. */
	dim: boolean;
	/** Draw *+ New sub-item* under each open parent's children. */
	add: boolean;
}

/**
 * The lines of a nested view: each row under its parent, siblings in the view's order (so its sorts hold at every
 * level). A row whose parent is not among the lines stands at the top level, unless `dim` brings that parent in, drawn
 * dimmed above it where its first shown descendant would stand. Children of a folded row are left out.
 */
export function subLines(input: SubInput): SubLine[] {
	const { shown, rows, tree, open, dim, add } = input;
	const index = new Map(shown.map((row, i) => [row.id, i]));
	const rank = new Map(index);
	if (dim) {
		// Each hidden ancestor takes the place of its first shown descendant: rows are walked in the view's order and each
		// chain is climbed once.
		const climbed = new Set<string>();
		for (const row of shown) {
			const i = index.get(row.id) as number;
			let at = tree.parent.get(row.id);
			while (at !== undefined && !climbed.has(at) && rows.has(at)) {
				climbed.add(at);
				if (!index.has(at)) rank.set(at, i);
				at = tree.parent.get(at);
			}
		}
	}
	const parentIn = (id: string): string | undefined => {
		const parent = tree.parent.get(id);
		return parent !== undefined && rank.has(parent) ? parent : undefined;
	};
	const kids = new Map<string | undefined, string[]>();
	for (const id of rank.keys()) {
		const parent = parentIn(id);
		const list = kids.get(parent);
		if (list === undefined) kids.set(parent, [id]);
		else list.push(id);
	}
	const byRank = (a: string, b: string): number => (rank.get(a) as number) - (rank.get(b) as number) || (index.has(a) ? 0 : 1) - (index.has(b) ? 0 : 1);
	for (const list of kids.values()) list.sort(byRank);
	const out: SubLine[] = [];
	const stack: Array<{ id: string; depth: number } | { add: string; depth: number }> = (kids.get(undefined) ?? [])
		.map((id) => ({ id, depth: 0 }))
		.reverse();
	while (stack.length > 0) {
		const top = stack.pop() as (typeof stack)[number];
		if ('add' in top) {
			out.push({ kind: 'new', parent: top.add, depth: top.depth });
			continue;
		}
		const row = rows.get(top.id) ?? shown[index.get(top.id) ?? -1];
		if (row === undefined) continue;
		const dimmed = !index.has(top.id);
		const under = kids.get(top.id) ?? [];
		const isOpen = under.length > 0 && (dimmed || open === 'all' || open.has(top.id));
		out.push({ kind: 'row', row, depth: top.depth, children: under.length, open: isOpen, dimmed });
		if (!isOpen) continue;
		if (add && !dimmed) stack.push({ add: top.id, depth: top.depth + 1 });
		for (let i = under.length - 1; i >= 0; i--) stack.push({ id: under[i] as string, depth: top.depth + 1 });
	}
	return out;
}

/** The property whose value says a row is done: the first status (done in its *done* group), else the first checkbox
 * (done ticked); undefined when there is neither. */
export function doneField(database: Database): Property | undefined {
	return database.properties.find((p) => p.type === 'status') ?? database.properties.find((p) => p.type === 'checkbox');
}

/** Whether `value` of `field` says done. */
export function isDone(field: Field, value: Value | undefined): boolean {
	if (value === undefined) return false;
	if (field.type === 'checkbox') return 'check' in value;
	if (field.type !== 'status' || !('options' in value)) return false;
	const group: StatusGroup | undefined = field.options.find((o) => o.id === value.options[0])?.group;
	return group === 'done';
}

/** How many of `children` are done by `field` (undefined: none says done, and only the count is known). */
export function doneOf(children: readonly Row[], field: Field | undefined): { done: number | null; total: number } {
	if (field === undefined) return { done: null, total: children.length };
	let done = 0;
	for (const row of children) if (isDone(field, row.values.get(field.id))) done++;
	return { done, total: children.length };
}

/** The rollup of `database` working out the share done over the other side `children`: what *Progress* made. */
export function progressOf(database: Database, children: string): Property | undefined {
	return database.properties.find((p) => p.type === 'rollup' && p.relation === children && p.rollup === 'percent_done');
}

/** What a picker of a relation keeps to (D-064): rows it never offers, and whether a value is one row at most; `cycle`,
 * the rows never offered would close a loop of dependencies (D-065), not stand a row under itself. */
export interface PickRule {
	never: ReadonlySet<string>;
	one: boolean;
	cycle?: true;
}

/**
 * The rule a picker, a paste or a drop of `field` keeps for the rows `rows` when `parent` says the parent: on the parent
 * itself, the rows and what stands under them are never their parent, and a value is one row; on its other side (the
 * children), the rows and what stands above them are never their children. Undefined: `field` is neither.
 */
export function pickRule(tree: Tree, parent: Property | undefined, field: Field, rows: readonly string[]): PickRule | undefined {
	if (parent === undefined || field.type !== 'relation') return undefined;
	const own = field.id === parent.id;
	const side = field.mirror === parent.id && field.target === parent.target;
	if (!own && !side) return undefined;
	const never = new Set<string>(rows);
	for (const row of rows) for (const id of own ? under(tree, row) : ancestors(tree, row)) never.add(id);
	return { never, one: own };
}
