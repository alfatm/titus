/**
 * The menu's data model, ported from offidia's `js/ui-menu.js`: the entries a menu is filled with, the
 * sections that cut them into blocks, and the anchor it opens at. Plain TypeScript — the state that drives
 * the one open menu lives in `menu-state.svelte.ts`, and `MenuHost.svelte` renders it.
 */
import type { LucideIcon } from '@lucide/svelte';

/** One row of a menu (offidia ui-menu.js:90-110). */
export interface MenuItemData {
	label: string;
	/** A Lucide icon, or a short text mark (an emoji, a glyph). */
	icon?: LucideIcon | string;
	/** The inline style of a text icon, such as a colour swatch's `A`. */
	iconStyle?: string;
	/** The second, smaller line: a description or a shortcut such as `Ctrl+Shift+↑`. */
	hint?: string;
	danger?: boolean;
	disabled?: boolean;
	/** Shows the ✓ at the right. */
	checked?: boolean;
	/** Drawn as a tile: `Ag` in `style` over the label, beside the tile rows next to it (a page's fonts, D-039). For
	 * keys and screen readers it is an ordinary row. */
	tile?: { style?: string };
	/** Choosing the row shows these entries as a fresh menu at the same anchor, instead of running `action`. */
	submenu?: MenuEntry[];
	action?: () => void;
}
/** A heading over the rows that follow it. */
export interface MenuSectionData {
	section: string;
}
/** A plain faint line of text, such as how long the page is: nothing to pick, no key stops at it, a screen reader
 * reads it with the menu. */
export interface MenuNoteData {
	note: string;
}
export type MenuEntry = MenuItemData | MenuSectionData | MenuNoteData;

/** How a menu opens: offidia's `openMenu` options (ui-menu.js:76), the ones Titus uses. */
export interface MenuOptions {
	/** A keyboard menu leaves focus where it is (an editor's caret) and takes its keys from `menuKeydown`;
	 * its rows run `action` only (a `submenu` is not shown in this mode). */
	keyboard?: boolean;
	/** A class beside `menu` for this menu's own look, such as `menu-slash`. */
	cls?: string;
	/** Runs once when this menu closes, however it closes, and before a picked row's action. */
	onClose?: () => void;
}

/** Where a menu opens: under an element, under a rectangle (a caret), or at a point (a right-click). */
export type MenuAnchor = HTMLElement | DOMRectReadOnly | { x: number; y: number };
/** The anchor as `@ui-sdk` reads it. */
export type SdkAnchor = HTMLElement | { getBoundingClientRect: () => DOMRectReadOnly } | { x: number; y: number };

export interface MenuRow {
	item: MenuItemData;
	/** The entry's index in the list it came from: the row's place in the opening stagger. */
	order: number;
	/** The row's place among the menu's rows, sections not counted: what `menuState.active` names. */
	index: number;
}
export interface MenuBlock {
	/** The section heading, or null for the rows before the first section. */
	heading: string | null;
	/** The heading entry's index (its place in the stagger); -1 when `heading` is null. */
	order: number;
	rows: MenuRow[];
	/** The notes under the rows, in order; drawn still, outside the opening stagger. */
	notes: string[];
}

export function isSection(entry: MenuEntry): entry is MenuSectionData {
	return 'section' in entry;
}

export function isNote(entry: MenuEntry): entry is MenuNoteData {
	return 'note' in entry;
}

/** Whether `entry` is a row to pick: neither a heading nor a note. */
export function isRow(entry: MenuEntry): entry is MenuItemData {
	return !isSection(entry) && !isNote(entry);
}

/**
 * The entries cut at each section: the rows before the first section form a block with no heading (left
 * out when there are none); a section with no rows after it still stands, as offidia draws it. Notes stand
 * under their block's rows; a row after a note begins a new block with no heading, so the order holds. `order`
 * counts over every entry — notes too — for it is the entry's index that places it in the opening stagger.
 * `index` counts over the rows alone, across all blocks (0, 1, 2, … in entry order), sections and notes not
 * counted: it is what a keyboard menu's `active` names.
 */
export function menuBlocks(entries: MenuEntry[]): MenuBlock[] {
	const blocks: MenuBlock[] = [];
	let current: MenuBlock | null = null;
	let rowIndex = 0;
	const headless = (): MenuBlock => {
		const block: MenuBlock = { heading: null, order: -1, rows: [], notes: [] };
		blocks.push(block);
		return block;
	};
	entries.forEach((entry, index) => {
		if (isSection(entry)) {
			current = { heading: entry.section, order: index, rows: [], notes: [] };
			blocks.push(current);
			return;
		}
		if (isNote(entry)) {
			current ??= headless();
			current.notes.push(entry.note);
			return;
		}
		if (current === null || current.notes.length > 0) current = headless();
		current.rows.push({ item: entry, order: index, index: rowIndex });
		rowIndex += 1;
	});
	return blocks;
}

/** A block's rows with each run of consecutive tile rows gathered into one array, drawn side by side; every other row
 * stands alone, in order. */
export function tileRuns(rows: readonly MenuRow[]): Array<MenuRow | MenuRow[]> {
	const out: Array<MenuRow | MenuRow[]> = [];
	for (const row of rows) {
		const last = out[out.length - 1];
		if (row.item.tile === undefined) out.push(row);
		else if (Array.isArray(last)) last.push(row);
		else out.push([row]);
	}
	return out;
}

/**
 * A rectangle is wrapped in `getBoundingClientRect` (a `DOMRect` has `x` and `y` and would read as a point
 * at its corner); an element and a point pass through.
 */
export function sdkAnchor(anchor: MenuAnchor): SdkAnchor {
	// Discriminated by shape, not `instanceof`: the server test project has no DOM.
	if ('getBoundingClientRect' in anchor) return anchor as HTMLElement;
	if ('width' in anchor) {
		const rect = anchor as DOMRectReadOnly;
		return { getBoundingClientRect: () => rect };
	}
	const point = anchor as { x: number; y: number };
	return { x: point.x, y: point.y };
}

/**
 * offidia's `shortcutLabel` (shortcuts.js:4-10): on Apple platforms every `Ctrl+`, `Alt+`, `Shift+`
 * becomes ⌘, ⌥, ⇧.
 */
export function shortcutLabel(text: string, apple: boolean): string {
	if (!apple) return text;
	return text.replace(/Ctrl\+/g, '⌘').replace(/Alt\+/g, '⌥').replace(/Shift\+/g, '⇧');
}

/** Whether this browser runs on a Mac, an iPhone or an iPad. */
export function isApplePlatform(): boolean {
	const withUserData = navigator as Navigator & { userAgentData?: { platform?: string } };
	const platform = withUserData.userAgentData?.platform || withUserData.platform || '';
	return /Mac|iPhone|iPad/i.test(platform);
}
