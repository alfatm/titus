// Rows, properties and words for the database model's tests.

import type { Database, Property, ReadWords, Row, Value, Words } from './types';

export const ALICE = '11111111-1111-4111-8111-111111111111';
export const BOB = '22222222-2222-4222-8222-222222222222';

const NAMES = new Map([
	[ALICE, 'Alice'],
	[BOB, 'Bob']
]);

/** English words for a reader whose now is `now` (default: noon of 2026-12-25, local). */
export function words(now: Date = new Date(2026, 11, 25, 12)): ReadWords {
	return {
		member: (id) => NAMES.get(id) ?? '?',
		row: () => undefined,
		memberNamed: (name) => [...NAMES].find(([, n]) => n.toLowerCase() === name.toLowerCase())?.[0],
		rowNamed: () => undefined,
		now,
		locale: 'en',
		untitled: 'Untitled'
	};
}

/** A world that has read no related database: every related row is unknown, so none is shown and none is dropped. */
export const unknownRows: Words['row'] = () => undefined;

let seq = 0;

/** A row whose values are `values`; its position follows the rows made before it. */
export function row(id: string, values: Record<string, Value> = {}, over: Partial<Row> = {}): Row {
	seq++;
	return {
		id,
		title: '',
		icon: null,
		position: `a${String(seq).padStart(6, '0')}`,
		createdBy: ALICE,
		createdAt: '2026-12-01T10:00:00Z',
		editedBy: ALICE,
		editedAt: '2026-12-01T10:00:00Z',
		number: seq,
		values: new Map(Object.entries(values)),
		...over
	};
}

export function prop(id: string, type: Property['type'], over: Partial<Property> = {}): Property {
	return { id, name: id, type, options: [], ...over };
}

export function database(properties: Property[]): Database {
	return { titleName: 'Name', properties, views: [] };
}
