/**
 * A new database's first shape (D-053), the same from the sidebar and from the slash menu. Each test names the mutation
 * it catches.
 */
import { describe, expect, it } from 'vitest';

import { firstShape } from './create';

const NAMES = { todo: 'Not started', doing: 'In progress', done: 'Done' };

describe('firstShape', () => {
	it('a table writes no view and starts with three empty rows', () => {
		// Mutation caught: a table view written (a database from the slash menu differing from the sidebar's), a property
		// added, or the rows dropped.
		expect(firstShape('table', NAMES)).toEqual({ properties: [], views: [], rows: 3 });
	});

	it('a list writes its one list view and starts with three empty rows', () => {
		// Mutation caught: the list opening as a table (no view written), or written with rows of none.
		const shape = firstShape('list', NAMES);
		expect(shape.views).toEqual([{ id: expect.stringMatching(/^[A-Za-z0-9_-]{12}$/), name: '', kind: 'list' }]);
		expect(shape.properties).toEqual([]);
		expect(shape.rows).toBe(3);
	});

	it('a gallery writes its one gallery view and starts with three empty rows, as a list', () => {
		// Mutation caught: the gallery opening as a table or a list, or written with rows of none.
		const shape = firstShape('gallery', NAMES);
		expect(shape.views).toEqual([{ id: expect.stringMatching(/^[A-Za-z0-9_-]{12}$/), name: '', kind: 'gallery' }]);
		expect(shape.properties).toEqual([]);
		expect(shape.rows).toBe(3);
	});

	it('a form writes its one form view and no row; a feed its one feed view and three empty rows, as a list', () => {
		// Mutation caught: a form opening as a table or made with empty rows it never asked for (each counted as a
		// response); a feed opening as a table or with rows of none.
		const form = firstShape('form', NAMES);
		expect(form).toEqual({ properties: [], views: [{ id: expect.stringMatching(/^[A-Za-z0-9_-]{12}$/), name: '', kind: 'form' }], rows: 0 });
		const feed = firstShape('feed', NAMES);
		expect(feed).toEqual({ properties: [], views: [{ id: expect.stringMatching(/^[A-Za-z0-9_-]{12}$/), name: '', kind: 'feed' }], rows: 3 });
	});

	it('a board has a Status of three groups to group by, its view grouped by it, and no row', () => {
		// Mutation caught: a board made with no status (it opens on nothing to group by), its options out of the groups'
		// order or without their colours, the view grouped by nothing, or empty rows made under it.
		const shape = firstShape('board', NAMES);
		expect(shape.properties).toHaveLength(1);
		const status = shape.properties[0];
		expect(status.type).toBe('status');
		expect(status.options?.map((one) => [one.name, one.group, one.color])).toEqual([
			['Not started', 'todo', undefined],
			['In progress', 'doing', 'blue'],
			['Done', 'done', 'green']
		]);
		expect(shape.views).toEqual([{ id: expect.any(String), name: '', kind: 'board', group: status.id }]);
		expect(shape.rows).toBe(0);
	});

	it('a chart has a Status to count its rows by, its one view grouped by nothing, and no row', () => {
		// Mutation caught: a chart made with no status (it opens on nothing to count by), its view written as a board or
		// with a grouping it has no use for, or empty rows made under it.
		const shape = firstShape('chart', NAMES);
		expect(shape.properties.map((p) => p.type)).toEqual(['status']);
		expect(shape.views).toEqual([{ id: expect.any(String), name: '', kind: 'chart' }]);
		expect(shape.rows).toBe(0);
	});

	it('a calendar has a Date to lay its days by, its one view, and no row', () => {
		// Mutation caught: a calendar made with no date property (it opens on nothing to lay its days by), its view
		// written as another kind, or empty rows made that no day shows.
		const shape = firstShape('calendar', NAMES);
		expect(shape.properties).toEqual([{ id: expect.any(String), name: 'Date', type: 'date' }]);
		expect(shape.views).toEqual([{ id: expect.any(String), name: '', kind: 'calendar' }]);
		expect(shape.rows).toBe(0);
	});

	it('a timeline starts as a calendar does', () => {
		// Mutation caught: a timeline made with no date property, as another kind, or with empty rows drawn as no bar.
		const shape = firstShape('timeline', NAMES);
		expect(shape.properties).toEqual([{ id: expect.any(String), name: 'Date', type: 'date' }]);
		expect(shape.views).toEqual([{ id: expect.any(String), name: '', kind: 'timeline' }]);
		expect(shape.rows).toBe(0);
	});
});
