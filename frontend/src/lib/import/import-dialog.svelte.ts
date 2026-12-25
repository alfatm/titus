// *Import…* (D-051): the tab's one import, from the files handed over to the outcome. The dialog may fold into a bar
// in a corner while the import runs and the member works on; leaving the tab asks first while it runs. Nothing here
// takes back what the run made: only the member's *Move to trash* on the outcome sends it to the trash.

import { api } from '#lib/api';
import type { Page } from '#lib/api/generated';
import { queryClient } from '#lib/api/query-client';
import { uploadAsset, uploadLimit } from '#lib/editor/media/upload';
import { readPage } from '#lib/export/read-page.svelte';
import * as m from '#lib/paraglide/messages.js';
import { getLocale } from '#lib/paraglide/runtime.js';
import { refreshFavorites } from '#lib/shell/favorites.svelte';
import { lastChildId } from '#lib/shell/page-tree';
import { closeMenu } from '#lib/ui/menu-state.svelte';
import { toast } from '#lib/ui/toast.svelte';
import { importFiles } from './collect';
import { stemOf } from './links';
import { readImport } from './read';
import type { ImportOutcome, RunDeps, RunStep } from './run';
import { runImport } from './run';
import type { ImportFile } from './types';
import { ZipNotReadable, ZipTooManyEntries, ZipUnpackedTooLarge } from './zip';

/** Where the import is: choosing what to import, reading it, making it, or ended. */
export type ImportPhase = 'choose' | 'read' | 'run' | 'ended';

/** One thing handed over: a file, at the path it came with when it came in a folder. */
export interface Handed {
	file: File;
	path?: string;
}

class ImportState {
	open = $state(false);
	/** Folded into the corner bar. */
	folded = $state(false);
	phase = $state<ImportPhase>('choose');
	progress = $state<{ step: 'read' | RunStep; done: number; total: number } | null>(null);
	outcome = $state.raw<ImportOutcome | null>(null);
	/** Why what was handed over could not be read at all; null while nothing was refused. */
	refused = $state<string | null>(null);
	/** *Cancel* was pressed: the run ends after the page under way. */
	cancelling = $state(false);
	/** What was made went to the trash from the outcome. */
	trashed = $state(false);
	/** The import's name, for the bar and its page. */
	name = $state('');
	/** The title of the page that holds what was made, which trashing it names. */
	topTitle = $state('');
	/** What was made stands under a page of its own (the import held more than one top page). */
	rooted = $state(false);
	/** The page open when the dialog opened, which *Under the open page* names; null on none. */
	hereId = $state<string | null>(null);
}

export const importState: ImportState = new ImportState();

let controller: AbortController | null = null;

/** Whether an import is being read or made. */
export function importRunning(): boolean {
	return importState.phase === 'read' || importState.phase === 'run';
}

/** Leaving the tab while an import runs asks first: what is not made yet would not be. */
function guard(event: BeforeUnloadEvent): void {
	event.preventDefault();
}

/** Open the dialog over the page `hereId` (null: none open); while an import runs, its dialog unfolds and says so,
 * and nothing new starts (offidia's `importBusy`). */
export function openImport(hereId: string | null): void {
	closeMenu();
	if (importRunning()) {
		importState.folded = false;
		importState.open = true;
		toast(m.import_busy());
		return;
	}
	importState.phase = 'choose';
	importState.progress = null;
	importState.outcome = null;
	importState.refused = null;
	importState.cancelling = false;
	importState.trashed = false;
	importState.folded = false;
	importState.hereId = hereId;
	importState.open = true;
}

/** The dialog closed by its own word, Escape or the backdrop: folded while the import runs, else closed. */
export function dismissImport(): void {
	if (importRunning()) importState.folded = true;
	else {
		importState.open = false;
		importState.folded = false;
	}
}

export function unfoldImport(): void {
	importState.folded = false;
	importState.open = true;
}

/** *Cancel*: reading stops at once; making stops after the upload or the page under way. */
export function cancelImport(): void {
	if (!importRunning() || controller === null) return;
	importState.cancelling = true;
	controller.abort();
}

/** The import's name: the one folder, zip or file handed over, without its extension; else the first and how many
 * more. */
export function importName(handed: readonly Handed[]): string {
	const tops: string[] = [];
	for (const one of handed) {
		const path = one.path ?? (one.file.webkitRelativePath || one.file.name);
		const head = path.split('/')[0] ?? '';
		const name = path.includes('/') ? head : stemOf(head);
		if (!tops.includes(name)) tops.push(name);
	}
	const [first = ''] = tops;
	return tops.length > 1 ? m.import_name_more({ name: first, n: tops.length - 1 }) : first;
}

/** The words for an archive `unzip` refused, by its error's name; null for any other error. */
function zipRefusal(error: unknown): string | null {
	if (error instanceof ZipNotReadable) return m.import_zip_unreadable();
	if (error instanceof ZipTooManyEntries) return m.import_zip_too_many();
	if (error instanceof ZipUnpackedTooLarge) return m.import_zip_too_large();
	return null;
}

