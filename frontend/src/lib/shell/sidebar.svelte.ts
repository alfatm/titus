/**
 * Whether the sidebar of this page stands open, kept in this browser so the next visit opens the way the last one
 * closed. offidia keeps the same switch as `offidia:side-hidden` on `<body>`; the flag here is the positive one, the
 * one the shell and its shortcut read.
 *
 * offidia's other sidebar memories — the dragged width, the peek on hover, the auto-close of a narrow window — are
 * not here: the drag handle, the peek and the drawer belong to the lanes that fill the sidebar.
 *
 * A `localStorage` that throws is an empty one that will not write: the sidebar still opens and closes, for this page.
 */

const STORAGE_KEY = 'titus:sidebar';

/** What this browser was last told; a missing or unreadable value leaves the sidebar open, as offidia's does. */
function readStoredOpen(): boolean {
	try {
		const stored = localStorage.getItem(STORAGE_KEY);
		return stored === null ? true : stored === 'true';
	} catch {
		return true;
	}
}

function storeOpen(open: boolean): void {
	try {
		localStorage.setItem(STORAGE_KEY, String(open));
	} catch {
		/* A storage that will not take it leaves the choice to this page alone. */
	}
}

class SidebarStore {
	#open = $state(readStoredOpen());

	get open(): boolean {
		return this.#open;
	}

	/** Shows the sidebar when it was hidden and hides it when it was shown, keeping the new state. */
	toggle(): void {
		this.#open = !this.#open;
		storeOpen(this.#open);
	}
}

export const sidebar: SidebarStore = new SidebarStore();
