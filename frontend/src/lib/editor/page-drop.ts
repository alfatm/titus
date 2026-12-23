// The seam between the sidebar's page drag and the open page's body (offidia's `treeBodyDragUpdate`,
// drag-sidebar.js:70-82): the editor registers what it offers, the tree asks it while a page is dragged
// over the body. One editable page at a time; the tree never touches the editor's model itself.

/** What the open, editable page offers a page dragged from the tree. */
export interface BodyDrop {
	pageId: string;
	over(x: number, y: number, id: string): boolean;
	drop(id: string): boolean;
	clear(): void;
}

let registered: BodyDrop | null = null;

/** Register one body; an older unregister cannot remove its replacement. */
export function registerBodyDrop(drop: BodyDrop): () => void {
	registered?.clear();
	registered = drop;
	return () => {
		drop.clear();
		if (registered === drop) registered = null;
	};
}

export function bodyDrop(): BodyDrop | null {
	return registered;
}
