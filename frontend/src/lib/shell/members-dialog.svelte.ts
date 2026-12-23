// The workspace menu's read-only members dialog.
import { closeMenu } from '#lib/ui/menu-state.svelte';

class MembersDialogState {
	open = $state(false);
}

export const membersDialog = new MembersDialogState();

export function openMembers(): void {
	closeMenu();
	membersDialog.open = true;
}

export function closeMembers(): void {
	membersDialog.open = false;
}
