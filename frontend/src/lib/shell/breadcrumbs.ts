/**
 * The topbar breadcrumbs' shape, as plain functions: the crumbs of the open page (its ancestors root
 * first, then itself), and the fold that keeps a deep trail to one line.
 */
import { ancestorIds } from './page-tree';
import type { TreePage } from './page-tree';

/** The crumbs of page `id`: its ancestors root first, then itself; empty when `id` is not in `pages`. */
export function crumbTrail(pages: TreePage[], id: string): TreePage[] {
	const byId = new Map<string, TreePage>();
	for (const page of pages) byId.set(page.id, page);
	const self = byId.get(id);
	if (self === undefined) return [];
	// `ancestorIds` answers nearest first; the trail reads root down, so it is reversed.
	const ancestors: TreePage[] = [];
	for (const ancestorId of ancestorIds(pages, id).reverse()) {
		const page = byId.get(ancestorId);
		if (page !== undefined) ancestors.push(page);
	}
	return [...ancestors, self];
}

/** The crumbs to draw: all of them up to 4; past 4, the first, `hidden` (the middle ones), then the last two. */
export function foldTrail<T>(trail: readonly T[]): { head: T[]; hidden: T[]; tail: T[] } {
	if (trail.length <= 4) return { head: [...trail], hidden: [], tail: [] };
	return { head: trail.slice(0, 1), hidden: trail.slice(1, -2), tail: trail.slice(-2) };
}
