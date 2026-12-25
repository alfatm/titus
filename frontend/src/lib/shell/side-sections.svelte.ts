/**
 * The sidebar's sections as this browser arranges them, offidia's `sidebar-sections.js`: their order,
 * which ones stand hidden, how many rows each shows, and how the Pages rows are sorted. Each person's
 * own sidebar — nothing reaches the server, as the folds do not.
 *
 * Kept as one JSON value under `titus:side-secs`, holding only what differs from the defaults
 * (`{ order, hide, show, sort }`, offidia's shape); all defaults remove the key. A value that does not
 * parse, or a part that is not what it should be, reads as the defaults for that part. A storage that
 * refuses the read starts from the defaults, and one that refuses the write keeps the settings for this
 * tab alone.
 *
 * The section menu (`openSectionMenu`, offidia's `openSideSecMenu`) lives here too, for the three heads
 * that open it.
 */
import { ArrowDown, ArrowUpDown, ArrowUp, EyeOff, LayoutTemplate, List } from '@lucide/svelte';
import * as m from '#lib/paraglide/messages.js';
import { openTemplates } from '#lib/templates/templates-dialog.svelte';
import type { MenuAnchor, MenuEntry } from '#lib/ui/menu';
import { menuState, openMenu } from '#lib/ui/menu-state.svelte';
import { toast } from '#lib/ui/toast.svelte';

export type SectionKey = 'favorites' | 'recent' | 'pages';
export type PagesSort = 'manual' | 'edited';

/** The sections in their default order. */
const SECTION_KEYS: readonly SectionKey[] = ['favorites', 'recent', 'pages'];
/** The rows a section may show; 0 = all rows (offidia's `SIDE_SHOW_CHOICES`). */
export const SHOW_CHOICES: readonly number[] = [5, 10, 15, 20, 0];
/** offidia's `SIDE_SHOW_DEFAULT`. */
export const SHOW_DEFAULT: Readonly<Record<SectionKey, number>> = { favorites: 0, recent: 5, pages: 0 };
/** The Recent pages the sidebar and the Library read: the server's most, so "N more" counts what it can and both
 * share one answer. */
export const RECENT_READ = 50;

const STORAGE_KEY = 'titus:side-secs';

interface Settings {
	order: SectionKey[];
	hide: Record<SectionKey, boolean>;
	show: Record<SectionKey, number>;
	pagesSort: PagesSort;
}

function isKey(value: unknown): value is SectionKey {
	return typeof value === 'string' && (SECTION_KEYS as readonly string[]).includes(value);
}

/** An object that is not an array, or an empty one in its place (offidia's `sideObj`). */
function plainObject(value: unknown): Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** Every key once: the stored ones first, in their order, then those missing in the default order. */
function fullOrder(stored: unknown): SectionKey[] {
	const order: SectionKey[] = [];
	if (Array.isArray(stored)) for (const one of stored) if (isKey(one) && !order.includes(one)) order.push(one);
	for (const key of SECTION_KEYS) if (!order.includes(key)) order.push(key);
	return order;
}

/** The settings a stored text stands for; anything that is not what it should be is its default. */
function parse(text: string | null): Settings {
	let value: unknown = null;
	if (text !== null) {
		try {
			value = JSON.parse(text);
		} catch {
			value = null;
		}
	}
	const stored = plainObject(value);
	const hide = plainObject(stored.hide);
	const show = plainObject(stored.show);
	const sort = plainObject(stored.sort);
	const settings: Settings = {
		order: fullOrder(stored.order),
		hide: { favorites: false, recent: false, pages: false },
		show: { ...SHOW_DEFAULT },
		pagesSort: sort.pages === 'edited' ? 'edited' : 'manual'
	};
	for (const key of SECTION_KEYS) {
		settings.hide[key] = hide[key] === true;
		const n = show[key];
		if (typeof n === 'number' && SHOW_CHOICES.includes(n)) settings.show[key] = n;
	}
	return settings;
}

/** What differs from the defaults, offidia's `setSideSecs`; null when nothing does. */
function serialize(settings: Settings): string | null {
	const out: Record<string, unknown> = {};
	if (settings.order.join() !== SECTION_KEYS.join()) out.order = settings.order;
	const hide = Object.fromEntries(SECTION_KEYS.filter((key) => settings.hide[key]).map((key) => [key, true]));
	if (Object.keys(hide).length > 0) out.hide = hide;
	const show = Object.fromEntries(
		SECTION_KEYS.filter((key) => settings.show[key] !== SHOW_DEFAULT[key]).map((key) => [key, settings.show[key]])
	);
	if (Object.keys(show).length > 0) out.show = show;
	if (settings.pagesSort !== 'manual') out.sort = { pages: settings.pagesSort };
	return Object.keys(out).length > 0 ? JSON.stringify(out) : null;
}

function readStored(): Settings {
	try {
		return parse(localStorage.getItem(STORAGE_KEY));
	} catch {
		return parse(null);
	}
}

class SideSections {
	#settings: Settings = $state(readStored());

	/** Every key once, the stored order first, missing keys appended. */
	get order(): readonly SectionKey[] {
		return this.#settings.order;
	}

