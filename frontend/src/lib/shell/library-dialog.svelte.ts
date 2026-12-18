/**
 * Whether the Library dialog is open, and which tab it last showed (offidia's `LIB.last`, `pages`
 * at first): one module store, one dialog for the whole app, the trash dialog's shape
 * (`trash-dialog.svelte.ts`). The shell's single `LibraryDialog` renders it; the sidebar's
 * *Library* button under *Search* opens it.
 */
import { closeMenu } from '#lib/ui/menu-state.svelte';

/** The one tab the dialog shows: a whole sidebar section — Favorites, Recent or Pages. */
export type LibraryTab = 'favorites' | 'recent' | 'pages';

class LibraryDialogState {
	open = $state(false);
	tab = $state<LibraryTab>('pages');
}

export const libraryDialog: LibraryDialogState = new LibraryDialogState();

/** Open on `tab`, or on the tab the last open showed; an open menu closes first, as `openTrash`
 * does. The dialog keeps the tab it showed for the next open. */
export function openLibrary(tab?: LibraryTab): void {
	if (tab !== undefined) libraryDialog.tab = tab;
	closeMenu();
	libraryDialog.open = true;
}

export function closeLibrary(): void {
	libraryDialog.open = false;
}