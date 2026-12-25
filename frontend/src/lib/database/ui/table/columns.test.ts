// The columns of a table. Each test names in a comment the mutation it catches.
import { describe, expect, it } from 'vitest';

import { database, prop } from '../../test-rows';
import type { View } from '../../types';
import { columnsOf } from './columns';

describe('the columns of a table', () => {
	it('shows the view\'s columns not hidden, in its order, the title 260 wide and the others 170 unless set', () => {
		// Mutation caught: a hidden column drawn, the title given a property's width, or a set width ignored.
		const db = database([prop('n', 'number'), prop('t', 'text')]);
		const view: View = {
			id: 'v',
			name: '',
			kind: 'table',
			columns: [
				{ prop: 'n', hidden: false, wrap: false, width: 90 },
				{ prop: 'title', hidden: false, wrap: true },
				{ prop: 't', hidden: true, wrap: false },
				{ prop: 'gone', hidden: false, wrap: false }
			],
			hideEmpty: false,
			filter: null,
			sorts: []
		};
		expect(columnsOf(db, view).map((c) => [c.field.id, c.width, c.wrap])).toEqual([
			['n', 90, false],
			['title', 260, true]
		]);
	});
});
