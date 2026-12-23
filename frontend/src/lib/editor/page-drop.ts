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
