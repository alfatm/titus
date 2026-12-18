/**
 * Whether the search dialog is open: one module store, one dialog for the whole app — offidia's
 * `openSearch` guards against a second `modal-back` the same way (search.js:34). The shell's single
 * `SearchDialog` renders it; the sidebar's Search item and the shell's Ctrl+P both open it.
 */
import { closeMenu } from '#lib/ui/menu-state.svelte';

class SearchDialogState {
	open = $state(false);
}

export const searchDialog: SearchDialogState = new SearchDialogState();

/** Open the dialog; an open menu closes first (offidia's openSearch). A second open while it stands does nothing. */
export function openSearch(): void {
	if (searchDialog.open) return;
	closeMenu();
	searchDialog.open = true;
}

export function closeSearch(): void {
	searchDialog.open = false;
}
