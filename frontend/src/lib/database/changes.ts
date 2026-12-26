// Ctrl+Z over cells (D-052, D-006): a member takes back their own cell changes made in this tab, each only while the
// cell still holds what they wrote; a cell another member has changed since is left as it stands. Cells live in the
// rows' documents on the server, so this keeps no document: it remembers the changes, and answers what to write.

import { sameValue } from './values';
import type { Value } from './types';

/** One cell changed: the row, the property, the value before (absent: none) and after. */
export interface CellChange {
	row: string;
	prop: string;
	was: Value | undefined;
	now: Value | undefined;
}

/** What a cell holds now, as the reader of the rows knows it. */
export type CellNow = (row: string, prop: string) => Value | undefined;

/** The most steps kept, as the editor's undo keeps. */
export const STEPS_MAX = 200;

/** A member's own cell changes in this tab: steps to undo and to redo. */
export class CellChanges {
	private readonly undos: CellChange[][] = [];
	private readonly redos: CellChange[][] = [];

	/** Remember one step (one cell, or the many cells of one paste), its changes in the order made; answers whether it
	 * was one. A cell changed more than once in it (one row that holds a relation, written for each row of its other
	 * side) is one change, from what it held before the step to what it holds after; a cell left as it was is no change,
	 * and a new step clears what could be redone. */
	record(changes: readonly CellChange[]): boolean {
		const cells = new Map<string, CellChange>();
		for (const c of changes) {
			const key = JSON.stringify([c.row, c.prop]);
			const before = cells.get(key);
			cells.set(key, before === undefined ? { ...c } : { ...before, now: c.now });
		}
		const real = [...cells.values()].filter((c) => !sameValue(c.was, c.now));
		if (real.length === 0) return false;
		this.undos.push(real);
		if (this.undos.length > STEPS_MAX) this.undos.shift();
		this.redos.length = 0;
		return true;
	}

	/** The step an undo (or a redo) would take next; undefined: none. */
	next(way: 'undo' | 'redo'): readonly CellChange[] | undefined {
		return (way === 'undo' ? this.undos : this.redos).at(-1);
	}

	/** Forget what could be redone: a step of another kind was made (a change of properties or views). */
	clearRedo(): void {
		this.redos.length = 0;
	}

	canUndo(): boolean {
		return this.undos.length > 0;
	}

	canRedo(): boolean {
		return this.redos.length > 0;
	}

	/** Take back the last step: the writes to make, `now` being what to write, for the cells that still hold what this
	 * member wrote; empty when none does; null when there is no step. */
	undo(current: CellNow): CellChange[] | null {
		return this.move(this.undos, this.redos, current);
	}

	/** Make again the last step taken back, by the same rule. */
	redo(current: CellNow): CellChange[] | null {
		return this.move(this.redos, this.undos, current);
	}

	private move(from: CellChange[][], to: CellChange[][], current: CellNow): CellChange[] | null {
		const step = from.pop();
		if (step === undefined) return null;
		const writes = step
			.filter((c) => sameValue(current(c.row, c.prop), c.now))
			.map((c) => ({ row: c.row, prop: c.prop, was: c.now, now: c.was }))
			.reverse();
		if (writes.length > 0) to.push(writes);
		return writes;
	}
}
