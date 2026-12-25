// Which bookmark's *Edit bookmark* dialog is open, if any: the block menu asks for it, and the bookmark block of that
// id draws it, so the dialog writes through the block's own model and undo.

import type { Restore } from '../model/undo';

class BookmarkEditing {
	/** The bookmark whose dialog is open; null when none is. */
	id = $state<string | null>(null);
	/** Where the step the dialog writes puts the caret back. */
	before: Restore = null;
}

export const bookmarkEditing = new BookmarkEditing();

/** Open *Edit bookmark* over block `id`; its save restores `before` on undo. */
export function editBookmark(id: string, before: Restore): void {
	bookmarkEditing.before = before;
	bookmarkEditing.id = id;
}

/** Close the dialog, whichever is open. */
export function closeBookmarkEdit(): void {
	bookmarkEditing.id = null;
	bookmarkEditing.before = null;
}
