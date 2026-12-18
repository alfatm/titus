/**
 * Where a page dragged in the sidebar tree lands, as plain functions: which zone of a row the pointer
 * is over, whether the drop is allowed there, where it puts the page in `setPlace`'s terms, and where to
 * draw the drop line. Ported from offidia's `drag-sidebar.js` (`onTreePointerDown`, `treeDragUpdate`,
 * `movePageTo`); the component keeps the pointer, this file only answers about it.
 *
 * The sibling order is the order of `pages` filtered by parent — what the server answered, the way
 * `lastChildId` reads it. Nothing here walks the tree without a bound: every loop turns over the page
 * list once.
 */
import type { TreePage } from './page-tree';
import { subtreeIds } from './page-tree';

export type DropZone = 'before' | 'in' | 'after';
export interface DropTarget {
	id: string;
	zone: DropZone;
}
/** Where a dropped page goes, in `setPlace`'s terms; `null` = the top level / first among the siblings. */
export interface DropPlace {
	parentId: string | null;
	afterId: string | null;
}
export interface DropLine {
	top: number;
	left: number;
	width: number;
}

/** The pointer travel, in px, that turns a press on a row into a drag (offidia drag-sidebar.js:12). */
export const DRAG_START_PX = 5;
/** How long after a drag a click on the tree is swallowed (offidia view-sidebar.js:52). */
export const CLICK_GUARD_MS = 300;

/** The zone of a row the pointer is over: top 28% before, bottom 28% after, the middle inside. `offsetY` is the
 * pointer's distance below the row's top; a `height` of 0 or less answers `in`. */
export function dropZone(offsetY: number, height: number): DropZone {
	if (height <= 0) return 'in';
	const f = offsetY / height;
	if (f < 0.28) return 'before';
	if (f > 0.72) return 'after';
	return 'in';
}

/** Whether `draggedId` may be dropped on `targetId`: never on itself or on one of its descendants. */
export function canDropOn(pages: TreePage[], draggedId: string, targetId: string): boolean {
	return !subtreeIds(pages, draggedId).has(targetId);
}

/** The children of `parent` (`null` is the top level), in the order the server answered them. */
function siblingsOf(pages: TreePage[], parent: string | null): TreePage[] {
	return pages.filter((one) => (one.parentId ?? null) === parent);
}

/** The id of the sibling just before `id` in `list`, or null when it stands first (or is absent). */
function idBefore(list: TreePage[], id: string): string | null {
	const index = list.findIndex((one) => one.id === id);
	return index > 0 ? list[index - 1].id : null;
}

/** Where the dragged page lands for that target, by the rules above; `null` when it may not drop there, when
 * either id is not in `pages`, or when the drop leaves it where it stands. `expanded` is the set of unfolded ids. */
export function dropPlace(
	pages: TreePage[],
	expanded: ReadonlySet<string>,
	draggedId: string,
	target: DropTarget
): DropPlace | null {
	const byId = new Map<string, TreePage>();
	for (const page of pages) byId.set(page.id, page);
	const dragged = byId.get(draggedId);
	const onto = byId.get(target.id);
	if (dragged === undefined || onto === undefined) return null;
	if (!canDropOn(pages, draggedId, target.id)) return null;

	// offidia ds:122: the line under an open row sits above its first child — dropping on that line makes
	// the page the target's first child, not its neighbour, unless the target's only other child is gone.
	const asFirstChild =
		target.zone === 'after' &&
		expanded.has(onto.id) &&
		siblingsOf(pages, onto.id).some((one) => one.id !== draggedId);

	let parentId: string | null;
	let afterId: string | null;
	if (asFirstChild) {
		// The line under an open row sits above its first child: the page becomes that first child.
		parentId = onto.id;
		afterId = null;
	} else if (target.zone === 'in') {
		parentId = onto.id;
		// After the target's last child, the dragged page left out of that count; none is first.
		const kids = siblingsOf(pages, onto.id).filter((one) => one.id !== draggedId);
		afterId = kids.length === 0 ? null : kids[kids.length - 1].id;
	} else if (target.zone === 'after') {
		parentId = onto.parentId ?? null;
		afterId = onto.id;
	} else {
		// `before`: beside the target, behind the sibling that stands before it without the dragged page.
		parentId = onto.parentId ?? null;
		const row = siblingsOf(pages, parentId).filter((one) => one.id !== draggedId);
		afterId = idBefore(row, onto.id);
	}

	// A drop that leaves the page where it stands — the same parent, behind the same sibling — sends nothing.
	const currentParent = dragged.parentId ?? null;
	const currentAfter = idBefore(siblingsOf(pages, currentParent), draggedId);
	if (parentId === currentParent && afterId === currentAfter) return null;
	return { parentId, afterId };
}

/** The drop line for a `before`/`after` target row: offidia drag-sidebar.js:60–61. */
export function dropLine(
	rect: { top: number; bottom: number; left: number; width: number },
	depth: number,
	zone: 'before' | 'after'
): DropLine {
	const inset = depth * 14 + 24;
	return {
		top: zone === 'before' ? rect.top - 2 : rect.bottom - 2,
		left: rect.left + inset,
		width: Math.max(30, rect.width - inset)
	};
}
