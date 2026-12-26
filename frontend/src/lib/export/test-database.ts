// A database the export's tests write: properties whose own order differs from its first view's, a hidden column, an
// option without a colour, a deleted option still in a row, a value its property cannot read, and names holding
// commas, quotes and a line break.

import type { Database, Row, Value, Words } from '#lib/database/types';

/** Its properties in their own order: Note, Status, Tags, Amount, Site, Mail, Made by. Its first view shows Status,
 * Tags, Amount, Site, Mail and Made by after the title, in that order, and hides Note. */
export const DATABASE: Database = {
	titleName: '',
	properties: [
		{ id: 'note', name: 'Note', type: 'text', options: [] },
		{
			id: 'st',
			name: 'Status',
			type: 'status',
			options: [
				{ id: 'done', name: 'Done', color: 'green', group: 'done' },
				{ id: 'doing', name: 'Doing', group: 'doing' }
			]
		},
		{ id: 'tags', name: 'Tags', type: 'multi_select', options: [{ id: 't1', name: 'a, "b"', color: 'red' }] },
		{ id: 'amount', name: 'Amount', type: 'number', options: [] },
		{ id: 'site', name: 'Site', type: 'url', options: [] },
		{ id: 'mail', name: 'Mail', type: 'email', options: [] },
		{ id: 'by', name: 'Made by', type: 'created_by', options: [] }
	],
	views: [
		{
			id: 'v1',
			name: '',
			kind: 'table',
			columns: [
				{ prop: 'note', hidden: true, wrap: false },
				{ prop: 'title', hidden: false, wrap: false },
				{ prop: 'st', hidden: false, wrap: false },
				{ prop: 'tags', hidden: false, wrap: false },
				{ prop: 'amount', hidden: false, wrap: false },
				{ prop: 'site', hidden: false, wrap: false },
				{ prop: 'mail', hidden: false, wrap: false },
				{ prop: 'by', hidden: false, wrap: false }
			],
			hideEmpty: false,
			filter: { op: 'and', items: [{ prop: 'st', is: 'is', value: 'doing' }] },
			sorts: [{ prop: 'title', desc: true }]
		}
	]
};

/** The values of the first row: Done, its tag and a deleted one, a text where a number stands, a two-line note. */
export const FIRST_VALUES: ReadonlyMap<string, Value> = new Map<string, Value>([
	['note', { text: 'Line one\nline two, "q"' }],
	['st', { options: ['done'] }],
	['tags', { options: ['t1', 'gone'] }],
	['amount', { text: 'abc' }],
	['site', { text: 'example.com' }],
	['mail', { text: 'a@b.c' }]
]);

/** A row of `DATABASE` as the server answers it. */
export function row(id: string, title: string, values: ReadonlyMap<string, Value> = new Map()): Row {
	return {
		id,
		title,
		icon: null,
		position: `p-${id}`,
		createdBy: 'm1',
		createdAt: '2026-12-01T10:00:00.000Z',
		editedBy: 'm2',
		editedAt: '2026-12-02T10:00:00.000Z',
		number: 1,
		values
	};
}

/** The members a person's value is written with. */
export const MEMBERS = [
	{ id: 'm1', name: 'Ada' },
	{ id: 'm2', name: 'Grace' }
];

export const WORDS: Words = {
	member: (id) => MEMBERS.find((one) => one.id === id)?.name ?? '?',
	row: () => undefined,
	now: new Date(2026, 11, 25, 12),
	locale: 'en',
	untitled: 'Untitled'
};
