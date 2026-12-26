// The rows of a database on the wire (D-052): literal wire objects of every kind, the faults, and the calls' inputs.

import { describe, expect, it, vi } from 'vitest';

import { RpcError } from '#lib/api/generated';
import type { DatabaseRow, ErrorCode } from '#lib/api/generated';
import { BODY_MAX_BYTES, ROWS_PER_CALL, faultOf, jsonBytes, rowCalls, rowOf, rowsCalls, valueInput } from './rows-api';

const api = vi.hoisted(() => ({
	databasesservice: { rows: { call: vi.fn() }, setValues: { call: vi.fn() }, createRows: { call: vi.fn() } },
	pagesservice: {
		setHeader: { call: vi.fn() },
		delete: { call: vi.fn() },
		restore: { call: vi.fn() },
		createCopy: { call: vi.fn() },
		setPlace: { call: vi.fn() }
	}
}));
vi.mock('#lib/api', () => ({ api }));

const PERSON = '11111111-1111-4111-8111-111111111111';

function wire(values: DatabaseRow['values'], over: Partial<DatabaseRow> = {}): DatabaseRow {
	return {
		id: 'r1',
		title: 'Row',
		icon: '🙂',
		position: 'a0',
		number: 7,
		created_by: PERSON,
		created_at: '2026-12-01T10:00:00.000Z',
		edited_by: PERSON,
		edited_at: '2026-12-02T10:00:00.000Z',
		values,
		...over
	};
}

describe('rowOf', () => {
	// Mutation: a kind read under the wrong key (a relation's rows among them), the date's end dropped, an unticked or two-kind value admitted, the
	// facts of the row mapped to the wrong fields.
	it('reads every kind of value, and leaves out one the stored shape does not allow', () => {
		const row = rowOf(
			wire([
				{ property_id: 'text', text: 'hi' },
				{ property_id: 'num', number: 2.5 },
				{ property_id: 'check', checked: true },
				{ property_id: 'opts', options: ['o1', 'o2'] },
				{ property_id: 'day', date: '2026-12-25' },
				{ property_id: 'range', date: '2026-12-25T09:30', date_end: '2026-12-26T10:00' },
				{ property_id: 'who', people: [PERSON] },
				{ property_id: 'rel', rows: [PERSON] },
				{ property_id: 'off', checked: false },
				{ property_id: 'two', text: 'a', number: 1 },
				{ property_id: 'empty', text: '' },
				{ property_id: 'nulls', text: 'n', number: null, options: null }
			])
		);
		expect(Object.fromEntries(row.values)).toEqual({
			text: { text: 'hi' },
			num: { number: 2.5 },
			check: { check: true },
			opts: { options: ['o1', 'o2'] },
			day: { date: '2026-12-25' },
			range: { date: '2026-12-25T09:30', end: '2026-12-26T10:00' },
			who: { people: [PERSON] },
			rel: { rows: [PERSON] },
			nulls: { text: 'n' }
		});
		expect(row).toMatchObject({
			id: 'r1',
			title: 'Row',
			icon: '🙂',
			position: 'a0',
			createdBy: PERSON,
			createdAt: '2026-12-01T10:00:00.000Z',
			editedBy: PERSON,
			editedAt: '2026-12-02T10:00:00.000Z'
		});
	});

	// Mutation: an absent or empty icon kept as itself instead of none.
	it('reads an absent or empty icon as none', () => {
		expect(rowOf(wire([], { icon: undefined })).icon).toBeNull();
		expect(rowOf(wire([], { icon: '' })).icon).toBeNull();
		expect(rowOf(wire([], { icon: null })).icon).toBeNull();
	});
});

describe('valueInput', () => {
	// Mutation: a kind sent under the wrong field, a check sent other than `checked: true`, a clear sending a field.
	it('sends each kind under its field, and a clear with none', () => {
		expect(valueInput('p', null)).toEqual({ property_id: 'p' });
		expect(valueInput('p', { text: 't' })).toEqual({ property_id: 'p', text: 't' });
		expect(valueInput('p', { number: 0 })).toEqual({ property_id: 'p', number: 0 });
		expect(valueInput('p', { check: true })).toEqual({ property_id: 'p', checked: true });
		expect(valueInput('p', { options: ['o'] })).toEqual({ property_id: 'p', options: ['o'] });
		expect(valueInput('p', { people: [PERSON] })).toEqual({ property_id: 'p', people: [PERSON] });
		expect(valueInput('p', { rows: [PERSON] })).toEqual({ property_id: 'p', rows: [PERSON] });
		expect(valueInput('p', { date: '2026-12-25' })).toEqual({ property_id: 'p', date: '2026-12-25' });
		expect(valueInput('p', { date: '2026-12-25', end: '2026-12-31' })).toEqual({
			property_id: 'p',
			date: '2026-12-25',
			date_end: '2026-12-31'
		});
	});
});

