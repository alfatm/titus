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
