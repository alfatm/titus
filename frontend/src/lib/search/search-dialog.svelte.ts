/**
 * Whether the search dialog is open: one module store, one dialog for the whole app — offidia's
 * `openSearch` guards against a second `modal-back` the same way (search.js:34). The shell's single
 * `SearchDialog` renders it; the sidebar's Search item, the shell's Ctrl+P and a press on a page's tag open it.
 */
import { closeMenu } from '#lib/ui/menu-state.svelte';

class SearchDialogState {
	open = $state(false);
	/** What the field holds when the dialog opens: '' but for a tag's press, which opens it on `#tag `. */
	init = '';
}

export const searchDialog: SearchDialogState = new SearchDialogState();

/** Open the dialog on `init` (offidia's `openSearch(init)`); an open menu closes first. A second open while it stands
 * does nothing. */
export function openSearch(init = ''): void {
	if (searchDialog.open) return;
	closeMenu();
	searchDialog.init = init;
	searchDialog.open = true;
}

export function closeSearch(): void {
	searchDialog.open = false;
}
