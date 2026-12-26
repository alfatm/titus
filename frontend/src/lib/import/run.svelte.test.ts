/**
 * Making an import's pages (client project: the editor's sanitiser needs a DOM), against fake deps: the order and place
 * of every page, the one request sent again after a lost answer, the write never sent twice blindly, the files
 * uploaded one at a time, and the rule that nothing is dropped unsaid. Each test names in a comment the mutation it
 * catches.
 */
import { describe, expect, it } from 'vitest';

import type {
	DatabaseCreateInput,
	DatabaseRowsCreateInput,
	PageBlocksCreateInput,
	PageFilledCreateInput,
	RowValuesSetInput
} from '#lib/api/generated';
import { RpcError } from '#lib/api/generated';
import type { Property } from '#lib/database/types';
import { pasteTooLarge, PASTE_MAX_BYTES } from '#lib/editor/paste-blocks';
import type { NewBlock } from '#lib/editor/model/schema';
import { fileRef, mentionHtml, pageRef } from './links';
import type { ImportOutcome, RunDeps } from './run';
import { BODY_MAX_BYTES } from '#lib/database/rows-api';
import { RETRY_WAITS, runImport, splitParts, wireBlocks } from './run';
import type { ImportFile, ImportPage, ImportPlan, ImportRow } from './types';

const page = (key: string, parent: string | null, blocks: NewBlock[] = [], title = key): ImportPage => ({
	key,
	parent,
	title,
	icon: null,
	tags: [],
	blocks
});

const para = (html: string): NewBlock => ({ type: 'p', indent: 0, html });

const file = (path: string, size = 3): ImportFile => ({ path, size, bytes: async () => new Uint8Array(size) });

const plan = (pages: ImportPage[], files: ImportFile[] = [], skipped: ImportPlan['skipped'] = []): ImportPlan => ({
	pages,
	files: new Map(files.map((f) => [f.path, f])),
	skipped
});

const offline = (): TypeError => new TypeError('Failed to fetch');
const refused = (code: string): RpcError => new RpcError(400, [{ code, message: code } as never]);

/** A call that makes something, as the fake server got it. */
type Call = { filled: PageFilledCreateInput } | { database: DatabaseCreateInput } | { rows: DatabaseRowsCreateInput } | { values: RowValuesSetInput };

/** A fake server: the pages it made by id, every request in order, and hooks to fail a request. */
function server(over: Partial<RunDeps> = {}) {
	const filled: PageFilledCreateInput[] = [];
	const calls: Call[] = [];
	const appended: PageBlocksCreateInput[] = [];
	const uploads: string[] = [];
	const waits: number[] = [];
	const held = new Map<string, number>();
	let n = 0;
	let uploading = 0;
	let mostAtOnce = 0;
	const deps: RunDeps = {
		createFilled: async (input) => {
			filled.push(input);
			calls.push({ filled: input });
			held.set(input.id, input.blocks.length);
		},
		createBlocks: async (input) => {
			appended.push(input);
			held.set(input.id, (held.get(input.id) ?? 0) + input.blocks.length);
			return { count: input.blocks.length };
		},
		createDatabase: async (input) => {
			calls.push({ database: input });
		},
		createRows: async (input) => {
			calls.push({ rows: input });
		},
		setValues: async (input) => {
			calls.push({ values: input });
		},
		upload: async (body) => {
			uploading += 1;
			mostAtOnce = Math.max(mostAtOnce, uploading);
			await new Promise((resolve) => setTimeout(resolve, 1));
			uploading -= 1;
			uploads.push(body.name);
			return { src: `asset:${body.name}`, size: body.size, mediaType: '' };
		},
		uploadLimit: async () => 100,
		blockCount: async (id) => held.get(id) ?? 0,
		newId: () => `id-${++n}`,
		wait: async (ms) => {
			waits.push(ms);
		},
		...over
	};
	return { deps, filled, appended, uploads, waits, held, calls, mostAtOnce: () => mostAtOnce };
}

