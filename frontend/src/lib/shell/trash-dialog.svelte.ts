/**
 * Whether the Trash dialog is open: one module store, one dialog for the whole app, the search
 * dialog's shape (`search-dialog.svelte.ts`). The shell's single `TrashDialog` renders it; the
 * sidebar's foot button opens it.
 */
import { closeMenu } from '#lib/ui/menu-state.svelte';

class TrashDialogState {
	open = $state(false);
}

export const trashDialog: TrashDialogState = new TrashDialogState();

/** Open the dialog; an open menu closes first (offidia's `openSearch` does the same). A second open while it stands does nothing. */
export function openTrash(): void {
	if (trashDialog.open) return;
	closeMenu();
	trashDialog.open = true;
}

export function closeTrash(): void {
	trashDialog.open = false;
}
