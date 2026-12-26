// Per-person undo (D-006), over the shape of offidia's undo (core-state.js:52-91): a typing run is one step,
// closed by a second of idle, by switching editable or by any structural change; a structural change is a step
// of its own. Each step carries the `Restore` the caller gave when the step began — the caret before the run's
// first keystroke — and `undo`/`redo` hand it back so the editor can put the caret where it was. Only
// transactions with the `LOCAL` origin are tracked, so undoing here never takes back another person's edit.
// The page's icon is undone like the title: the `page` map shares the manager's scope (D-021), and so are a row's values
// (D-052): on a row's own page Ctrl+Z takes a value back as it takes back text, in the order they were made.

import * as Y from 'yjs';

import { LOCAL } from './page';
import type { PageModel, Readded } from './page';

/** What to restore after an undo or redo: a caret in a block or cell, a selection, or nothing. */
export type Restore = { caret: { id: string; offset: number; cell?: [row: string, col: string] } } | { selection: string[] } | null;

const RESTORE_KEY = 'titus.restore';
/** The typing-run key of the title; block ids are UUIDs, so it cannot clash. */
const TITLE_RUN = 'title';

export class PageUndo {
	private readonly model: PageModel;
	private readonly um: Y.UndoManager;
	/** The editable the current typing run belongs to (offidia's `S.run`). */
	private typingId: string | null = null;
	/** The `Restore` for the transaction currently open, picked up by the `stack-item-added` listener. */
	private pending: { value: Restore } | null = null;
	/** Whether the open transaction was started by `run` or `structural` here: only transactions that did
	 * not come through `PageUndo` are changes made straight through the model. */
	private inside = false;
	private readonly stopReadded: () => void;
	/** A change made straight through the model is a step of its own: it closes the typing run before it,
	 * and the typing after it starts afresh (`run` and `structural` stop the capture themselves). */
	private readonly onBeforeTransaction = (tr: Y.Transaction): void => {
		if (tr.origin !== LOCAL || this.inside) return;
		this.um.stopCapturing();
		this.typingId = null;
	};

	constructor(model: PageModel) {
		this.model = model;
		this.um = new Y.UndoManager(
			[model.doc.getMap('blocks'), model.doc.getText('title'), model.doc.getMap('page'), model.doc.getMap('values')],
			{
				trackedOrigins: new Set<unknown>([LOCAL]),
				captureTimeout: 1000
			}
		);
		this.model.doc.on('beforeTransaction', this.onBeforeTransaction);
		this.stopReadded = model.onReadded((moves) => this.credit(moves));
		this.um.on('stack-item-added', (event) => {
			if (event.type === 'undo' && this.um.undoStack.length > 200) this.um.undoStack.shift();
			if (this.pending !== null && event.origin === LOCAL) {
				event.stackItem.meta.set(RESTORE_KEY, this.pending.value);
			} else if (event.origin === this.um && this.um.currStackItem !== null) {
				// an undo or redo pushes the inverse of the item it just performed; that inverse restores what the
				// performed step began with, so undo, redo, undo keeps the caret every time
				const undone = this.um.currStackItem.meta.get(RESTORE_KEY) as Restore | undefined;
				if (undone !== undefined) event.stackItem.meta.set(RESTORE_KEY, undone);
			}
		});
	}

	/** Type into a block: joins the running typing step within the capture window, and its step keeps the
	 * `before` of the run's first keystroke (offidia's `beginRun`/`noteInput`, core-state.js:63-79). */
	typing(id: string, next: string, before: Restore): void {
		this.run(id, before, () => this.model.setText(id, next));
	}

	/** Type into a table's cell: a typing run of its own per cell (its run key is `${id}:${row}:${col}`; block ids
	 * are UUIDs and the title's key is `title`, so it cannot clash). */
	typingCell(id: string, row: string, col: string, next: string, before: Restore): void {
		this.model.makeCell(id, row, col);
		this.run(`${id}:${row}:${col}`, before, () => this.model.setCell(id, row, col, next));
	}

	/** Type into the page title, a typing run of its own like any block's. */
	typingTitle(next: string, before: Restore): void {
		this.run(TITLE_RUN, before, () => this.model.setTitle(next));
	}

	/** A run starts afresh unless the last step was typing into the same editable: a change made straight
	 * through the model in the capture window must not swallow the first keystroke after it. */
	private run(id: string, before: Restore, change: () => void): void {
		if (this.typingId !== id) this.um.stopCapturing();
		this.typingId = id;
		this.pending = { value: before };
		this.inside = true;
		try {
			this.model.doc.transact(change, LOCAL);
		} finally {
			this.inside = false;
			this.pending = null;
		}
	}

	/** One structural change = one undo step (offidia's `commit`, core-state.js:81-91): it closes the typing
	 * run before and after, so neither typing merges into it nor it into the typing that follows. */
	structural(before: Restore, change: () => void): void {
		this.typingId = null;
		this.um.stopCapturing();
		this.pending = { value: before };
		this.inside = true;
		try {
			this.model.doc.transact(change, LOCAL);
		} finally {
			this.inside = false;
			this.pending = null;
		}
		this.um.stopCapturing();
	}

	/** Take back the last step of this person; undefined when there is nothing to undo. */
	undo(): Restore | undefined {
		if (this.um.undoStack.length === 0) return undefined;
		this.typingId = null;
		this.um.stopCapturing();
		return popped(this.um.undo());
	}

	/** Re-apply what `undo` took back; undefined when there is nothing to redo. */
	redo(): Restore | undefined {
		if (this.um.redoStack.length === 0) return undefined;
		this.typingId = null;
		this.um.stopCapturing();
		return popped(this.um.redo());
	}

	/** A crossing cell's repair (D-031) put copies of this person's characters in the text that won: each copy joins
	 * the step that typed the character it replaces, so their Ctrl+Z takes back that typing, not the step before it
	 * (the typing's own characters are deleted, and a step that changes nothing is skipped). */
	private credit(moves: readonly Readded[]): void {
		for (const step of this.um.undoStack) {
			const extra = Y.createDeleteSet();
			for (const move of moves) {
				const runs: Array<{ clock: number; len: number }> = [];
				let k = 0;
				for (const run of move.from) {
					for (let i = 0; i < run.len; i++, k++) {
						if (!Y.isDeleted(step.insertions, Y.createID(run.client, run.clock + i))) continue;
						const last = runs.at(-1);
						if (last !== undefined && last.clock + last.len === move.clock + k) last.len++;
						else runs.push({ clock: move.clock + k, len: 1 });
					}
				}
				if (runs.length > 0) extra.clients.set(move.client, [...(extra.clients.get(move.client) ?? []), ...runs]);
			}
			if (extra.clients.size > 0) step.insertions = Y.mergeDeleteSets([step.insertions, extra]);
		}
	}

	canUndo(): boolean {
		return this.um.undoStack.length > 0;
	}

	canRedo(): boolean {
		return this.um.redoStack.length > 0;
	}

	destroy(): void {
		this.model.doc.off('beforeTransaction', this.onBeforeTransaction);
		this.stopReadded();
		this.um.destroy();
	}
}

/** The `Restore` an undo or redo carries, or undefined when it performed nothing. A step taken back outside
 * `PageUndo` (a plain model change with the local origin) carries no caret: `null`. */
function popped(item: ReturnType<Y.UndoManager['undo']>): Restore | undefined {
	return item === null ? undefined : (item.meta.get(RESTORE_KEY) as Restore | undefined) ?? null;
}
