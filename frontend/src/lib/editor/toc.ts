/**
 * What a table of contents lists: offidia's `tocEntries` over the page's own blocks, and the check that keeps
 * `TocBlock.svelte` from recomputing on a change that cannot touch it. Plain functions, no DOM.
 */

import type { PageModel } from './model/page';
import { htmlToText } from './model/sanitize';
import type { BlockView } from './model/schema';

/** One heading as a table of contents lists it. */
export interface TocEntry {
	id: string;
	level: 1 | 2 | 3;
	/** How far in it stands: its level less the smallest level listed, so the shallowest heading stands flush. */
	depth: number;
	/** The heading's plain text on one line: every run of whitespace one space, trimmed. */
	text: string;
}

const LEVEL: Readonly<Partial<Record<string, 1 | 2 | 3>>> = { h1: 1, h2: 2, h3: 3 };

/** The headings of `blocks` that have text, in their order: toggle headings, and headings under a closed toggle, among
 * them (offidia's `tocEntries`). */
export function tocEntries(blocks: readonly BlockView[]): TocEntry[] {
	const found: Array<Omit<TocEntry, 'depth'>> = [];
	for (const one of blocks) {
		const level = LEVEL[one.type];
		if (level === undefined) continue;
		const text = htmlToText(one.html ?? '').replace(/\s+/g, ' ').trim();
		if (text === '') continue;
		found.push({ id: one.id, level, text });
	}
	const top = Math.min(...found.map((one) => one.level));
	return found.map((one) => ({ ...one, depth: one.level - top }));
}

/** Whether a change to the blocks `changed` (the ids `PageModel.observe` reports) can change what `listed` shows: one
 * of them is a heading now, or `listed` holds it. Reads only. */
export function tocTouched(model: PageModel, changed: ReadonlySet<string>, listed: readonly TocEntry[]): boolean {
	for (const id of changed) {
		const view = model.block(id);
		if (view !== undefined && LEVEL[view.type] !== undefined) return true;
		if (listed.some((one) => one.id === id)) return true;
	}
	return false;
}