const options = (p: ImportPlan, signal = new AbortController().signal) => ({
	plan: p,
	parentId: 'dest',
	afterId: 'last-child',
	rootTitle: 'Import x, today',
	signal,
	progress: () => {}
});

describe('runImport', () => {
	it('makes several top pages under one new page at the place asked, parents first, each after its sibling', async () => {
		// catches: `afterId` left absent for a later sibling (the server puts it first: the order reversed); the
		// import's own page not made, or not at the destination after its last child; a page under the wrong parent
		const s = server();
		const out = await runImport(options(plan([page('A', null), page('A/a1', 'A'), page('A/a2', 'A'), page('B', null)])), s.deps);
		const root = s.filled[0];
		expect(root).toMatchObject({ parent_id: 'dest', after_id: 'last-child', title: 'Import x, today', blocks: [] });
		const by = new Map(s.filled.slice(1).map((f) => [f.title, f]));
		expect(by.get('A')).toMatchObject({ parent_id: root?.id, after_id: null });
		expect(by.get('A/a1')).toMatchObject({ parent_id: by.get('A')?.id, after_id: null });
		expect(by.get('A/a2')).toMatchObject({ parent_id: by.get('A')?.id, after_id: by.get('A/a1')?.id });
		expect(by.get('B')).toMatchObject({ parent_id: root?.id, after_id: by.get('A')?.id });
		expect(out).toEqual<ImportOutcome>({ end: 'done', top: root?.id ?? null, made: 4, total: 4, problems: [] });
	});

	it('makes a single top page alone at the place asked, with no page around it', async () => {
		// catches: the import's own page made around one page (a page too many to take back)
		const s = server();
		const out = await runImport(options(plan([page('Only', null), page('Only/sub', 'Only')])), s.deps);
		expect(s.filled.map((f) => f.title)).toEqual(['Only', 'Only/sub']);
		expect(s.filled[0]).toMatchObject({ parent_id: 'dest', after_id: 'last-child' });
		expect(out.top).toBe(s.filled[0]?.id);
	});

	it('writes a link to an imported page with the id drawn before either was made', async () => {
		// catches: a mention left naming the page's key, or dropped because its page was not made yet
		const s = server();
		const first = page('A', null, [para(`see ${mentionHtml('B', 'B')}`), { type: 'page', indent: 0, html: '', page: pageRef('B') }]);
		await runImport(options(plan([first, page('B', null)])), s.deps);
		const b = s.filled.find((f) => f.title === 'B');
		const a = s.filled.find((f) => f.title === 'A');
		expect(a?.blocks[0]?.html).toBe(`see <a href="#p/${b?.id}" data-page="${b?.id}">B</a>`);
		expect(a?.blocks[1]).toMatchObject({ type: 'page', page: b?.id });
	});

	it('sends a page again with the same id while the network loses it, and counts it once', async () => {
		// catches: a fresh id drawn for each try (two pages made), or no second try at all
		let calls = 0;
		const s = server();
		const make = s.deps.createFilled;
		s.deps.createFilled = async (input) => {
			calls += 1;
			if (calls === 1) {
				await make(input);
				throw offline(); // made, the answer lost
			}
			await make(input);
		};
		const out = await runImport(options(plan([page('A', null)])), s.deps);
		expect(s.filled.map((f) => f.id)).toEqual(['id-1', 'id-1']);
		expect(s.waits).toEqual([RETRY_WAITS[0]]);
		expect(out).toMatchObject({ end: 'done', made: 1 });
	});

	it('takes `page_exists` answered to a page sent again as the page its first sending made', async () => {
		// catches: the page the run itself made named as refused, and every page under it left unmade
		let calls = 0;
		const s = server();
		const make = s.deps.createFilled;
		s.deps.createFilled = async (input) => {
			calls += 1;
			if (calls === 1) {
				await make(input);
				throw offline();
			}
			if (calls === 2) throw refused('page_exists');
			await make(input);
		};
		const out = await runImport(options(plan([page('A', null), page('A/x', 'A')])), s.deps);
		expect(out).toMatchObject({ end: 'done', made: 2, problems: [] });
		expect(s.filled.at(-1)).toMatchObject({ title: 'A/x', parent_id: 'id-1' });
	});

	it('names `page_exists` answered to a first sending as a refusal', async () => {
		// catches: another member's page under that id taken as made, and pages written under it
		const s = server();
		s.deps.createFilled = async () => {
			throw refused('page_exists');
		};
		const out = await runImport(options(plan([page('A', null), page('A/x', 'A')])), s.deps);
		expect(out.problems).toEqual([
			{ path: 'A', why: 'refused', code: 'page_exists' },
			{ path: 'A/x', why: 'no_parent' }
		]);
	});

	it('stops when the network stays lost, keeping what stands and naming every page not made', async () => {
		// catches: endless tries; what was made taken back; the pages not reached left unsaid
		const s = server();
		const make = s.deps.createFilled;
		s.deps.createFilled = async (input) => {
			if (input.title === 'B') throw offline();
			await make(input);
		};
		const out = await runImport(options(plan([page('A', null), page('B', null), page('C', null)])), s.deps);
		expect(s.waits).toEqual([...RETRY_WAITS]);
		expect(out).toMatchObject({ end: 'stopped', stop: 'offline', made: 1 });
		expect(out.top).toBe(s.filled[0]?.id);
		expect(out.problems).toEqual([
			{ path: 'B', why: 'not_made' },
			{ path: 'C', why: 'not_made' }
		]);
	});

	it('names a refused page and every page under it, never made elsewhere, and goes on with the rest', async () => {
		// catches: a child made under another parent (or at the top) when its own was refused; a refusal ending the
		// run; the next sibling placed after the refused page that does not stand
		const s = server();
		const make = s.deps.createFilled;
		s.deps.createFilled = async (input) => {
			if (input.title === 'B') throw refused('block_invalid');
			await make(input);
		};
		const pages = [page('A', null), page('B', null), page('B/b1', 'B'), page('C', null)];
		const out = await runImport(options(plan(pages)), s.deps);
		expect(s.filled.map((f) => f.title)).toEqual(['Import x, today', 'A', 'C']);
		expect(s.filled[2]?.after_id).toBe(s.filled[1]?.id);
		expect(out.problems).toEqual([
			{ path: 'B', why: 'refused', code: 'block_invalid' },
			{ path: 'B/b1', why: 'no_parent' }
		]);
		expect(out).toMatchObject({ end: 'done', made: 2, total: 4 });
	});

	it('names one page the server keeps failing on, or this tab cannot write out, and makes the rest', async () => {
		// catches: a repeated `500` to one page taken for a lost network, which stops the whole import; an error thrown while
		// a page is written out ending the run, its outcome saying that nothing was made
		const s = server();
		const make = s.deps.createFilled;
		s.deps.createFilled = async (input) => {
			if (input.title === 'B') throw new RpcError(500, [{ code: 'internal_error', message: '' } as never]);
			await make(input);
		};
		const broken = {
			type: 'p',
			indent: 0,
			get html(): string {
				throw new RangeError('no such text');
			}
		} as NewBlock;
		const out = await runImport(options(plan([page('A', null), page('B', null), page('C', null, [broken]), page('D', null)])), s.deps);
		expect(out).toMatchObject({ end: 'done', made: 2, top: 'id-5' });
		expect(out.problems).toEqual([
			{ path: 'B', why: 'refused', code: 'internal_error' },
			{ path: 'C', why: 'refused', code: 'RangeError' }
		]);
		expect(s.filled.map((f) => f.title)).toEqual(['Import x, today', 'A', 'D']);
	});

	it('stops when the place a top page goes to is gone', async () => {
		// catches: every page tried under a trashed destination, or the run ending as done
		const s = server();
		s.deps.createFilled = async () => {
			throw refused('page_trashed');
		};
		const out = await runImport(options(plan([page('A', null)])), s.deps);
		expect(out).toMatchObject({ end: 'stopped', stop: 'gone', made: 0, top: null });
		expect(out.problems).toEqual([{ path: 'A', why: 'not_made' }]);
	});

	it('writes a page past one update as its first part, then the rest in order, each part within one update', async () => {
		// catches: the whole page sent at once (refused `blocks_too_large`); a part dropped or sent out of order
		const big = Array.from({ length: 6 }, (_, i) => para(`${i}:${'w'.repeat(Math.floor(PASTE_MAX_BYTES / 3))}`));
		const s = server();
		const out = await runImport(options(plan([page('Big', null, big)])), s.deps);
		const parts = [s.filled[0]?.blocks ?? [], ...s.appended.map((a) => a.blocks)];
		expect(parts.length).toBeGreaterThan(1);
		expect(parts.flat().map((b) => b.html.split(':')[0])).toEqual(['0', '1', '2', '3', '4', '5']);
		for (const part of parts) expect(pasteTooLarge(part as NewBlock[])).toBe(false);
		expect(s.appended.every((a) => a.id === s.filled[0]?.id)).toBe(true);
		expect(out).toMatchObject({ end: 'done', made: 1, problems: [] });
	});

	it('never sends a further part twice blindly: read back, it goes on when it landed and sends again when not', async () => {
		// catches: a lost answer sent again unread (the part written twice), or not sent again when it never landed
		const big = Array.from({ length: 4 }, (_, i) => para(`${i}:${'w'.repeat(Math.floor(PASTE_MAX_BYTES / 2.5))}`));
		const s = server();
		const write = s.deps.createBlocks;
		let calls = 0;
		s.deps.createBlocks = async (input) => {
			calls += 1;
			if (calls === 1) {
				await write(input);
				throw offline(); // landed, the answer lost
			}
			if (calls === 2) throw offline(); // never landed
			return write(input);
		};
		const out = await runImport(options(plan([page('Big', null, big)])), s.deps);
		const written = [s.filled[0]?.blocks ?? [], ...s.appended.map((a) => a.blocks)].flat();
		expect(written.map((b) => b.html.split(':')[0])).toEqual(['0', '1', '2', '3']);
		expect(out).toMatchObject({ end: 'done', problems: [] });
	});

	it('stops and names the page as perhaps cut short when the read back cannot tell', async () => {
		// catches: the part sent again over a page someone else changed meanwhile, or the doubt left unsaid
		const big = Array.from({ length: 3 }, (_, i) => para(`${i}:${'w'.repeat(Math.floor(PASTE_MAX_BYTES / 2.5))}`));
		const s = server();
		s.deps.createBlocks = async () => {
			throw offline();
		};
		s.deps.blockCount = async () => 99;
		const out = await runImport(options(plan([page('Big', null, big), page('Next', null)])), s.deps);
		expect(out).toMatchObject({ end: 'stopped', stop: 'unsure' });
		expect(out.problems).toEqual([
			{ path: 'Big', why: 'maybe_cut_short' },
			{ path: 'Next', why: 'not_made' }
		]);
	});

	it('uploads one file at a time; one past the limit or refused is named, its page made with its name in place', async () => {
		// catches: uploads run all at once (every file's bytes held together); a file past the limit sent or dropped
		// unsaid; a page whose file failed left unmade, or showing a placeholder
		const s = server();
		const upload = s.deps.upload;
		s.deps.upload = async (body) => {
			if (body.name === 'bad.png') throw refused('asset_too_large');
			return upload(body);
		};
		const blocks: NewBlock[] = ['a.png', 'b.png', 'big.png', 'bad.png'].map((p) => ({ type: 'image', indent: 0, src: fileRef(p), name: p }));
		const files = [file('a.png'), file('b.png'), file('big.png', 500), file('bad.png')];
		const out = await runImport(options(plan([page('P', null, blocks)], files)), s.deps);
		expect(s.uploads).toEqual(['a.png', 'b.png']);
		expect(s.mostAtOnce()).toBe(1);
		expect(s.filled[0]?.blocks.map((b) => [b.type, b.src ?? b.html])).toEqual([
			['image', 'asset:a.png'],
			['image', 'asset:b.png'],
			['p', 'big.png'],
			['p', 'bad.png']
		]);
		expect(out.problems).toEqual([
			{ path: 'big.png', why: 'upload_too_large' },
			{ path: 'bad.png', why: 'upload_failed', code: 'asset_too_large' }
		]);
	});

	it('names everything reading left out first', async () => {
		// catches: the reader's skipped files missing from the outcome
		const s = server();
		const out = await runImport(options(plan([page('A', null)], [], [{ path: 'x.exe', why: 'type' }])), s.deps);
		expect(out.problems).toEqual([{ path: 'x.exe', why: 'type' }]);
	});

	it('ends a cancelled run after the page under way, keeping it and naming the rest', async () => {
		// catches: a cancel that sends further pages, or ends in the middle of a page; the pages left unsaid
		const s = server();
		const stop = new AbortController();
		const make = s.deps.createFilled;
		s.deps.createFilled = async (input) => {
			await make(input);
			if (input.title === 'A') stop.abort();
		};
		const out = await runImport(options(plan([page('A', null), page('A/x', 'A')]), stop.signal), s.deps);
		expect(s.filled.map((f) => f.title)).toEqual(['A']);
		expect(out).toMatchObject({ end: 'cancelled', made: 1, top: s.filled[0]?.id });
		expect(out.problems).toEqual([{ path: 'A/x', why: 'not_made' }]);
	});
});

