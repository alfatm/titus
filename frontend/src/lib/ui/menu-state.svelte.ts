/**
 * The state of the app's one menu (offidia's module-global `menu`, ui-menu.js:4): a module store says
 * what is shown and where, and the shell's single `MenuHost` renders it. `openMenu` is what the rest of
 * the app calls; it never touches the SDK, so it works without a host mounted (the jsdom tests rely on
 * that). The host-only functions report the SDK's side back: the open state, the target of the outside
 * press that closed the menu, and the start of each new press. A keyboard menu leaves focus where it
 * was and takes its keys from `menuKeydown`.
 */
import { isRow } from './menu';
import type { MenuAnchor, MenuEntry, MenuItemData, MenuOptions } from './menu';

class MenuState {
	/** The entries of the menu shown last. */
	entries: MenuEntry[] = $state.raw([]);
	/** Where the menu shown last opened; kept after it closes. */
	anchor: MenuAnchor | null = $state.raw(null);
	/** Bumped by every open; the host opens (or moves) the menu on each bump. 0: never opened. */
	generation = $state(0);
	/** Bumped by every `closeMenu`; the host closes the menu on each bump. */
	closes = $state(0);
	/** The `generation` the last `closeMenu` closed; an open after it supersedes that close. */
	closedAt = 0;
	/** Whether the menu is open, as the host last reported. */
	open = $state(false);
	/** Whether the menu shown last is a keyboard menu (offidia's `keyboard`). */
	keyboard = $state(false);
	/** The class the menu shown last wears beside `menu` (offidia's `cls`); '' for none. */
	cls = $state('');
	/** The highlighted row of a keyboard menu: an index over its rows, sections not counted. */
	active = $state(0);
	/** Bumped by every `fillMenu`; the host shows a refill at once, without the opening stagger. */
	fills = $state(0);
}

export const menuState: MenuState = new MenuState();

/** The outside press that just closed the menu: its event and innermost target (offidia's `popPress`). */
let lastPress: { event: Event; target: Node } | null = null;

/** What the open menu runs when it closes (offidia's `onClose`); run once, then forgotten. */
let onClose: (() => void) | null = null;
/** Whether an open keyboard menu answers `menuKeydown`. */
let keysLive = false;
/** The row just picked opens a submenu: the close it brings is not the end of the menu. */
let continues = false;

/** The rows of `entries`, sections and notes left out: what `active` indexes. */
function rowsOf(entries: MenuEntry[]): MenuItemData[] {
	return entries.filter(isRow);
}

/** The open menu is gone: its keys stop and its `onClose` runs, once. */
function closed(): void {
	continues = false;
	keysLive = false;
	const run = onClose;
	onClose = null;
	run?.();
}

/**
 * Open a menu at `anchor`, replacing any open one — and swallow the open only when the press that
 * just closed the menu landed inside that very menu's own anchor (offidia's `popRepress`). `options`
 * makes it a keyboard menu, gives it a class and an `onClose`.
 */
export function openMenu(anchor: MenuAnchor, entries: MenuEntry[], options: MenuOptions = {}): void {
	const pressed = lastPress;
	lastPress = null;
	const repressed =
		pressed !== null &&
		anchor instanceof Element &&
		anchor === menuState.anchor &&
		anchor.contains(pressed.target);
	if (repressed) return;
	closed(); // the menu this one replaces is gone
	menuState.entries = entries;
	menuState.anchor = anchor;
	menuState.keyboard = options.keyboard === true;
	menuState.cls = options.cls ?? '';
	menuState.active = 0;
	onClose = options.onClose ?? null;
	keysLive = options.keyboard === true;
	menuState.generation += 1;
}

export function closeMenu(): void {
	closed();
	menuState.closedAt = menuState.generation;
	menuState.closes += 1;
}

/** Refill the open menu in place (offidia's `fillMenu`, ui-menu.js:85-113): new entries, the first row
 * active, no opening stagger. */
export function fillMenu(entries: MenuEntry[]): void {
	menuState.entries = entries;
	menuState.active = 0;
	menuState.fills += 1;
}

/**
 * The keys of an open keyboard menu, for an editor to call first on its keydown (offidia's `menuKeydown`,
 * ui-menu.js:135-149). True when the key was the menu's (it is then `preventDefault`ed); false leaves it to
 * the editor — always so while no keyboard menu is open, and for Enter or Tab on a menu with no rows, which
 * closes it first. A caller skips the keys of an input method's composition (`event.isComposing`) before
 * it calls this: those keys belong to the composition, not to the menu.
 */
export function menuKeydown(event: KeyboardEvent): boolean {
	if (!keysLive) return false;
	const count = rowsOf(menuState.entries).length;
	switch (event.key) {
		case 'ArrowDown':
			event.preventDefault();
			if (count > 0) menuState.active = (menuState.active + 1) % count;
			return true;
		case 'ArrowUp':
			event.preventDefault();
			if (count > 0) menuState.active = (menuState.active - 1 + count) % count;
			return true;
		case 'Enter':
		case 'Tab':
			if (count === 0) {
				closeMenu();
				return false;
			}
			event.preventDefault();
			pickRow(menuState.active);
			return true;
		case 'Escape':
			event.preventDefault();
			closeMenu();
			return true;
		default:
			return false;
	}
}

/** Host and `menuKeydown`: choose row `index` of the open keyboard menu (offidia's `pickMenu`). A disabled
 * row does nothing; else the menu closes, then the row's action runs. */
export function pickRow(index: number): void {
	const item = rowsOf(menuState.entries)[index];
	if (item === undefined || item.disabled === true) return;
	closeMenu();
	queueMicrotask(() => item.action?.());
}

/** Host only: the pointer moved over row `index` of a keyboard menu. */
export function setActive(index: number): void {
	menuState.active = index;
}

/** Host only: the row picked opens a submenu, before its menu closes. A submenu is the same menu going on, so `onClose`
 * waits for its end: what the opener holds while its menu stands (the gutter on its row, which is the anchor) must
 * outlive the moment between the two, or the submenu loses its anchor and goes. */
export function continueInSubmenu(): void {
	continues = true;
}

/** Host only: show `entries` as a fresh menu at the current anchor (a submenu); nothing when the menu was closed for
 * good since its row was picked. */
export function showEntries(entries: MenuEntry[]): void {
	if (!continues) return;
	continues = false;
	menuState.entries = entries;
	menuState.generation += 1;
}

/** Host only: the SDK's open state, reported from `onOpenChange`. */
export function menuOpenChanged(open: boolean): void {
	menuState.open = open;
	if (!open && !continues) closed();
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
