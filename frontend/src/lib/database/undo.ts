// Ctrl+Z over a database (D-006, D-052): this member's own steps here, whichever kind each was, in the order made: a
// cell's change (kept by `CellChanges`, written through the rows' store) or a change of properties and views (kept by
// Yjs's undo of the database's document). One list says which kind each step was; each kind keeps its own steps. A
// step that would change nothing any more is passed over for the one before it, as Yjs passes over its own: so that
// Yjs never reaches past a cell step for an older one of its own, it is shown only its last step at a time.

import type * as Y from 'yjs';

import { CellChanges, STEPS_MAX } from './changes';
import type { CellChange, CellNow } from './changes';
import { databaseUndo } from './edit';
import { sameValue } from './values';

type Kind = 'cell' | 'doc';

/** What the undo asks of the rows' store. */
export interface UndoRows {
	stored: CellNow;
	write(changes: readonly CellChange[]): void;
}

/** Ctrl+Z over a database: this member's cell changes and changes of properties and views, in the order they were made
 * (D-006). */
export class DatabaseUndo {
	private readonly rows: UndoRows;
	private readonly cells = new CellChanges();
	private readonly yundo: Y.UndoManager;
	private readonly undos: Kind[] = [];
	private redos: Kind[] = [];
	/** An undo or a redo of ours is moving Yjs's stacks: what it adds is no new step. */
	private moving = false;
	private readonly onAdded = (event: { type: 'undo' | 'redo' }): void => {
		if (this.moving || event.type !== 'undo') return;
		this.cells.clearRedo();
		this.redos = [];
		this.push('doc');
	};

	constructor(doc: Y.Doc, rows: UndoRows) {
		this.rows = rows;
		this.yundo = databaseUndo(doc);
		this.yundo.on('stack-item-added', this.onAdded);
	}

	/** Remember a step of cells: what `DatabaseRows.set` answered. */
	record(changes: readonly CellChange[]): void {
		// A change that changed nothing is no step, as `CellChanges` leaves it out.
		if (changes.every((c) => sameValue(c.was, c.now))) return;
		this.cells.record(changes);
		this.yundo.clear(false, true);
		this.redos = [];
		this.push('cell');
	}

	/** Take back the last step that still changes something; false: nothing left to take back. */
	undo(): boolean {
		return this.move(this.undos, this.redos, 'undo');
	}

	/** Make again the last step taken back, by the same rule; false: nothing left to redo. */
	redo(): boolean {
		return this.move(this.redos, this.undos, 'redo');
	}

	destroy(): void {
		this.yundo.off('stack-item-added', this.onAdded);
		this.yundo.destroy();
	}

	private move(from: Kind[], to: Kind[], way: 'undo' | 'redo'): boolean {
		for (let kind = from.pop(); kind !== undefined; kind = from.pop()) {
			if (kind === 'cell') {
				const writes = way === 'undo' ? this.cells.undo(this.rows.stored) : this.cells.redo(this.rows.stored);
				if (writes === null || writes.length === 0) continue;
				this.rows.write(writes);
				to.push(kind);
				return true;
			}
			if (this.yjsStep(way)) {
				to.push(kind);
				return true;
			}
		}
		return false;
	}

	/** Take back (or make again) Yjs's last step alone: the steps under it are set aside, so a step that changes nothing is
	 * passed over here, where the cell steps between are seen. */
	private yjsStep(way: 'undo' | 'redo'): boolean {
		const stack = way === 'undo' ? this.yundo.undoStack : this.yundo.redoStack;
		const under = stack.splice(0, Math.max(0, stack.length - 1));
		this.moving = true;
		try {
			const done = way === 'undo' ? this.yundo.undo() : this.yundo.redo();
			return done !== null;
		} finally {
			this.moving = false;
			stack.unshift(...under);
		}
	}

	/** Remember a new step; past `STEPS_MAX` over both kinds the oldest is dropped, from its own kind's stack too. */
	private push(kind: Kind): void {
		this.undos.push(kind);
		if (this.undos.length <= STEPS_MAX) return;
		const oldest = this.undos.shift();
		// A cell step dropped here stays at the bottom of `CellChanges`, below every step this list names, where no undo
		// reaches; a Yjs step is dropped from Yjs's stack itself.
		if (oldest === 'doc') this.yundo.undoStack.shift();
	}
}