	hidden(key: SectionKey): boolean {
		return this.#settings.hide[key];
	}

	/** The rows the section shows; 0 = all. */
	show(key: SectionKey): number {
		return this.#settings.show[key];
	}

	get pagesSort(): PagesSort {
		return this.#settings.pagesSort;
	}

	setHidden(key: SectionKey, hidden: boolean): void {
		this.#settings.hide[key] = hidden;
		this.#store();
	}

	/** A count off `SHOW_CHOICES` changes nothing. */
	setShow(key: SectionKey, n: number): void {
		if (!SHOW_CHOICES.includes(n)) return;
		this.#settings.show[key] = n;
		this.#store();
	}

	setPagesSort(sort: PagesSort): void {
		this.#settings.pagesSort = sort;
		this.#store();
	}

	/** Moves `key` one place among the sections shown (`shownKeys`), as offidia's `moveSideSec`: it
	 * trades places with its shown neighbour, and a hidden section between them keeps its seat. */
	move(key: SectionKey, by: -1 | 1, shownKeys: readonly SectionKey[]): void {
		const at = shownKeys.indexOf(key);
		if (at < 0) return;
		const other = shownKeys[at + by];
		if (other === undefined) return;
		const order = [...this.#settings.order];
		order.splice(order.indexOf(key), 1);
		order.splice(order.indexOf(other) + (by > 0 ? 1 : 0), 0, key);
		this.#settings.order = order;
		this.#store();
	}

	/** Writes what differs from the defaults; a storage that refuses leaves the settings to this tab. */
	#store(): void {
		const text = serialize(this.#settings);
		try {
			if (text === null) localStorage.removeItem(STORAGE_KEY);
			else localStorage.setItem(STORAGE_KEY, text);
		} catch {
			/* Nothing to say: the settings stand for this tab. */
		}
	}
}

export const sideSections: SideSections = new SideSections();

/** The section's name as its head shows it. */
export function sectionName(key: SectionKey): string {
	return key === 'favorites' ? m.side_section_favorites() : key === 'recent' ? m.side_section_recent() : m.tree_section_pages();
}

function showLabel(n: number): string {
	return n === 0 ? m.side_show_all() : String(n);
}

/** Hides the section and says so, with *Undo* (offidia's `hideSideSec`). */
function hideSection(key: SectionKey): void {
	sideSections.setHidden(key, true);
	toast(m.side_hidden_toast({ name: sectionName(key) }), {
		action: { label: m.toast_undo(), run: () => sideSections.setHidden(key, false) }
	});
}

/**
 * The section's `⋯` menu, offidia's `openSideSecMenu` in its order: *New page from template…* and *Sort* (Pages only),
 * *Show*, *Move up* and *Move down* among `shownKeys` — disabled at their ends — and *Hide from sidebar*.
 */
export function sectionMenu(key: SectionKey, shownKeys: readonly SectionKey[]): MenuEntry[] {
	const at = shownKeys.indexOf(key);
	const entries: MenuEntry[] = [];
	if (key === 'pages') {
		// the head's `+` from a template: the Templates dialog, the page made at the top level unless its tick says
		entries.push({ label: m.tpl_new_page(), icon: LayoutTemplate, action: () => openTemplates() });
		const sorts: [PagesSort, string][] = [
			['manual', m.side_sort_manual()],
			['edited', m.side_sort_edited()]
		];
		entries.push({
			label: m.side_sort(),
			icon: ArrowUpDown,
			hint: sideSections.pagesSort === 'edited' ? m.side_sort_edited() : m.side_sort_manual(),
			submenu: sorts.map(([sort, label]) => ({
				label,
				checked: sideSections.pagesSort === sort,
				action: () => sideSections.setPagesSort(sort)
			}))
		});
	}
	entries.push(
		{
			label: m.side_show(),
			icon: List,
			hint: showLabel(sideSections.show(key)),
			submenu: SHOW_CHOICES.map((n) => ({
				label: showLabel(n),
				checked: sideSections.show(key) === n,
				action: () => sideSections.setShow(key, n)
			}))
		},
		{
			label: m.tree_move_up(),
			icon: ArrowUp,
			disabled: at <= 0,
			action: () => sideSections.move(key, -1, shownKeys)
		},
		{
			label: m.tree_move_down(),
			icon: ArrowDown,
			disabled: at < 0 || at >= shownKeys.length - 1,
			action: () => sideSections.move(key, 1, shownKeys)
		},
		{ label: m.side_hide(), icon: EyeOff, action: () => hideSection(key) }
	);
	return entries;
}

/** Opens the section's menu under its `⋯`. */
export function openSectionMenu(anchor: MenuAnchor, key: SectionKey, shownKeys: readonly SectionKey[]): void {
	openMenu(anchor, sectionMenu(key, shownKeys));
}

/** Whether the menu standing open is the one `button` opened: that `⋯` says `aria-expanded="true"` and
 * stays shown, as a page row's does. */
export function sectionMenuOpenAt(button: Element | null): boolean {
	return button !== null && menuState.open && menuState.anchor === button;
}
