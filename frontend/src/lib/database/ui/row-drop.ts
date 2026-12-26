// Where a row dragged over a table or a list would land (offidia's `onRowHandle` and `onGroupDrag`, db-drag.js,
// db-group.js): the line under the pointer, cut at its middle, says the group and the slot among its rows; a heading
// is the start of its group, or the group alone when folded; *New* is its group's end. Only drawn lines are found, so
// lines drawn as the view scrolls under a drag are found as soon as they stand. Nested (D-064), a row's middle takes
// the row dropped under it, its edges beside it at its level; *+ New sub-item* is the end of its parent's children, and
// past the last row is the top level; a row is never dropped under itself or what stands under it.

import type { Group } from '../group';
import { mayParent } from '../sub-items';
import type { Tree } from '../sub-items';
import type { Row } from '../types';
import type { Line } from './lines';

/** Where a row lands: its group (null: not grouped) and its slot among the group's rows, itself left out (null: the
 * group alone); nested, its parent too (null: the top level; absent: as it is). */
export interface RowTarget {
	group: string | null;
	index: number | null;
	parent?: string | null;
}

/** What a view tells about itself for locating a drop. */
export interface DropScope {
	/** Holds the drawn lines, each an element of its own wearing `data-key`, its line's key. */
	body: HTMLElement;
	/** The box the drawn line is cut to: what the view shows across. */
	clip: Element;
	/** Pixels left out at the line's start (a gutter). */
	inset: number;
	lines: readonly Line[];
	keyIndex: ReadonlyMap<string, number>;
	/** The rows shown, in their order. */
	rows: readonly Row[];
	/** Empty: not grouped. */
	groups: readonly Group[];
	/** A sort stands: no slot is chosen and no line drawn; a grouped row still changes its group. */
	sorted: boolean;
	/** Whether the row may land in group `to`. */
	takes(to: string): boolean;
	/** The tree of the rows, when they are drawn nested. */
	tree?: Tree;
}

/** The element of the line `key`. */
function lineElement(body: HTMLElement, key: string): HTMLElement | null {
	return body.querySelector<HTMLElement>(`:scope > [data-key="${CSS.escape(key)}"]`);
}

/** The drawn line at height `y`, and whether `y` is in its lower half; below every line, the last one's lower half. */
function lineAt(body: HTMLElement, y: number): { el: HTMLElement; key: string; after: boolean; y: number } | null {
	let last: HTMLElement | null = null;
	for (const el of body.querySelectorAll<HTMLElement>(':scope > [data-key]')) {
		const box = el.getBoundingClientRect();
		if (box.height === 0) continue;
		last = el;
		if (y < box.bottom) return { el, key: el.dataset.key ?? '', after: y >= box.top + box.height / 2, y };
	}
	return last === null ? null : { el: last, key: last.dataset.key ?? '', after: true, y: Infinity };
}

/**
 * Where `row` lands at height `y`: the target, the line to draw (its box in the window) and the element to mark (the
 * group's heading when drawn); a target null with a mark is a group that takes no such row. Null: nowhere.
 */
export function locateRow(scope: DropScope, row: Row, y: number): { target: RowTarget | null; line?: DOMRect; mark?: Element } | null {
	const hit = lineAt(scope.body, y);
	const at = hit === null ? undefined : scope.keyIndex.get(hit.key);
	const line = at === undefined ? undefined : scope.lines[at];
	if (hit === null || line === undefined || line.kind === 'empty') return null;
	const grouped = scope.groups.length > 0;
	let group: string | null;
	let index: number | null;
	let edge: 'top' | 'bottom' | null;
	const rowsOf = (key: string | null): readonly Row[] => (key === null ? scope.rows : (scope.groups.find((g) => g.key === key)?.rows ?? []));
	const tree = scope.tree;
	let parent: string | null | undefined;
	if (tree !== undefined && line.kind === 'row') {
		if (line.row.id === row.id) return null;
		const box = hit.el.getBoundingClientRect();
		const middle = hit.y >= box.top + box.height / 4 && hit.y < box.bottom - box.height / 4;
		parent = middle ? line.row.id : (tree.parent.get(line.row.id) ?? null);
		if (parent !== null && !mayParent(tree, row.id, parent)) return { target: null, mark: hit.el };
		if (middle) {
			if (line.group !== null && !scope.takes(line.group)) return { target: null, mark: lineElement(scope.body, `h:${line.group}`) ?? hit.el };
			return { target: { group: line.group, index: null, parent }, mark: hit.el };
		}
	} else if (tree !== undefined && line.kind === 'add' && line.parent !== undefined) {
		if (!mayParent(tree, row.id, line.parent)) return { target: null, mark: hit.el };
		if (line.group !== null && !scope.takes(line.group.key)) return { target: null, mark: lineElement(scope.body, `h:${line.group.key}`) ?? hit.el };
		return { target: { group: line.group === null ? null : line.group.key, index: null, parent: line.parent }, mark: hit.el };
	} else if (tree !== undefined && line.kind !== 'head') parent = null;
	if (line.kind === 'row') {
		group = line.group;
		let before = 0;
		for (const r of rowsOf(group)) {
			if (r.id === line.row.id) break;
			if (r.id !== row.id) before++;
		}
		index = before + (hit.after && line.row.id !== row.id ? 1 : 0);
		edge = hit.after ? 'bottom' : 'top';
		// a parent drawn only for a row shown stands nowhere among the rows: beside it is its level, not a place
		if (line.sub?.dimmed === true) {
			index = null;
			edge = null;
		}
	} else if (line.kind === 'head') {
		group = line.group.key;
		index = line.folded ? null : 0;
		edge = line.folded ? null : 'bottom';
	} else {
		// *New* or the calculations: the end of their group; the calculations of all in a grouped view are no group's.
		if (grouped && line.group === null) return null;
		group = line.group === null ? null : line.group.key;
		index = rowsOf(group).filter((r) => r.id !== row.id).length;
		edge = 'top';
	}
	const head = group === null ? null : lineElement(scope.body, `h:${group}`);
	const mark = head ?? undefined;
	const nested = parent === undefined ? {} : { parent };
	if (group !== null && !scope.takes(group)) return { target: null, mark: head ?? hit.el };
	if (scope.sorted) return (grouped && group !== null) || parent !== undefined ? { target: { group, index: null, ...nested }, mark } : null;
	if (edge === null || index === null) return { target: { group, index, ...nested }, mark };
	const box = hit.el.getBoundingClientRect();
	const clip = scope.clip.getBoundingClientRect();
	const left = Math.max(box.left, clip.left) + scope.inset;
	const right = Math.min(box.right, clip.right);
	const top = edge === 'top' ? box.top : box.bottom;
	return { target: { group, index, ...nested }, mark, line: new DOMRect(left, top - 1, Math.max(0, right - left), 2) };
}
