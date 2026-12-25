// *Export…* (D-037): which page the dialog stands on, and the choices this browser remembers under `titus:export`
// (offidia's `offidia:export`). A store that throws remembers nothing: the dialog still exports, with the default.
import { closeMenu } from '#lib/ui/menu-state.svelte';

export type ExportFormat = 'md' | 'html';

/** What the dialog remembers in this browser, under `titus:export`. */
export interface ExportChoices {
	format: ExportFormat;
}

const STORAGE_KEY = 'titus:export';

const DEFAULT: ExportChoices = { format: 'md' };

class ExportDialogState {
	open = $state(false);
	pageId = $state<string | null>(null);
}

export const exportDialog: ExportDialogState = new ExportDialogState();

/** Close any menu, open the dialog on `pageId`. */
export function openExport(pageId: string): void {
	closeMenu();
	exportDialog.pageId = pageId;
	exportDialog.open = true;
}

export function closeExport(): void {
	exportDialog.open = false;
}

/** The remembered choices; a store that throws, is empty or holds anything else reads as `{ format: 'md' }`. */
export function loadChoices(): ExportChoices {
	try {
		const stored = localStorage.getItem(STORAGE_KEY);
		if (stored === null) return { ...DEFAULT };
		const parsed: unknown = JSON.parse(stored);
		const format = typeof parsed === 'object' && parsed !== null ? (parsed as { format?: unknown }).format : undefined;
		return format === 'md' || format === 'html' ? { format } : { ...DEFAULT };
	} catch {
		return { ...DEFAULT };
	}
}

/** Remember `choices`; a store that throws keeps nothing, silently. */
export function saveChoices(choices: ExportChoices): void {
	try {
		localStorage.setItem(STORAGE_KEY, JSON.stringify(choices));
	} catch {
		/* A storage that will not take it leaves the choice to this visit. */
	}
}
