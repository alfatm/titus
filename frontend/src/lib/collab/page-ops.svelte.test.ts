/**
 * The client project (see `vitest.config.ts`): the live page's `PageOps` over a stubbed `fetch`, as
 * `api/index.test.ts` stubs it — the client binds `globalThis.fetch` when built, so each call imports
 * `./page-ops` afresh over its own stub. The tree answer and the `createBlocks` envelope are the fake
 * server's; no real server is called. Each test names in a comment the mutation it catches.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { BlockData } from '#lib/editor/model/page';
import type { MentionTells } from './mention-tells';

function jsonResponse(body: unknown): Response {
	return { ok: true, status: 200, json: async () => body } as Response;
}

/** `livePageOps(openId, tells)` over a fresh client bound to `fetch`. */
async function opsOver(fetch: typeof globalThis.fetch, openId: string, tells?: Pick<MentionTells, 'tell'>) {
	vi.resetModules();
	vi.stubGlobal('fetch', fetch);
	const mod = await import('./page-ops');
	return mod.livePageOps(openId, tells);
}

/** A page id the input schema takes (it validates the id as a GUID before `fetch` is reached). */
const T = '5b7c1e2d-9a34-4f60-8d21-0e6b7c8d9a01';

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('livePageOps', () => {
	it('targets: every standing page but the open one, in the tree’s order, the parent’s title as hint', async () => {
		// Mutations caught: the open page offered; the order not the tree’s (a plain list of the answer
		// would give T, S, R here); the parent hint missing or taken from the wrong page.
		const pages = [
			{ id: 'S', parent_id: 'R', title: 'Child', position: 'a0' },
			{ id: 'T', parent_id: 'R', title: 'Other', position: 'a1' },
			{ id: 'R', title: 'Root', position: 'a', icon: '🌿' }
		];
		const ops = await opsOver(
			async (input) => {
				expect(String(input)).toBe('/v1/api/pages/tree');
				return jsonResponse({ data: pages });
			},
			'S'
		);
		expect(await ops.targets()).toEqual([
			{ id: 'R', title: 'Root', icon: '🌿', parentTitle: '' },
			{ id: 'T', title: 'Other', icon: null, parentTitle: 'Root' }
		]);
	});

	it('append reads the answer: the stored count, a gone refusal, a too-large refusal, a failed call', async () => {
		// Mutations caught: a refusal read as success; the page_trashed or blocks_too_large code read
		// as a plain failure; the title dropped on its way to the input.
		const blocks: BlockData[] = [{ type: 'p', indent: 0, html: 'X' }];
		let body: string = '';
		const stored = await opsOver(
			async (_input, init) => {
				expect(String(_input)).toBe('/v1/api/pages/page/blocks/create');
				body = String(init?.body);
				return jsonResponse({ data: { count: 2 } });
			},
			'S'
		);
		expect(await stored.append(T, blocks, 'A name')).toEqual({ ok: true, count: 2 });
		const sent = JSON.parse(body) as { id: string; title: string; blocks: BlockData[] };
		expect(sent.id).toBe(T);
		expect(sent.title).toBe('A name');
		expect(sent.blocks).toEqual(blocks);

		const trashed = await opsOver(
			async () => jsonResponse({ errors: [{ code: 'page_trashed', message: 'in the trash' }] }),
			'S'
		);
		expect(await trashed.append(T, blocks)).toEqual({ ok: false, reason: 'gone' });

		const missing = await opsOver(
			async () => jsonResponse({ errors: [{ code: 'not_found', message: 'no page' }] }),
			'S'
		);
		expect(await missing.append(T, blocks)).toEqual({ ok: false, reason: 'gone' });

		const large = await opsOver(
			async () => jsonResponse({ errors: [{ code: 'blocks_too_large', message: 'past the limit' }] }),
			'S'
		);
		expect(await large.append(T, blocks)).toEqual({ ok: false, reason: 'too-large' });

		const dropped = await opsOver(
			async () => {
				throw new TypeError('network down');
			},
			'S'
		);
		expect(await dropped.append(T, blocks)).toEqual({ ok: false, reason: 'failed' });
	});

	it('append sends a table block’s grid as the editor holds it', async () => {
		// Mutation caught: the generated schema stripping `table` (the SDL's `PageTableInput` not
		// regenerated), so *Move to* would land an empty table and remove the source.
		const table = {
			hrow: true,
			cols: [{}, { width: 200 }],
			rows: [{ cells: [{ html: '<b>a</b>' }, { html: 'b', color: 'red_bg' }] }]
		};
		let body = '';
		const ops = await opsOver(
			async (_input, init) => {
				body = String(init?.body);
				return jsonResponse({ data: { count: 1 } });
			},
			'S'
		);
		expect(await ops.append(T, [{ type: 'table', indent: 0, html: '', table }])).toEqual({ ok: true, count: 1 });
		const sent = JSON.parse(body) as { blocks: BlockData[] };
		expect(sent.blocks[0]?.table).toEqual(table);
	});

	it('append sends each moved block’s own page and id', async () => {
		// Mutations caught: the open page's id not sent; ids crossed; `from` sent for blocks written fresh.
		const O = '5b7c1e2d-9a34-4f60-8d21-0e6b7c8d9a0f';
		const bodies: string[] = [];
		const ops = await opsOver(async (_input, init) => {
			bodies.push(String(init?.body));
			return jsonResponse({ data: { count: 2 } });
		}, O);
		const blocks: BlockData[] = [
			{ type: 'p', indent: 0, html: 'one' },
			{ type: 'p', indent: 0, html: 'two' }
		];
		expect(await ops.append(T, blocks, undefined, ['x1', 'x2'])).toEqual({ ok: true, count: 2 });
		expect(await ops.append(T, blocks)).toEqual({ ok: true, count: 2 });
		const moved = JSON.parse(bodies[0] ?? '') as { blocks: Array<Record<string, unknown>> };
		expect(moved.blocks.map((block) => block.from)).toEqual([
			{ page_id: O, block_id: 'x1' },
			{ page_id: O, block_id: 'x2' }
		]);
		const fresh = JSON.parse(bodies[1] ?? '') as { blocks: Array<Record<string, unknown>> };
		expect(fresh.blocks.every((block) => !('from' in block))).toBe(true);
	});

	it('createChild: a new page under the open one, after its last child; a refused create answers null', async () => {
		// Mutations caught: the page made at the top level or first among its siblings.
		const O = '5b7c1e2d-9a34-4f60-8d21-0e6b7c8d9a01';
		const K1 = '5b7c1e2d-9a34-4f60-8d21-0e6b7c8d9a02';
		const K2 = '5b7c1e2d-9a34-4f60-8d21-0e6b7c8d9a03';
		const N = '5b7c1e2d-9a34-4f60-8d21-0e6b7c8d9a04';
		const pages = [
			{ id: O, title: 'Open', position: 'a' },
			{ id: K1, parent_id: O, title: 'First', position: 'a0' },
			{ id: K2, parent_id: O, title: 'Second', position: 'a1' }
		];
		let body = '';
		const ops = await opsOver(
			async (input, init) => {
				const url = String(input);
				if (url === '/v1/api/pages/tree') return jsonResponse({ data: pages });
				expect(url).toBe('/v1/api/pages/page/create');
				body = String(init?.body);
				return jsonResponse({ data: { id: N } });
			},
			O
		);
		expect(await ops.createChild()).toBe(N);
		expect(JSON.parse(body)).toEqual({ parent_id: O, after_id: K2 });

		const refused = await opsOver(
			async (input) => {
				if (String(input) === '/v1/api/pages/tree') return jsonResponse({ data: [] });
				return jsonResponse({ errors: [{ code: 'unauthorized', message: 'not a member' }] });
			},
			O
		);
		expect(await refused.createChild()).toBe(null);
	});

	it('createDatabase: a database of the kind asked under the open one, after its last child, with its first rows; a refused one answers null', async () => {
		// Mutations caught: the database made at the top level or first among its siblings; the kind dropped (a list made
		// as a table); the rows not made; a refused create answering an id.
		const O = '5b7c1e2d-9a34-4f60-8d21-0e6b7c8d9a01';
		const K1 = '5b7c1e2d-9a34-4f60-8d21-0e6b7c8d9a02';
		const pages = [
			{ id: O, title: 'Open', position: 'a' },
			{ id: K1, parent_id: O, title: 'First', position: 'a0' }
		];
		const bodies = new Map<string, Record<string, unknown>>();
		let made = '';
		const ops = await opsOver(
			async (input, init) => {
				const url = String(input);
				if (url === '/v1/api/pages/tree') return jsonResponse({ data: pages });
				const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
				bodies.set(url, body);
				if (url === '/v1/api/databases/database/create') {
					made = String(body.id);
					return jsonResponse({ data: { id: made, title: '', position: 'a1', database: true } });
				}
				expect(url).toBe('/v1/api/databases/rows/create');
				return jsonResponse({ data: [] });
			},
			O
		);
		expect(await ops.createDatabase('list')).toBe(made);
		const create = bodies.get('/v1/api/databases/database/create');
		expect(create).toMatchObject({ parent_id: O, after_id: K1, title: '' });
		expect(create?.views).toEqual([expect.objectContaining({ kind: 'list' })]);
		const rows = bodies.get('/v1/api/databases/rows/create');
		expect(rows?.database_id).toBe(made);
		expect(rows?.rows).toHaveLength(3);

		const refused = await opsOver(async (input) => {
			if (String(input) === '/v1/api/pages/tree') return jsonResponse({ data: [] });
			return jsonResponse({ errors: [{ code: 'database_invalid', message: 'no' }] });
		}, O);
		expect(await refused.createDatabase('board')).toBe(null);
	});

	it('pages marks a database, and only a database', async () => {
		// Mutation caught: the mark dropped (the linked view's picker would list nothing) or set on every page (it would
		// list ordinary pages as databases).
		const ops = await opsOver(
			async () =>
				jsonResponse({
					data: [
						{ id: 'R', title: 'Root', position: 'a' },
						{ id: 'D', parent_id: 'R', title: 'Tasks', position: 'a0', database: true }
					]
				}),
			T
		);
		await vi.waitFor(() => expect(ops.pages()).toBeDefined());
		expect(ops.pages()?.map((one) => [one.id, one.database, one.path])).toEqual([
			['R', undefined, ''],
			['D', true, 'Root']
		]);
	});

	it('pages: a tree that cannot be read wakes nobody, and is not asked again', async () => {
		// Mutations caught: the watcher woken by the read's start or its failure (every chip repainted for nothing); every
		// read of an empty cache starting a fetch (a failing server asked without end).
		let asked = 0;
		const ops = await opsOver(async () => {
			asked += 1;
			return jsonResponse({ errors: [{ code: 'internal_error', message: 'down' }] });
		}, T);
		let notices = 0;
		const stop = ops.watchPages(() => {
			notices += 1;
			if (notices < 50) ops.pages(); // a chip drawn again; capped, or the mutant would never end
		});
		expect(ops.pages()).toBeUndefined();
		await new Promise((resolve) => setTimeout(resolve, 100));
		ops.pages();
		stop();
		expect(notices).toBe(0);
		expect(asked).toBe(1);
	});

	it('watchPages wakes when the tree’s answer changed, not when the same answer comes again', async () => {
		// Mutation caught: every event of the tree query waking the chips and an open mention menu (a refetch bringing the
		// same pages, an observer joining, a read starting).
		let title = 'One';
		let asked = 0;
		const ops = await opsOver(async () => {
			asked += 1;
			return jsonResponse({ data: [{ id: 'R', title, position: 'a' }] });
		}, T);
		const { queryClient } = await import('#lib/api/query-client');
		const { api } = await import('#lib/api');
		const fetchTree = () => queryClient.fetchQuery({ ...api.pagesservice.tree.queryOptions(), staleTime: 0 });
		let notices = 0;
		const stop = ops.watchPages(() => {
			notices += 1;
		});
		expect(ops.pages()).toBeUndefined();
		await vi.waitFor(() => expect(ops.pages()).toBeDefined());
		expect(notices).toBe(1);
		await fetchTree();
		expect(asked).toBe(2);
		expect(notices).toBe(1);
		title = 'Two';
		await fetchTree();
		expect(notices).toBe(2);
		expect(ops.pages()?.[0]?.title).toBe('Two');
		stop();
	});

	it('trail reads the cached tree: the ancestors root first, then the page, each with its path', async () => {
		// Mutations caught: a fetch per read (every breadcrumb drawn would ask the server); the order reversed; a
		// crumb's path taken from the wrong crumbs; a page the tree lacks answered as undefined (a breadcrumb would wait
		// for ever) or as a path; no answer read as an empty trail.
		let asked = 0;
		const pages = [
			{ id: 'C', parent_id: 'B', title: 'Leaf', position: 'a', icon: '🍃' },
			{ id: 'X', title: 'Other', position: 'b' },
			{ id: 'B', parent_id: 'R', title: 'Branch', position: 'a' },
			{ id: 'R', title: 'Root', position: 'a', icon: '🌿' }
		];
		const ops = await opsOver(async (input) => {
			expect(String(input)).toBe('/v1/api/pages/tree');
			asked += 1;
			return jsonResponse({ data: pages });
		}, T);
		expect(ops.trail?.('C')).toBeUndefined();
		await vi.waitFor(() => expect(ops.trail?.('C')).toBeDefined());
		expect(ops.trail?.('C')).toEqual([
			{ id: 'R', title: 'Root', icon: '🌿', path: '' },
			{ id: 'B', title: 'Branch', icon: null, path: 'Root' },
			{ id: 'C', title: 'Leaf', icon: '🍃', path: 'Root / Branch' }
		]);
		expect(ops.trail?.('X')).toEqual([{ id: 'X', title: 'Other', icon: null, path: '' }]);
		expect(ops.trail?.('gone')).toEqual([]);
		expect(asked).toBe(1);
	});

	it('a row of a database: `page` and `trail` from `places`, a template’s page gone, no database to move to', async () => {
		// Mutations caught: a database offered to *Move to* (the server refuses blocks there); a row read as gone (the
		// tree stops at its database); its trail drawn without the database; a template's page named on an ordinary
		// page; `places` asked before the tree and the templates answered, or asked twice for one row.
		const R = '6c8d2f3e-0b45-4a71-9e32-1f7c8d9eab12';
		const tree = [
			{ id: 'D', title: 'Tasks', position: 'a', database: true },
			{ id: 'P', title: 'Plain', position: 'b' }
		];
		const templates = [{ id: 'TP', title: 'Tpl', position: 'a', template: true }];
		const asked: unknown[] = [];
		const ops = await opsOver(async (input, init) => {
			const url = String(input);
			if (url.endsWith('/api/pages/places')) {
				asked.push(JSON.parse(String(init?.body)));
				const row = { id: R, parent_id: 'D', title: 'Row', position: 'a', icon: '📌' };
				return jsonResponse({ data: [{ page: row, standing: true, above: [tree[0]] }] });
			}
			return jsonResponse({ data: url.endsWith('/api/pages/templates') ? templates : tree });
		}, T);
		expect((await ops.targets()).map((one) => one.id)).toEqual(['P']);
		expect(ops.page?.(R)).toBeUndefined();
		await vi.waitFor(() => expect(ops.page?.(R)).toEqual({ id: R, title: 'Row', icon: '📌', path: 'Tasks' }));
		expect(ops.trail?.(R)).toEqual([
			{ id: 'D', title: 'Tasks', icon: null, path: '' },
			{ id: R, title: 'Row', icon: '📌', path: 'Tasks' }
		]);
		expect(ops.page?.('TP')).toBeNull();
		expect(asked).toEqual([{ ids: [R] }]);
	});

	it('the member list wakes the chips’ watcher', async () => {
		// Mutations caught: `watchPages` deaf to the member list's answer (a chip would keep its stored name until the
		// tree answered again); `people()` not mapping the answer (the e-mail left undefined, the order changed); the
		// member list asked again on every read of a fresh answer.
		const A = '5b7c1e2d-9a34-4f60-8d21-0e6b7c8d9a11';
		const B = '5b7c1e2d-9a34-4f60-8d21-0e6b7c8d9a12';
		const urls: string[] = [];
		const ops = await opsOver(async (input) => {
			urls.push(String(input));
			return jsonResponse({
				data: [
					{ id: B, name: 'Bob', email: 'bob@x.y', picture_url: null },
					{ id: A, name: 'Ann' }
				]
			});
		}, T);
		let woke = false;
		const stop = ops.watchPages(() => {
			if (ops.people?.() !== undefined) woke = true;
		});
		expect(ops.people?.()).toBeUndefined();
		await vi.waitFor(() => expect(woke).toBe(true));
		stop();
		expect(ops.people?.()).toEqual([
			{ id: B, name: 'Bob', email: 'bob@x.y' },
			{ id: A, name: 'Ann', email: null }
		]);
		expect(urls).toEqual(['/v1/api/members/list']);
	});

	it('block chips ask `resolveBlocks` over the wire with each page and block id, and draw its answers', async () => {
		// Mutations caught: the refs sent in the cache's own shape (`pageId`/`blockId`, which the server's input
		// refuses) or with the two ids swapped; the answer not handed back to the chips (they stay undrawn);
		// `gone` drawn as a live block.
		const B = '5b7c1e2d-9a34-4f60-8d21-0e6b7c8d9a21';
		const sent: Array<{ url: string; body: unknown }> = [];
		const ops = await opsOver(async (input, init) => {
			const body = JSON.parse(String(init?.body)) as { refs: Array<{ page_id: string; block_id: string }> };
			sent.push({ url: String(input), body });
			return jsonResponse({
				data: body.refs.map((ref) => ({
					...ref,
					current_page_id: ref.page_id,
					current_block_id: ref.block_id,
					state: ref.block_id === 'b-gone' ? 'gone' : 'live',
					text: ref.block_id === 'b-gone' ? '' : 'the words there'
				}))
			});
		}, T);
		let woke = 0;
		const stop = ops.watchBlocks?.(() => (woke += 1));
		expect(ops.block?.(B, 'b-1')).toBeUndefined();
		expect(ops.block?.(T, 'b-gone')).toBeUndefined();
		await vi.waitFor(() => expect(woke).toBeGreaterThan(0));
		stop?.();
		expect(sent).toEqual([
			{ url: '/v1/api/pages/blocks', body: { refs: [{ page_id: B, block_id: 'b-1' }, { page_id: T, block_id: 'b-gone' }] } }
		]);
		expect(ops.block?.(B, 'b-1')).toEqual({ state: 'live', text: 'the words there' });
		expect(ops.block?.(T, 'b-gone')).toEqual({ state: 'missing', text: '' });
	});

	it('tellNamed hands the pick on', async () => {
		// Mutations caught: the block or the member changed on the way (a cell's key, the member's id alone); a
		// `tellNamed` offered with nothing behind it, so a pick in a page without one would seem told.
		const noCall = async (): Promise<Response> => {
			throw new Error('no call expected');
		};
		const tell = vi.fn();
		const ops = await opsOver(noCall, T, { tell });
		const ann = { id: 'm-1', name: 'Ann', email: null };
		ops.tellNamed?.('b-1', ann);
		expect(tell).toHaveBeenCalledTimes(1);
		expect(tell).toHaveBeenCalledWith('b-1', ann);
		expect(tell.mock.calls[0]?.[1]).toBe(ann);

		const bare = await opsOver(noCall, T);
		expect('tellNamed' in bare).toBe(false);
	});
});
