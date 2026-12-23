/**
 * The hand-off that lets the Favorites and Recent rows open the page menu without owning a tree:
 * `PageTree` registers the opener that can name a page (and stands the menu with its own `menuFor`
 * bookkeeping), and the sections call `openRowMenu` from a row's `contextmenu`. A right-click where
 * no tree answers — none mounted, or a page it does not hold — answers false, and the browser's own
 * menu stays as it was. Module state: one tree stands in the sidebar at a time.
 */
import type { MenuAnchor } from '#lib/ui/menu';

/** The tree's opener, or null while no tree is mounted. */
let opener: ((anchor: MenuAnchor, pageId: string) => boolean) | null = null;

/**
 * Stand `open` in as the row menu's opener, until the returned function is called — and then only
 * while it is still the standing one, so an unmount that races a remount cannot take the new tree's
 * registration with it.
 */
export function registerRowMenu(open: (anchor: MenuAnchor, pageId: string) => boolean): () => void {
	opener = open;
	return () => {
		if (opener === open) opener = null;
	};
}

/** Open the page menu for `pageId` at `anchor`; false when nothing is registered or the page is unknown. */
export function openRowMenu(anchor: MenuAnchor, pageId: string): boolean {
	return opener === null ? false : opener(anchor, pageId);
}
