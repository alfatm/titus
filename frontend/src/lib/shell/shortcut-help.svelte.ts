// Whether the shortcut help (Ctrl+Shift+/, or the workspace menu's row) stands open. Opening it closes any menu
// first, so the dialog never sits under the workspace menu that opened it.

import { closeMenu } from '#lib/ui/menu-state.svelte';

class ShortcutHelpState {
	open = $state(false);
}

export const shortcutHelp: ShortcutHelpState = new ShortcutHelpState();

export function openShortcutHelp(): void {
	closeMenu();
	shortcutHelp.open = true;
}

export function closeShortcutHelp(): void {
	shortcutHelp.open = false;
}