describe('faultOf', () => {
	const rpc = (code: ErrorCode, status = 200): RpcError => new RpcError(status, [{ code }]);

	// Mutation: a code mapped to the wrong fault, a server failure taken as unsent (sent again unasked), a lost request
	// taken as refused (never sent again).
	it('names why a write was not stored', () => {
		expect(faultOf(new TypeError('Failed to fetch'))).toBe('unsent');
		expect(faultOf(new DOMException('cut', 'AbortError'))).toBe('unsent');
		expect(faultOf(rpc('internal_error', 502))).toBe('unsent');
		expect(faultOf(rpc('internal_error', 504))).toBe('unsent');
		expect(faultOf(rpc('internal_error', 500))).toBe('refused');
		expect(faultOf(rpc('unauthorized', 401))).toBe('signed-out');
		expect(faultOf(rpc('page_locked'))).toBe('locked');
		expect(faultOf(rpc('page_trashed'))).toBe('trashed');
		expect(faultOf(rpc('not_found'))).toBe('gone');
		expect(faultOf(rpc('database_full'))).toBe('full');
		expect(faultOf(rpc('value_invalid'))).toBe('invalid');
		expect(faultOf(rpc('icon_invalid'))).toBe('invalid');
		expect(faultOf(rpc('invalid_body', 400))).toBe('invalid');
		expect(faultOf(rpc('title_too_long'))).toBe('too-long');
		expect(faultOf(rpc('page_exists'))).toBe('refused');
		expect(faultOf(new Error('anything'))).toBe('refused');
	});
});

describe('rowsCalls', () => {
	// Mutation: a call sent to the wrong operation, the database not named, an absent `after` sent as null, an answer's
	// field misread (the copy's id, the new position, the stored title).
	it('sends each call with its input and reads its answer', async () => {
		const calls = rowsCalls('db');
		api.databasesservice.rows.call.mockResolvedValue([wire([{ property_id: 'x', text: 'v' }])]);
		const read = await calls.read(null);
		expect(api.databasesservice.rows.call).toHaveBeenLastCalledWith({ database_id: 'db', ids: undefined });
		expect(read[0].values.get('x')).toEqual({ text: 'v' });
		await calls.read(['r1']);
		expect(api.databasesservice.rows.call).toHaveBeenLastCalledWith({ database_id: 'db', ids: ['r1'] });

		api.databasesservice.setValues.call.mockResolvedValue(wire([]));
		await calls.setValues('r1', new Map([['x', { text: 'v' }], ['y', null]]));
		expect(api.databasesservice.setValues.call).toHaveBeenLastCalledWith({
			id: 'r1',
			values: [{ property_id: 'x', text: 'v' }, { property_id: 'y' }]
		});

		api.pagesservice.setHeader.call.mockResolvedValue({ title: 'stored' });
		expect(await calls.setTitle('r1', 'typed')).toBe('stored');
		expect(api.pagesservice.setHeader.call).toHaveBeenLastCalledWith({ id: 'r1', title: 'typed' });

		api.databasesservice.createRows.call.mockResolvedValue([wire([])]);
		await calls.create(null, [{ id: 'n1', title: 'T', icon: null, values: new Map([['x', { number: 1 }]]) }]);
		expect(api.databasesservice.createRows.call).toHaveBeenLastCalledWith({
			database_id: 'db',
			after_id: undefined,
			rows: [{ id: 'n1', title: 'T', icon: undefined, values: [{ property_id: 'x', number: 1 }] }]
		});

		await calls.trash('r1');
		expect(api.pagesservice.delete.call).toHaveBeenLastCalledWith({ id: 'r1' });
		await calls.restore('r1');
		expect(api.pagesservice.restore.call).toHaveBeenLastCalledWith({ id: 'r1' });
		api.pagesservice.createCopy.call.mockResolvedValue({ id: 'copy' });
		expect(await calls.copy('r1')).toBe('copy');
		api.pagesservice.setPlace.call.mockResolvedValue({ position: 'a5' });
		expect(await calls.place('r1', 'r0')).toBe('a5');
		expect(api.pagesservice.setPlace.call).toHaveBeenLastCalledWith({ id: 'r1', parent_id: 'db', after_id: 'r0' });
	});
});

describe('rowCalls', () => {
	const input = (i: number, text = '') => ({ id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, title: `r${i}`, values: text === '' ? [] : [{ property_id: 'p', text }] });

	it('cuts rows into calls of at most 200, in order', () => {
		// Mutation: more than 200 rows a call, a call of none, rows out of their order.
		const rows = Array.from({ length: 401 }, (_, i) => input(i));
		const calls = rowCalls(rows, (r) => r);
		expect(calls.map((c) => c.length)).toEqual([ROWS_PER_CALL, ROWS_PER_CALL, 1]);
		expect(calls.flat()).toEqual(rows);
	});

	it('cuts by the server’s body limit, each call’s body within it with its ids as long as drawn ones', () => {
		// Mutation: the bytes unmeasured (200 long rows in one call, refused whole), the envelope or the comma between
		// rows not counted, a row past the limit alone dropped or making an empty call before it.
		const text = 'w'.repeat(15_000);
		const rows = Array.from({ length: 200 }, (_, i) => input(i, text));
		const calls = rowCalls(rows, (r) => r);
		expect(calls.length).toBeGreaterThan(1);
		expect(calls.flat()).toEqual(rows);
		for (const call of calls) {
			const body = { database_id: '0'.repeat(36), after_id: '0'.repeat(36), rows: call };
			expect(jsonBytes(body)).toBeLessThanOrEqual(BODY_MAX_BYTES);
		}
		const huge = input(9, 'x'.repeat(BODY_MAX_BYTES));
		expect(rowCalls([input(1), huge, input(2)], (r) => r).map((c) => c.map((r) => r.title))).toEqual([['r1'], ['r9'], ['r2']]);
	});
});
