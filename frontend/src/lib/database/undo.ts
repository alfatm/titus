// Ctrl+Z over a database (D-006, D-052): this member's own steps here, whichever kind each was, in the order made: a
// cell's change (kept by `CellChanges`, written through the rows' store) or a change of properties and views (kept by
// Yjs's undo of the database's document). One list says which kind each step was; each kind keeps its own steps. A
// step that would change nothing any more is passed over for the one before it, as Yjs passes over its own: so that
// Yjs never reaches past a cell step for an older one of its own, it is shown only its last step at a time. An act
// that makes options and writes cells with them (a paste) is one step of both kinds, taken back and made again whole.

import type * as Y from 'yjs';

import { CellChanges, STEPS_MAX } from './changes';
import type { CellChange, CellNow } from './changes';
import { databaseUndo } from './edit';

/** A step of cells, of Yjs, or of both: Yjs's last `docs` steps and, when `cells`, the last step of cells. */
type Kind = 'cell' | 'doc' | { docs: number; cells: boolean };

/** What the undo asks of the rows' store. */
export interface UndoRows {
	stored: CellNow;
	write(changes: readonly CellChange[]): void;
	/** Whether what `row` holds is not known yet, its database still being read: a step over it waits, never passed over. */
	reading?(row: string): boolean;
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
	/** The step `together` is gathering. */
	private gathering: { docs: number; cells: boolean } | null = null;
	private readonly onAdded = (event: { type: 'undo' | 'redo' }): void => {
		if (this.moving || event.type !== 'undo') return;
		this.cells.clearRedo();
		this.redos = [];
		if (this.gathering !== null) this.gathering.docs++;
		else this.push('doc');
	};

	constructor(doc: Y.Doc, rows: UndoRows) {
		this.rows = rows;
		this.yundo = databaseUndo(doc);
		this.yundo.on('stack-item-added', this.onAdded);
	}

	/** Remember a step of cells: what `DatabaseRows.set` answered. */
	record(changes: readonly CellChange[]): void {
		const step = this.cells.record(changes);
		if (!step) return;
		this.yundo.clear(false, true);
		this.redos = [];
		if (this.gathering !== null) this.gathering.cells = true;
		else this.push('cell');
	}

	/** What `write` changes is one step, however many options it makes and once it records its cells (one `record`). */
	together(write: () => void): void {
		if (this.gathering !== null) {
			write();
			return;
		}
		const step = { docs: 0, cells: false };
		this.gathering = step;
		this.yundo.stopCapturing();
		try {
			write();
		} finally {
			this.gathering = null;
		}
		if (step.docs === 0 && step.cells) this.push('cell');
		else if (step.docs === 1 && !step.cells) this.push('doc');
		else if (step.docs > 0) this.push(step);
	}

	/** Take back the last step that still changes something; false: nothing left to take back, or the step is over rows
	 * still being read, and is kept for the next press. */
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
		while (from.length > 0) {
			if (this.waits(from[from.length - 1], way)) return false;
			const kind = from.pop() as Kind;
			if (kind === 'cell' || kind === 'doc') {
				const moved = kind === 'cell' ? this.cellStep(way) : this.yjsStep(way);
				if (!moved) continue;
				to.push(kind);
				return true;
			}
			// Both kinds: an undo takes the cells back before the options they name, a redo makes the options first. What
			// moved is what the other way moves back.
			const cells = kind.cells && way === 'undo' && this.cellStep(way);
			let docs = 0;
			for (let i = 0; i < kind.docs; i++) {
				const moved = this.yjsStep(way);
				docs += moved ? 1 : 0;
			}
			const again = kind.cells && way === 'redo' && this.cellStep(way);
			if (docs === 0 && !cells && !again) continue;
			to.push({ docs, cells: cells || again });
			return true;
		}
		return false;
	}

	/** Whether the step `kind`, next to move, has cells of rows still being read. */
	private waits(kind: Kind, way: 'undo' | 'redo'): boolean {
		if (kind === 'doc' || (kind !== 'cell' && !kind.cells)) return false;
		return this.cells.next(way)?.some((c) => this.rows.reading?.(c.row) === true) === true;
	}

	/** Take back (or make again) the last step of cells; false when it changes nothing any more. */
	private cellStep(way: 'undo' | 'redo'): boolean {
		const writes = way === 'undo' ? this.cells.undo(this.rows.stored) : this.cells.redo(this.rows.stored);
		if (writes === null || writes.length === 0) return false;
		this.rows.write(writes);
		return true;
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
		else if (oldest !== undefined && oldest !== 'cell') this.yundo.undoStack.splice(0, oldest.docs);
	}
}
