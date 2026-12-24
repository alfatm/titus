/**
 * The client project (see `vitest.config.ts`): `movedTo` over a stubbed `fetch`, as `page-ops.svelte.test.ts`
 * stubs it — the client binds `globalThis.fetch` when built, so each call imports `./block-forward` afresh over its
 * own stub. The answers are the fake server's; no real server is called. Each test names in a comment the mutation
 * it catches.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

function jsonResponse(body: unknown, status = 200): Response {
	return { ok: status < 400, status, json: async () => body } as Response;
}

/** `movedTo` over a fresh client bound to `fetch`. */
async function movedToOver(fetch: typeof globalThis.fetch) {
	vi.resetModules();
	vi.stubGlobal('fetch', fetch);
	const mod = await import('./block-forward');
	return mod.movedTo;
}

/** Page ids the input schema takes (it validates them as GUIDs before `fetch` is reached). */
const S = '5b7c1e2d-9a34-4f60-8d21-0e6b7c8d9a01';
const T = '6c8d2f3e-0b45-4a71-9e32-1f7c8d9eab12';

/** One `resolveBlocks` answer for block `b-1` of S, standing now at `current`. */
function answered(state: string, current: [string, string] = [S, 'b-1']) {
	return {
		data: [{ page_id: S, block_id: 'b-1', current_page_id: current[0], current_block_id: current[1], state, text: '' }]
	};
}

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('movedTo', () => {
	it('movedTo answers where a moved block went, and null otherwise', async () => {
		// Mutations caught: `live` followed (a jump loop between two tabs' indexes); `pending` where it was asked
		// followed, or `pending` where a move took it not followed (a link followed right after a move told as
		// missing); a failure thrown into the effect.
		let body = '';
		const moved = await movedToOver(async (input, init) => {
			expect(String(input)).toBe('/v1/api/pages/blocks');
			body = String(init?.body);
			return jsonResponse(answered('moved', [T, 'b-2']));
		});
		expect(await moved(S, 'b-1')).toEqual({ pageId: T, blockId: 'b-2' });
		expect(JSON.parse(body)).toEqual({ refs: [{ page_id: S, block_id: 'b-1' }] });

		const justMoved = await movedToOver(async () => jsonResponse(answered('pending', [T, 'b-2'])));
		expect(await justMoved(S, 'b-1')).toEqual({ pageId: T, blockId: 'b-2' });

		for (const state of ['live', 'gone', 'trashed', 'pending']) {
			const stays = await movedToOver(async () => jsonResponse(answered(state)));
			expect(await stays(S, 'b-1'), state).toBeNull();
		}

		const failed = await movedToOver(async () =>
			jsonResponse({ errors: [{ code: 'internal_error', message: 'down' }] }, 500)
		);
		expect(await failed(S, 'b-1')).toBeNull();
	});
});