/** The run's wire: the API's calls for pages and databases, the tab's upload, a page's blocks read back at its newest stored edit. */
export const RUN_DEPS: RunDeps = {
	createFilled: (input) => api.pagesservice.createFilled.call(input),
	createBlocks: (input) => api.pagesservice.createBlocks.call(input),
	createDatabase: (input) => api.databasesservice.create.call(input),
	createRows: (input) => api.databasesservice.createRows.call(input),
	setValues: (input) => api.databasesservice.setValues.call(input),
	upload: uploadAsset,
	uploadLimit,
	blockCount: async (id) => (await readPage(id)).blocks.length,
	newId: () => crypto.randomUUID(),
	wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms))
};

function refreshTree(): void {
	void queryClient.invalidateQueries({ queryKey: api.pagesservice.tree.queryKey() });
}

/** How often the tree is read again while pages are being made. */
const TREE_EVERY_MS = 2000;

/**
 * The import of what was handed over, under the page `parentId` (null: the top level), after its last child: the
 * files opened, read into pages (`readImport`), then made (`runImport`) under the page *Import <name>, <date>* when
 * they hold more than one top page. A zip refused whole is said in the dialog, which stays open to choose again; a
 * throw of the run itself ends it as stopped, with what stands standing. The tab asks before it is left meanwhile.
 */
export async function startImport(handed: readonly Handed[], parentId: string | null, deps: RunDeps = RUN_DEPS): Promise<void> {
	if (importRunning() || handed.length === 0) return;
	const own = new AbortController();
	controller = own;
	importState.phase = 'read';
	importState.refused = null;
	importState.outcome = null;
	importState.cancelling = false;
	importState.trashed = false;
	importState.progress = null;
	importState.name = importName(handed);
	window.addEventListener('beforeunload', guard);
	try {
		let files: ImportFile[];
		try {
			files = await importFiles(handed);
		} catch (error) {
			const said = zipRefusal(error);
			if (said === null) throw error;
			importState.refused = said;
			importState.phase = 'choose';
			return;
		}
		const plan = await readImport(files, (done, total) => (importState.progress = { step: 'read', done, total }), own.signal);
		const tree: Page[] = await api.pagesservice.tree.call();
		const shaped = tree.map((one) => ({ id: one.id, parentId: one.parent_id ?? null, title: one.title }));
		const afterId = lastChildId(shaped, parentId);
		const date = new Date().toLocaleDateString(getLocale());
		const rootTitle = m.import_root_title({ name: importState.name, date });
		const tops = plan.pages.filter((one) => one.parent === null);
		importState.rooted = tops.length > 1;
		importState.topTitle = tops.length > 1 ? rootTitle : (tops[0]?.title ?? '');
		importState.phase = 'run';
		let refreshed = 0;
		const outcome = await runImport(
			{
				plan,
				parentId,
				afterId,
				rootTitle,
				signal: own.signal,
				progress: (step, done, total) => {
					importState.progress = { step, done, total };
					const now = Date.now();
					if (step === 'pages' && done > 0 && now - refreshed > TREE_EVERY_MS) {
						refreshed = now;
						refreshTree();
					}
				}
			},
			deps
		);
		importState.outcome = outcome;
		importState.phase = 'ended';
	} catch (error) {
		if (own.signal.aborted && importState.phase === 'read') {
			// reading stopped: nothing was made
			importState.phase = 'choose';
			return;
		}
		console.warn('the import failed', error);
		importState.outcome = { end: 'stopped', top: null, made: 0, total: 0, problems: [] };
		importState.phase = 'ended';
	} finally {
		window.removeEventListener('beforeunload', guard);
		if (controller === own) controller = null;
		importState.cancelling = false;
		refreshTree();
	}
}

/** *Move to trash* on the outcome: the page holding what was made goes to the trash, with the toast and its *Undo*
 * that trashing a page in the tree gives. */
export async function trashImport(): Promise<void> {
	const id = importState.outcome?.top ?? null;
	if (id === null || importState.trashed) return;
	const name = importState.topTitle === '' ? m.editor_ph_title() : importState.topTitle;
	try {
		await api.pagesservice.delete.call({ id });
	} catch (error) {
		console.warn('could not trash the import', error);
		toast(m.tree_trash_failed());
		return;
	}
	importState.trashed = true;
	refreshTree();
	refreshFavorites();
	const made = importState.outcome?.made ?? 0;
	const below = importState.rooted ? made : made - 1;
	const said = below > 0 ? m.toast_trashed_more({ title: name, n: below }) : m.toast_trashed_one({ title: name });
	toast(said, { action: { label: m.toast_undo(), run: () => void restore(id) } });
}

async function restore(id: string): Promise<void> {
	try {
		await api.pagesservice.restore.call({ id });
		importState.trashed = false;
	} catch (error) {
		console.warn('could not restore the import', error);
		toast(m.toast_restore_failed());
	}
	refreshTree();
	refreshFavorites();
}
