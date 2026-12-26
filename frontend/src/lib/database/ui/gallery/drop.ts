// Where a row dragged over a gallery would land (D-062): the card under the pointer, or the nearest of its line, cut at
// its middle across, says the group and the slot among its rows; a heading is the start of its group, or the group alone
// when folded; *+ New* is its group's end. The mark is drawn upright beside the card. Only drawn cards are found, as a
// list's lines (`row-drop.ts`), whose rules for a sort and a group that takes no row this follows.

import type { Group } from '../../group';
import type { GalleryLine } from '../../gallery';
import type { Row } from '../../types';
import type { RowTarget } from '../row-drop';

/** What a gallery tells about itself for locating a drop. */
export interface CardDropScope {
	/** Holds the drawn lines, each an element wearing `data-key`, its cards wearing `data-item`, their keys. */
	body: HTMLElement;
	lines: readonly GalleryLine[];
	/** The rows shown, in their order. */
	rows: readonly Row[];
	/** Empty: not grouped. */
	groups: readonly Group[];
	/** A sort stands: no slot is chosen and no mark drawn; a grouped row still changes its group. */
	sorted: boolean;
	/** Whether the row may land in group `to`. */
	takes(to: string): boolean;
}

/** The drawn line at height `y`; below every line, the last. */
function lineAt(body: HTMLElement, y: number): HTMLElement | null {
	let last: HTMLElement | null = null;
	for (const el of body.querySelectorAll<HTMLElement>(':scope > [data-key]')) {
		const box = el.getBoundingClientRect();
		if (box.height === 0) continue;
		last = el;
		if (y < box.bottom) return el;
	}
	return last;
}

/** The card of line `el` nearest `x` across, and whether `x` is past its middle. */
function cardAt(el: HTMLElement, x: number): { el: HTMLElement; key: string; after: boolean } | null {
	let best: { el: HTMLElement; key: string; after: boolean; far: number } | null = null;
	for (const card of el.querySelectorAll<HTMLElement>('[data-item]')) {
		const box = card.getBoundingClientRect();
		const far = x < box.left ? box.left - x : x > box.right ? x - box.right : 0;
		if (best === null || far < best.far) best = { el: card, key: card.dataset.item ?? '', after: x >= box.left + box.width / 2, far };
	}
	return best;
}

/**
 * Where `row` lands at `x`, `y`: the target, the mark to draw (its box in the window) and the element to mark (the
 * group's heading when drawn); a target null with a mark is a group that takes no such row. Null: nowhere.
 */
export function locateCard(scope: CardDropScope, row: Row, x: number, y: number): { target: RowTarget | null; line?: DOMRect; mark?: Element } | null {
	const lineEl = lineAt(scope.body, y);
	const line = lineEl === null ? undefined : scope.lines.find((l) => l.key === lineEl.dataset.key);
	if (lineEl === null || line === undefined || line.kind === 'empty') return null;
	const grouped = scope.groups.length > 0;
	const rowsOf = (key: string | null): readonly Row[] => (key === null ? scope.rows : (scope.groups.find((g) => g.key === key)?.rows ?? []));
	let group: string | null;
	let index: number | null;
	let edge: { el: HTMLElement; after: boolean } | null = null;
	if (line.kind === 'head') {
		group = line.group.key;
		index = line.folded ? null : 0;
	} else {
		const hit = cardAt(lineEl, x);
		const card = hit === null ? undefined : line.cards.find((c) => c.key === hit.key);
		if (hit === null || card === undefined) return null;
		if (card.kind === 'row') {
			group = card.group;
			let before = 0;
			for (const r of rowsOf(group)) {
				if (r.id === card.row.id) break;
				if (r.id !== row.id) before++;
			}
			const after = hit.after && card.row.id !== row.id;
			index = before + (after ? 1 : 0);
			edge = { el: hit.el, after: hit.after };
		} else {
			if (grouped && card.group === null) return null;
			group = card.group === null ? null : card.group.key;
			index = rowsOf(group).filter((r) => r.id !== row.id).length;
			edge = { el: hit.el, after: false };
		}
	}
	const head = group === null ? null : scope.body.querySelector<HTMLElement>(`:scope > [data-key="${CSS.escape(`h:${group}`)}"]`);
	const mark = head ?? undefined;
	if (group !== null && !scope.takes(group)) return { target: null, mark: head ?? lineEl };
	if (scope.sorted) return grouped && group !== null ? { target: { group, index: null }, mark } : null;
	if (edge === null || index === null) return { target: { group, index }, mark };
	const box = edge.el.getBoundingClientRect();
	const at = edge.after ? box.right + 3 : box.left - 3;
	return { target: { group, index }, mark, line: new DOMRect(at - 1, box.top, 2, box.height) };
}