const KIND: Property = { id: 'p1', name: 'Kind', type: 'select', options: [{ id: 'o1', name: 'A', color: 'red' }] };

/** A table of the import: a database of one select, its rows. */
const table = (key: string, rows: ImportRow[], parent: string | null = null): ImportPage => ({
	...page(key, parent),
	database: { titleName: 'Name', properties: [KIND], rows }
});

/** A row: its page's key, or none; its value of `Kind`. */
const row = (title: string, pageKey: string | null = null): ImportRow => ({ page: pageKey, title, values: new Map([['p1', { options: ['o1'] }]]) });

const rows = (n: number, from = 0): ImportRow[] => Array.from({ length: n }, (_, i) => row(`r${from + i}`));

/** What the fake server was asked to make, by kind, in order. */
const kinds = (calls: Call[]): string[] =>
	calls.map((c) => ('filled' in c ? `page ${c.filled.title}` : 'database' in c ? 'database' : 'rows' in c ? `rows ${c.rows.rows.length}` : `values ${c.values.id}`));

describe('runImport: a table as a database', () => {
	it('makes the database, then its rows in order: calls of rows between the rows that are pages, each after the last row made', async () => {
		// catches: rows made before their database, or a row's page before the rows ahead of it; a call of rows not placed
		// after the last row made (the server puts it first); more than 200 rows a call; a row's values not set, or set
		// before its page is made; the database made with views or tags the server refuses, or without its title column's
		// name; rows not counted as pages
		const s = server();
		const pages = [table('T', [...rows(250), row('P', 'T/P'), ...rows(3, 250)]), page('T/P', 'T'), page('T/P/sub', 'T/P')];
		const out = await runImport(options(plan(pages)), s.deps);
		expect(kinds(s.calls)).toEqual(['database', 'rows 200', 'rows 50', 'page T/P', 'values id-2', 'rows 3', 'page T/P/sub']);
		const [database, first, second, made, values, third, sub] = s.calls;
		expect(database).toEqual({
			database: { id: 'id-1', parent_id: 'dest', after_id: 'last-child', title: 'T', icon: null, title_name: 'Name', properties: [{ id: 'p1', name: 'Kind', type: 'select', options: [{ id: 'o1', name: 'A', color: 'red' }] }], views: [] }
		});
		expect(first).toMatchObject({ rows: { database_id: 'id-1', after_id: null } });
		expect(second).toMatchObject({ rows: { database_id: 'id-1', after_id: 'id-203' } });
		expect(made).toMatchObject({ filled: { id: 'id-2', parent_id: 'id-1', after_id: 'id-253' } });
		expect(values).toEqual({ values: { id: 'id-2', values: [{ property_id: 'p1', options: ['o1'] }] } });
		expect(third).toMatchObject({ rows: { after_id: 'id-2', rows: [{ id: 'id-254', title: 'r250', values: [{ property_id: 'p1', options: ['o1'] }] }, {}, {}] } });
		expect(sub).toMatchObject({ filled: { id: 'id-3', parent_id: 'id-2', after_id: null } });
		expect(out).toEqual<ImportOutcome>({ end: 'done', top: 'id-1', made: 256, total: 256, problems: [] });
	});

	it('sends the database, a call of rows and the values again with the same ids after a lost answer', async () => {
		// catches: a fresh id drawn for a second sending (a second database, or rows made twice); a lost answer taken as a
		// refusal, or as the end of the run
		const s = server();
		const lose = <T>(send: (input: T) => Promise<unknown>) => {
			let calls = 0;
			return async (input: T) => {
				calls += 1;
				await send(input);
				if (calls === 1) throw offline(); // made, the answer lost
			};
		};
		s.deps.createDatabase = lose(s.deps.createDatabase);
		s.deps.createRows = lose(s.deps.createRows);
		s.deps.setValues = lose(s.deps.setValues);
		const out = await runImport(options(plan([table('T', [row('a'), row('P', 'T/P')]), page('T/P', 'T')])), s.deps);
		expect(kinds(s.calls)).toEqual(['database', 'database', 'rows 1', 'rows 1', 'page T/P', 'values id-2', 'values id-2']);
		expect(s.calls[0]).toEqual(s.calls[1]);
		expect(s.calls[2]).toEqual(s.calls[3]);
		expect(s.waits).toEqual([RETRY_WAITS[0], RETRY_WAITS[0], RETRY_WAITS[0]]);
		expect(out).toMatchObject({ end: 'done', made: 3, problems: [] });
	});

	it('names a refused call of rows with how many it cost and goes on; `database_full` ends the table, every row counted', async () => {
		// catches: a refused call ending the run, or its rows unsaid; the next call placed after rows never made; rows sent
		// into a full database; rows after it, or its row pages and theirs, left unsaid or counted once a row
		const s = server();
		let sent = 0;
		s.deps.createRows = async (input) => {
			s.calls.push({ rows: input });
			sent += 1;
			if (sent === 1) throw refused('value_invalid');
			if (sent === 3) throw refused('database_full');
		};
		const pages = [table('T', [...rows(450), row('P', 'T/P'), ...rows(10, 450)]), page('T/P', 'T'), page('T/P/S', 'T/P')];
		const out = await runImport(options(plan(pages)), s.deps);
		expect(kinds(s.calls)).toEqual(['database', 'rows 200', 'rows 200', 'rows 50']);
		expect(s.calls[2]).toMatchObject({ rows: { after_id: null } });
		expect(s.calls[3]).toMatchObject({ rows: { after_id: 'id-403' } });
		expect(out.problems).toEqual([
			{ path: 'T', why: 'rows_refused', code: 'value_invalid', count: 200 },
			{ path: 'T', why: 'rows_refused', code: 'database_full', count: 60 },
			{ path: 'T/P', why: 'refused', code: 'database_full' },
			{ path: 'T/P/S', why: 'no_parent' }
		]);
		expect(out).toMatchObject({ end: 'done', made: 201, total: 463 });
	});

	it("names a row whose values are refused and makes the rest; a refused database's rows go with it", async () => {
		// catches: a refused `setValues` ending the run, or the row's page then left out; rows sent into a database that was
		// not made, or left unsaid
		const s = server();
		s.deps.setValues = async () => {
			throw refused('value_invalid');
		};
		const make = s.deps.createDatabase;
		s.deps.createDatabase = async (input) => {
			if (input.title === 'U') throw refused('database_invalid');
			await make(input);
		};
		const pages = [table('T', [row('P', 'T/P'), row('a')]), page('T/P', 'T'), table('U', [...rows(2), row('Q', 'U/Q'), row('b')]), page('U/Q', 'U')];
		const out = await runImport(options(plan(pages)), s.deps);
		expect(kinds(s.calls)).toEqual(['page Import x, today', 'database', 'page T/P', 'rows 1']);
		expect(out.problems).toEqual([
			{ path: 'T/P', why: 'values_refused', code: 'value_invalid' },
			{ path: 'U', why: 'refused', code: 'database_invalid' },
			{ path: 'U', why: 'rows_no_parent', count: 2 },
			{ path: 'U/Q', why: 'no_parent' },
			{ path: 'U', why: 'rows_no_parent', count: 1 }
		]);
		expect(out).toMatchObject({ end: 'done', made: 3, total: 8 });
	});

	it('ends a cancelled run after the call under way, naming the rows not made in one line', async () => {
		// catches: a cancel that waits for the whole table, or sends the next call; the rows left unsaid, or one line a row
		const s = server();
		const stop = new AbortController();
		s.deps.createRows = async (input) => {
			s.calls.push({ rows: input });
			stop.abort();
		};
		const out = await runImport(options(plan([table('T', rows(500)), page('B', null)]), stop.signal), s.deps);
		expect(kinds(s.calls)).toEqual(['page Import x, today', 'database', 'rows 200']);
		expect(out).toMatchObject({ end: 'cancelled', made: 201, total: 502 });
		expect(out.problems).toEqual([
			{ path: 'T', why: 'rows_not_made', count: 300 },
			{ path: 'B', why: 'not_made' }
		]);
	});

	it('makes 10 000 rows in 50 calls, and cuts the calls by the server’s body limit', async () => {
		// catches: a call per row; more than 200 rows a call; a call past the body limit (refused whole)
		const s = server();
		await runImport(options(plan([table('T', rows(10_000))])), s.deps);
		const calls = s.calls.flatMap((c) => ('rows' in c ? [c.rows] : []));
		expect(calls.length).toBe(50);
		expect(calls.every((c) => c.rows.length === 200)).toBe(true);
		const heavy = s.calls.length;
		const text = 'w'.repeat(15_000);
		const big = Array.from({ length: 300 }, (_, i): ImportRow => ({ page: null, title: `h${i}`, values: new Map([['t', { text }]]) }));
		await runImport(options(plan([table('H', big)])), s.deps);
		const cut = s.calls.slice(heavy).flatMap((c) => ('rows' in c ? [c.rows] : []));
		const bytes = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).length;
		expect(cut.map((c) => c.rows.length).reduce((a, b) => a + b, 0)).toBe(300);
		expect(cut.length).toBe(3);
		for (const c of cut) expect(bytes(c)).toBeLessThanOrEqual(BODY_MAX_BYTES);
		expect(cut.flatMap((c) => c.rows.map((r) => r.title))).toEqual(big.map((r) => r.title));
	});
});


describe('splitParts', () => {
	it('keeps blocks that fit in one part and cuts only where one update would pass', () => {
		// catches: every block sent alone (one request a block), or a part past one update
		const small = [para('a'), para('b')];
		expect(splitParts(small)).toEqual([small]);
		const big = Array.from({ length: 5 }, (_, i) => para(`${i}${'w'.repeat(Math.floor(PASTE_MAX_BYTES / 2.2))}`));
		const parts = splitParts(big);
		expect(parts.flat()).toEqual(big);
		expect(parts.map((p) => p.length)).toEqual([2, 2, 1]);
	});
});

describe('wireBlocks', () => {
	it('writes blocks as the editor stores them, each at its own depth', () => {
		// catches: a code block's text sent unescaped as html; the depths shifted by the first block's
		const out = wireBlocks([{ type: 'bullet', indent: 2, html: 'x' }, { type: 'code', indent: 0, text: 'a < b' }]);
		expect(out.map((b) => [b.type, b.indent, b.html])).toEqual([
			['bullet', 2, 'x'],
			['code', 0, 'a &lt; b']
		]);
	});
});
