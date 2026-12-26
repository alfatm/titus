// A database the export's tests write: properties whose own order differs from its first view's, a hidden column, an
// option without a colour, a deleted option still in a row, a value its property cannot read, and names holding
// commas, quotes and a line break.

import type { Column, Database, Property, ReadWords, Row, Value, Words } from '#lib/database/types';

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

/** `WORDS` as reading typed text asks them, nothing read back. */
export const READ_WORDS: ReadWords = { ...WORDS, memberNamed: () => undefined, rowNamed: () => undefined };

const property = (id: string, name: string, type: Property['type'], more: Partial<Property> = {}): Property => ({ id, name, type, options: [], ...more });
const shownColumns = (...props: string[]): Column[] => props.map((prop) => ({ prop, hidden: false, wrap: false }));

/** Projects (`PR`) names its tasks in Work (`WK`) through Tasks, sums their hours in Total and doubles that in Double; a
 * rollup with no relation chosen, Broken, faults. Its first view shows every column and passes a Double above 7. */
export const PROJECTS: Database = {
	titleName: 'Project',
	properties: [
		property('rel', 'Tasks', 'relation', { target: 'WK' }),
		property('total', 'Total', 'rollup', { relation: 'rel', of: 'h', rollup: 'sum' }),
		property('double', 'Double', 'formula', { expr: 'prop("#total") * 2' }),
		property('broken', 'Broken', 'rollup', { rollup: 'sum' })
	],
	views: [
		{
			id: 'pv',
			name: '',
			kind: 'table',
			columns: shownColumns('title', 'rel', 'total', 'double', 'broken'),
			hideEmpty: false,
			filter: { op: 'and', items: [{ prop: 'double', is: 'gt', value: 7 }] },
			sorts: []
		}
	]
};

/** Work (`WK`): each task's hours in Hours, and the other side of Projects' Tasks as Projects. */
export const WORK: Database = {
	titleName: 'Task',
	properties: [property('h', 'Hours', 'number'), property('back', 'Projects', 'relation', { target: 'PR', mirror: 'rel' })],
	views: [{ id: 'wv', name: '', kind: 'table', columns: shownColumns('title', 'h', 'back'), hideEmpty: false, filter: null, sorts: [] }]
};

/** Alpha names Draw and Build (5 hours), Beta names Build (3 hours). */
export const PROJECT_ROWS: Row[] = [row('p1', 'Alpha', new Map([['rel', { rows: ['w1', 'w2'] }]])), row('p2', 'Beta', new Map([['rel', { rows: ['w2'] }]]))];

/** Draw takes 2 hours, Build 3. */
export const WORK_ROWS: Row[] = [row('w1', 'Draw', new Map([['h', { number: 2 }]])), row('w2', 'Build', new Map([['h', { number: 3 }]]))];
