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

/** The target of the outside press that just closed the menu (offidia's `popPress`, ui-menu.js:16). */
let pressedTarget: Node | null = null;

/**
 * Open a menu at `anchor`, replacing any open one. Pressing the opener of the open menu again only
 * closes it: when `anchor` is the element the open menu stands under, or the element (or holds the
 * element) the press that just closed the menu landed on, nothing opens.
 */
export function openMenu(anchor: MenuAnchor, entries: MenuEntry[]): void {
	const pressed = pressedTarget;
	pressedTarget = null;
	if (pressed !== null && repressesOpener(anchor, pressed)) return;
	menuState.entries = entries;
	menuState.anchor = anchor;
	menuState.generation += 1;
}

/** Did this press land on the very opener of the menu it closed (offidia's `popRepress`)? */
function repressesOpener(anchor: MenuAnchor, pressed: Node): boolean {
	if (anchor === menuState.anchor) return true;
	if (!(anchor instanceof Element) || !(pressed instanceof Node) || anchor === pressed) return false;
	return anchor.contains(pressed) || pressed.contains(anchor);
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

/** Host only: the target of the outside press that just closed the menu. */
export function notePress(target: EventTarget | null): void {
	if (target instanceof Node) pressedTarget = target;
	else pressedTarget = null;
}

/** Host only: a new press began (window `pointerdown`, capture); forget the last one. */
export function clearPress(): void {
	pressedTarget = null;
}
