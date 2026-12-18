/**
 * The state of the app's one menu (offidia's module-global `menu`, ui-menu.js:4): a module store says
 * what is shown and where, and the shell's single `MenuHost` renders it. `openMenu` is what the rest of
 * the app calls; it never touches the SDK, so it works without a host mounted (the jsdom tests rely on
 * that). The host-only functions report the SDK's side back: the open state, the target of the outside
 * press that closed the menu, and the start of each new press.
 */
import type { MenuAnchor, MenuEntry } from './menu';

class MenuState {
	/** The entries of the menu shown last. */
	entries: MenuEntry[] = $state.raw([]);
	/** Where the menu shown last opened; kept after it closes. */
	anchor: MenuAnchor | null = $state.raw(null);
	/** Bumped by every open; the host opens (or moves) the menu on each bump. 0: never opened. */
	generation = $state(0);
	/** Bumped by every `closeMenu`; the host closes the menu on each bump. */
	closes = $state(0);
	/** Whether the menu is open, as the host last reported. */
	open = $state(false);
}

export const menuState: MenuState = new MenuState();

/** The outside press that just closed the menu: its event and innermost target (offidia's `popPress`). */
let lastPress: { event: Event; target: Node } | null = null;

/**
 * Open a menu at `anchor`, replacing any open one — and swallow the open only when the press that
 * just closed the menu landed inside that very menu's own anchor (offidia's `popRepress`).
 */
export function openMenu(anchor: MenuAnchor, entries: MenuEntry[]): void {
	const pressed = lastPress;
	lastPress = null;
	const repressed =
		pressed !== null &&
		anchor instanceof Element &&
		anchor === menuState.anchor &&
		anchor.contains(pressed.target);
	if (repressed) return;
	menuState.entries = entries;
	menuState.anchor = anchor;
	menuState.generation += 1;
}

export function closeMenu(): void {
	menuState.closes += 1;
}

/** Host only: show `entries` as a fresh menu at the current anchor (a submenu). */
export function showEntries(entries: MenuEntry[]): void {
	menuState.entries = entries;
	menuState.generation += 1;
}

/** Host only: the SDK's open state, reported from `onOpenChange`. */
export function menuOpenChanged(open: boolean): void {
	menuState.open = open;
}

/** Host only: the outside press that just closed the menu. */
export function notePress(event: Event | undefined): void {
	const target = event?.target;
	lastPress = event !== undefined && target instanceof Node ? { event, target } : null;
}

/** Host only: a press began or a click ended; forget the press unless it is this very event's. */
export function forgetPress(event?: Event): void {
	if (lastPress !== null && event !== undefined && lastPress.event === event) return;
	lastPress = null;
}
