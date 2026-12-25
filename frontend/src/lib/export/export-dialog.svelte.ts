// *Export…* (D-037): which page the dialog stands on, and the choices this browser remembers under `titus:export`
// (offidia's `offidia:export`). A store that throws remembers nothing: the dialog still exports, with the defaults.
import { closeMenu } from '#lib/ui/menu-state.svelte';

export type ExportFormat = 'md' | 'html' | 'pdf';

/** What the dialog remembers in this browser, under `titus:export`. */
export interface ExportChoices {
	format: ExportFormat;
	/** *Include sub-pages*. */
	subpages: boolean;
	/** *Include pictures and files*. */
	files: boolean;
}

const STORAGE_KEY = 'titus:export';

const DEFAULT: ExportChoices = { format: 'md', subpages: false, files: true };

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

/** The remembered choices; a store that throws or is empty reads as the defaults (Markdown, no sub-pages, with
 * pictures and files), and each choice it holds that is anything else as its default. */
export function loadChoices(): ExportChoices {
	try {
		const stored = localStorage.getItem(STORAGE_KEY);
		if (stored === null) return { ...DEFAULT };
		const parsed: unknown = JSON.parse(stored);
		const held = typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {};
		const known = held.format === 'md' || held.format === 'html' || held.format === 'pdf';
		const format = known ? (held.format as ExportFormat) : DEFAULT.format;
		const subpages = typeof held.subpages === 'boolean' ? held.subpages : DEFAULT.subpages;
		const files = typeof held.files === 'boolean' ? held.files : DEFAULT.files;
		return { format, subpages, files };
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
