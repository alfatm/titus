// The page templates' pure parts (D-050): which pages of the `templates` answer are templates, how many pages each
// holds, which rows a search leaves, which templates the empty page's hint offers, and whether a page is blank. Each
// answers from what the caller hands in, so the dialog, the hint and the shell draw without asking anything more.

import type { Page } from '#lib/api/generated';
import type { BlockView } from '#lib/editor/model/schema';
import { ancestorIds } from '#lib/shell/page-tree';
import type { TreePage } from '#lib/shell/page-tree';
import type { BuiltinTemplate } from './builtin';

/** How many templates the empty page's hint offers, ours first, before *More templates…*. */
export const HINT_MAX = 5;

/** The answer as `page-tree` reads it. */
export function treePagesOf(pages: readonly Page[]): TreePage[] {
	return pages.map((page) => ({ id: page.id, parentId: page.parent_id ?? null, title: page.title, icon: page.icon ?? null }));
}

/** The templates themselves among the `templates` answer, in its order: the pages under them left out. */
export function templateRoots(pages: readonly Page[]): Page[] {
	return pages.filter((page) => page.template);
}

/** How many pages template `rootId` holds, itself counted. */
export function pageCount(pages: readonly Page[], rootId: string): number {
	const tree = treePagesOf(pages);
	return tree.filter((page) => page.id === rootId || ancestorIds(tree, page.id).includes(rootId)).length;
}

/** The template that page `id` stands in: itself, or the template above it; null for a page of no template, or
 * while there is no answer. */
export function templateOf(pages: readonly Page[] | undefined, id: string): Page | null {
	if (pages === undefined) return null;
	const tree = treePagesOf(pages);
	const ids = [id, ...ancestorIds(tree, id)];
	const rootId = ids[ids.length - 1];
	const root = pages.find((page) => page.id === rootId);
	return root !== undefined && root.template && pages.some((page) => page.id === id) ? root : null;
}

/** One row of the dialog: one of our templates, or a built-in. */
export type TemplateRow = { kind: 'ours'; page: Page } | { kind: 'builtin'; builtin: BuiltinTemplate };

/** Whether `words` (a name and a description) hold `query`, trimmed and case-folded; an empty query holds. */
function hits(words: string, query: string): boolean {
	const needle = query.trim().toLowerCase();
	return needle === '' || words.toLowerCase().includes(needle);
}

/** The rows a search leaves in each part of the dialog, in order (offidia's `paint`): our templates by their title
 * (`untitled` for one without), the built-ins by their name and description. */
export function templateRows(
	ours: readonly Page[],
	builtins: readonly BuiltinTemplate[],
	query: string,
	untitled: string
): { ours: Page[]; builtins: BuiltinTemplate[] } {
	return {
		ours: ours.filter((page) => hits(page.title === '' ? untitled : page.title, query)),
		builtins: builtins.filter((one) => hits(`${one.name()} ${one.desc()}`, query))
	};
}

/** What the empty page's hint offers: our templates first, then the built-ins, at most `HINT_MAX` in all. */
export function hintRows(ours: readonly Page[], builtins: readonly BuiltinTemplate[]): TemplateRow[] {
	const rows: TemplateRow[] = [
		...ours.map((page): TemplateRow => ({ kind: 'ours', page })),
		...builtins.map((builtin): TemplateRow => ({ kind: 'builtin', builtin }))
	];
	return rows.slice(0, HINT_MAX);
}

/** Whether a page's blocks are blank (offidia's `isBlankPage`): no block, or one paragraph holding nothing, at the
 * edge. The title does not count: a titled page with nothing under it is still blank. */
export function isBlank(blocks: readonly BlockView[]): boolean {
	if (blocks.length > 1) return false;
	return blocks.every((one) => one.type === 'p' && (one.html ?? '') === '' && one.indent === 0);
}
