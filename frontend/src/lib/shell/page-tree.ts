/**
 * The sidebar tree's shape, as plain functions: what rows to draw, where a page sits, what hangs under it.
 * Ported from offidia's `view-sidebar.js` (`treeKids` and the tree walk); the order and nesting are the
 * server's answer, never repaired — a page whose parent is absent from it is not drawn.
 *
 * A corrupt answer could nest a page under itself or its own descendant, so every walk here is bounded:
 * by the row count, or by a set of ids already met. There is no unbounded loop.
 */

export interface TreePage {
	id: string;
	parentId?: string | null;
	title: string;
	icon?: string | null;
}

export interface TreeRow {
	page: TreePage;
	depth: number;
	hasChildren: boolean;
	open: boolean;
}

/** The children of each parent (`null` is the top level), in the order the server answered them. */
function childrenByParent(pages: TreePage[]): Map<string | null, TreePage[]> {
	const kids = new Map<string | null, TreePage[]>();
	for (const page of pages) {
		const parent = page.parentId ?? null;
		const list = kids.get(parent);
		if (list) list.push(page);
		else kids.set(parent, [page]);
	}
	return kids;
}

/** The rows the sidebar draws: depth-first in the server's sibling order, children only under an open parent. */
export function treeRows(pages: TreePage[], expanded: ReadonlySet<string>): TreeRow[] {
	const kids = childrenByParent(pages);
	const rows: TreeRow[] = [];
	const walk = (parent: string | null, depth: number): void => {
		const list = kids.get(parent) ?? [];
		for (const page of list) {
			// The bound against a cycle: honest input draws at most one row per page, so a walk still
			// going when the rows run out has met a page nested under its own descendant and stops.
			if (rows.length >= pages.length) return;
			const hasChildren = kids.has(page.id);
			const open = expanded.has(page.id);
			rows.push({ page, depth, hasChildren, open });
			if (hasChildren && open) walk(page.id, depth + 1);
		}
	};
	walk(null, 0);
	return rows;
}

/** The ids of `id`'s ancestors, nearest first; empty for a top-level or unknown page. Bounded by the page count. */
export function ancestorIds(pages: TreePage[], id: string): string[] {
	const byId = new Map<string, TreePage>();
	for (const page of pages) byId.set(page.id, page);
	const out: string[] = [];
	const met = new Set<string>([id]);
	let current: TreePage | undefined = byId.get(id);
	while (current) {
		const parent = current.parentId;
		// A top-level page, a parent absent from the answer, or a parent already met — a cycle, which the
		// met set ends after at most one turn more than there are pages.
		if (parent === undefined || parent === null || !byId.has(parent) || met.has(parent)) break;
		out.push(parent);
		met.add(parent);
		current = byId.get(parent);
	}
	return out;
}

/** `id` and every page below it. The result doubles as the set already met, so a cycle ends the walk. */
export function subtreeIds(pages: TreePage[], id: string): Set<string> {
	const kids = childrenByParent(pages);
	const out = new Set<string>([id]);
	const stack: string[] = [id];
	while (stack.length > 0) {
		const current = stack.pop();
		if (current === undefined) break;
		const list = kids.get(current);
		if (!list) continue;
		for (const child of list) {
			if (out.has(child.id)) continue;
			out.add(child.id);
			stack.push(child.id);
		}
	}
	return out;
}

/** The id of the last child of `parentId` (`null` = the top level) in the server's order, or null when none. */
export function lastChildId(pages: TreePage[], parentId: string | null): string | null {
	let last: string | null = null;
	for (const page of pages) {
		const parent = page.parentId ?? null;
		if (parent === parentId) last = page.id;
	}
	return last;
}
