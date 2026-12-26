// What a nested table or list is handed by its owner (D-064), and the steps its keys take: open and fold a row, move it
// under the row above at its level, move it out to its parent's level. Pure: the views call these and write what they
// answer through their owner.

import type { Group } from '../group';
import { mayParent } from '../sub-items';
import type { SubLine, Tree } from '../sub-items';
import type { Field, Value } from '../types';
import type { Line } from './lines';

/** What a nested table or list is given. */
export interface SubView {
	/** The rows' lines, by group key (null: not grouped). */
	lines: ReadonlyMap<string | null, readonly SubLine[]>;
	tree: Tree;
	/** The property that says a row's parent, as its readers see it: written as any cell. */
	field: Field;
	/** Open or fold the sub-items of `row`. */
	toggle(row: string, open: boolean): void;
	/** *+ New sub-item* under `parent`, in `group`: the row made, its id; null when none is made. */
	add(parent: string, group: Group | null): string | null;
}

/** The value naming `parent` as a row's parent; null: none. Written, it is one row or none. */
export function parentValue(parent: string | null): Value | null {
	return parent === null ? null : { rows: [parent] };
}

/** The row a row's line at `index` goes under with "under the row above": the line above it at its depth, in its
 * group, not passing a line nearer the top; null when there is none. */
export function rowAbove(lines: readonly Line[], index: number): string | null {
	const here = lines[index];
	if (here?.kind !== 'row' || here.sub === undefined) return null;
	const depth = here.sub.depth;
	for (let i = index - 1; i >= 0; i--) {
		const line = lines[i];
		if (line === undefined || line.kind === 'head') return null;
		if (line.kind !== 'row' || line.sub === undefined || line.group !== here.group) continue;
		if (line.sub.depth < depth) return null;
		if (line.sub.depth === depth) return line.row.id;
	}
	return null;
}

/** Where a row moved by the keys goes: under `to` (null: the top level); null when it may not, or nothing changes. */
export function keyParent(tree: Tree, row: string, step: 'in' | 'out', lines: readonly Line[], index: number): { parent: string | null; after?: string } | null {
	const now = tree.parent.get(row) ?? null;
	if (step === 'in') {
		const above = rowAbove(lines, index);
		if (above === null || above === now || !mayParent(tree, row, above)) return null;
		return { parent: above };
	}
	if (now === null) return null;
	// out to the parent's level, right after the parent among its siblings
	return { parent: tree.parent.get(now) ?? null, after: now };
}
