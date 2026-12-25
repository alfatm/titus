// Where a row dragged over a table or a list would land (offidia's `onRowHandle` and `onGroupDrag`, db-drag.js,
// db-group.js): the line under the pointer, cut at its middle, says the group and the slot among its rows; a heading
// is the start of its group, or the group alone when folded; *New* is its group's end. Only drawn lines are found, so
// lines drawn as the view scrolls under a drag are found as soon as they stand.

import type { Group } from '../group';
import type { Row } from '../types';
import type { Line } from './lines';

/** Where a row lands: its group (null: not grouped) and its slot among the group's rows, itself left out (null: the
 * group alone). */
export interface RowTarget {
	group: string | null;
	index: number | null;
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
}

/** The element of the line `key`. */
function lineElement(body: HTMLElement, key: string): HTMLElement | null {
	return body.querySelector<HTMLElement>(`:scope > [data-key="${CSS.escape(key)}"]`);
}

/** The drawn line at height `y`, and whether `y` is in its lower half; below every line, the last one's lower half. */
function lineAt(body: HTMLElement, y: number): { el: HTMLElement; key: string; after: boolean } | null {
	let last: HTMLElement | null = null;
	for (const el of body.querySelectorAll<HTMLElement>(':scope > [data-key]')) {
		const box = el.getBoundingClientRect();
		if (box.height === 0) continue;
		last = el;
		if (y < box.bottom) return { el, key: el.dataset.key ?? '', after: y >= box.top + box.height / 2 };
	}
	return last === null ? null : { el: last, key: last.dataset.key ?? '', after: true };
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
	if (line.kind === 'row') {
		group = line.group;
		let before = 0;
		for (const r of rowsOf(group)) {
			if (r.id === line.row.id) break;
			if (r.id !== row.id) before++;
		}
		index = before + (hit.after && line.row.id !== row.id ? 1 : 0);
		edge = hit.after ? 'bottom' : 'top';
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
	if (group !== null && !scope.takes(group)) return { target: null, mark: head ?? hit.el };
	if (scope.sorted) return grouped && group !== null ? { target: { group, index: null }, mark } : null;
	if (edge === null || index === null) return { target: { group, index }, mark };
	const box = hit.el.getBoundingClientRect();
	const clip = scope.clip.getBoundingClientRect();
	const left = Math.max(box.left, clip.left) + scope.inset;
	const right = Math.min(box.right, clip.right);
	const top = edge === 'top' ? box.top : box.bottom;
	return { target: { group, index }, mark, line: new DOMRect(left, top - 1, Math.max(0, right - left), 2) };
}
