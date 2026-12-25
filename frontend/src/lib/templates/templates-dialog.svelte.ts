/**
 * Whether the Templates dialog is open, and for what (offidia's `openTemplates({ mode })`): one module store, one
 * dialog for the whole app, the trash dialog's shape (`trash-dialog.svelte.ts`). The shell's single
 * `TemplatesDialog` renders it.
 */
import { closeMenu } from '#lib/ui/menu-state.svelte';

/** The page a template is written into, as its live view holds it at the moment of asking. */
export interface PageNow {
	blank: boolean;
	locked: boolean;
	hasIcon: boolean;
}

/**
 * What a pick in the dialog does: `new` makes a page from the template, at the top level or under `under` when its
 * tick is on — the page open, unticked, when the opener names none; `apply` writes the template into the blank page
 * `pageId`, as `now` tells of it at the pick.
 */
export type TemplatesMode =
	| { kind: 'new'; under?: { id: string; title: string } }
	| { kind: 'apply'; pageId: string; now: () => PageNow };

class TemplatesDialogState {
	open = $state(false);
	mode = $state.raw<TemplatesMode>({ kind: 'new' });
}

export const templatesDialog: TemplatesDialogState = new TemplatesDialogState();

/** Open the dialog for `mode`; an open menu closes first, as `openTrash` does. */
export function openTemplates(mode: TemplatesMode = { kind: 'new' }): void {
	closeMenu();
	templatesDialog.mode = mode;
	templatesDialog.open = true;
}

export function closeTemplates(): void {
	templatesDialog.open = false;
}
