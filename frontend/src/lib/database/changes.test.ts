// A member's own undo of cells (D-052, D-006).

import { describe, expect, it } from 'vitest';

import { CellChanges } from './changes';
import type { Value } from './types';

describe('CellChanges', () => {
	// Mutation: `clearRedo` leaving the redo standing, or clearing the undo with it.
	it('forgets what could be redone, and only that, on clearRedo', () => {
		const cells = new Map<string, Value>([['r/x', { text: '2' }]]);
		const now = (row: string, prop: string): Value | undefined => cells.get(`${row}/${prop}`);
		const changes = new CellChanges();
		changes.record([{ row: 'r', prop: 'x', was: undefined, now: { text: '1' } }]);
		changes.record([{ row: 'r', prop: 'x', was: { text: '1' }, now: { text: '2' } }]);
		expect(changes.undo(now)).toEqual([{ row: 'r', prop: 'x', was: { text: '2' }, now: { text: '1' } }]);
		cells.set('r/x', { text: '1' });
		expect(changes.canRedo()).toBe(true);
		changes.clearRedo();
		expect(changes.canRedo()).toBe(false);
		expect(changes.redo(now)).toBeNull();
		expect(changes.canUndo()).toBe(true);
	});
});
