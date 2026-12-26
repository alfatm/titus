// What a block's keys need from the editor around it: who is rendered next to it, which editables are
// on screen, and how to put the caret somewhere once the DOM has caught up with the model.
// `PageEditor` answers all three; a block asks once while it initialises (`getEditorNav`) and never
// walks the page or the DOM order itself.

import { getContext, setContext } from 'svelte';

import type { BlockSelection } from './block-select.svelte';
import type { SelectedText } from './comment-range';
import type { MarkFilter } from './model/comment-marks';
import type { Restore } from './model/undo';
import type { PageOps } from './page-ops';
import type { PageDatabases } from '#lib/collab/page-databases.svelte';

export interface EditorNav {
	/** The id of the page this editor edits. */
	pageId: string;
	/** The page's block selection (`block-select.svelte.ts`): the keys that begin one — Escape,
	 * Ctrl+A — ask it through the nav. Undefined in a nav built by hand (a test's). */
	selection?: BlockSelection;
	/** The pages around this one, or null: no move between pages. */
	ops: PageOps | null;
	/** False once this editor is destroyed: a call in flight answers to nothing then — no removal,
	 * no undo step, no toast. */
	alive(): boolean;
	/** The block rendered just before (`-1`) or after (`1`) `id`, skipping blocks hidden under a closed
	 * toggle; undefined at either end of the page. */
	neighbor(id: string, dir: -1 | 1): string | undefined;
	/** The block ↑ (`dir` -1) or ↓ (1) reaches from `id` with the caret at `x`, where columns stand side by side
	 * (D-049): null when nothing is that way, undefined to walk `neighbor` instead. Optional, so a nav built by hand
	 * (a test's) walks page order. */
	vertical?(id: string, dir: -1 | 1, x: number | null): string | null | undefined;
	/** The editable rendered under the editor's root with the edit key `key` (`'title'` or a block id);
	 * undefined when nothing on screen carries it — an unrendered block, or a kind that shows no
	 * editable (a divider, an image, a file, a page). */
	el(key: string): HTMLElement | undefined;
	/** The cell editable a caret entering the table `id` lands in: from above (`dir` 1) a cell of its first row,
	 * from below (`dir` -1) one of its last, the one under `x` when one spans it (`table-keys.ts`'s
	 * `tableEntry`); undefined when `id` shows no table. Optional, so a nav built by hand (a test's) needs
	 * none. */
	tableEntry?(id: string, dir: -1 | 1, x: number | null): HTMLElement | undefined;
	/** Put the caret into the editable keyed `key` (`'title'` or a block id) at a plain-text offset, or at
	 * its end, once the DOM has caught up with the model. Does nothing if there is no such editable. */
	focus(key: string, at: number | 'end'): void;
	/** Show block `id`: scrolled to and flashed, the folds hiding it opened as the editor may (`PageEditor.reveal`).
	 * Optional, so a nav built by hand (a test's) needs none. */
	reveal?(id: string): boolean;
	/** The comments of this page's blocks (D-035); absent in an editor that shows none. */
	comments?: {
		/** Whether a comment can be written now. */
		writable(): boolean;
		/** Open block `id`'s comments, ready to write when `writable`. Closed by a key, the caret or the block
		 * selection goes back to `before`, or the focus to `back` (the badge the keyboard opened them from). */
		open(id: string, before: Restore, back?: HTMLElement): void;
		/** Ask for a new thread on the selected words `target`, lit while it is written. Closed by a key, the words
		 * are selected again. */
		openText(target: SelectedText): void;
		/** The threads whose marks are lit now. */
		openTexts(): ReadonlySet<string>;
		/** Call `cb` whenever that set changes; the answer stops it. */
		watchTexts(cb: () => void): () => void;
		/** Which marks a paste may keep, asked once per paste. */
		pasteMarks(): MarkFilter;
	};
	/** The databases the page's blocks show (D-056), kept by the live page; absent in an editor that shows none live (the
	 * history, the trash, a test's). */
	databases?: PageDatabases;
}

/** The context key. A private symbol: nothing outside this module can read or shadow an editor's nav. */
const NAV = Symbol('titus.editor-nav');

export function setEditorNav(nav: EditorNav): void {
	setContext(NAV, nav);
}

/** The editor's nav; throws when this component does not sit under a `PageEditor`. */
export function getEditorNav(): EditorNav {
	const nav = getContext<EditorNav | undefined>(NAV);
	if (nav === undefined) throw new Error('getEditorNav: no PageEditor around this component');
	return nav;
}
